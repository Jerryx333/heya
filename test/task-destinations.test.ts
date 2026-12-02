import { taskRules } from '../src/agent/task-rules.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { answerReportedRequests } from '../src/computers/handoff-delivery.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { rememberHandoff } from '../src/store/task-handoff-reports.ts';
import { effectiveDestination, reportSignals } from '../src/agent/task-destinations.ts';
import { reportEntryText } from '../src/channels/app/tasks.ts';
import { asksDecide, asksQuestion, cardApprovalOnly, ownerMustDo } from '../src/agent/report-parts.ts';
import { setLang } from '../src/l10n/index.ts';
import { taskDestinationRow, setTaskDestination } from '../src/store/task-destinations.ts';
import { bindBackgroundComputers } from '../src/agent/task-background.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { reportTaskEnd, taskReportText, taskPrompt } from '../src/agent/tasks.ts';
import { taskDetail, taskTimeline, taskPresentation } from '../src/channels/app/tasks.ts';
import { SLOT_HOLD_MS, askHalfway, halfwayAsked, halfwayAskedAt, halfwayQuestion, halfwaySlotsUsed } from '../src/channels/app/task-halfway.ts';
import { QUIET_STUCK_MS, needsDestinationAsk, openTaskColumns, taskColumn } from '../src/channels/app/task-columns.ts';
import { isSettled, settledView } from '../src/agent/settled.ts';
import { DatabaseSync } from 'node:sqlite';
import { ownWaitReason } from '../src/channels/app/task-wait-reason.ts';
import { columnOf, factsOf } from '../src/channels/app/task-family-view.ts';
import { setTaskPlan } from '../src/store/task-plans.ts';
import { setColumnsSwitchedAt } from '../src/store/task-destinations.ts';
import { saveTaskStep, ensureTaskSteps } from '../src/computers/task-progress.ts';
import { handoffTables } from '../src/computers/handoff-tables.ts';
import { DELIVERY_WAIT_MS, markForwardedAnswered, markForwardedDelivered, markForwardedStarted, forwardedRow, recordForwarded } from '../src/computers/forwarded.ts';

// 老板决定: every round reports where it left, and 进行中 only by facts. These check the
// corners the list and the ask share, from a real heya.db and no network.
const N = 10_000_000;
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'heya-dest-'));
  const store = new Store(join(home, 'heya.db'));
  let serial = 0;
  const task = (machine?: string) => store.createAgentTask({ title: '任务', cwd: home, kind: 'claude', model: null, effort: null,
    outlet: 'app', ...(machine ? { machine } : {}) }, () => '开始', N);
  const report = (id: number, body: string, at: number) => {
    const open = (store.db.prepare("SELECT requestId FROM agent_requests WHERE logical=? AND status NOT IN ('answered','uncertain','interrupted')").all(`task:${id}`) as { requestId: string }[]).map(row => row.requestId);
    store.reportAgentTask(`r-${++serial}`, open, id, taskReportText(store.agentTask(id)!, 'report', body), 'answered', at, 'report');
    store.setAgentTaskStatus(id, 'idle', at);
  };
  const column = (id: number, at: number) => {
    const row = store.agentTask(id)!, shown = taskPresentation(store, row, at);
    return columnOf(store, row, shown, false, new Set(), at);
  };
  return { home, store, task, report, column, close: () => { store.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('a task with no plan that asks the owner is not done and does not settle', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  f.report(task.id, '问你：用哪个邮箱？', N + 1000);
  assert.deepEqual(f.column(task.id, N + 2000), { column: 'you', reason: 'decide' });
  const shown = taskPresentation(f.store, f.store.agentTask(task.id)!, N + 2000);
  assert.equal(shown.decide, true);
  // Read, ten minutes on: an asking report is never settled, so it never counts as done.
  const reportId = f.store.latestAppTaskReport(task.id)!;
  f.store.seeAppTask(task.id, reportId, N + 1000);
  assert.equal(isSettled(settledView(f.store, f.store.agentTask(task.id)!, N + 1000 + 10 * 60_000).facts), false);
});

test('an ask that was not delivered is not 进行中, is not the owner\'s, and is not counted as asked', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  setTaskPlan(f.store.db, task.id, ['查', '改'], N);
  f.report(task.id, '查了一半。', N + 1000);
  assert.equal(needsDestinationAsk({
    status: 'idle', card: false, lastEvent: 'report', reportAt: N + 1000, ownerSpokeSince: false, asks: false, does: false,
    incomplete: true, work: [], dirWait: false, scheduled: false, lastActivity: 0, halfwayAsked: false, executing: false,
    undelivered: false, legacy: false, now: N + 62_000,
  }), true, 'plan or no plan, a round without a destination is asked');
  assert.equal(askHalfway(f.store, f.store.agentTask(task.id)!, N + 62_000), true);
  const ask = f.store.queuedAgentRequests(`task:${task.id}`).at(-1)!;
  assert.ok(ask.content.includes(halfwayQuestion()));
  // Queuing the question does not start a turn.
  assert.equal(f.column(task.id, N + 63_000).column, 'running');
  assert.deepEqual(f.column(task.id, N + 200_000), { column: 'waiting', reason: 'undelivered' });
  assert.equal(halfwayAsked(f.store, task.id), false, 'queued is not asked');
  assert.equal(halfwaySlotsUsed(f.store, N + 200_000), 1, 'it still holds a HALFWAY_AT_ONCE slot');
  // It reaches the session: asked, and a later unclear report is the owner's.
  f.store.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(ask.requestId);
  assert.equal(halfwayAsked(f.store, task.id), true);
  assert.equal(f.column(task.id, N + 210_000).column, 'running', 'the ask is in a turn');
  f.report(task.id, '还在弄。', N + 220_000);
  assert.equal(f.column(task.id, N + 221_000).reason, 'halfway');
});

