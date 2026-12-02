import { orderRuns } from '../../store/task-order-runs.ts';
import { taskOrders } from '../../store/task-orders.ts';
import { orderRunRecords } from './order-run-records.ts';
import { autopilotTask, autopilotSwitch } from './autopilot-routes.ts';
import { resolveForwarded } from '../../computers/forwarded.ts';
import { say } from '../../l10n/index.ts';
import { taskSafeguard } from '../../store/task-safeguards.ts';
import { acceptOwnerTaskMessage, topicMessage, topicQueueAction, topicQueueItems } from '../../store/task-topic-routes.ts';
import { exactTask, exactTaskSwitch, refreshModelReadiness } from './task-options-routes.ts';
import { stopBlockedSeats } from '../../agent/task-stop.ts';
import { defaultTimezone } from '../../config/index.ts';
import { isPeerMachine, peerMachine } from '../../computers/machine.ts';
import { taskWhere } from '../../computers/where.ts';
import type { ComputerRow } from '../../computers/directory.ts';
import { relayedText, startTask, switchTaskSeat, taskData } from '../../agent/tasks.ts';
import { taskReplyLines } from '../../agent/provenance.ts';
import { laterTasks, memoScope, memoTask, pinnedTasks, taskBackground, taskDetail, taskError, taskMark, taskMove, taskPresentation, taskReplyTarget } from './tasks.ts';
import { readDispatch } from '../../seats/dispatch.ts';
import { lockChoices, lockedSeatRefusal, lockNotice } from '../../agent/task-lock.ts';
import { taskLock } from '../../store/task-locks.ts';
import { outletName } from './event-json.ts';
import { attachmentIds, jsonObject, messageInput, only, record, wellFormed } from './input.ts';
import { realpathSync, statSync } from 'node:fs';
import { redact, redactValue } from '../../security/redact.ts';
import { handAttachmentsTo } from '../../store/task-undo.ts';
import { findingKinds, findingsText, scanText } from '../../security/scan.ts';
import { privacyEnabled } from '../../security/outbound.ts';
import { AttachmentError, requestProvenance, taskLogical } from '../../store/index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { SNAPSHOT_LINES, SNAPSHOT_MAX_LINES } from './terminal.ts';
import type { AppChannel, Route } from './index.ts';
import { observeTaskOutput, logColumnFailure, logColumns, taskColumn, taskColumnPresentation, type ColumnResult, type YouReason } from './task-columns.ts';
import { waitingLookup, waitingNote } from './task-waiting.ts';
import { projectTaskWait, sharesClaudeAlert, taskWaitIsQuestion } from './task-wait-reason.ts';
import { youSummary } from './task-you-actions.ts';
import { cardTask, childLines, childNeeds, factsOf, descendantLines, shownParent, withChildNeeds, withChildRunning, workingChild, projectedYou, type ChildNeed, type TaskWaitView } from './task-family-view.ts';

// Tasks and the queue: the new-task menu and POST /api/tasks, a task's routes (TASK_ROUTES),
// the tasks frame, the queue bar and its routes. AppChannel keeps tasksJson and queueJson as
// delegates for the frames it pushes.

type QueueWait = 'paused' | 'waking' | 'step' | 'turn';
type QueueJson = { paused: boolean; waiting: QueueWait; items: { id: number; from: 'owner' | 'heya'; outlet: string; clientId?: string; text: string; attachments: unknown[]; files?: { id: string; name: string; size: number }[]; createdAt: number }[] };
// A queue item's text, at most 200 code points.
const preview = (text: string) => { const chars = Array.from(text); return chars.length > 200 ? `${chars.slice(0, 199).join('')}…` : text; };

