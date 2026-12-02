import { taskBackgroundInDb } from '../../agent/task-background.ts';
import type { WaitReason } from '../../agent/wait-reason.ts';
import { DELIVERY_WAIT_MS, forwardedOutbox, forwardedRows } from '../../computers/forwarded.ts';
import { isPeerMachine, peerOf } from '../../computers/machine.ts';
// A task another task started (agent_tasks.parent) is part of that one in Heya:
// it stays under the top existing task, even after its parent closes; an orphan lists itself. Its cards hang there, and its
// error, stuck or card puts the parent in 等你 with a line saying which child and why; the parent's
// page lists its children and how far each got. Its questions go to the parent first (task-family.ts).
import type { AgentProgress } from '../../agent/progress.ts';
import { requestProvenance, taskLogical, type AgentTask, type Store } from '../../store/index.ts';
import { taskPlan, taskPlanState } from '../../store/task-plans.ts';
import { taskSafeguard } from '../../store/task-safeguards.ts';
import { memoTask } from '../../store/task-memo.ts';
import { record } from './input.ts';
import { QUIET_STUCK_MS, deliveryFacts, taskColumn, taskColumnPresentation, taskFacts, type ColumnReason, type ColumnResult, type TaskFacts, type YouReason } from './task-columns.ts';
import { taskBackground, taskPresentation } from './tasks.ts';

import { observedPermission, ownWaitReason, projectTaskWait, taskWaitIsQuestion, type TaskWaitLocation } from './task-wait-reason.ts';
import { youActivity, youReason, youSummary, YOU_REASONS, type YouActivity, type YouContext, type TaskActionClient } from './task-you-actions.ts';

export type ChildNeed = { id: number; title: string; why?: string; reason: ColumnReason; column?: ColumnResult['column'] };
// Whether the computer a task runs on has gone quiet, asked per task: a child is judged by its own
// computer, never its parent's (where.ts taskWhere).
export type TaskQuiet = (task: Pick<AgentTask, 'machine'>) => boolean;
// What a task left running, as the apps show it on a card or in the task's now line.
export type ChildBackground = { kind?: string; label: string; startedAt: number };
// What a parent's page says of a child when its row opens: no page of its own, so how far it
// got (its plan, its step now), where it is stuck, and on which computer; never its prompt nor its seat.
export type ChildLine = ChildNeed & { column: ColumnResult['column']; plan?: { done: number; total: number }; step?: string; stuck?: string; machine?: string;
  // What it left running: a card in 在做 says this instead of a quiet age while anything runs.
  background?: ChildBackground[];
  // Whether it is at work now: a turn under way or work it left running. The apps mark its plan 进行中 by this.
  moving: boolean;
  // When it last did anything: its turn, its latest step, its report or its plan. The apps age a card by it.
  lastActionAt?: number };

// What a task left running, services (a dev server left up on purpose) out: not work under way.
function backgroundOf(store: Store, task: Pick<AgentTask, 'id' | 'status' | 'updatedAt' | 'machine'>, now: number, quiet: boolean): ChildBackground[] {
  return taskBackground(store, task, now, false, quiet).filter(item => item.service !== true)
    .map(({ kind, label, startedAt }) => ({ kind, label, startedAt }));
}

// The task shown in the list: follow parents regardless of status.
// Direct parent plus ten further hops: preserve the original eleven-ancestor bound.
// Missing records fall back to the last existing task; a cycle elects its smallest id.
export function shownParent(store: Store, task: Pick<AgentTask, 'id' | 'parent'>): number | undefined {
  const path: number[] = [task.id];
  let next = task.parent, top: number | undefined;
  for (let depth = 0; next && depth < 11; depth++) {
    const cycle = path.indexOf(next);
    if (cycle >= 0) {
      top = Math.min(...path.slice(cycle));
      return top === task.id ? undefined : top;
    }
    const parent = memoTask(store, next);
    if (!parent) break;
    path.push(parent.id);
    top = parent.id;
    next = parent.parent;
  }
  return top === task.id ? undefined : top;
}

