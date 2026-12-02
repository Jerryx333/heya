import { autopilotOn, currentAutopilotVerdict } from '../../store/autopilot.ts';
import type { Verdict } from '../../agent/autopilot-accept.ts';
// Which of Heya's four columns a task belongs in (,
//,;  老板决定: every round reports a destination and
// 进行中 is only facts), one rule list read top to bottom, the first match wins. Unread is not
// a column: the apps list a finished task's unread report under 需要你 as New reports until
// it is opened, out of the red count.
import { isSafeguardReport } from '../../agent/task-safeguards.ts';
import { taskSafeguard } from '../../store/task-safeguards.ts';
import { DatabaseSync } from 'node:sqlite';
import { taskBackgroundInDb } from '../../agent/task-background.ts';
import { effectiveDestination, reportSignals, type DestinationSignals, type EffectiveDestination } from '../../agent/task-destinations.ts';
import { DELIVERY_WAIT_MS, forwardedState } from '../../computers/forwarded.ts';
import { remotePermissionInDb } from '../../computers/task-wait-state.ts';
import { remoteTaskScheduled } from '../../computers/task-progress.ts';
import { isPeerMachine } from '../../computers/machine.ts';
import { HALFWAY_GRACE_MS, halfwayAskedAt } from './task-halfway.ts';
import { columnsSwitchedAt, type TaskDestination } from '../../store/task-destinations.ts';
import { lastFamilyApprovalHandledAt } from '../../store/task-approval-evidence.ts';
import { taskPlan } from '../../store/task-plans.ts';
import { taskDirWait } from '../../store/task-dir-lock.ts';
import { memoReport, memoRequest } from '../../store/task-memo.ts';
import { requestProvenance, taskLogical, type Store } from '../../store/index.ts';

export type Column = 'you' | 'running' | 'waiting' | 'done' | 'closed';
export type YouReason = 'card' | 'error' | 'stuck' | 'quiet-stuck' | 'long-command' | 'decide' | 'do' | 'reopened' | 'halfway' | 'undelivered';
type OtherReason = 'approval-reported' | 'accepted' | 'autopilot-held' | 'closed' | 'running' | 'background' | 'dir' | 'child' | 'scheduled' | 'done' | 'asking' | 'undelivered';
export type ColumnReason = YouReason | OtherReason;
export type ColumnResult = { column: 'you'; reason: YouReason } | { column: Exclude<Column, 'you'>; reason: OtherReason };

const columnIcons = { you: 'hand', running: 'spinner', waiting: 'clock', done: 'check', closed: 'closed' } as const;
type TaskBadge = 'question' | 'decide' | 'do' | 'check' | 'accepted' | 'autopilot-held';

export function taskColumnPresentation(result: ColumnResult, question = false) {
  const { column, reason } = result;
  let badge: TaskBadge | null = null;
  if (column === 'done') badge = reason === 'accepted' ? 'accepted' : 'check';
  if (column === 'waiting' && reason === 'autopilot-held') badge = 'autopilot-held';
  if (column === 'you') {
    if (reason === 'do') badge = 'do';
    if (reason === 'decide') badge = question ? 'question' : 'decide';
    if (reason === 'card' && question) badge = 'question';
  }
  return { column, columnReason: reason, icon: columnIcons[column], badge,
    ...(reason === 'approval-reported' ? { displayState: 'waiting' as const } : {}) };
}

type TaskOutput = { id: number; column?: unknown; columnReason?: unknown; icon?: unknown; badge?: unknown };

function presentationRules(shown: TaskOutput): string[] {
  const { column, columnReason, icon, badge } = shown;
  if (typeof column !== 'string' || !Object.hasOwn(columnIcons, column)) return [];
  const rules: string[] = [];
  if (icon !== columnIcons[column as Column]) rules.push('icon-column');
  if (badge === 'question' || badge === 'decide' || badge === 'do') {
    if (column !== 'you') rules.push('badge-column');
  } else if (badge === 'check' || badge === 'accepted') {
    if (column !== 'done') rules.push('badge-column');
  } else if (badge === 'autopilot-held' && (column !== 'waiting' || columnReason !== 'autopilot-held')) rules.push('badge-column');
  return rules;
}

