import { commandName } from '../platform/legacy-brand.ts';
import { packageCommand, releaseCommand, sshCommandIndex } from './release-guard.ts';
import { exportGitConfig, gitConfigAlias, gitRule } from './git-command-guard.ts';
import { githubRepositoryWrite, githubWriteRule } from './github-write-guard.ts';
import { readDeletionScript, scriptDelete } from './script-delete.ts';
export { scriptDelete } from './script-delete.ts';
export { APPROVAL_RESET, DAEMON_UNREACHABLE, OWNER_SILENT, HOOK_TIMEOUT, OWNER_UNREACHABLE, OWNER_REJECTED } from './guard-messages.ts';
import { callName } from './personal.ts';
import { say } from '../l10n/index.ts';
import { settingsGuardRules } from '../settings/items.ts';
import { basename } from 'node:path';
import type { ToolConfig } from '../config/index.ts';
import { guardPackRules, type GuardPackOptions } from './guard-pack.ts';
import { compile, type GuardFile, type GuardRule } from './guard-file.ts';
export { guardPath, parseGuard, readGuard, validGuardPattern, writeGuard, type GuardFile, type GuardRule } from './guard-file.ts';
// `flow`: the command runs an `aiw flow` pipeline, whose seats are in its flow file (dispatch-scan.ts readFlow).
export type GuardMatch = { id: string; label: string; seats?: string[]; flow?: true };
// `id`: a config rule may keep a fixed name (approvals and logs name it); otherwise `config:<index>`.
export type UserGuardRule = { id?: string; label: string; tool: string; command?: string; input?: string; why?: string };

export const GUARD_UNAVAILABLE = '守卫规则不可用';

// Extra time over the approval TTL for the daemon's expiry answer to arrive.
export const HOOK_GRACE_MS = 5_000;
// Claude's own hook timeout leaves this margin so the hook always answers first:
// a hook killed by Claude counts as a non-blocking error and lets the tool run.
export const AGENT_TIMEOUT_MARGIN_S = 60;

// Names where the owner approved: Heya or Discord; unknown, neither.
export const ownerApproved = (via?: unknown): string =>
  `这条命令命中了守卫规则，${callName()}已${via === 'app' ? '在 Heya 审批中' : via === 'discord' ? '在 Discord 审批中' : ''}批准，现在执行。`;
export const MODEL_REVIEWED = '这条操作已经过 heya 的复核，现在执行。';

const bash = '^Bash$';
// Core rules apply to every installation. The separate default pack can be disabled in config.
export const DEFAULT_RULES: GuardRule[] = [
  // Closing a task asks the owner first (owner decision 2026-10-22); hook-server
  // handles this rule itself. It comes first so that a command chaining it with
  // another guarded command is refused outright instead of being approved as a whole.
  { id: 'task-close', get label() { return say().approvalCloseLabel; }, tool: bash, command: String.raw`^heya\s+task\s+close\b`,
    get why() { return say().approvalCloseWhy; } },
  { id: 'autopilot-on', get label() { return say().approvalAutopilotLabel; }, tool: bash, builtin: 'autopilot-on', get why() { return say().approvalAutopilotWhy; } },
  { id: 'schedule-add', get label() { return say().approvalScheduleLabel; }, tool: bash, command: String.raw`^heya\s+schedule\s+add\b`,
    get why() { return say().approvalScheduleWhy; } },
  // Git rules parse the real subcommand, so a commit message mentioning
  // "push -f" is not a force push.
  { id: 'github-write', label: '写入 GitHub', tool: bash, builtin: 'github-write',
    get why() { return say().approvalGitHubWriteWhy; } },
  { id: 'git-force-push', get label() { return say().approvalForcePushLabel; }, tool: bash, builtin: 'git-force-push',
    get why() { return say().approvalForcePushWhy; } },
  { id: 'git-reset-hard', label: 'git reset --hard', tool: bash, builtin: 'git-reset-hard',
    get why() { return say().approvalResetWhy; } },
  { id: 'git-clean', label: 'git clean', tool: bash, builtin: 'git-clean',
    get why() { return say().approvalCleanWhy; } },
  { id: 'keychain-read', get label() { return say().approvalKeychainLabel; }, tool: bash,
    command: String.raw`^security\s+find-(?:generic|internet)-password\b.*\s-[A-Za-z]*[wg][A-Za-z]*(?:\s|$)`,
    get why() { return say().approvalKeychainWhy; } },
  { id: 'sudo', label: 'sudo', tool: bash, command: '^sudo\\b', get why() { return say().approvalSudoWhy; } },
  // ssh's remote command is one argument the shell splitter does not open, so
  // `ssh host 'sudo …'` slipped past the rule above; rsync's
  // --rsync-path and scp's -S run a program on the other machine the same way.
  { id: 'remote-sudo', get label() { return say().approvalRemoteSudoLabel; }, tool: bash, command: String.raw`^(?:ssh|rsync|scp)\b.*\bsudo\b`,
    get why() { return say().approvalRemoteSudoWhy; } },
  { id: 'release', get label() { return say().approvalReleaseLabel; }, tool: bash, builtin: 'release', get why() { return say().approvalReleaseWhy; } },
  { id: 'repository-write', get label() { return say().approvalRepositoryWriteLabel; }, tool: bash, builtin: 'repository-write', get why() { return say().approvalRepositoryWriteWhy; } },
];

