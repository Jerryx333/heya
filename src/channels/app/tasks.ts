import type { TaskWaitLocation } from './task-wait-reason.ts';
import { taskRulesAt } from '../../agent/task-paragraphs.ts';
import { isTopicChild, topicQueueItems } from '../../store/task-topic-routes.ts';
import { taskBackgroundInDb } from '../../agent/task-background.ts';
import { stopBlockedSeats } from '../../agent/task-stop.ts';
import { undoOffers } from '../../agent/task-undo.ts';
import { callName, ownerNames, ownerPattern } from '../../agent/personal.ts';
import { say } from '../../l10n/index.ts';
import { zh } from '../../l10n/zh.ts';
import { en } from '../../l10n/en.ts';
import { taskRuleOffer } from '../../team/offers.ts';
import { currentRoster } from '../../team/context.ts';
import { isSafeguardNotice, isSafeguardReport } from '../../agent/task-safeguards.ts';
import { taskSafeguard } from '../../store/task-safeguards.ts';
import { taskLock } from '../../store/task-locks.ts';
import { BACKGROUND_MAX_AGE } from '../../agent/background.ts';
import { isPeerMachine } from '../../computers/machine.ts';
import { handoffRequest } from '../../store/task-handoff-reports.ts';
import { handoffCommand } from '../../agent/handoff.ts';
import { reportEnd } from '../../agent/report-end.ts';
import { outputLines } from '../../agent/outputs.ts';
import { reportAsksDecide, reportAsksOwner, reportAsksQuestion, reportParts } from '../../agent/report-parts.ts';
import { effectiveDestination, reportSignals } from '../../agent/task-destinations.ts';
import { remoteTaskScheduled } from '../../computers/task-progress.ts';
export { reportAsksOwner };
import type { AgentProgress } from '../../agent/progress.ts';
import { sessionModel } from '../../agent/session-model.ts';
import { taskUsage } from '../../agent/task-usage.ts';
import { moveTaskCwd } from '../../agent/task-cwd.ts';
import { ALLOW_NOTICE_HEAD, relayedText, taskData, taskReplyPart } from '../../agent/tasks.ts';
import { redact, redactValue } from '../../security/redact.ts';
import { laterTasks, pinnedTasks, setTaskLater, setTaskPinned, taskLater, taskPinned } from '../../store/task-marks.ts';
import { takeoverText, taskTakeovers } from '../../store/task-takeovers.ts';
import { taskPin } from '../../store/task-pins.ts';
import { taskDirWait } from '../../store/task-dir-lock.ts';
import { memoHeld, memoInScope, memoReport, memoRequest, memoScope, memoSeen, memoSession, memoTask } from '../../store/task-memo.ts';
export { memoScope, memoTask };
import { taskOrders } from '../../store/task-orders.ts';
import { orderRuns } from '../../store/task-order-runs.ts';
import { shortArtifactVersion } from '../../team/artifact-version.ts';
import { handsoffEvents } from '../../store/task-handsoff.ts';
import { HANDSOFF_PROMPT, LEGACY_HANDSOFF_PROMPTS } from '../../agent/handsoff-flag.ts';
import { activeTaskTier } from '../../store/task-tiers.ts';
import { planCounts, taskPlan, taskPlanEarlier, taskPlanState } from '../../store/task-plans.ts';
import { waitingNote } from './task-waiting.ts';
import { cardTask, childLines, descendantLines, taskActivity, type TaskQuiet, type TaskWaitView } from './task-family-view.ts';
export { laterTasks, pinnedTasks };
import { attachmentLine, requestProvenance, taskLogical, withoutImagePaths, type AgentRequest, type AppAttachment, type AgentTask, type ConversationEvent, type Store } from '../../store/index.ts';
// `/api/tasks/:id[/<sub>]` by "<method> <sub>" ('' for the task itself): the one list
// of task routes, which the App router and its log names both read. Until 11-06 the
// subpaths were listed by hand in three places and the POST chain ended in
// 'task-close', so a subpath registered in one place but not the other closed the
// task; a subpath not here is now a 404, whatever the method.
const TASK_ROUTE_LIST = [['GET ', 'task-detail'], ['GET terminal', 'task-terminal'], ['GET orderruns', 'task-order-runs'],
  ['PUT autopilot', 'task-autopilot'], ['PUT seat', 'task-seat'], ['PUT pin', 'task-pin'], ['PUT later', 'task-later'], ['PUT cwd', 'task-cwd'],
  ['POST messages', 'task-message'], ['POST stop', 'task-stop'], ['POST close', 'task-close'], ['POST reopen', 'task-reopen'],
  ['POST undo', 'task-undo'], ['POST seen', 'task-seen'], ['POST interrupt', 'task-interrupt'], ['POST go', 'task-go'], ['POST warm', 'task-warm']] as const;
export const TASK_ROUTES = new Map<string, typeof TASK_ROUTE_LIST[number][1]>(TASK_ROUTE_LIST);
export const TASK_ROUTE_NAMES = TASK_ROUTE_LIST.map(([key]) => key.replace(/ (.*)$/, (_, sub: string) => ` /api/tasks/:id${sub ? `/${sub}` : ''}`));