function askingOverdue(f: TaskFacts, column: Column, columnReason: ColumnReason): boolean {
  const work = currentBackground(f);
  if (column === 'waiting' && columnReason === 'asking' && !(f.askedAt && f.reportAt > f.askedAt)) {
    const latest = Math.max(f.lastActivity, f.reportAt);
    const eligibleAt = work.length
      ? Math.max(Math.min(...work.map(item => item.activeAt === undefined ? item.startedAt + LONG_COMMAND_MS : item.activeAt + BACKGROUND_QUIET_MS)),
        latest + QUIET_STUCK_MS)
      : (latest || f.updatedAt || f.now) + HALFWAY_GRACE_MS;
    const waitingSince = f.askedAt || eligibleAt;
    return f.now - waitingSince >= QUIET_STUCK_MS;
  }
  return false;
}

// Without a step for this long, with nothing under it running, a turn is stuck.
export const QUIET_STUCK_MS = 30 * 60_000;
// Observed background commands are checked after twenty quiet minutes.
export const BACKGROUND_QUIET_MS = 20 * 60_000;
// A command or subagent whose own time limit is unknown is checked after this long, once its task has also gone quiet
// ( 评审第 3 条): Heya asks the task first (longWorkCheck); only a task that does not answer is the owner's.
export const LONG_COMMAND_MS = 2 * 3_600_000;

// What the rules read, gathered once (taskFacts) so the rules stay a pure function.
export type TaskFacts = {
  status: string;
  updatedAt?: number;
  safeguarded?: boolean;
  autopilot?: { verdict?: Verdict; current: boolean };
  card: boolean;            // an approval or question card waits, or the queue is held for the owner
  lastEvent?: string;       // the latest report's provenance event: report, error, blocked…
  reportAt: number;         // when that report came, 0 for none
  ownerSpokeSince: boolean; // the owner said something to the task after that report
  asks: boolean;            // 要你定 / 问你 in the report (read only to recognise a destination)
  does: boolean;            // 要你做 in the report, or a 交给 Heya not pressed
  incomplete: boolean;      // its plan has steps not done (the old rules still ask only then)
  work: { startedAt: number; activeAt?: number; observedAt?: number; label?: string }[]; // what it left running for this task, services left out
  dirWait: boolean;
  scheduled: boolean;       // a schedule of its own, not done or cancelled (where it runs, too)
  lastActivity: number;     // latest step or turn start, 0 when not known
  halfwayAsked: boolean;    // Heya asked it once where it stopped, and nothing was said to it since (task-halfway.ts)
  askedAt?: number;         // when that ask was made, 0 or absent when not asked this stretch
  // the destination that still holds (reported with `heya task end`, else read from the report).
  approvalOnly?: boolean;
  approvalHandledAt?: number;
  approvalReportedAt?: number;
  destination?: TaskDestination;
  remoteBackground?: boolean;
  doneAt?: number;           // time of the current, backed done; stale report text has no timestamp here
  executing: boolean;       // a request really went into a turn here, or a state snapshot says it runs there
  terminalPermission?: boolean;
  pendingDelivery?: boolean;
  undelivered: boolean;     // a request still waits to be delivered (no turn, nowhere)
  undeliveredSince?: number;
  starting?: boolean;
  redelivering?: boolean;
  deliveryLost?: boolean;
  awaitingReply?: boolean;  // a forwarded request was delivered there and no report answered it yet
  legacy: boolean;          // its report is from before this code first looked: the old rules judge it
  now: number;
};

// The rules, first match wins (老板决定: every round reports where it left, 进行中 only by facts).
// closed / card / error / stuck / reopened / long-command / quiet-stuck keep their old places. What is
// executing or working in the background with recent activity is 进行中 whatever it wrote; a request still waiting to be
// delivered is 在等别的 (undelivered). After DELIVERY_WAIT_MS it needs the owner unless the current turn is
// executing with recent progress and delivery has not been lost. The rest goes by its valid destination.
// Without one, Heya asks once; asked and still unclear, it is the owner's.
export function taskColumn(f: TaskFacts, childRunning = false): ColumnResult {
  const result = ordinaryColumn(f, childRunning);
  const needsRecovery = result.column === 'you' && (result.reason === 'undelivered' || result.reason === 'quiet-stuck'
    || result.reason === 'long-command' || result.reason === 'stuck' && f.deliveryLost || result.reason === 'halfway' && f.approvalOnly);
  if (f.redelivering && result.column === 'waiting' && result.reason === 'undelivered') return result;
  if (!f.autopilot?.current || needsRecovery || result.column === 'closed' || f.card || f.safeguarded || f.terminalPermission) return result;
  if (result.column === 'you' && (result.reason === 'decide' || result.reason === 'do')) return result;
  if (result.column === 'you' || f.autopilot.verdict?.passed === false && result.column !== 'running') return { column: 'waiting', reason: 'autopilot-held' };
  if (f.autopilot.verdict?.passed && result.column === 'done') return { column: 'done', reason: 'accepted' };
  if (result.column === 'done') return { column: 'waiting', reason: 'autopilot-held' };
  return result;
}

