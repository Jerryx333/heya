import { LEDGER_ERRORS } from '../src/cli-text.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { taskReportId } from '../src/store/agent-tasks.ts';
import { deliverAgentSchedules, parseScheduleAdd, scheduleArgs, scheduleDigest, scheduleList } from '../src/agent/schedules.ts';
import { recordWatchResult, watchResult, resumeWatch, watchTick } from '../src/store/schedule-watch.ts';
import { pushScheduleWatches } from '../src/channels/app/schedule-watch.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { SseHub } from '../src/channels/app/sse.ts';
import { highlightsView } from '../src/channels/app/highlights.ts';
import { recordForwarded } from '../src/computers/forwarded.ts';
import { answerReportedRequests } from '../src/computers/handoff-delivery.ts';
import { runLedger, scheduleOp } from '../src/agent/hook-ledger.ts';
import { ledgerForTask, resendLedger, RESEND_MS, CAUSE_MS, type LedgerCall, type LedgerAnswer, type LedgerOp } from '../src/computers/ledger.ts';
import type { Envelope } from '../src/computers/outbox.ts';
const NOW = Date.parse('2026-11-19T02:00Z'), DAY = 86_400_000, ZONE = 'Asia/Jakarta';
const payload = { title: '等发布', prompt: '查公告', daily: '09:00', until: '正式发布' };
function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-watch-')), path = join(home, 'heya.db');
  let store = new Store(path);
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const add = (task: number | null = null, watch = true, days = 30) => store.createAgentSchedule({ title: '等发布', prompt: '查公告', rule: { daily: '09:00' }, ...(watch ? { until: '正式发布', days } : {}) }, '请盯一下', 'app', NOW, task)!;
  const task = () => store.createAgentTask({ title: '盯公告', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', NOW).id;
  const run = (id: number, now = NOW) => {
    deliverAgentSchedules(store, ZONE, new Date(now));
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(now));
    const request = `later:${id}:${date}`;
    store.prepare("UPDATE agent_requests SET status='sent',batchId=? WHERE requestId=?").run(request, request);
    return request;
  };
  return { get store() { return store; }, add, task, run, reopen() { store.close(); store = new Store(path); store.setEventOutlets({ ownerUserId: 'owner' }); } };
}
test('watch 参数校验及审批摘要绑定', () => {
  const value = parseScheduleAdd(payload, ZONE, NOW); assert.ok(!('error' in value)); assert.equal(value.days, 30);
  for (const until of ['', ' ', '字'.repeat(1001), '两\n行']) assert.deepEqual(parseScheduleAdd({ ...payload, until }, ZONE, NOW), { error: 'until' });
  for (const days of ['0', '91', '-1', '1.5', 'NaN', '', 30]) assert.deepEqual(parseScheduleAdd({ ...payload, days }, ZONE, NOW), { error: 'days' });
  for (const days of ['1', '90']) assert.ok(!('error' in parseScheduleAdd({ ...payload, days }, ZONE, NOW)));
  assert.deepEqual(parseScheduleAdd({ ...payload, until: undefined, days: '30' }, ZONE, NOW), { error: 'days' });
  assert.deepEqual(scheduleArgs(['result', 'later:1:2026-11-19', 'found', '原文摘录：正式发布']), { action: 'result', run: 'later:1:2026-11-19', result: 'found', evidence: '原文摘录：正式发布' });
  assert.equal(scheduleArgs(['result', 'later:1', 'found', '链接']), undefined);
  const args = scheduleArgs(['add', '--title', 'x', '--daily', '09:00', '--until', '发布', '--days', '90', '查一下']);
  assert.equal(args?.until, '发布'); assert.equal(args?.days, '90');
  assert.notEqual(scheduleDigest(value), scheduleDigest({ ...value, until: '另一个条件' }));
  assert.notEqual(scheduleDigest(value), scheduleDigest({ ...value, days: 90 }));
});
for (const result of ['unchanged', 'changed', 'found', 'missing'] as const) test(`watch ${result}：手机、汇总、记录、停止及重启去重`, async t => {
  const f = setup(t), task = f.task(), id = f.add(task), run = f.run(id);
  const sent: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(''); });
  const config = { source: 'heya' as const, recipients: ['test-recipient'], url: 'https://example.test/events' };
  const evidence = result === 'found' ? '原文摘录：已正式发布' : '问你：有问题：这是本次回报';
  if (result !== 'missing') assert.deepEqual(recordWatchResult(f.store, `task:${task}`, { run, result, evidence }), { ok: true });
  f.store.reportAgentTask('source:1', [run], task, evidence, 'answered', NOW + 1000);
  assert.equal(watchResult(f.store.db, run)?.result, result === 'missing' ? 'changed' : result);
  assert.equal(f.store.appDigestReports(NOW, NOW + 2000).length, result === 'unchanged' ? 0 : 1);
  assert.equal(f.store.agentSchedules()[0].doneAt !== null, result === 'found');
  assert.ok(f.store.agentRequest(taskReportId('source:1'))?.content.includes(evidence));
  if (result === 'unchanged') {
    const view = highlightsView(f.store, { now: NOW + 2000, timezone: ZONE, cards: [], live: [] });
    assert.equal(view.records.length, 1); assert.equal(view.pending.alerts.length, 0);
  }
  pushScheduleWatches(f.store, config, false, () => {}, NOW + 2000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, result === 'unchanged' ? 0 : 1);
  if (sent.length) { assert.equal(sent[0].event_type, 'heya.watching'); assert.equal(sent[0].message.summary, evidence); }
  f.reopen();
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 3000)), 0);
  pushScheduleWatches(f.store, config, false, () => {}, NOW + 3000);
  assert.equal(sent.length, result === 'unchanged' ? 0 : 1);
  if (result === 'found') { assert.ok(resumeWatch(f.store, id, NOW + 3000)); assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 3000)), 0); }
});
for (const result of ['changed', 'found'] as const) for (const notify of [false, true]) for (const phoneWatching of [false, true])
test(`watch ${result} 独立通道：notify=${notify}，phoneWatching=${phoneWatching}`, async t => {
  const f = setup(t), id = f.add(), run = f.run(id), alerts: { title: string; body: string }[] = [];
  let fetched = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetched++; return new Response(''); });
  const evidence = '原文摘录：已正式发布';
  assert.deepEqual(recordWatchResult(f.store, 'main', { run, result, evidence }), { ok: true });
  f.store.enqueueAgentReply('agent:alert', { to: 'app', replyTo: run, content: evidence, chunk: 0, chunks: 1 }, [run], NOW + 1000);
  const channel = new AppChannel({ store: f.store, config: { port: 0,
    ...(notify ? { notify: { source: 'heya', recipients: ['test'], url: 'https://example.test/events' } } : {}) },
    now: () => NOW + 2000, watchAlert: (title, body) => alerts.push({ title, body }) });
  t.after(() => channel.stop());
  const internals = channel as unknown as { hub: SseHub; checkDevices(): void; phoneWatching(): boolean };
  internals.hub = new SseHub();
  t.mock.method(internals, 'phoneWatching', () => phoneWatching);
  internals.checkDevices();
  assert.deepEqual(alerts, phoneWatching ? [] : [{ title: `等发布：${result === 'found' ? '盯到了' : '有新情况'}`, body: evidence }]);
  t.mock.method(internals, 'phoneWatching', () => false);
  internals.checkDevices();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(alerts.length, phoneWatching ? 0 : 1);
  assert.equal(fetched, 0, '独立通道优先，不能再走 app.notify');
  assert.equal(f.store.prepare('SELECT notifiedAt FROM schedule_watch_notifications').get()!.notifiedAt, NOW + 2000);
  f.reopen();
  pushScheduleWatches(f.store, undefined, false, () => {}, NOW + 3000, (title, body) => alerts.push({ title, body }));
  assert.equal(alerts.length, phoneWatching ? 0 : 1, '重启后不补推');
});
test('watch 没有推送通道只记一次日志', t => {
  const f = setup(t), id = f.add(), run = f.run(id), logs: string[] = [];
  f.store.enqueueAgentReply('agent:no-alert', { to: 'app', replyTo: run, content: '有新情况', chunk: 0, chunks: 1 }, [run], NOW + 1000);
  pushScheduleWatches(f.store, undefined, false, line => logs.push(line), NOW + 2000);
  pushScheduleWatches(f.store, undefined, false, line => logs.push(line), NOW + 3000);
  assert.deepEqual(logs, ['schedule watch: notification waiting; no agent.cliAlert or app.notify to send a Bark']);
});
test('watch 主聊天回复保留，没变化分类为记录；非法结果不写入', t => {
  const f = setup(t), id = f.add(), run = f.run(id);
  assert.equal(recordWatchResult(f.store, 'task:9', { run, result: 'found', evidence: 'https://example.test' }).error, 'watch-run');
  assert.equal(recordWatchResult(f.store, 'main', { run, result: 'found', evidence: '已找到' }).error, 'watch-evidence');
  assert.deepEqual(recordWatchResult(f.store, 'main', { run, result: 'unchanged', evidence: '没变化' }), { ok: true });
  assert.deepEqual(recordWatchResult(f.store, 'main', { run, result: 'unchanged', evidence: '没变化' }), { ok: true });
  assert.equal(recordWatchResult(f.store, 'main', { run, result: 'changed', evidence: '变了' }).error, 'watch-conflict');
  f.store.enqueueAgentReply('agent:test', { to: 'app', replyTo: run, content: '有问题：这是回复正文', chunk: 0, chunks: 1 }, [run], NOW + 1000);
  const event = f.store.prepare("SELECT text,data FROM conversation_events WHERE key='out:agent:test'").get()!;
  assert.equal(event.text, '有问题：这是回复正文'); assert.equal(JSON.parse(String(event.data)).category, 'record');
});
test('watch 到期卡片、续盯、拒绝与三天超时，重启不重问', t => {
  const f = setup(t), id = f.add(null, true, 1);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + DAY)), 0);
  let row = f.store.agentSchedules()[0]; const question = f.store.agentQuestion(row.watchQuestion!)!;
  assert.deepEqual(question.questions[0].options.map(x => x.label), ['再盯30天', '不盯了']);
  assert.equal(f.store.voidAgentQuestions(), 0, '重启清理不应结束续盯卡');
  f.reopen(); watchTick(f.store, NOW + DAY + 1, f.store.agentSchedules());
  assert.equal(f.store.prepare('SELECT count(*) n FROM agent_questions').get()!.n, 1);
  assert.equal(f.store.prepare('SELECT count(*) n FROM schedule_watch_notifications').get()!.n, 1);
  assert.ok(f.store.answerAppQuestion(question.id, 0, { selected: [0] }, NOW + DAY + 2));
  watchTick(f.store, NOW + DAY + 3, f.store.agentSchedules()); row = f.store.agentSchedules()[0];
  assert.equal(row.watchExpiresAt, NOW + 31 * DAY + 2); assert.equal(row.watchQuestion, null);
  assert.match(scheduleList([row], ZONE, NOW + DAY + 3), /盯到：正式发布；剩余 30 天/);
  watchTick(f.store, NOW + 32 * DAY, f.store.agentSchedules()); row = f.store.agentSchedules()[0];
  assert.ok(f.store.answerAppQuestion(row.watchQuestion!, 0, { selected: [1] }, NOW + 32 * DAY + 1));
  watchTick(f.store, NOW + 32 * DAY + 2, f.store.agentSchedules()); assert.notEqual(f.store.agentSchedules()[0].doneAt, null);
  assert.ok(resumeWatch(f.store, id, NOW + 33 * DAY));
  watchTick(f.store, NOW + 63 * DAY, f.store.agentSchedules()); watchTick(f.store, NOW + 66 * DAY, f.store.agentSchedules());
  assert.notEqual(f.store.agentSchedules()[0].doneAt, null);
});
test('watch 手机正在看时不推，旧定时不受新规则影响', async t => {
  const f = setup(t), id = f.add(), run = f.run(id); let sent = 0;
  t.mock.method(globalThis, 'fetch', async () => { sent++; return new Response(''); });
  f.store.enqueueAgentReply('agent:watched', { to: 'app', replyTo: run, content: '有消息', chunk: 0, chunks: 1 }, [run], NOW + 1000);
  const config = { source: 'heya' as const, recipients: ['test'], url: 'https://example.test' };
  pushScheduleWatches(f.store, config, true, () => {}, NOW + 1000); pushScheduleWatches(f.store, config, false, () => {}, NOW + 2000);
  assert.equal(sent, 0);
  const legacy = f.add(null, false); const oldRun = f.run(legacy);
  f.store.enqueueAgentReply('agent:legacy', { to: 'app', replyTo: oldRun, content: '旧定时', chunk: 0, chunks: 1 }, [oldRun], NOW + 1000);
  assert.equal(watchResult(f.store.db, oldRun), undefined);
  assert.equal(JSON.parse(String(f.store.prepare("SELECT data FROM conversation_events WHERE key='out:agent:legacy'").get()!.data)).category, 'digest');
  assert.ok(f.store.agentSchedules().find(row => row.id === legacy)?.doneAt === null);
});
test('watch 跨机结果走账本，转发不算完成，最终回报漏报兜底', async t => {
  const f = setup(t), task = f.task(), id = f.add(task), run = f.run(id);
  recordForwarded(f.store.db, task, run, 'envelope', NOW);
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(run);
  const ctx = { store: f.store, now: () => NOW + 1000, timezone: ZONE, outlet: 'app', relay: () => ({ ok: false }) };
  assert.deepEqual(await runLedger(ctx, task, null, { op: 'schedule.result', payload: { run, result: 'unchanged', evidence: '没变化' } }), { ok: true, result: {} });
  assert.equal(f.store.prepare('SELECT count(*) n FROM schedule_watch_notifications').get()!.n, 0);
  answerReportedRequests(f.store, task, { done: [run], source: 'remote:1', text: '没变化' } as unknown as Envelope, NOW + 2000);
  f.store.reportAgentTask('remote:1', [], task, '没变化', 'answered', NOW + 2000);
  assert.equal(f.store.appDigestReports(NOW, NOW + 3000).length, 0);
  assert.equal(highlightsView(f.store, { now: NOW + 3000, timezone: ZONE, cards: [], live: [] }).records.length, 1);
  const second = f.run(id, NOW + DAY); recordForwarded(f.store.db, task, second, 'next', NOW + DAY);
  answerReportedRequests(f.store, task, { done: [second], source: 'remote:2', text: '漏报结果' } as unknown as Envelope, NOW + DAY + 1000);
  assert.equal(watchResult(f.store.db, second)?.result, 'changed');
  assert.equal(f.store.prepare('SELECT count(*) n FROM schedule_watch_notifications').get()!.n, 1);
});
test('watch 回复事务回滚不停止、不留通知；到期后的 found 关闭续盯卡', t => {
  const f = setup(t), id = f.add(null, true, 1), run = f.run(id);
  assert.deepEqual(recordWatchResult(f.store, 'main', { run, result: 'found', evidence: 'https://example.test/release' }), { ok: true });
  assert.throws(() => f.store.transaction(() => {
    f.store.enqueueAgentReply('agent:rollback', { to: 'app', replyTo: run, content: '找到', chunk: 0, chunks: 1 }, [run], NOW + 1);
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(f.store.agentSchedules()[0].doneAt, null);
  assert.equal(watchResult(f.store.db, run)?.finishedAt, null);
  assert.equal(f.store.prepare('SELECT count(*) n FROM schedule_watch_notifications').get()!.n, 0);
  watchTick(f.store, NOW + DAY, f.store.agentSchedules()); const question = f.store.agentSchedules()[0].watchQuestion!;
  f.store.enqueueAgentReply('agent:commit', { to: 'app', replyTo: run, content: '找到', chunk: 0, chunks: 1 }, [run], NOW + DAY + 1);
  assert.equal(f.store.agentQuestion(question)?.status, 'ended');
  assert.equal(f.store.answerAppQuestion(question, 0, { selected: [0] }, NOW + DAY + 2), false);
});
test('watch 命令入口允许定时轮报结果，但恢复须本轮老板原话，任务不能恢复别人的事项', async t => {
  const f = setup(t), id = f.add(), run = f.run(id);
  const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'test', cwd: '/tmp', tokenHash: 'a'.repeat(64) }, NOW);
  const ctx = { store: f.store, now: () => NOW + 1, outlet: 'app', permits: new Map(), refusal: () => undefined };
  assert.deepEqual(await scheduleOp(ctx, session, { action: 'result', run, result: 'changed', evidence: '情况更新' }), { ok: true });
  assert.equal((await scheduleOp(ctx, session, { action: 'resume', id })).error, 'not-asked');
  f.store.enqueueAgentReply('agent:before-resume', { to: 'app', replyTo: run, content: '结束本轮', chunk: 0, chunks: 1 }, [run], NOW + 1);
  f.store.enqueueAgentRequest({ requestId: 'app:owner', logical: 'main', destination: 'app', replyTo: 'owner', content: '再盯30天', provenance: { kind: 'owner' } }, NOW);
  f.store.prepare("UPDATE agent_requests SET status='sent',batchId='owner' WHERE requestId='app:owner'").run();
  assert.deepEqual(await scheduleOp(ctx, session, { action: 'resume', id }), { ok: true });
  assert.equal((await scheduleOp(ctx, { ...session, logical: 'task:99' }, { action: 'resume', id })).error, 'not-own');
});
test('watch 旧库迁移只添字段，不给旧定时自动加期限', t => {
  const f = setup(t), id = f.add(null, false);
  for (const field of ['watchUntil', 'watchDays', 'watchExpiresAt', 'watchQuestion']) f.store.db.exec(`ALTER TABLE agent_schedules DROP COLUMN ${field}`);
  f.reopen();
  const row = f.store.agentSchedules()[0];
  assert.equal(row.id, id); assert.equal(row.until, null); assert.equal(row.watchExpiresAt, null);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 100 * DAY)), 1);
  assert.equal(f.store.prepare('SELECT count(*) n FROM agent_questions').get()!.n, 0);
});

