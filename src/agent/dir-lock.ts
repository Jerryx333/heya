import { localProcesses } from '../platform/index.ts';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { taskLogical, type AgentTask, type Store } from '../store/index.ts';
import { backgroundItems } from './background.ts';
import { setTaskDirWait, taskDirFree, taskDirWait, taskDirWaits, type DirHolder, type DirWait } from '../store/task-dir-lock.ts';
export type { DirHolder, DirWait };

// One task changes a working directory at a time (docs/design/tasks.md「同一目录
// 同时只让一个任务改」,,, after multica's waiting_local_directory).
// The lock is the work tree's: a git repository's top level (a linked worktree
// is its own), else the directory itself. A task holds it while a turn of its
// runs: from when its words are let in until nothing of its is queued or in
// flight. That ends with the turn, when the task is closed or stopped (it is no
// longer open), and when its process dies (the router's watch ends the turn).
// A task that would start a turn while another holds it waits, in the order
// the waits began; so it does behind a write dispatch aiw runs there. Never
// locked: a task on another Mac, one in the shared default task directory, and
// one started read-only or in a worktree of its own (task_dir_free). The owner
// can let a waiting task go ahead (Heya's 放行). A task that holds never waits
// for anything, and a waiter waits only for a holder or an earlier waiter: no cycle.
const OPEN = new Set(['running', 'idle']);
// Work a task left running after its turn (Claude's background commands and agents,
// /) holds its work tree too, each item for at most this long: a record
// that outlived its process (killed, no Stop since) holds no one past it. A
// service it left up (a dev server, a watcher) never holds. Found in the
//  live run: a `sleep 90` sent to the background ended A's turn at once.
export const BACKGROUND_HOLD_MS = 3_600_000;
// An aiw run this far past its own timeout is not waited for: its record outlived it.
export const AIW_GRACE_MS = 10 * 60_000;

// The work tree a directory is in: the nearest one up holding `.git` (a
// directory, or a linked worktree's file), below the owner's home; else the
// directory itself. Real paths, so two spellings of one place are one lock.
export function workTreeRoot(cwd: string, home = homedir()): string {
  let dir: string;
  try { dir = realpathSync(cwd); } catch { return cwd; }
  for (let at = dir; at !== home && at !== dirname(at); at = dirname(at)) {
    try { statSync(join(at, '.git')); return at; } catch { /* Not here: one up. */ }
  }
  return dir;
}

