import { clearRemoteWait } from './task-wait-state.ts';
import { taskSafeguard } from '../store/task-safeguards.ts';
import { localProgram } from '../platform/index.ts';
import { outgoingSeat } from './seat-identity.ts';
import { continuation } from '../store/agent-continues.ts';
import { bindLocalTask, forgetTaskMetered } from '../models/task-local.ts';
import { callName } from '../agent/personal.ts';
// A task changing computers when the owner says so, or its computer is lost (docs/design/computers.md「断线」「一单一台」).
//
// Where it starts again it starts from a resume point written here: the task's first words,
// its plan, its last reports, and plainly what did not come along (the other computer's
// session and its uncommitted changes). Each move raises the task's epoch: what the computer it
// left says afterwards is dropped (handoff.ts), and that computer is told to close its copy.
//
//   (No move of its own at a turn any more,: of the ten moves after 11-12, seven took a task
//   away mid-work and left its session and changes behind. Load is weighed once, when it starts.)
//   move(id, to)   the owner (via the main session, `heya task move`): to here or another computer.
//                  From a computer that answers, only once it closed its copy; from one that
//                  does not, only when the owner accepts it may still be running (`--confirm`).
//   watch()        stand-ins whose computer went quiet: the main session hears once, at 5 min.
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { repoSyncFields } from './handoff-prompt.ts';
import type { Store } from '../store/index.ts';
import { nativeTaskPinned } from '../store/native-state.ts';
import { taskLogical, type AgentTask } from '../store/agent-tasks.ts';
import { taskOwnerDispatch } from '../store/task-owner-dispatch.ts';
import { taskPlan } from '../store/task-plans.ts';
import { taskLock } from '../store/task-locks.ts';
import { canSend, compatibility } from './compatibility.ts';
import { dropOwed, enqueue, fits } from './outbox.ts';
import { isPeerMachine, peerMachine, peerOf } from './machine.ts';
import { heyaBin, repoSyncBin } from '../agent/tasks.ts';
import type { ComputerStatus, Reading } from './types.ts';
import type { ComputerRow } from './directory.ts';
import type { GuardFile } from '../agent/guard.ts';
import { inboxFiles, policyField } from './handoff.ts';
import { endStandInAsks } from './handoff-asks.ts';
export const LOST_MS = 5 * 60_000;
// After a start, the directory's first polls (15 s apart, each up to 10 s) get this long before
// an outage kept from before the restart is told: else it is told before anything was asked.
export const STARTUP_GRACE_MS = 60_000;
const REPORTS = 3, CLIP = 2_000, FIRST_CLIP = 6_000;

export type MoverDeps = {
  store: Store; now: () => number; log: (line: string) => void;
  self: () => ComputerStatus;
  computers: () => ComputerRow[];
  // Ask a computer to close its copy of a task now: true once it says it did (POST /api/computer/stop).
  stop: (peer: string, originTask: number, epoch: number) => Promise<boolean>;
  kinds: readonly string[];
  // A task that must stay here (a seat on this Mac's account).
  pinned?: (task: AgentTask) => boolean;
  // Uncommitted changes in its directory (they do not travel yet).
  dirty?: (cwd: string) => boolean;
  // Nothing of the task runs here (router asleepHere): no process, or one put to sleep after its work ended.
  asleep?: (task: number) => boolean;
  // This heya's guard file, sent along (handoff policyField).
  policy?: () => GuardFile | undefined;
  kick: () => void; poke: () => void;
};

