// Heya's 要事 page: each out event on the owner's outlet gets a
// category, older ones the same way (backfillCategories), and GET /api/highlights
// shows what stands, today's digests and the routine records.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel, eventJson } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { backfillCategories, setRecordJobs } from '../src/store/categories.ts';
import { firstLine, flagsProblem } from '../src/channels/app/highlights.ts';
import { closeTurn } from '../src/agent/tasks.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import type { Provenance } from '../src/agent/provenance.ts';
import { readConfig } from '../src/config/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const hour = 3_600_000, day = 24 * hour, now = Date.parse('2026-11-05T12:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv', OWNER = '111';

function setup(t: TestContext, records: string[] = ['x_daily', '每天领淘金币'], live: unknown[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'heya-highlights-'));
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.setEventOutlets({ ownerUserId: OWNER });
  setRecordJobs(store.db, records);
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-h', cwd: home, tokenHash: hashAgentToken('fake-highlights-token') });
  const channel = new AppChannel({ store, config: { port: 0, highlights: { records, names: { x_daily: '推特关注取关' } } }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', alerts: () => live });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  let turn = 0;
  // One main-session turn on these requests; none: a turn of the session's own (its subagents came back).
  const answer = (requests: { requestId: string; replyTo?: string; provenance?: Provenance; content?: string }[], reply: string, at: number) => {
    const batchId = `batch-${++turn}`;
    for (const { requestId, replyTo, provenance, content } of requests) {
      store.enqueueAgentRequest({ requestId, logical: 'main', destination: OWNER, replyTo: replyTo ?? requestId, content: content ?? '…', provenance }, at);
      store.transitionAgentRequests([requestId], 'sending', { batchId, sessionRow: session.id }, at);
      store.transitionAgentRequests([requestId], 'sent', undefined, at);
    }
    closeTurn(store, home, store.inFlightAgentRequests('main'), 'main', `agent:stop-${turn}`, reply, 'answered', at + 1000, OWNER);
  };
  const notice = (source: string, content: string, at: number) => store.enqueueNotice(source, { to: OWNER, content, replyTo: source, chunk: 0, chunks: 1 }, at);
  async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
    let status = 0, data: any;
    const raw = Buffer.from(body === undefined ? '' : JSON.stringify(body));
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; },
      raw: { writeHead(code: number) { status = code; }, end() {} } } as unknown as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method, path, pathname: url.pathname, query: url.searchParams, via: 'proxy', remoteAddress: '192.168.1.2',
      headers: { ...signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: raw }), 'cf-ray': 'x', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: raw }, response, new AbortController().signal);
    return { status, data };
  }
  const outs = () => store.eventsAfter(0, 500).filter(event => event.kind === 'out');
  const category = (text: string) => outs().find(event => event.text === text)?.data?.category;
  return { store, home, session, answer, notice, call, outs, category };
}

const cron = (job: string, date = '2026-11-05') => ({ requestId: `cron:${job}:${date}`, provenance: { kind: 'schedule', job } as const });