export type DirLockDeps = {
  store: Store; defaultCwd: string; now(): number;
  // aiw's state directory (config app.aiwState): its inflight records are write dispatches running now.
  aiwState?: string; host?: string; home?: string; alive?(pid: number): boolean; log?(line: string): void;
  // Asked before a task would wait (task-worktree.ts): `branch` true while it is given a
  // worktree of its own instead; it then neither waits nor holds, and goes once it has moved there
  // (`pending` until then, even if the directory frees meanwhile).
  worktrees?: { branch(task: AgentTask, root: string): boolean; pending(task: AgentTask): boolean; live?(root: string): boolean };
};
const pidAlive = (pid: number): boolean => {
  return localProcesses.alive(pid);
};
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export class DirLock {
  private readonly deps: DirLockDeps;
  // Task → the root it was let into, for the turn of the request that was first in
  // its queue then: it counts while that request is queued or in flight, so it ends
  // with that turn however the turn ends. In memory: after a restart a
  // turn in flight still holds, and words not in yet ask again.
  private readonly granted = new Map<number, { root: string; request: string }>();
  // Tasks the owner let go ahead (Heya's 放行), for the turn of that request likewise.
  private readonly bypass = new Map<number, string>();
  constructor(deps: DirLockDeps) { this.deps = deps; }

  // The lock a task's turns take, or undefined when it takes none.
  rootOf(task: Pick<AgentTask, 'id' | 'cwd'> & Partial<Pick<AgentTask, 'machine'>>): string | undefined {
    if (task.machine || taskDirFree(this.deps.store.db, task.id) || real(task.cwd) === real(this.deps.defaultCwd)) return undefined;
    return workTreeRoot(task.cwd, this.deps.home);
  }

  // A repository heya runs live from (: its own checkout, which deploys pull into) that the task is
  // registered in and has not worked in yet: it gets a worktree of its own whether or not the
  // repository is taken, read-only tasks too. Not one started in a worktree of its own (`--worktree`),
  // on another Mac, or in the shared task directory; not one whose session already ran there
  // (opened before, as): it stays where it is.
  liveRoot(task: Pick<AgentTask, 'id' | 'cwd'> & Partial<Pick<AgentTask, 'machine'>>): string | undefined {
    const { store, defaultCwd, worktrees } = this.deps;
    if (!worktrees?.live || task.machine || taskDirFree(store.db, task.id) === 'worktree' || real(task.cwd) === real(defaultCwd)) return undefined;
    const root = workTreeRoot(task.cwd, this.deps.home);
    if (!worktrees.live(root)) return undefined;
    const sessions = store.db.prepare('SELECT cwd FROM agent_sessions WHERE logical=?').all(taskLogical(task.id)) as { cwd: string }[];
    return sessions.some(({ cwd }) => workTreeRoot(cwd, this.deps.home) === root) ? undefined : root;
  }

  // Before a task's queued words go in: what it waits for, or undefined to go
  // ahead, holding the directory until its turn is over (idle).
  // A task already let in is not behind any waiter, but still yields to a task that
  // holds the root (one that got in meanwhile): it drops its own claim, so the two
  // never wait for each other.
  wait(task: AgentTask): DirWait | undefined {
    const { store, now } = this.deps, root = this.rootOf(task), was = taskDirWait(store.db, task.id), live = this.liveRoot(task);
    const self = { kind: 'task' as const, task: task.id, title: task.title };
    // Its worktree is being made: it goes nowhere until it has moved there, even if the directory frees meanwhile.
    if ((root ?? live) && this.deps.worktrees?.pending(task)) return { root: (root ?? live)!, since: now(), holder: self };
    // In a live repository: off to a worktree of its own first, taken or not. If none can be
    // made now (RETRY_MS after a failure), it goes on as before rather than stall.
    if (live && this.deps.worktrees!.branch(task, live)) { if (was) setTaskDirWait(store.db, task.id, undefined); return { root: live, since: now(), holder: self }; }
    const first = store.dispatchableAgentRequests(taskLogical(task.id))[0]?.requestId;
    const grant = this.granted.get(task.id), granted = !!grant && this.live(grant.request) && grant.root === root;
    // Its own work still running there (left after its last turn) is its claim too: it does not queue behind those waiting for that work.
    const mine = granted || root !== undefined && this.occupied(task).roots.has(root);
    const owner = this.live(this.bypass.get(task.id));
    const since = was && was.root === root ? was.since : now();
    const holder = !root || owner ? undefined : this.holder(task.id, root) ?? (mine ? undefined : this.ahead(task.id, root, since));
    if (!holder) {
      if (root && !granted && first) this.granted.set(task.id, { root, request: first });
      if (was) { setTaskDirWait(store.db, task.id, undefined); this.log(task.id, 'go', was.root, owner ? 'owner' : `${Math.round((now() - was.since) / 1000)}s`); }
      return undefined;
    }
    this.granted.delete(task.id);
    const wait = { root: root!, since, holder };
    if (this.deps.worktrees?.branch(task, root!)) { if (was) setTaskDirWait(store.db, task.id, undefined); return wait; }
    if (!was || was.root !== root || JSON.stringify(was.holder) !== JSON.stringify(holder)) {
      setTaskDirWait(store.db, task.id, wait);
      this.log(task.id, 'wait', root!, holder.kind === 'task' ? `task:${holder.task}${holder.queued ? ' queued' : ''}` : `aiw:${holder.seat}`);
    }
    return wait;
  }

  // The task has nothing queued or in flight: it neither holds nor waits.
  idle(id: number): void {
    this.granted.delete(id); this.bypass.delete(id);
    if (taskDirWait(this.deps.store.db, id)) setTaskDirWait(this.deps.store.db, id, undefined);
  }

  // The owner lets a waiting task go ahead now (Heya's 放行), for the turn it waits
  // to start; false unless it is open, waits, and has words to send.
  go(id: number): boolean {
    const { store } = this.deps, task = store.agentTask(id), first = store.dispatchableAgentRequests(taskLogical(id))[0]?.requestId;
    if (!taskDirWait(store.db, id)) return false;
    if (!task || !OPEN.has(task.status) || !first) { this.idle(id); return false; }
    this.bypass.set(id, first);
    return true;
  }

  // Whether a request is still queued or in flight: the turn it starts is not over.
  private live(requestId: string | undefined): boolean {
    const status = requestId === undefined ? undefined : this.deps.store.agentRequest(requestId)?.status;
    return status === 'queued' || status === 'sending' || status === 'sent';
  }

  // An open task in a turn in the same work tree, or with work left running there.
  private holder(id: number, root: string): DirHolder | undefined {
    for (const other of this.deps.store.openAgentTasks()) {
      if (other.id === id || !OPEN.has(other.status)) continue;
      const { roots, background } = this.occupied(other);
      if (roots.has(root)) return { kind: 'task', task: other.id, title: other.title, ...background ? { background: true as const } : {} };
    }
    return this.aiwHolder(id, root);
  }

  // The work trees a task occupies now: the one it was let into for the turn under
  // way; and while a turn is in flight or work it left runs on, the one its session
  // runs in, which a move of the task (to the shared directory too) changes
  // only from its next session. `background`: only that left work.
  private occupied(task: Pick<AgentTask, 'id' | 'cwd'> & Partial<Pick<AgentTask, 'machine'>>): { roots: Set<string>; background: boolean } {
    const { store } = this.deps, roots = new Set<string>();
    if (task.machine || taskDirFree(store.db, task.id)) return { roots, background: false };
    const logical = taskLogical(task.id), grant = this.granted.get(task.id);
    if (grant && this.live(grant.request)) roots.add(grant.root);
    const inFlight = store.inFlightAgentRequests(logical).length > 0, left = !inFlight && !roots.size && this.background(logical);
    if (inFlight || this.background(logical)) {
      const session = store.currentAgentSession(logical), own = session ? undefined : this.rootOf(task);
      if (session) roots.add(workTreeRoot(session.cwd, this.deps.home)); else if (inFlight && own) roots.add(own);
    }
    return { roots, background: left };
  }

  // Whether the task's live session still runs work it left after its turn.
  private background(logical: string): boolean {
    const { store, now } = this.deps, session = store.currentAgentSession(logical);
    if (!session || session.status !== 'active' || session.workspaceId === null) return false;
    return !!backgroundItems(session.background, now())?.some(item => item.service !== true && now() - item.startedAt < BACKGROUND_HOLD_MS);
  }

  // A task that began waiting for the same directory earlier (the lower number on a tie)
  // goes first. A wait whose task is gone or has nothing left to send is dropped.
  private ahead(id: number, root: string, since: number): DirHolder | undefined {
    const { store } = this.deps;
    for (const [other, wait] of taskDirWaits(store.db)) {
      if (other === id || wait.root !== root || wait.since > since || wait.since === since && other > id) continue;
      const task = store.agentTask(other);
      if (!task || !OPEN.has(task.status) || !store.dispatchableAgentRequests(taskLogical(other)).length) { this.idle(other); continue; }
      return { kind: 'task', task: other, title: task.title, queued: true };
    }
    return undefined;
  }

  // A write dispatch aiw runs in the same work tree now, not the task's own.
  private aiwHolder(id: number, root: string): DirHolder | undefined {
    const { aiwState, store, now } = this.deps;
    if (!aiwState) return undefined;
    let files: string[];
    try { files = readdirSync(join(aiwState, 'inflight')).filter(name => name.endsWith('.json')); } catch { return undefined; }
    const host = this.deps.host ?? hostname(), alive = this.deps.alive ?? pidAlive;
    for (const file of files) {
      let row: Record<string, unknown> | undefined;
      try { row = record(JSON.parse(readFileSync(join(aiwState, 'inflight', file), 'utf8'))); } catch { continue; }
      const dir = typeof row?.worktree === 'string' ? row.worktree : row?.workdir;
      if (!row || row.ro === true || row.text === true || typeof dir !== 'string' || typeof row.host === 'string' && row.host !== host) continue;
      const pid = row.pid, started = typeof row.started === 'string' ? Date.parse(row.started) : NaN;
      if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1 || !alive(pid)) continue;
      if (Number.isFinite(started) && typeof row.timeout === 'number' && now() > started + row.timeout * 1000 + AIW_GRACE_MS) continue;
      if (typeof row.session === 'string' && store.agentLogicalBySessionId(row.session) === taskLogical(id)) continue;
      if (workTreeRoot(dir, this.deps.home) === root) return { kind: 'aiw', seat: String(row.actual ?? row.seat ?? '?') };
    }
    return undefined;
  }

  private log(id: number, what: string, root: string, detail: string): void {
    try { this.deps.log?.(JSON.stringify({ event: 'dir-lock', task: id, what, root, detail })); } catch { /* Logging never changes the lock. */ }
  }
}