test('watch 调度每轮只读一次列表，续盯在本轮恢复投递', t => {
  const f = setup(t); f.add(null, true, 1);
  const read = t.mock.method(f.store, 'agentSchedules');
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + DAY)), 0);
  assert.equal(read.mock.callCount(), 1);
  const rows = read.mock.calls[0].result;
  assert.ok(rows);
  assert.ok(rows[0].watchQuestion);
  assert.ok(f.store.answerAppQuestion(rows[0].watchQuestion, 0, { selected: [0] }, NOW + DAY + 1));
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + DAY + 2)), 1);
  assert.equal(read.mock.callCount(), 2);
  const renewedRows = read.mock.calls[1].result;
  assert.ok(renewedRows);
  const renewed = renewedRows[0];
  assert.equal(renewed.watchQuestion, null);
  assert.equal(renewed.watchExpiresAt, NOW + 31 * DAY + 1);
  assert.equal(renewed.days, 30);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + DAY + 3)), 0);
  assert.equal(read.mock.callCount(), 3);
});
for (const stop of ['refuse', 'timeout'] as const) test(`watch ${stop} 在本轮同步停止状态`, t => {
  const f = setup(t); f.add(null, true, 1);
  deliverAgentSchedules(f.store, ZONE, new Date(NOW + DAY));
  const question = f.store.agentSchedules()[0].watchQuestion!;
  if (stop === 'refuse') assert.ok(f.store.answerAppQuestion(question, 0, { selected: [1] }, NOW + DAY + 1));
  const at = stop === 'refuse' ? NOW + DAY + 2 : NOW + 4 * DAY;
  const read = t.mock.method(f.store, 'agentSchedules');
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(at)), 0);
  assert.equal(read.mock.callCount(), 1);
  const rows = read.mock.calls[0].result;
  assert.ok(rows);
  assert.equal(rows[0].doneAt, at);
  assert.equal(rows[0].watchQuestion, question);
});

