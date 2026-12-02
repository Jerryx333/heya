// What a running dispatch is doing right now, for the App's home page (docs/app-api.md「座位状态」).
// Find the working seat's own session below the dispatch's pid, read its record and
// turn the latest tool calls into short words. The home-page activity only returns
// file basenames and command categories. Work-order timelines reuse the session lookup
// and independently apply the history parser and redaction.
import { execFileSync } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync, readdirSync, statSync, type Dirent, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { say } from '../../l10n/index.ts';
import { redact } from '../../security/redact.ts';

export type ActivityStep = { text: string; at: number };
export type DispatchActivity = { steps: ActivityStep[]; lastAt: number };
// One row of `ps -axo pid=,ppid=,args=`. `args` is only ever used to recognise the
// executable and pick out a session id: it is never returned or logged.
export type ProcessRow = { pid: number; ppid: number; args: string };
export type DispatchActivityInput = {
  // The dispatch's started time in milliseconds (aiw's inflight `started` times 1000).
  started: number;
  // The inflight row's pid: the Claude Code process it starts is below it.
  pid?: number;
  workdir?: string;
  runDir?: string;
  seat?: string;
  actual?: string;
  // Used first when the inflight row carries them; otherwise the session comes from the process table.
  claudeSession?: string;
  claudeConfigDir?: string;
  home?: string;
  // aiw's state directory; only its codex-home is read for a codex rollout.
  aiwState?: string;
  now?: number;
  // The machine's process table; tests inject it and seatStatus shares one read
  // across every dispatch in a single status call.
  processes?: () => ProcessRow[];
};

// Read only a file's tail: an active transcript can be large.
const TAIL = 256 * 1024;
// The first line holds codex's session_meta; it is short in practice.
const HEAD = 64 * 1024;
const MAX_STEPS = 5;
const MAX_TEXT = 40;

const CLAUDE_SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const PATCH_FILE = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m;
const PATCH_MOVE = /^\*\*\* Move to:\s*(.+)$/m;
// A dispatch that starts no Claude Code process is not looked for again for this long.
const NO_SESSION_RETRY = 30_000;
const SESSION_ID_ARG = /--session-id(?:\s+|=)([A-Za-z0-9][A-Za-z0-9_-]{7,63})/;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function parseProcesses(output: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]), ppid = Number(match[2]);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid)) continue;
    rows.push({ pid, ppid, args: match[3] ?? '' });
  }
  return rows;
}

// The real process table. A failed ps says nothing, so it reads as empty.
export function readProcessTable(): ProcessRow[] {
  try {
    const output = execFileSync('ps', ['-axo', 'pid=,ppid=,args='],
      { timeout: 2000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' });
    return parseProcesses(output);
  } catch { return []; }
}

const executableOf = (row: ProcessRow): string => basename(row.args.trim().split(/\s+/, 1)[0] ?? '');

// aiw's dispatch worker: its command line names ai_worker or aiw.
const AIW_WORD = /(?:^|[\s/])(?:ai_worker\.py|aiw[\w-]*)(?:\s|$)/;
function isAiwWorker(row: ProcessRow): boolean {
  // A word of the command line whose file name is ai_worker.py or aiw…; a directory named aiw is not enough.
  return AIW_WORD.test(row.args);
}

// A nested dispatch's worker; below it the process tree is not the outer
// dispatch's, so it is not descended into.
function isNestedWorker(row: ProcessRow): boolean {
  return row.args.includes('ai_worker.py') || executableOf(row).startsWith('aiw');
}

// A non-empty process table that lacks the registered pid, or shows some other
// process there, means a stale inflight row or a reused pid. An empty table (a
// failed read, or a test's empty table) says nothing and is not stale.
export function staleDispatchPid(table: readonly ProcessRow[], pid: number): boolean {
  if (!table.length) return false;
  const row = table.find(item => item.pid === pid);
  return !row || !isAiwWorker(row);
}

// A Claude Code process: its executable is `claude` and it carries `--session-id <uuid>`.
function claudeSessionOf(args: string): string | undefined {
  const command = args.trim();
  const executable = command.split(/\s+/, 1)[0] ?? '';
  if (basename(executable) !== 'claude') return undefined;
  const match = SESSION_ID_ARG.exec(command);
  return match && CLAUDE_SESSION.test(match[1]!) ? match[1] : undefined;
}

// Every descendant of root, breadth first, in process-table order. Below an
// aiw worker the tree belongs to a nested dispatch, so it is not walked.
export function dispatchDescendants(table: readonly ProcessRow[], root: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of table) {
    const list = children.get(row.ppid);
    if (list) list.push(row); else children.set(row.ppid, [row]);
  }
  const found: ProcessRow[] = [], seen = new Set<number>([root]), queue = [root];
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      if (!isNestedWorker(child)) queue.push(child.pid);
    }
  }
  return found;
}