const clip = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}…（后面略）` : text;

// Files not committed yet, new ones too: they stay on the computer the task leaves.
// A directory that is not a repository has none; one git cannot read counts as having some.
export function gitDirty(cwd: string): boolean {
  try { execFileSync(localProgram('/usr/bin/git'), ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], { timeout: 5_000, stdio: 'ignore' }); } catch { return false; }
  try { return execFileSync(localProgram('/usr/bin/git'), ['-C', cwd, 'status', '--porcelain'], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== ''; }
  catch { return true; }
}

// What a task starts again from on the computer it moves to.
// `since`: when it left this computer; words given it since then, and not reported done
// there (handoff relay `done`), go along. Local queued continuations are carried explicitly.
const UNREPORTED = 30;
export function resumePrompt(store: Store, task: AgentTask, from: string, since?: number, continuing: readonly { content: string }[] = []): string {
  const first = (store.agentRequest(`${taskLogical(task.id)}:1`)?.content ?? '').trim();
  const plan = taskPlan(store.db, task.id);
  const reports = (store.prepare(`SELECT content, createdAt FROM agent_requests WHERE logical='main' AND json_extract(provenance,'$.task')=? AND json_extract(provenance,'$.event')='report'
    ORDER BY createdAt DESC, requestId DESC LIMIT ?`).all(task.id, REPORTS) as { content: string; createdAt: number }[]).reverse();
  const open = since === undefined ? [] : store.prepare(`SELECT content FROM agent_requests WHERE logical=? AND status='answered' AND requestId!=? AND createdAt>=?
    AND requestId NOT IN (SELECT ref FROM computer_done WHERE task=?) AND requestId NOT LIKE 'task-report:%' ORDER BY createdAt, requestId`)
    .all(taskLogical(task.id), `${taskLogical(task.id)}:1`, since, task.id) as { content: string }[];
  const unreported = open.slice(-UNREPORTED);
  return [`[heya 任务 #${task.id}] 这个任务原来在 ${from} 上跑，现在换到这台电脑接着做（标题「${task.title}」）。`,
    `原来那台的会话记录和没提交的改动不在这里：先看清现状再继续，别假设上一步已经做完。`,
    '', '原来的任务说明：', clip(first, FIRST_CLIP),
    ...(plan.length ? ['', `进度清单（${plan.filter(step => step.done).length}/${plan.filter(step => !step.dropped).length}）：`, ...plan.map((step, i) => `${i + 1}. ${step.done ? '✓' : step.dropped ? '✗（已叫停）' : '□'} ${step.text}`),
      `接着用 \`${heyaBin} task plan --done <n>\` 标完成。`] : []),
    ...(reports.length ? ['', '最近的回报（旧→新）：', ...reports.map(row => clip(row.content, CLIP))] : []),
    ...(continuing.length ? ['', '网络中断时还在做的后续消息，已经做了一部分；先核对现状再继续：', ...continuing.map(row => row.content)] : []),
    ...(unreported.length ? ['', `原来那台没报做完的消息${open.length > unreported.length ? `（共 ${open.length} 条，这里是最后 ${unreported.length} 条）` : ''}，有的可能已经做了一部分：`, ...unreported.map(row => clip(row.content, CLIP))] : []),
  ].join('\n');
}

export class Mover {
  private readonly deps: MoverDeps;
  private readonly told = new Set<string>();
  // No directory history after a restart: observe silence, never infer it from task activity.
  private readonly quietSince = new Map<string, number>();
  // Tasks being moved now (one move at a time each; handoff forward waits for it).
  readonly moving = new Set<number>();
  private readonly startedAt: number;
  constructor(deps: MoverDeps) {
    this.deps = deps;
    this.startedAt = deps.now();
    deps.store.db.exec('CREATE TABLE IF NOT EXISTS computer_moves (task INTEGER PRIMARY KEY, at INTEGER NOT NULL, epoch INTEGER NOT NULL)');
  }

  private epochOf(task: number): number {
    const { store } = this.deps;
    return Math.max((store.prepare('SELECT epoch FROM computer_moves WHERE task=?').get(task) as { epoch: number } | undefined)?.epoch ?? 0,
      (store.prepare('SELECT epoch FROM computer_away WHERE task=?').get(task) as { epoch: number } | undefined)?.epoch ?? 0);
  }
  // Sent to that computer and not taken (or refused) there yet.
  private untaken(task: number, peer: string): boolean {
    return !!this.deps.store.prepare('SELECT 1 FROM computer_away WHERE task=? AND peer=? AND remote IS NULL AND refused IS NULL').get(task, peer);
  }
  private inFlight(task: number): boolean { return this.deps.store.inFlightAgentRequests(taskLogical(task)).length > 0; }
  private name(device: string): string { return this.deps.computers().find(row => row.id === device)?.name ?? device.slice(0, 8); }
  private here(): string { return this.deps.self().name; }
  // A task goes to another computer only with this one's rules along (handoff policyOf refuses it bare).
  private ruled(): boolean { return 'policy' in policyField(this.deps.policy); }