// The owner's own words are shown as written, the rest redacted.
const clipped = (text: string, plain = false): string => {
  const chars = Array.from(plain ? text : redact(text));
  return chars.length > 4000 ? `${chars.slice(0, 3999).join('')}…` : chars.join('');
};
// The tasks a reply to task reports is about (closeTurn's `about`).
const replyTasksOf = (event: ConversationEvent): number[] =>
  Array.isArray(event.data?.tasks) ? event.data.tasks.filter((n: unknown): n is number => Number.isInteger(n)) : [];
// The command a report hands to heya (handoff.ts): Heya puts a button under it.
const handoffField = (text: string, sent: boolean): { handoff?: string } => { const command = handoffCommand(text); return command && !sent ? { handoff: command } : {}; };
// What a timeline entry the owner can answer is called: a report by its
// request, heya's word on reports by its event.
export function taskReplyTarget(store: Store, id: number, ref: string): { ref: string; kind: 'report' | 'review'; at: number; text: string } | undefined {
  if (ref.startsWith('report:')) {
    const request = store.agentRequest(ref.slice('report:'.length)), source = request && requestProvenance(request);
    if (!request || source?.kind !== 'task' || source.task !== id) return;
    return { ref, kind: 'report', at: request.createdAt, text: reportEnd(reportParts(id, request.content)[0]).text };
  }
  const event = /^review:([1-9]\d*)$/.test(ref) ? store.taskReplyEvents(id).find(e => e.id === Number(ref.slice('review:'.length))) : undefined;
  return event && { ref, kind: 'review', at: event.createdAt, text: taskReplyPart(event.text, replyTasksOf(event), id) };
}
// A report's words without the image paths it names: the App shows the pictures.
function reportWords(store: Store, requestId: string, text: string): { text: string; shown: AppAttachment[] } {
  const shown = store.reportImages(requestId);
  return { text: withoutImagePaths(text, new Set(shown.map(a => a.name).filter((name): name is string => name !== null))), shown };
}
// Only the latest report carries the current round's destination note or warning.
function destinationWarning(store: Store, id: number, requestId: string): string {
  if (memoReport(store, id) !== requestId) return '';
  const task = store.agentTask(id), report = memoRequest(store, requestId);
  if (!task || !report) return '';
  const signals = reportSignals(store.db, id, requestId, report.content, store.agentTaskHasOpenSchedule(id), report.createdAt);
  const effective = effectiveDestination(store.db, id, signals, report.createdAt);
  if (effective?.unbacked) return say().taskDestinationWarning;
  return effective?.item && !effective.inferredItem && (effective.destination === 'ask' || effective.destination === 'do')
    ? (() => {
      const line = say().taskDestinationItem(effective.destination, redact(effective.item!));
      return reportEntryText(store, id, report).split('\n').some(s => s.trim() === line) ? '' : line;
    })() : '';
}
// A report's text as the task page's report entry has it (: the 要事 page's digest of a task's scheduled turn).
export const reportEntryText = (store: Store, id: number, request: Pick<AgentRequest, 'requestId' | 'content'>): string =>
  clipped(reportEnd(reportWords(store, request.requestId, reportParts(id, request.content)[0]).text).text);
// The start of what the owner answered, for the line above the owner's words.
const replyPreview = (text: string): string => {
  const chars = Array.from(redact(text).replace(/\s+/g, ' ').trim());
  return chars.length > 120 ? `${chars.slice(0, 119).join('')}…` : chars.join('');
};
// Why a task's last turn errored, in the owner's words, and what a word to it does
// (老板在  同意：出错的任务进 Needs you，一句人话写卡在哪). The
// texts matched are the ones router.ts (giveUp, uncertain) and ingest.ts write.
const STUCK = (): [RegExp, string][] => [
  [/自动续接已停止|Automatic continuation stopped/, say().taskContinueCancelled],
  [/工作目录不在了/, say().taskErrorDirectory],
  [new RegExp(`authentication_failed|Please run \\/login|Login expired|${zh.apiFault('authentication_failed')}|${en.apiFault('authentication_failed')}`), say().taskErrorClaudeSignedOut],
  [/safeguards flagged/i, say().taskErrorModelSafeguards],
  [/10 分钟都没能在 \S+ 上启动/, say().taskErrorRemoteStart],
  [/10 分钟都没能启动/, say().taskErrorStart],
  [/不确定 (?:heya|Heya) 收到没有|被中断/, say().taskErrorInterrupted],
  [/API 出错中断|API response was interrupted/, say().taskErrorApi],
];
export const taskStuck = (id: number, text: string): string =>
  STUCK().find(([pattern]) => pattern.test(reportParts(id, text)[0]))?.[1] ?? say().taskErrorUnknown;
