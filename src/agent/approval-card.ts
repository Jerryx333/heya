import { say } from '../l10n/index.ts';
import { homedir } from 'node:os';
import { posix } from 'node:path';
import { redact, redactValue } from '../security/redact.ts';
import { inputHit, simpleCommands, normalize, type GuardHit } from './guard.ts';
import { neutralize } from './provenance.ts';

export const CARD_BODY_LIMIT = 1400;
export const CARD_PREVIEW_LIMIT = 500;
// The App card's plain lines: at most this many arguments, and this many characters in all (the store keeps 1000).
const DETAIL_ARGS = 6, DETAIL_LIMIT = 960;

function take(text: string, limit: number): string {
  let end = Math.max(0, limit);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '') && /[\uDC00-\uDFFF]/.test(text[end] ?? '')) end--;
  return text.slice(0, end);
}
const shorten = (text: string, limit: number) => text.length <= limit ? text : take(text, limit - 1) + '…';
const inline = (text: string) => text.replace(/`/g, '').replace(/\s+/gu, ' ');
const safeBlock = (text: string) => text.replace(/`(?=`)/g, '`\u200b');
const linesOf = (text: string) => text.replace(/^(?:[^\S\r\n]*\r?\n)+|(?:\r?\n[^\S\r\n]*)+$/g, '').split(/\r?\n/);
const countLines = (text: string) => text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;

function excerpt(hit: GuardHit): string {
  const before = Array.from(hit.text.slice(0, hit.index));
  const match = Array.from(hit.text.slice(hit.index, hit.index + hit.length));
  const after = Array.from(hit.text.slice(hit.index + hit.length));
  return inline(`${before.length > 30 ? '…' : ''}${before.slice(-30).join('')}【${match.slice(0, 60).join('')}${match.length > 60 ? '…' : ''}】${after.slice(0, 30).join('')}${after.length > 30 ? '…' : ''}`);
}

// Display-only shell reader. Never execute or use this result to authorize a call.
const UNLISTED = () => say().approvalUnlisted;
const APP_UNLISTED = () => say().approvalAppUnlisted, APP_UNLISTED_MORE = () => say().approvalAppUnlistedMore;
function mayDelete(command: string): boolean {
  const queue = [command];
  try {
    for (let n = 0; queue.length && n < 64; n++) for (const raw of simpleCommands(queue.shift()!)) {
      const nested: string[] = [];
      for (const { argv: [program, ...args] } of normalize(raw, nested)) {
        if (/^(?:rm|rmdir|unlink|shred)$/.test(program ?? '') || program === 'find' && args.includes('-delete')
          || program === 'rsync' && args.some(arg => /^--delete/.test(arg))
          || program === 'git' && (args[0] === 'clean' || args[0] === 'worktree' && args[1] === 'remove')) return true;
      }
      queue.push(...nested);
    }
  } catch { /* Only explicit deletion evidence warrants a label. */ }
  // Shell heredoc bodies execute; simpleCommands intentionally skips their data.
  const shellDoc = /(?:^|[;\n])\s*(?:bash|sh|zsh)\s*<<-?\s*['"]?(\w+)['"]?[^\n]*\n([\s\S]*?)\n\1(?:\n|$)/g;
  for (const match of command.matchAll(shellDoc)) if (/\b(?:rm|rmdir|unlink|shred)\s|\s-delete\b/.test(match[2])) return true;
  // Inline interpreter bodies are not shell: recognize deletion calls, not words in data.
  return /\b(?:rmtree|unlinkSync|rmSync|os\.remove|os\.unlink|fs\.rm|unlink)\s*\(/.test(command);
}
// Two places a path may start at, named in the owner's words. Inside this file they are always these Chinese
// words (the checks below match them); a card shows them through shownPath, in Heya's language.
const TEMP = '刚建的临时目录', SCRATCH = '草稿目录';
const shownPath = (path: string): string => path.startsWith(TEMP) ? say().approvalTempDir + path.slice(TEMP.length)
  : path.startsWith(SCRATCH) ? say().approvalScratchDir + path.slice(SCRATCH.length) : path;
const plainText = (text: string) => neutralize(redact(text).replace(/\s+/gu, ' ')).replace(/[<>`]/g, '').trim();
const discordText = (text: string) => shorten(text.replace(/[\\*_~|\[\]]/g, '\\$&'), 120).replace(/\\$/, '');

function shellWords(source: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [], word = '', quote = '', depth = 0, redirect = false;
  // Here-documents waiting for the end of the line: their bodies are data.
  let heredocs: { end: string; tabs: boolean; quoted: boolean }[] = [];
  // The word after a redirection is a file to write or read, not an operand.
  const flush = () => { if (word && !redirect) words.push(word); if (word) redirect = false; word = ''; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    // A backslash before a newline joins the lines: the word goes on (`hel\⏎lo` is `hello`).
    if (c === '\\' && quote !== "'" && source[i + 1] === '\n') { i++; continue; }
    if (c === '\\' && quote !== "'") { word += c + (source[++i] ?? ''); continue; }
    if (c === "'" || c === '"' || c === '`') {
      if (!quote) quote = c;
      else if (quote === c) quote = '';
      word += c; continue;
    }
    if (quote) { word += c; continue; }
    if (c === '$' && source[i + 1] === '(') { depth++; word += '$('; i++; continue; }
    if (depth) { if (c === '(') depth++; if (c === ')') depth--; word += c; continue; }
    if (c === '#' && !word) { while (i < source.length && source[i] !== '\n') i++; }
    else if ((c === '<' || c === '>') && !word.includes('${')) {
      // `2>`, `&>`, `>>`, `>|`, `<`; `>&2` and `2>&1` duplicate a descriptor and take no file.
      if (/^\d*$/.test(word)) word = ''; else flush();
      if (c === '<' && source[i + 1] === '<' && source[i + 2] !== '<') {
        // Only what writes its stdin to a file (`cat > f <<'EOF'`): a shell or an
        // interpreter would run the body.
        const program = words.find(w => !/^[A-Za-z_]\w*=/.test(w))?.split('/').at(-1);
        if (program !== 'cat' && program !== 'tee') throw new Error('complex shell');
        i++;
        const tabs = source[i + 1] === '-';
        if (tabs) i++;
        while (source[i + 1] === ' ' || source[i + 1] === '\t') i++;
        let raw = '';
        while (i + 1 < source.length && !/[\s;&|<>()]/.test(source[i + 1])) raw += source[++i];
        const end = raw.replace(/["'\\]/g, '');
        if (!end) throw new Error('complex shell');
        heredocs.push({ end, tabs, quoted: end !== raw });
        continue;
      }
      if (source[i + 1] === '(' || c === '<' && source[i + 1] === '<') throw new Error('complex shell');
      while (/[>|]/.test(source[i + 1] ?? '')) i++;
      const dup = /^&(?:\d+|-)/.exec(source.slice(i + 1));
      if (dup) i += dup[0].length; else redirect = true;
      continue;
    }
    else if (c === '&' && source[i + 1] === '>' && !word) continue;
    else if (/[(){}]/.test(c) && !(c === '{' && word.endsWith('$')) && !word.includes('${')) throw new Error('complex shell');
    else if (!/[\s;&|]/.test(c)) { word += c; continue; }
    flush();
    if (/[;&|\n]/.test(source[i] ?? '')) { if (words.length) commands.push(words); words = []; }
    if (c === '\n') for (const doc of heredocs) {
      for (;;) {
        const stop = source.indexOf('\n', i + 1), line = source.slice(i + 1, stop < 0 ? source.length : stop);
        i = stop < 0 ? source.length : stop;
        if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.end) break;
        if (!doc.quoted && /\$\(|`/.test(line)) throw new Error('complex shell');
        if (stop < 0) throw new Error('unfinished shell');
      }
    }
    if (c === '\n') heredocs = [];
  }
  if (heredocs.length) throw new Error('unfinished shell');
  if (quote || depth) throw new Error('unfinished shell');
  flush(); if (words.length) commands.push(words);
  return commands;
}

// Where a path points, in the owner's words: home is `~`, a session's scratchpad is 草稿目录.
function pathWords(path: string): string {
  const home = homedir();
  path = path.replace(/^(?:\$HOME|\$\{HOME\})(?=\/|$)/, '~');
  if (home && home !== '/' && (path === home || path.startsWith(home + '/'))) path = '~' + path.slice(home.length);
  return path.replace(/^\/(?:private\/)?tmp\/claude-\d+\/[^/]+\/[^/]+\/scratchpad(?=\/|$)/, SCRATCH);
}

// What a command deletes: recursive `rm` and `git worktree remove` targets. `unknown`
// when some deletion could not be pinned to a path, so the card must show the command.
function deletionsOf(command: string, cwd?: string): { targets: string[]; unknown: boolean } {
  const targets: string[] = [];
  let unknown = false;
  try {
    const variables = new Map<string, string>();
    const expand = (raw: string, env: Map<string, string>): string => {
      let result = '', quote = '';
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if ((c === "'" || c === '"') && (!quote || quote === c)) { quote = quote ? '' : c; continue; }
        if (c === '\\' && quote !== "'") { result += raw[++i] ?? ''; continue; }
        if (c === '$' && quote !== "'") {
          const match = /^(?:\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*))/.exec(raw.slice(i));
          if (match) { result += env.get(match[1] ?? match[2]) ?? match[0]; i += match[0].length - 1; continue; }
        }
        result += c;
      }
      return result;
    };
    // A full path, or undefined when it depends on something the card cannot know.
    let dir = cwd === undefined ? undefined : pathWords(cwd);
    const resolve = (path: string): string | undefined => {
      path = pathWords(path);
      if (/^(?:\/|~(?:\/|$)|草稿目录(?:\/|$))/.test(path) || path.startsWith(TEMP)) return path;
      return dir === undefined ? undefined : posix.join(dir, path);
    };
    for (const words of shellWords(command)) {
      const env = new Map(variables);
      let at = 0;
      for (; at < words.length; at++) {
        const assignment = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(words[at]);
        if (!assignment) break;
        const [, name, raw] = assignment;
        env.delete(name);
        if (/^\$\(mktemp(?:\s[\s\S]*)?\)$/.test(raw)) env.set(name, TEMP);
        else if (!/\$\(|`/.test(raw)) env.set(name, expand(raw, env));
      }
      if (at === words.length) { variables.clear(); for (const [name, value] of env) variables.set(name, value); continue; }
      const argv = words.slice(at).map(word => expand(word, env));
      const program = argv[0].split('/').at(-1);
      if (program === 'cd') {
        const to = argv.slice(1).filter(arg => arg !== '--');
        dir = to.length === 1 && !to[0].startsWith('-') && !/\$/.test(to[0]) ? resolve(to[0]) : undefined;
        continue;
      }
      if (program === 'eval' || /^(?:ba)?sh$/.test(program ?? '') && argv.some(arg => /^-[a-zA-Z]*c/.test(arg)) ||
          program === 'find' && argv.includes('-delete') || program === 'xargs' && argv.some(arg => /(?:^|\/)rm$/.test(arg))) {
        unknown = true; continue;
      }
      let args: string[] | undefined, worktree = false;
      if (program === 'rm') {
        const end = argv.indexOf('--');
        const options = end < 0 ? argv.slice(1) : argv.slice(1, end);
        if (!options.some(arg => arg === '--recursive' || /^-[^-]*[rR]/.test(arg))) continue;
        // Unknown options may consume a following operand: do not guess.
        if (options.some(arg => arg.startsWith('-') && !/^(?:-[rRfivIdP]+|--recursive|--force|--verbose|--interactive(?:=.*)?|--one-file-system|--preserve-root(?:=.*)?|--no-preserve-root)$/.test(arg))) { unknown = true; continue; }
        args = argv.slice(1).filter((arg, i) => end >= 0 && i + 1 > end || !arg.startsWith('-'));
      } else if (program === 'git' && argv[1] === 'worktree' && argv[2] === 'remove') {
        worktree = true;
        if (argv.slice(3).some(arg => arg.startsWith('-') && arg !== '--force' && arg !== '-f' && arg !== '--')) { unknown = true; continue; }
        args = argv.slice(3).filter(arg => !['--force', '-f', '--'].includes(arg));
      }
      if (!args) continue;
      if (!args.length) unknown = true;
      for (const target of args) {
        if (/\$\(|`/.test(target)) { unknown = true; continue; }
        const full = resolve(target);
        // A leftover `$X` or a relative path with no known directory: list it, but keep the command.
        if (full === undefined || /\$/.test(full)) unknown = true;
        targets.push(shorten(plainText(full ?? target) + (worktree ? '（git worktree）' : ''), 120));
      }
    }
  } catch { unknown = true; }
  return { targets, unknown };
}

// What a step sends out, for the App card, which shows no command (// 「把命令那行去掉」): to whom and the words, as the shell would pass them, read only after
// a program that sends. Display only, like deletionsOf: it never authorizes anything.
const SENDERS = ['research', 'x_use.py', 'message-use', 'wechat-use', 'lark-cli', 'mail-use', 'mail-use-bw', 'discord-use'];
const SENT_FLAGS: Record<string, string> = { '--to': '发给', '--cc': '抄送', '--subject': '主题', '--attachment': '附件', '--image': '附件', '--file': '附件',
  '--tweet': '推文', '--text': '内容', '--markdown': '内容', '--content': '内容', '--body': '正文', '--body-file': '正文' };
// Options that take every word up to the next option (mail-use `--to <to...>`).
const SENT_MANY = new Set(['--to', '--cc']);
// Positional words after a sender's subcommand: x-use `post <text>`, `reply <tweet> <text>`; wechat-use `send <text> <who>`.
const SENT_WORDS: Record<string, Record<string, string[]>> = { 'x_use.py': { post: ['推文'], reply: ['回复', '内容'] }, 'wechat-use': { send: ['内容', '发给'] } };
// Who and what about, one line each and first; the words sent share one budget.
const SENT_HEADS = new Set(['发给', '抄送', '主题', '回复', '附件']);
// Options of the positional senders: these take no value, `--pid` takes one; any other, unknown, is not guessed past.
const SENT_SWITCHES = new Set(['--no-images', '--dry-run', '--yes', '--confirm', '--json']);
const SENT_LINES = 15, SENT_CHARS = 600, SENT_HEAD_LINES = 6;
export const SENT_UNKNOWN = () => say().approvalSentUnknown;
const SENT_EMPTY = () => say().approvalSentEmpty;
const SENDER = new RegExp(`(?:^|[\\s/;&|("'])(?:${SENDERS.map(name => name.replace(/[.]/g, '\\.')).join('|')})(?=[\\s;&|)'"]|$)`);
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', '?': '?', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' };
// A shell word's text, or undefined when the shell would fill it in or change it ($VAR, $(…), `…`, globs, ~user).
// `$'…'` is read for its plain escapes; `\'` inside it the word splitter does not follow, so not that.
function literal(word: string): string | undefined {
  let text = '', quote = '';
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    if (quote === "'") { if (c === "'") quote = ''; else text += c; continue; }
    if (!quote && c === '$' && word[i + 1] === "'") {
      let j = i + 2;
      for (; j < word.length && word[j] !== "'"; j++) {
        if (word[j] !== '\\') { text += word[j]; continue; }
        const escape = ESCAPES[word[++j] ?? ''];
        if (escape === undefined) return undefined;
        text += escape;
      }
      if (j >= word.length) return undefined;
      i = j; continue;
    }
    if (c === '`' || c === '$' && /[\w{(@*#?$!'"-]/.test(word[i + 1] ?? '')) return undefined;
    if (!quote && /[*?[]/.test(c)) return undefined;
    // Only a leading `~` is the shell's: `~/…` is home, as the card writes it; `~user` is not guessed.
    if (!quote && c === '~' && i === 0 && !/^~(?:\/|$)/.test(word)) return undefined;
    if (c === '\\') {
      const next = word[i + 1] ?? '';
      if (quote && !'"\\$`\n'.includes(next)) { text += c; continue; }
      if (next !== '\n') text += next;
      i++; continue;
    }
    if (c === '"') { quote = quote ? '' : '"'; continue; }
    if (c === "'" && !quote) { quote = "'"; continue; }
    text += c;
  }
  return quote ? undefined : text;
}
type Sent = { label: string; text?: string };
// A call that sends, as the guard rules spell them, and the label of what it sends. Whenever one is in
// the command and none of the words sent were read, the card says it cannot show them.
const SENDS: [RegExp, string][] = [
  [/\bresearch\b[^\n;&|]*\sship\b[^\n;&|]*--tweet\b/, '推文'],
  [/\bx_use\.py['"]?\s+['"]?(?:post|reply)\b/, '推文'],
  [/\b(?:message-use|wechat-use)\b[^\n;&|]*\bsend\b/, '内容'],
  [/\blark-cli\b[^\n;&|]*\+messages-(?:send|reply)\b/, '内容'],
  [/\bdiscord-use\b[^\n;&|]*\b(?:send|webhook-send|forum-post)\b/, '内容'],
  [/\bmail-use(?:-bw)?\b[^\n;&|]*\bemail\s+(?:send|reply|forward)\b/, '正文'],
];
const SENT_BODIES = new Set(['推文', '内容', '正文']);
function unseenSends(command: string, fields: Sent[]): Sent[] {
  if (fields.some(field => SENT_BODIES.has(field.label))) return [];
  return [...new Set(SENDS.filter(([shape]) => shape.test(command)).map(([, label]) => label))].map(label => ({ label }));
}
// What a sender named in some text would send, when no call of one could be read word by word
// (the command is too tangled, or the program is behind a variable or inside another shell): unknown, each.
function unreadSends(command: string): Sent[] {
  if (!SENDER.test(command)) return [];
  const labels = new Set(Object.entries(SENT_FLAGS).filter(([flag]) => new RegExp(`(?:^|[\\s"'])${flag}(?=[\\s="']|$)`).test(command)).map(([, label]) => label));
  if (/\bx_use\.py['"]?\s+['"]?(?:post|reply)\b/.test(command)) labels.add('推文');
  if (/\bwechat-use['"]?\s+['"]?send\b/.test(command)) labels.add('内容');
  return [...labels].map(label => ({ label }));
}
function sentFields(command: string): Sent[] {
  const fields: Sent[] = [];
  let commands: string[][];
  try { commands = shellWords(command); }
  catch { return unreadSends(command); }
  for (const argv of commands) {
    const at = argv.findIndex(word => SENDERS.includes(literal(word)?.split('/').at(-1) ?? ''));
    if (at < 0) { fields.push(...unreadSends(argv.join(' '))); continue; }
    const words = SENT_WORDS[literal(argv[at])!.split('/').at(-1)!];
    let names: string[] | undefined;
    for (let i = at + 1; i < argv.length; i++) {
      const word = literal(argv[i]);
      // A word the shell fills in could turn out to be any option: say so for those it might be.
      if (word === undefined) {
        const maybe = Object.entries(SENT_FLAGS).filter(([flag]) => argv[i].includes(flag)).map(([, label]) => label);
        if (maybe.length) { fields.push(...[...new Set(maybe)].map(label => ({ label }))); continue; }
      }
      const equals = word?.indexOf('=') ?? -1;
      const flag = word?.startsWith('--') && equals > 0 ? word.slice(0, equals) : word;
      if (flag !== undefined && SENT_FLAGS[flag]) {
        const label = SENT_FLAGS[flag], file = flag === '--body-file';
        if (flag !== word) { fields.push({ label, text: file ? undefined : word!.slice(equals + 1) }); continue; }
        do {
          const raw = argv[++i];
          if (raw === undefined) { fields.push({ label }); break; }
          fields.push({ label, text: file ? undefined : literal(raw) });
        } while (SENT_MANY.has(flag) && i + 1 < argv.length && !(literal(argv[i + 1]) ?? '-').startsWith('-'));
        continue;
      }
      if (!words) continue;
      // The subcommand itself filled in by the shell: whatever any of them would send is unknown.
      if (names === undefined && word === undefined) { names = []; fields.push(...[...new Set(Object.values(words).flat())].map(label => ({ label }))); continue; }
      if (word === undefined || word.startsWith('-')) {
        if (flag === '--pid') { if (flag === word) i++; }
        else if (names?.length && (word === undefined || !SENT_SWITCHES.has(flag!))) fields.push(...names.splice(0).map(label => ({ label })));
        continue;
      }
      if (names === undefined) {
        names = [...words[word] ?? []];
        // Not a subcommand that sends: perhaps an option's value, with one that sends further on.
        if (!names.length) fields.push(...argv.slice(i + 1).flatMap(later => words[literal(later) ?? ''] ?? []).map(label => ({ label })));
        continue;
      }
      const label = names.shift();
      if (label) fields.push({ label, text: word });
    }
  }
  return fields;
}
// Who and what about first, one line each; then the words, in at most SENT_LINES lines and `budget` characters.
function sentLines(command: string, budget: number): string[] {
  // Characters that do not show, or turn the text around, are marked where they are, never dropped.
  const clean = (text: string) => neutralize(redact(text)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff]/g, '\ufffd');
  const read = sentFields(command), fields = [...read, ...unseenSends(command, read)];
  // Several values of one head (each `--to`, `--to a b`) share its line.
  const heads = new Map<string, string[]>();
  for (const { label, text } of fields.filter(field => SENT_HEADS.has(field.label)))
    heads.set(label, [...heads.get(label) ?? [], text === undefined ? SENT_UNKNOWN() : clean(text).replace(/\s+/gu, ' ').trim() || SENT_EMPTY()]);
  const named = (label: string) => say().approvalSentLabel(label), colon = say().approvalSentColon;
  const headLines = [...heads].map(([key, values]) => [named(key), values] as const).map(([label, values]) => `${label}${colon}${shorten(values.join('、'), 120)}`);
  const shownHeads = headLines.length > SENT_HEAD_LINES ? [...headLines.slice(0, SENT_HEAD_LINES - 1), say().approvalMoreItems(headLines.length - SENT_HEAD_LINES + 1)] : headLines;
  const body: string[] = [];
  let left = Math.min(SENT_CHARS, budget - shownHeads.join('\n').length - 40), count = 0;
  for (const { label: key, text } of fields.filter(field => !SENT_HEADS.has(field.label))) {
    const label = named(key);
    if (text === undefined) { body.push(`${label}${colon}${SENT_UNKNOWN()}`); continue; }
    const shown = clean(text).split(/\r?\n/).map(line => line.trimEnd()).filter(line => line.trim());
    if (!shown.length) { body.push(`${label}${colon}${SENT_EMPTY()}`); continue; }
    for (const [i, line] of shown.entries()) {
      const room = left - (i ? 0 : label.length + colon.length);
      if (count >= SENT_LINES || room < 8) { body.push(i ? say().approvalMoreLines(shown.length - i) : say().approvalTooLong(label)); break; }
      const cut = line.length > room ? shorten(line, room) : line;
      body.push(i ? cut : `${label}${colon}${cut}`); left -= cut.length + (i ? 0 : label.length + colon.length); count++;
      if (cut !== line) { body.push(say().approvalHiddenCharacters(Array.from(line).length - Array.from(cut).length + 1, i + 1 < shown.length ? shown.length - i - 1 : 0)); break; }
    }
  }
  return [...shownHeads, ...body];
}

// All of a Bash card's lines inside DETAIL_LIMIT, the store keeping no more; if some do not fit, the
// last line says so rather than the store cutting it short without a word.
const DETAIL_CUT = () => say().approvalDetailCut;
function fitDetail(lines: string[]): string[] {
  if (lines.join('\n').length <= DETAIL_LIMIT) return lines;
  const kept: string[] = [];
  for (const line of lines) {
    if ([...kept, line, DETAIL_CUT()].join('\n').length > DETAIL_LIMIT) break;
    kept.push(line);
  }
  return [...kept, DETAIL_CUT()];
}

type Diff = { old: string[]; next: string[] };
type Card = { target?: string; hit?: string; language: string; lines?: string[]; diffs?: Diff[]; bash?: boolean };
const diffLines = (diff: Diff) => [...diff.old.map(line => '- ' + line), ...diff.next.map(line => '+ ' + line)];
const joinedDiffs = (diffs: Diff[]) => diffs.flatMap((diff, i) => [...(i ? ['@@'] : []), ...diffLines(diff)]);

// Keep complete lines where possible, reserving space for the explanation.
function fitLines(lines: string[], budget: number, maxLines: number): { lines: string[]; note?: string } {
  if (lines.length <= maxLines && lines.join('\n').length <= budget) return { lines };
  const shown: string[] = [];
  for (const line of lines.slice(0, maxLines)) {
    const note = say().approvalMoreLines(lines.length - shown.length - 1);
    if ([...shown, line].join('\n').length + note.length + 1 > budget) break;
    shown.push(line);
  }
  if (shown.length) return { lines: shown, note: say().approvalMoreLines(lines.length - shown.length) };
  const prefix = take(lines[0] ?? '', Math.max(0, budget - 48));
  return { lines: [prefix + '…'], note: say().approvalLinePrefix(Array.from(prefix).length) };
}

function fitDiff(diffs: Diff[], budget: number): string[] {
  const full = joinedDiffs(diffs);
  if (full.length <= 30 && full.join('\n').length <= budget) return full;
  const oldCount = diffs.reduce((n, d) => n + d.old.length, 0);
  const newCount = diffs.reduce((n, d) => n + d.next.length, 0);
  const render = (side: 'old' | 'next', allowance: number, max: number) => {
    const count = side === 'old' ? oldCount : newCount;
    const label = side === 'old' ? say().approvalOriginal : say().approvalNewContent;
    const prefix = side === 'old' ? '- ' : '+ ';
    const result: { group: number; text: string }[] = [];
    let used = 0, shown = 0, rows = 0, lastGroup = -1, partial = false;
    outer: for (const [group, diff] of diffs.entries()) for (const line of diff[side]) {
      const text = prefix + line;
      const separator = lastGroup !== -1 && lastGroup !== group ? 1 : 0;
      if (rows + separator >= max || used + text.length + 4 > allowance - 40) {
        if (!shown) {
          result.push({ group, text: prefix + take(line, Math.max(0, allowance - 45)) + '…' });
          shown++; partial = true;
        }
        break outer;
      }
      result.push({ group, text }); used += text.length + 4; shown++; rows += 1 + separator; lastGroup = group;
    }
    if (shown < count || partial)
      result.push({ group: result.at(-1)?.group ?? 0, text: say().approvalDiffMore(label, count - shown + (partial ? 1 : 0)) });
    return result;
  };
  const old = render('old', Math.floor(budget / 2), newCount ? 13 : 28);
  const remaining = budget - old.reduce((n, row) => n + row.text.length + 4, 0);
  const oldRows = old.length + Math.max(0, new Set(old.map(row => row.group)).size - 1);
  const next = render('next', remaining, Math.max(1, 28 - oldRows));
  const groups = [...new Set([...old, ...next].map(row => row.group))];
  return groups.flatMap((group, i) => [...(i ? ['@@'] : []), ...old.filter(row => row.group === group).map(row => row.text), ...next.filter(row => row.group === group).map(row => row.text)]);
}

// `title` is the executor's own one-line description; `deletes` lists what a Bash
// command removes; `complete` when every deletion was pinned to a path, `temporary`
// when besides that all of it is the session's scratch files. For the App, which shows
// no command: `detail` says in plain lines what the step touches
// (what it deletes and what it sends, the file, or one line per argument), never JSON.
export function approvalCard(tool: string, input: Record<string, unknown>, hitPattern?: string, options: { deletionHit?: boolean; cwd?: string } = {}): { title: string; deletes: string; complete: boolean; temporary: boolean; body: string; preview: string; detail: string } {
  const agyTool = tool.startsWith('agy:') ? tool.slice(4) : undefined;
  const value = redactValue(input);
  const { file_path: path, content, old_string: old, new_string: next, edits, command } = value;
  const card: Card = { language: '' };
  let generic = false;
  const found = tool === 'Bash' && typeof command === 'string' ? deletionsOf(command, options.cwd) : { targets: [], unknown: false };
  const listed = found.targets.slice(0, 8).map(shownPath), more = found.targets.length - listed.length;
  const unlisted = found.unknown || options.deletionHit === true && !found.targets.length;
  // Only a session's own scratch files (「这种就告诉我是删除临时文件，
  // 不需要告诉我具体命令」): one plain line.
  const temporary = !unlisted && !more && found.targets.length > 0 && found.targets.every(target => /^(?:草稿目录|刚建的临时目录)(?:\/|$)/.test(target));
  // The App shows no command: its lines say what is unknown instead of pointing below, and a
  // command too tangled to read gets the line only when it names a way to delete.
  const deleteLines = (escape: (text: string) => string, app = false) => temporary
    ? [say().approvalDeleteTemporary(listed.map(escape).join('、'))]
    : found.targets.length
    ? [say().approvalDeleteIrreversible, ...listed.map(target => '- ' + escape(target)), ...(more ? [say().approvalMoreTargets(more)] : []), ...(unlisted ? [app ? APP_UNLISTED_MORE() : say().approvalUncertainMore] : [])]
    : unlisted && (options.deletionHit === true || mayDelete(String(command))) ? [say().approvalDeleteUnknown(app ? APP_UNLISTED() : UNLISTED())] : [];
  const deletes = deleteLines(discordText).join('\n');
  const complete = found.targets.length > 0 && !more && !unlisted;
  const description = tool === 'Bash' && typeof value.description === 'string' ? plainText(value.description) : '';
  const title = description ? discordText(description) : '';
  const diff = (old: string, next: string): Diff => ({ old: old ? linesOf(old) : [], next: next ? linesOf(next) : [] });
  if (tool === 'Bash' && typeof command === 'string') { card.language = 'bash'; card.lines = linesOf(command); card.bash = true; }
  else if (tool === 'Write' && typeof path === 'string' && typeof content === 'string') {
    card.target = say().approvalWrite(shorten(inline(path), 280), countLines(content), !!content);
    if (content) card.lines = linesOf(content);
  } else if (tool === 'Edit' && typeof path === 'string' && typeof old === 'string' && typeof next === 'string') {
    card.target = say().approvalEdit(shorten(inline(path), 280), value.replace_all === true);
    card.language = 'diff'; card.diffs = [diff(old, next)];
  } else if (tool === 'MultiEdit' && typeof path === 'string' && Array.isArray(edits) && edits.every(edit => edit && typeof edit.old_string === 'string' && typeof edit.new_string === 'string')) {
    card.target = say().approvalMultiEdit(shorten(inline(path), 280), edits.length);
    card.language = 'diff'; card.diffs = edits.map(edit => diff(edit.old_string, edit.new_string));
  } else if (tool === 'Read' && typeof path === 'string') card.target = say().approvalRead(shorten(inline(path), 280));
  else {
    generic = true;
    card.target = say().approvalTool(shorten(inline(redact(agyTool ?? tool)), 280));
    card.lines = Object.entries(value).flatMap(([key, value]) => {
      const text = shorten(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value), 500);
      return typeof value === 'string' && text.includes('\n') ? [key + ':', ...text.split('\n').map(line => '  ' + line)] : [`${key}: ${text}`];
    });
  }
  const hit = hitPattern === undefined ? undefined : inputHit(hitPattern, value);
  if (hit) card.hit = excerpt(hit);
  const plain = [...deleteLines(text => text), card.target?.replace(/`/g, ''), card.hit && say().approvalHit(card.hit),
    ...(card.diffs ? joinedDiffs(card.diffs) : card.bash ? [command as string] : card.lines ?? [])].filter(line => line !== undefined).join('\n');
  const preview = shorten(plain, CARD_PREVIEW_LIMIT);
  const args = Object.entries(value);
  const removal = card.bash ? deleteLines(text => text, true) : [];
  const detail = (card.bash ? fitDetail([...removal, ...sentLines(command as string, DETAIL_LIMIT - removal.join('\n').length)]) : generic
    ? [...(agyTool && card.target ? [card.target.replace(/`/g, '')] : []), ...args.slice(0, DETAIL_ARGS).map(([key, arg]) => `${inline(key)}：${shorten(inline(typeof arg === 'string' ? arg : JSON.stringify(arg) ?? String(arg)), 120)}`),
      ...(args.length > DETAIL_ARGS ? [say().approvalMoreItems(args.length - DETAIL_ARGS)] : [])]
    : [card.target!.replace(/`/g, '')]).join('\n');
  const header = [card.target, card.hit && say().approvalHitCode(card.hit)].filter(Boolean).join('\n');
  const budget = CARD_BODY_LIMIT - title.length - (deletes ? deletes.length + 1 : 0) - header.length - card.language.length - 12;
  let lines: string[] | undefined, note: string | undefined;
  if (card.diffs) lines = fitDiff(card.diffs.map(d => ({ old: d.old.map(safeBlock), next: d.next.map(safeBlock) })), budget);
  else if (card.lines) ({ lines, note } = fitLines(card.lines.map(safeBlock), budget, card.bash ? Infinity : 30));
  // Discord shows a fence around nothing but blanks as literal backticks.
  const block = lines?.join('\n').trim() ? `\`\`\`${card.language}\n${lines.join('\n')}\n\`\`\`` : undefined;
  return { title, deletes, complete, temporary, body: [header || undefined, block, note].filter(part => part !== undefined).join('\n'), preview, detail };
}