test('each message to the owner gets its category as it is written', t => {
  const { store, session, answer, notice, category, outs } = setup(t);
  store.db.prepare(`INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt) VALUES (9,'每天领淘金币','{"daily":"09:00"}','领淘金币',?,?)`).run(OWNER, now - day);
  answer([cron('github_daily')], 'GitHub 精选 2026-11-05', now - 3 * hour);
  answer([cron('x_daily')], '**本轮关注 4 人、取关 10 人。**', now - 2 * hour);
  // A digest that came with a routine job is still a digest, named after the digest.
  answer([{ requestId: 'later:9:2026-11-05', provenance: { kind: 'later', id: 9 } }, cron('security_daily')], '安全速报 2026-11-05', now - 100 * 60_000);
  answer([{ requestId: 'app:1' }], '好的，我看一下', now - 90 * 60_000);
  answer([{ requestId: 'handoff:1', provenance: { kind: 'handoff' } as unknown as Provenance }], '定时 #10 取消了。', now - 80 * 60_000);
  answer([{ requestId: 'app:2', content: '我在 Heya 点了任务 #3 回报下的「交给 heya」：点这个按钮就是我的确认' }], '照原样跑了。', now - 75 * 60_000);
  notice('agent-notice:blocked:1', 'heya 卡在一个界面弹窗上，消息先排着。', now - 70 * 60_000);
  notice('agent-notice:stalled:2', '任务 #7 的会话已经启动，但没收到它的启动事件（hook 可能没接上），消息先排着。', now - 69 * 60_000);
  notice('agent-notice:question-text:3', '✅ 已把你这句话作为提问的回答', now - 68 * 60_000);
  notice('agent-notice:rotated:1', 'heya 的上下文快满了，已换新会话。', now - 67 * 60_000);
  store.createApproval('light:x_follow:1', 'x_follow', { user: 'a' }, OWNER, hour, now - 60 * 60_000);
  const task = store.createAgentTask({ title: '改登录页', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: OWNER }, id => `任务 #${id}`);
  const taskSession = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'heya-task-h', cwd: '/tmp', tokenHash: hashAgentToken('fake-task-token') });
  store.createApproval(`agent:${taskSession.id}:s:tool-1`, 'Bash', { command: 'rm -rf build' }, OWNER, hour, now - 59 * 60_000);
  const ask = (logical: string, callId: string) => store.createAgentQuestion({ callId, logical, destination: OWNER, kind: 'ask',
    questions: [{ question: `${logical} 用哪个号？`, options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, hour, now - 58 * 60_000);
  ask('main', `agent:${session.id}:s:q1`);
  ask(`task:${task.id}`, `agent:${taskSession.id}:s:q2`);
  assert.equal(category('GitHub 精选 2026-11-05'), 'digest');
  assert.equal(category('**本轮关注 4 人、取关 10 人。**'), 'record');
  assert.equal(category('安全速报 2026-11-05'), 'digest');
  assert.equal(outs().find(event => event.text === '安全速报 2026-11-05')?.data?.job, 'cron:security_daily:2026-11-05');
  assert.equal(category('好的，我看一下'), 'chatter');
  assert.equal(category('定时 #10 取消了。'), 'receipt');
  assert.equal(category('照原样跑了。'), 'receipt');
  assert.equal(category('heya 卡在一个界面弹窗上，消息先排着。'), 'alert');
  assert.equal(category('✅ 已把你这句话作为提问的回答'), 'receipt');
  assert.equal(category('heya 的上下文快满了，已换新会话。'), 'chatter');
  const cards = outs().filter(event => event.data?.type === 'approval' || event.data?.type === 'question').map(event => event.data?.category);
  assert.deepEqual(cards, ['approval', 'chatter', 'question', 'chatter'], 'a task\'s approvals and questions are copies of what the task shows');
  // The App sees the category on the event.
  assert.equal(eventJson(outs()[0]!).category, 'digest');
});

test('a turn of the session\'s own goes on with the job before it; the page shows the job\'s last word', async t => {
  const { answer, category, call } = setup(t, ['work_review']);
  answer([cron('work_review')], '等 5 个子代理读完摘要。', now - 3 * hour);
  answer([], 'Part 2 的结果到了，还在等另外 4 个子代理。', now - 3 * hour + 60_000);
  answer([], '**复盘**\n\n昨天的工作记录复盘完了：\n- 记住 1 条', now - 3 * hour + 120_000);
  assert.equal(category('Part 2 的结果到了，还在等另外 4 个子代理。'), 'record');
  answer([{ requestId: 'app:9' }], '在的', now - hour);
  answer([], '还有一件事', now - hour + 60_000);
  assert.equal(category('还有一件事'), 'chatter', 'after the owner\'s words, a turn of its own is chatter');
  const { data } = await call('GET', '/api/highlights');
  assert.deepEqual(data.records.map((entry: { title: string; line: string }) => [entry.title, entry.line]), [['work_review', '昨天的工作记录复盘完了： 记住 1 条']]);
});

test('older events get their categories once, the same way', t => {
  const { store, answer, notice, outs } = setup(t);
  answer([cron('x_daily')], 'x 日报', now - 2 * hour);
  notice('agent-failure:1', 'heya 这一轮因为 API 出错中断。', now - hour);
  // As written before #393: no category.
  for (const event of outs()) {
    const { category: _c, job: _j, ...data } = event.data!;
    store.db.prepare('UPDATE conversation_events SET data=? WHERE id=?').run(JSON.stringify(data), event.id);
  }
  assert.equal(backfillCategories(store.db), 2);
  assert.deepEqual(outs().map(event => [event.data?.category, event.data?.job]), [['record', 'cron:x_daily:2026-11-05'], ['alert', undefined]]);
  assert.equal(backfillCategories(store.db), 0, 'nothing left to do');
});

test('a task-only turn that broke off is no alert', t => {
  const { store, session, category } = setup(t);
  store.enqueueAgentRequest({ requestId: 'task-report:1', logical: 'main', destination: OWNER, replyTo: 'task:4', content: '[heya 任务 #4 回报]' }, now - hour);
  store.db.prepare("UPDATE agent_requests SET batchId='b-task',sessionRow=? WHERE requestId='task-report:1'").run(session.id);
  store.enqueueNotice('agent-notice:uncertain:b-task', { to: OWNER, content: '这几条消息不确定 heya 收到没有', replyTo: 'x', chunk: 0, chunks: 1 }, now - hour);
  store.enqueueNotice('agent-notice:uncertain:b-other', { to: OWNER, content: '这条也不确定', replyTo: 'x', chunk: 0, chunks: 1 }, now - hour);
  assert.equal(category('这几条消息不确定 heya 收到没有'), 'chatter');
  assert.equal(category('这条也不确定'), 'alert');
  // Broken off by the owner's new message: the result is unknown, unless it was task reports only.
  store.enqueueNotice('agent-notice:interrupted:b-task', { to: OWNER, content: '任务那批被中断了', replyTo: 'x', chunk: 0, chunks: 1 }, now - hour);
  store.enqueueNotice('agent-notice:interrupted:b-other', { to: OWNER, content: '上一轮被中断，结果未知，没有自动重做。', replyTo: 'x', chunk: 0, chunks: 1 }, now - hour);
  assert.equal(category('任务那批被中断了'), 'chatter');
  assert.equal(category('上一轮被中断，结果未知，没有自动重做。'), 'alert');
});

test('待处理 keeps what still stands: alerts until dealt with, approvals and questions no task owns', async t => {
  const { store, answer, notice, call, session } = setup(t);
  notice('agent-notice:blocked:1', 'heya 卡在一个界面弹窗上。', now - 5 * hour);
  answer([{ requestId: 'app:1' }], '好了', now - 4 * hour);
  notice('agent-notice:offline:1', 'heya 暂时联系不上 herdr，将自动重试。', now - 3 * hour);
  notice('agent-notice:stalled:1', '任务 #7 的会话已经启动，但没收到它的启动事件', now - 2 * hour);
  notice('agent-notice:stalled:2', '任务 #8 的会话已经启动，但没收到它的启动事件', now - 2 * hour);
  // Words to task #7 are no report: its alert stays.
  store.db.prepare("INSERT INTO agent_requests(requestId,logical,destination,replyTo,content,status,createdAt,updatedAt) VALUES ('task:7:2','task:7',?,'task:7','催一下','queued',?,?)").run(OWNER, now - hour, now - hour);
  store.enqueueAgentRequest({ requestId: 'task-report:8', logical: 'main', destination: OWNER, replyTo: 'task:8', content: '…' }, now - hour);
  notice('unanswered:5', '模型调用失败：请求超时。', now - 30 * hour);
  notice('unanswered:6', '模型调用失败：额度用完。', now - hour);
  store.createApproval('light:x_follow:1', 'x_follow', { user: 'a' }, OWNER, 2 * hour, now - 10 * 60_000);
  store.createAgentQuestion({ callId: `agent:${session.id}:s:q1`, logical: 'main', destination: OWNER, kind: 'ask',
    questions: [{ question: '用哪个号？', options: [{ label: 'A' }], multiSelect: false }] }, 2 * hour, now - 5 * 60_000);
  const { status, data } = await call('GET', '/api/highlights');
  assert.equal(status, 200);
  // The blocked one: heya answered after it. #8: its task reported. The day-old one: too old.
  assert.deepEqual(data.pending.alerts.map((alert: { line: string }) => alert.line), ['模型调用失败：额度用完。', '任务 #7 的会话已经启动，但没收到它的启动事件', 'heya 暂时联系不上 herdr，将自动重试。']);
  assert.deepEqual(data.pending.cards.map((card: { target: string }) => card.target), ['approval', 'question']);
  assert.deepEqual(data.pending.live, []);
  // The owner marks one seen; it goes. Only alerts can be.
  const seen = data.pending.alerts[0].eventId;
  assert.equal((await call('POST', '/api/highlights/dismiss', { eventId: seen })).status, 204);
  assert.equal((await call('GET', '/api/highlights')).data.pending.alerts.length, 2);
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { eventId: data.pending.cards[0].eventId }), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { eventId: 'x' }), { status: 400, data: { error: 'invalid' } });
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { eventId: seen, more: 1 }), { status: 400, data: { error: 'invalid' } });
  // Approved: off the list.
  store.decideAppApproval(data.pending.cards[0].id, 'approve', undefined, now);
  assert.deepEqual((await call('GET', '/api/highlights')).data.pending.cards.map((card: { target: string }) => card.target), ['question']);
});

