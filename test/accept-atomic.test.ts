import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import type { AgentSessionResult } from '../src/agent/session.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store, type AgentSession } from '../src/store/index.ts';

const OWNER = '111', HOME = '999';
// Nothing here may read a real ~/.heya.
const HEYA_HOME = mkdtempSync(join(tmpdir(), 'heya-accept-atomic-home-'));
process.env.HEYA_HOME = HEYA_HOME;
after(() => rmSync(HEYA_HOME, { recursive: true, force: true }));

// The same messages through a Discord outlet (the owner DM) and through the App.
const OUTLETS = [
  { name: 'Discord DM', outlet: OWNER, via: 'discord', message: (id: string, content: string, replyToId?: string): InboundMessage =>
    ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content, ...(replyToId === undefined ? {} : { replyToId }) }) },
  // As the App channel hands it over: verified, its ID the request ID.
  { name: 'App', outlet: 'app', via: 'app', message: (id: string, content: string, replyToId?: string): InboundMessage =>
    ({ id: `app:${id}`, requestId: `app:${id}`, authorId: 'device-1', dm: false, via: 'app', content, ...(replyToId === undefined ? {} : { replyToId }) }) },
];
type Outlet = typeof OUTLETS[number];

// A real store and router, the main session running, the conversation recorded.
function fixture(t: TestContext, outlet: Outlet) {
  const home = mkdtempSync(join(tmpdir(), 'heya-accept-atomic-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main', cwd: home, tokenHash: hashAgentToken('fake-accept-atomic-token') });
  store.updateAgentSessionIds(main.id, { sessionId: 'session-1', paneId: 'pane-1' });
  store.setAgentSessionStatus(main.id, 'active');
  store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  const logs: string[] = [], keys: string[][] = [];
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => Date.now(), log: line => { logs.push(line); },
    herdr: { async prompt() {}, async getAgent() { return { pane_id: 'pane-1', agent_status: 'working' }; }, async sendKeys(_name, value) { keys.push(value); } },
    sessions: {
      async ensure(logical = 'main'): Promise<AgentSessionResult> {
        const session = store.currentAgentSession(logical);
        return session ? { state: 'ready', session, agentName: session.agentName } : { state: 'offline' };
      },
      async end(session: AgentSession) { store.setAgentSessionStatus(session.id, 'ended'); },
    } });
  const core = { async submit() { assert.fail('the owner\'s messages belong to the agent main session'); } };
  let serial = 0;
  // An approval or a question as delivered here: its outbox row carries the platform message ID.
  const delivered = (source: string) => {
    const platformId = `msg-${++serial}`;
    store.db.prepare("UPDATE outbox SET status='sent', platformId=? WHERE sourceReplyId=?").run(platformId, source);
    return platformId;
  };
  return { home, store, router, outlet, keys,
    accept: (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [HOME], HOME, router),
    approval() {
      const row = store.createApproval(`agent:${main.id}:session-1:toolu_${++serial}`, 'Bash', { command: 'git reset --hard' }, outlet.outlet, 60_000);
      return { id: row.id, platformId: delivered(`approval:${row.id}`) };
    },
    question() {
      const row = store.createAgentQuestion({ callId: `agent:${main.id}:session-1:q${++serial}`, logical: 'main', destination: outlet.outlet, kind: 'ask',
        questions: [{ question: '先修哪个？', options: [{ label: '登录' }, { label: '支付' }], multiSelect: false }] }, 60_000);
      return { id: row.id, platformId: delivered(`question:${row.id}:0`) };
    },
    // Every row of every table, sqlite_sequence too.
    snapshot: (): Record<string, unknown[]> => Object.fromEntries(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
      .map(({ name }) => [String(name), store.db.prepare(`SELECT * FROM "${String(name)}" ORDER BY rowid`).all().map(row => ({ ...row }))])),
    // Rows written by this connection so far, rolled back ones included.
    changes: () => Number(store.db.prepare('SELECT total_changes() AS n').get()!.n),
    inEvents: (requestId: string) => Number(store.db.prepare('SELECT count(*) AS n FROM conversation_events WHERE key=?').get(`in:${requestId}`)!.n),
    failed: () => logs.filter(line => JSON.parse(line).result === 'failed'),
    // The next call of this store method throws, once.
    failOnce(method: 'enqueue' | 'recordRequest') {
      const original = store[method].bind(store) as (...args: never[]) => void;
      let armed = true;
      (store as unknown as Record<string, unknown>)[method] = (...args: never[]) => {
        if (!armed) return original(...args);
        armed = false;
        throw new Error(`injected failure in ${method}`);
      };
    },
  };
}
type Fixture = ReturnType<typeof fixture>;