test('a forwarded ask occupies a slot until its report answers it', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task('peer:B');
  handoffTables(f.store); ensureTaskSteps(f.store); // the handoff's own tables, as on a heya that knows another computer
  // The first turn is answered, so a second request is the ask.
  f.store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${task.id}`);
  f.store.setAgentTaskStatus(task.id, 'idle', N);
  f.store.sendAgentTask(task.id, '你停在哪？', N + 1000);
  const ask = f.store.queuedAgentRequests(`task:${task.id}`).at(-1)!;
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(ask.requestId); // as forward leaves it
  recordForwarded(f.store.db, task.id, ask.requestId, 'env-1', N + 1000);
  const deliveredAt = N + 1001;
  markForwardedDelivered(f.store.db, ['env-1'], deliveredAt);
  halfwayAskedAt(f.store, task.id, N + 1500); // makes the table
  f.store.db.prepare('INSERT INTO agent_task_halfway_asked(taskId,requestId,askedAt) VALUES (?,?,?)').run(task.id, ask.requestId, N + 1000);
  assert.equal(halfwaySlotsUsed(f.store, N + 1500), 1);
  assert.equal(halfwayAskedAt(f.store, task.id, deliveredAt + QUIET_STUCK_MS - 1), 0, 'stored there, not started: not asked yet');
  assert.equal(halfwayAskedAt(f.store, task.id, deliveredAt + QUIET_STUCK_MS), deliveredAt, 'missing start confirmation falls back to delivery time');
  assert.deepEqual(f.column(task.id, N + 1000 + 120_000), { column: 'waiting', reason: 'undelivered' });
  // Its report answers it: the forwarded row closes and the slot frees.
  markForwardedAnswered(f.store.db, task.id, [ask.requestId], N + 2000);
  assert.equal(halfwayAskedAt(f.store, task.id, N + 2500), deliveredAt);
  assert.equal(halfwaySlotsUsed(f.store, N + 2500), 0);
});

test('heya task end is its own task only, and external is accepted before Stop records background work', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`); // in its turn
  assert.deepEqual(reportTaskEnd(f.store, 'main', { destination: 'done' }, N), { ok: false, error: 'not-task' });
  assert.deepEqual(reportTaskEnd(f.store, `task:${task.id}`, { destination: 'later' }, N), { ok: false, error: 'destination' });
  const warned = reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external' }, N);
  assert.equal(warned.ok, true);
  assert.match(warned.note!, /排一个复查定时/);
  const id = f.store.createAgentSchedule({ title: '再看', rule: { at: '2026-11-17 10:00' }, prompt: '看一眼' }, null, 'app', N, task.id)!;
  assert.deepEqual(reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external', note: '等苹果' }, N), { ok: true, id: task.id, destination: 'external' });
  assert.equal(f.store.effectiveTaskDestination(task.id, true)?.destination, 'external');
  // The schedule ends: the destination no longer counts.
  f.store.cancelAgentSchedule(id, N + 1000);
  assert.equal(f.store.effectiveTaskDestination(task.id, false), undefined);
});

test('a report from before the switch keeps the old rule: only an unfinished plan is asked', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N + 5000);
  const plain = f.task(), planned = f.task();
  f.report(plain.id, '做了一半。', N + 1000);
  setTaskPlan(f.store.db, planned.id, ['查', '改'], N);
  f.report(planned.id, '查了一半。', N + 1000);
  // No plan: the old rule says done, no ask.
  assert.deepEqual(f.column(plain.id, N + 2000), { column: 'done', reason: 'done' });
  // Unfinished plan: the old ask still runs.
  assert.equal(f.column(planned.id, N + 2000).reason, 'asking');
});

