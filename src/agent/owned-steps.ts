import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, isAbsolute, sep } from 'node:path';
import { stableRoot } from '../release.ts';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { matchGuard, normalize, simpleCommands } from './guard.ts';
import type { GuardFile } from './guard-file.ts';
import { gitRule } from './git-command-guard.ts';
import { gitPushDisposition, verifiedRepositoryCommand } from './repository-guard.ts';
import { taskWorktree } from '../store/task-worktree.ts';

//: steps that only touch what is the owner's or the task's own
// are not carded; every one of these cards had been approved. Two kinds:
// - `git reset --hard` and `git clean` inside the task's own scratch worktree: a linked Git
//   worktree whose top level is the task's registered worktree, lies under the task's
//   directory, or is named `<repo>-wt-<task number>`. The live checkout (heya-live) is a linked
//   worktree too, so being linked is never enough.
// - a push written as `cd <dir> && git push <remote> <branch> …` to a non-default, unprotected
//   branch of the owner's private, non-fork repository. A lone `git push` was already verified
//   (repository-guard.ts); pushes to the default branch merge and so stay carded.
// Anything this cannot follow keeps the card.
export type Read = (file: string, args: string[], cwd: string) => Promise<string>;
const run = promisify(execFile);
const read: Read = async (file, args, cwd) => (await run(file, args, { cwd, timeout: 5_000 })).stdout.trim();
const RESET_RULES = new Set(['git-reset-hard', 'git-clean']);
// The checkout this daemon runs from (heya-live) is never a task's own, even if registered.
const RUNNING = stableRoot();
// Absolute, with no `.` or `..` segment: what the shell resolves is then what is checked.
const plainPath = (path: string) => isAbsolute(path) && !path.split('/').some(part => part === '.' || part === '..');

export type OwnedWorktrees = { taskDir: string; registered?: string };
type GitCall = { dir: string; argv: string[] };

export function ownedWorktrees(db: DatabaseSync, taskId: number, taskDir: string): OwnedWorktrees {
  const row = taskWorktree(db, taskId);
  return { taskDir, ...(row && row.removedAt === null ? { registered: row.path } : {}) };
}

// Whether `cd <dir> &&` is certain to run before what follows it: written at the top level (not
// in `$(…)`, a subshell or a group), at the start or after `;`, `&&` or a newline, with no `||`
// or subshell before it that could skip it.
export function certainCd(command: string, dir: string): boolean {
  let quote = '', depth = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === '$' && command[i + 1] === '(') { depth++; i++; continue; }
    if (c === ')') { if (!depth) return false; depth--; continue; }
    if (depth) continue;
    if (c === '(' || c === '{' || c === '`' || c === '|' && command[i + 1] === '|') return false;
    const before = command.slice(0, i).trimEnd();
    if ((before === '' || /(?:;|&&|\n)$/.test(before)) && command.startsWith(`cd ${dir}`, i)
      && /^\s*&&/.test(command.slice(i + 3 + dir.length))) return true;
  }
  return false;
}

// The Git calls `pick` selects and where each runs, or undefined when unclear: one certain
// `cd <absolute path>` at most, `git -C <path>` as the only global option, no Git environment
// overrides, no nested shells and no sudo.
function gitCalls(command: string, cwd: string, pick: (argv: string[]) => boolean): GitCall[] | undefined {
  let commands: string[][];
  try { commands = simpleCommands(command); } catch { return; }
  let base = cwd;
  const calls: GitCall[] = [];
  let moved = false;
  for (const argv of commands) {
    if (argv.some(word => /^(?:GIT_[A-Z_]*=|--git-dir|--work-tree)/.test(word))) return;
    if (['cd', 'pushd', 'popd'].includes(argv[0] ?? '')) {
      if (moved || argv[0] !== 'cd' || argv.length !== 2 || !plainPath(argv[1]!) || !certainCd(command, argv[1]!)) return;
      moved = true;
      base = argv[1]!;
      continue;
    }
    const nested: string[] = [];
    let normalized;
    try { normalized = normalize(argv, nested); } catch { return; }
    if (nested.length) return;
    for (const { argv: call, sudo } of normalized) {
      if (!pick(call)) continue;
      if (sudo || call[0] !== 'git') return;
      let dir = base, k = 1;
      while (call[k]?.startsWith('-')) {
        if (call[k] !== '-C' || call[k + 1] === undefined || !plainPath(call[k + 1]!)) return;
        dir = call[k + 1]!;
        k += 2;
      }
      calls.push({ dir, argv: ['git', ...call.slice(k)] });
    }
  }
  return calls.length ? calls : undefined;
}