// One message through acceptMessage, then dispatch for a /stop (it runs from the
// router's queue): accepted, never a request for the agent, its in event first,
// saying what answering it did, and after it exactly the decision it made, if
// any, and these outbound messages (first lines) on its outlet.
async function answered(f: Fixture, message: InboundMessage, out: string[], dispatch = false, decision?: { text: string; data: Record<string, unknown> },
  handled = 'command') {
  const { watermark } = f.store.eventBounds();
  await f.accept(message);
  if (dispatch) await f.router.pump();
  assert.equal(f.store.hasRequest(message.requestId), true, 'accepted');
  assert.equal(f.store.agentRequest(message.requestId), undefined, 'not a request for the agent');
  const [first, ...rest] = f.store.eventsAfter(watermark, 50);
  assert.deepEqual([first.kind, first.outlet, first.requestId, first.text, first.data], ['in', f.outlet.outlet, message.requestId, message.content, { via: f.outlet.via, handled }]);
  assert.deepEqual(rest.map(event => [event.kind, event.outlet, event.data, event.text.split('\n')[0]]),
    [...decision ? [['decision', f.outlet.outlet, decision.data, decision.text]] : [], ...out.map(text => ['out', f.outlet.outlet, { type: 'notice', category: 'receipt' }, text])]);
  assert.ok(rest.every(event => event.id > first.id), 'the in event comes before what it leads to');
  assert.deepEqual(f.failed(), [], 'no command failed');
}

// In the App, typed words decide and answer nothing (owner decision 2026-10-22):
// the message is accepted as a new one for the main session, its one in event
// written as it is queued.
async function chatted(f: Fixture, message: InboundMessage) {
  const { watermark } = f.store.eventBounds();
  await f.accept(message);
  assert.equal(f.store.hasRequest(message.requestId), true, 'accepted');
  assert.equal(f.store.agentRequest(message.requestId)?.status, 'queued', 'a request for the agent');
  assert.deepEqual(f.store.eventsAfter(watermark, 50).map(event => [event.kind, event.outlet, event.requestId, event.text, event.data]),
    [['in', f.outlet.outlet, message.requestId, message.content, { via: f.outlet.via }]]);
  assert.deepEqual(f.failed(), [], 'no command failed');
}