export const childNeeds = <T extends { column: ColumnResult['column']; reason: ColumnReason }>(child: T): child is T & { column: 'you'; reason: YouReason } =>
  child.column === 'you' && Object.hasOwn(YOU_REASONS, child.reason);

// askParent can relay only to running/idle parents. A missing or closed direct parent leaves the owner responsible.
function relayBlocked(store: Store, child: AgentTask): boolean {
  const parent = child.parent ? memoTask(store, child.parent) : undefined;
  return !parent || parent.status !== 'running' && parent.status !== 'idle';
}

// Preserve taskColumn's result before the board relabels non-escalating 'you' as waiting.
// Only descendantLines uses this internal field; childLines keeps the public board shape.
type DescendantLine = ChildLine & { ownColumn: ColumnResult };

// One selection order for list and page: running first, then eligible waiting, oldest id first.
// Unknown remote schedule rules cannot prove a one-shot wait; do not guess from its boolean snapshot.
export function workingChild<T extends { id: number; column: ColumnResult['column']; reason: ColumnReason; ownColumn?: ColumnResult }>(
  store: Store, children: T[]): T | undefined {
  let schedules: ReturnType<Store['agentSchedules']> | undefined;
  const eligible = children.filter(child => {
    const column = child.ownColumn ?? child;
    if (column.column === 'running') return true;
    if (column.column !== 'waiting') return false;
    if (column.reason !== 'scheduled') return true;
    schedules ??= store.agentSchedules().filter(row => row.doneAt === null && row.cancelledAt === null);
    const pending = schedules.filter(row => row.task === child.id);
    const ancestors = new Set<number>();
    let task = memoTask(store, child.id);
    while (task?.parent && !ancestors.has(task.parent)) {
      ancestors.add(task.parent);
      task = memoTask(store, task.parent);
    }
    return pending.length > 0 && pending.every(row => 'at' in row.rule
      || 'after' in row.rule && !ancestors.has(row.rule.after));
  });
  return eligible.sort((a, b) => Number(b.column === 'running') - Number(a.column === 'running') || a.id - b.id)[0];
}

// A parent's column can reflect its descendant's work or wait.
export function withChildRunning(parent: ColumnResult | undefined, childColumn: ColumnResult['column'] | undefined): ColumnResult | undefined {
  return childColumn && (parent?.column === 'waiting' || parent?.column === 'done' || parent?.column === 'closed') ? { column: childColumn === 'running' ? 'running' : 'waiting', reason: 'child' } : parent;
}

// The column of a task as read by callers that do not need its wait explanation.
export function columnOf(store: Store, task: AgentTask, shown: ReturnType<typeof taskPresentation>,
  card: boolean, scheduled: Set<number>, now: number, value: Record<string, unknown> = {}, quiet = false): ColumnResult {
  return taskColumn(factsOf(store, task, shown, card, scheduled, now, value, quiet));
}

type WaitFacts = { wait?: WaitReason; permission: boolean };
export type TaskWaitView = {
  cache: Map<number, WaitFacts>;
  onError?: (id: number, error: unknown) => void;
  name: (task: AgentTask) => string;
};

