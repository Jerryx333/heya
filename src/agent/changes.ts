import { isWindows, localProgram, macProgram, privateFiles } from '../platform/index.ts';
import { callName } from './personal.ts';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { redact } from '../security/redact.ts';
import type { AgentTask, AgentTaskSnapshot, Store } from '../store/index.ts';
export type Failure = 'timeout' | 'failed';
type Failed = { failure: Failure | 'not-git' };
export type Snapshot = { root: string; tree: string } | Failed;
export type Change = { path: string; oldPath?: string; added: number; deleted: number; binary: boolean };
export type ChangesOptions = { git?: string; excludeDir?: string };
export const CHANGE_TIMEOUT = 8_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
const privateDir = (path: string) => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new Error('Invalid snapshot directory');
  privateFiles.protect(path, 0o700);
};
function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[name];
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extra };
}
function run(cwd: string, args: string[], deadline: number, options: ChangesOptions, env = environment(), acceptOne = false): string {
  const remaining = Math.min(CHANGE_TIMEOUT, deadline - Date.now());
  if (remaining <= 0) throw { code: 'ETIMEDOUT' };
  try {
    return execFileSync(options.git ?? localProgram('/usr/bin/git'), ['-c', 'core.fsmonitor=false', '-c', isWindows ? 'core.hooksPath=NUL' : 'core.hooksPath=/dev/null', ...args], {
      cwd, env, encoding: 'utf8', timeout: remaining, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (acceptOne && (error as { status?: number }).status === 1) return '';
    throw error;
  }
}
const failure = (error: unknown): Failed => ({ failure: (error as { code?: string }).code === 'ETIMEDOUT' ? 'timeout' : 'failed' });
// A Mac without the command line tools (a new Heya user's) has only Apple's stub
// at /usr/bin/git, which pops up "install the developer tools?" each time it runs:
// every task start would. xcode-select -p only prints, so it tells first.
export function gitStub(options: ChangesOptions, select = () => execFileSync(macProgram('/usr/bin/xcode-select'), ['-p'], { stdio: 'ignore', timeout: 2000 })): boolean {
  if (isWindows) return false;
  if (options.git !== undefined) return false;
  try { select(); return false; } catch { return true; }
}
const inside = (root: string, path: string) => { const rel = relative(root, path); return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)); };