const CASES: { name: string; run(f: Fixture): Promise<void> }[] = [
  { name: '/status', run: f => answered(f, f.outlet.message('c1', '/status'), ['**heya 状态**']) },
  { name: '/new', async run(f) {
    await answered(f, f.outlet.message('c1', '/new'), ['好，等这一轮和待处理的审批、提问结束后，先让旧会话写交接摘要，再换新会话。']);
    assert.equal(f.store.currentAgentSession('main')!.pendingAction, 'new');
  } },
  { name: '/model', async run(f) {
    await answered(f, f.outlet.message('c1', '/model claude-opus-5-5'), ['好，模型换成 claude-opus-5-5。等这一轮结束后用原会话重启 heya，上下文保留。']);
    const session = f.store.currentAgentSession('main')!;
    assert.deepEqual([session.model, session.pendingAction], ['claude-opus-5-5', 'restart']);
  } },
  { name: '/effort', async run(f) {
    await answered(f, f.outlet.message('c1', '/effort high'), ['好，思考档位换成 high。等这一轮结束后用原会话重启 heya，上下文保留。']);
    const session = f.store.currentAgentSession('main')!;
    assert.deepEqual([session.effort, session.pendingAction], ['high', 'restart']);
  } },
  { name: '/stop', async run(f) {
    // A turn runs for an earlier message.
    await f.accept(f.outlet.message('m1', '跑个长任务'));
    await f.router.pump();
    const [running] = f.store.inFlightAgentRequests('main');
    assert.equal(running.status, 'sending');
    await answered(f, f.outlet.message('c1', '/stop'), ['⏹ 已按你的 /stop 停下这一轮。'], true);
    assert.deepEqual(f.keys, [['esc']]);
    assert.equal(f.store.agentRequest(running.requestId)!.status, 'uncertain');
  } },
  { name: '/tasks', run: f => answered(f, f.outlet.message('c1', '/tasks'), ['现在没有任务会话（最近 24 小时也没有）。']) },
  { name: '/stop <n>', async run(f) {
    const task = f.store.createAgentTask({ title: '跑测试', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: f.outlet.outlet }, id => `任务 #${id}`);
    await answered(f, f.outlet.message('c1', `/stop ${task.id}`), [`⏹ 已停止任务 #${task.id}，heya 会收到通知。`], true);
    assert.equal(f.store.agentTask(task.id)!.status, 'stopped');
  } },
  { name: 'a quoted 批准', async run(f) {
    const approval = f.approval();
    const message = f.outlet.message('c1', '批准', approval.platformId);
    if (f.outlet.via === 'app') { await chatted(f, message); assert.equal(f.store.approval(approval.id)!.status, 'pending'); return; }
    await answered(f, message, ['✅ 已按你的回复批准'], false,
      { text: '✅ 已批准', data: { target: 'approval', targetId: approval.id, status: 'approved', via: f.outlet.via } }, 'approval');
    assert.equal(f.store.approval(approval.id)!.status, 'approved');
  } },
  { name: 'a quoted 拒绝', async run(f) {
    const approval = f.approval();
    const message = f.outlet.message('c1', '拒绝，先备份', approval.platformId);
    if (f.outlet.via === 'app') { await chatted(f, message); assert.equal(f.store.approval(approval.id)!.status, 'pending'); return; }
    await answered(f, message, ['❌ 已按你的回复拒绝'], false,
      { text: '❌ 已拒绝：先备份', data: { target: 'approval', targetId: approval.id, status: 'rejected', via: f.outlet.via } }, 'approval');
    assert.equal(f.store.approval(approval.id)!.status, 'rejected');
    assert.equal(f.store.approvalReason(approval.id), '先备份');
  } },
  { name: 'a quoted answer to a question', async run(f) {
    const question = f.question();
    const message = f.outlet.message('c1', '先修支付', question.platformId);
    if (f.outlet.via === 'app') { await chatted(f, message); assert.equal(f.store.agentQuestion(question.id)!.status, 'pending'); return; }
    // Answered where it was asked: no notice of its own.
    await answered(f, message, [], false,
      { text: '✅ 已回答：先修支付', data: { target: 'question', targetId: question.id, index: 0, status: 'answered', via: f.outlet.via, answer: '先修支付' } }, 'question');
    assert.deepEqual(f.store.agentQuestion(question.id)!.answers, [{ selected: [], done: true, text: '先修支付' }]);
  } },
  { name: 'an unquoted answer to the one waiting question', async run(f) {
    const question = f.question();
    const message = f.outlet.message('c1', '先修登录');
    if (f.outlet.via === 'app') { await chatted(f, message); assert.equal(f.store.agentQuestion(question.id)!.status, 'pending'); return; }
    await answered(f, message, ['✅ 已把你这句话作为提问的回答'], false,
      { text: '✅ 已回答：先修登录', data: { target: 'question', targetId: question.id, index: 0, status: 'answered', via: f.outlet.via, answer: '先修登录' } }, 'question');
    assert.deepEqual(f.store.agentQuestion(question.id)!.answers, [{ selected: [], done: true, text: '先修登录' }]);
  } },
];

for (const outlet of OUTLETS) for (const { name, run } of CASES)
  test(`${outlet.name}: ${name} is taken in one transaction, its in event before what it leads to`, t => run(fixture(t, outlet)));

