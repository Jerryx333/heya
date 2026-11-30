import { execFile, execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { taskLogical, type AgentTask, type Store } from '../store/index.ts';
import { addTaskWorktree, setTaskWorktreeRemoved, setTaskWorktreeTold, taskWorktree, taskWorktrees, type TaskWorktree } from '../store/task-worktree.ts';
import { markRebrief } from './reopen.ts';

// A task whose repository another task's turn or an aiw write dispatch holds gets a
// worktree of its own instead of waiting (docs/design/tasks.md「同仓库被占时自动开工作树」,
//,  落实; 's lock, dir-lock.ts, asks `branch` before it would
// queue the task). Beside the repository as `<repo>-wt-<task>` on branch `heya/task-<task>`,
// from the commit the repository is on, with copy-on-write clones of everything git
// ignores (node_modules,.env…;, as aiw's --worktree). The task moves there:
// its session, if any, ends before the next turn (the router's directory check) and the
// new one is told the task (rebrief); either way its next words say where it is now.
// Only a repository's main work tree is branched from; a task registered in a linked
// worktree (one the owner named) waits as before, as does a directory outside git.
//
// When the task is closed or stopped, its worktree goes if nothing in it is uncommitted
// and its commits are in the branch it came from (merged, rebased, or squashed: merging
// it would change nothing). It goes into heya's trash (as bin/agent/rm,:
// a wrong delete must be recoverable), with a note how to bring it back. Kept ones past
// KEEP_LIMIT are listed to the owner (Heya's 待处理). Only worktrees written in
// task_worktrees are ever touched.
export const KEEP_LIMIT = 10;
// A worktree that could not be made is not tried again for this long: the task waits meanwhile.
export const RETRY_MS = 10 * 60_000;
const OPEN = new Set(['running', 'idle', 'closing', 'stopping']);
// Never removed, whatever is recorded (via): the iPhone's
// release directory, which the daily re-signing builds Heya from; without it the app stops opening in seven days.
export const NEVER_REMOVE: readonly string[] = ['heya-ios-main', 'heya-releases', 'heya-live.legacy'].map(name => join(homedir(), 'code', 'ai', name));
// Only a worktree named as heya names one for that task (`<repo>-wt-<task>[-n]`) beside its repository.
const ownName = (row: TaskWorktree): boolean =>
  dirname(row.path) === dirname(row.root) && new RegExp(`^${basename(row.root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-wt-${row.taskId}(-\\d+)?$`).test(basename(row.path));

export type TaskWorktreeDeps = {
  store: Store; now(): number; log(line: string): void;
  // heya's state directory: its trash/ takes what is removed.
  heyaHome: string;
  // To the owner's 待处理 (local-alerts.ts); the kept ones past KEEP_LIMIT.
  alert?(title: string, body: string): void;
  // Clones a file or directory copy-on-write; `cp -c` by default (APFS).
  clone?(source: string, target: string): Promise<void>;
  // aiw's state directory (config app.aiwState): a write dispatch running in a worktree keeps it.
  aiwState?: string;
  // Repositories heya runs live from (the daemon's own checkout): a task registered in one gets
  // a worktree of its own whether or not it is taken (dir-lock.ts liveRoot), so the live checkout
  // only ever takes the latest code and deploys.
  live?: readonly string[];
};

// Git as the owner's terminal runs it, minus what would point it at another repository.
const gitEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX)$/.test(key)) delete env[key];
  return env;
};
type Run = { code: number; out: string };
function run(command: string, args: string[], cwd: string, timeout = 60_000): Promise<Run> {
  return new Promise(resolve => {
    execFile(command, args, { cwd, env: gitEnv(), timeout, maxBuffer: 64 << 20, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error ? typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1 : 0;
      resolve({ code, out: code === 0 ? stdout : `${stdout}${stderr}` || String(error) });
    });
  });
}
// Synchronous, for the last look before a move; undefined on any failure.
function gitSync(cwd: string, ...args: string[]): string | undefined {
  try { return execFileSync('git', args, { cwd, env: gitEnv(), timeout: 30_000, maxBuffer: 64 << 20, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return undefined; }
}
async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await run('git', args, cwd);
  if (result.code !== 0) throw new Error(`git ${args[0]}: ${result.out.trim().slice(0, 300)}`);
  return result.out;
}
const exists = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
const inside = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);
const cloneWithCp = async (source: string, target: string): Promise<void> => {
  const result = await run('/bin/cp', ['-c', '-R', '-P', source, target], dirname(target), 300_000);
  if (result.code !== 0) throw new Error(result.out.trim().slice(0, 300));
};