// The card's reason: what the rule hit and, in plain words, what the step would do.
// A rule's own `why` when it has one, otherwise one sentence for its kind.
export function ruleWhy(rule: Pick<GuardRule, 'id' | 'label' | 'why' | 'command' | 'input'>): string {
  return `命中「${rule.label}」，${ruleEffect(rule)}`;
}
// The sentence alone, for the App (: the card's title is the
// rule's name). Made here rather than cut off ruleWhy's line, so nothing depends on its first words.
export function ruleEffect(rule: Pick<GuardRule, 'id' | 'why' | 'input'>): string {
  if (rule.why) return rule.why;
  if (rule.id.startsWith('tool:')) return say().approvalRuleToolWhy;
  if (rule.input !== undefined) return say().approvalRuleInputWhy;
  return say().approvalRuleCustomWhy;
}

// ---- Shell parsing --------------------------------------------------------

class Unparseable extends Error {}
const SEPARATORS = new Set([';', '&', '|', '\n', '(', ')']);

// Split a shell command into simple commands (argv arrays). Quoted text stays
// data; command substitutions and `sh -c` strings are parsed recursively.
// Throws Unparseable on anything it cannot follow, which callers treat as a
// match so that the owner decides.
export function simpleCommands(source: string, depth = 0, stdin?: (argv: string[], body: string) => void): string[][] {
  if (depth > 8) throw new Unparseable();
  const commands: string[][] = [];
  let argv: string[] = [], word = '', inWord = false;
  const pendingHeredocs: { tag: string; strip: boolean; quoted: boolean; recipient: string[] }[] = [];
  const flushWord = () => { if (inWord) argv.push(word); word = ''; inWord = false; };
  const flushCommand = () => { flushWord(); if (argv.length) commands.push(argv); argv = []; };
  const nested = (body: string) => { for (const command of simpleCommands(body, depth + 1, stdin)) commands.push(command); };
  let i = 0;
  const closing = (open: number): number => {
    // Return index of the ')' closing the '(' before `open`, respecting quotes.
    let level = 1, j = open;
    while (j < source.length) {
      const c = source[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'") { const end = source.indexOf("'", j + 1); if (end < 0) throw new Unparseable(); j = end + 1; continue; }
      if (c === '"') {
        j++;
        while (j < source.length && source[j] !== '"') j += source[j] === '\\' ? 2 : 1;
        if (j >= source.length) throw new Unparseable();
        j++; continue;
      }
      if (c === '(') level++;
      else if (c === ')' && --level === 0) return j;
      j++;
    }
    throw new Unparseable();
  };
  const backtick = (start: number): number => {
    let j = start;
    while (j < source.length && source[j] !== '`') j += source[j] === '\\' ? 2 : 1;
    if (j >= source.length) throw new Unparseable();
    return j;
  };
  while (i < source.length) {
    const c = source[i];
    // ANSI-C and translated quotes have expansion rules this parser does not implement.
    if (c === '$' && (source[i + 1] === "'" || source[i + 1] === '"')) throw new Unparseable();
    if (c === '\\') {
      if (source[i + 1] === '\n') { i += 2; continue; }
      if (i + 1 >= source.length) throw new Unparseable();
      word += source[i + 1]; inWord = true; i += 2; continue;
    }
    if (c === "'") {
      const end = source.indexOf("'", i + 1);
      if (end < 0) throw new Unparseable();
      word += source.slice(i + 1, end); inWord = true; i = end + 1; continue;
    }
    if (c === '"') {
      i++; inWord = true;
      while (i < source.length && source[i] !== '"') {
        if (source[i] === '\\' && i + 1 < source.length) { word += source[i + 1]; i += 2; continue; }
        if (source[i] === '$' && source[i + 1] === '(') {
          const end = closing(i + 2); nested(source.slice(i + 2, end)); word += '$()'; i = end + 1; continue;
        }
        if (source[i] === '`') { const end = backtick(i + 1); nested(source.slice(i + 1, end)); i = end + 1; continue; }
        word += source[i]; i++;
      }
      if (i >= source.length) throw new Unparseable();
      i++; continue;
    }
    if (c === '$' && source[i + 1] === '(') {
      const end = closing(i + 2); nested(source.slice(i + 2, end)); word += '$()'; inWord = true; i = end + 1; continue;
    }
    if (c === '`') { const end = backtick(i + 1); nested(source.slice(i + 1, end)); inWord = true; i = end + 1; continue; }
    if ((c === '<' || c === '>') && source[i + 1] === '(') {
      flushWord(); const end = closing(i + 2); nested(source.slice(i + 2, end)); i = end + 1; continue;
    }
    if (c === '<' && source[i + 1] === '<' && source[i + 2] !== '<') {
      // Heredoc: the body is data and is skipped when the line ends.
      flushWord();
      let j = i + 2; const strip = source[j] === '-'; if (strip) j++;
      while (source[j] === ' ' || source[j] === '\t') j++;
      let tag = '', quoted = false;
      while (j < source.length && !/[\s;&|()<>]/.test(source[j])) {
        if (source[j] === "'" || source[j] === '"') {
          const end = source.indexOf(source[j], j + 1); if (end < 0) throw new Unparseable();
          tag += source.slice(j + 1, end); j = end + 1; quoted = true;
        } else if (source[j] === '\\') { tag += source[j + 1] ?? ''; j += 2; quoted = true; }
        else { tag += source[j]; j++; }
      }
      if (!tag) throw new Unparseable();
      pendingHeredocs.push({ tag, strip, quoted, recipient: argv });
      i = j; continue;
    }
    if (c === '#' && !inWord) {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end; continue;
    }
    if (c === '\n' && pendingHeredocs.length) {
      flushCommand();
      let j = i + 1;
      for (const { tag, strip, quoted, recipient } of pendingHeredocs) {
        const body: string[] = [];
        for (;;) {
          if (j >= source.length) throw new Unparseable();
          const end = source.indexOf('\n', j), line = source.slice(j, end < 0 ? source.length : end);
          j = end < 0 ? source.length : end + 1;
          if ((strip ? line.replace(/^\t+/, '') : line) === tag) break;
          body.push(line);
        }
        if (stdin) recipient.push('\0stdin', body.join('\n'));
        // An unquoted delimiter still expands $(...) and `...` in the body.
        if (!quoted) for (const code of substitutions(body.join('\n'))) nested(code);
      }
      pendingHeredocs.length = 0;
      i = j; continue;
    }
    if (SEPARATORS.has(c) || c === '{' && !inWord && (source[i + 1] === ' ' || source[i + 1] === '\n') || c === '}' && !inWord) {
      flushCommand(); i++; continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { flushWord(); i++; continue; }
    if (source.slice(i, i + 3) === '<<<') { flushWord(); argv.push('\0stdin'); i += 3; continue; }
    if ((c === '<' || c === '>') && !inWord) {
      // Redirection: drop the operator; the target becomes a separate word but
      // is removed below because it follows a redirect marker.
      flushWord();
      let j = i + 1; while (source[j] === '>' || source[j] === '&' || source[j] === '|') j++;
      argv.push('\0redirect'); i = j; continue;
    }
    if (/\d/.test(c) && !inWord && (source[i + 1] === '>' || source[i + 1] === '<')) { i++; continue; }
    word += c; inWord = true; i++;
  }
  if (pendingHeredocs.length) throw new Unparseable();
  flushCommand();
  // Remove redirect markers and their targets.
  return commands.map(command => {
    const out: string[] = [];
    for (let k = 0; k < command.length; k++) {
      if (command[k] === '\0stdin') { stdin?.(out, command[++k] ?? ''); continue; }
      if (command[k] === '\0redirect') { k++; continue; }
      out.push(command[k]);
    }
    return out;
  }).filter(command => command.length);
}

// Command substitutions in heredoc text, where quotes are literal characters.
function substitutions(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '$' && text[i + 1] === '(') {
      let level = 1, j = i + 2;
      for (; j < text.length && level; j++) { if (text[j] === '(') level++; else if (text[j] === ')') level--; }
      if (level) throw new Unparseable();
      found.push(text.slice(i + 2, j - 1)); i = j - 1;
    } else if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end < 0) throw new Unparseable();
      found.push(text.slice(i + 1, end)); i = end;
    }
  }
  return found;
}