for (const outlet of OUTLETS) test(`${outlet.name}: a failure while answering leaves nothing; the same request ID then takes effect once`, async t => {
  const app = outlet.via === 'app';
  // In the App the typed words are a new message: queued, deciding and answering
  // nothing, so no notice is written and only the acceptance can fail.
  const queued = (f: Fixture, message: InboundMessage, untouched: () => boolean) => () =>
    f.store.agentRequest(message.requestId)?.status === 'queued' && untouched();
  const scenarios = ([
    ['a quoted 批准', 'enqueue', f => {
      const approval = f.approval();
      return { message: outlet.message('d1', '批准', approval.platformId), done: () => f.store.approval(approval.id)!.status === 'approved' };
    }],
    ['a quoted 批准', 'recordRequest', f => {
      const approval = f.approval(), message = outlet.message('d1', '批准', approval.platformId);
      return { message, done: app ? queued(f, message, () => f.store.approval(approval.id)!.status === 'pending')
        : () => f.store.approval(approval.id)!.status === 'approved' };
    }],
    ['/new', 'enqueue', f => ({ message: outlet.message('d1', '/new'), done: () => f.store.currentAgentSession('main')!.pendingAction === 'new' })],
    ['an unquoted answer', 'enqueue', f => {
      const question = f.question();
      return { message: outlet.message('d1', '先修登录'), done: () => f.store.agentQuestion(question.id)!.status === 'answered' };
    }],
    ['a quoted answer', 'recordRequest', f => {
      const question = f.question(), message = outlet.message('d1', '先修支付', question.platformId);
      return { message, done: app ? queued(f, message, () => f.store.agentQuestion(question.id)!.status === 'pending')
        : () => f.store.agentQuestion(question.id)!.status === 'answered' };
    }],
  ] as [string, 'enqueue' | 'recordRequest', (f: Fixture) => { message: InboundMessage; done(): boolean }][])
    .filter(([name, method]) => !app || method === 'recordRequest' || name === '/new');
  for (const [name, method, setup] of scenarios) {
    const f = fixture(t, outlet), { message, done } = setup(f), label = `${name}, ${method} failing`;
    const before = f.snapshot();
    f.failOnce(method);
    await assert.rejects(f.accept(message), new RegExp(`injected failure in ${method}`), label);
    // No in event, no notice, no decision or answer, no acceptance, no event ID used up.
    assert.deepEqual(f.snapshot(), before, label);
    assert.equal(done(), false, label);
    // The App resends under the same client ID.
    await f.accept(message);
    assert.equal(done(), true, label);
    assert.equal(f.store.hasRequest(message.requestId), true, label);
    assert.equal(f.inEvents(message.requestId), 1, label);
    const taken = f.snapshot();
    await f.accept(message);
    assert.deepEqual(f.snapshot(), taken, `${label}: taken once`);
  }
});

for (const outlet of OUTLETS) test(`${outlet.name}: a message that is neither a command nor an answer: answering writes nothing, its one in event comes with its request`, async t => {
  const f = fixture(t, outlet);
  // An approval waits here, another was decided, and two questions wait, so typed words answer neither.
  f.approval();
  const decided = f.approval();
  assert.ok(f.store.decideApproval(decided.id, 'approve', OWNER, OWNER));
  f.question();
  f.question();
  for (const message of [outlet.message('x1', '帮我查下明天的天气'), outlet.message('x2', '批准'), outlet.message('x3', '批准', decided.platformId),
    outlet.message('x4', '这个呢', 'msg-unrelated'), outlet.message('x5', '/compact'), outlet.message('x6', '/status please')]) {
    const before = f.changes();
    assert.equal(f.router.answer(message), false, message.content);
    assert.equal(f.changes(), before, `${message.content}: no write`);
  }
  // Through acceptMessage: the transaction rolls back, and entering the main session writes the in event.
  const message = outlet.message('m1', '帮我查下明天的天气');
  const { watermark } = f.store.eventBounds(), before = f.snapshot(), seen: number[] = [];
  const enqueue = f.store.enqueueAgentRequest.bind(f.store);
  f.store.enqueueAgentRequest = (input, now) => {
    seen.push(f.inEvents(message.requestId));
    enqueue(input, now);
    seen.push(f.inEvents(message.requestId));
  };
  await f.accept(message);
  assert.deepEqual(seen, [0, 1], 'no in event until the request is queued, then one');
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => [request.requestId, request.destination]), [[message.requestId, outlet.outlet]]);
  assert.equal(f.store.hasRequest(message.requestId), true);
  // The rolled-back event used up no ID.
  assert.deepEqual(f.store.eventsAfter(watermark, 10).map(event => [event.id, event.kind, event.requestId]), [[watermark + 1, 'in', message.requestId]]);
  const after = f.snapshot();
  assert.deepEqual(Object.keys(after).filter(table => JSON.stringify(after[table]) !== JSON.stringify(before[table])),
    ['accepted_requests', 'agent_requests', 'conversation_events', 'request_destinations', 'sqlite_sequence']);
});