// What a kept worktree holds, for the owner's list.
export type WorktreeState = { dirty: number; ahead: number; merged: boolean; base: string; head: string };

export class TaskWorktrees {
  private readonly deps: TaskWorktreeDeps;
  private readonly making = new Map<number, Promise<void>>();
  private readonly failed = new Map<number, number>();
  private sweeping: Promise<void> = Promise.resolve();
  private queue: Promise<void> = Promise.resolve();
  constructor(deps: TaskWorktreeDeps) { this.deps = deps; }

  // Whether `root` is a repository heya runs live from.
  live(root: string): boolean { return (this.deps.live ?? []).some(dir => real(dir) === real(root)); }

  // The directory lock's question (dir-lock.ts): the task would wait for `root`. True
  // while its own worktree is being made (it goes ahead once the task has moved there),
  // false to wait as before.
  branch(task: Pick<AgentTask, 'id' | 'cwd' | 'machine'>, root: string): boolean {
    if (this.making.has(task.id)) return true;
    const failedAt = this.failed.get(task.id);
    if (task.machine || failedAt !== undefined && this.deps.now() - failedAt < RETRY_MS) return false;
    const had = taskWorktree(this.deps.store.db, task.id);
    if (had && had.removedAt === null) {
      // Its own worktree is the busy one: wait. Moved out of it into the live repository ('s
      // change of directory): back into it, or a new one if it is no longer heya's.
      if (!this.live(root) || real(had.root) !== real(root)) return false;
      return this.enqueue(task.id, root, async () => {
        if (exists(had.path) && await ours(had)) return this.finish(had, []);
        setTaskWorktreeRemoved(this.deps.store.db, had.taskId, this.deps.now(), null);
        this.log(had.taskId, 'foreign', had.path, 'not moved back into; left as it is');
        await this.make(task.id, root);
      });
    }
    try { if (!statSync(join(root, '.git')).isDirectory()) return false; } catch { return false; }
    return this.enqueue(task.id, root, () => this.make(task.id, root));
  }

  // Whether the task's worktree is being made or moved into: it is not let in anywhere meanwhile,
  // whether or not its directory is taken. One made before a restart whose task never moved
  // there (told 0) is finished first: checked to be heya's, what git ignores copied again where
  // missing, then the task moves. One that is no longer heya's is left as it is, never used.
  pending(task: Pick<AgentTask, 'id' | 'machine'>): boolean {
    if (this.making.has(task.id)) return true;
    const had = task.machine ? undefined : taskWorktree(this.deps.store.db, task.id);
    if (!had || had.removedAt !== null || had.told || !this.open(task.id)) return false;
    return this.enqueue(task.id, had.root, async () => {
      if (!exists(had.path) || !await ours(had)) {
        setTaskWorktreeRemoved(this.deps.store.db, had.taskId, this.deps.now(), null);
        this.log(had.taskId, 'foreign', had.path, 'not moved into; left as it is');
        return;
      }
      await this.finish(had, await this.cloneIgnored(had.root, had.path));
    });
  }