function hostedWatch(t: TestContext) {
  const f = setup(t), task = f.task();
  f.store.db.exec('CREATE TABLE computer_hosted(task INTEGER PRIMARY KEY, origin TEXT, originTask INTEGER, epoch INTEGER)');
  f.store.prepare('INSERT INTO computer_hosted VALUES (?, ?, ?, ?)').run(task, 'origin', 83, 1);
  return { ...f, task };
}
test('watch 新版发起端明确确认登记停止条件，普通定时标记为 false', async t => {
  const f = setup(t), task = f.task();
  const ctx = { store: f.store, now: () => NOW, timezone: ZONE, outlet: 'app', relay: () => ({ ok: false }) };
  for (const watch of [true, false]) {
    const answer = await runLedger(ctx, task, null, { op: 'schedule.add', payload: { ...payload, until: watch ? payload.until : undefined }, ownerWords: '请盯一下' });
    assert.ok(answer.ok); assert.equal(answer.result.watch, watch);
    assert.equal(f.store.agentSchedules().find(row => row.id === answer.result.id)?.until, watch ? payload.until : null);
  }
});
for (const watch of [undefined, false, true, 'true']) test(`watch 跨机登记标记 ${watch}：只有布尔 true 接受`, async t => {
  const f = hostedWatch(t), calls: LedgerCall[] = [];
  const send = async (_origin: string, body: LedgerCall): Promise<LedgerAnswer> => {
    calls.push(body);
    return { ok: true, result: body.call.op === 'schedule.add' ? { id: 84, ...(watch === undefined ? {} : { watch }) } : { id: 84 } };
  };
  const answer = await ledgerForTask(f.store, f.task, { op: 'schedule.add', payload, ownerWords: '请盯一下' }, send, () => NOW);
  assert.equal(answer.ok, watch === true);
  assert.deepEqual(calls.map(x => x.call.op), watch === true ? ['schedule.add'] : ['schedule.add', 'schedule.cancel']);
  if (!answer.ok) {
    assert.equal(answer.error, 'watch-old-origin-cancelled');
    assert.equal(LEDGER_ERRORS[answer.error], '发起那台电脑还没更新到支持停止条件的版本，已撤销这个定时，等那台更新后再排');
    assert.deepEqual(calls[1].call, { op: 'schedule.cancel', id: 84 });
    assert.equal(calls[1].task, 83); assert.equal(calls[1].epoch, 1);
  }
});
test('watch 旧版普通定时不撤销，撤销被拒不谎报已撤销', async t => {
  const f = hostedWatch(t), calls: string[] = [];
  const send = async (_origin: string, body: LedgerCall): Promise<LedgerAnswer> => {
    calls.push(body.call.op);
    return body.call.op === 'schedule.cancel' ? { ok: false, error: 'not-own' } : { ok: true, result: { id: 84 } };
  };
  assert.ok((await ledgerForTask(f.store, f.task, { op: 'schedule.add', payload: { ...payload, until: undefined }, ownerWords: null }, send, () => NOW)).ok);
  assert.deepEqual(calls, ['schedule.add']);
  const answer = await ledgerForTask(f.store, f.task, { op: 'schedule.add', payload, ownerWords: null }, send, () => NOW);
  assert.ok(!answer.ok); assert.equal(answer.error, 'watch-old-origin-cancel-failed'); assert.match(LEDGER_ERRORS[answer.error], /撤销未成功/);
});
for (const op of ['schedule.result', 'schedule.resume'] as const) test(`watch 旧版拒绝 ${op} 提示更新，权限拒绝保留原错`, async t => {
  const f = hostedWatch(t);
  const call: LedgerOp = op === 'schedule.result' ? { op, payload: { run: 'later:84:2026-11-19', result: 'unchanged', evidence: '没变化' } } : { op, id: 84 };
  for (const error of ['http-400', 'old-origin', 'http-403']) {
    const answer = await ledgerForTask(f.store, f.task, call, async () => { throw Object.assign(new Error(error), { refused: true }); }, () => NOW);
    assert.ok(!answer.ok);
    if (error === 'http-403') assert.equal(answer.error, error);
    else assert.equal(LEDGER_ERRORS[answer.error], '发起那台电脑还没更新到支持停止条件的版本，等那台更新后再操作');
  }
});
test('watch 断线补发也撤销旧版定时，撤销回复丢失使用同一幂等编号', async t => {
  const f = hostedWatch(t), calls: LedgerCall[] = []; let now = NOW, phase = 0;
  const send = async (_origin: string, body: LedgerCall): Promise<LedgerAnswer> => {
    calls.push(body);
    if (phase === 0 || (phase === 1 && body.call.op === 'schedule.cancel')) throw new Error('offline');
    return { ok: true, result: { id: 84 } };
  };
  assert.deepEqual(await ledgerForTask(f.store, f.task, { op: 'schedule.add', payload, ownerWords: null }, send, () => now), { ok: false, error: 'pending' });
  phase = 1; now += RESEND_MS; await resendLedger(f.store, send, () => now);
  assert.equal(f.store.prepare('SELECT answered FROM computer_ledger_out').get()!.answered, null);
  phase = 2; now += RESEND_MS; await resendLedger(f.store, send, () => now);
  const cancels = calls.filter(x => x.call.op === 'schedule.cancel');
  assert.equal(cancels.length, 2); assert.equal(cancels[0].idem, cancels[1].idem);
  assert.equal(f.store.prepare('SELECT answered FROM computer_ledger_out').get()!.answered, now);
  assert.ok(f.store.inFlightAgentRequests(`task:${f.task}`).length === 0);
  assert.match(String(f.store.prepare("SELECT content FROM agent_requests WHERE logical=? ORDER BY createdAt DESC LIMIT 1").get(`task:${f.task}`)!.content), /已撤销这个定时/);
});