  // A task that runs here (or ran on a computer it left) starts on another.
  private toPeer(task: AgentTask, { id: to, name }: ComputerRow, from: string, since?: number): void {
    const { store, now } = this.deps;
    const epoch = this.epochOf(task.id) + 1;
    const seat = outgoingSeat(store, task.seat, task.id);
    // Its first words not run yet (a new task, or one put back after a failed turn): they go whole as the
    // start, with the owner's files they name, not clipped into a resume point that cuts the attachment lines.
    const first = store.agentRequest(`${taskLogical(task.id)}:1`);
    const opening = first?.status === 'queued' && !continuation(store, [first]) ? { prompt: first.content, inbox: store.inboxDir, files: inboxFiles(store.inboxDir, first.content) } : undefined;
    const continuing = store.queuedAgentRequests(taskLogical(task.id)).filter(r => continuation(store, [r]));
    store.transaction(() => {
      // Already executed here: the resume point replaces these queued continuations;
      // forward() must not send their original text as follow-up messages.
      for (const r of continuing) store.prepare("UPDATE agent_requests SET status='interrupted',updatedAt=? WHERE requestId=? AND status='queued'").run(now(), r.requestId);
      store.prepare('UPDATE agent_tasks SET machine=?, updatedAt=? WHERE id=?').run(peerMachine(to), now(), task.id);
      endStandInAsks(store, task.id, now());
      clearRemoteWait(store, task.id);
      store.prepare(`INSERT INTO computer_away(task,peer,epoch,at,since,selection) VALUES (?,?,?,?,?,?) ON CONFLICT(task) DO UPDATE SET peer=excluded.peer, epoch=excluded.epoch,
        remote=NULL, refused=NULL, at=excluded.at, stateSeq=0, selection=excluded.selection, prev_selection=NULL,
        since=COALESCE(computer_away.since, computer_away.at)`).run(task.id, to, epoch, now(), now(), task.selection ?? null);
      store.prepare('INSERT INTO computer_moves(task,at,epoch) VALUES (?,?,?) ON CONFLICT(task) DO UPDATE SET at=excluded.at, epoch=excluded.epoch').run(task.id, now(), epoch);
      // A move carries no yes to metered billing (工作单 228): the start says no, and none is left here to come back to.
      forgetTaskMetered(store, task.id);
      const prompt = opening?.prompt ?? resumePrompt(store, task, from, since, continuing.filter(r => r.requestId !== first?.requestId));
      const start = { task: task.id, epoch, kind: task.selection ? 'start-exact' : 'start', ...(task.selection ? { selection: JSON.parse(task.selection), meteredOk: false } : {}), title: task.title, kindOf: task.kind, model: task.model, effort: task.effort,
        seat: seat, allow: task.allow, ownerDispatch: taskOwnerDispatch(store, task.id), prompt,
        ...(opening ? { inbox: opening.inbox, files: opening.files } : {}), heyaBin, repoSync: repoSyncBin,
        ...repoSyncFields(first?.content ?? '', dirname(store.attachmentsDir), to, name), ...policyField(this.deps.policy, store, task.id), titlePending: !!task.titlePending };
      enqueue(store.db, to, fits(start) ? start : { ...start, files: [] }, now());
      if (opening) store.prepare("UPDATE agent_requests SET status='answered', updatedAt=? WHERE requestId=? AND status='queued'").run(now(), first!.requestId);
    });
    this.deps.kick();
  }

  // The owner's move. `to` is 'local' or a computer's name or id.
  async move(id: number, to: string, confirmed: boolean): Promise<{ ok: true; to: string } | { ok: false; error: 'task' | 'computer' | 'same' | 'busy' | 'unreachable' | 'locked' | 'awake' | 'closed' | 'rules' | 'dirty' | 'pinned' | 'old' | 'unbound' | 'task-safeguarded' }> {
    if (this.moving.has(id)) return { ok: false, error: 'busy' };
    this.moving.add(id);
    try { return await this.moveOnce(id, to, confirmed); } finally { this.moving.delete(id); this.deps.kick(); }
  }