  // One at a time: two `git worktree add` at once fight over the repository's config lock.
  private enqueue(id: number, root: string, work: () => Promise<void>): true {
    const job = this.queue = this.queue.then(work).catch(error => {
      this.failed.set(id, this.deps.now());
      this.log(id, 'make-failed', root, error instanceof Error ? error.message : String(error));
    }).finally(() => {
      this.making.delete(id);
      // Closed while it was made: the sweep at its close skipped it, so look now.
      if (!this.open(id)) void this.sweep();
    });
    this.making.set(id, job);
    return true;
  }

  // Waits for worktrees being made (tests, shutdown).
  async settled(): Promise<void> { await Promise.all([...this.making.values()]); await this.sweeping; }

  private open(id: number): boolean {
    const task = this.deps.store.agentTask(id);
    return !!task && (task.status === 'running' || task.status === 'idle');
  }

  private async make(id: number, root: string): Promise<void> {
    const { store, now } = this.deps;
    if (!this.open(id)) return; // Closed while it queued.
    const head = (await git(root, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
    const symbolic = await run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], root);
    const base = symbolic.code === 0 ? symbolic.out.trim() || null : null;
    let path = '', branch = '';
    for (let n = 1; n < 50 && !path; n++) {
      const suffix = n === 1 ? '' : `-${n}`, at = join(dirname(root), `${basename(root)}-wt-${id}${suffix}`), name = `heya/task-${id}${suffix}`;
      if (exists(at)) continue;
      const probe = await run('git', ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], root);
      if (probe.code === 1) { path = at; branch = name; } else if (probe.code !== 0) throw new Error(`show-ref: ${probe.out.trim()}`);
    }
    if (!path) throw new Error('no free worktree name');
    await git(root, 'worktree', 'add', '-b', branch, path, head);
    // Written at once: only a worktree recorded here, with heya's mark in its git admin directory, is ever removed.
    const createdAt = now(), row = { taskId: id, path, branch, root, cwd: store.agentTask(id)?.cwd ?? root, base, baseHead: head, createdAt };
    addTaskWorktree(store.db, row);
    writeFileSync(join((await git(path, 'rev-parse', '--path-format=absolute', '--git-dir')).trim(), MARK), markOf(row));
    this.log(id, 'made', path, `${branch} from ${base ?? head.slice(0, 7)}`);
    await this.finish({ ...row, told: 0, removedAt: null, trash: null }, await this.cloneIgnored(root, path));
  }

  // The task moves into its worktree. heya's note goes before its next words; a session that
  // worked in the repository ends before them (the router's directory check), the next told the task.
  private async finish(row: TaskWorktree, cloned: string[]): Promise<void> {
    const { store, now } = this.deps, id = row.taskId, task = store.agentTask(id);
    if (!task || !this.open(id)) return; // Swept once it is no longer being made.
    const within = relative(real(row.root), real(row.cwd));
    const cwd = within && !within.startsWith('..') && exists(join(row.path, within)) ? join(row.path, within) : row.path;
    const session = store.currentAgentSession(taskLogical(id));
    store.transaction(() => {
      if (!store.moveAgentTask(id, cwd, now())) return;
      const first = store.dispatchableAgentRequests(taskLogical(id))[0];
      const note = worktreeNote(row.root, row.path, row.branch, row.base ?? row.baseHead.slice(0, 7), cloned, !!session, this.live(row.root));
      if (first) store.db.prepare("UPDATE agent_requests SET content=? || char(10) || char(10) || content WHERE requestId=? AND status='queued'").run(note, first.requestId);
      setTaskWorktreeTold(store.db, id);
      if (session) markRebrief(store, id, `${basename(row.root)} 主目录${this.live(row.root) ? '是线上目录' : '被别的任务占着'}，heya 把任务 #${id} 挪进了它自己的工作树 ${row.path}，原来在主目录开的会话接不上`, now());
    });
    this.log(id, 'moved', cwd, session ? 'session' : 'new');
  }

  // Everything git ignores in the repository, cloned copy-on-write into the worktree; never a
  // checkout inside it (another worktree). Best effort: what fails is left out and logged.
  private async cloneIgnored(root: string, path: string): Promise<string[]> {
    const clone = this.deps.clone ?? cloneWithCp, cloned: string[] = [];
    // `<worktree>.heya-clone`: heya's alone (the worktree's own name, made by heya, plus a suffix), outside every checkout; what a cut-short copy left there goes.
    const staging = `${path}.heya-clone`;
    let skipped = 0;
    try {
      rmSync(staging, { recursive: true, force: true }); mkdirSync(staging, { mode: 0o700 });
      const listed = (await git(root, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z')).split('\0').filter(Boolean);
      const others = (await git(root, 'worktree', 'list', '--porcelain', '-z')).split('\0').filter(line => line.startsWith('worktree '))
        .map(line => real(line.slice(9))).filter(dir => dir !== real(root));
      for (const entry of listed) {
        const name = entry.replace(/\/$/, ''), source = join(root, name), target = join(path, name), at = real(source);
        if (exists(target) || others.some(dir => inside(dir, at) || inside(at, dir))) continue;
        // Into heya's own staging directory beside the worktree, then renamed into place: a copy cut
        // short (a restart) is never taken for a whole one, and nothing in the checkout is ever cleared.
        const part = join(staging, String(cloned.length + skipped++));
        try { mkdirSync(dirname(target), { recursive: true }); await clone(source, part); renameSync(part, target); cloned.push(name); }
        catch (error) { this.log(0, 'clone-failed', target, error instanceof Error ? error.message : String(error)); }
      }
    } catch (error) { this.log(0, 'clone-failed', path, error instanceof Error ? error.message : String(error)); }
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* Left for the next try. */ }
    return cloned;
  }

  // After a task closes, and once at start: every recorded worktree of a closed or stopped
  // task, removed when clean and merged; the kept ones listed to the owner past KEEP_LIMIT.
  // One sweep at a time.
  sweep(): Promise<void> {
    this.sweeping = this.sweeping.then(() => this.sweepOnce()).catch(error => this.log(0, 'sweep-failed', '', error instanceof Error ? error.message : String(error)));
    return this.sweeping;
  }

  // Whether the worktree may go now: its task closed and nothing works in it. Synchronous,
  // so the last look and the move into the trash happen with nothing in between.
  private idle(row: TaskWorktree): Kept | undefined {
    const task = this.deps.store.agentTask(row.taskId);
    if (task && OPEN.has(task.status) || this.making.has(row.taskId)) return 'open';
    if (NEVER_REMOVE.some(path => real(path) === real(row.path) || real(row.path).startsWith(real(path) + sep)) || !ownName(row)) return 'protected';
    return this.inUse(row) ? 'in-use' : undefined;
  }

  private async sweepOnce(): Promise<void> {
    const { store } = this.deps, kept: { row: TaskWorktree; task: AgentTask | undefined; why: Kept | WorktreeState }[] = [];
    for (const row of taskWorktrees(store.db)) {
      if (row.removedAt !== null) continue;
      const task = store.agentTask(row.taskId);
      if (this.idle(row) === 'open') continue;
      try {
        if (!exists(row.path)) {
          setTaskWorktreeRemoved(store.db, row.taskId, this.deps.now(), null); this.log(row.taskId, 'gone', row.path, '');
          const prune = await run('git', ['worktree', 'prune'], row.root);
          if (prune.code !== 0) this.log(row.taskId, 'tidy-failed', row.root, `prune: ${prune.out.trim().slice(0, 200)}`);
          continue;
        }
        const why = this.idle(row);
        if (why) { if (why !== 'open') kept.push({ row, task, why }); continue; }
        const state = await inspectWorktree(row);
        if (!state || state.dirty || !state.merged) { kept.push({ row, task, why: state ?? 'foreign' }); this.log(row.taskId, 'kept', row.path, state ? `dirty ${state.dirty}, ahead ${state.ahead}` : 'foreign'); continue; }
        const removed = await this.remove(row);
        if (removed) kept.push({ row, task, why: removed });
      } catch (error) {
        kept.push({ row, task, why: 'error' });
        this.log(row.taskId, 'sweep-failed', row.path, error instanceof Error ? error.message : String(error));
      }
    }
    if (kept.length > KEEP_LIMIT && this.deps.alert) {
      const lines = kept.map(({ row, task, why }) => `#${row.taskId} ${task?.title.slice(0, 30) ?? ''}：${basename(row.path)}，${keptText(why)}`);
      let body = '';
      for (const line of lines) { if (body.length + line.length > 1700) { body += `\n……还有 ${lines.length - body.split('\n').length} 个`; break; } body += (body ? '\n' : '') + line; }
      this.deps.alert(`任务关了还留着 ${kept.length} 个工作树`, `${body}\n\nheya 没删，每个为什么留着写在后面。要合并、丢掉哪些，跟 heya 说一声。`);
    }
  }

  // Another task registered in it, or any live session (a task's, the main one's) or aiw write
  // dispatch working there: the owner may have moved one in, or one moved away still runs there.
  private inUse(row: TaskWorktree): boolean {
    const { store, aiwState } = this.deps, path = real(row.path);
    for (const task of store.openAgentTasks()) if (task.id !== row.taskId && !task.machine && inside(real(task.cwd), path)) return true;
    for (const { cwd } of store.db.prepare("SELECT cwd FROM agent_sessions WHERE status!='ended'").all() as { cwd: string }[]) if (inside(real(cwd), path)) return true;
    if (!aiwState) return false;
    let files: string[];
    try { files = readdirSync(join(aiwState, 'inflight')).filter(name => name.endsWith('.json')); } catch { return false; }
    for (const file of files) {
      try {
        const run = JSON.parse(readFileSync(join(aiwState, 'inflight', file), 'utf8')) as Record<string, unknown>;
        if ([run.workdir, run.worktree].some(dir => typeof dir === 'string' && inside(real(dir), path))) return true;
      } catch { /* An unreadable record says nothing. */ }
    }
    return false;
  }

  // Into heya's trash beside an `origin` file (bin/agent/rm's layout, so its rolling cleanup
  // takes it in time) and a `restore` note; then git forgets the worktree and its branch.
  // Looked at once more right before the move; the record says where it went at once after.
  // Returns why it stayed, or undefined once moved.
  private async remove(row: TaskWorktree): Promise<Kept | WorktreeState | undefined> {
    const { store, now, heyaHome } = this.deps;
    const branchTip = await run('git', ['rev-parse', '--verify', '-q', `refs/heads/${row.branch}`], row.root);
    const tip = branchTip.code === 0 ? branchTip.out.trim() : undefined;
    const branchMerged = tip !== undefined && await merged(row, tip);
    const state = await inspectWorktree(row);
    if (!state || state.dirty || !state.merged) return state ?? 'foreign';
    const why = this.idle(row);
    if (why) return why;
    // The last look, synchronous: still at the commit found merged and clean. From here to the
    // record nothing awaits, so no turn, reopen or move of heya's comes between.
    if (gitSync(row.path, 'rev-parse', '--verify', 'HEAD^{commit}')?.trim() !== state.head || uncommittedStatus(gitSync(row.path, 'status', '--porcelain=v1', '-z', '--untracked-files=all')) !== '') return 'error';
    const trash = join(heyaHome, 'trash'), stamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    mkdirSync(trash, { recursive: true, mode: 0o700 });
    const entry = join(trash, `${stamp}-wt${row.taskId}-${process.pid}`), name = basename(row.path);
    mkdirSync(entry, { mode: 0o700 });
    try {
      writeFileSync(join(entry, 'origin'), `${row.path}\n`);
      writeFileSync(join(entry, 'restore'), [`任务 #${row.taskId} 的工作树，关任务后没有未提交的改动、提交已在 ${state.base} 里，heya 移到这里（${new Date(now()).toISOString()}）。`,
        `分支 ${row.branch}${tip ? ` 当时在 ${tip}` : ''}，工作树 HEAD ${state.head}。找回：`,
        `git -C ${sh(row.root)} branch -- ${sh(row.branch)} ${state.head}   # 分支还在就跳过`,
        `git -C ${sh(row.root)} worktree add -- ${sh(row.path)} ${sh(row.branch)}`,
        `再把这里 ${name}/ 里不进 git 的文件（node_modules、.env 等）拷回去。`, ''].join('\n'));
      renameSync(row.path, join(entry, name));
    } catch (error) { rmSync(entry, { recursive: true, force: true }); throw error; }
    setTaskWorktreeRemoved(store.db, row.taskId, now(), entry);
    this.log(row.taskId, 'removed', row.path, entry);
    // Housekeeping after the move: a failure here loses nothing.
    try {
      const size = await run('/usr/bin/du', ['-sk', join(entry, name)], entry);
      if (size.code === 0) writeFileSync(join(entry, 'size'), `${size.out.split('\t')[0]}\n`); else this.log(row.taskId, 'tidy-failed', entry, `du: ${size.out.trim().slice(0, 200)}`);
      const prune = await run('git', ['worktree', 'prune'], row.root);
      if (prune.code !== 0) this.log(row.taskId, 'tidy-failed', row.root, `prune: ${prune.out.trim().slice(0, 200)}`);
      // The branch goes only while it still points at the commit found merged (an atomic compare-and-delete).
      const drop = tip && branchMerged ? await run('git', ['update-ref', '-d', `refs/heads/${row.branch}`, tip], row.root) : undefined;
      if (drop && drop.code !== 0) this.log(row.taskId, 'tidy-failed', row.branch, `update-ref: ${drop.out.trim().slice(0, 200)}`);
    } catch (error) { this.log(row.taskId, 'tidy-failed', row.path, error instanceof Error ? error.message : String(error)); }
    return undefined;
  }

  private log(task: number, what: string, path: string, detail: string): void {
    try { this.deps.log(JSON.stringify({ event: 'task-worktree', task, what, path, detail })); } catch { /* Logging never changes the outcome. */ }
  }
}