test('a Claude alert stands for the notices about Claude while it lasts', async t => {
  const live = [{ key: 'claude-auth', level: 'error', title: 'Claude 登录失效', fix: '…', since: now - hour }];
  const { notice, call } = setup(t, [], live);
  notice('agent-notice:claude-down:1', 'Claude 登录失效了，heya 先改用备用模型回复。', now - hour);
  const { data } = await call('GET', '/api/highlights');
  assert.deepEqual(data.pending.live, live);
  assert.deepEqual(data.pending.alerts, []);
});

test('today\'s digests in the order they came, and a week of records newest first', async t => {
  const { answer, call } = setup(t);
  answer([cron('github_daily', '2026-11-04')], 'GitHub 精选 2026-11-04', now - day);
  answer([cron('github_daily')], 'GitHub 精选 2026-11-05\n\n**和你相关**\nopenai/codex', now - 4 * hour);
  answer([{ requestId: 'later:6:2026-11-05', provenance: { kind: 'later', id: 6 } }], '安全速报 2026-11-05', now - 3 * hour);
  answer([cron('x_daily', '2026-10-20')], '很久以前', now - 15 * day);
  answer([cron('x_daily', '2026-11-04')], '**本轮关注 4 人、取关 10 人；回复只起草。**\n\n**关注名单**\n- @a', now - 16 * hour);
  const { data } = await call('GET', '/api/highlights');
  assert.deepEqual(data.digests.map((entry: { title?: string; line: string }) => [entry.title, entry.line]),
    [['github_daily', 'GitHub 精选 2026-11-05'], [undefined, '安全速报 2026-11-05']]);
  assert.equal(data.digests[0].text, 'GitHub 精选 2026-11-05\n\n**和你相关**\nopenai/codex');
  assert.deepEqual(data.records.map((entry: { title?: string; line: string }) => [entry.title, entry.line]), [['推特关注取关', '本轮关注 4 人、取关 10 人；回复只起草。']]);
});