// The kind in an「API 出错中断（…）」: the code written before  (rate_limit), or its words in
// either language since; server_error when it says neither.
const API_FAULT_KINDS = ['rate_limit', 'billing_error', 'authentication_failed', 'server_error', 'invalid_request', 'max_output_tokens'];
function apiFaultKind(said: string | undefined): string {
  if (!said) return 'server_error';
  if (/^[a-z_]{1,40}$/.test(said)) return said;
  return API_FAULT_KINDS.find(kind => said === zh.apiFault(kind) || said === en.apiFault(kind)) ?? 'unknown';
}
// The lines after ingest.ts's「API 出错中断（kind）…」: Claude Code's last words, mostly
// 「API Error: <status> <the service's message>」, the message at times a JSON error body.
function apiErrorSaid(text: string): string {
  const after = /(?:API 出错中断|API response was interrupted)[^\n]*\n([\s\S]*)$/.exec(text)?.[1] ?? '';
  // Only its first paragraph: the files a turn changed follow after an empty line.
  let said = after.split(/\n\s*\n/)[0]!.replace(/\n?\[heya 任务 #\d+ [^\]]*\][\s\S]*$/, '').trim().replace(/^API Error:\s*(?:\d{3}\b\s*)?/, '');
  const body = /\{[\s\S]*\}/.exec(said)?.[0];
  if (body) try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } }).error?.message;
    if (typeof message === 'string' && message.trim()) said = message;
  } catch { /* Not JSON: shown as it is. */ }
  const chars = Array.from(redact(said).replace(/\s+/g, ' ').trim());
  return chars.length > 300 ? `${chars.slice(0, 299).join('')}…` : chars.join('');
}
// The task page's entry for an errored turn: the
// notice is written for heya (「本条是系统通知…不是老板输入」), so the page says in
// plain words what happened and what a word does; the owner's words not delivered are quoted.
export function taskErrorText(id: number, text: string): string {
  const resend = /不确定 (?:heya|Heya) 收到没有[^：]*：\s*([\s\S]*)$/.exec(text);
  if (resend) {
    const words = resend[1]!.replace(new RegExp(`^[\\[［]${ownerPattern()}直接发来\\]\\s*`), '').replace(/\s+/g, ' ').trim();
    const said = Array.from(words), quoted = said.length > 60 ? `${said.slice(0, 59).join('')}…` : words;
    return say().taskErrorResend(quoted);
  }
  const continued = /自动接了 (\d+) 次仍断|已自动接过 (\d+) 次|after (\d+) automatic continuations?/.exec(text);
  if (continued) {
    const count = Number(continued[1] ?? continued[2] ?? continued[3]);
    const kind = apiFaultKind(/(?:API 出错中断（|API response was interrupted \()([^）)]+)/.exec(text)?.[1]);
    const reason = kind === 'server_error' && count === 2 ? say().taskContinueFailed(kind) : say().taskContinueInterrupted(kind, count);
    const said = apiErrorSaid(text);
    return say().taskErrorKnown(reason.replace(/[。.]$/, '')) + (said ? `\n\n${say().taskErrorApiSaid(said)}` : '');
  }
  if (isSafeguardReport(id, text))
    return text.split('\n').filter(line => isSafeguardNotice(id, line) || [zh, en].some(lang => line === lang.taskSafeguardOwner || line.startsWith(lang.taskSafeguardExplanation('')))).join('\n');
  const known = STUCK().find(([pattern]) => pattern.test(text))?.[1];
  if (known) {
    // What the model's service said goes with it (: a friend on the free source saw only
    // 「模型接口出错」three times; the bridge's「免费额度暂时被限了…」was in the notice and dropped here).
    const said = known === say().taskErrorApi ? apiErrorSaid(text) : '';
    return say().taskErrorKnown(known.replace(/[。.]$/, '')) + (said ? `\n\n${say().taskErrorApiSaid(said)}` : '');
  }
  const rest = text.split('\n').filter(line => !new RegExp(`^\\[heya 任务 #\\d+ [^\\]]*\\] 本条是系统通知|^这一轮是${ownerPattern()}直接发起的：`).test(line)).join('\n').trim();
  return say().taskErrorReason(rest);
}
const taskPromptTail = () => new RegExp(`(?:\\n\\n这个仓库的规格在 \`[^\`\\n]*\`：(?:动手前先读；|先读它的总纲，再读要改领域的分册；)[^\\n]*)?(?:\\n\\n(?:这一单可以派给|开任务时${ownerPattern()}选的派单)：[^\\n]*(?:\\n\\n改代码或配置前先打风险等级，[^\\n]*)?)?$`);
// Presentation state keeps the lifecycle contract (stop/close/message) unchanged.
// `marks`: the list's pinned and later tasks, read once for all of it; one task reads its own.
export function taskPresentation(store: Store, task: Pick<AgentTask, 'id' | 'status' | 'machine'>, now = Date.now(), pending?: boolean, marks?: { pinned: Set<number>; later: Set<number> }) {
  const latestReport = memoReport(store, task.id);
  const report = latestReport ? memoRequest(store, latestReport) : undefined;
  const provenance = report && requestProvenance(report);
  const safeguard = taskSafeguard(store.db, task.id);
  const blocked = !!safeguard && ['running', 'idle'].includes(task.status);
  const failed = provenance?.kind === 'task' && provenance.event === 'error' && (blocked || !isSafeguardReport(task.id, report!.content));
  const waiting = (pending ?? store.appPending(now).some(item => item.task === task.id && !item.answered))
    || memoHeld(store, taskLogical(task.id));
  // Waiting for another task to finish with its directory (dir-lock.ts): Heya says 「等目录」 and whose.
  const dirWait = ['running', 'idle'].includes(task.status) ? taskDirWait(store.db, task.id) : undefined;
  const plan = taskPlanState(store.db, task.id);
  const normalReport = report !== undefined && provenance?.kind === 'task' && provenance.event === 'report';
  const saidSince = report !== undefined && store.taskWordsAfter(task.id, report.createdAt);
  // Its destination: what the task reported this round, else what its report plainly says.
  // Only a done one is finished; a report that asks is never closed as done.
  const scheduled = store.agentTaskHasOpenSchedule(task.id) || (isPeerMachine(task.machine) && remoteTaskScheduled(store, task.id));
  const signals = report && normalReport ? reportSignals(store.db, task.id, report.requestId, report.content, scheduled, report.createdAt, true) : { scheduled };
  signals.background = taskBackgroundInDb(store.db, task, now).some(item => item.service !== true);
  const effective = effectiveDestination(store.db, task.id, signals, now);
  const destination = effective?.destination;
  const decide = task.status === 'idle' && !waiting && !dirWait && normalReport
    && signals.asks === true && !effective?.approvalOnly && !saidSince;
  // A 收工 / done older than the plan it reports does not finish it: a plan
  // written after the report is this round's, not the old one's.
  const finished = normalReport && !decide && !saidSince && destination === 'done'
    && report.createdAt >= (plan?.updatedAt ?? 0);
  const incomplete = task.status === 'idle' && !failed && !waiting && !dirWait && !finished && plan?.steps.some(step => !step.done && !step.dropped) === true;
  // displayState is what apps from before the columns group by; it keeps its old meaning (waiting is a
  // card or an unfinished plan), and the column says the rest (task-columns.ts).
  const displayState = blocked ? 'error' : task.status === 'stopped' ? 'done'
    : failed && ['idle', 'closing', 'closed'].includes(task.status) ? 'error'
    : ['closed', 'closing', 'stopping'].includes(task.status) ? task.status === 'closed' ? 'done' : 'working'
    : waiting || incomplete ? 'waiting' : task.status === 'idle' && !dirWait ? 'done' : 'working';
  // Done, but its last report leaves the owner something to decide and nothing
  // was said to it since, as the Mac's askedToDecide (  // 「如果是待我做需要高亮」).
  // A finished task goes straight to Done.
  // reportedAt lets the App show and age a task by its last report, not its start.
  // pinned: the owner put it at the top of Heya's list, on every device; later: kept for later, under Later.
  // stuck: why an errored task stopped, in a line, for its Needs you row.
  // locked: the makers the owner locked it to; Heya shows a lock and keeps it from other models.
  // asks: what waits on the owner is a question (「问你：」), not a choice, so the row says Question.
  // advice: the report has a line opening with 「要你定：」, so Heya puts 「按建议做」 under it; the Mac
  // and iPhone show the button by this alone, not by reading the words again.
  const lock = taskLock(store.db, task.id), asks = decide && reportAsksQuestion(task.id, report!.content);
  const advice = decide && reportAsksDecide(task.id, report!.content);
  const row = store.agentTask(task.id), assigned = new Set([row?.seat, ...Object.values(row?.allow ? JSON.parse(row.allow) : {}).flatMap(value => typeof value === 'string' ? value.split('+') : [])]);
  const pausedAis = memoInScope(store, 'roster', () => currentRoster(store)).models.filter(model => assigned.has(model.seat) && model.paused).map(model => model.seat); const stopBlocked = stopBlockedSeats(store, task.id); // a task stopped for a used-up quota: not another sign-in of the same provider
  const ruleOffer = taskRuleOffer(store, task.id);
  // leadPick ( 后续): the full pick a seat alias ('claude-opus') stands for, so Heya's model menu opens on it.
  const leadPick = row?.lead && row.lead !== row.seat ? { leadPick: row.lead } : {};
  return { ...(!saidSince && effective?.item && !effective.approvalOnly && (destination === 'ask' || destination === 'do') ? { destinationItem: redact(effective.item) } : {}), ...leadPick, ...(incomplete && !decide ? { incomplete: true } : {}), ...(ruleOffer ? { ruleOffer } : {}), ...(pausedAis.length ? { pausedAis } : {}), ...(stopBlocked.length ? { stopBlocked } : {}), ...(lock ? { locked: { makers: lock.makers } } : {}), latestReport, reportedAt: report?.createdAt ?? null, closedAt: row?.closedAt ?? null, unseen: task.status === 'idle' && latestReport !== null && latestReport !== memoSeen(store, task.id), displayState, decide, ...(asks ? { asks } : {}), ...(advice ? { advice } : {}),
    ...(displayState === 'error' ? { stuck: blocked ? say().taskErrorSafeguards(safeguard.cyber) : report ? taskStuck(task.id, report.content) : undefined } : {}),
    ...(blocked ? { destination: 'ask', destinationItem: say().taskSafeguardOwner } : {}),
    ...orderFields(store, task.id), ...tierField(store, task.id), ...planField(store, task.id), pinned: marks ? marks.pinned.has(task.id) : taskPinned(store.db, task.id),
    later: marks ? marks.later.has(task.id) : taskLater(store.db, task.id), ...(dirWait ? { dirWait: { dir: dirWait.root, since: dirWait.since, holder: dirWait.holder } } : {}) };
}