test('a destination stops counting after the owner speaks or a new round starts', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  f.store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${task.id}`);
  f.store.setTaskDestination(task.id, 'done', '做完了', N + 1000);
  assert.equal(f.store.effectiveTaskDestination(task.id, false)?.destination, 'done');
  f.store.sendAgentTask(task.id, '再做一处', N + 2000);
  assert.equal(f.store.effectiveTaskDestination(task.id, false), undefined);
});

// The second review of #1088: the corners it found, one case each.
test('评审: a destination belongs to the turn that said it, not to words the owner queued meanwhile', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  // The owner adds a word while the first turn runs: it waits its turn.
  f.store.sendAgentTask(task.id, '顺便改下标题', N + 1000, { requestId: 'app:mid-turn', text: '顺便改下标题' });
  assert.deepEqual(reportTaskEnd(f.store, `task:${task.id}`, { destination: 'done' }, N + 2000), { ok: true, id: task.id, destination: 'done' });
  assert.equal(f.store.taskDestination(task.id)?.requestId, `task:${task.id}:1`, 'the turn its requests went into');
  assert.equal(f.store.effectiveTaskDestination(task.id, false), undefined, 'the queued word is the next round: it does not inherit done');
});

test('评审: an ask that cannot get into its session stops holding a slot after SLOT_HOLD_MS', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  f.report(task.id, '弄了一半。', N + 1000);
  assert.equal(askHalfway(f.store, f.store.agentTask(task.id)!, N + 62_000), true);
  assert.equal(halfwaySlotsUsed(f.store, N + 62_000 + SLOT_HOLD_MS - 1), 1);
  assert.equal(halfwaySlotsUsed(f.store, N + 62_000 + SLOT_HOLD_MS), 0, 'still queued an hour on: the slot is free for others');
  // And the task itself is the owner's by then: its words could not be delivered.
  assert.deepEqual(f.column(task.id, N + 62_000 + SLOT_HOLD_MS), { column: 'you', reason: 'undelivered' });
});

test('评审: words the other computer took and never answered are the owner\'s, not 进行中 for ever', t => {
  const f = fixture(); t.after(f.close);
  handoffTables(f.store); ensureTaskSteps(f.store);
  const task = f.task('peer:B');
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  f.store.setAgentTaskStatus(task.id, 'running', N); // as forward leaves it
  recordForwarded(f.store.db, task.id, `task:${task.id}:1`, 'env-9', N);
  markForwardedDelivered(f.store.db, ['env-9'], N + 1000);
  assert.deepEqual(f.column(task.id, N + 120_000), { column: 'waiting', reason: 'undelivered' });
  assert.deepEqual(f.column(task.id, N + DELIVERY_WAIT_MS), { column: 'you', reason: 'stuck' });
  // A state snapshot says it runs there: 进行中 by fact.
  markForwardedStarted(f.store.db, task.id, N + 2000);
  assert.deepEqual(f.column(task.id, N + 120_000), { column: 'running', reason: 'running' });
});

test('a report leaves a different forwarded request from the same millisecond queued', t => {
  const f = fixture(); t.after(f.close);
  handoffTables(f.store);
  const task = f.task('peer:B');
  recordForwarded(f.store.db, task.id, 'first', 'env-1', N);
  recordForwarded(f.store.db, task.id, 'second', 'env-2', N);
  markForwardedAnswered(f.store.db, task.id, ['first'], N + 1);
  assert.equal(forwardedRow(f.store.db, task.id, 'first')?.answeredAt, N + 1);
  assert.equal(forwardedRow(f.store.db, task.id, 'second')?.answeredAt, null);
});

test('评审: asked, and the turn ended with nothing said: the owner\'s after QUIET_STUCK_MS, not quietly done', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  f.report(task.id, '弄了一半。', N + 1000);
  assert.equal(askHalfway(f.store, f.store.agentTask(task.id)!, N + 62_000), true);
  // The ask went into a turn that ended with [静默]: answered, no new report.
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=? AND status='queued'").run(`task:${task.id}`);
  f.store.setAgentTaskStatus(task.id, 'idle', N + 70_000);
  assert.deepEqual(f.column(task.id, N + 80_000), { column: 'waiting', reason: 'asking' });
  assert.deepEqual(f.column(task.id, N + 62_000 + QUIET_STUCK_MS), { column: 'you', reason: 'halfway' });
  assert.equal(isSettled(settledView(f.store, f.store.agentTask(task.id)!, N + 62_000 + QUIET_STUCK_MS).facts), false);
});

test('评审: a note answered with nothing to say leaves a done task settled', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  f.store.setTaskDestination(task.id, 'done', '', N + 500);
  f.report(task.id, '做完了。', N + 1000);
  assert.equal(isSettled(settledView(f.store, f.store.agentTask(task.id)!, N + 2000).facts), true);
  // A child's note wakes it; it has nothing to add and reports nothing.
  f.store.sendAgentTask(task.id, '任务 #9 停下了，没有在跑的东西。', N + 3000);
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=? AND status='queued'").run(`task:${task.id}`);
  f.store.setAgentTaskStatus(task.id, 'idle', N + 4000);
  assert.equal(f.store.effectiveTaskDestination(task.id, false), undefined, 'what it reported is stale');
  assert.equal(isSettled(settledView(f.store, f.store.agentTask(task.id)!, N + 5000).facts), true, 'judged as before, by its report and plan');
  assert.equal(f.column(task.id, N + 5000).column, 'done');
});

test('评审: an external reported with a question in the report does not hide the question', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  f.store.createAgentSchedule({ title: '再看', rule: { at: '2026-11-17 10:00' }, prompt: '看一眼' }, null, 'app', N, task.id);
  assert.equal(reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external' }, N + 500).ok, true);
  f.report(task.id, '排了明早再看。\n\n问你：\n- 要不要同时发邮件催一下？', N + 1000);
  assert.deepEqual(f.column(task.id, N + 2000), { column: 'you', reason: 'decide' });
});

test('评审: the checkup reads a database it cannot write, with none of the new tables, without failing', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  f.report(task.id, '做完了。', N + 1000);
  for (const name of ['agent_task_destinations', 'agent_task_columns_switch', 'computer_forwarded']) f.store.db.exec(`DROP TABLE IF EXISTS ${name}`);
  const db = new DatabaseSync(join(f.home, 'heya.db'), { readOnly: true });
  try {
    const row = openTaskColumns(db, N + 2000).find(item => item.id === task.id)!;
    assert.deepEqual(row.result, { column: 'done', reason: 'done' }, 'no switch time yet: every report is from before it');
  } finally { db.close(); }
});


test('external holds with background work, expires without it, and ignores services', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  const session = f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'task', cwd: f.home, tokenHash: 'a'.repeat(64) }, N);
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  assert.equal(reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external' }, N + 500).ok, true);
  f.report(task.id, '验证单在后台跑。', N + 1000);
  const background = [{ id: 'job', kind: 'command', label: 'aiw review', startedAt: N }];
  f.store.db.prepare('UPDATE agent_sessions SET background=? WHERE id=?').run(JSON.stringify(background), session.id);
  assert.equal(f.column(task.id, N + 2000).column, 'running');
  assert.equal(openTaskColumns(f.store.db, N + 2000).find(row => row.id === task.id)?.result.column, 'running');
  assert.equal(settledView(f.store, f.store.agentTask(task.id)!, N + 2000).facts.destination, 'external');
  f.store.db.prepare('UPDATE agent_sessions SET background=? WHERE id=?').run('[]', session.id);
  assert.equal(settledView(f.store, f.store.agentTask(task.id)!, N + 3000).facts.destination, undefined);
  f.store.db.prepare('UPDATE agent_sessions SET background=? WHERE id=?').run(JSON.stringify(background.map(item => ({ ...item, service: true }))), session.id);
  assert.equal(settledView(f.store, f.store.agentTask(task.id)!, N + 4000).facts.destination, undefined);
});


test('peer external follows remote background and expires when it finishes', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  handoffTables(f.store); ensureTaskSteps(f.store);
  const task = f.task('peer:B');
  f.store.db.prepare("INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,'B',1,?)").run(task.id, N);
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external' }, N + 500);
  f.report(task.id, '远端验证在跑。', N + 1000);
  saveTaskStep(f.store, task.id, 'B', 1, null, [{ kind: 'agent', label: 'review', startedAt: N }], N + 1500, false);
  assert.equal(settledView(f.store, f.store.agentTask(task.id)!, N + 2000).facts.destination, 'external');
  assert.equal(f.column(task.id, N + 2000).column, 'running');
  assert.equal(openTaskColumns(f.store.db, N + 2000).find(row => row.id === task.id)?.result.column, 'running');
  saveTaskStep(f.store, task.id, 'B', 1, null, [], N + 2500, false);
  assert.equal(settledView(f.store, f.store.agentTask(task.id)!, N + 3000).facts.destination, undefined);
  assert.notEqual(openTaskColumns(f.store.db, N + 3000).find(row => row.id === task.id)?.result.column, 'running');
});

test('Codex external needs a schedule while Claude may register background at Stop', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  for (const kind of ['codex', 'claude'] as const) {
    const task = f.task();
    f.store.createAgentSession({ logical: `task:${task.id}`, kind, agentName: kind, cwd: f.home, tokenHash: (kind === 'codex' ? 'b' : 'c').repeat(64) }, N);
    const result = reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external' }, N + 500);
    if (kind === 'codex') assert.deepEqual(result, { ok: false, error: 'external-no-schedule' });
    else { assert.equal(result.ok, true); assert.match(result.note!, /排一个复查定时/); }

  }
});

test('read-only columns tolerate missing computer_away', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  handoffTables(f.store); ensureTaskSteps(f.store);
  f.store.db.exec('DROP TABLE computer_away');
  f.task('peer:B');
  const db = new DatabaseSync(join(f.home, 'heya.db'), { readOnly: true });
  try { assert.doesNotThrow(() => openTaskColumns(db, N + 2000)); } finally { db.close(); }
});

test('quiet peers have no background in columns or settled', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  handoffTables(f.store); ensureTaskSteps(f.store);
  const task = f.task('peer:B');
  f.store.db.prepare("INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,'B',1,?)").run(task.id, N);
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  reportTaskEnd(f.store, `task:${task.id}`, { destination: 'external' }, N + 500);
  f.report(task.id, '远端验证在跑。', N + 1000);
  saveTaskStep(f.store, task.id, 'B', 1, null, [{ kind: 'agent', label: 'review', startedAt: N }], N + 1500, false);
  const row = f.store.agentTask(task.id)!, shown = taskPresentation(f.store, row, N + 2000);
  bindBackgroundComputers(f.store.db, () => [{ id: 'B', name: 'B', mode: 'peer' }]);
  const column = columnOf(f.store, row, shown, false, new Set(), N + 2000, {}, true);
  assert.deepEqual(column, { column: 'waiting', reason: 'asking' });
  assert.deepEqual(openTaskColumns(f.store.db, N + 2000).find(item => item.id === task.id)?.result, column);
  const facts = settledView(f.store, row, N + 2000).facts;
  assert.equal(facts.destination, undefined);
  assert.equal(facts.work, false);
});

for (const scenario of [
  { name: 'do 无事项有后台活归进行中', destination: 'do', body: '执行方在改，无需老板动手。', work: true, card: false, column: 'running' },
  { name: 'do 无事项无后台活归做完且标注、不追问', destination: 'do', body: '已经检查完。', work: false, card: false, column: 'done' },
  { name: 'ask 有要你定照旧需要你', destination: 'ask', body: '要你定：采用方案一吗？', work: false, card: false, column: 'you' },
  { name: 'do 有要你做照旧需要你', destination: 'do', body: '要你做：扫码登录。', work: false, card: false, column: 'you' },
  { name: 'do 无事项但待批卡照旧需要你', destination: 'do', body: '等待审批。', work: false, card: true, column: 'you' },
] as const) test(`${scenario.name}`, t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const task = f.task();
  const session = f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'task', cwd: f.home, tokenHash: 'b'.repeat(64) }, N);
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  setTaskDestination(f.store.db, task.id, scenario.destination, '', N + 500);
  f.report(task.id, scenario.body, N + 1000);
  if (scenario.work) f.store.db.prepare('UPDATE agent_sessions SET background=? WHERE id=?').run(
    JSON.stringify([{ id: 'job', kind: 'command', label: '执行方', startedAt: N }]), session.id);
  if (scenario.card) f.store.createApproval(`agent:${session.id}:tool`, 'Bash', {}, 'app', N + 1000000, N);
  const row = f.store.agentTask(task.id)!;
  const card = f.store.hasPendingAgentDecisions(N + 2000, `task:${task.id}`);
  const shown = taskPresentation(f.store, row, N + 2000, card);
  assert.equal(columnOf(f.store, row, shown, card, new Set(), N + 2000).column, scenario.column);
  assert.equal(openTaskColumns(f.store.db, N + 2000).find(r => r.id === task.id)?.result.column, scenario.column);
  assert.equal(askHalfway(f.store, row, N + 62000), false);
  if (!scenario.card && !scenario.body.includes('：')) {
    assert.equal(settledView(f.store, row, N + 2000).facts.destination, scenario.work ? 'external' : 'done');
    assert.ok(taskTimeline(f.store, task.id).some(entry => String(entry.text).includes('报了要你做但没写要做什么')));
    // A downgraded done carries its warning; nothing closes the task on it any more.
    const reportId = f.store.latestAppTaskReport(task.id)!;
    assert.equal(effectiveDestination(f.store.db, task.id,
      reportSignals(f.store.db, task.id, reportId, f.store.agentRequest(reportId)!.content, false, N + 1000))?.unbacked, true);
  }
});


test('handoff-only text supplies a do item until the button is pressed', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  for (const destination of [undefined, 'ask', 'do'] as const) {
    const task = f.task();
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
    if (destination) setTaskDestination(f.store.db, task.id, destination, '', N + 500);
    f.report(task.id, '交给 heya：\n```\nheya deploy web\n```', N + 1000);
    const reportId = f.store.latestAppTaskReport(task.id)!;
    const details = taskDetail(f.store, task.id, undefined, N + 2000) as { task: { activity?: { why?: string; reason?: string } } };
    assert.equal(f.column(task.id, N + 2000).column, destination === 'ask' ? 'done' : 'you');
    if (destination !== 'ask') {
      assert.equal(details?.task.activity?.reason, 'do');
      assert.match(details?.task.activity?.why ?? '', /交给 Heya/);
      assert.equal(settledView(f.store, f.store.agentTask(task.id)!, N + 2000).facts.destination, 'do');
    }
    const sent = `handoff-${task.id}`;
    rememberHandoff(f.store.db, `report:${reportId}`, sent);
    f.store.enqueueAgentRequest({ requestId: sent, logical: 'main', destination: 'app', replyTo: 'handoff', content: 'heya deploy web' }, N + 2100);
    assert.notEqual(f.column(task.id, N + 2200).column, 'you');
    assert.match(String(taskTimeline(f.store, task.id).find(e => e.kind === 'report')!.text), /Heya 已收到/);
  }
});

test('task details carry a concrete item from the declaration or the current report', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  const scenarios: { destination?: 'ask' | 'do'; item?: string; report: string; why?: string; reason?: string }[] = [
    { destination: 'do', report: '要你做：扫码\n确认本机登录。\n\n要你做：第二件事', why: '扫码 确认本机登录。', reason: 'do' },
    { destination: 'ask', report: '要你定：用哪个邮箱？', why: '用哪个邮箱？', reason: 'decide' },
    { destination: 'do', item: '授权本机', report: '要你做：扫码', why: '授权本机', reason: 'do' },
    { report: '问你：\n\n选择哪一项？', why: '选择哪一项？', reason: 'decide' },
    { report: '要你做：' + '字'.repeat(121), why: '字'.repeat(119) + '…', reason: 'do' },
    { destination: 'do', report: '要你做：\n\n收工' },
    { destination: 'ask', report: '要你做：扫码' },
  ];
  for (const { destination, item, report, why, reason } of scenarios) {
    const task = f.task();
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
    if (destination) setTaskDestination(f.store.db, task.id, destination, '', N + 500, undefined, item);
    f.report(task.id, report, N + 1000);
    const details = taskDetail(f.store, task.id, undefined, N + 2000) as { task: { activity?: { why?: string; reason?: string } } };
    assert.equal(f.column(task.id, N + 2000).column, why ? 'you' : 'done');
    assert.equal(details?.task.activity?.why, why);
    assert.equal(details?.task.activity?.reason, reason);
  }
});

test('legacy ask/do stays effective before a report arrives', t => {
  const f = fixture(); t.after(f.close);
  for (const destination of ['ask', 'do'] as const) {
    const task = f.task();
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
    setTaskDestination(f.store.db, task.id, destination, '', N + 500);
    const view = settledView(f.store, f.store.agentTask(task.id)!, N + 2000);
    assert.equal(view.reportAt, undefined);
    assert.equal(view.facts.destination, destination);
    assert.equal(isSettled(view.facts), false);
  }
});

test('an empty legacy declaration cannot borrow an item from an older report', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  f.report(task.id, '要你做：用手机扫码。', N + 1000);
  setTaskDestination(f.store.db, task.id, 'do', '', N + 2000);
  assert.deepEqual(f.column(task.id, N + 3000), { column: 'done', reason: 'done' });
});

test('checkbox and quote prefixes recognize owner protocols only at line start', () => {
  for (const prefix of ['- [ ] ', '- [x] ', '> ']) {
    assert.equal(ownerMustDo(prefix + '要你做：扫码'), true);
    assert.equal(asksDecide(prefix + '要你定：方案一？'), true);
    assert.equal(asksQuestion(prefix + '问你：方案一？'), true);
  }
  assert.equal(ownerMustDo('已经做好，要你做：扫码'), false);
  assert.equal(asksQuestion('Needs you: scan'), false);
});

test('empty reports show localized timeline warnings without polluting highlights', t => {
  const f = fixture(); t.after(f.close); t.after(() => setLang('zh-Hans'));
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  setTaskDestination(f.store.db, task.id, 'do', '', N + 500);
  f.report(task.id, '收工', N + 1000);
  const request = f.store.agentRequest(f.store.latestAppTaskReport(task.id)!)!;
  for (const language of ['zh-Hans', 'en'] as const) {
    setLang(language);
    const text = String(taskTimeline(f.store, task.id).find(e => e.kind === 'report')!.text);
    assert.equal(text, language === 'en' ? 'Reported that you need to act, but did not say what to do' : '报了要你做但没写要做什么');
    assert.equal(reportEntryText(f.store, task.id, request), '');
  }
});

for (const destination of ['ask', 'do'] as const) test(`structured ${destination} requires an owner action and survives free-form reports`, t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  for (const body of ['已经做好，要你做：扫码', 'Needs you: scan', '| action | scan |']) {
    const task = f.task();
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
    assert.equal(reportTaskEnd(f.store, `task:${task.id}`, { destination }, N + 500).ok, true);
    assert.equal(reportTaskEnd(f.store, `task:${task.id}`, { destination, note: '已汇报', item: '在手机上扫码登录 magpie' }, N + 500).ok, true);
    f.report(task.id, body, N + 1000);
    assert.equal(f.column(task.id, N + 2000).column, 'you');
    assert.equal(openTaskColumns(f.store.db, N + 2000).find(r => r.id === task.id)?.result.column, 'you');
    const row = f.store.agentTask(task.id)!;
    assert.equal(taskPresentation(f.store, row, N + 2000).destinationItem, '在手机上扫码登录 magpie');
    assert.ok(taskTimeline(f.store, task.id).some(e => String(e.text).includes('：在手机上扫码登录 magpie')));
    assert.equal(settledView(f.store, row, N + 2000).facts.destination, destination);
    assert.equal(isSettled(settledView(f.store, row, N + 10 * 60_000 + 3000).facts), false);
  }
});

test('#1383 approval-only items distinguish card approval from real owner actions', () => {
  for (const item of ['在审批卡上批准合入', '在两张审批卡上批准合入', '批准推送…审批卡',
    '在需要你里批准推送卡', '去“需要你”里批掉 #1047 的那两张评审卡', '请批卡', '等你批审批卡', '请批准这张卡', '点合入卡上的同意'])
    assert.equal(cardApprovalOnly(item), true, item);
  for (const item of ['选 A/B', '发截图', '扫码登录', '查看审批卡', '决定是否批准合入卡', '批准推送卡后发截图',
    '批准印制贺卡', '批准推送', '批准审批卡并重启服务'])
    assert.equal(cardApprovalOnly(item), false, item);
});

const approvalCases: [string, boolean][] = [
  ['批准合入卡还是先放着？', false],
  ['批准审批卡？', false],
  ['批准审批卡还是批准推送卡', false],
  ['批准审批卡后合入', false],
  ['批准审批卡并通过 CI', false],
  ['批准审批卡并把发票寄出', false],
  ['#1047 派出评审后会弹出两张审批卡，请到「需要你」里把这两张都批了，再寄出发票。', false],
  ['看完审批卡里的 diff 再决定批不批', false],
  ['先看审批卡上的命令有没有问题再批', false],
  ['审批卡里命令是 rm -rf，确认后再批', false],
  ['去审批卡上拒绝这次推送', false],
  ['在审批卡上拒绝', false],
  ['批准合入卡前先在手机上试一下', false],
  ['批准权限卡，并把 token 贴给我', false],
  ['批准推送卡，然后告诉我 CI 结果', false],
  ['批准合入卡，顺便看下截图对不对', false],
  ['批准部署卡后去 App Store 后台点提交审核', false],
  ['批准推送卡后在 Mac 上重启 Heya', false],
  ['批准审批卡；另外需要你决定用方案甲还是方案乙', false],
  ['批卡前请先确认生产库已备份', false],
  ['给 #12 的审批卡批准，再把 iPhone 连上电脑', false],
  ['批准这张卡，再帮我重启路由器', false],
  ['在审批卡上批准合入，另外请把发票寄出', false],
  ['把会员卡批下来', false],
  ['批准信用卡申请', false],
  ['审批报销卡', false],
  ['去银行把卡的额度批下来', false],

  ['在审批卡上批准合入', true],
  ['去需要你批一下卡', true],
  ['把那两张卡批了', true],
  ['审批卡点同意', true],
  ['点一下审批卡上的批准', true],
  ['批准 #1481 的合入请求（见审批卡）', true],
  ['在「需要你」里通过两张推送卡', true],
  ['同意审批卡', true],
  ['审批卡等你批', true],
  ['请在卡片上点批准', true],
  ['批两张卡', true],
  ['approve the merge card', true],
  ['批准 #1481 的合入卡和 #1476 的推送卡', true],
  ['批准推送卡和合入卡', true],
  ['请到 Mac 上的「需要你」里批准合入卡', true],
  ['需要你栏的审批卡：批准', true],
  ['在需要你里把 #1469 派出评审后弹出的两张审批卡都批准掉，批完会自动继续合入并推送，不需要你做别的', true],
  ['批准推送卡和合入卡，再发截图', false],
  ['请到 Mac 上的「需要你」里批准合入卡，然后重启服务', false],
  ['在需要你里把 #1469 派出评审后弹出的两张审批卡都批准掉，批完请继续合入并推送', false],
];

test('#1383 review probes preserve owner items in reports and task end', t => {
  const f = fixture(); t.after(f.close);
  setColumnsSwitchedAt(f.store.db, N - 1);
  for (const [item, only] of approvalCases) {
    assert.equal(cardApprovalOnly(item), only, item);
    if (only) continue;
    const task = f.task();
    const question = item.includes('先放着');
    const destination = question ? 'ask' : 'do';
    const reason = question ? 'decide' : 'do';
    f.report(task.id, `${question ? '问你' : '要你做'}：${item}`, N + 1000);
    assert.deepEqual(f.column(task.id, N + 2000), { column: 'you', reason }, item);
    assert.equal(reportTaskEnd(f.store, `task:${task.id}`, { destination, item }, N + 2000).ok, true, item);
    assert.deepEqual(f.column(task.id, N + 2001), { column: 'you', reason }, item);
  }
});

test('#1383 task end CLI refuses approval-only ask and do before writing a destination', async t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  const logical = `task:${task.id}`;
  const listener = await listenHookSocket(f.home, () => {}, async request =>
    reportTaskEnd(f.store, logical, request.payload, N + 500));
  t.after(() => listener.close());
  const run = promisify(execFile);
  const env = { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: 'offline-test-token' };
  for (const destination of ['ask', 'do']) {
    await assert.rejects(run(process.execPath, ['src/cli.ts', 'task', 'end', destination, '--item', '请批准推送卡'], { env, timeout: 10000 }),
      /审批卡会自己出现在「需要你」。当前没有待批卡，请改报 done/);
    assert.equal(taskDestinationRow(f.store.db, task.id), undefined);
  }
  const mixed = '批准推送卡后在 Mac 上重启 Heya';
  const result = await run(process.execPath, ['src/cli.ts', 'task', 'end', 'do', '--item', mixed], { env, timeout: 10000 });
  assert.ok(result.stdout.includes(mixed));
  assert.equal(taskDestinationRow(f.store.db, task.id)?.item, mixed);
});

test('task end CLI requires --item for ask/do and prints the self-check', async t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  const listener = await listenHookSocket(f.home, () => {}, async request =>
    reportTaskEnd(f.store, `task:${task.id}`, request.payload, N + 500));
  t.after(() => listener.close());
  const run = promisify(execFile);
  const env = { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: 'offline-test-token' };
  for (const destination of ['ask', 'do']) {
    const result = await run(process.execPath, ['src/cli.ts', 'task', 'end', destination, '--item', '在手机上扫码登录 magpie'], { env, timeout: 10000 });
    assert.ok(result.stdout.includes(`这单会放进需要你，用户要${destination === 'do' ? '做' : '定'}的是：在手机上扫码登录 magpie。`));
    assert.ok(result.stdout.includes('改报 external 或 done。'));
    assert.ok(!result.stdout.includes(env.HEYA_AGENT_TOKEN));
    assert.ok(!result.stderr.includes(env.HEYA_AGENT_TOKEN));
    const equalFlag = await run(process.execPath, ['src/cli.ts', 'task', 'end', destination, '--item=等号事项'], { env, timeout: 10000 });
    assert.ok(equalFlag.stdout.includes('等号事项'));
    await assert.rejects(run(process.execPath, ['src/cli.ts', 'task', 'end', destination, '已汇报'], { env, timeout: 10000 }),
      /必须带 --item.*用户本人必须做或决定/);
  }
});

test('legacy do note is not an owner item', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  assert.equal(reportTaskEnd(f.store, `task:${task.id}`, { destination: 'do', note: '已派执行座位在改，无需老板动手' }, N + 500).ok, true);
  f.report(task.id, '已经汇报。收工', N + 1000);
  assert.equal(f.column(task.id, N + 2000).column, 'done');
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, N + 2000).destinationItem, undefined);
});

test('destination item migration keeps legacy notes unbacked', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE agent_requests (requestId TEXT,logical TEXT); CREATE TABLE agent_task_destinations (taskId INTEGER PRIMARY KEY,destination TEXT,note TEXT,round INTEGER,requestId TEXT,at INTEGER); INSERT INTO agent_task_destinations VALUES (1,'do','已汇报',0,NULL,1)");
    assert.equal(taskDestinationRow(db, 1)?.item, '');
    assert.equal(taskDestinationRow(db, 1)?.note, '已汇报');
    setTaskDestination(db, 1, 'ask', '', 2, 0, '选 A 还是 B');
    assert.equal(taskDestinationRow(db, 1)?.item, '选 A 还是 B');
  } finally { db.close(); }
});

test('child structured ask tells its parent the owner decision instead of done', t => {
  const f = fixture(); t.after(f.close);
  const parent = f.task();
  const child = f.store.createAgentTask({ title: '子任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app', parent: parent.id }, () => '开始', N);
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${child.id}`);
  reportTaskEnd(f.store, `task:${child.id}`, { destination: 'ask', item: '选 A 还是 B' }, N + 500);
  f.report(child.id, 'Finished. 收工', N + 1000);
  const notice = f.store.queuedAgentRequests(`task:${parent.id}`).at(-1)!.content;
  assert.ok(notice.includes('要你定：选 A 还是 B'));
  assert.ok(notice.includes('停下来等答复'));
});