test('a task turn a schedule started is a digest of its own, routine ones records; other task reports are not', async t => {
  const { store, home, answer, call } = setup(t, ['每天领淘金币']);
  const task = (title: string) => store.createAgentTask({ title, cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: OWNER }, id => `任务 #${id}`).id;
  const mail = task('每天读邮箱给老板报告'), quiz = task('英语小测'), coins = task('领淘金币'), other = task('改登录页');
  const schedule = (id: number, title: string, bound: number) => store.db.prepare(`INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt,task)
    VALUES (?,?,'{"daily":"09:00"}','…',?,?,?)`).run(id, title, OWNER, now - 3 * day, bound);
  schedule(18, '每日邮箱报告', mail); schedule(16, 'English quiz', quiz); schedule(9, '每天领淘金币', coins);
  // One task turn: its requests go in, the task session answers.
  const turn = (id: number, requestId: string, body: string, at: number, provenance?: Provenance) => {
    store.enqueueAgentRequest({ requestId, logical: `task:${id}`, destination: OWNER, replyTo: requestId, content: '…', provenance }, at);
    const session = store.currentAgentSession(`task:${id}`) ?? store.createAgentSession({ logical: `task:${id}`, kind: 'claude', agentName: `heya-task-${id}`, cwd: '/tmp', tokenHash: hashAgentToken(`fake-task-${id}`) });
    store.transitionAgentRequests([requestId], 'sending', { batchId: `b-${requestId}`, sessionRow: session.id }, at);
    store.transitionAgentRequests([requestId], 'sent', undefined, at);
    closeTurn(store, home, store.inFlightAgentRequests(`task:${id}`), `task:${id}`, `agent:${requestId}`, body, 'answered', at + 30_000);
  };
  const later = (id: number) => ({ kind: 'later', id } as const);
  turn(mail, 'later:18:2026-11-05', '**邮箱日报**\n\n今天 3 封要回：\n- 房东\n\n密钥 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', now - 3 * hour, later(18));
  turn(mail, `task:${mail}:2`, '好的，房东那封我起草了回复。', now - 2 * hour, { kind: 'owner' } as Provenance);
  turn(quiz, 'later:16:2026-11-04', '昨天的英语小测', now - day, later(16));
  turn(quiz, 'later:16:2026-11-05', '今天的英语小测来啦：\n1. 把字间距去掉', now - hour, later(16));
  turn(coins, 'later:9:2026-11-04', '领到 30 金币。', now - 20 * hour, later(9));
  turn(other, `task:${other}:1`, '登录页改好了。', now - 30 * 60_000, { kind: 'dispatch', task: other, event: 'start' } as unknown as Provenance);
  answer([cron('github_daily')], 'GitHub 精选 2026-11-05', now - 150 * 60_000);
  setRecordJobs(store.db, ['每天领淘金币']);
  const { data } = await call('GET', '/api/highlights');
  // In the order they came, with the main session's own; the report's own words, without heya's header, redacted.
  assert.deepEqual(data.digests.map((entry: { title?: string; line: string; task?: number }) => [entry.title, entry.line, entry.task]),
    [['每日邮箱报告', '今天 3 封要回： 房东', mail], ['github_daily', 'GitHub 精选 2026-11-05', undefined], ['English quiz', '今天的英语小测来啦： 把字间距去掉', quiz]]);
  const first = data.digests[0];
  assert.equal(first.eventId, undefined);
  assert.match(first.ref, /^report:task-report:/);
  assert.ok(first.text.startsWith('**邮箱日报**') && !first.text.includes('heya 任务') && !first.text.includes('sk-ant-api03'), first.text);
  const detail = (await call('GET', `/api/tasks/${mail}`)).data;
  assert.equal(detail.timeline.find((entry: { ref?: string }) => entry.ref === first.ref)?.text, first.text, 'the same text as the task page');
  // The routine one is a record, by the schedule's title.
  assert.deepEqual(data.records.map((entry: { title?: string; line: string; task?: number }) => [entry.title, entry.line, entry.task]), [['每天领淘金币', '领到 30 金币。', coins]]);
});