// Found sessions are kept by pid and started time; a dispatch with none is not
// looked up again for 30 seconds so a quiet run does not run ps on every refresh.
type SessionHit = { session: string | null; at: number; stale?: boolean };
const sessions = new Map<string, SessionHit>();
// stale: the registered pid is not aiw's worker any more (or is gone), so this
// dispatch has no process of its own on this Mac.
type SessionLookup = { session: string } | 'none' | 'stale';

export function claudeSessionFromDescendants(descendants: readonly ProcessRow[]): string | undefined {
  for (const row of descendants) {
    const session = claudeSessionOf(row.args);
    if (session) return session;
  }
}

export function claudeSessionFromProcesses(input: DispatchActivityInput): SessionLookup {
  const pid = input.pid;
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return 'none';
  const now = input.now ?? Date.now(), key = `${pid}:${input.started}`;
  const hit = sessions.get(key);
  if (hit) {
    if (hit.session) return { session: hit.session };
    if (hit.stale) return 'stale';
    if (now - hit.at < NO_SESSION_RETRY) return 'none';
  }
  let table: ProcessRow[];
  try { table = (input.processes ?? readProcessTable)(); } catch { table = []; }
  const stale = staleDispatchPid(table, pid);
  const session = stale ? undefined : claudeSessionFromDescendants(dispatchDescendants(table, pid));
  if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value!);
  sessions.set(key, { session: session ?? null, at: now, stale });
  return stale ? 'stale' : session ? { session } : 'none';
}

function readTail(path: string, bytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, length = Math.min(size, bytes), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    // A partial first line is dropped.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

function firstLine(path: string, bytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, length = Math.min(size, bytes), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, 0);
    const text = buffer.toString('utf8'), end = text.indexOf('\n');
    return end >= 0 ? text.slice(0, end) : text;
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
}

// Claude's projects/*/<session>.jsonl, or a codex rollout's session_meta and steps. Cached by
// path, size and mtime: an unchanged transcript is not parsed again.
type CodexMeta = { startedAt: number | null; cwd: string | null };
type Facts = { steps: ActivityStep[]; codex?: CodexMeta };
type Cached = { size: number; mtimeMs: number; facts: Facts | null };
const cache = new Map<string, Cached>();
let parsedFiles = 0;
// Tests: forget the cache and how many files were parsed (cache misses).
export function resetActivityCacheForTest(): void {
  cache.clear(); sessions.clear(); claudePaths.clear(); codexPaths.clear(); codexMisses.clear(); parsedFiles = 0;
}
export const activityParseCountForTest = (): number => parsedFiles;

function factsOf(path: string, parse: (path: string) => Facts): Facts | undefined {
  let stat: Stats;
  try { stat = statSync(path); } catch { return undefined; }
  if (!stat.isFile()) return undefined;
  const hit = cache.get(path);
  if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.facts ?? undefined;
  let facts: Facts | null;
  parsedFiles++;
  try { facts = parse(path); } catch { facts = null; }
  // A record only grows, and one long tool result can push earlier steps out of the tail that is
  // read: steps seen before the oldest one read now are kept, so "the last five" does not shrink.
  if (facts && hit?.facts && stat.size >= hit.size) {
    const oldest = facts.steps.length ? facts.steps[facts.steps.length - 1]!.at : Infinity;
    const kept = hit.facts.steps.filter(step => step.at < oldest);
    if (kept.length) facts = { ...facts, steps: newest([...kept, ...facts.steps].sort((a, b) => a.at - b.at)) };
  }
  if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
  cache.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, facts });
  return facts ?? undefined;
}

