import { taskBackgroundInDb } from './task-background.ts';
import { handoffCommand } from './handoff.ts';
import { effectiveDestination, reportSignals } from './task-destinations.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { forwardedPending } from '../computers/forwarded.ts';
import { remoteTaskScheduled } from '../computers/task-progress.ts';
import { columnsSwitchedAt, type TaskDestination } from '../store/task-destinations.ts';
import { reportParts } from './report-parts.ts';
import { reportEnd } from './report-end.ts';
import { tellParent, toldParent } from './task-family.ts';
import { taskLogical, requestProvenance, type AgentTask, type Store } from '../store/index.ts';
import { handoffRequest } from '../store/task-handoff-reports.ts';
import { memoReport, memoRequest, memoSession, memoTask } from '../store/task-memo.ts';
import { taskDirWait } from '../store/task-dir-lock.ts';
import { taskPlan } from '../store/task-plans.ts';

// 「已停稳」: the task stopped on its own and nothing is left under it. Before this, a task
// another started told its parent 收工 only if its report ended with that word (task-family.ts), and
// the task that closed finished ones on its own read only that word (auto-close.ts, since removed):
// of 1,218 reports in three days only 21 said it, so parents waited on children that were already done
//.
//
// The facts, gathered in settledView and judged by the pure notSettled below: the task is idle, no
// words wait or are being sent, no approval or question card or held queue, its latest report is a
// report event that asks the owner nothing (要你定 / 问你 / a 要你做 that is not just card approvals / an
// un-pressed 交给 heya), the
// session carries no background work that is not a service, it waits for no directory, has no
// unfinished schedule of its own, no child still at work, and no plan step left unticked. A task with
// unticked steps is not settled; task-halfway.ts asks it once, as before. A child that finished is
// settled itself but stays open (: no task closes on its own), so it no longer
// holds its parent back.
export type SettledFacts = {
  status: string;
  lastEvent?: string;
  queued: boolean;
  card: boolean;
  asks: boolean;
  work: boolean;
  dirWait: boolean;
  scheduled: boolean;
  children: boolean;
  plan: boolean;
  // The round's valid destination: only a done one is a settled main path; without one
  // the task goes to Heya's ask, not to the owner's closed list.
  destination?: TaskDestination;
};

export type NotSettledReason = 'status' | 'no-report' | 'event' | 'queued' | 'card' | 'asks' | 'destination'
  | 'work' | 'dir' | 'scheduled' | 'children' | 'plan';

// The rules, first match wins; undefined when it is settled.
export function notSettled(f: SettledFacts): NotSettledReason | undefined {
  if (f.status !== 'idle') return 'status';
  if (f.lastEvent === undefined) return 'no-report';
  if (f.lastEvent !== 'report') return 'event';
  if (f.queued) return 'queued';
  if (f.card) return 'card';
  if (f.asks) return 'asks';
  if (f.destination !== 'done') return 'destination';
  if (f.work) return 'work';
  if (f.dirWait) return 'dir';
  if (f.scheduled) return 'scheduled';
  if (f.children) return 'children';
  if (f.plan) return 'plan';
  return undefined;
}

export const isSettled = (f: SettledFacts): boolean => notSettled(f) === undefined;

export type SettledView = { facts: SettledFacts; reportId?: string; reportAt?: number; words: string; done: boolean };

// A non-settled task is read again once a minute, not every pass: the daemon and Heya ask each second,
// and a task waiting on the owner or on its own plan stays unsettled for a long time.
export const SETTLED_RECHECK_MS = 60_000;

type Cached = { key: string; view: SettledView };
const kept = new WeakMap<Store, Map<number, Cached>>();

// The facts of one task, read from heya.db alone; the router asks this each pass (tellSettledParent).
// The report's words are read as the task page reads them (reportParts), its end marker taken out.
// The result is kept for its report and store token (changeToken), as task-memo.ts keeps reads.
export function settledView(store: Store, task: Pick<AgentTask, 'id' | 'status' | 'machine'>, now = Date.now()): SettledView {
  const reportId = memoReport(store, task.id) ?? undefined;
  if (store.db.isTransaction) return readSettledView(store, task, reportId, now);
  let map = kept.get(store);
  if (!map) kept.set(store, map = new Map());
  const key = `${reportId ?? ''}|${task.status}|${store.changeToken()}`;
  const hit = map.get(task.id);
  if (hit?.key === key) return hit.view;
  const view = readSettledView(store, task, reportId, now);
  map.set(task.id, { key, view });
  return view;
}