test('a task turn on several jobs is a digest when one is; a turn on no request goes on with the job before it', async t => {
  const { store, home, call } = setup(t, ['每天领淘金币']);
  const task = store.createAgentTask({ title: '每日杂事', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: OWNER }, id => `任务 #${id}`).id;
  const insert = (id: number, title: string) => store.db.prepare(`INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt,task)
    VALUES (?,?,'{"daily":"09:00"}','…',?,?,?)`).run(id, title, OWNER, now - 3 * day, task);
  insert(18, '每日邮箱报告'); insert(9, '每天领淘金币');
  const session = store.createAgentSession({ logical: `task:${task}`, kind: 'claude', agentName: 'heya-task-x', cwd: '/tmp', tokenHash: hashAgentToken('fake-task-x') });
  const turn = (requestIds: string[], body: string, at: number) => {
    for (const requestId of requestIds) {
      const id = Number(/^later:(\d+):/.exec(requestId)?.[1]);
      store.enqueueAgentRequest({ requestId, logical: `task:${task}`, destination: OWNER, replyTo: requestId, content: '…', provenance: id ? { kind: 'later', id } : { kind: 'owner' } as Provenance }, at);
    }
    if (requestIds.length) {
      store.transitionAgentRequests(requestIds, 'sending', { batchId: `b-${at}`, sessionRow: session.id }, at);
      store.transitionAgentRequests(requestIds, 'sent', undefined, at);
    }
    closeTurn(store, home, store.inFlightAgentRequests(`task:${task}`), `task:${task}`, `agent:turn-${at}`, body, 'answered', at + 1000);
  };
  // The routine job came after the digest, in the same turn: still a digest, named after it.
  turn(['later:18:2026-11-05', 'later:9:2026-11-05'], '等 3 个子代理读完邮箱。', now - 3 * hour);
  turn([], '邮箱读完了：今天 2 封要回。', now - 3 * hour + 10 * 60_000);
  // After the owner's words a turn of its own is not the job's, even when that turn failed.
  turn(['later:9:2026-11-05b'], '又领了一轮金币。', now - 2 * hour);
  store.enqueueAgentRequest({ requestId: `task:${task}:4`, logical: `task:${task}`, destination: OWNER, replyTo: 'x', content: '…', provenance: { kind: 'owner' } as Provenance }, now - 100 * 60_000);
  store.transitionAgentRequests([`task:${task}:4`], 'sending', { batchId: 'b-fail', sessionRow: session.id }, now - 100 * 60_000);
  store.transitionAgentRequests([`task:${task}:4`], 'sent', undefined, now - 100 * 60_000);
  closeTurn(store, home, store.inFlightAgentRequests(`task:${task}`), `task:${task}`, 'agent:fail', 'API 出错', 'uncertain', now - 99 * 60_000);
  turn([], '出错后自己又说了一句', now - 98 * 60_000);
  turn([`task:${task}:5`], '好的。', now - hour);
  turn([], '顺手把草稿也写了。', now - hour + 60_000);
  const { data } = await call('GET', '/api/highlights');
  assert.deepEqual(data.digests.map((entry: { title?: string; line: string }) => [entry.title, entry.line]), [['每日邮箱报告', '邮箱读完了：今天 2 封要回。']]);
  assert.deepEqual(data.records.map((entry: { title?: string; line: string }) => [entry.title, entry.line]), [['每天领淘金币', '又领了一轮金币。']]);
});

