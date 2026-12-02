import { NO_APPROVAL_DEADLINE } from '../../store/approval.ts';
import type { AgentProgress } from '../../agent/progress.ts';
import type { TaskWhere } from '../../computers/where.ts';
import { memoTask } from '../../store/task-memo.ts';
import type { AgentAlert } from '../../store/agent-sessions.ts';
import { waitObservation, taskWaitStart } from '../../agent/task-wait-observation.ts';
import { readStop } from '../../agent/task-stop.ts';
import { WAIT_KINDS, type WaitKind, type WaitReason } from '../../agent/wait-reason.ts';
import { hasRemoteWaitSnapshot, remoteWaitReason } from '../../computers/task-wait-state.ts';
import { isPeerMachine, peerOf } from '../../computers/machine.ts';
import { waitCardInScope } from '../../store/task-wait-cards.ts';
import { taskLogical, type AgentTask, type Store } from '../../store/index.ts';
import { taskColumn, type ColumnReason, type TaskFacts } from './task-columns.ts';
import { factsOf, type TaskWaitView } from './task-family-view.ts';
import { taskPresentation } from './tasks.ts';

type Pending = ReturnType<Store['appPending']>;
export const COLUMN_WAIT_KIND: Record<ColumnReason, WaitKind | undefined> = {
  accepted: undefined,
  'approval-reported': undefined,
  'autopilot-held': undefined,
  closed: undefined, card: 'stuck', error: 'error', stuck: 'stuck', 'quiet-stuck': 'stuck', 'long-command': 'stuck',
  decide: 'question', do: 'do', reopened: undefined, running: undefined, background: undefined, dir: undefined,
  child: undefined, scheduled: 'external', done: undefined, halfway: 'stuck', asking: undefined, undelivered: undefined,
};
export const waitPriority = (reason: WaitReason): number => WAIT_KINDS.indexOf(reason.kind);

function cardScope(store: Store, task: AgentTask, call: string, started: number, at: number): boolean {
  if (at < started) return false;
  const agent = /^agent:(\d+):/.exec(call);
  if (agent && store.currentAgentSession(taskLogical(task.id))?.id !== Number(agent[1])) return false;
  const peer = /^peer(?:-question)?:([^:]+):/.exec(call);
  return peer ? isPeerMachine(task.machine) && peer[1] === peerOf(task.machine) : !isPeerMachine(task.machine);
}

// Match the shared subscription outage to the stopped task (or its generated card).
// API-account failures and peer outages are not represented by this daemon's alert.
export function sharesClaudeAlert(store: Store, task: AgentTask, alert: AgentAlert, question?: string): boolean {
  if (isPeerMachine(task.machine)) return false;
  const stop = readStop(store, task.id);
  return !!stop && stop.seat === task.seat && stop.at >= alert.since
    && stop.fault.source === 'claude' && stop.fault.kind === alert.kind
    && (question === undefined || stop.question === question);
}

function currentObservation(store: Store, logical: string, lastActivity: number) {
  const observation = waitObservation(store, logical);
  if (observation?.kind === 'permission' && lastActivity > observation.sampledAt) return;
  return observation;
}

export function observedPermission(store: Store, task: AgentTask, facts: TaskFacts, quiet: boolean): boolean {
  if (task.kind !== 'claude' || !['running', 'idle'].includes(task.status)) return false;
  if (!isPeerMachine(task.machine)) return currentObservation(store, taskLogical(task.id), facts.lastActivity)?.kind === 'permission';
  const wait = remoteWaitReason(store, task, quiet, facts.now, true);
  return !!wait && !wait.stale;
}