function autopilotFacts(db: DatabaseSync, taskId: number): TaskFacts['autopilot'] {
  if (!autopilotOn(db, taskId)) return;
  const row = currentAutopilotVerdict(db, taskId);
  return { current: true, ...(row ? { verdict: row.passed ? { passed: true } : { passed: false, missing: JSON.parse(row.missing) } } : {}) };
}

const workAt = (item: TaskFacts['work'][number]): number => Math.max(item.startedAt, item.activeAt ?? 0);

export function currentBackground(f: TaskFacts): TaskFacts['work'] {
  const at = f.doneAt ?? 0;
  return f.destination === 'done' && at > 0 && !f.executing
    ? f.work.filter(item => (f.remoteBackground ? item.observedAt ?? Infinity : workAt(item)) >= at) : f.work;
}

function doneAt(destination: EffectiveDestination | undefined, reportAt: number, reportSuperseded: boolean): number | undefined {
  if (destination?.destination !== 'done' || destination.unbacked) return;
  return destination.at ?? (reportSuperseded ? undefined : reportAt);
}

function ordinaryColumn(f: TaskFacts, childRunning = false): ColumnResult {
  const work = currentBackground(f);
  const r = (...[column, reason]: ['you', YouReason] | [Exclude<Column, 'you'>, OtherReason]): ColumnResult =>
    column === 'you' ? { column, reason } : { column, reason };
  const fresh = !f.ownerSpokeSince;
  if (f.status === 'closed' || f.status === 'stopped') return r('closed', 'closed');
  if (f.safeguarded) return r('you', 'decide');
  if (f.card) return r('you', 'card');
  if (f.terminalPermission) return r('you', 'stuck');
  if (f.lastEvent === 'error' && fresh && !f.executing) return r('you', 'error');
  // A turn that moved on after the notice (a new step) is no longer held by it.
  if (f.lastEvent === 'blocked' && fresh && f.lastActivity <= f.reportAt) return r('you', 'stuck');
  if (!f.executing && fresh && f.lastEvent === 'reopened') return r('you', 'reopened');
  // What the task plainly asked of the owner keeps its old place, before any guess that it is stuck
  // or that its background work matters more: ask / do only when no turn is running here.
  if (!f.executing && fresh && !f.approvalOnly && f.destination === 'ask') return r('you', 'decide');
  if (!f.executing && fresh && !f.approvalOnly && f.destination === 'do') return r('you', 'do');
  if (f.dirWait && !f.executing && !work.length) return r('waiting', 'dir');
  const recentStep = f.lastActivity > 0 && f.now - f.lastActivity < QUIET_STUCK_MS;
  const recentWork = work.some(item => f.now - workAt(item) < QUIET_STUCK_MS);
  const recentProgress = recentStep || recentWork;
  if (f.undelivered && f.undeliveredSince !== undefined && f.now - f.undeliveredSince >= DELIVERY_WAIT_MS
    && (f.deliveryLost || !f.executing || !recentProgress))
    return r('you', f.deliveryLost ? 'stuck' : 'undelivered');
  if (f.executing && (recentProgress || f.starting))
    return r('running', 'running');
  if (f.redelivering && !f.executing) return r('waiting', 'undelivered');
  if (recentWork || work.length && recentStep) return r('running', 'background');
  if (f.executing) return r('you', work.some(item => backgroundNeedsAsk(item, f.now)) ? 'long-command' : 'quiet-stuck');
  if (work.length) return longWorkCheck(f) === 'unanswered' ? r('you', 'long-command') : r('waiting', 'asking');
  // A round that has not even reached its session, or the other computer, is not under way.
  if (f.undelivered) return r('waiting', 'undelivered');
  // Stored by the other computer and nothing heard of it yet: on its way, neither running nor done.
  if (f.awaitingReply) return r('waiting', 'undelivered');
  // A schedule of its own it still waits for (what `external` reports) comes before any 收工: it will be woken.
  if (f.scheduled) return r('waiting', 'scheduled');
  if (fresh && f.approvalOnly) {
    const last = Math.max(f.reportAt, f.approvalReportedAt ?? 0, f.lastActivity, f.approvalHandledAt ?? 0);
    return !childRunning && f.now - last >= QUIET_STUCK_MS ? r('you', 'halfway') : r('waiting', 'approval-reported');
  }
  // done, or an ask the owner has answered since.
  if (f.destination) return r('done', 'done');
  // Nothing says where this round left. A report from before the switch, one the owner spoke after, a notice
  // (not a report) and a task with no report keep the old rule: only an unfinished plan is asked about.
  // Heya's own ask is not the owner speaking: asked, and the turn ended with no report, it is still judged ().
  const judged = f.lastEvent === 'report' && f.reportAt > 0 && !f.legacy && (!f.ownerSpokeSince || f.halfwayAsked);
  if (!judged && !f.incomplete) return r('done', 'done');
  // Heya asks it once (task-halfway.ts) and it waits for that ask; an ask that went into a turn is `executing`
  // above. Asked, and a later report still does not say: the owner's. Asked and silent for
  // QUIET_STUCK_MS: the owner's too.
  if (!f.halfwayAsked) return r('waiting', 'asking');
  if (f.reportAt > (f.askedAt ?? 0)) return r('you', 'halfway');
  return f.now - (f.askedAt ?? 0) >= QUIET_STUCK_MS ? r('you', 'halfway') : r('waiting', 'asking');
}