test('a task\'s scheduled run that flags a problem stands in 待处理 until 知道了; else a record or a digest', async t => {
  const { store, home, call } = setup(t, ['模拟交易 纸账户每日巡检']);
  const task = (title: string) => store.createAgentTask({ title, cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: OWNER }, id => `任务 #${id}`).id;
  const trading = task('模拟交易 纸账户'), mail = task('每天读邮箱给老板报告');
  const schedule = (id: number, title: string, bound: number) => store.db.prepare(`INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt,task)
    VALUES (?,?,'{"weekdays":"16:40"}','…',?,?,?)`).run(id, title, OWNER, now - 3 * day, bound);
  schedule(20, '模拟交易 纸账户每日巡检', trading); schedule(18, '每日邮箱报告', mail);
  const turn = (id: number, requestId: string, body: string, at: number) => {
    const job = Number(/^later:(\d+):/.exec(requestId)?.[1]);
    store.enqueueAgentRequest({ requestId, logical: `task:${id}`, destination: OWNER, replyTo: requestId, content: '…', provenance: job ? { kind: 'later', id: job } : { kind: 'owner' } as Provenance }, at);
    const session = store.currentAgentSession(`task:${id}`) ?? store.createAgentSession({ logical: `task:${id}`, kind: 'claude', agentName: `heya-task-${id}`, cwd: '/tmp', tokenHash: hashAgentToken(`fake-task-${id}`) });
    store.transitionAgentRequests([requestId], 'sending', { batchId: `b-${requestId}`, sessionRow: session.id }, at);
    store.transitionAgentRequests([requestId], 'sent', undefined, at);
    closeTurn(store, home, store.inFlightAgentRequests(`task:${id}`), `task:${id}`, `agent:${requestId}`, body, 'answered', at + 30_000);
  };
  // Routine, no problem: a line in 记录. Yesterday's run flagged one: a day on, it is a record too.
  turn(trading, 'later:20:2026-11-03', '有问题：昨天的老问题', now - 2 * day);
  turn(trading, 'later:20:2026-11-04', '巡检完：持仓 3 只，无异常。', now - day + hour);
  // Today's flagged a problem (in bold, as a heading may be): 待处理, not 记录.
  turn(trading, 'later:20:2026-11-05', '**有问题：** 纸账户今天没有成交回报，订单卡在 pending。\n\n- AAPL 买单 10:31 起未成交', now - 2 * hour);
  // A digest that flags one stands too; words that only mention a problem do not.
  turn(mail, 'later:18:2026-11-05', '今天 3 封要回，没发现有问题：房东、银行、学校', now - 3 * hour);
  // The owner's own words in the task never make an alert.
  turn(trading, `task:${trading}:9`, '有问题：你看下这个', now - hour);
  const { data } = await call('GET', '/api/highlights');
  const flagged = data.pending.alerts.find((entry: { task?: number }) => entry.task === trading);
  assert.deepEqual([flagged?.title, flagged?.line, flagged?.eventId], ['模拟交易 纸账户每日巡检', '有问题： 纸账户今天没有成交回报，订单卡在 pending。', undefined]);
  assert.match(flagged.ref, /^report:task-report:/);
  assert.equal(data.pending.alerts.length, 1);
  assert.deepEqual(data.records.map((entry: { line: string }) => entry.line), ['巡检完：持仓 3 只，无异常。', '有问题：昨天的老问题']);
  assert.deepEqual(data.digests.map((entry: { title: string; task: number }) => [entry.title, entry.task]), [['每日邮箱报告', mail]]);
  // 知道了 by its ref: off 待处理, a line in 记录 from then on.
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { ref: data.digests[0].ref }), { status: 404, data: { error: 'not-found' } }, 'no problem flagged');
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { ref: 'report:task-report:nope' }), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { ref: 'x' }), { status: 400, data: { error: 'invalid' } });
  assert.deepEqual(await call('POST', '/api/highlights/dismiss', { ref: flagged.ref, eventId: 1 }), { status: 400, data: { error: 'invalid' } });
  assert.equal((await call('POST', '/api/highlights/dismiss', { ref: flagged.ref })).status, 204);
  assert.equal((await call('POST', '/api/highlights/dismiss', { ref: flagged.ref })).status, 204, 'again is fine');
  const after = (await call('GET', '/api/highlights')).data;
  assert.deepEqual(after.pending.alerts, []);
  assert.deepEqual(after.records.map((entry: { line: string }) => entry.line), ['有问题： 纸账户今天没有成交回报，订单卡在 pending。', '巡检完：持仓 3 只，无异常。', '有问题：昨天的老问题']);
});