// What tellSettledParent asks each pass: the settledView above, but a task that did not
// settle is not read again for a minute, whatever else moved the store's token. undefined means this
// pass is to be skipped (: a task waiting on the owner costs ten reads a second).
const lookups = new WeakMap<Store, Map<number, { reportId?: string; status: string; at: number; settled: boolean }>>();
export function settledViewRecheck(store: Store, task: Pick<AgentTask, 'id' | 'status' | 'machine'>, now = Date.now()): SettledView | undefined {
  const reportId = memoReport(store, task.id) ?? undefined;
  let map = lookups.get(store);
  if (!map) lookups.set(store, map = new Map());
  if (!store.db.isTransaction) {
    const last = map.get(task.id);
    if (last && !last.settled && last.reportId === reportId && last.status === task.status && now - last.at < SETTLED_RECHECK_MS) return undefined;
  }
  const view = settledView(store, task, now);
  if (!store.db.isTransaction) map.set(task.id, { reportId, status: task.status, at: now, settled: isSettled(view.facts) });
  return view;
}

function readSettledView(store: Store, task: Pick<AgentTask, 'id' | 'status' | 'machine'>, reportId: string | undefined, now: number): SettledView {
  const report = reportId ? memoRequest(store, reportId) : undefined;
  const provenance = report ? requestProvenance(report) : undefined;
  // The words as the page shows them, and whether the report itself ended 「收工」 (report-end.ts).
  // `words` no longer has the 收工 line; nothing closes a task on it since 老板.
  const ended = report ? reportEnd(reportParts(task.id, report.content)[0]) : { text: '', done: undefined };
  const words = ended.text;
  const handoff = report && handoffCommand(words);
  // A 「交给 heya」 button not pressed yet is still something the owner has to do.
  const sent = handoff && report ? handoffRequest(store.db, `report:${report.requestId}`) : undefined;
  const handedOff = !!sent && !!(store.hasRequest(sent) || store.agentRequest(sent));
  const scheduled = store.agentTaskHasOpenSchedule(task.id) || (isPeerMachine(task.machine) && remoteTaskScheduled(store, task.id));
  const work = taskBackgroundInDb(store.db, task, now).some(item => item.service !== true);
  // The round's destination: what it reported, else what the report plainly says.
  const signals = report ? reportSignals(store.db, task.id, report.requestId, report.content, scheduled, report.createdAt) : { scheduled };
  signals.background = work;
  // A report from before the switch keeps the old judgement: with no destination it was done
  // unless its plan was unfinished (the plan check below still says so).
  const legacy = (report?.createdAt ?? 0) > 0 && (report?.createdAt ?? 0) < columnsSwitchedAt(store.db, now);
  // A round that came after the report and ended without one (a note from a child answered with nothing to
  // say) makes what the task reported stale; it is judged as before, by its report and its plan ().
  // Heya's own ask is not such a round: unanswered, the task goes to the owner (task-columns.ts halfway).
  const silentRound = !!report && laterRoundNotAsk(store, task.id, report.createdAt);
  const destination = effectiveDestination(store.db, task.id, signals, now)?.destination ?? (legacy || silentRound ? 'done' : undefined);
  return {
    reportId, reportAt: report?.createdAt, words, done: ended.done === true,
    facts: {
      status: task.status,
      lastEvent: provenance?.kind === 'task' ? provenance.event : undefined,
      queued: store.queuedAgentRequests(taskLogical(task.id)).length > 0
        || store.inFlightAgentRequests(taskLogical(task.id)).some(request => request.status === 'sending')
        || isPeerMachine(task.machine) && forwardedPending(store.db, task.id, now),
      // A held queue is a hang, not a stop (agentQueueHeld; task-columns.ts reads it the same way).
      card: store.hasPendingAgentDecisions(now, taskLogical(task.id), true) || store.agentQueueHeld(taskLogical(task.id)),
      // The same words the task page reads: a report that asks (要你定 / 问你) or wants the owner
      // (要你做, an un-pressed 交给 Heya) is not settled; one only sending them to approve cards is
      // left to the card itself.
      asks: signals.asks === true || signals.does === true,
      // What the session still runs after its turn, services left out (background.ts; task-columns.ts).
      work,
      dirWait: taskDirWait(store.db, task.id) !== undefined,
      scheduled,
      // A child still at work under it means this one is not done (agent_tasks.parent). Since tasks are
      // no longer closed on their own, a finished child stays open: only a child
      // that is itself not settled holds its parent back.
      children: childNotSettled(store, task.id, now),
      plan: taskPlan(store.db, task.id).some(step => !step.done && !step.dropped),
      destination,
    },
  };
}