// Only private index/object files are written. Git's output never leaves this module on failure.
export function snapshot(cwd: string, objectsDir: string, deadline = Date.now() + CHANGE_TIMEOUT, options: ChangesOptions = {}): Snapshot {
  deadline = Math.min(deadline, Date.now() + CHANGE_TIMEOUT);
  if (gitStub(options)) return { failure: 'not-git' };
  let scratch: string | undefined;
  try {
    let located: string;
    try { located = run(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects'], deadline, options); }
    catch (error) {
      const e = error as { status?: number; stderr?: string };
      if (e.status === 128 && /not a git repository/i.test(e.stderr ?? '')) return { failure: 'not-git' };
      throw error;
    }
    const lines = located.replace(/\n$/, '').split('\n');
    if (lines.length !== 3) return { failure: 'failed' };
    const [root, gitDir, repositoryObjects] = lines.map(line => resolve(cwd, line));
    objectsDir = resolve(objectsDir);
    privateDir(objectsDir);
    objectsDir = realpathSync(objectsDir);
    scratch = mkdtempSync(join(objectsDir, 'index-'));
    const index = join(scratch, 'index');
    try { copyFileSync(join(gitDir, 'index'), index); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const env = environment({ GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objectsDir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(repositoryObjects) });
    const excludes = [objectsDir, ...(options.excludeDir ? [realpathSync(options.excludeDir)] : [])]
      .filter(path => inside(root, path)).map(path => `:(top,exclude,literal)${relative(root, path)}`);
    run(root, ['add', '--all', '--ignore-errors', '--', '.', ...excludes], deadline, options, env, true);
    const tree = run(root, ['write-tree'], deadline, options, env).trim();
    if (!/^[a-f0-9]{40,64}$/.test(tree)) return { failure: 'failed' };
    return { root, tree };
  } catch (error) { return failure(error); }
  finally { if (scratch) { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Best effort. */ } } }
}

export function changes(root: string, baseTree: string, tree: string, objectsDir: string,
  deadline = Date.now() + CHANGE_TIMEOUT, options: ChangesOptions = {}): { files: Change[] } | Failed {
  try {
    deadline = Math.min(deadline, Date.now() + CHANGE_TIMEOUT);
    const repositoryObjects = resolve(root, run(root, ['rev-parse', '--git-path', 'objects'], deadline, options).trim());
    const output = run(root, ['diff-tree', '-r', '-M', '-z', '--numstat', baseTree, tree], Math.min(deadline, Date.now() + CHANGE_TIMEOUT), options,
      environment({ GIT_OBJECT_DIRECTORY: objectsDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(repositoryObjects) }));
    const fields = output.split('\0'), files: Change[] = [];
    for (let i = 0; i < fields.length - 1; i++) {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
      if (!match) return { failure: 'failed' };
      const renamed = match[3] === '';
      const oldPath = renamed ? fields[++i] : undefined;
      const path = renamed ? fields[++i] : match[3];
      if (path === undefined || (renamed && oldPath === undefined)) return { failure: 'failed' };
      files.push({ path, ...(renamed ? { oldPath } : {}), added: match[1] === '-' ? 0 : Number(match[1]),
        deleted: match[2] === '-' ? 0 : Number(match[2]), binary: match[1] === '-' || match[2] === '-' });
    }
    return { files };
  } catch (error) { return failure(error); }
}

const safePath = (path: string) => Array.from(redact(redact(path).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')).replace(/\[heya/g, '［heya')).slice(0, 200).join('');
export function changesText(root: string, files: readonly Change[]): string {
  const name = safePath(basename(root));
  if (!files.length) return `heya 核对：从任务开始到现在，${name} 里没有文件改动。`;
  const added = files.reduce((n, f) => n + f.added, 0), deleted = files.reduce((n, f) => n + f.deleted, 0);
  const lines = [`heya 核对的改动（${name}，从任务开始到现在；同期别的会话或${callName()}在这个仓库里的改动也会算进来）：${files.length} 个文件，+${added} −${deleted}`];
  let listed = 0, length = Array.from(lines[0]).length;
  for (const file of [...files].sort((a, b) => b.added + b.deleted - a.added - a.deleted).slice(0, 20)) {
    const line = `- ${safePath(file.path)}${file.oldPath === undefined ? '' : `（由 ${safePath(file.oldPath)} 改名）`}${file.binary ? '（二进制）' : ` +${file.added} −${file.deleted}`}`;
    // Reserve room for the remaining-file count, without truncating a line or a redaction.
    if (length + Array.from(line).length + 1 > 3950) break;
    lines.push(line); length += Array.from(line).length + 1; listed++;
  }
  if (files.length > listed) lines.push(`…还有 ${files.length - listed} 个文件`);
  return lines.join('\n');
}
const unchecked = (why: string) => `heya 没能核对这个任务的改动（${why === 'timeout' ? '超时' : '出错'}）。`;
const snapshotsDir = (home: string) => join(home, 'agent', 'snapshots');
export function cleanupSnapshots(store: Store, home: string, now: number): void {
  try {
    const directory = snapshotsDir(home);
    if (!lstatSync(directory).isDirectory()) return;
    for (const name of readdirSync(directory)) {
      if (!/^task-[1-9]\d*$/.test(name)) continue;
      const task = store.agentTask(Number(name.slice(5)));
      if (!task || !['closed', 'stopped'].includes(task.status) || task.closedAt === null || task.closedAt >= now - 86400_000) continue;
      try { const path = join(directory, name); if (lstatSync(path).isDirectory()) rmSync(path, { recursive: true, force: true }); } catch { /* Best effort. */ }
    }
  } catch { /* Retention must not block a task. */ }
}
// The task ID does not exist until createAgentTask. Take the baseline first,
// then move the private objects into its numbered directory before poking tasks.
export function prepareSnapshot(store: Store, home: string, cwd: string, now: number, options: ChangesOptions = {}, deadline = Date.now() + CHANGE_TIMEOUT): { result: Snapshot; directory?: string } {
  cleanupSnapshots(store, home, now);
  try {
    const directory = snapshotsDir(home);
    privateDir(join(home, 'agent')); privateDir(directory);
    const pending = mkdtempSync(join(directory, 'pending-'));
    return { result: snapshot(cwd, join(pending, 'objects'), deadline, { ...options, excludeDir: directory }), directory: pending };
  } catch (error) { return { result: failure(error) }; }
}
export function finishSnapshot(store: Store, home: string, taskId: number, prepared: ReturnType<typeof prepareSnapshot>, now: number): void {
  let result = prepared.result;
  try {
    // A task moved to another directory  starts its baseline over.
    if (prepared.directory) { rmSync(join(snapshotsDir(home), `task-${taskId}`), { recursive: true, force: true }); renameSync(prepared.directory, join(snapshotsDir(home), `task-${taskId}`)); }
  } catch { result = { failure: 'failed' }; }
  finally { if (prepared.directory) { try { rmSync(prepared.directory, { recursive: true, force: true }); } catch { /* Best effort. */ } } }
  store.saveAgentTaskSnapshot({ taskId, root: 'root' in result ? result.root : null, baseTree: 'tree' in result ? result.tree : null,
    failure: 'failure' in result ? result.failure : null, createdAt: now });
}
// A reopened task  whose private objects were cleaned up a day after it closed:
// a new baseline from now, else its reports could not check changes any more.
export function rebaseSnapshot(store: Store, home: string, task: Pick<AgentTask, 'id' | 'cwd'>, now: number, options: ChangesOptions = {}): void {
  const base = store.agentTaskSnapshot(task.id);
  if (base?.failure === 'not-git') return;
  const objects = join(snapshotsDir(home), `task-${task.id}`, 'objects');
  try { if (base?.baseTree && lstatSync(objects).isDirectory()) return; } catch { /* Gone: take a new one. */ }
  let result: Snapshot;
  try {
    privateDir(join(home, 'agent')); privateDir(snapshotsDir(home));
    result = snapshot(base?.root ?? task.cwd, objects, Date.now() + CHANGE_TIMEOUT, { ...options, excludeDir: snapshotsDir(home) });
  } catch (error) { result = failure(error); }
  store.db.prepare('INSERT OR REPLACE INTO agent_task_snapshots(taskId,root,baseTree,failure,createdAt) VALUES (?,?,?,?,?)')
    .run(task.id, 'root' in result ? result.root : null, 'tree' in result ? result.tree : null, 'failure' in result ? result.failure : null, now);
}
export function taskChangesText(store: Store, home: string, task: Pick<AgentTask, 'id'>, now: number, options: ChangesOptions = {}): string {
  const base: AgentTaskSnapshot | undefined = store.agentTaskSnapshot(task.id);
  if (!base || base.failure === 'not-git') return '';
  if (!base.baseTree || !base.root) return unchecked(base.failure ?? 'failed');
  cleanupSnapshots(store, home, now);
  const deadline = Date.now() + CHANGE_TIMEOUT;
  const objects = join(snapshotsDir(home), `task-${task.id}`, 'objects');
  const current = snapshot(base.root, objects, deadline, { ...options, excludeDir: snapshotsDir(home) });
  if ('failure' in current) return unchecked(current.failure);
  if (current.root !== base.root) return unchecked('failed');
  const diff = changes(base.root, base.baseTree, current.tree, objects, deadline, options);
  return 'failure' in diff ? unchecked(diff.failure) : changesText(base.root, diff.files);
}