// Whether Heya should ask this task where it stopped (task-halfway.ts): the rules above say it waits for the ask.
export function needsDestinationAsk(f: TaskFacts): boolean {
  return !currentBackground(f).length && !f.halfwayAsked && taskColumn(f).reason === 'asking';
}

// How far the task's words have got, from heya.db alone; the list and the checkup read it the same way.
// Really executing: a request went into a turn here, or the session runs a turn of its own with nothing queued;
// on another computer, a state snapshot says it runs there with what was sent. A request only queued, or only
// handed to the outbox, is not a turn.
export const STARTING_GRACE_MS = 60_000;
type Delivery = Pick<TaskFacts, 'executing' | 'undelivered' | 'undeliveredSince' | 'starting' | 'deliveryLost' | 'awaitingReply' | 'pendingDelivery' | 'redelivering'>;
export function deliveryFacts(db: DatabaseSync, task: { id: number; status: string; machine?: string | null }, now: number): Delivery {
  const logical = taskLogical(task.id), remote = isPeerMachine(task.machine);
  const queued = db.prepare("SELECT * FROM agent_requests WHERE logical=? AND status='queued'").all(logical) as { createdAt: number; autoRetryAt?: number | null }[];
  const queuedAt = queued.map(row => Number(row.autoRetryAt ?? row.createdAt));
  const redelivering = queued.some(row => row.autoRetryAt != null && now - row.autoRetryAt < DELIVERY_WAIT_MS);
  const sent = remote ? forwardedState(db, task.id, now) : { undeliveredAt: [], awaiting: false, awaitingAt: [], started: false, lostAt: [], redelivering: false };
  // A peer ACK confirms storage. The destination session still has to take the request.
  const waiting = [...queuedAt, ...sent.undeliveredAt, ...sent.lostAt], since = waiting.length ? Math.min(...waiting) : undefined;
  const ending = task.status === 'closing' || task.status === 'stopping';
  const turn = remote
    ? task.status === 'running' && !queuedAt.length && (sent.started || !(sent.undeliveredAt.length || sent.awaiting || sent.lostAt.length))
    : db.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status IN ('sending','sent') LIMIT 1").get(logical) !== undefined
      || task.status === 'running' && !queuedAt.length;
  const startingAt = Math.min(...queued.map(row => Number(row.createdAt)), ...sent.undeliveredAt, ...sent.lostAt, ...sent.awaitingAt);
  const starting = Number.isFinite(startingAt) && now - startingAt < STARTING_GRACE_MS;
  const executing = ending || turn || starting;
  return { executing, starting, redelivering: redelivering || sent.redelivering, pendingDelivery: !ending && Number.isFinite(startingAt), deliveryLost: since !== undefined && !queuedAt.includes(since) && !sent.undeliveredAt.includes(since), undelivered: !ending && !starting && since !== undefined, ...(since === undefined ? {} : { undeliveredSince: since }), awaitingReply: !executing && sent.awaiting };
}