function orderFields(store: Store, id: number, full = false) {
  //: the folded task page needs a short state per order, read from the
  // same runs the detail already carries. Build the roster once, not per order.
  const roster = full ? currentRoster(store) : undefined;
  const orders = taskOrders(store.db, id).map(({ path: _path, ...order }) => full ? { ...order,
    ...orderState(store, order, roster!),
    runs: orderRuns(store.db, order.id).map(({ run: _run, ...record }) => ({ ...record,
      artifactVersion: shortArtifactVersion(record.artifactVersion) })) } : { id: order.id, version: order.version, doing: order.doing, risk: order.risk });
  const events = handsoffEvents(store.db, 0, id), handsoff = full ? events : events.slice(-1);
  return { ...(orders.length ? { orders } : {}), ...(handsoff.length ? { handsoff } : {}) };
}

// A work order's short state for Heya's folded line. Only the current
// version counts: after a rewrite the new version has not run or passed yet,
// so it reads as waiting. The seat label comes from the roster, keyed by the
// exact seat name or one of its dispatch names; an unknown seat is omitted.
function orderState(store: Store, order: { id: number; version: number }, roster: ReturnType<typeof currentRoster>): {
  seat?: string; status: 'waiting' | 'running' | 'pass' | 'fail'; review?: 'pass' | 'fail' } {
  const current = orderRuns(store.db, order.id).filter(run => run.version === order.version);
  const last = current.filter(run => !run.review).at(-1);
  const status = last ? last.result ?? 'running' : 'waiting';
  const review = current.filter(run => !!run.review && run.result !== null).at(-1)?.result ?? undefined;
  const seat = last && roster.models.find(model => model.seat === last.seat
    || Object.values(model.dispatchNames ?? {}).includes(last.seat))?.label;
  return { ...(seat ? { seat } : {}), status, ...(review ? { review } : {}) };
}