  private async moveOnce(id: number, to: string, confirmed: boolean): Promise<{ ok: true; to: string } | { ok: false; error: 'task' | 'computer' | 'same' | 'busy' | 'unreachable' | 'locked' | 'awake' | 'closed' | 'rules' | 'dirty' | 'pinned' | 'old' | 'unbound' | 'task-safeguarded' }> {
    const { store, now } = this.deps;
    const task = store.agentTask(id);
    if (!task || (task.status !== 'running' && task.status !== 'idle')) return { ok: false, error: 'task' };
    if (taskSafeguard(store.db, id)) return { ok: false, error: 'task-safeguarded' };
    if (nativeTaskPinned(store, task)) return { ok: false, error: 'rules' };
    if (taskLock(store.db, id)) return { ok: false, error: 'locked' };
    let target: ComputerRow | 'local' | undefined = to === 'local' ? 'local' : this.deps.computers().find(row => row.name === to || row.id === to);
    if (!target) return { ok: false, error: 'computer' };
    if (task.machine && !isPeerMachine(task.machine)) return { ok: false, error: 'task' };
    const current = isPeerMachine(task.machine) ? peerOf(task.machine) : 'local';
    if ((target === 'local' && current === 'local') || (target !== 'local' && target.id === current)) return { ok: false, error: 'same' };
    if (target !== 'local' && !this.ruled()) return { ok: false, error: 'rules' };
    const canMoveTo = (row: ComputerRow | undefined) => {
      if (!row) return false;
      return !row.reading || (row.compatibility ?? compatibility(row.reading.status)) === 'compatible' &&
        canSend(row.reading.status.features, task.selection ? 'start-exact' : 'start');
    };
    if (target !== 'local' && task.selection && !target.reading && !confirmed) return { ok: false, error: 'unreachable' };
    if (target !== 'local' && !canMoveTo(target)) return { ok: false, error: 'old' };
    if (current === 'local') {
      // From here: between turns, and with nothing of it still running here unless the owner accepts it may be.
      if (this.inFlight(id)) return { ok: false, error: 'busy' };
      if (!confirmed && this.deps.asleep && !this.deps.asleep(id)) return { ok: false, error: 'awake' };
      if (this.deps.pinned?.(task)) return { ok: false, error: 'pinned' };
      // What is not committed does not go along: the owner moves it anyway only knowingly.
      if (!confirmed && (this.deps.dirty ?? gitDirty)(task.cwd)) return { ok: false, error: 'dirty' };
      this.toPeer(task, target as ComputerRow, this.here());
      return { ok: true, to: (target as ComputerRow).name };
    }
    // From another computer: it closes its copy first, or the owner accepts it may not have.
    const epoch = this.epochOf(id) + 1;
    const remoteTask = id;
    // Since it left here, not since this last computer took it: words an earlier one never reported done still count.
    const since = (store.prepare('SELECT COALESCE(since, at) AS at FROM computer_away WHERE task=?').get(id) as { at: number } | undefined)?.at;
    let stopped = false;
    const canAbandon = () => {
      const row = this.deps.computers().find(row => row.id === current);
      return ['compatible', 'unknown'].includes(row?.compatibility ?? compatibility(row?.reading?.status)) &&
        canSend(row?.reading?.status.features, 'abandon');
    };
    if (canAbandon()) try { stopped = await this.deps.stop(current, remoteTask, epoch); } catch { stopped = false; }
    if (!stopped && !confirmed) return { ok: false, error: 'unreachable' };
    // Still the same task on the same computer at the same epoch (CAS): else another change won.
    const now2 = store.agentTask(id);
    if (!now2 || now2.machine !== task.machine || this.epochOf(id) + 1 !== epoch) return { ok: false, error: 'busy' };
    if (taskSafeguard(store.db, id)) return { ok: false, error: 'task-safeguarded' };
    // Closed or stopped while it waited: stays so, wherever it was.
    if (now2.status !== 'running' && now2.status !== 'idle') return { ok: false, error: 'closed' };
    if (target !== 'local') {
      const destination = target;
      const latest = this.deps.computers().find(row => row.id === destination.id);
      if (!canMoveTo(latest)) {
        if (!stopped) return { ok: false, error: 'old' };
        store.reportAgentTask(`move-compatibility:${id}:${epoch}`, [], id,
          `目标电脑「${destination.name}」的后台版本不再适合接手，原电脑已停机，任务收回本机。`,
          'uncertain', now(), 'error', undefined, 'other', false, true);
        target = 'local';
      } else target = latest!;
    }
    const from = this.name(current);
    store.transaction(() => {
      // What was written for the computer it leaves and not yet sent goes no further: the resume point lists it.
      dropOwed(store.db, current, id, ['message', 'answer', 'action']);
      // Its cards end with it, whichever way it goes (home too,  复核): none is answered to the computer it left.
      endStandInAsks(store, id, now());
      clearRemoteWait(store, id);
      if (!stopped && canAbandon()) enqueue(store.db, current, { task: id, epoch, kind: 'abandon' }, now());
    });
    let bound = true;
    if (target === 'local') {
      store.transaction(() => {
        store.prepare('UPDATE agent_tasks SET machine=NULL, status=\'idle\', updatedAt=? WHERE id=?').run(now(), id);
        store.prepare('DELETE FROM computer_away WHERE task=?').run(id);
        store.prepare('INSERT INTO computer_moves(task,at,epoch) VALUES (?,?,?) ON CONFLICT(task) DO UPDATE SET at=excluded.at, epoch=excluded.epoch').run(id, now(), epoch);
        // Nor home (工作单 228): a yes given for another computer, or before an earlier move, does not bind it to a
        // metered account here; with only such an account it stops below, as a move there is refused.
        forgetTaskMetered(store, id);
        // Its model contract does not bind here: it stops, saying why in its timeline, and the move says so too.
        if (!(bound = bindLocalTask(store, store.agentTask(id)!, undefined, now()))) return;
        store.sendAgentTask(id, resumePrompt(store, store.agentTask(id)!, from, since), now());
      });
      this.deps.poke();
    } else {
      // toPeer raises the epoch again; the old computer was told the one before.
      store.prepare('INSERT INTO computer_moves(task,at,epoch) VALUES (?,?,?) ON CONFLICT(task) DO UPDATE SET at=excluded.at, epoch=excluded.epoch').run(id, now(), epoch);
      this.toPeer(store.agentTask(id)!, target, from, since);
    }
    this.deps.log(JSON.stringify({ event: 'computer-move', task: id, to: target === 'local' ? 'local' : target.id.slice(0, 8), stopped, why: 'owner', ...(bound ? {} : { unbound: true }) }));
    if (!bound) return { ok: false, error: 'unbound' };
    return { ok: true, to: target === 'local' ? this.here() : target.name };
  }