// The language Heya shows; read at each call, not once at load.
const text = (value: string): string => {
  const clean = redact(value), chars = Array.from(clean);
  return chars.length > MAX_TEXT ? chars.slice(0, MAX_TEXT).join('') : clean;
};

// A file name this module may show: word characters, @, +, dot and hyphen, with
// the same between path segments. Quotes, spaces, =, $ and other shell syntax
// are never part of a name we echo back.
const FILE_ARG = /^[\w@+.-]+(?:\/[\w@+.-]+)*$/;
const FILE_NAME = /^[\w@+.-]+$/;
const FILE_NAME_MAX = 32;
// A file named on a command line: `guard.ts`, `a.test.ts`, `.env`; not a bare word or a token.
const COMMAND_FILE = /^(?:[\w@+-][\w@+.-]*\.[a-z][a-z0-9]{0,5}|\.[a-z][a-z0-9_-]{1,12})$/;

function safeName(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const name = basename(path.trim());
  // A long name can carry a secret mid-word that redact misses and the 40-character cut then
  // shows half of; and a name redact rewrites is not a name worth showing.
  return FILE_NAME.test(name) && name.length <= FILE_NAME_MAX && redact(name) === name ? name : undefined;
}

function fileOf(input: unknown): string | undefined {
  const value = object(input);
  if (!value) return undefined;
  for (const key of ['file_path', 'filePath', 'path', 'notebook_path', 'filename', 'file']) {
    if (typeof value[key] === 'string' && value[key]) return safeName(value[key]);
  }
  const patch = typeof value.patch === 'string' ? value.patch : typeof value.input === 'string' ? value.input : undefined;
  return patch ? patchedFile(patch) : undefined;
}

function patchedFile(patch: string): string | undefined {
  const match = PATCH_FILE.exec(patch) ?? PATCH_MOVE.exec(patch);
  return match ? safeName(match[1]!.trim()) : undefined;
}

// An argv array joined into one line. An element with whitespace is a single argument (a sed
// script, a file name with spaces): it becomes a bare `-` so it is never split into words that
// could be taken for a file name. Only the word after a shell's -c is itself a command line.
const SHELLS = /^(?:bash|sh|zsh|dash|fish)$/;
function argvText(argv: readonly unknown[]): string {
  // `bash -lc <script>`: the script is the command line; it is read as written, not re-split.
  if (typeof argv[0] === 'string' && SHELLS.test(basename(argv[0]))) {
    const flag = argv.findIndex((part, index) => index > 0 && typeof part === 'string' && /^-[a-z]*c$/.test(part));
    const script = flag > 0 ? argv[flag + 1] : undefined;
    if (typeof script === 'string') return script;
  }
  return argv.map((part, index) => {
    if (typeof part !== 'string') return '';
    const before = argv[index - 1];
    if (!/\s/.test(part) || (typeof before === 'string' && /^-[a-z]*c$/.test(before))) return part;
    return '-';
  }).join(' ');
}

function commandText(input: unknown): string {
  if (typeof input === 'string') return input;
  if (Array.isArray(input)) return argvText(input);
  const value = object(input);
  if (!value) return '';
  const command = value.command ?? value.cmd;
  if (typeof command === 'string') return command;
  if (Array.isArray(command)) return argvText(command);
  return '';
}

// Whitespace split that keeps a quoted argument together and drops the quotes.
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let current = '', quote = '';
  for (const char of text) {
    if (quote) { if (char === quote) quote = ''; else current += char; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (/\s/.test(char)) { if (current) { words.push(current); current = ''; } continue; }
    current += char;
  }
  // The segment ended inside a quote: that last word is a fragment, not a name.
  if (quote) return words;
  if (current) words.push(current);
  return words;
}