const WRAPPER_OPTIONS_WITH_VALUE: Record<string, Set<string>> = {
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']), nice: new Set(['-n', '--adjustment']), timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  xargs: new Set(['-I', '-J', '-R', '-S', '-n', '-P', '-L', '-d', '-E', '-s', '-a']), sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']),
  nohup: new Set(), time: new Set(['-o']), command: new Set(), builtin: new Set(), exec: new Set(['-a']), caffeinate: new Set(['-t', '-w']),
};
const INTERPRETERS = /^(?:python(?:\d+(?:\.\d+)?)?|node|ruby|perl|bash|sh|zsh|dash|ksh|osascript)$/;
const SHELLS = /^(?:bash|sh|zsh|dash|ksh)$/;

// Shell reserved words that may precede a command in a list.
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);

export type Normalized = { argv: string[]; sudo: boolean; configAlias?: boolean };
// Whether env's own options (before its program) ask it to split a string: -S anywhere in a
// cluster of short options (-u, -C and -P take the rest as their value), or --split-string.
function envSplits(rest: string[]): boolean {
  for (let k = 1; k < rest.length; k++) {
    const word = rest[k]!;
    if (word === '--') return false;
    if (word === '--split-string' || word.startsWith('--split-string=')) return true;
    if (word.startsWith('--')) { if (['--unset', '--chdir'].includes(word)) k++; continue; }
    if (!word.startsWith('-') || word === '-') return false;
    for (let c = 1; c < word.length; c++) {
      const flag = word[c]!;
      if (flag === 'S') return true;
      if ('uCP'.includes(flag)) { if (c === word.length - 1) k++; break; }
    }
  }
  return false;
}
// Strip assignments, reserved words, wrappers and interpreters. Returns the
// candidate argvs (program first, as basename) and nested shell strings.
// After a wrapper (env, xargs, sudo …) every later word may be the program:
// option syntax varies by implementation, so all positions are candidates.
export function normalize(argv: string[], nestedOut: string[] | ((command: string, config: ReadonlyMap<string, string>) => void), depth = 0, inspect?: (argv: string[]) => void,
  inheritedConfig?: ReadonlyMap<string, string>): Normalized[] {
  const config = new Map(inheritedConfig);
  const enqueue = (command: string) => typeof nestedOut === 'function' ? nestedOut(command, config) : nestedOut.push(command);
  if (depth > 4) throw new Unparseable();
  let rest = argv.slice(), sudo = false;
  for (let guard = 0; guard < 32 && rest.length; guard++) {
    inspect?.(rest);
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(rest[0]);
    if (assignment) {
      if (assignment[1].startsWith('GIT_CONFIG_')) config.set(assignment[1], assignment[2]);
      rest.shift();
      continue;
    }
    if (RESERVED.has(rest[0])) { rest.shift(); continue; }
    const program = basename(rest[0]);
    if (program === 'aiw') {
      const call = classifyAiw([program, ...rest.slice(1)]);
      if (call?.kind === 'wrapper') return normalize(call.inner, nestedOut, depth + 1, inspect, config);
    }
    // find paths and patterns are data. Only its -exec family launches a command.
    if (program === 'find') {
      const calls = rest.flatMap((word, i) => {
        if (!['-exec', '-execdir', '-ok', '-okdir'].includes(word) || !rest[i + 1]) return [];
        const end = rest.findIndex((value, k) => k > i && [';', '+'].includes(value));
        return normalize(rest.slice(i + 1, end < 0 ? undefined : end), nestedOut, depth + 1, inspect, config);
      });
      return [{ argv: [program, ...rest.slice(1)], sudo }, ...calls.map(call => call.argv[0] === 'aiw' ? { ...call, argv: ['aiw', '--dynamic-arguments'] } : call)];
    }
    if (['arch', 'taskpolicy', 'script'].includes(program)) {
      const values = program === 'arch' ? new Set(['-arch', '-env', '-e', '-u', '-d']) : program === 'taskpolicy' ? new Set(['-d', '-g', '-t', '-l', '-p', '-c', '-S', '-m', '-j']) : new Set(['-t']);
      let k = 1;
      const data = new Set<number>(); // option values and script's transcript: never the program
      while (k < rest.length && rest[k].startsWith('-')) { const arg = rest[k++]; if (arg === '--') break; if (values.has(arg)) data.add(k++); }
      if (program === 'script') data.add(k++); // transcript filename precedes the command
      const parsed = k < rest.length ? normalize(rest.slice(k), nestedOut, depth + 1, inspect, config) : [{ argv: [program, ...rest.slice(1)], sudo }];
      // Options not listed above (taskpolicy -P is real, not in its manual): any later word may be the program.
      const guessed = rest.flatMap((word, j) => j === 0 || j === k || data.has(j) || word.startsWith('-') ? [] : normalize(rest.slice(j), nestedOut, depth + 1, undefined, config));
      if (parsed.length + guessed.length > 64) throw new Unparseable();
      return [...parsed, ...guessed];
    }
    // env -S splits a string by rules of its own (quotes, \_ for a space), in any spelling:
    // -S, -vS, '-Sprog …', --split-string. What it runs is not read here: a dispatch
    // is refused as unconfirmable, anything else goes to the unparseable path.
    if (program === 'env' && envSplits(rest)) {
      if (rest.some(word => word.includes('aiw'))) return [{ argv: ['aiw', '--dynamic-arguments'], sudo }];
      throw new Unparseable();
    }
    if (program in WRAPPER_OPTIONS_WITH_VALUE) {
      if (program === 'sudo') sudo = true;
      const withValue = WRAPPER_OPTIONS_WITH_VALUE[program];
      const words = rest.slice(1);
      rest.shift();
      while (rest.length && rest[0].startsWith('-') && rest[0] !== '-') {
        const option = rest.shift()!;
        if (option === '--') break;
        if (program === 'env') {
          if (option === '-i' || option === '--ignore-environment') config.clear();
          const unset = option === '-u' || option === '--unset' ? rest[0] : /^--unset=(.+)$/.exec(option)?.[1];
          if (unset !== undefined) config.delete(unset);
        }
        if (withValue.has(option)) rest.shift();
      }
      if (program === 'timeout' && rest.length) rest.shift();
      while (program === 'env' && rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) {
        const assignment = rest.shift()!;
        const equals = assignment.indexOf('=');
        if (assignment.startsWith('GIT_CONFIG_')) config.set(assignment.slice(0, equals), assignment.slice(equals + 1));
      }
      // The parsed reading first; dangerToolRules relies on it.
      const candidates = rest.length ? normalize(rest, nestedOut, depth + 1, inspect, config) : [];
      words.forEach((word, k) => {
        if (word.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || k === words.length - rest.length) return;
        // A guessed position keeps its nested shell strings too (sh -c '…' after an unknown option).
        candidates.push(...normalize(words.slice(k), nestedOut, depth + 1, undefined, config));
      });
      // xargs appends or substitutes (-I, -J) words not visible in this command, at any guessed
      // position as well. Bare aiw is help only outside it.
      if (program === 'xargs') for (const candidate of candidates) {
        if (candidate.argv[0] === 'aiw' && !candidate.argv.includes('--dynamic-arguments')) candidate.argv.push('--dynamic-arguments');
      }
      if (candidates.length > 64) throw new Unparseable();
      return candidates.length ? candidates.map(candidate => ({ ...candidate, sudo: sudo || candidate.sudo })) : [{ argv: [], sudo }];
    }
    const packaged = packageCommand(program, rest);
    if (packaged) {
      const original = { argv: [program, ...rest.slice(1)], sudo };
      if (typeof packaged === 'string') { enqueue(packaged); return [original]; }
      return [original, ...normalize(packaged, nestedOut, depth + 1, inspect, config).map(call => ({ ...call, sudo: sudo || call.sudo }))];
    }
    if (program === 'eval') { enqueue(rest.slice(1).join(' ')); return [{ argv: [], sudo }]; }
    if (SHELLS.test(program)) {
      const index = rest.findIndex((arg, k) => k > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
      if (index > 0) { if (rest[index + 1] !== undefined) enqueue(rest[index + 1]); return [{ argv: [], sudo }]; }
    }
    if (INTERPRETERS.test(program)) {
      let k = 1;
      while (k < rest.length && rest[k].startsWith('-')) {
        // Inline code of another language is not shell; like a script file it
        // is out of the guard's reach (see design: the guard is not a sandbox).
        if (/^-[ce]$/.test(rest[k])) return [{ argv: [], sudo }];
        if (/^-[mW]$/.test(rest[k])) k++;
        k++;
      }
      if (k < rest.length) { rest = rest.slice(k); continue; }
    }
    break;
  }
  if (rest.length) rest[0] = commandName(rest[0]);
  const aiw = classifyAiw(rest);
  if (aiw?.kind === 'wrapper') return [{ argv: rest, sudo }, ...normalize(aiw.inner, nestedOut, depth + 1, inspect, config).map(item => ({ ...item, sudo: sudo || item.sudo }))];
  return [{ argv: rest, sudo, ...(rest[0] === 'git' && gitConfigAlias(config) ? { configAlias: true } : {}) }];
}

function argvRule(argv: string[], rule: NonNullable<GuardRule['argv']>): boolean {
  if (argv[0] !== rule.program) return false;
  const tokens = new Set(argv.slice(1));
  if (!rule.all.every(token => tokens.has(token))) return false;
  return !rule.unless.some(set => set.every(token => tokens.has(token)));
}


export type GuardHit = { text: string; index: number; length: number };
export function inputHit(pattern: string, input: unknown): GuardHit | undefined {
  const regex = compile(pattern);
  // A rule of lookaheads only matches no text; retried on each leaf it can take quadratic time.
  if (!regex.exec(canonicalJson(input))?.[0]) return;
  let leaves = 0;
  function visit(value: unknown, depth: number): GuardHit | undefined {
    if (depth > 8 || leaves >= 200) return;
    if (value === null || typeof value !== 'object') leaves++;
    if (typeof value === 'string') {
      const match = regex.exec(value);
      if (match?.[0]) return { text: value, index: match.index, length: match[0].length };
    } else if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) {
        const hit = visit(child, depth + 1);
        if (hit) return hit;
        if (leaves >= 200) break;
      }
    }
  }
  return visit(input, 0);
}