// Whether a child still open under this task is not settled itself: with no automatic closing, a child
// that finished stays open, and only one still doing something (running, asking, with work left) is
// something left under its parent.
function childNotSettled(store: Store, taskId: number, now: number): boolean {
  const rows = store.prepare("SELECT id FROM agent_tasks WHERE parent=? AND status NOT IN ('closed','stopped')").all(taskId) as { id: number }[];
  return rows.some(row => {
    const child = memoTask(store, row.id);
    return !!child && !isSettled(settledView(store, child, now).facts);
  });
}

// Whether something was said to the task after its report that is not Heya's own ask where it stopped.
function laterRoundNotAsk(store: Store, taskId: number, reportAt: number): boolean {
  const later = store.prepare("SELECT requestId FROM agent_requests WHERE logical=? AND status!='withdrawn' AND createdAt>? ORDER BY rowid DESC LIMIT 1")
    .get(taskLogical(taskId), reportAt) as { requestId: string } | undefined;
  if (!later) return false;
  try { return store.prepare('SELECT 1 FROM agent_task_halfway_asked WHERE taskId=? AND requestId=?').get(taskId, later.requestId) === undefined; }
  catch { return true; } // no ask was ever made on this database
}

// A live workspace says the Stop hook has landed for its last turn: its end time is the report's time
// or later. Before that the report may sit in heya.db while the session still runs, and the parent
// must not hear 「没有在跑的东西」 yet. A session with no workspace runs nothing.
// ingest.ts records the turn's end and the report with two `deps.now()` calls of the same Stop, so
// they may differ by a millisecond (or a little more under load).
const SAME_STOP_MS = 2_000;
function sessionStopped(store: Store, taskId: number, reportAt: number | undefined): boolean {
  const session = memoSession(store, taskLogical(taskId));
  if (!session || session.workspaceId === null) return true;
  return session.lastTurnAt !== null && (reportAt === undefined || session.lastTurnAt >= reportAt - SAME_STOP_MS);
}

// A child whose parent is no longer running or idle is given up for its report: another pass asks
// nothing more of it (the parent may be reopened later; this report was not the one it heard).
const givenUp = new WeakMap<Store, Map<number, string>>();
function givenUpFor(store: Store, child: number): Map<number, string> {
  let map = givenUp.get(store);
  if (!map) givenUp.set(store, map = new Map());
  return map;
}

// A child that settled tells its parent once per report, whether or not it wrote 收工 (task-family.ts).
// Spoken to again and settled again, its new report tells the parent again; task_family_told keeps
// each report to one note, and two notes are ten minutes apart. True when it queued one.
// A failure here must not affect the router's pass.
export function tellSettledParent(store: Store, task: AgentTask, now = Date.now()): boolean {
  try {
    if (!task.parent) return false;
    const reportId = memoReport(store, task.id);
    if (!reportId || givenUpFor(store, task.id).get(task.id) === reportId) return false;
    if (toldParent(store, task.id, reportId)) return false;
    const parent = memoTask(store, task.parent);
    if (!parent || (parent.status !== 'running' && parent.status !== 'idle')) {
      givenUpFor(store, task.id).set(task.id, reportId);
      return false;
    }
    const view = settledViewRecheck(store, task, now);
    if (!view || !isSettled(view.facts)) return false;
    if (!sessionStopped(store, task.id, view.reportAt)) return false;
    return tellParent(store, task, 'settled', view.words, now, reportId);
  } catch { return false; }
}