export function ownWaitReason(store: Store, task: AgentTask, pending: Pending, facts: TaskFacts, machineName: string, quiet = false, snapshot = false, childRunning = false): WaitReason | undefined {
  if (!['running', 'idle'].includes(task.status)) return;
  const logical = taskLogical(task.id), remote = isPeerMachine(task.machine);
  const observation = remote ? undefined : currentObservation(store, logical, facts.lastActivity);
  const started = taskWaitStart(store, logical);
  const candidates: WaitReason[] = [];
  const add = (kind: WaitKind | undefined) => {
    if (kind) candidates.push(kind === 'auth' ? { kind, machineName: machineName.trim() || '本机' } : { kind });
  };
  const stop = remote ? undefined : readStop(store, task.id);
  const fault = stop && stop.seat === task.seat && started <= stop.at && !store.prepare(
    "SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND createdAt>? LIMIT 1").get(logical, stop.at);
  const login = fault && stop?.fault.kind === 'auth' && stop.fault.source === 'claude';
  const cards = new Set<string>();
  const kinds = new Set<WaitKind>();
  for (const item of pending) {
    if (item.task !== task.id || item.answered || item.expiresAt !== undefined && item.expiresAt <= facts.now) continue;
    const key = JSON.stringify([item.target, item.id, item.index]);
    if (cards.has(key)) continue;
    cards.add(key);
    const row = item.target === 'approval' ? store.approval(item.id) : store.agentQuestion(item.id);
    if (!row || !waitCardInScope(store, item.id, task.id) || !cardScope(store, task, row.callId, row.expiresAt === NO_APPROVAL_DEADLINE ? 0 : started, item.createdAt)) continue;
    if (login && stop.question === item.id) return { kind: 'question' };
    kinds.add(item.target === 'approval' || ('kind' in row && row.kind === 'plan') ? 'approval' : 'question');
  }
  if (!snapshot) for (const kind of kinds) add(kind);
  const observed = observation?.kind === 'permission' ? 'approval' : observation?.kind;
  if (observed === 'approval' || observed === 'question') {
    const same = observed === 'approval'
      ? store.prepare("SELECT id,callId,createdAt FROM approvals WHERE createdAt>=? AND callId LIKE 'agent:%'").all(started).filter(row => store.taskOfCall(String(row.callId)) === task.id)
      : [];
    const plans = store.prepare('SELECT id,callId,createdAt FROM agent_questions WHERE logical=? AND kind=? AND createdAt>=?').all(logical, observed === 'approval' ? 'plan' : 'ask', started);
    if (![...same, ...plans].some(row => waitCardInScope(store, String(row.id), task.id, false) && cardScope(store, task, String(row.callId), started, Number(row.createdAt)))) add(observed);
  } else add(observed);
  if (login) add('auth');
  else if (fault) add('error');
  const remoteReason = remote ? remoteWaitReason(store, task, quiet, facts.now) : undefined;
  if (remoteReason && !kinds.has(remoteReason.kind)) candidates.push(remoteReason.kind === 'auth'
    ? { ...remoteReason, machineName: machineName.trim() || remoteReason.machineName } : remoteReason);
  const moved = store.prepare("SELECT 1 FROM sqlite_master WHERE name='computer_moves'").get()
    ? Number(store.prepare('SELECT at FROM computer_moves WHERE task=?').get(task.id)?.at ?? 0) : 0;
  const lateBlocked = remote && facts.lastEvent === 'blocked' && hasRemoteWaitSnapshot(store, task, facts.reportAt);
  const fresh = !lateBlocked && !facts.ownerSpokeSince && facts.reportAt >= Math.max(started, moved);
  const column = taskColumn({ ...facts, card: false, ownerSpokeSince: !fresh }, childRunning);
  add(COLUMN_WAIT_KIND[column.reason]);
  if (!facts.executing && fresh && !facts.approvalOnly && facts.destination === 'ask') add('question');
  if (!facts.executing && fresh && !facts.approvalOnly && facts.destination === 'do') add('do');
  if (!facts.executing && fresh && facts.lastEvent === 'error') add('error');
  if ((facts.destination === 'external' && (fresh || !facts.reportAt) && facts.work.length > 0) || facts.scheduled) add('external');
  if (!snapshot && facts.card && store.agentQueueHeld(logical)) add('stuck');
  return candidates.sort((a, b) => waitPriority(a) - waitPriority(b))[0];
}

type WaitTarget = { id: number; title: string };
export type TaskWaitLocation = (task: Pick<AgentTask, 'machine'>) => TaskWhere | undefined;
type WaitInputs = {
  pending: Pending; scheduled: Set<number>; now: number; localName: string;
  where?: TaskWaitLocation; quiet?: boolean; view?: TaskWaitView; progress?: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>>;
};

export function projectTaskWait(store: Store, task: AgentTask, ownFacts: ReturnType<typeof factsOf> | undefined,
  children: readonly WaitTarget[], inputs: WaitInputs, childRunning = false) {
  const { pending, scheduled, now, localName, where, progress, view } = inputs;
  const ownLocation = where?.(task);
  type PickedWait = { reason: WaitReason; target: WaitTarget; quiet?: boolean; permission: boolean };
  const byTask = new Map<number, PickedWait>();
  const add = (target: WaitTarget, facts: ReturnType<typeof factsOf>, quiet?: boolean) => {
    if (!facts.wait) return;
    const entry = { reason: facts.wait, target, quiet, permission: facts.permission };
    byTask.set(target.id, entry);
    return entry;
  };
  const ownQuiet = ownLocation?.quiet ?? inputs.quiet;
  if (ownFacts?.approvalOnly && childRunning && ownFacts.wait?.kind === 'stuck') {
    // Re-evaluate the parent's wait with the same running descendant as the board column.
    const wait = ownWaitReason(store, task, pending, ownFacts, view?.name(task) ?? localName, ownQuiet, false, true);
    ownFacts = { ...ownFacts, wait };
  }
  let best = ownFacts && add(task, ownFacts, ownQuiet);
  for (const target of [...children].sort((a, b) => a.id - b.id)) {
    const child = memoTask(store, target.id);
    if (!child) continue;
    const card = pending.some(item => !item.answered && item.task === child.id);
    const logical = taskLogical(child.id), computer = where?.(child);
    const facts = factsOf(store, child, taskPresentation(store, child, now, card), card, scheduled, now, {
      step: child.status === 'running' || child.status === 'idle' ? progress?.taskStep(logical) : undefined,
      turnAt: child.status === 'running' ? progress?.taskTurnAt?.(logical) : undefined,
    }, computer?.quiet, { pending, name: computer?.name ?? localName, view });
    const entry = add(target, facts, computer?.quiet);
    if (entry && (!best || waitPriority(entry.reason) < waitPriority(best.reason))) best = entry;
  }
  return { best, byTask };
}

export function taskWaitIsQuestion(projection: ReturnType<typeof projectTaskWait> | undefined, target: number): boolean {
  return projection?.byTask.get(target)?.reason.kind === 'question';
}

export function hostedWaitReason(store: Store, task: AgentTask, now: number, machineName: string, step: unknown) {
  const pending = store.appPending(now);
  return factsOf(store, task, taskPresentation(store, task, now, false), false,
    new Set(store.agentTaskHasOpenSchedule(task.id) ? [task.id] : []), now, { step, hostedReport: store.readMetadata(`hosted-task-report:${task.id}`) },
    false, { pending, name: machineName, snapshot: true }).wait;
}