// Long background work: a task still taking steps is working, however long its background has run. Quiet for
// QUIET_STUCK_MS with old background work, an idle task is asked once whether its work still moves.
// Only an expired ask without a reply escalates quiet background work to the owner.
export const backgroundNeedsAsk = (item: TaskFacts['work'][number], now: number): boolean =>
  item.activeAt === undefined ? now - item.startedAt >= LONG_COMMAND_MS : now - item.activeAt >= BACKGROUND_QUIET_MS;

export type LongWorkCheck = 'none' | 'ask' | 'answered' | 'unanswered';
export function longWorkCheck(f: TaskFacts): LongWorkCheck {
  // Its report and Heya's ask count as moving too: the ask reads no step (task-halfway.ts), and the turn it wakes
  // may not have one yet.
  const askedAt = f.askedAt ?? 0, last = Math.max(f.lastActivity, f.reportAt, askedAt);
  if (last && f.now - last < QUIET_STUCK_MS) return 'none';
  if (!currentBackground(f).some(item => backgroundNeedsAsk(item, f.now))) return 'none';
  if (!askedAt) return f.executing ? 'none' : 'ask';
  return f.reportAt > askedAt ? 'answered' : 'unanswered';
}

// The reasons that show as 卡住 on the Task page (columnWord): a turn held by a
// notice, quiet with nothing running, a command past its own limit, or overdue delivery.
export const STUCK_COLUMN_REASONS: ReadonlySet<ColumnReason> = new Set(['stuck', 'quiet-stuck', 'long-command', 'undelivered']);

export type OpenTaskColumn = { id: number; result: ColumnResult; at: number; heldFor?: ColumnReason; invariants: string[] };

const provenanceOf = (value: unknown): { kind?: string; event?: string } | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value) as { kind?: unknown; event?: unknown };
    return { ...(typeof parsed.kind === 'string' ? { kind: parsed.kind } : {}), ...(typeof parsed.event === 'string' ? { event: parsed.event } : {}) };
  } catch { return undefined; }
};

const pendingDecision = (db: DatabaseSync, now: number, logical: string): boolean => {
  const own = "CAST(substr(callId,7,instr(substr(callId,7),':')-1) AS INTEGER) IN (SELECT id FROM agent_sessions WHERE logical=?)";
  return db.prepare(`SELECT 1 FROM approvals WHERE callId LIKE 'agent:%' AND status='pending' AND expiresAt>? AND ${own} LIMIT 1`).get(now, logical) !== undefined
    || db.prepare("SELECT 1 FROM agent_questions WHERE status='pending' AND expiresAt>? AND logical=? LIMIT 1").get(now, logical) !== undefined
    || db.prepare('SELECT 1 FROM agent_queue_holds WHERE logical=?').get(logical) !== undefined;
};