// Why a worktree stayed, other than what it holds.
type Kept = 'open' | 'protected' | 'in-use' | 'foreign' | 'error';
// heya's mark in the worktree's git admin directory: a worktree made again at the same path
// by hand or by aiw has another admin directory, or one without this mark.
const MARK = 'heya-task';
const markOf = (row: Pick<TaskWorktree, 'taskId' | 'createdAt' | 'branch'>): string => `${row.taskId}:${row.createdAt}:${row.branch}\n`;
import { shellQuote as sh } from '../security/shell.ts';

// What the task's next words start with: where it now works and how to finish.
// A live repository  says so, and how its work gets in: the live checkout only fast-forwards.
function worktreeNote(root: string, path: string, branch: string, base: string, cloned: string[], moved: boolean, live = false): string {
  const copied = cloned.length ? `，带上了不进 git 的 ${cloned.slice(0, 5).join('、')}${cloned.length > 5 ? ` 等 ${cloned.length} 项` : ''}（写时复制）` : '';
  return `[heya 设置] ${root} ${live ? '是线上目录（daemon 从这里跑，只用来拉最新代码和上线）' : '正被别的任务占着'}，heya 给这个任务开了自己的工作树 ${path}（分支 ${branch}，从 ${base} 开出${copied}），会话就在这里。只在这里改和提交，不要动主目录；`
    + `${moved ? '之前在主目录里做了还没提交的改动没有带过来，要接着用就从主目录取过来（git -C 主目录 diff），主目录里那份别再改；' : ''}`
    + (live ? `做完先在这里 rebase 到最新的 ${base}，再在主目录只跑 git merge --ff-only ${branch} 合进 ${base}（不在主目录改文件、不在那里解冲突）。`
      : `做完合进 ${base}（能快进就 merge --ff-only，不能就先 rebase）。`)
    + `任务关闭时这个工作树没有未提交的改动、提交都已在 ${base} 里，heya 会自动删掉（可找回），否则留着。`;
}
const KEPT: Record<Kept, string> = { open: '任务还开着', protected: '在不清理名单里，或不是 heya 命名的', 'in-use': '正被别的任务、会话或派单用着', foreign: '已经不是 heya 当初开的那个工作树', error: '状态读不出' };
const keptText = (why: Kept | WorktreeState): string => typeof why === 'string' ? KEPT[why]
  : [why.dirty ? `${why.dirty} 个文件没提交` : '', !why.merged ? `${why.ahead} 个提交没合进 ${why.base}` : ''].filter(Boolean).join('，') || '干净'