  // Stand-ins whose computer has not answered for LOST_MS: the main session hears once per outage.
  watch(): void {
    const { store, now } = this.deps;
    const rows = new Map(this.deps.computers().map(row => [row.id, row]));
    // Kept across restarts: else each start began a new outage and told it again.
    const quietKey = (peer: string) => `computer-quiet:${peer}`;
    const stored = (peer: string) => { const value = store.prepare('SELECT value FROM metadata WHERE key=?').get(quietKey(peer))?.value;
      const at = typeof value === 'string' ? Number(JSON.parse(value)) : NaN; return Number.isFinite(at) ? at : undefined; };
    for (const row of rows.values()) if (row.reading) { this.quietSince.delete(row.id); store.prepare('DELETE FROM metadata WHERE key=?').run(quietKey(row.id)); }
    for (const task of store.openAgentTasks()) {
      if (!isPeerMachine(task.machine)) continue;
      const peer = peerOf(task.machine), row = rows.get(peer);
      if (row?.reading) { for (const key of this.told) if (key.startsWith(`${task.id}:`)) this.told.delete(key); continue; }
      // Only a successful status pull (`lastOk`) starts this clock: a computer that still sends us signed
      // requests but whose pulls we cannot complete is still unreachable for moving a task.
      const since = Math.max(row?.lastOk ?? 0, this.quietSince.get(peer) ?? stored(peer) ?? row?.lastOk ?? now());
      if (this.quietSince.get(peer) !== since) { this.quietSince.set(peer, since); store.metadata(quietKey(peer), since); }
      if (now() - since < LOST_MS || now() - this.startedAt < STARTUP_GRACE_MS) continue;
      // Only a task with work there now: an idle one loses nothing yet, and is not marked an error.
      // Words sent to it later make it running, and it is told then. One sent but not taken there yet is waiting on it.
      if (task.status !== 'running' && !this.inFlight(task.id) && !this.untaken(task.id, peer)) continue;
      const key = `${task.id}:${since}`;
      if (this.told.has(key)) continue;
      this.told.add(key);
      const name = row?.name ?? peer.slice(0, 8);
      store.reportAgentTask(`computer-lost:${task.id}:${since}`, [], task.id,
        `[heya 任务 #${task.id}] 这个任务在 ${name} 上跑，${name} 已经 ${Math.round((now() - since) / 60_000)} 分钟连不上了（可能断网、合盖或关机）。`
        + `\n先问${callName()}要不要换台：换回这台用 \`${heyaBin} task move ${task.id} local --confirm\`；${name} 可能还在跑，换过来后两边可能都动了同一份东西。${callName()}没同意前不要换。`,
        'uncertain', now(), 'error');
    }
  }
}