export function resetDirectories(command: string, cwd: string): string[] | undefined {
  return gitCalls(command, cwd, argv => gitRule('git-reset-hard', argv) || gitRule('git-clean', argv))?.map(call => call.dir);
}

async function owned(dir: string, own: OwnedWorktrees, readCommand: Read): Promise<boolean> {
  try {
    const [gitDir, commonDir, top] = (await readCommand('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'], dir)).split('\n');
    if (!gitDir || !commonDir || !top || gitDir === commonDir) return false;
    const real = await realpath(top);
    if (real === await realpath(RUNNING).catch(() => RUNNING)) return false;
    const number = /-(\d+)$/.exec(basename(own.taskDir))?.[1];
    if (own.registered !== undefined && real === await realpath(own.registered).catch(() => '')) return true;
    const taskDir = await realpath(own.taskDir).catch(() => '');
    if (taskDir && real.startsWith(taskDir + sep)) return true;
    return number !== undefined && basename(real).endsWith(`-wt-${number}`);
  } catch { return false; }
}

// Nothing else in the call may be guarded: the rules for `kinds` are left out of the check.
const onlyGuarded = (guard: GuardFile, input: Record<string, unknown>, kinds: Set<string>) =>
  !matchGuard({ ...guard, rules: guard.rules.filter(rule => rule.id !== 'aiw-seat' && !kinds.has(rule.id)) }, 'Bash', input);

// True when the call's only guarded steps are resets or cleans, all in the task's own worktree.
export async function ownWorktreeReset(guard: GuardFile, tool: string, input: Record<string, unknown>, cwd: string,
  own: OwnedWorktrees, readCommand: Read = read): Promise<boolean> {
  if (tool !== 'Bash' || typeof input.command !== 'string' || !isAbsolute(cwd) || !onlyGuarded(guard, input, RESET_RULES)) return false;
  const dirs = resetDirectories(input.command, cwd);
  if (!dirs) return false;
  for (const dir of dirs) if (!await owned(dir, own, readCommand)) return false;
  return true;
}

const PUSH_RULES = new Set(['repository-write']);
// True when the call's only guarded step is one literal push of a named branch, other than the
// default or a protected one, to the owner's private non-fork GitHub repository.
export async function privateBranchPush(guard: GuardFile, tool: string, input: Record<string, unknown>, cwd: string,
  githubLogin: string | undefined, gitSshOverride: boolean, readCommand?: Read, verify = verifiedRepositoryCommand): Promise<boolean> {
  if (tool !== 'Bash' || typeof input.command !== 'string' || gitSshOverride || !isAbsolute(cwd) || !onlyGuarded(guard, input, PUSH_RULES)) return false;
  const calls = gitCalls(input.command, cwd, argv => gitRule('repository-write', argv));
  if (calls?.length !== 1) return false;
  const [{ dir, argv }] = calls;
  if (argv[1] !== 'push' || argv.some(word => /\s/.test(word))) return false;
  const words = argv.filter(word => !['-q', '--quiet'].includes(word));
  try {
    if (await gitPushDisposition(words, dir, true, readCommand) === 'approval') return false;
    return await verify(words.join(' '), dir, githubLogin);
  } catch { return false; }
}

export const isResetRule = (id: string | undefined): boolean => id !== undefined && RESET_RULES.has(id);