// What the column rules read for a task, also what Heya's ask reads (task-halfway.ts).
export function factsOf(store: Store, task: AgentTask, shown: ReturnType<typeof taskPresentation>,
  card: boolean, scheduled: Set<number>, now: number, value: Record<string, unknown> = {}, quiet = false, waitInput?: { pending: PendingRow[]; name: string; snapshot?: boolean; view?: TaskWaitView }): TaskFacts & WaitFacts {
  const background = taskBackgroundInDb(store.db, task, now, quiet);
  const step = record(value.step) && typeof value.step.at === 'number' ? { at: value.step.at } : null;
  const facts = taskFacts(store, task, shown, { card: card || shown.displayState === 'waiting' && !shown.incomplete && !shown.decide,
    background, scheduled: scheduled.has(task.id), step, hostedReport: value.hostedReport as Parameters<typeof taskFacts>[3]['hostedReport'], turnAt: typeof value.turnAt === 'number' ? value.turnAt : null, now });
  const pending = waitInput?.pending ?? [];
  const view = waitInput?.view;
  let result = view?.cache.get(task.id);
  if (!result) {
    try {
      const wait = waitInput || !facts.card && (facts.pendingDelivery || isPeerMachine(task.machine))
        ? ownWaitReason(store, task, pending, facts, view?.name(task) ?? waitInput?.name ?? task.machine ?? '', quiet, waitInput?.snapshot) : undefined;
      const permission = wait?.kind === 'approval' && !wait.stale && !pending.some(item => !item.answered && item.task === task.id)
        && observedPermission(store, task, facts, quiet);
      result = { wait, permission };
    } catch (error) {
      if (!view) throw error;
      view.onError?.(task.id, error);
      result = { permission: false };
    }
    view?.cache.set(task.id, result);
  }
  return { ...facts, ...result, terminalPermission: result.permission && !facts.card && (facts.pendingDelivery || isPeerMachine(task.machine)) };
}

// The line under a task's title: what it is doing now, read from the same facts and rules as the list's
// columns. 做完了, a turn at work, background work, the child it waits on, the owner's turn, nothing moving, 在等别的.
// `moving` says it is at work whatever the line says: a turn under way or work it left running, so a plan's first
// unticked step reads 进行中 even while the owner's turn (a card) wins the line.
type ActivityBody =
  | { kind: 'done' }
  | { kind: 'working'; step?: string }
  | { kind: 'background'; label: string; startedAt: number; count: number }
  | { kind: 'child'; id: number; title: string; step?: string; background?: ChildBackground[] }
  | YouActivity
  | { kind: 'quiet'; minutes: number; stuck: boolean }
  | { kind: 'waiting' };
export type TaskActivity = { moving: boolean } & ActivityBody;
// A 在做 card says 没动静 from this long without a step, the accent 卡住 from 30 (task-columns QUIET_STUCK_MS).
const QUIET_LINE_MS = 15 * 60_000;
export const STUCK_LINE_MS = 30 * 60_000;

// Use the target's own clock, including when a descendant puts its parent in 需要你.
function queuedOwner(store: Store, requestId: string): boolean {
  const request = store.agentRequest(requestId);
  return !!request && requestProvenance(request)?.kind === 'owner';
}