import { classifyAiw, aiwSeat } from './aiw-command.ts';
export { AIW_ROLES } from './aiw-command.ts';

const aiwDispatch = (argv: string[]) => ['dispatch', 'invalid'].includes(classifyAiw(argv)?.kind ?? '');
// `aiw flow …` dispatches to the seats its flow file names; only `aiw flow status <dir>` reads and dispatches nothing.
const aiwFlow = (argv: readonly string[]) => classifyAiw(argv)?.kind === 'flow';
// A `heya computer dispatch <computer> <seat> <project> <promptfile>` call's seat:
// a cross-machine dispatch runs an agent on another Mac, so it asks the owner the
// same way `aiw <seat>` does (and dispatch-scan reads its prompt file first).
export const remoteDispatchSeat = (argv: readonly string[]): string | undefined =>
  argv[0] === 'heya' && argv[1] === 'computer' && argv[2] === 'dispatch' && !!argv[4] && !argv[4].startsWith('-') ? argv[4] : undefined;
// The `aiw <seat> …` calls in a Bash command, each with the index of the
// top-level simple command it is in (-1 inside `$(…)`, `sh -c` or eval), and
// how many top-level simple commands there are; undefined when unparseable.
type DispatchCalls = { calls: { argv: string[]; top: number }[]; commands: number } | undefined;
function dispatchCalls(command: string, match: (argv: string[]) => boolean): DispatchCalls {
  try {
    const calls: { argv: string[]; top: number }[] = [], seen = new Set<string>(), top = simpleCommands(command), queue: string[] = [];
    const add = (argv: string[], index: number, nested: string[]) => {
      for (const candidate of normalize(argv, nested)) {
        const key = `${index}\0${JSON.stringify(candidate.argv)}`;
        if (match(candidate.argv) && !seen.has(key)) { seen.add(key); calls.push({ argv: candidate.argv, top: index }); }
      }
    };
    top.forEach((argv, index) => add(argv, index, queue));
    for (let n = 0; queue.length; n++) {
      if (n > 64) throw new Unparseable();
      for (const argv of simpleCommands(queue.shift()!)) add(argv, -1, queue);
    }
    return { calls, commands: top.length };
  } catch (error) {
    if (!(error instanceof Unparseable)) throw error;
    return undefined;
  }
}
export function aiwCalls(command: string): DispatchCalls { return dispatchCalls(command, aiwDispatch); }
export function flowCalls(command: string): DispatchCalls { return dispatchCalls(command, aiwFlow); }
// Actual invocation positions, before environment wrappers and paths are stripped.
// Speculative wrapper candidates remain useful for matching, but are not source evidence.
export function commandInvocations(command: string): string[][] {
  const invocations: string[][] = [], queue = [command];
  for (let n = 0; queue.length; n++) {
    if (n > 64) throw new Unparseable();
    for (const argv of simpleCommands(queue.shift()!)) {
      const nested: string[] = [];
      normalize(argv, nested, 0, words => invocations.push([...words]));
      queue.push(...nested);
    }
  }
  return invocations;
}
// The `heya computer dispatch <computer> <seat> …` calls, same shape as aiwCalls, so
// dispatch-scan can read a cross-machine dispatch's prompt file before it leaves.
export function remoteDispatchCalls(command: string): DispatchCalls { return dispatchCalls(command, argv => remoteDispatchSeat(argv) !== undefined); }