export async function newTaskRequest(app: AppChannel, route: 'task-dirs' | 'task-lock' | 'task-start', request: AppRequest, response: AppResponse, deviceId: string): Promise<void> {
  if (route === 'task-dirs') {
    if (!app.options.taskStart) response.error(503, 'busy');
    else response.json(200, { dirs: taskDirs(app, app.options.taskStart.defaultCwd) }); return;
  }
  // What a locked task may be locked to, and what a lock cannot stop: asked before the owner types.
  if (route === 'task-lock') { response.json(200, { makers: lockChoices(app.options.seats, app.offSeats()), notice: lockNotice() }); return; }
  if (route === 'task-start') {
    let body = jsonObject(request.body);
    if (!body || !only(body, ['title', 'prompt', 'cwd', 'seat', 'allow', 'model', 'effort', 'kind', 'attachments', 'lock', 'privateWork', 'computer', 'selection', 'meteredOk', 'autopilot'])) { response.error(400, 'invalid'); return; }
    if (body.autopilot !== undefined && typeof body.autopilot !== 'boolean') { response.error(400, 'invalid'); return; }
    if (body.autopilot === true && body.computer === undefined) body.computer = 'local';
    await refreshModelReadiness(app);
    const selected = exactTask(app, body);
    if ('error' in selected) { response.error(400, selected.error); return; }
    body = selected.body;
    // New task's 电脑: left out, heya places it; `local`, this Mac; else one of the account's other computers by id.
    if (body.computer !== undefined) {
      if (typeof body.computer !== 'string' || !/^(local|[\w-]{1,128})$/.test(body.computer)) { response.error(400, 'computer'); return; }
      body.machine = body.computer === 'local' ? 'local' : peerMachine(body.computer);
      delete body.computer;
    }
    const attachments = attachmentIds(body.attachments);
    if (!attachments) { response.error(400, 'invalid'); return; }
    if (body.allow !== undefined) {
      if (!record(body.allow) || !only(body.allow, ['write', 'review', 'draft']) || !Object.keys(body.allow).length
        || Object.values(body.allow).some(value => value !== null && (typeof value !== 'string' || !Object.hasOwn(app.options.seats ?? {}, value)))) {
        response.error(400, 'allow'); return;
      }
      body.allow = Object.entries(body.allow).map(([key, value]) => `${key}=${value ?? 'none'}`).join(',');
    }
    if (!app.options.taskStart) { response.error(503, 'busy'); return; }
    if (refusedSecret(app, typeof body.seat === 'string' ? body.seat : null, body.prompt, deviceId, 'new', response)) return;
    try {
      const result = await startTask(body, { ...app.options.taskStart, store: app.store, now: app.now, via: 'app', ...(selected.exact ? { exact: selected.exact, mainSeat: undefined } : {}),
        seats: app.options.seats, seatRoles: app.options.seatRoles, untitled: true, byOwner: true, disabledSeats: () => app.offSeats(),
        dispatchOff: () => readDispatch(app.options.aiwState, app.now()).off }, { attachments, deviceId });
      if ('error' in result) response.error(400, result.error);
      else { response.json(200, { ...result, ...(selected.exact ? { computer: selected.exact.computer } : {}) }); app.push(); }
    } catch (error) {
      if (error instanceof AttachmentError) { response.error(409, 'attachment'); return; }
      throw error;
    }
    return;
  }
}

// The directories tasks worked in that are still there, last used first,
// without the default one, which the menu always has.
export function taskDirs(app: AppChannel, defaultCwd: string): string[] {
  const skip = new Set([defaultCwd]);
  try { skip.add(realpathSync(defaultCwd)); } catch { /* Not made yet. */ }
  const dirs: string[] = [];
  for (const dir of app.store.agentTaskDirs()) {
    if (dirs.length >= 8) break;
    if (skip.has(dir)) continue;
    try { if (statSync(dir).isDirectory()) dirs.push(dir); } catch { /* Gone since. */ }
  }
  return redactValue(dirs);
}