// The branch the worktree came from, as a commit now.
async function baseTip(row: TaskWorktree): Promise<string> {
  return (await git(row.root, 'rev-parse', '--verify', `${row.base ? `refs/heads/${row.base}` : row.baseHead}^{commit}`)).trim();
}
// Whether `tip` is in the base: no commits of its own, an ancestor of it, or content it
// already has (squashed, rebased, cherry-picked): merging it into the base changes nothing.
async function merged(row: TaskWorktree, tip: string): Promise<boolean> {
  if (tip === row.baseHead) return true;
  const base = await baseTip(row);
  const ancestor = await run('git', ['merge-base', '--is-ancestor', tip, base], row.root);
  if (ancestor.code === 0) return true;
  if (ancestor.code !== 1) throw new Error(`merge-base: ${ancestor.out.trim()}`);
  const tree = await run('git', ['merge-tree', '--write-tree', base, tip], row.root);
  return tree.code === 0 && tree.out.split('\n')[0]!.trim() === (await git(row.root, 'rev-parse', `${base}^{tree}`)).trim();
}

// A recorded worktree's state; undefined when it is not the linked worktree of its repository
// it was made as (moved, replaced, or its.git changed): such a one is never removed.
// Whether the path is still the linked worktree heya made for the task: of its repository, at its
// top level, with heya's mark in its admin directory.
async function ours(row: TaskWorktree): Promise<boolean> {
  const common = await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], row.path);
  const top = await run('git', ['rev-parse', '--show-toplevel'], row.path);
  if (common.code !== 0 || top.code !== 0 || real(common.out.trim()) !== real(join(row.root, '.git')) || real(top.out.trim()) !== real(row.path)) return false;
  try {
    if (!readFileSync(join(row.path, '.git'), 'utf8').startsWith('gitdir:')) return false;
    const admin = (await git(row.path, 'rev-parse', '--path-format=absolute', '--git-dir')).trim();
    return readFileSync(join(admin, MARK), 'utf8') === markOf(row);
  } catch { return false; }
}