test('destination timeline localizes items, omits duplicate lines and redacts old stored items', t => {
  const f = fixture(); t.after(f.close); t.after(() => setLang('zh-Hans'));
  for (const [language, line] of [['zh-Hans', '要你做：扫码'], ['en', 'Your action: 扫码']] as const) {
    setLang(language);
    const task = f.task();
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
    reportTaskEnd(f.store, `task:${task.id}`, { destination: 'do', item: '扫码' }, N + 500);
    f.report(task.id, line, N + 1000);
    const report = taskTimeline(f.store, task.id).find(e => e.kind === 'report')!;
    assert.equal(String(report.text).split(line).length - 1, 1);
  }
  const task = f.task(), secret = 'fake-destination-secret-251';
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${task.id}`);
  reportTaskEnd(f.store, `task:${task.id}`, { destination: 'ask', item: secret }, N + 500);
  f.report(task.id, 'Finished', N + 1000);
  rememberSecret(secret); // A secret discovered after the row was written is still removed on output.
  const shown = taskPresentation(f.store, f.store.agentTask(task.id)!, N + 2000);
  assert.equal(shown.destinationItem, '***');
  assert.ok(!JSON.stringify(shown).includes(secret));
  assert.ok(!JSON.stringify(taskTimeline(f.store, task.id)).includes(secret));
});

test('peer destinations count Unicode characters and old peers do not supply an item', t => {
  const f = fixture(); t.after(f.close);
  handoffTables(f.store);
  const task = f.task();
  const envelope = { id: 'peer-item', task: task.id, epoch: 0, kind: 'report', from: 'B', done: [`task:${task.id}:1`],
    destination: { value: 'do', note: '😀'.repeat(1001), item: '😀'.repeat(1001) } };
  answerReportedRequests(f.store, task.id, envelope, N + 500);
  assert.equal(f.store.taskDestination(task.id)?.item, '😀'.repeat(1000));
  assert.equal(f.store.taskDestination(task.id)?.note, '😀'.repeat(1000));
  answerReportedRequests(f.store, task.id, { ...envelope, destination: { value: 'do', note: '已汇报' } }, N + 600);
  assert.equal(f.store.taskDestination(task.id)?.item, '');
  f.report(task.id, '收工', N + 1000);
  assert.equal(f.column(task.id, N + 2000).column, 'done');
});

test('destination migration retries after a savepoint rollback', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE agent_requests (requestId TEXT,logical TEXT); CREATE TABLE agent_task_destinations (taskId INTEGER PRIMARY KEY,destination TEXT,note TEXT,round INTEGER,requestId TEXT,at INTEGER)");
    db.exec('SAVEPOINT s');
    taskDestinationRow(db, 1);
    db.exec('ROLLBACK TO s; RELEASE s');
    setTaskDestination(db, 1, 'do', '', N, 0, '扫码');
    assert.equal(taskDestinationRow(db, 1)?.item, '扫码');
  } finally { db.close(); }
});

test('task end CLI rejects invalid item flags before contacting daemon', async () => {
  const run = promisify(execFile);
  for (const [args, message] of [
    [['ask', '--item', ''], '事项不能为空'],
    [['ask', '--item='], '事项不能为空'],
    [['done', '--item', '扫码'], '--item 只用于 ask/do'],
    [['external', '--item=扫码'], '--item 只用于 ask/do'],
    [['ask', '--item', '字'.repeat(1001)], '事项最多 1000 字'],
    [['ask', '--item=扫码', '--item', '登录'], 'heya task end ask|do --item <事项>'],
  ] as const) {
    await assert.rejects(run(process.execPath, ['src/cli.ts', 'task', 'end', ...args], {
      env: { ...process.env, HEYA_HOME: '/tmp/heya-no-daemon-1205', HEYA_AGENT_TOKEN: 'offline-test-token' }, timeout: 10000,
    }), (error: { stderr?: string }) => !!error.stderr?.includes(message));
  }
});

test('parent owner item lines are localized and not repeated', t => {
  const f = fixture(); t.after(f.close); t.after(() => setLang('zh-Hans'));
  for (const [language, destination, line] of [
    ['en', 'ask', 'Your decision: 选 A'],
    ['en', 'do', 'Your action: 扫码'],
    ['zh-Hans', 'ask', '要你定：选 A'],
    ['zh-Hans', 'do', '要你做：扫码'],
  ] as const) for (const included of [false, true]) {
    setLang(language);
    const parent = f.task();
    const child = f.store.createAgentTask({ title: '子任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app', parent: parent.id }, () => '开始', N);
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(`task:${child.id}`);
    reportTaskEnd(f.store, `task:${child.id}`, { destination, item: destination === 'ask' ? '选 A' : '扫码' }, N + 500);
    f.report(child.id, included ? line + '\n收工' : 'Finished. 收工', N + 1000);
    const notice = f.store.queuedAgentRequests(`task:${parent.id}`).at(-1)!.content;
    assert.equal(notice.split(line).length - 1, 1, notice);
  }
});


test('external warning reflects recorded local work and ignores services', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task(), logical = `task:${task.id}`;
  const session = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'task', cwd: f.home, tokenHash: 'd'.repeat(64) }, N);
  for (const service of [true, false]) {
    f.store.db.prepare('UPDATE agent_sessions SET background=? WHERE id=?').run(JSON.stringify([{ id: 'job', kind: 'command', label: 'review', startedAt: N, service }]), session.id);
    const result = reportTaskEnd(f.store, logical, { destination: 'external' }, N + 500);
    assert.equal(result.ok, true);
    assert.equal(result.note !== undefined, service);
  }
  assert.match(halfwayQuestion(), /等别的任务接手或等人回话这类没有待批卡和后台活的，排复查定时，或自己这部分做完就报 done/);
  assert.match(taskRules('report', 'heya')!, /没有待批卡和后台活（如等接手或回话）先排复查定时，或自己做完就报 done/);
});

test('halfway explains invalid current external, but keeps the old question for a stale round', t => {
  for (const { stale, note } of [
    { stale: false, note: '停在交接，等 #1154 接着做' },
    { stale: false, note: '' },
    { stale: false, note: '   \t ' },
    { stale: true, note: '停在交接，等 #1154 接着做' },
  ]) {
    const f = fixture(); t.after(f.close);
    setColumnsSwitchedAt(f.store.db, N - 1);
    const task = f.task(), logical = `task:${task.id}`;
    f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=?").run(logical);
    reportTaskEnd(f.store, logical, { destination: 'external', note }, N + 500);
    f.report(task.id, '停在交接。', N + 1000);
    if (stale) {
      f.store.sendAgentTask(task.id, '继续', N + 1500);
      f.report(task.id, '还没进展。', N + 2000);
    }
    assert.equal(askHalfway(f.store, f.store.agentTask(task.id)!, N + 63_000), true);
    const question = f.store.queuedAgentRequests(logical).at(-1)!.content;
    if (stale) assert.ok(question.includes(halfwayQuestion()));
    else {
      if (note.trim()) assert.match(question, /你报了 external「停在交接，等 #1154 接着做」，但没有待批卡、定时或后台活，这条不算数/);
      else {
        assert.match(question, /你报了 external，但没有待批卡、定时或后台活，这条不算数/);
        assert.ok(!question.includes('external「'));
      }
      assert.match(question, /排一个复查定时/);
      assert.match(question, /改报 done 并写明交给了谁/);
    }
  }
});

test('CLI prints the successful external warning in plain text', async t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  const listener = await listenHookSocket(f.home, () => {}, async request => reportTaskEnd(f.store, `task:${task.id}`, request.payload, N + 500));
  t.after(() => listener.close());
  const result = await promisify(execFile)(process.execPath, ['src/cli.ts', 'task', 'end', 'external', '等别人'], {
    env: { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: 'offline-test-token' }, timeout: 10000,
  });
  const lines = result.stdout.trim().split('\n');
  assert.deepEqual(JSON.parse(lines[0]!), { id: task.id, destination: 'external' });
  assert.equal(lines.length, 2);
  assert.ok(lines[1]!.startsWith('如果本轮刚派了执行方或后台命令，可以忽略这条。'));
  assert.ok(lines[1]!.includes('排一个复查定时'));
  assert.equal(result.stdout.split('external 会被当作没报去向').length - 1, 1);
});

test('recognizes a legacy report and drops it after newer owner words', t => {
  const f = fixture(); t.after(f.close);
  const task = f.task();
  setColumnsSwitchedAt(f.store.db, N + 2000);
  f.report(task.id, '要你做：填写表格。', N + 1000);
  const project = (at: number) => {
    const row = f.store.agentTask(task.id)!;
    return ownWaitReason(f.store, row, [], factsOf(f.store, row, taskPresentation(f.store, row, at), false, new Set(), at), '本机');
  };
  assert.deepEqual(project(N + 3000), { kind: 'do' });
  f.store.sendAgentTask(task.id, '已经填好了', N + 4000);
  assert.equal(project(N + 5000), undefined);
});