// Every simple command of a Bash command line, following `sh -c` and eval strings, each
// with wrappers (env, nice, sudo, timeout…) taken off; undefined when unparseable.
export function commandTexts(command: string): string[][] | undefined {
  const texts: string[][] = [];
  try {
    const queue = [command];
    for (let n = 0; queue.length; n++) {
      if (n > 64) throw new Unparseable();
      for (const argv of simpleCommands(queue.shift()!)) {
        const nested: string[] = [];
        texts.push(...normalize(argv, nested).map(text => text.argv));
        queue.push(...nested);
      }
    }
  } catch (error) {
    if (!(error instanceof Unparseable)) throw error;
    return undefined;
  }
  return texts;
}

// Evaluate rules against one tool call. Returns the first match or undefined.
export const unregisteredAgyTool = (name: string): GuardMatch | undefined =>
  name.startsWith('agy:') ? { id: 'agy-unknown-tool', label: '未登记的 Antigravity 工具' } : undefined;

export function matchGuard(file: GuardFile, toolName: string, toolInput: unknown): GuardMatch | undefined {
  const rules = file.rules.filter(rule => compile(rule.tool).test(toolName));
  if (!rules.length) return;
  const json = canonicalJson(toolInput);
  for (const rule of rules) if (rule.input !== undefined && compile(rule.input).test(json)) return { id: rule.id, label: rule.label };
  const commandRules = rules.filter(rule => rule.input === undefined);
  if (!commandRules.length) return;
  const command = toolInput !== null && typeof toolInput === 'object' ? (toolInput as Record<string, unknown>).command : undefined;
  if (typeof command !== 'string') return;
  // Every simple command, following `sh -c` and eval strings.
  const texts: Normalized[] = [], remote: Normalized[] = [];
  try {
    const queue: { command: string; remote: boolean; config?: ReadonlyMap<string, string> }[] = [{ command, remote: false }];
    for (let n = 0; queue.length; n++) {
      if (n > 64) throw new Unparseable();
      const item = queue.shift()!;
      const config = new Map(item.config);
      for (const argv of simpleCommands(item.command)) {
        const first = argv.findIndex(word => !RESERVED.has(word));
        if (argv[first] === 'export') exportGitConfig(argv.slice(first + 1), config);
        if (argv[first] === 'unset') for (const name of argv.slice(first + 1)) config.delete(name);
        const calls = normalize(argv, (command, config) => queue.push({ command, config, remote: item.remote }), 0, undefined, config);
        (item.remote ? remote : texts).push(...calls);
        if (commandRules.some(rule => rule.builtin === 'release' || rule.builtin === 'repository-write'))
          for (const call of calls) {
            const start = sshCommandIndex(call.argv);
            if (start !== undefined) queue.push({ command: call.argv.slice(start).join(' '), remote: true });
          }
      }
    }
  } catch (error) {
    if (!(error instanceof Unparseable)) throw error;
    return { id: 'unparseable', label: say().approvalUnparseableLabel };
  }
  for (const rule of commandRules) {
    if (rule.builtin === 'aiw-seat') {
      const seats = texts.filter(({ argv }) => aiwDispatch(argv)).map(({ argv }) => aiwSeat(argv));
      for (const { argv } of texts) { const remote = remoteDispatchSeat(argv); if (remote) seats.push(remote); }
      if (texts.some(({ argv }) => aiwFlow(argv))) return { id: rule.id, label: rule.label, seats, flow: true };
      if (seats.length) return { id: rule.id, label: rule.label, seats };
      continue;
    }
    for (const { argv, sudo, configAlias } of (rule.builtin === 'release' || rule.builtin === 'repository-write' ? [...texts, ...remote] : texts)) {
      if (rule.id === 'sudo' && sudo) return { id: rule.id, label: rule.label };
      if (!argv.length) continue;
      if (rule.builtin === 'autopilot-on' && argv[0] === 'heya' && argv[1] === 'task' && argv[2] === 'start' && argv.slice(3).includes('--autopilot')
        || rule.builtin === 'github-write' && githubWriteRule(argv)
        || rule.builtin === 'release' && releaseCommand(argv)
        || rule.builtin === 'repository-write' && githubRepositoryWrite(argv)
        || rule.builtin !== undefined && gitRule(rule.builtin, argv, configAlias)) return { id: rule.id, label: rule.label };
      if (rule.argv && argvRule(argv, rule.argv)) return { id: rule.id, label: rule.label };
      if (rule.command !== undefined && compile(rule.command).test(argv.join(' '))) return { id: rule.id, label: rule.label };
    }
  }
}