export async function inspectWorktree(row: TaskWorktree): Promise<WorktreeState | undefined> {
  if (!await ours(row)) return undefined;
  const head = (await git(row.path, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
  const status = uncommittedStatus(await git(row.path, 'status', '--porcelain=v1', '-z', '--untracked-files=all'));
  // Anything in the status is uncommitted: at least one, however its entries parse.
  const dirty = status ? Math.max(1, status.split('\0').filter(entry => /^[ MADRCTU?!]{2} /.test(entry)).length) : 0;
  const isMerged = await merged(row, head);
  const ahead = isMerged ? 0 : Number((await git(row.root, 'rev-list', '--count', `${await baseTip(row)}..${head}`)).trim()) || 0;
  return { dirty, ahead, merged: isMerged, base: row.base ?? row.baseHead.slice(0, 7), head };
}

// Ignore only untracked exports; tracked changes and rename sources still count.
function uncommittedStatus(status: string | undefined): string | undefined {
  if (status === undefined) return;
  const entries = status.split('\0'), kept: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.startsWith('?? ') && basename(entry.slice(3)).startsWith('.heya-order-')) continue;
    kept.push(entry);
    if (/^[RC]|^.[RC]/.test(entry) && i + 1 < entries.length) kept.push(entries[++i]!);
  }
  return kept.join('\0');
}