// Only the command's first line and the first command on it: a later
// `; export API=…` or a heredoc body is not this step. A leading `cd x &&` only
// changes directory, and a shell's -c word only wraps the real command.
const COMMAND_HEAD = 400;
function commandTokens(command: string): string[] {
  // A bounded first line and no backtracking pattern: this runs in the daemon on text a model wrote.
  let line = (command.split(/[\r\n]/, 1)[0] ?? '').slice(0, COMMAND_HEAD);
  for (let hops = 0; hops < 3 && /^\s*cd\s/.test(line); hops++) {
    const and = line.indexOf('&&');
    if (and < 0 || /[;|<>]/.test(line.slice(0, and))) break;
    line = line.slice(and + 2);
  }
  const cut = line.search(/[;|&<>]/);
  let words = wordsOf(cut >= 0 ? line.slice(0, cut) : line);
  // A trailing shell comment is not part of the command.
  const comment = words.findIndex(word => word.startsWith('#'));
  if (comment >= 0) words = words.slice(0, comment);
  if (/^(?:bash|sh|zsh|dash|fish)$/.test(basename(words[0] ?? ''))) {
    let index = 1;
    while (index < words.length) {
      const arg = words[index]!;
      if (!arg.startsWith('-')) break;
      index++;
      if (arg.includes('c')) break; // -c / -lc / -ec: the next word is the command
    }
    if (index < words.length) words = words.slice(index).flatMap(word => wordsOf(word));
  }
  return words;
}

// Commands that only look at files; their first argument that looks like a file is
// named, because which file was read is useful and leaks nothing.
const READ_COMMANDS = new Set(['cat', 'sed', 'head', 'tail', 'nl', 'less', 'rg', 'grep', 'ls', 'find', 'wc']);

// sed's -e word and its first non-option word without -e, and awk's first
// non-option word, are programs rather than files.
function scriptArgs(command: string, args: readonly string[]): Set<number> {
  const skip = new Set<number>();
  if (command !== 'sed' && command !== 'awk') return skip;
  let hasScript = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!, next = i + 1 < args.length ? args[i + 1] : undefined;
    if (arg === '--') break;
    if (arg.startsWith('-')) {
      if ((arg === '-e' || arg === '--expression' || arg === '-f' || arg === '--file') && next !== undefined) {
        skip.add(++i);
        hasScript = true;
      } else if (command === 'awk' && (arg === '-F' || arg === '-v') && next !== undefined) {
        skip.add(++i);
      }
      continue;
    }
    if (!hasScript) { skip.add(i); hasScript = true; }
  }
  return skip;
}

function readOnlyWords(tokens: readonly string[]): string | undefined {
  const words = say(), command = basename(tokens[0] ?? '');
  if (!READ_COMMANDS.has(command)) return undefined;
  if (command === 'rg' || command === 'grep' || command === 'find') return words.dispatchSearch;
  // Only the last argument can be the file, and only when the word before it is not an option
  // (whose value it could be: `less -p <pattern>`, `nl -s <separator>`) and it carries an ordinary
  // extension or is a dotfile; anything else is just "read a file".
  const args = tokens.slice(1), scripts = scriptArgs(command, args), last = args.length - 1;
  const arg = args[last], before = args[last - 1];
  if (!arg || scripts.has(last) || arg.startsWith('-') || arg.startsWith('+') || before?.startsWith('-') || !FILE_ARG.test(arg)) return words.dispatchRead('');
  const name = safeName(arg);
  return words.dispatchRead(name && COMMAND_FILE.test(name) ? name : '');
}

const TEST_COMMANDS = new Set(['test', 'tests', 'pytest', 'vitest', 'jest', 'mocha', 'playwright', 'cypress', 'ava', 'tap']);
const TYPECHECK_COMMANDS = new Set(['typecheck', 'type-check', 'tsc', 'lint', 'eslint', 'biome']);
const BUILD_COMMANDS = new Set(['build', 'swift', 'xcodebuild', 'make', 'cmake', 'webpack', 'vite', 'rollup', 'tsup']);
const SUBCOMMAND_COMMANDS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'deno', 'python', 'python3', 'py', 'git', 'go', 'cargo', 'swift']);

function firstValue(words: readonly string[]): string | undefined {
  for (const word of words) if (!word.startsWith('-')) return word;
  return undefined;
}