export function youContext(store: Store, id: number, reason: YouActivity['reason'], now: number, cards: number,
  progress?: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>>, quiet = false, computerName?: string): YouContext {
  const paused = cards === 0 && reason === 'card' && store.agentQueueHeld(taskLogical(id));
  const task = reason === 'undelivered' || reason === 'quiet-stuck' || reason === 'long-command' ? memoTask(store, id) : undefined;
  if (!task) return { now, cards, paused };
  const logical = taskLogical(id);
  if (reason === 'undelivered') {
    const queued = store.queuedAgentRequests(logical);
    const local = queued.filter(row => requestProvenance(row)?.kind === 'owner')
      .map(row => ({ at: row.createdAt, id: String(store.agentRequestRowid(row.requestId)), computer: undefined, withdraw: true }));
    const remote = isPeerMachine(task.machine) ? forwardedRows(store.db, id)
      .filter(row => row.startedAt === null && row.answeredAt === null && row.unsupportedAt === null)
      .map(row => ({ at: row.forwardedAt, id: row.envelope, computer: computerName ?? peerOf(task.machine!).slice(0, 8),
        stored: row.deliveredAt !== null, owner: queuedOwner(store, row.requestId), item: forwardedOutbox(store.db, row.envelope, id, task.machine ?? null) })) : [];
    const overdue = (row: { at: number }) => now - row.at >= DELIVERY_WAIT_MS;
    const ownerOverdue = local.some(overdue) || remote.some(row => row.owner && overdue(row));
    const remoteOwner = remote.filter(row => row.owner && overdue(row) && (row.item || row.stored)).reverse()
      .map(row => ({ ...row, withdraw: !!row.item && !row.item.dependent }));
    const target = remoteOwner.find(row => row.withdraw) ?? local.find(overdue) ?? remoteOwner[0];
    const since = target?.at ?? Math.min(...queued.map(row => row.createdAt), ...remote.map(row => row.at));
    return { now, cards, paused, since: Number.isFinite(since) ? since : undefined, delivery: target,
      withdrawUnavailable: ownerOverdue && !target?.withdraw, onlyNonOwnerOverdue: !ownerOverdue };
  }
  const step = progress?.taskStep(logical)?.at ?? 0, turn = progress?.taskTurnAt?.(logical) ?? 0;
  const work = reason === 'long-command'
    ? taskBackground(store, task, now, false, quiet).filter(item => item.service !== true && now - Math.max(item.startedAt, item.activeAt ?? 0) >= QUIET_STUCK_MS)
    : [];
  const since = reason === 'quiet-stuck' ? Math.max(step, turn)
    : work.length ? Math.min(...work.map(item => item.activeAt ?? item.startedAt)) : task.updatedAt;
  return { now, cards, paused, since: since || task.updatedAt };
}

// The selected cause owns the explanation and its actions. The legacy lane
// supplies the finer subtype and the fallback when no current cause is known.
export function projectedYou(store: Store, task: Pick<AgentTask, 'id' | 'title'>,
  own: ColumnResult | undefined, children: readonly (ChildNeed & { column: 'you'; reason: YouReason })[],
  now: number, cards: number, progress: Parameters<typeof youContext>[5],
  projection?: ReturnType<typeof projectTaskWait>, quiet = false, where?: TaskWaitLocation) {
  // Preserve the mainline choice (first needing child, then own lane) for delivery.
  const selected = children[0] ?? (own?.column === 'you' ? own : undefined);
  const deliveryTarget = children[0] ?? task;
  const deliveryTask = selected?.reason === 'undelivered' || selected?.reason === 'stuck' ? memoTask(store, deliveryTarget.id) : undefined;
  const delivery = deliveryTask && selected?.reason === 'stuck' ? deliveryFacts(store.db, deliveryTask, now) : undefined;
  const deliveryWait = projection?.byTask.get(deliveryTarget.id);
  const permissionBlocksDelivery = (selected?.reason === 'undelivered' || delivery?.pendingDelivery) && deliveryWait?.permission;
  const source = permissionBlocksDelivery ? deliveryWait : projection?.best;
  if (!permissionBlocksDelivery && (selected?.reason === 'undelivered'
    || delivery?.deliveryLost && delivery.undeliveredSince !== undefined && now - delivery.undeliveredSince >= DELIVERY_WAIT_MS)) {
    const target = deliveryTarget;
    const row = deliveryTask;
    const location = row && where?.(row);
    const context = youContext(store, target.id, 'undelivered', now, cards, progress, location?.quiet ?? quiet, location?.name);
    const wait = deliveryWait?.reason;
    return { target, context, reason: 'undelivered' as const, wait };
  }
  const target = source?.target ?? children[0] ?? task;
  const lane = target.id === task.id ? own : children.find(child => child.id === target.id);
  const fallback = lane?.column === 'you' && lane.reason !== 'undelivered' ? lane.reason : 'stuck';
  const context = youContext(store, target.id, fallback, now, cards, progress, source?.quiet ?? quiet);
  context.terminalPermission = source?.permission;
  const reason = youReason(fallback, source?.reason, context);
  if (reason === 'decide' || reason === 'do' || reason === 'error' || reason === 'stuck') {
    const row = memoTask(store, target.id);
    if (row) {
      const shown = taskPresentation(store, row, now);
      const facts = taskFacts(store, row, shown, { card: false, background: [], scheduled: false, now });
      context.provider = row.kind;
      context.safeguarded = taskSafeguard(store.db, row.id) ? shown.stuck : undefined;
      context.errorDetail = reason === 'error' ? shown.stuck : undefined;
      context.blocked = facts.lastEvent === 'blocked' && !facts.ownerSpokeSince;
      if (reason === 'decide' || reason === 'do') {
        context.item = shown.destinationItem;
        context.replyRef = shown.latestReport ? `report:${shown.latestReport}` : undefined;
      }
    }
  }
  if (reason !== fallback || source?.reason.kind === 'auth' || source?.reason.kind === 'external') delete context.since;
  return { target, context, reason, wait: source?.reason };
}