for (const watch of [true, false]) test(`watch ${watch} 补发超时放弃：提示核对遗留定时，普通定时文字不变`, async t => {
  const f = hostedWatch(t); let now = NOW, calls = 0;
  const send = async (_origin: string, body: LedgerCall): Promise<LedgerAnswer> => {
    calls++;
    if (!watch || body.call.op === 'schedule.cancel') throw new Error('offline');
    return { ok: true, result: { id: 84 } };
  };
  const answer = await ledgerForTask(f.store, f.task, { op: 'schedule.add', payload: { ...payload, until: watch ? payload.until : undefined }, ownerWords: null }, send, () => now);
  assert.deepEqual(answer, { ok: false, error: watch ? 'watch-old-origin-cancel-pending' : 'pending' });
  const sent = calls;
  now += CAUSE_MS + 1;
  await resendLedger(f.store, send, () => now);
  assert.equal(calls, sent, '超过期限不再发送');
  assert.equal(f.store.prepare('SELECT answered FROM computer_ledger_out').get()!.answered, now);
  const note = String(f.store.prepare('SELECT content FROM agent_requests WHERE logical=? ORDER BY createdAt DESC LIMIT 1').get(`task:${f.task}`)!.content);
  assert.equal(note, watch
    ? '（系统说明）之前那次「排定时」一直连不上发起任务的电脑，已放弃补发。发起那台可能已经排上了这条定时，但没有停止条件。请在发起那台核对并取消，再在那台更新后重排。'
    : '（系统说明）之前那次「排定时」一直连不上发起任务的电脑，已放弃，没有办成。要的话请重新做一次。');
});

test('watch 首次撤销断线明确提示尚未确认，并保留补发', async t => {
  const f = hostedWatch(t);
  const answer = await ledgerForTask(f.store, f.task, { op: 'schedule.add', payload, ownerWords: null }, async (_origin, body) => {
    if (body.call.op === 'schedule.cancel') throw new Error('offline');
    return { ok: true, result: { id: 84 } };
  }, () => NOW);
  assert.ok(!answer.ok); assert.match(LEDGER_ERRORS[answer.error], /撤销尚未确认，已保留重试/);
  assert.doesNotMatch(answer.error, /已撤销/);
  assert.equal(f.store.prepare('SELECT answered FROM computer_ledger_out').get()!.answered, null);
});