// The App's own column for every open Task, from heya.db alone: the
// checkup counts the reasons the Task page draws, never its own SQL's guess.
// The step that keeps a turn from being quiet is the router's memory, so a
// checkup reads the turn's start in the store, as taskTurnAt does.
export function openTaskColumns(db: DatabaseSync, now: number): OpenTaskColumn[] {
  const tasks = db.prepare("SELECT id, status, machine, updatedAt, kind, via FROM agent_tasks WHERE status NOT IN ('closed','stopped') ORDER BY id").all() as { id: number; status: string; machine: string | null; updatedAt: number; kind: string; via: string | null }[];
  return tasks.map(task => {
    const logical = taskLogical(task.id);
    let report: { createdAt: number; provenance: string | null; content: string; requestId: string } | undefined;
    for (const row of db.prepare("SELECT createdAt, provenance, content, requestId FROM agent_requests WHERE logical='main' AND replyTo=? ORDER BY createdAt DESC, rowid DESC").all(logical) as { createdAt: number; provenance: string | null; content: string; requestId: string }[]) {
      if (provenanceOf(row.provenance)?.kind === 'task') { report = row; break; }
    }
    const event = report === undefined || isSafeguardReport(task.id, report.content) ? undefined : provenanceOf(report.provenance)?.event;
    const reportAt = report?.createdAt ?? 0;
    // A notice holds only words written after it; anything else that moved on does too.
    const ownerSpokeSince = report !== undefined && (db.prepare(event === 'blocked'
      ? "SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND createdAt>? LIMIT 1"
      : "SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND (createdAt>? OR status IN ('queued','sending','sent')) LIMIT 1")
      .get(logical, reportAt) !== undefined);
    const work = taskBackgroundInDb(db, task, now).filter(item => item.service !== true);
    const delivery = deliveryFacts(db, task, now);
    const lastActivity = delivery.executing ? observedTurnAt(db, task) : 0;
    const scheduled = db.prepare('SELECT 1 FROM agent_schedules WHERE task=? AND cancelledAt IS NULL AND doneAt IS NULL LIMIT 1').get(task.id) !== undefined
      || remoteScheduledInDb(db, task.id);
    // Only a normal report's words speak for the round; a notice or an error is heya's own text.
    const signals: DestinationSignals = report && event === 'report' ? reportSignals(db, task.id, report.requestId, report.content, scheduled, report.createdAt, true) : { scheduled };
    signals.background = work.length > 0;
    const destination = effectiveDestination(db, task.id, signals, now);
    const prefix = isPeerMachine(task.machine) ? `${task.machine}:${task.id}:` : undefined;
    const card = pendingDecision(db, now, logical) || !!prefix && !!db.prepare(
      "SELECT 1 FROM approvals WHERE callId>=? AND callId<? AND status='pending' AND expiresAt>? LIMIT 1")
      .get(prefix, `${prefix}\uffff`, now);
    // Local terminal samples live in the daemon's memory. A database-only caller
    // can recover terminal permission only from the current peer snapshot.
    const terminalPermission = !card && task.kind === 'claude'
      && (task.status === 'running' || task.status === 'idle') && isPeerMachine(task.machine) && remotePermissionInDb(db, task, now);
    const facts: TaskFacts = {
      terminalPermission,
      status: task.status, updatedAt: task.updatedAt, autopilot: autopilotFacts(db, task.id), safeguarded: !!taskSafeguard(db, task.id), card, lastEvent: event, reportAt, ownerSpokeSince,
      asks: signals.asks === true, does: signals.does === true,
      // The same plan fact the page reads (taskPresentation): only an idle task's unticked steps count.
      incomplete: task.status === 'idle' && !card && planLeft(db, task.id),
      work, remoteBackground: isPeerMachine(task.machine), dirWait: dirWaits(db, task.id), scheduled,
      lastActivity, destination: destination?.destination, approvalOnly: destination?.approvalOnly, approvalReportedAt: destination?.approvalOnly ? destination.at : undefined,
      approvalHandledAt: destination?.approvalOnly ? lastFamilyApprovalHandledAt(db, task.id, Math.max(reportAt, destination.at ?? 0)) : undefined,
      doneAt: doneAt(destination, reportAt, ownerSpokeSince), ...delivery,
      legacy: reportAt > 0 && reportAt < columnsSwitchedAt(db, now),
      ...askFacts(halfwayAskedAt({ db }, task.id, now)), now,
    };
    const result = taskColumn(facts);
    const heldFor = result.reason === 'autopilot-held' ? ordinaryColumn(facts).reason : undefined;
    const stuckAt = heldFor === 'quiet-stuck' ? lastActivity + QUIET_STUCK_MS
      : heldFor === 'undelivered' ? (facts.undeliveredSince ?? 0) + DELIVERY_WAIT_MS : 0;
    // The origin Mac handles halfway asks for stand-ins, so an overdue ask on the executor is a false alarm.
    const invariants = task.via !== 'peer' && askingOverdue(facts, result.column, result.reason) ? ['asking-overdue'] : [];
    return { id: task.id, result, invariants, at: Math.max(reportAt, lastActivity, stuckAt, heldFor ? facts.askedAt ?? 0 : 0), ...(heldFor ? { heldFor } : {}) };
  });
}