test('a task\'s scheduled run that flags a problem and is no routine job is a digest once seen', async t => {
  const { store, home, call } = setup(t, []);
  const id = store.createAgentTask({ title: '巡检', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: OWNER }, n => `任务 #${n}`).id;
  store.db.prepare(`INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt,task) VALUES (5,'服务器巡检','{"daily":"09:00"}','…',?,?,?)`).run(OWNER, now - day, id);
  store.enqueueAgentRequest({ requestId: 'later:5:2026-11-05', logical: `task:${id}`, destination: OWNER, replyTo: 'later:5:2026-11-05', content: '…', provenance: { kind: 'later', id: 5 } }, now - hour);
  const session = store.createAgentSession({ logical: `task:${id}`, kind: 'claude', agentName: 'heya-task-s', cwd: '/tmp', tokenHash: hashAgentToken('fake-task-s') });
  store.transitionAgentRequests(['later:5:2026-11-05'], 'sending', { batchId: 'b-s', sessionRow: session.id }, now - hour);
  store.transitionAgentRequests(['later:5:2026-11-05'], 'sent', undefined, now - hour);
  closeTurn(store, home, store.inFlightAgentRequests(`task:${id}`), `task:${id}`, 'agent:s', '有问题：磁盘 95%。', 'answered', now - hour + 1000);
  const { data } = await call('GET', '/api/highlights');
  assert.deepEqual([data.pending.alerts.map((e: { line: string }) => e.line), data.digests.length, data.records.length], [['有问题：磁盘 95%。'], 0, 0]);
  assert.equal((await call('POST', '/api/highlights/dismiss', { ref: data.pending.alerts[0].ref })).status, 204);
  const after = (await call('GET', '/api/highlights')).data;
  assert.deepEqual([after.pending.alerts.length, after.digests.map((e: { line: string }) => e.line)], [0, ['有问题：磁盘 95%。']]);
});

test('a scheduled reply in the main session that flags a problem stands in 待处理 until 知道了, then is the job\'s record', async t => {
  const { store, answer, call, category } = setup(t, ['模拟交易 纸账户每日巡检']);
  // 's task was closed: its run came back to the main session.
  store.db.prepare(`INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt,task) VALUES (20,'模拟交易 纸账户每日巡检','{"weekdays":"16:40"}','…',?,?,404)`).run(OWNER, now - 3 * day);
  const run = (date: string) => ({ requestId: `later:20:${date}`, provenance: { kind: 'later', id: 20 } as const });
  answer([run('2026-11-04')], '今天纸账户都正常', now - day);
  answer([run('2026-11-05')], '等 2 个子代理查完成交。', now - 3 * hour);
  answer([], '有问题：纸账户 A 今天选股有 3 个候选却没有成交。', now - 3 * hour + 10 * 60_000);
  // A reply after it does not make it go, as it does for heya's own notices.
  answer([{ requestId: 'm1', provenance: { kind: 'owner' } as Provenance }], '好的。', now - hour);
  assert.equal(category('有问题：纸账户 A 今天选股有 3 个候选却没有成交。'), 'alert');
  assert.equal(category('等 2 个子代理查完成交。'), 'record');
  const { data } = await call('GET', '/api/highlights');
  assert.deepEqual(data.pending.alerts.map((e: { title: string; line: string }) => [e.title, e.line]), [['模拟交易 纸账户每日巡检', '有问题：纸账户 A 今天选股有 3 个候选却没有成交。']]);
  assert.deepEqual(data.records.map((e: { line: string }) => e.line), ['今天纸账户都正常'], 'the run standing in 待处理 is not a record too');
  assert.equal((await call('POST', '/api/highlights/dismiss', { eventId: data.pending.alerts[0].eventId })).status, 204);
  const after = (await call('GET', '/api/highlights')).data;
  assert.deepEqual([after.pending.alerts, after.records.map((e: { line: string }) => e.line)], [[], ['有问题：纸账户 A 今天选股有 3 个候选却没有成交。', '今天纸账户都正常']]);  // A run flagged twice stands once, by its last word; seen, the run is one record.
  answer([run('2026-11-05b')], '有问题：第一轮查到 A 没成交。', now - 2 * hour);
  answer([], '有问题：查完了，A、B 都没成交。', now - 2 * hour + 60_000);
  const twice = (await call('GET', '/api/highlights')).data;
  assert.deepEqual(twice.pending.alerts.map((e: { line: string }) => e.line), ['有问题：查完了，A、B 都没成交。']);
  assert.equal((await call('POST', '/api/highlights/dismiss', { eventId: twice.pending.alerts[0].eventId })).status, 204);
  const seen = (await call('GET', '/api/highlights')).data;
  assert.deepEqual([seen.pending.alerts, seen.records.map((e: { line: string }) => e.line)],
    [[], ['有问题：查完了，A、B 都没成交。', '有问题：纸账户 A 今天选股有 3 个候选却没有成交。', '今天纸账户都正常']]);
});