export function tasksJson(app: AppChannel, pending = app.store.appPending(app.now())): { tasks: unknown[] } {
  const marks = { pinned: pinnedTasks(app.store.db), later: laterTasks(app.store.db) }, now = app.now();
  // A task moved to another computer: which, and whether it went quiet.
  const computers = (app.options.computers?.list() ?? []) as ComputerRow[];
  const localName = app.options.computers?.name?.() ?? '本机';
  const where = (task: Parameters<typeof taskWhere>[0]) => taskWhere(task, computers, now);
  const waitFailed = new Set<number>();
  const view: TaskWaitView = {
    cache: new Map(),
    name: task => where(task)?.name ?? localName,
    onError: (id, error) => {
      waitFailed.add(id);
      logColumnFailure(app, app.log, id, `wait reason: ${(error as Error).message}`);
    },
  };
  const claude = app.options.alerts ? app.store.claudeAlert() : undefined;
  let scheduled: Set<number> | undefined;
  const waits = waitingLookup(app.store, app.options.timezone ?? defaultTimezone(), now);
  const schedules = () => scheduled ??= new Set(app.store.agentSchedules().filter(row => row.task !== null && row.doneAt === null && row.cancelledAt === null).map(row => row.task!));
  const response = redactValue({ tasks: memoScope(app.store, () => {
    // A child's card hangs on its top ancestor (task-family-view.ts): the parent waits on it too.
    const waiting = new Map<number | null | undefined, number>();
    for (const item of pending) if (!item.answered) {
      for (const id of new Set([item.task, cardTask(app.store, item.task).task])) waiting.set(id, (waiting.get(id) ?? 0) + 1);
    }
    const values = [...(app.options.taskData?.() ?? [])];
    const listed = new Set(values.flatMap(value => record(value) && typeof value.id === 'number' ? [value.id] : []));
    // Closed ancestors may be older than the list's history window. Keep the only visible
    // entry point to an open descendant, without reopening or changing any stored task.
    for (const value of [...values]) {
      if (!record(value) || typeof value.id !== 'number') continue;
      const task = memoTask(app.store, value.id);
      if (!task || task.status === 'closed' || task.status === 'stopped') continue;
      const top = shownParent(app.store, task), ancestor = top && memoTask(app.store, top);
      if (ancestor && !listed.has(ancestor.id)) {
        listed.add(ancestor.id);
        values.push(...taskData([ancestor]));
      }
    }
    const rows = values.map(value => {
      if (!record(value) || typeof value.id !== 'number') return { value };
      const task = memoTask(app.store, value.id);
      if (!task) return { value: { ...value, latestReport: null, reportedAt: null, closedAt: null, unseen: false, pinned: false, later: false } };
      const shown = taskPresentation(app.store, task, now, waiting.has(task.id), marks), parent = shownParent(app.store, task);
      const computer = taskWhere(task, computers, now);
      let facts: ReturnType<typeof factsOf> | undefined, column: ColumnResult | undefined;
      try {
        facts = factsOf(app.store, task, shown, waiting.has(task.id), schedules(), now, value, computer?.quiet, { pending, name: localName, view });
        column = taskColumn(facts);
        if (!waitFailed.has(task.id)) logColumns(app, app.log, task.id, column, parent);
      } catch (error) { logColumnFailure(app, app.log, task.id, (error as Error).message); }
      return { value, task, shown, parent, computer, facts, column };
    });
    const parents = new Set((app.store.prepare('SELECT DISTINCT parent FROM agent_tasks WHERE parent IS NOT NULL').all() as { parent: number }[])
      .map(row => Number(row.parent)));
    // Which child waits on the owner, by the task the owner sees (shownParent): the same reading as the task's page
    // (descendantLines), so a grandchild's error reaches A in both.
    const needs = new Map<number, (ChildNeed & { column: 'you'; reason: YouReason })[]>();
    for (const row of rows) {
      if (row.parent || !row.task || !parents.has(row.task.id)) continue;
      const found = descendantLines(app.store, row.task.id, now, app.options.taskProgress,
        child => taskWhere(child, computers, now)?.quiet ?? false, { pending, scheduled: schedules(), view })
        .filter(childNeeds).map(child => ({ id: child.id, title: child.title, reason: child.reason, column: 'you' as const }));
      if (found.length) needs.set(row.task.id, found);
    }
    // How many direct children a listed row has, by column: the row's bar and 做完/总数.
    // Read the same way the task's page reads them (childLines), so the row and the board agree;
    // a child not in today's list still counts under its parent.
    const counts = new Map<number, { you: number; running: number; waiting: number; done: number; total: number }>();
    for (const row of rows) {
      if (row.parent || !row.task || !parents.has(row.task.id)) continue;
      const at = { you: 0, running: 0, waiting: 0, done: 0, total: 0 };
      for (const child of childLines(app.store, row.task.id, now, app.options.taskProgress,
        child => taskWhere(child, computers, now)?.quiet ?? false, { pending, scheduled: schedules(), view })) {
        if (child.column === 'you') at.you++;
        else if (child.column === 'running') at.running++;
        else if (child.column === 'waiting') at.waiting++;
        else at.done++; // done or closed: both finished
        at.total++;
      }
      if (at.total) counts.set(row.task.id, at);
    }
    // The child that keeps a parent under way: running before eligible waiting, then oldest task id in both list and page.
    const working = new Map<number, { id: number; title: string; column: 'running' | 'waiting'; step?: string }>();
    for (const parent of parents) {
      const candidates = rows.flatMap(row => row.parent === parent && row.task && row.column
        ? [{ id: row.task.id, title: row.task.title, ...row.column, value: row.value }] : []);
      const child = workingChild(app.store, candidates);
      if (!child || (child.column !== 'running' && child.column !== 'waiting')) continue;
      const value = child.value;
      const step = child.column === 'running' && record(value) && record(value.step) && typeof value.step.summary === 'string' ? value.step.summary : '';
      working.set(parent, { id: child.id, title: child.title, column: child.column, ...(step ? { step } : {}) });
    }
    return rows.filter(row => !row.parent).map(row => {
      if (!row.task) return row.value;
      const computer = row.computer, childNeeds = needs.get(row.task.id) ?? [], childCounts = counts.get(row.task.id);
      // Its column: Heya's groups are these, the Mac and the iPhone draw what comes; a child waiting on
      // the owner puts its parent in 等你 for it. Undefined only if working it out failed: the apps fall back on displayState.
      // A child at work keeps its parent in 进行中.
      const childNeed = childNeeds[0];
      const childColumn = working.get(row.task.id)?.column;
      const ownColumn = childColumn === 'running' && row.column?.reason === 'halfway' && row.facts?.approvalOnly
        ? taskColumn(row.facts, true) : row.column;
      const column = childNeed ? { column: 'you' as const, reason: childNeed.reason } : withChildRunning(ownColumn, childColumn);
      // A projection error must leave the existing column and row available.
      let source: ReturnType<typeof projectTaskWait> | undefined;
      try {
        source = projectTaskWait(app.store, row.task, row.facts, childNeeds,
          { pending, scheduled: schedules(), now, localName, where, progress: app.options.taskProgress, view }, childColumn === 'running');
      } catch (error) { logColumnFailure(app, app.log, row.task.id, `wait reason: ${(error as Error).message}`); }
      const activity = column?.column === 'you' ? (() => {
        const { target, reason, context, wait } = projectedYou(app.store, row.task, ownColumn, childNeeds,
          now, waiting.get(row.task.id) ?? 0, app.options.taskProgress, source, computer?.quiet, where);
        const affected = claude && memoTask(app.store, target.id);
        return { ...youSummary(row.task.id, target, reason, context, wait),
          ...(context.replyRef ? { reportRef: context.replyRef } : {}),
          ...(affected && sharesClaudeAlert(app.store, affected, claude) ? { claudeAlert: true } : {}) };
      })() : undefined;
      // The child at work that puts it there, so the row says that rather than its own 做完了.
      const childRunning = column?.reason === 'child' ? working.get(row.task.id) : undefined;
      // In 在等别的 it says what for and when it looks again.
      const wait = column?.column !== 'waiting' ? undefined : column.reason === 'scheduled' ? waits(row.task.id) : waitingNote(column.reason);
      return { ...row.value, ...(source?.best ? { waitReason: source.best.reason } : {}), ...withChildNeeds(row.shown, childNeeds), ...(row.facts?.autopilot?.current ? { unseen: false } : {}), ...(column ? taskColumnPresentation(column, taskWaitIsQuestion(source, childNeed?.id ?? row.task.id)) : {}), ...(childRunning ? { childRunning } : {}), ...(wait ? { waitingFor: wait } : {}),
        ...(activity ? { activity } : {}),
        ...(childCounts ? { childCounts } : {}),
        background: taskBackground(app.store, row.task, now, true, computer?.quiet ?? false), ...(computer ? { computer } : {}) };
    });
  }) });
  observeTaskOutput(app, 'list', response.tasks);
  return response;
}