// Shell syntax that simpleCommands reads past while still finding one command:
// outside quotes `;` `&` `|` `(` `)` `<` `>`, a newline, a backquote or `$`;
// inside double quotes `$` and backquotes, which expand there too. Single-quoted
// text is literal; elsewhere a backslash makes the next character literal. An
// unterminated quote counts as syntax. Comments get no special treatment.
function shellSyntax(command: string): boolean {
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") { if (c === "'") quote = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (quote === '"') {
      if (c === '"') quote = '';
      else if (c === '$' || c === '`') return true;
    } else if (c === "'" || c === '"') quote = c;
    else if (';&|()<>\n`$'.includes(c)) return true;
  }
  return quote !== '';
}

// The whole Bash command as exactly one simple command: nothing nested, no wrapper,
// the program reduced to its basename. Anything else (lists, pipes, background,
// subshells, redirections, expansions, text the parser cannot follow) is undefined.
// `heya task close <id> [reason words…]` and a direct Feishu send are read so.
export function singleCommand(command: string): string[] | undefined {
  if (shellSyntax(command)) return;
  try {
    const commands = simpleCommands(command), nested: string[] = [];
    if (commands.length !== 1) return;
    const candidates = normalize(commands[0], nested);
    if (nested.length || candidates.length !== 1 || candidates[0].sudo) return;
    return candidates[0].argv;
  } catch (error) {
    if (!(error instanceof Unparseable)) throw error;
  }
}
export function taskCloseCommand(command: string): { id: number; reason: string } | undefined {
  const argv = singleCommand(command);
  if (!argv) return;
  if (argv[0] !== 'heya' || argv[1] !== 'task' || argv[2] !== 'close' || !/^[1-9]\d{0,8}$/.test(argv[3] ?? '')) return;
  return { id: Number(argv[3]), reason: argv.slice(4).join(' ').trim() };
}