const observedOutputs = new WeakMap<object, { list: TaskOutput[]; details: Map<number, TaskOutput> }>();

function observedOutput(value: unknown): TaskOutput[] {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'number' || !('column' in value)) return [];
  const { id, column } = value;
  const { columnReason, icon, badge } = value as Partial<TaskOutput>;
  return [{ id, column, columnReason, icon, badge }];
}

// Keep only the public presentation fields from the last real list and detail responses.
export function observeTaskOutput(owner: object, kind: 'list' | 'detail', output: unknown[]): void {
  let observed = observedOutputs.get(owner);
  if (!observed) observedOutputs.set(owner, observed = { list: [], details: new Map() });
  const rows = output.flatMap(observedOutput);
  if (kind === 'list') observed.list = rows;
  else for (const row of rows) observed.details.set(row.id, row);
}

const lastInvariantChecks = new WeakMap<object, { at: number; violations: Set<string> }>();
export function checkTaskInvariants(owner: object, dbPath: string, now: number, log: (line: string) => void): void {
  const previous = lastInvariantChecks.get(owner);
  if (previous && now - previous.at < QUIET_STUCK_MS) return;
  const violations = new Set<string>();
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const record = (id: number, rule: string) => {
      const line = `app task-invariant task=${id} rule=${rule}`;
      if (!violations.has(line) && !previous?.violations.has(line)) log(line);
      violations.add(line);
    };
    const columns = openTaskColumns(db, now);
    const observed = observedOutputs.get(owner);
    if (observed) {
      for (const output of [...observed.list, ...observed.details.values()]) {
        for (const rule of presentationRules(output)) record(output.id, rule);
      }
      const open = new Set(columns.map(column => column.id));
      for (const id of observed.details.keys()) if (!open.has(id)) observed.details.delete(id);
    }
    for (const column of columns) {
      for (const rule of column.invariants) record(column.id, rule);
    }
  } catch (error) {
    log(`app task-invariant check failed: ${(error as Error).name}`);
    lastInvariantChecks.set(owner, { at: now, violations: previous?.violations ?? violations });
    return;
  } finally { db?.close(); }
  lastInvariantChecks.set(owner, { at: now, violations });
}

// Steps of its plan not done; a database that cannot be written and has no plans yet has none.
function planLeft(db: DatabaseSync, taskId: number): boolean {
  try { return taskPlan(db, taskId).some(step => !step.done && !step.dropped); } catch { return false; }
}

// Waiting for its directory, as the list reads it; a database without the lock's table waits for none.
function dirWaits(db: DatabaseSync, taskId: number): boolean {
  try { return taskDirWait(db, taskId) !== undefined; } catch { return false; }
}

// Whether that computer says the task still has an unfinished schedule of its own. A database
// from before the column (or without the table) says no; the caller's own schedules still count.
function remoteScheduledInDb(db: DatabaseSync, taskId: number): boolean {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_task_steps'").get()) return false;
    if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='scheduled'").get()) return false;
    return db.prepare(`SELECT 1 FROM computer_task_steps s JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch
      WHERE s.task=? AND s.scheduled=1 LIMIT 1`).get(taskId) !== undefined;
  } catch { return false; }
}

const wordsSince = (store: Store, id: number, at: number): boolean =>
  store.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND createdAt>? LIMIT 1").get(taskLogical(id), at) !== undefined;

type TurnTask = { id: number; status: string; machine?: string | null; updatedAt?: number };
function observedTurnAt(db: DatabaseSync, task: TurnTask): number {
  const logical = taskLogical(task.id);
  if (!isPeerMachine(task.machine)) {
    const batch = db.prepare("SELECT MIN(updatedAt) AS at FROM agent_requests WHERE logical=? AND status IN ('sending','sent')")
      .get(logical) as { at: number | null };
    if (batch.at !== null) return batch.at;
    const session = db.prepare("SELECT promptAt FROM agent_sessions WHERE logical=? AND status='active' AND promptAt>COALESCE(lastTurnAt,0)")
      .get(logical) as { promptAt: number } | undefined;
    if (session) return session.promptAt;
  }
  return task.status === 'running' ? task.updatedAt ?? 0 : 0;
}