// What the owner writes in the App for a task a free seat (`private: false`)
// leads is checked for secrets only (docs/design.md「派单前检查」): a secret is
// refused with its kind and hint, never its value; personal data and the
// owner's words go as written. Private seats and seatless tasks are not read.
export function refusedSecret(app: AppChannel, seat: string | null, text: unknown, deviceId: string, task: number | 'new', response: AppResponse): boolean {
  if (privacyEnabled(app.store)) return false; // Every task batch is masked at delivery.
  const table = app.options.seats;
  if (typeof text !== 'string' || seat === null || !table || !Object.hasOwn(table, seat) || table[seat]!.private !== false) return false;
  let secrets;
  try { secrets = scanText(text).filter(f => f.category === 'secret'); }
  catch { app.log(`app task-scan device=${deviceId} task=${task} seat=${seat} result=error`); response.error(400, 'prompt-check'); return true; }
  if (!secrets.length) return false;
  app.log(`app task-scan device=${deviceId} task=${task} seat=${seat} result=secret kinds=${JSON.stringify(findingKinds(secrets))}`);
  response.json(400, { error: 'prompt-secret', found: findingsText(secrets) });
  return true;
}

// The task page's terminal: read once per request, no viewer kept, so an
// idle App costs nothing. `none` when the task has no live terminal.
export async function taskTerminal(app: AppChannel, id: number, request: AppRequest, response: AppResponse, signal: AbortSignal): Promise<void> {
  const query = request.query, lines = query.get('lines');
  if ([...query.keys()].some(key => key !== 'lines') || query.getAll('lines').length > 1
    || (lines !== null && (!/^[1-9][0-9]{0,3}$/.test(lines) || Number(lines) > SNAPSHOT_MAX_LINES))) { response.error(400, 'invalid'); return; }
  const task = app.store.agentTask(id);
  if (!task) { response.error(404, 'not-found'); return; }
  let snapshot;
  try { snapshot = await app.terminal?.snapshot(`task:${id}`, lines === null ? SNAPSHOT_LINES : Number(lines), signal); }
  catch { if (!signal.aborted) { app.log('app terminal: read failed'); response.error(503, 'busy'); } return; }
  if (signal.aborted) return;
  if (!snapshot) { response.json(200, { state: 'none', status: app.store.agentTask(id)?.status ?? task.status }); return; }
  const place = snapshot.place;
  response.json(200, { state: 'live', terminal: snapshot.agent, text: snapshot.text, at: app.now(), host: app.hostName,
    ...(place ? { machine: place.machine, attach: { session: place.hcSession, bin: place.bin, ssh: place.ssh } } : {}) });
}