function tierField(store: Store, id: number) {
  const tier = activeTaskTier(store.db, id)?.tier;
  return tier ? { tier } : {};
}

// The task's plan: counts and acceptance steps on list/detail; earlier rounds only in detail.
// Called-off steps  leave the total and are counted as dropped; the page also gets the earlier rounds.
function planField(store: Store, id: number, steps = false) {
  const plan = taskPlan(store.db, id);
  if (!plan.length) return {};
  const { done, total, dropped } = planCounts(plan);
  const earlier = steps ? taskPlanEarlier(store.db, id).map(round => ({ ...planCounts(round.steps), at: round.at, steps: round.steps })) : [];
  return { plan: { done, total, ...(dropped ? { dropped } : {}), steps: plan, ...(earlier.length ? { earlier } : {}) } };
}
// The schedules that run once this task is done (「某单做完后」): what its page lists under the plan.
const thenField = (store: Store, id: number) => {
  const then = store.agentSchedules().filter(row => row.doneAt === null && 'after' in row.rule && row.rule.after === id).map(row => ({ id: row.id, title: row.title }));
  return then.length ? { then } : {};
};

// PUT /api/tasks/<id>/pin `{"pinned":true|false}`  and PUT /api/tasks/<id>/later
// `{"later":true|false}`: an error code, or whether the mark changed (only then is a tasks frame due).
const MARKS = { pin: ['pinned', setTaskPinned], later: ['later', setTaskLater] } as const;
export function taskMark(store: Store, id: number, which: keyof typeof MARKS, body: Record<string, unknown> | undefined, now = Date.now()): 'invalid' | 'not-found' | { changed: boolean } {
  const [field, set] = MARKS[which];
  if (!body || Object.keys(body).some(key => key !== field) || typeof body[field] !== 'boolean') return 'invalid';
  if (!store.agentTask(id)) return 'not-found';
  return { changed: set(store.db, id, body[field], now) };
}

// Commands and agents the task left running after its turn ended (// 「我看不出在不在跑」, 2026-11-02「在干活的时候我需要知道在干什么活」).
// The list asks only for idle tasks whose turn ended within their own age
// limit, as a running one already shows Running and an older one has none.
// A task another computer runs reads what that computer's five-second state said: only
// while the stand-in still names it at the snapshot's epoch, and empty from an older heya.
// `quiet`: that computer has not been heard from for QUIET_MS, so its last snapshot is not shown as
// still running; the stored one comes back unchanged once it answers again (where.ts isQuiet).
export function taskBackground(store: Store, task: Pick<AgentTask, 'id' | 'status' | 'updatedAt' | 'machine'>, now = Date.now(), list = false, quiet = false) {
  if (list ? task.status !== 'idle' || now - task.updatedAt >= BACKGROUND_MAX_AGE : !['running', 'idle'].includes(task.status)) return [];
  return taskBackgroundInDb(store.db, task, now, quiet).map(({ observedAt: _, ...item }) => item);
}

// The model and tier the task's session really runs on, and whether Opus's
// safeguards put that model in: from its latest session, ended or not;
// null before its first message, and from a seat switch  until the
// session runs on the new seat: the old one's transcript would show the old model.
export function taskActual(store: Store, task: Pick<AgentTask, 'id' | 'kind' | 'seat'>, now = Date.now()) {
  const logical = taskLogical(task.id);
  if (store.currentAgentSession(logical)?.pendingAction) return null;
  const latest = store.latestAgentSession(logical);
  if (latest && (latest.kind !== task.kind || (task.seat && latest.seat && latest.seat !== task.seat))) return null;
  if (latest?.kind === 'native-api' && latest.lastTurnAt !== null) return { model: latest.model, effort: null };
  return sessionModel(latest?.transcriptPath, now) ?? null;
}