// A command is never shown: only the kind of thing it was. Only the command word
// and, for known multi-word tools, its subcommand are classified; arguments and
// the rest of the line are not scanned for keywords.
function commandWords(command: string): string {
  const words = say(), tokens = commandTokens(command);
  // "cat docs/spec.md; git status" is a read, not a git command.
  const read = readOnlyWords(tokens);
  if (read !== undefined) return read;
  const name = basename(tokens[0] ?? '');
  if (!name) return words.dispatchCommand;
  const args = tokens.slice(1), verbs = [name];
  if (SUBCOMMAND_COMMANDS.has(name)) {
    const sub = firstValue(args);
    if (sub) {
      verbs.push(sub);
      if (sub === 'run' || sub === 'run-script') {
        const script = firstValue(args.slice(args.indexOf(sub) + 1));
        if (script) verbs.push(script);
      }
    }
  }
  if (name === 'node' && args.includes('--test')) return words.dispatchTest;
  if (verbs.some(verb => TEST_COMMANDS.has(verb))) return words.dispatchTest;
  if (verbs.some(verb => TYPECHECK_COMMANDS.has(verb))) return words.dispatchTypecheck;
  if (name === 'git') return verbs.includes('commit') ? words.dispatchCommit : words.dispatchGit;
  if (verbs.some(verb => BUILD_COMMANDS.has(verb))) return words.dispatchBuild;
  return words.dispatchCommand;
}

const READ_TOOLS = new Set(['read', 'readfile', 'read_file', 'view']);
const EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'notebookedit', 'apply_patch', 'applypatch', 'replace']);
const SEARCH_TOOLS = new Set(['grep', 'glob', 'search', 'filesearch', 'rg']);
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'exec_command', 'run_shell', 'shell_command', 'local_shell_call']);

function stepOf(name: string, input: unknown, at: number): ActivityStep | undefined {
  const tool = name.toLowerCase(), words = say();
  if (READ_TOOLS.has(tool)) return { text: text(words.dispatchRead(fileOf(input) ?? '')), at };
  if (EDIT_TOOLS.has(tool) || tool.includes('apply_patch')) return { text: text(words.dispatchEdit(fileOf(input) ?? '')), at };
  if (SEARCH_TOOLS.has(tool)) return { text: text(words.dispatchSearch), at };
  if (SHELL_TOOLS.has(tool) || tool.includes('shell')) return { text: text(commandWords(commandText(input))), at };
  return { text: text(words.dispatchTool), at };
}

// `arguments` is a JSON string in codex rollouts and an object in Claude transcripts.
function argumentObject(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function patchOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const row = object(value);
  if (!row) return undefined;
  if (typeof row.input === 'string') return row.input;
  if (typeof row.patch === 'string') return row.patch;
  if (typeof row.arguments === 'string') return patchOf(argumentObject(row.arguments));
  return undefined;
}

function codexCall(name: unknown, args: unknown, at: number): ActivityStep | undefined {
  const tool = typeof name === 'string' ? name : '', low = tool.toLowerCase();
  const words = say();
  if (low.includes('apply_patch') || low === 'patch') {
    const parsed = argumentObject(args), patch = patchOf(parsed) ?? patchOf(args);
    return { text: text(words.dispatchEdit(patch ? patchedFile(patch) ?? '' : '')), at };
  }
  if (SHELL_TOOLS.has(low) || low.includes('shell') || low.includes('exec')) return { text: text(commandWords(commandText(argumentObject(args) ?? args))), at };
  if (READ_TOOLS.has(low)) return { text: text(words.dispatchRead(fileOf(argumentObject(args) ?? args) ?? '')), at };
  if (EDIT_TOOLS.has(low)) return { text: text(words.dispatchEdit(fileOf(argumentObject(args) ?? args) ?? '')), at };
  if (SEARCH_TOOLS.has(low)) return { text: text(words.dispatchSearch), at };
  return { text: text(words.dispatchTool), at };
}