export function taskActivity(store: Store, task: AgentTask,
  shown: ReturnType<typeof taskPresentation>, card: boolean, scheduled: Set<number>, now: number,
  value: Record<string, unknown> = {}, quiet = false, family: DescendantLine[] = [], cards = 0, progress?: Parameters<typeof youContext>[5],
  pending: PendingRow[] = [], where?: TaskWaitLocation, localName = '本机', platform?: TaskActionClient, view?: TaskWaitView): { activity: TaskActivity; presentation: ReturnType<typeof taskColumnPresentation> } {
  // The list's judgment first: a child waiting on the owner puts its parent in 等你, a child at work keeps it running.
  // `family` is every descendant the list would group under this task (descendantLines), not only its direct children.
  const facts = factsOf(store, task, shown, card, scheduled, now, value, quiet, { pending, name: where?.(task)?.name ?? localName, view });
  // The board relabels a child's non-escalating owner requests as waiting; these are not waiting in taskColumn.
  const need = family.find(childNeeds), working = workingChild(store, family);
  const own = taskColumn(facts, working?.column === 'running');
  const base = withChildRunning(own, working?.column) ?? own;
  // A child waiting on the owner shows the parent in 需要你; whether the parent itself is at work stays its own fact.
  const column = need ? { column: 'you' as const, reason: need.reason } : base;
  const background = backgroundOf(store, task, now, quiet);
  // At work is its own fact: a turn under way or work left running, whatever the line ends up saying.
  const act = (result: ActivityBody, question = false) => ({
    presentation: taskColumnPresentation(column, question),
    activity: { moving: base.column === 'running' || (own.reason === 'card' && facts.executing && now - facts.lastActivity < STUCK_LINE_MS), ...result },
  });
  if (need || column.column === 'you') {
    const children = family.filter(childNeeds);
    const source = projectTaskWait(store, task, facts, children, { pending, scheduled, now, localName, where, progress, quiet, view }, working?.column === 'running');
    const { target, reason, context, wait } = projectedYou(store, task, own, children, now, cards, progress, source, quiet, where);
    return act(youActivity(task.id, target, reason, { ...context, moreChildren: children.length - Number(target.id !== task.id) }, wait, platform), taskWaitIsQuestion(source, need?.id ?? task.id));
  }
  if (column.column === 'done' || column.column === 'closed') return act({ kind: 'done' });
  // Schedules and old approval-only reports can wait without an active turn or follow-up.
  if (column.column === 'waiting' && (column.reason === 'scheduled' || column.reason === 'approval-reported')) return act({ kind: 'waiting' });
  const rawStep = record(value.step) ? value.step : undefined;
  const step = rawStep && typeof rawStep.summary === 'string'
    ? { summary: rawStep.summary, at: typeof rawStep.at === 'number' ? rawStep.at : 0 } : undefined;
  const turnAt = typeof value.turnAt === 'number' ? value.turnAt : 0;
  const lastActionAt = Math.max(task.updatedAt, step?.at ?? 0, turnAt, shown.reportedAt ?? 0,
    taskPlanState(store.db, task.id)?.updatedAt ?? 0, ...background.map(item => item.startedAt));
  const quietMs = Math.max(0, now - lastActionAt), minutes = Math.floor(quietMs / 60_000);
  if (column.reason === 'child' && working) {
    return act({ kind: 'child', id: working.id, title: working.title,
      ...(working.column === 'running' && working.step ? { step: working.step } : {}), ...(working.background?.length ? { background: working.background } : {}) });
  }
  // Show the background label when the same facts put the task in running.
  if (column.column === 'running' && background.length) return act({ kind: 'background', label: background[0]!.label, startedAt: background[0]!.startedAt, count: background.length });
  // A turn under way keeps its own words: quiet is for one with nothing running.
  if (column.reason === 'running') return act({ kind: 'working', ...(step ? { step: step.summary } : {}) });
  // Nothing running and not done: it is stopped, not "Heya 在做". The apps word under 15 minutes as 停下.
  return act({ kind: 'quiet', minutes, stuck: quietMs >= STUCK_LINE_MS });
}