test('a problem is flagged only by the first line with words, whatever Markdown marks it', () => {
  for (const text of ['有问题：磁盘满了', '\n\n**有问题：** 磁盘满了', '- **有问题：** 磁盘满了', '1. 有问题:磁盘满了', '> ## 有问题：x', '* - 有问题：x'])
    assert.equal(flagsProblem(text), true, text);
  for (const text of ['巡检完，没有问题。\n有问题：这行不是第一行', '没发现有问题：房东', '问题：x', '', '- 一切正常'])
    assert.equal(flagsProblem(text), false, text);
});

test('one line: no Markdown, no short title, a colon takes the next line', () => {
  assert.equal(firstLine('**GitHub 精选**\n\n今天有 6 个值得看。'), '今天有 6 个值得看。');
  assert.equal(firstLine('# 复盘\n- 记住 2 条'), '记住 2 条');
  assert.equal(firstLine('今天记住了三条：\n- 任务回报不插话\n- 其他'), '今天记住了三条： 任务回报不插话');
  assert.equal(firstLine('**只有一行标题**'), '只有一行标题');
  assert.equal(Array.from(firstLine('长'.repeat(200))).length, 120);
});

test('config.app.highlights lists routine jobs and names them', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-highlights-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = (highlights: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hello'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
      agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' }, app: { port: 8790, highlights } }));
    return readConfig(home);
  };
  assert.deepEqual(config({ records: ['x_daily', '每天领淘金币'], names: { x_daily: '推特关注取关' } }).app?.highlights,
    { records: ['x_daily', '每天领淘金币'], names: { x_daily: '推特关注取关' } });
  assert.deepEqual(config({ records: [] }).app?.highlights, { records: [] });
  assert.equal(config(undefined).app?.highlights, undefined);
  for (const value of [{}, { records: 'x' }, { records: [''] }, { records: [1] }, { records: [], other: 1 }, { records: [], names: { a: '长'.repeat(25) } }, { records: [], names: { a: 1 } }])
    assert.throws(() => config(value), /app\.highlights/);
});

test('a category that cannot be worked out never keeps the message from going out', t => {
  const { store, notice, outs } = setup(t);
  store.db.exec('DROP TABLE agent_schedules');
  const errors = t.mock.method(console, 'error', () => {});
  store.enqueueAgentRequest({ requestId: 'later:3:2026-11-05', logical: 'main', destination: OWNER, replyTo: 'later:3:2026-11-05', content: '…', provenance: { kind: 'later', id: 3 } }, now - hour);
  store.transitionAgentRequests(['later:3:2026-11-05'], 'sending', { batchId: 'b-x', sessionRow: 1 }, now - hour);
  store.transitionAgentRequests(['later:3:2026-11-05'], 'sent', undefined, now - hour);
  assert.equal(store.enqueueAgentReply('agent:x', { to: OWNER, content: '结果', replyTo: 'later:3:2026-11-05', chunk: 0, chunks: 1 }, ['later:3:2026-11-05'], now), true);
  assert.equal(outs().at(-1)?.data?.category, 'chatter');
  assert.equal(errors.mock.callCount(), 1);
  notice('agent-notice:blocked:9', '还能写', now);
  assert.equal(outs().at(-1)?.data?.category, 'alert');
});