// codex's exec tool writes JavaScript, e.g.
// text(await tools.exec_command({cmd:"cat docs/spec.md; git status --short"}))
// text(await tools.apply_patch("*** Begin Patch\n*** Update File: …"))
// A chunk can hold several tools.xxx calls joined by semicolons; each is one
// step, in order. write_stdin types into a running session, so it is skipped.
type ToolCall = { name: string; argument: string };

function closingParen(source: string, open: number): number {
  let depth = 0, quote = '';
  for (let i = open; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function toolCalls(source: string): ToolCall[] {
  const calls: ToolCall[] = [], pattern = /tools\.([A-Za-z_$][\w$]*)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const open = pattern.lastIndex - 1, close = closingParen(source, open);
    if (close < 0) break;
    calls.push({ name: match[1]!, argument: source.slice(open + 1, close) });
    pattern.lastIndex = close + 1;
  }
  return calls;
}

const JS_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' };

function unescapeJs(source: string): string {
  let out = '';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch !== '\\' || i + 1 >= source.length) { out += ch; continue; }
    const next = source[++i]!;
    if (next === 'u' || next === 'x') {
      const length = next === 'u' ? 4 : 2, hex = source.slice(i + 1, i + 1 + length);
      if (new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += length; }
      else out += next;
    } else out += JS_ESCAPES[next] ?? next;
  }
  return out;
}

// The first quoted string literal of an argument: apply_patch's whole input.
function firstString(argument: string): string | undefined {
  const match = /^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/.exec(argument);
  return match ? unescapeJs(match[1] ?? match[2] ?? '') : undefined;
}

// A named string property of an object argument: exec_command's cmd.
function propertyString(argument: string, key: string): string | undefined {
  const pattern = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)')`);
  const match = pattern.exec(argument);
  return match ? unescapeJs(match[1] ?? match[2] ?? '') : undefined;
}

function execStep(name: string, argument: string, at: number): ActivityStep | undefined {
  const tool = name.toLowerCase(), words = say();
  if (tool === 'write_stdin') return undefined;
  if (tool === 'exec_command') {
    const command = propertyString(argument, 'cmd') ?? propertyString(argument, 'command') ?? '';
    return { text: text(commandWords(command)), at };
  }
  if (tool === 'apply_patch') {
    const patch = firstString(argument);
    return { text: text(words.dispatchEdit(patch ? patchedFile(patch) ?? '' : '')), at };
  }
  return { text: text(words.dispatchTool), at };
}

function execSteps(input: unknown, at: number): ActivityStep[] {
  if (typeof input !== 'string') {
    const step = codexCall('exec', input, at);
    return step ? [step] : [];
  }
  const calls = toolCalls(input);
  // Not the JS-shaped input of newer rollouts: the string is the command itself.
  if (!calls.length) return [{ text: text(commandWords(input)), at }];
  const steps: ActivityStep[] = [];
  for (const call of calls) {
    const step = execStep(call.name, call.argument, at);
    if (step) steps.push(step);
  }
  return steps;
}

const one = (step: ActivityStep | undefined): ActivityStep[] => step ? [step] : [];

function codexSteps(entry: Record<string, unknown>, at: number): ActivityStep[] {
  const type = typeof entry.type === 'string' ? entry.type : '';
  if (type === 'response_item') {
    const payload = object(entry.payload);
    if (!payload) return [];
    const item = typeof payload.type === 'string' ? payload.type : '';
    if (item === 'function_call') return one(codexCall(payload.name, payload.arguments, at));
    if (item === 'local_shell_call') return one({ text: text(commandWords(shellCommand(payload.action))), at });
    if (item === 'custom_tool_call') {
      const name = typeof payload.name === 'string' ? payload.name : '';
      if (name.toLowerCase() === 'exec') return execSteps(payload.input, at);
      return one(codexCall(name, payload.input, at));
    }
    if (item === 'apply_patch_call' || item === 'patch_apply_call') return one({ text: text(say().dispatchEdit(patchedFile(patchOf(payload) ?? '') ?? '')), at });
    return [];
  }
  // Older rollouts write the item without the response_item wrapper.
  if (type === 'function_call') return one(codexCall(entry.name, entry.arguments, at));
  if (type === 'local_shell_call') return one({ text: text(commandWords(shellCommand(entry.action))), at });
  if (type === 'apply_patch' || type === 'apply_patch_call') return one({ text: text(say().dispatchEdit(patchedFile(patchOf(entry) ?? '') ?? '')), at });
  return [];
}