// A parent's row while a child waits on the owner: in 等你 on the Mac and the iPhone as they read it
// today (displayState waiting with no unfinished plan), saying which child and why.
export function withChildNeeds<T extends { displayState: string; incomplete?: boolean }>(shown: T, needs: ChildNeed[]): T & { childNeeds?: ChildNeed[] } {
  if (!needs.length) return shown;
  const { incomplete: _, ...rest } = shown;
  return { ...rest, displayState: shown.displayState === 'error' ? 'error' : 'waiting', childNeeds: needs } as T & { childNeeds: ChildNeed[] };
}

type PendingRow = ReturnType<Store['appPending']>[number];
// What the caller already read for every parent it asks about (task-routes.ts): the pending
// cards and the scheduled tasks are the same for all of them, so they are read once, not per parent.
export type ChildInputs = { pending?: PendingRow[]; scheduled?: Set<number>; view?: TaskWaitView };

// The pending cards and schedules the caller already read, or one read for all the children it asks about.
function childInputs(store: Store, now: number, given?: ChildInputs): { pending: PendingRow[]; scheduled: Set<number> } {
  return {
    pending: (given?.pending ?? store.appPending(now)).filter(item => !item.answered),
    scheduled: given?.scheduled ?? new Set(store.agentSchedules().filter(row => row.task !== null && row.doneAt === null && row.cancelledAt === null).map(row => row.task!)),
  };
}