for (const outlet of OUTLETS) test(`${outlet.name}: the one change a false answer makes is marking an expired approval or question expired, its decision with it, which the rollback may drop`, async t => {
  const f = fixture(t, outlet), past = Date.now() - 1;
  const approval = f.approval(), question = f.question();
  f.store.db.prepare('UPDATE approvals SET expiresAt=? WHERE id=?').run(past, approval.id);
  f.store.db.prepare('UPDATE agent_questions SET expiresAt=? WHERE id=?').run(past, question.id);
  for (const [message, status] of [[outlet.message('x1', '批准', approval.platformId), () => f.store.approval(approval.id)!.status],
    [outlet.message('x2', '先修支付', question.platformId), () => f.store.agentQuestion(question.id)!.status]] as const) {
    const before = f.changes(), { watermark } = f.store.eventBounds();
    assert.equal(f.router.answer(message), false, message.content);
    // The mark, its decision event and, on Discord, the edit of its message. The
    // App's typed words try no decision or answer, so they mark nothing.
    assert.deepEqual([f.changes() - before, status()], outlet.outlet === 'app' ? [0, 'pending'] : [3, 'expired'], message.content);
    assert.deepEqual(f.store.eventsAfter(watermark, 10).map(event => [event.kind, event.outlet, event.data?.status, event.data?.via]),
      outlet.outlet === 'app' ? [] : [['decision', outlet.outlet, 'expired', 'timeout']], message.content);
  }
  // Rolled back with the rest, the mark is not missed: nothing decides or answers them, and the counts leave them out.
  const fresh = f.approval(), stale = f.question();
  f.store.db.prepare('UPDATE approvals SET expiresAt=? WHERE id=?').run(past, fresh.id);
  f.store.db.prepare('UPDATE agent_questions SET expiresAt=? WHERE id=?').run(past, stale.id);
  const { watermark } = f.store.eventBounds();
  for (const message of [outlet.message('m1', '批准', fresh.platformId), outlet.message('m2', '先修支付', stale.platformId)]) await f.accept(message);
  // On Discord each brings what it quotes; the App's quotes are its own.
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.content.split('\n\n[用户引用] ')[0]), ['批准', '先修支付'], 'new messages for the agent');
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.content.includes('\n\n[用户引用] 用户在 Discord 上引用回复的是 heya 之前发的这条：\n> ')),
    outlet.outlet === 'app' ? [false, false] : [true, true]);
  // Their decisions went with the rolled-back marks.
  assert.deepEqual(f.store.eventsAfter(watermark, 10).map(event => event.kind), ['in', 'in']);
  assert.deepEqual(f.store.agentPendingCounts(), { approvals: 0, questions: 0, queued: 2 });
  assert.equal(f.store.approval(fresh.id)!.decidedAt, null);
  assert.equal(f.store.decideApproval(fresh.id, 'approve', OWNER, OWNER), false);
  assert.equal(f.store.agentQuestion(stale.id)!.answeredAt, null);
  assert.ok(!f.store.list().some(row => /已按你的回复|已把你这句话/.test(row.content)), 'nothing decided or answered');
});

test('Store.transaction: the outermost call holds BEGIN IMMEDIATE, an inner one is a savepoint an error rolls back alone; cleanup cannot nest', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-accept-atomic-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const notes = () => store.db.prepare("SELECT key FROM metadata WHERE key LIKE 'note-%' ORDER BY key").all().map(row => String(row.key));
  store.transaction(() => {
    store.metadata('note-1', 1);
    assert.throws(() => store.transaction(() => { store.metadata('note-2', 2); throw new Error('inner failure'); }), /inner failure/);
    store.transaction(() => store.metadata('note-3', 3));
    assert.equal(store.db.isTransaction, true);
  });
  assert.equal(store.db.isTransaction, false);
  assert.deepEqual(notes(), ['note-1', 'note-3']);
  assert.throws(() => store.transaction(() => {
    store.metadata('note-4', 4);
    store.transaction(() => store.metadata('note-5', 5));
    throw new Error('outer failure');
  }), /outer failure/);
  assert.deepEqual(notes(), ['note-1', 'note-3']);
  // It deletes files after its commit, so inside a transaction it fails before doing anything.
  assert.throws(() => store.transaction(() => store.cleanup(Date.now(), '2026-10-23')), /within a transaction/);
  assert.equal(store.db.isTransaction, false);
  // Back at the outermost level.
  store.transaction(() => store.metadata('note-6', 6));
  assert.deepEqual(notes(), ['note-1', 'note-3', 'note-6']);
});