export async function taskRequest(app: AppChannel, route: Route, id: number, request: AppRequest, response: AppResponse, deviceId: string, signal: AbortSignal): Promise<void> {
  if (route === 'task-order-runs') {
    const { query } = request;
    const number = (key: string) => {
      const value = query.get(key);
      return value && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
    };
    const order = number('order'), run = number('run');
    if (!order || query.has('run') && !run || [...query.keys()].some(key => !['order', 'run'].includes(key) || query.getAll(key).length !== 1)) {
      response.error(400, 'invalid'); return;
    }
    const task = app.store.agentTask(id);
    if (!task || !taskOrders(app.store.db, id).some(item => item.id === order)) { response.error(404, 'not-found'); return; }
    const runs = orderRuns(app.store.db, order);
    if (run && !runs.some(item => item.id === run)) { response.error(404, 'not-found'); return; }
    response.json(200, orderRunRecords(runs, { state: app.options.aiwState ?? app.options.todayAiwState,
      peer: isPeerMachine(task.machine), now: app.now(), selected: run }));
    return;
  }
  if (route === 'task-autopilot') { autopilotSwitch(app, id, request, response); return; }
  if (route === 'task-detail') {
    // `from`: also the entries since then, for a search result older than the last 50.
    const query = request.query, from = query.get('from');
    if ([...query.keys()].some(key => key !== 'from') || query.getAll('from').length > 1 || (from !== null && !/^(0|[1-9][0-9]{0,15})$/.test(from))) {
      response.error(400, 'invalid'); return;
    }
    const now = app.now(), task = app.store.agentTask(id);
    // Its background comes from the computer running it, and is not shown while that computer is quiet.
    const computers = (app.options.computers?.list() ?? []) as ComputerRow[];
    const quiet = task ? taskWhere(task, computers, now)?.quiet ?? false : false;
    // Each child is judged by the computer it runs on, not by the parent's (task-family-view.ts childLines).
    const capability = request.headers['x-heya-task-actions'];
    const detail = taskDetail(app.store, id, app.options.taskProgress, now, from === null ? undefined : Number(from), app.options.aiwState, quiet,
      child => taskWhere(child, computers, now)?.quiet ?? false,
      target => taskWhere(target, computers, now), app.options.computers?.name?.(), capability === 'mac' || capability === 'ios' ? capability : 'legacy',
      (target, error) => logColumnFailure(app, app.log, target, `wait reason: ${(error as Error).message}`));
    if (detail && isPeerMachine(task?.machine)) (detail as { undo: unknown }).undo = app.options.computers?.undo?.cachedOffers(id, () => app.tasksChanged()) ?? { supported: false, tools: [], reason: 'remote-unreachable', step: { supported: false, tools: [], reason: 'remote-unreachable' }, turn: { supported: false, tools: [], reason: 'remote-unreachable' } };
    if (!detail) response.error(404, 'not-found');
    else {
      if (record(detail)) observeTaskOutput(app, 'detail', [detail.task]);
      response.json(200, { ...detail, autopilot: autopilotTask(app, id) });
    }
    return;
  }
  if (route === 'task-terminal') { await taskTerminal(app, id, request, response, signal); return; }
  const body = jsonObject(request.body);
  if (route === 'task-undo') {
    if (!body || !only(body, ['request', 'revision', 'confirmed', 'mode']) || typeof body.request !== 'string' || typeof body.revision !== 'string' || typeof body.confirmed !== 'boolean' || body.mode !== undefined && body.mode !== 'step' && body.mode !== 'turn') { response.error(400, 'invalid'); return; }
    if (isPeerMachine(app.store.agentTask(id)?.machine)) {
      const result = await app.options.computers?.undo?.execute(id, { request: body.request, revision: body.revision, confirmed: body.confirmed, mode: body.mode ?? 'turn' });
      if (result && !result.error) handAttachmentsTo(app.store, deviceId, result);
      response.json(result && !result.error ? 200 : 409, result ?? { error: 'undo-unavailable' }); app.push(); return;
    }
    if (!app.options.taskUndo) { response.error(503, 'busy'); return; }
    const result = await app.options.taskUndo(id, body.request, body.revision, body.confirmed, body.mode ?? 'turn');
    if (!result.error) handAttachmentsTo(app.store, deviceId, result);
    response.json(result.error ? 409 : 200, result); app.push(); return;
  }
  if (route === 'task-seat') {
    if (!body || !only(body, ['seat', 'effort', 'model', 'selection', 'meteredOk', 'preview'])) { response.error(400, 'invalid'); return; }
    // A preview is for a seat of this Mac's only (Heya asks it there); with a selection it is refused before anything is written.
    if (body.preview !== undefined && (typeof body.preview !== 'boolean' || (body.preview && body.selection !== undefined))) { response.error(400, 'invalid'); return; }
    // A task another computer runs exactly: its model is a Selection, not one of this Mac's seats.
    if (body.selection !== undefined) {
      const task = app.store.agentTask(id);
      if (!task) { response.error(404, 'not-found'); return; }
      const selected = exactTaskSwitch(app, task, body);
      if ('error' in selected) { response.json(...taskError(app.store, id, selected.error)); return; }
      app.log(`app task-selection device=${deviceId} task=${id} model=${selected.selection.model.ns}/${selected.selection.model.id} effort=${selected.selection.effort ?? '-'} changed=${selected.changed}`);
      response.json(200, selected);
      if (selected.changed) { app.options.taskStart?.poke(); app.push(); }
      return;
    }
    // A stand-in another computer runs without a selection (a task placed before): its seat is that
    // computer's, not this Mac's. Say so; do not quietly move a local seat nothing there will use.
    const task = app.store.agentTask(id);
    if (task && isPeerMachine(task.machine) && !task.selection) { response.json(...taskError(app.store, id, 'seat')); return; }
    // A locked task moves only to another lead seat of its makers; session.ts refuses the rest too.
    if (body.meteredOk !== undefined && typeof body.meteredOk !== 'boolean') { response.error(400, 'invalid'); return; }
    const lock = taskLock(app.store.db, id), to = typeof body.seat === 'string' ? app.options.seats?.[body.seat] : undefined;
    if (lock && lockedSeatRefusal(lock, typeof body.seat === 'string' ? body.seat : null, to)) { response.error(400, 'lock-seat'); return; }
    // A seat of this Mac's was never held back for metered billing here; the App asks first. Its yes is
    // kept, with the switch, for a task with a model contract, whose reopen rebinds by it (task-local.ts): without it
    // a metered seat switched to would refuse to reopen. Not for a stand-in, nor carried to another task or a move.
    // A task stopped for a used-up quota does not move to another sign-in of the same provider.
    if (typeof body.seat === 'string' && stopBlockedSeats(app.store, id).includes(body.seat)) { response.json(409, { error: 'same-provider' }); return; }
    const result = switchTaskSeat(app.store, id, { seat: body.seat, effort: body.effort, model: body.model }, app.options.seats, app.offSeats(), true, body.meteredOk === true, body.preview === true);
    if ('error' in result) { response.json(...taskError(app.store, id, result.error)); return; }
    // `preview` ( ⑦, 需求屏 10): what the switch would do (carry on the conversation, or a new one with a handoff), nothing changed.
    if (body.preview === true) { response.json(200, result); return; }
    app.log(`app task-seat device=${deviceId} task=${id} seat=${result.seat} model=${result.model ?? '-'} effort=${result.effort ?? '-'} changed=${result.changed} resume=${result.resume}`);
    response.json(200, result);
    if (result.changed) { app.options.taskStart?.poke(); app.push(); }
    return;
  }
  if (route === 'task-pin' || route === 'task-later') { const result = taskMark(app.store, id, route === 'task-pin' ? 'pin' : 'later', body ?? undefined, app.now()); if (typeof result === 'string') response.error(result === 'invalid' ? 400 : 404, result); else { response.raw.writeHead(204); response.raw.end(); if (result.changed) app.push(); } return; }
  if (route === 'task-cwd') {
    const [status, result] = taskMove(app.store, app.options.taskStart, id, body ?? undefined, app.now());
    response.json(status, result); if (result.changed) { app.log(`app task-cwd device=${deviceId} task=${id} restart=${result.restart}`); app.push(); } return;
  }
  if (route === 'task-seen') {
    if (!body || !only(body, ['report']) || typeof body.report !== 'string' || !body.report || body.report.includes('\0') || !wellFormed(body.report)) {
      response.error(400, 'invalid'); return;
    }
    if (!app.store.agentTask(id)) { response.error(404, 'not-found'); return; }
    app.store.seeAppTask(id, body.report, app.now()); response.raw.writeHead(204); response.raw.end();
  } else if (route === 'task-message') {
    // `quote`: the part of the report the owner selected, only with its `reply`.
    const input = body && only(body, ['clientId', 'text', 'attachments', 'reply', 'quote', 'source']) && (body.source === undefined || body.source === 'composer' || body.source === 'action')
      && (body.reply === undefined || (typeof body.reply === 'string' && /^(?:report:[^\0]{1,200}|review:[1-9]\d{0,15})$/.test(body.reply)))
      && (body.quote === undefined || (body.reply !== undefined && typeof body.quote === 'string' && body.quote.trim() !== ''
        && Array.from(body.quote).length <= 2000 && !body.quote.includes('\0')))
      ? messageInput(Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'reply' && key !== 'quote' && key !== 'source'))) : undefined;
    if (!input) { response.error(400, 'invalid'); return; }
    const requestId = `app:${input.clientId}`;
    if (topicMessage(app.store, requestId) || app.store.hasRequest(requestId) || app.store.agentRequest(requestId)) {
      response.json(200, { requestId }); return;
    }
    if (app.waiting.has(requestId)) { response.error(503, 'busy'); return; }
    if (refusedSecret(app, app.store.agentTask(id)?.seat ?? null, input.text, deviceId, id, response)) return;
    // The owner's words as written; what they quote of a report stays redacted.
    const text = input.text;
    // A report it answers  that is gone, or another task's, is refused: the words would mean something else.
    const target = typeof body!.reply === 'string' ? taskReplyTarget(app.store, id, body!.reply) : undefined;
    if (typeof body!.reply === 'string' && !target) {
      if (!app.store.agentTask(id)) response.error(404, 'not-found'); else response.error(409, 'reply');
      return;
    }
    const quote = typeof body!.quote === 'string' ? redact(body!.quote.trim()) : undefined;
    let accepted: ReturnType<typeof acceptOwnerTaskMessage>;
    try {
      accepted = acceptOwnerTaskMessage(app.store, { taskId: id, requestId, text, source: body!.source === 'composer' || body!.source === 'action' ? body!.source : 'legacy',
        ...(target ? { reply: target.ref, ...(quote ? { quote } : {}), quoted: taskReplyLines(target.kind, redact(target.text), quote) } : {}),
        deviceId, ...(input.attachments?.length ? { attachments: input.attachments } : {}) }, app.now(), app.options.topicRouting?.options());
    } catch (error) {
      if (error instanceof AttachmentError) { response.error(409, 'attachment'); return; }
      throw error;
    }
    if ('error' in accepted) {
      if (accepted.error === 'task-safeguarded') {
        const safeguardCyber = taskSafeguard(app.store.db, id)?.cyber === true;
        response.json(409, { error: accepted.error, safeguardCyber, note: say().taskSafeguardUserBlocked(safeguardCyber) });
      } else if (accepted.error === 'not-found') response.error(404, 'not-found');
      else response.json(409, { error: 'task-state', status: app.store.agentTask(id)?.status });
    } else {
      if (accepted.topic) app.log(`app task-message task=${id} source=${body!.source === 'composer' || body!.source === 'action' ? body!.source : 'legacy'} topic=${accepted.topic}`);
      app.options.topicRouting?.poke();
      app.options.taskStart?.poke();
      response.json(200, { requestId: accepted.requestId });
    }
  } else {
    if (!body || !only(body, [])) { response.error(400, 'invalid'); return; }
    if (!app.options.taskAction) { response.error(503, 'busy'); return; }
    const result = await app.options.taskAction(id, route === 'task-stop' ? 'stop' : route === 'task-interrupt' ? 'interrupt' : route === 'task-reopen' ? 'reopen' : route === 'task-go' ? 'go' : route === 'task-warm' ? 'warm' : 'close');
    if (!result) response.error(404, 'not-found'); else response.json(result.error ? 409 : 200, result);
  }
  app.push();
}