// Where an entry goes on the timeline: [time, rank]. Words to the task go
// where the task took them in, so a
// report follows the words it answers and what the turn works on now comes
// last. A turn's report is written at the very time its words end
// (reportAgentTask), so ended words sit at their updatedAt just before it;
// words in flight at their updatedAt, when they went in, after anything else
// at that time; and what still waits last, in the order it was written.
type Place = [number, number];
const ENDED = new Set(['answered', 'uncertain', 'interrupted']);
const placeOf = (request: AgentRequest): Place =>
  ENDED.has(request.status) ? [request.updatedAt, 0] : [request.status === 'queued' ? Number.MAX_SAFE_INTEGER : request.updatedAt, 3];

// A task's timeline in order, as taskDetail shows it: from its newest 50
// requests, or all of them.
export function taskTimeline(store: Store, id: number, all = false): Record<string, unknown>[] {
  // A locked task's report offers no 「交给 heya」: the main session never sees it.
  const reports: number[] = [], locked = taskLock(store.db, id) !== undefined;
  const entries = store.taskTimelineRequests(id, all ? -1 : 50).map((request): { place: Place; entry: Record<string, unknown> } => {
    // The same provenance that wrote the request's header.
    const source = requestProvenance(request)?.kind;
    // A task the owner started opens with the owner's words (    // 「任务 hi 的要优化一下」), not heya's wrapping of them.
    const started = request.requestId === `${taskLogical(id)}:1` && request.originalText != null;
    const kind = source === 'task' ? 'report' : source === 'owner' || started ? 'owner' : 'heya';
    let text = request.content, changes = '', note: Record<string, unknown> = {};
    let outputs = 0;
    if (kind === 'owner') {
      text = request.originalText ?? '';
      // Which report the words answer: its start, or only its ref once it left the page.
      const ref = requestProvenance(request), target = ref?.kind === 'owner' && ref.reply ? taskReplyTarget(store, id, ref.reply) : undefined;
      // The part of it they selected  goes whole, as a stop to rewrite puts it back in the box.
      const quote = ref?.kind === 'owner' && ref.quote ? { quote: ref.quote } : {};
      if (ref?.kind === 'owner' && ref.reply) note = { reply: target ? { ...target, text: replyPreview(target.text), ...quote } : { ref: ref.reply, ...quote } };
    }
    else if (kind === 'heya') {
      const relayed = relayedText(id, text);
      const head = text.split('\n', 1)[0]!;
      const known = /^\[heya 任务 #\d+\] 这是(?:任务 #\d+ 开给你的后台任务| heya（.*）的主会话派给你的后台任务|.*在 Heya 里直接开的(?:锁定)?任务)/.test(head);
      const cut = relayed === undefined && known ? text.indexOf('\n\n') : -1;
      text = relayed ?? (cut >= 0 ? text.slice(cut + 2) : text);
      const handsoffTail = [HANDSOFF_PROMPT, ...LEGACY_HANDSOFF_PROMPTS].find(tail => text.endsWith(tail));
      if (handsoffTail) text = text.slice(0, -handsoffTail.length);
      if (cut >= 0) {
        const divider = taskRulesAt(text);
        if (divider >= 0) text = text.slice(0, divider);
        text = text.replace(taskPromptTail(), '');
      }
      // A follow-up shows as heya's note, not as words of the task's (      // 「按你的建议做」): a changed dispatch list says only the new list, and
      // one sent in a turn of the owner's names that chat message.
      if (relayed !== undefined) {
        const p = requestProvenance(request), allow = (p?.kind === 'dispatch' && p.note === 'allow') || text.startsWith(ALLOW_NOTICE_HEAD);
        if (allow && text.startsWith(ALLOW_NOTICE_HEAD)) text = text.slice(ALLOW_NOTICE_HEAD.length);
        const cause = p?.kind === 'dispatch' && p.cause ? store.inEventOf(p.cause) : undefined;
        note = { note: allow ? 'allow' : 'relay', ...(cause ? { cause: { eventId: cause.id, at: cause.createdAt } } : {}) };
      }
    } else {
      // What heya checked in the repository comes after the report (taskReportText).
      [text, changes] = reportParts(id, text);
      const p = requestProvenance(request);
      if (p?.kind === 'task' && p.event === 'error') text = taskErrorText(id, text);
      // A start stopped on a screen: Heya puts the button that opens its terminal under it.
      if (p?.kind === 'task' && p.screen) note = { screen: p.screen };
      // The give-up of an Agent that exits at once: Heya offers the check-up
      // and feedback under it, told by this field and never by the report's words.
      if (p?.kind === 'task' && p.startExit) note = { ...note, startExit: true };
      // A start stopped on a screen: its notice alone, without the system header the main session reads.
      // One with no words of its own keeps it: the header is all it says (codex-sol 评审).
      const body = text.startsWith(`[heya 任务 #${id} `) && text.includes('\n') ? text.slice(text.indexOf('\n') + 1).trim() : '';
      if (p?.kind === 'task' && p.event === 'blocked' && body) text = body;
      // The files it names for the Outputs page: the screen says how many, not where.
      outputs = outputLines(text).paths.length;
    }
    // The local paths are for the task session, not for the App; the images
    // travel as IDs instead.
    const files = store.appAttachmentsUsedBy(request.requestId);
    const images = files.length ? '\n\n' + files.map(attachmentLine).join('\n') : '';
    if (images && text.endsWith(images)) text = text.slice(0, -images.length);
    else if (images) { const old = ownerNames().map(name => images.replaceAll(`[${callName()}发来的`, () => `[${name}发来的`)).find(tail => text.endsWith(tail)); if (old) text = text.slice(0, -old.length); }
    // A report's images are those it named by path; the App shows the
    // pictures, not the paths.
    if (kind === 'report') {
      const words = reportWords(store, request.requestId, text);
      files.push(...words.shown);
      // A 「收工」 line, or an old 「念：」 one, is not for the screen.
      text = reportEnd(words.text).text;
    }
    const sentRequest = kind === 'report' ? handoffRequest(store.db, `report:${request.requestId}`) : undefined;
    const handedOff = !!sentRequest && !!(store.hasRequest(sentRequest) || store.agentRequest(sentRequest));
    if (handedOff) text = clipped(text) + say().taskHandedOff;
    // Words to the task say where they stand, with the queue frame's `id`.
    const inbound = request.logical === taskLogical(id);
    if (kind === 'report') reports.push(request.createdAt);
    const shownText = handedOff ? text : clipped(text, kind === 'owner');
    const warning = kind === 'report' ? destinationWarning(store, id, request.requestId) : '';
    return { place: inbound ? placeOf(request) : [request.createdAt, 1],
      entry: { kind, at: request.createdAt, text: shownText + (warning ? (shownText.trim() ? '\n\n' : '') + warning : ''), ...note, ...(kind === 'report' ? { ref: `report:${request.requestId}`, ...handoffField(text, handedOff || locked), ...(outputs ? { outputs } : {}) } : {}), ...(inbound ? { id: request.row, status: request.status } : {}),
        ...(files.length ? store.attachmentFields(files.map(a => a.id)) : {}),
        ...(changes ? { changes: clipped(changes) } : {}) } };
  });
  // heya's own reply to the reports, which the chat shows as one line (  // 2026-10-30「聊天上下文的消息太多了」), right after the report it answers: the
  // latest one before it. A reply to several tasks shows what is about this one.
  const reviews = store.taskReplyEvents(id).map(event => ({ place: [reports.findLast(at => at <= event.createdAt) ?? event.createdAt, 2] as Place,
    entry: { kind: 'review', ref: `review:${event.id}`, at: event.createdAt, text: clipped(taskReplyPart(event.text, replyTasksOf(event), id)) } }));
  // The tasks this one started, one line of heya's each where it started them (  // 「新建了任务我也不知道」); the new task opens from the list as any other.
  const children = store.childAgentTasks(id).map(task => ({ place: [task.createdAt, 1] as Place,
    entry: { kind: 'heya', at: task.createdAt, text: isTopicChild(store, task.id) ? say().taskTopicChild(task.id) : say().taskChildStarted(task.id, task.title) } }));
  // When the owner typed straight into its terminal from Heya: how long, never what.
  const takeovers = taskTakeovers(store.db, id).map(takeover => ({ place: [takeover.startedAt, 1] as Place, entry: { kind: 'heya', at: takeover.startedAt, text: takeoverText(takeover) } }));
  // The computer the owner named in New task, and, when it did not take the task, that it stopped and why.
  const pin = taskPin(store.db, id);
  const pins = !pin ? [] : [{ place: [pin.createdAt, 0] as Place, entry: { kind: 'heya', at: pin.createdAt, text: say().taskPinned(pin.name) } },
    ...(pin.refused !== null && pin.refusedAt !== null ? [{ place: [pin.refusedAt, 1] as Place, entry: { kind: 'heya', at: pin.refusedAt, text: say().taskPinRefused(pin.name, pin.refused) } }] : [])];
  const notices = store.prepare("SELECT text,createdAt FROM conversation_events WHERE kind='out' AND json_valid(data) AND json_extract(data,'$.type') IN ('privacy-attachment','order-approval-reuse','triage-decision') AND json_extract(data,'$.task')=? ORDER BY id DESC LIMIT 100").all(id)
    .map(row => ({ place: [Number(row.createdAt), 1] as Place, entry: { kind: 'heya', at: Number(row.createdAt), text: String(row.text) } }));
  const continued = store.prepare("SELECT at AS createdAt FROM agent_continue_sent WHERE root IN (SELECT requestId FROM agent_requests WHERE logical=?) ORDER BY at DESC LIMIT 50").all(taskLogical(id))
    .map(row => ({ place: [Number(row.createdAt), 1] as Place, entry: { kind: 'heya', at: Number(row.createdAt), text: say().taskAutoContinue, note: 'auto-continue' } }));
  const cancelled = store.prepare("SELECT at FROM agent_continue_cancelled WHERE root IN (SELECT requestId FROM agent_requests WHERE logical=?) ORDER BY at DESC LIMIT 50").all(taskLogical(id))
    .map(row => ({ place: [Number(row.at), 1] as Place, entry: { kind: 'heya', at: Number(row.at), text: say().noticeContinueStopped, note: 'auto-continue-cancelled' } }));
  const pending = topicQueueItems(store, id).map(({ id, text, createdAt }) => ({ place: [Number.MAX_SAFE_INTEGER, 3] as Place,
    entry: { kind: 'owner', at: createdAt, text: clipped(text, true), id, status: 'queued' } }));
  return [...cancelled, ...continued, ...pins, ...entries, ...reviews, ...children, ...takeovers, ...notices, ...pending].sort((a, b) => a.place[0] - b.place[0] || a.place[1] - b.place[1]).map(item => item.entry).filter(entry => 'id' in entry || entry.kind === 'report' || !store.prepare('SELECT 1 FROM task_undo_cuts WHERE task=? AND firstAt<=? AND lastAt>=?').get(id, Number(entry.at), Number(entry.at)));
}

// The task and its last 50 entries, or from the first entry at or after
// `from` when that is earlier: a search result opens an older one.
export function taskDetail(store: Store, id: number, progress?: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>>, now = Date.now(), from?: number, aiwState?: string,
  quiet = false, quietOf?: TaskQuiet, where?: TaskWaitLocation, localName?: string, platform?: import('./task-you-actions.ts').TaskActionClient, onError?: TaskWaitView['onError']): unknown {
  const task = store.agentTask(id);
  if (!task) return;
  const live = ['running', 'idle'].includes(task.status);
  const timeline = taskTimeline(store, id, from !== undefined);
  let start = Math.max(0, timeline.length - 50);
  if (from !== undefined) {
    const first = timeline.findIndex(entry => Number(entry.at) >= from);
    if (first >= 0) start = Math.min(start, first);
  }
  const pending = store.appPending(now).filter(item => !item.answered);
  const scheduled = new Set(store.agentSchedules().filter(row => row.task !== null && row.doneAt === null && row.cancelledAt === null).map(row => row.task!));
  const view: TaskWaitView = { cache: new Map(), onError, name: task => where?.(task)?.name ?? localName ?? task.machine ?? '本机' };
  // Its children and how far each got, and the task it belongs to (task-family-view.ts).
  const children = childLines(store, id, now, progress, quietOf, { pending, scheduled, view }), parent = task.parent ?? undefined;
  // The line under the title: the same facts and rules as the list's column, plus what a descendant at work
  // does. The list groups by shownParent, so every descendant counts, not only the direct children this page lists.
  const family = descendantLines(store, id, now, progress, quietOf, { pending, scheduled, view });
  const cards = pending.filter(item => item.task === id || cardTask(store, item.task).task === id).length;
  const shown = taskPresentation(store, task, now);
  const step = live ? progress?.taskStep(taskLogical(id)) ?? null : null;
  const turnAt = task.status === 'running' ? progress?.taskTurnAt?.(taskLogical(id)) ?? null : null;
  const { activity, presentation } = taskActivity(store, task, shown, cards > 0 || memoHeld(store, taskLogical(id)), scheduled, now, { step, turnAt }, quiet, family, cards, progress, pending, where, localName, platform, view);
  const approvalWait = presentation.columnReason === 'approval-reported' ? waitingNote(presentation.columnReason) : undefined;
  return { task: redactValue({ ...taskData([task])[0], cwd: task.cwd, ...shown, step, background: taskBackground(store, task, now, false, quiet),
    ...presentation, ...(approvalWait ? { waitingFor: approvalWait } : {}), activity, ...(children.length ? { children } : {}), ...(parent ? { parent } : {}),
    actual: taskActual(store, task, now), usage: detailUsage(store, id, aiwState, now), ...orderFields(store, id, true), ...planField(store, id, true), ...thenField(store, id) }),
    undo: undoOffers(store, id), timeline: timeline.slice(start) };
}

// What the task spent: never in the way of the page, so an error reads as none.
function detailUsage(store: Store, id: number, aiwState: string | undefined, now: number) {
  try { return taskUsage(store.db, id, { aiwState, now }); } catch { return null; }
}

// PUT /api/tasks/:id/cwd: the owner moves the task to another directory,
// from the task page's 「自动识别」 or any other. A status and the JSON to send.
export function taskMove(store: Store, start: { defaultCwd: string; heyaHome?: string } | undefined, id: number, body: Record<string, unknown> | undefined, now: number): [number, Record<string, unknown>] {
  if (!start?.heyaHome) return [503, { error: 'busy' }];
  if (!body || Object.keys(body).some(key => key !== 'cwd')) return [400, { error: 'invalid' }];
  const result = moveTaskCwd(store, start.heyaHome, id, body.cwd, start.defaultCwd, now);
  return 'error' in result ? taskError(store, id, result.error) : [200, result];
}
// A task change the task refused: not there, no longer open (with its status), or the input.
export function taskError(store: Pick<Store, 'agentTask'>, id: number, error: string): [number, Record<string, unknown>] {
  if (error === 'not-found') return [404, { error }];
  const task = error === 'task-state' ? store.agentTask(id) : undefined;
  return task ? [409, { error, status: task.status }] : [400, { error }];
}