// Same strict whole-command grammar as task-close; argv are shared with the CLI.
export function scheduleAddCommand(command: string): string[] | undefined {
  if (shellSyntax(command)) return;
  try {
    const commands = simpleCommands(command), nested: string[] = [];
    if (commands.length !== 1 || commandName(commands[0][0] ?? '') !== 'heya') return;
    const candidates = normalize(commands[0], nested);
    if (nested.length || candidates.length !== 1 || candidates[0].sudo) return;
    const argv = candidates[0].argv;
    if (argv[0] === 'heya' && argv[1] === 'schedule' && argv[2] === 'add') return argv.slice(2);
  } catch (error) { if (!(error instanceof Unparseable)) throw error; }
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonicalJson((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}

// ---- Rules from config.tools ---------------------------------------------

// Each danger tool's CLI is guarded when its program and all literal arguments
// appear. A more specific non-danger tool of the same program wins; an equally
// specific one makes the command indistinguishable, so no rule is derived and
// the persona's ask-first rule covers it.
export function dangerToolRules(tools: Record<string, ToolConfig>): GuardRule[] {
  const shapes = Object.entries(tools).map(([name, tool]) => {
    const [{ argv }] = normalize(tool.argv.map(arg => /^\{[^{}]+\}$/.test(arg) ? '\0placeholder' : arg), []);
    return { name, level: tool.level, program: argv[0], all: [...new Set(argv.slice(1).filter(arg => arg !== '\0placeholder'))] };
  }).filter(shape => shape.program && shape.program !== '\0placeholder');
  const rules: GuardRule[] = [];
  for (const danger of shapes.filter(shape => shape.level === 'danger')) {
    const others = shapes.filter(shape => shape.level !== 'danger' && shape.program === danger.program
      && danger.all.every(token => shape.all.includes(token)));
    if (others.some(shape => shape.all.length === danger.all.length)) continue;
    rules.push({ id: `tool:${danger.name}`, label: danger.name, tool: bash,
      argv: { program: danger.program, all: danger.all, unless: others.map(shape => shape.all) } });
  }
  return rules;
}

// Named config rules (an owner's own tools, with their own why) come before the danger
// tools' generic ones, so a step both match is shown with the named rule; the rest last.
export function buildGuard(tools: Record<string, ToolConfig>, user: readonly UserGuardRule[], ttlMs: number, options: GuardPackOptions & { seats?: boolean; review?: boolean } = {}): GuardFile {
  const custom = user.map((rule, index): GuardRule => ({ id: rule.id ?? `config:${index}`, label: rule.label, tool: rule.tool, ...(rule.why === undefined ? {} : { why: rule.why }),
    ...(rule.command === undefined ? {} : { command: rule.command }), ...(rule.input === undefined ? {} : { input: rule.input }) }));
  const named = custom.filter(rule => !rule.id.startsWith('config:')), numbered = custom.filter(rule => rule.id.startsWith('config:'));
  return { v: 1, ttlMs, rules: [...DEFAULT_RULES.slice(0, 1), ...(options.seats ? [{ id: 'aiw-seat', label: say().approvalDispatchLabel, tool: bash, builtin: 'aiw-seat' as const }] : []), ...DEFAULT_RULES.slice(1, -2), ...settingsGuardRules(), ...named, ...guardPackRules(options, named), ...dangerToolRules(tools), ...numbered, ...DEFAULT_RULES.slice(-2)], review: { enabled: options.review === true } };
}

const CHROME_REVIEW = new Set(['click', 'dblclick', 'type', 'fill', 'press', 'keyboard', 'check', 'uncheck', 'select', 'pick', 'paste', 'upload', 'form', 'batch']);
// Same parser and normalization as the guard; any script takes precedence over
// all review candidates in this Bash call. Unparseable is already guarded.
export function browserReview(file: GuardFile, tool: string, input: unknown, cwd = '.', readScript = readDeletionScript): 'review' | 'script' | 'delete' | 'both' | undefined {
  if (!file.review?.enabled || tool !== 'Bash' || input === null || typeof input !== 'object') return;
  const command = (input as Record<string, unknown>).command;
  if (typeof command !== 'string') return;
  let result: 'review' | undefined;
  try {
    const queue = [command];
    for (let n = 0; queue.length; n++) {
      if (n > 64) throw new Unparseable();
      for (const args of simpleCommands(queue.shift()!)) {
        const nested: string[] = [];
        for (const { argv } of normalize(args, nested)) {
          if (argv[0] !== 'chrome-use') continue;
          const sub = argv.slice(1).find(arg => !arg.startsWith('-'));
          if (sub === 'script' || sub === 'eval') return 'script';
          if (sub !== undefined && CHROME_REVIEW.has(sub)) result = 'review';
        }
        queue.push(...nested);
      }
    }
  } catch (error) { if (!(error instanceof Unparseable)) throw error; }
  // A browser step and a program delete in one call: neither policy covers both, so
  // no model decides it and the owner gets the card ('both').
  if (!scriptDelete(command, cwd, readScript).length) return result;
  return result === 'review' ? 'both' : 'delete';
}