// What the queue waits on, so both apps say the same: paused by ■; no turn open, so it goes in
// now and only waits for the task's process to wake (a few seconds when it slept); a turn open in a
// local Claude task, which takes it at its next step through its hooks (hook-deliver.ts); or the turn's end.
function queueWait(app: AppChannel, logical: string): QueueWait {
  const store = app.store;
  if (store.agentQueueHeld(logical)) return 'paused';
  const session = store.currentAgentSession(logical);
  const open = store.inFlightAgentRequests(logical).length > 0
    // Strictly after: a prompt and its Stop taken in by one ingest share a millisecond (task-popups.ts).
    || (session?.promptAt != null && (session.lastTurnAt === null || session.promptAt > session.lastTurnAt));
  if (!open) return 'waking';
  const task = logical.startsWith('task:') ? store.agentTask(Number(logical.slice('task:'.length))) : undefined;
  // Not one about to restart or start anew: its hooks hand nothing over (hook-deliver.ts deliverWanted).
  return task && !task.machine && session?.kind === 'claude' && session.status === 'active' && !['restart', 'new'].includes(session.pendingAction ?? '') ? 'step' : 'turn';
}

// The queue bar (docs/app-api.md「排队」): the owner's requests not sent yet,
// and in a task's queue heya's follow-ups too, which only the owner's can be taken back.
export function queueJson(app: AppChannel): { main: QueueJson; tasks: Record<string, QueueJson> } {
  const store = app.store;
  const view = (logical: string): QueueJson => ({ paused: store.agentQueueHeld(logical), waiting: queueWait(app, logical), items: store.queuedAgentRequests(logical).flatMap<QueueJson['items'][number]>(request => {
    const source = requestProvenance(request);
    const owner = source?.kind === 'owner', relay = source?.kind === 'dispatch' && source.event === 'relay';
    if (!owner && !relay) return [];
    const text = owner ? store.ownerRequestText(request) : relayedText(Number(request.logical.slice('task:'.length)), request.content) ?? request.content;
    return [{ id: store.agentRequestRowid(request.requestId)!, from: owner ? 'owner' : 'heya', outlet: outletName(request.destination),
      ...(request.requestId.startsWith('app:') ? { clientId: request.requestId.slice(4) } : {}),
      text: owner ? preview(text) : redact(preview(text)), ...store.attachmentFields(owner ? store.requestAttachmentIds(request.requestId) : [], true), createdAt: request.createdAt }];
  }).concat(logical.startsWith('task:') ? topicQueueItems(store, Number(logical.slice(5))).map(row => ({
    ...row, attachments: [], from: 'owner' as const, outlet: outletName(store.agentTask(Number(logical.slice(5)))!.outlet), text: preview(row.text),
  })) : []) });
  const tasks: Record<string, QueueJson> = {};
  for (const { id } of store.openAgentTasks()) {
    const queue = view(taskLogical(id));
    if (queue.paused || queue.items.length) tasks[id] = queue;
  }
  return { main: view('main'), tasks };
}