type Presented = { decide: boolean; incomplete?: boolean; displayState: string; dirWait?: unknown };
export function taskFacts(store: Store, task: TurnTask, shown: Presented, extra: {
  card: boolean; background: { startedAt: number; activeAt?: number; observedAt?: number; label?: string; service?: true }[]; scheduled: boolean; step?: { at: number } | null; turnAt?: number | null; now: number; hostedReport?: { requestId: string; createdAt: number; event: string; content: string };
}): TaskFacts {
  const reportId = memoReport(store, task.id), local = reportId ? memoRequest(store, reportId) : undefined;
  const report = extra.hostedReport ?? local, reportAt = report?.createdAt ?? 0;
  const event = local ? requestProvenance(local) : undefined;
  // A safeguard stop is not the task's own last word, whichever side's report it is.
  const lastEvent = report && isSafeguardReport(task.id, report.content) ? undefined
    : extra.hostedReport?.event ?? (event?.kind === 'task' ? event.event : undefined);
  const remote = isPeerMachine(task.machine);
  const scheduled = extra.scheduled || remote && remoteTaskScheduled(store, task.id);
  // The same words the task page shows, and the same destination the list works out.
  const signals = report && lastEvent === 'report' ? reportSignals(store.db, task.id, report.requestId, report.content, scheduled, report.createdAt, true) : { scheduled };
  signals.background = extra.background.some(item => item.service !== true);
  const destination = effectiveDestination(store.db, task.id, signals, extra.now);
  const delivery = deliveryFacts(store.db, task, extra.now);
  const turnAt = extra.turnAt ?? (delivery.executing ? observedTurnAt(store.db, task) : 0);
  // A start stopped on a screen holds the very words still queued (#987).
  const ownerSpokeSince = !!report && (lastEvent === 'blocked' ? wordsSince(store, task.id, reportAt) : store.taskWordsAfter(task.id, reportAt));
  return {
    status: task.status, updatedAt: task.updatedAt, autopilot: autopilotFacts(store.db, task.id), safeguarded: !!taskSafeguard(store.db, task.id), card: extra.card, lastEvent, reportAt, ownerSpokeSince,
    asks: signals.asks === true, does: signals.does === true,
    incomplete: shown.incomplete === true,
    work: extra.background.filter(item => item.service !== true), remoteBackground: remote,
    dirWait: shown.dirWait !== undefined, scheduled,
    lastActivity: Math.max(extra.step?.at ?? 0, turnAt), destination: destination?.destination, approvalOnly: destination?.approvalOnly, approvalReportedAt: destination?.approvalOnly ? destination.at : undefined,
    approvalHandledAt: destination?.approvalOnly ? lastFamilyApprovalHandledAt(store.db, task.id, Math.max(reportAt, destination.at ?? 0)) : undefined,
    doneAt: doneAt(destination, reportAt, ownerSpokeSince), ...delivery,
    legacy: (report?.createdAt ?? 0) > 0 && (report?.createdAt ?? 0) < columnsSwitchedAt(store.db, extra.now),
    ...askFacts(halfwayAskedAt(store, task.id, extra.now)), now: extra.now,
  };
}

const askFacts = (askedAt: number) => ({ halfwayAsked: askedAt > 0, askedAt });

// One line when a task's column changes, not on every refresh: why a task moved, read after.
const lastPair = new WeakMap<object, Map<number, string>>();
export function logColumns(owner: object, log: (line: string) => void, id: number, after: ColumnResult, parent?: number): void {
  let seen = lastPair.get(owner);
  if (!seen) lastPair.set(owner, seen = new Map());
  const pair = `${after.column}:${after.reason}${parent ? `^${parent}` : ''}`;
  if (seen.get(id) === pair) return;
  seen.set(id, pair);
  // A child folds into its top ancestor: it is not listed, the parent answers for it.
  log(`app task-column task=${id} column=${after.column} reason=${after.reason}${parent ? ` folded=${parent}` : ''}`);
}
// A failure is logged as a pair too, once until it changes, not on every refresh.
export function logColumnFailure(owner: object, log: (line: string) => void, id: number, message: string): void {
  let seen = lastPair.get(owner);
  if (!seen) lastPair.set(owner, seen = new Map());
  if (seen.get(id) === `failed ${message}`) return;
  seen.set(id, `failed ${message}`);
  log(`app task-column task=${id} failed: ${message}`);
}