function shellCommand(action: unknown): string {
  const value = object(action);
  return commandText(value?.command ?? action);
}

function newest(steps: ActivityStep[]): ActivityStep[] {
  // Consecutive identical steps (five "改 tasks.md" in a row) say nothing extra:
  // keep only the latest of each run, then the newest five overall.
  const merged: ActivityStep[] = [];
  for (const step of steps) {
    const last = merged[merged.length - 1];
    if (last && last.text === step.text) merged[merged.length - 1] = step;
    else merged.push(step);
  }
  // Transcripts are append-ordered; sorting keeps the promise even if a tail starts oddly.
  return merged.sort((a, b) => b.at - a.at).slice(0, MAX_STEPS);
}

function claudeFacts(path: string): Facts {
  const steps: ActivityStep[] = [];
  for (const line of readTail(path, TAIL).split('\n')) {
    if (!line.trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    const row = object(entry);
    if (!row || row.type !== 'assistant' || row.isSidechain === true) continue;
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (!Number.isFinite(at)) continue;
    const content = object(row.message)?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const item = object(block);
      if (!item || item.type !== 'tool_use') continue;
      const step = stepOf(typeof item.name === 'string' ? item.name : '', item.input, at);
      if (step) steps.push(step);
    }
  }
  return { steps: newest(steps) };
}

// Only the first line, to match a rollout before its (possibly large) tail is read.
function codexHead(path: string): CodexMeta | undefined {
  const line = firstLine(path, HEAD);
  if (line === undefined) return undefined;
  let meta: Record<string, unknown> | undefined;
  try { meta = object(JSON.parse(line)); } catch { return undefined; }
  if (!meta || meta.type !== 'session_meta') return undefined;
  const payload = object(meta.payload);
  const cwd = typeof payload?.cwd === 'string' ? payload.cwd : null;
  const said = typeof payload?.timestamp === 'string' ? payload.timestamp : typeof meta.timestamp === 'string' ? meta.timestamp : undefined;
  const startedAt = said === undefined ? NaN : Date.parse(said);
  return { startedAt: Number.isFinite(startedAt) ? startedAt : null, cwd };
}

function codexFacts(path: string): Facts {
  const meta = codexHead(path);
  if (!meta) return { steps: [] };
  const steps: ActivityStep[] = [];
  for (const line of readTail(path, TAIL).split('\n')) {
    if (!line.trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    const row = object(entry);
    if (!row) continue;
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (!Number.isFinite(at)) continue;
    for (const step of codexSteps(row, at)) steps.push(step);
  }
  return { steps: newest(steps), codex: meta };
}

function activityOf(steps: readonly ActivityStep[]): DispatchActivity | undefined {
  return steps.length ? { steps: [...steps], lastAt: steps[0]!.at } : undefined;
}

// A session's transcript path is kept by session id: the projects directory is
// listed again only when the file has gone away.
const claudePaths = new Map<string, string>();

export function claudeDispatchPath(input: DispatchActivityInput): string | undefined {
  const session = input.claudeSession;
  if (!session || !CLAUDE_SESSION.test(session)) return undefined;
  const root = input.claudeConfigDir || join(input.home ?? homedir(), '.claude');
  const key = root + '\n' + session;
  let found = claudePaths.get(key);
  if (found) {
    try { if (!statSync(found).isFile()) found = undefined; } catch { found = undefined; }
  }
  if (!found) {
    const projects = join(root, 'projects');
    let dirs: Dirent[];
    try { dirs = readdirSync(projects, { withFileTypes: true }); } catch { claudePaths.delete(key); return undefined; }
    let foundAt = -Infinity;
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const path = join(projects, dir.name, `${session}.jsonl`);
      try {
        const stat = statSync(path);
        if (stat.isFile() && stat.mtimeMs > foundAt) { found = path; foundAt = stat.mtimeMs; }
      } catch { /* Not in this project directory. */ }
    }
    if (!found) { claudePaths.delete(key); return undefined; }
    if (claudePaths.size >= 1024) claudePaths.delete(claudePaths.keys().next().value!);
    claudePaths.set(key, found);
  }
  return found;
}