export async function queueRequest(app: AppChannel, route: Route, id: number, request: AppRequest, response: AppResponse, deviceId: string): Promise<void> {
  const body = request.body.length ? jsonObject(request.body) : {};
  if (!body || !only(body, [])) { response.error(400, 'invalid'); return; }
  const pending = Number.isSafeInteger(id) ? topicQueueAction(app.store, id, route === 'queue-withdraw', app.now(), !!app.options.queueNow) : undefined;
  if (pending?.kind === 'busy') { response.error(503, 'busy'); return; }
  if (pending?.kind === 'missing') { response.error(404, 'not-found'); return; }
  if (pending?.kind === 'sent') { response.error(409, 'sent'); return; }
  if (pending?.kind === 'withdrawn') {
    // Its files go back in the box with its words, as an ordinary withdrawal's do.
    const fields = app.store.attachmentFields(pending.attachments, true);
    handAttachmentsTo(app.store, deviceId, fields);
    response.json(200, { status: 'withdrawn', text: pending.text, ...redactValue(fields) }); app.push(); return;
  }
  const row = pending?.kind === 'original' ? app.store.agentRequest(pending.requestId)
    : Number.isSafeInteger(id) ? app.store.agentRequestByRowid(id) : undefined;
  if (!row || requestProvenance(row)?.kind !== 'owner') { response.error(404, 'not-found'); return; }
  const requestId = row.requestId;
  if (route === 'queue-withdraw') {
    // Read before it goes: the App puts these back in the box.
    const text = app.store.ownerRequestText(row), fields = app.store.attachmentFields(app.store.requestAttachmentIds(requestId), true);
    const result = app.store.withdrawAgentRequest(requestId, app.now());
    if (result === 'withdrawn') handAttachmentsTo(app.store, deviceId, fields);
    if (result === 'withdrawn') response.json(200, { status: 'withdrawn', text, ...redactValue(fields) });
    else if (result === 'sent') response.json(409, { error: 'sent' });
    else response.error(404, 'not-found');
  } else {
    if (!app.options.queueNow) { response.error(503, 'busy'); return; }
    const result = await app.options.queueNow(requestId);
    if (result) {
      if (result.logical.startsWith('task:')) app.store.prepare("UPDATE agent_requests SET updatedAt=? WHERE requestId=? AND status='queued'").run(app.now(), requestId);
      response.json(200, { status: 'sending' });
    } else response.json(409, { error: 'sent' });
  }
  app.push();
}

export function forwardedRequest(app: AppChannel, request: AppRequest, response: AppResponse, deviceId: string): void {
  const body = jsonObject(request.body);
  if (!body || !only(body, ['id', 'action']) || typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(body.id)
    || (body.action !== 'retry' && body.action !== 'drop')) { response.error(400, 'invalid'); return; }
  const result = app.options.computers?.resolveForwarded?.(body.id, body.action)
    ?? resolveForwarded(app.store, body.id, body.action, app.now());
  if (result.status === 'not-found') { response.error(404, result.status); return; }
  if (result.status === 'sent' || result.status === 'dependent' || result.status === 'computer-old') { response.error(409, result.status); return; }
  if (result.status === 'withdrawn') {
    handAttachmentsTo(app.store, deviceId, result.fields);
    response.json(200, { status: result.status, text: result.text, ...redactValue(result.fields) });
  } else {
    app.options.computers?.retryDelivery?.();
    response.json(200, { status: 'sending' });
  }
  app.push();
}