// One child as its parent's page reads it, and as the list's rows read it.
function childLineOf(store: Store, child: AgentTask, now: number, progress: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>> | undefined,
  quiet: boolean, pending: PendingRow[], scheduled: Set<number>, view?: TaskWaitView): DescendantLine {
  const card = pending.some(item => item.task === child.id);
  // Its step and turn, as the list reads them (task-routes.ts): what says it moved on since a notice, or went quiet.
  const live = child.status === 'running' || child.status === 'idle', now_ = live ? progress?.taskStep(taskLogical(child.id)) ?? null : null;
  const turnAt = child.status === 'running' ? progress?.taskTurnAt?.(taskLogical(child.id)) ?? null : null;
  const background = backgroundOf(store, child, now, quiet);
  const shown = taskPresentation(store, child, now, card);
  const facts = factsOf(store, child, shown, card, scheduled, now, { step: now_, turnAt }, quiet, { pending, name: child.machine ?? '', view });
  const column = taskColumn(facts);
  // Questions wait on the parent only while their direct parent can relay them (askParent).
  // The same lane feeds childNeeds, the list and taskActivity.
  const lane = column.column === 'you' && YOU_REASONS[column.reason].relay && !relayBlocked(store, child) ? 'waiting' : column.column;
  // A child the board shows in 轮到你 or 在等别的 says the step it was on too, not only one in 在做:
  // both groups' cards have a line for what it does now.
  const steps = taskPlan(store.db, child.id);
  const step = lane === 'running' || lane === 'you' || lane === 'waiting' ? now_?.summary : undefined;
  // What counts as moving: a turn starting or ending, a step, a report, or a plan written anew.
  // Only 在做 asks how long it has been quiet: 在等别的 waits on something else, so its
  // card says neither 没动静 nor 卡住, and nobody else needs the time.
  // One Heya is asking, or whose words are on their way, waits on nothing of its own: its time is kept.
  const lastActionAt = lane === 'running' || lane === 'waiting' && (column.reason === 'asking' || column.reason === 'undelivered')
    ? Math.max(child.updatedAt, now_?.at ?? 0, turnAt ?? 0, shown.reportedAt ?? 0,
      taskPlanState(store.db, child.id)?.updatedAt ?? 0, ...background.map(item => item.startedAt))
    : 0;
  let why: string | undefined;
  if (column.column === 'you') {
    const { wait } = facts;
    const context = youContext(store, child.id, column.reason, now, pending.filter(item => item.task === child.id).length, progress, quiet);
    context.terminalPermission = facts.permission;
    const reason = youReason(column.reason, wait, context);
    if (reason === 'decide' || reason === 'do') context.item = shown.destinationItem;
    if (reason === 'error') context.errorDetail = shown.stuck;
    why = youSummary(child.id, child, reason, context, wait).why;
  }
  return { id: child.id, title: child.title, ...(why ? { why } : {}), column: lane, reason: column.reason, ownColumn: column,
    // At work now: a turn under way or work it left running, never inferred from its column.
    moving: child.status === 'running' || background.length > 0,
    ...(steps.length ? { plan: { done: steps.filter(row => row.done).length, total: steps.length } } : {}),
    ...(step ? { step } : {}), ...(shown.stuck && column.reason === 'error' ? { stuck: shown.stuck } : {}), ...(child.machine ? { machine: child.machine } : {}),
    ...(background.length ? { background } : {}), ...(lastActionAt ? { lastActionAt } : {}) };
}

// A parent's page: each child, oldest first, with how far it got.
export function childLines(store: Store, id: number, now: number, progress?: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>>,
  quietOf?: TaskQuiet, given?: ChildInputs): ChildLine[] {
  const children = store.childAgentTasks(id);
  if (!children.length) return [];
  const { pending, scheduled } = childInputs(store, now, given);
  return children.map(child => {
    const { ownColumn: _, ...line } = childLineOf(store, child, now, progress, quietOf?.(child) ?? false, pending, scheduled, given?.view);
    return line;
  });
}

// Every descendant the owner sees under `id`: the list groups each row by shownParent (task-routes.ts), so a
// grandchild's need or turn reaches the top even through closed ancestors.
export function descendantLines(store: Store, id: number, now: number, progress?: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>>,
  quietOf?: TaskQuiet, given?: ChildInputs): DescendantLine[] {
  const { pending, scheduled } = childInputs(store, now, given);
  const lines: DescendantLine[] = [], seen = new Set<number>([id]);
  const walk = (parent: number) => {
    for (const child of store.childAgentTasks(parent)) {
      if (seen.has(child.id) || shownParent(store, child) !== id) continue;
      seen.add(child.id);
      lines.push(childLineOf(store, child, now, progress, quietOf?.(child) ?? false, pending, scheduled, given?.view));
      walk(child.id);
    }
  };
  walk(id);
  return lines;
}

// A card of a child hangs on its top ancestor: the parent's row and page show it.
export function cardTask(store: Store, task: number | null | undefined): { task?: number; child?: number } {
  if (!task) return {};
  const child = memoTask(store, task), parent = child && shownParent(store, child);
  return parent ? { task: parent, child: task } : { task };
}