function claudeActivity(input: DispatchActivityInput): DispatchActivity | undefined {
  const path = claudeDispatchPath(input);
  if (!path) return undefined;
  const facts = factsOf(path, claudeFacts);
  return facts ? activityOf(facts.steps) : undefined;
}

const pad = (value: number): string => String(value).padStart(2, '0');
// Rollout files live under sessions/<year>/<month>/<day>; a dispatch starts its own,
// so only the days from started through now can hold it.
function rolloutFiles(root: string, started: number, now: number): string[] {
  const files: string[] = [];
  const first = new Date(Math.min(started, now)), last = new Date(now);
  let day = new Date(first.getFullYear(), first.getMonth(), first.getDate()), guard = 0;
  const end = new Date(last.getFullYear(), last.getMonth(), last.getDate());
  while (day <= end && guard++ < 40) {
    const dir = join(root, 'sessions', String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { /* No rollout that day. */ }
    for (const name of names) if (/^rollout-.*\.jsonl$/.test(name)) files.push(join(dir, name));
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  }
  return files;
}

// The matched rollout is kept by pid and started time, so later refreshes read
// that one file and do not list the sessions directories again.
const codexPaths = new Map<string, string>();

const codexMisses = new Map<string, number>();
function codexActivity(input: DispatchActivityInput): DispatchActivity | undefined {
  const workdir = input.workdir, started = input.started;
  // Only aiw's own codex-home is read: ~/.codex and CODEX_HOME belong to the
  // owner's own codex sessions, not to this dispatch.
  if (!workdir || !input.aiwState || !Number.isFinite(started)) return undefined;
  const key = `${input.pid ?? ''}:${started}:${workdir}`;
  let path = codexPaths.get(key);
  if (!path) {
    const now = input.now ?? Date.now();
    // No match or several: do not read every rollout's head again on each poll.
    const missed = codexMisses.get(key);
    if (missed !== undefined && now >= missed && now - missed < NO_SESSION_RETRY) return undefined;
    if (codexMisses.size >= 1024) codexMisses.delete(codexMisses.keys().next().value!);
    codexMisses.set(key, now);
    let matches = 0;
    for (const candidate of rolloutFiles(join(input.aiwState, 'codex-home'), started, now)) {
      const head = codexHead(candidate);
      if (!head || head.cwd !== workdir) continue;
      if (head.startedAt === null || head.startedAt < started) continue;
      // Exactly one rollout may be this dispatch's; zero or several say nothing.
      if (++matches > 1) return undefined;
      path = candidate;
    }
    if (!path) return undefined;
    codexMisses.delete(key);
    if (codexPaths.size >= 1024) codexPaths.delete(codexPaths.keys().next().value!);
    codexPaths.set(key, path);
  }
  const facts = factsOf(path, codexFacts);
  return facts ? activityOf(facts.steps) : undefined;
}

// Undefined when there is nothing to read: no Claude Code process below the dispatch,
// no matching codex rollout, or a record that cannot be found.
export function dispatchActivity(input: DispatchActivityInput): DispatchActivity | undefined {
  // An inflight row that already names a session is the one exact record. When a
  // process table comes with it, a reused pid still means this row is stale.
  if (input.claudeSession) {
    if (input.pid !== undefined && input.processes) {
      let table: ProcessRow[];
      try { table = input.processes(); } catch { table = []; }
      if (staleDispatchPid(table, input.pid)) return undefined;
    }
    return claudeActivity(input);
  }
  // Otherwise the processes under the dispatch name its Claude Code session (every
  // seat, including agent- ones, may run Claude Code). Only then try codex.
  const lookup = claudeSessionFromProcesses(input);
  if (lookup === 'stale') return undefined;
  if (lookup !== 'none') return claudeActivity({ ...input, claudeSession: lookup.session });
  return codexActivity(input);
}
