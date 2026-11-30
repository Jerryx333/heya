import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_ROTATE, HANDOFF_OUTLET, HANDOFF_PROMPT } from '../src/agent/rotation.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';
import { appCodeHash, Store, type AgentSession, type NewAgentRequest } from '../src/store/index.ts';
import { call, deviceKey, signedHeaders, stream, until, type Reply, type Stream } from './app-helpers.ts';

// The owner's new message interrupting a turn that waits on the owner
// (docs/design.md「防误操作」), as the App sees it (docs/app-api.md): the real App
// channel over HTTP and its event stream, the router with a fake herdr, and the
// agent's hook events written to the spool as its hooks write them.

const OWNER = '480012345678901234', HOME = '480098765432109876';
const T0 = Date.parse('2026-10-23T03:00:00Z');
const VOIDED = '没回答，这条命令没有执行';
const ENDED = '这轮已经结束，现在回答会作为新消息发给 heya';
const ASK = [{ question: '用哪个方案？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }];
type Json = Record<string, unknown>;
// What the App's paired device adds under the owner's words.
const onDevice = (text: string) => text;

const dm = (id: string, content: string, replyToId?: string): InboundMessage =>
  ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content, ...(replyToId ? { replyToId } : {}) });
const result = (reply: Reply) => [reply.status, reply.json];
// An event as the App gets it, without its ID and time.
const bare = ({ id: _id, createdAt: _at, ...event }: Json) => event;

async function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-interrupt-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  let clock = T0;
  const app = new AppChannel({ store, config: { port: 0 }, now: () => clock, log: () => {},
    startedAt: T0 - 120_000, heartbeatMs: 60_000, pushMs: 20, statusMs: 50 });
  const port = await app.start();
  // Main sessions as heya starts them, each with its hook token; the first one is talking already.
  const tokens = new Map<number, string>();
  const start = () => {
    const token = generateAgentToken();
    const row = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: `heya-main-${tokens.size + 1}`, cwd: home,
      tokenHash: hashAgentToken(token) }, clock);
    tokens.set(row.id, token);
    store.setAgentSessionStatus(row.id, 'active', clock);
    return row;
  };
  store.updateAgentSessionIds(start().id, { sessionId: 'sess-1', paneId: 'pane-1' });
  // In order: what was queued for the main session, what reached herdr and the
  // session manager, the rotation as the store and the App were told of it.
  const timeline: string[] = [];
  // heya types the delivery marker after what it sends; the timeline keeps the words.
  const label = (text: string) => { const words = withoutMarker(text); return words === HANDOFF_PROMPT ? 'HANDOFF' : words; };
  const enqueue = store.enqueueAgentRequest.bind(store), begin = store.beginAppRotation.bind(store), record = store.recordRotation.bind(store);
  t.mock.method(store, 'enqueueAgentRequest', (input: NewAgentRequest, now?: number) => {
    timeline.push(`queued:${input.destination === HANDOFF_OUTLET ? 'HANDOFF' : input.content}`);
    return enqueue(input, now);
  });
  t.mock.method(store, 'beginAppRotation', (id: number, reason: 'new' | 'context' | 'idle') => {
    timeline.push(`beginAppRotation:${reason}`);
    begin(id, reason);
  });
  t.mock.method(store, 'recordRotation', (id: number, reason: string, now?: number) => {
    timeline.push(`recordRotation:${reason}`);
    record(id, reason, now);
  });
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: () => {},
    rotate: DEFAULT_ROTATE, sessionState: state => { timeline.push(`state:${state.state}`); app.publishSession(state); },
    herdr: {
      async prompt(name, text) { timeline.push(`prompt:${name}:${label(text)}`); },
      async getAgent() { return { pane_id: 'pane-1', agent_status: 'working' }; },
      async sendKeys(name, keys) { timeline.push(`keys:${name}:${keys.join(',')}`); },
    },
    sessions: {
      async ensure() {
        const session = store.currentAgentSession('main') ?? start();
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session: AgentSession) { timeline.push(`end:${session.agentName}`); store.setAgentSessionStatus(session.id, 'ended', clock); },
    } });
  const core = { async submit() { throw new Error('the owner\'s messages belong to the main session'); } };
  const accept = (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [HOME], HOME, router);
  // The daemon's part: the App's messages go through acceptMessage, again and again.
  let admitting = true;
  const loop = (async () => {
    while (admitting) {
      try { await app.receive(accept); } catch { /* A failed admission is the test's to see. */ }
      await delay(5);
    }
  })();
  // A device as `heya app pair` leaves it.
  const key = deviceKey(), deviceId = randomBytes(16).toString('base64url'), code = randomBytes(24).toString('base64url');
  store.createAppPairing(appCodeHash(code), clock + 300_000, clock);
  store.claimAppPairing(appCodeHash(code), { id: deviceId, name: 'Test iPhone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, clock);
  store.setAppDeviceStatus(deviceId, 'active');
  const streams: Stream[] = [];
  t.after(async () => {
    admitting = false;
    await loop;
    for (const open of streams) open.close();
    await app.close();
    store.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const request = (method: string, path: string, body?: Json) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    return call(port, method, path, signedHeaders(key, method, path, { device: deviceId, timestamp: clock, body: text }), text);
  };
  // A message typed in the App.
  const say = (text: string, quote?: Json) => request('POST', '/api/messages', { clientId: randomUUID(), text, ...(quote ? { quote } : {}) });
  const spool = join(home, 'agent', 'spool');
  let serial = 0, calls = 0;
  // A hook event of the current main session, as its hook writes it to the spool.
  const hook = (event: string, payload: Json) => {
    const session = store.currentAgentSession('main')!;
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`), JSON.stringify({ v: 1, event, token: tokens.get(session.id),
      receivedAt: clock, payload: { session_id: session.sessionId ?? `sess-${session.id}`, ...payload } }), { mode: 0o600 });
  };
  const own = () => `agent:${store.currentAgentSession('main')!.id}:sess-1`;
  return {
    store, router, timeline, request, say, hook, accept,
    now: () => clock, advance: (ms: number) => { clock += ms; },
    // What the agent's hooks make while its turn waits on the owner: an approval, a question.
    approval: (to: string) => store.createApproval(`${own()}:toolu_${++calls}`, 'Bash', { command: 'git push -f origin main' }, to, 600_000, clock),
    question: (to: string) => store.createAgentQuestion({ callId: `${own()}:q:${++calls}`, logical: 'main', destination: to, kind: 'ask', questions: ASK }, 600_000, clock),
    // An App message becomes the main session's turn: sent, then confirmed as prompt `promptId`.
    async begin(text: string, promptId: string): Promise<string> {
      assert.equal((await say(text)).status, 200);
      await router.pump();
      hook('UserPromptSubmit', { prompt: submitted(store, 'main', onDevice(text)), prompt_id: promptId });
      await router.pump();
      const batch = store.inFlightAgentRequests('main');
      assert.deepEqual(batch.map(item => [item.content, item.status]), [[onDevice(text), 'sent']]);
      return batch[0].batchId!;
    },
    async events(): Promise<Stream> {
      const open = await stream(port, '/api/events', signedHeaders(key, 'GET', '/api/events', { device: deviceId, timestamp: clock }));
      streams.push(open);
      return open;
    },
    // The pending counts and the session states a stream was told, in order.
    counts: (open: Stream) => open.frames().filter(frame => frame.event === 'pending').map(frame => (frame.data as { count: number }).count),
    states: (open: Stream) => open.frames().filter(frame => frame.event === 'session').map(frame => frame.data),
  };
}

test('app and interrupt: the cards an interrupt ended answer 409 voided and ended; pending drops them, the stream pushes the new count, and answering again is a new message', async t => {
  const f = await setup(t);
  const batchId = await f.begin('帮我推一下', 'p1');
  const approval = f.approval('app'), question = f.question('app');
  const open = await f.events();
  await until(() => f.counts(open).length, 'the pending snapshot');
  assert.deepEqual((await f.request('GET', '/api/pending')).json, { items: [
    { target: 'approval', id: approval.id, outlet: 'app', createdAt: approval.createdAt, expiresAt: approval.expiresAt, eventId: 3, approval: { id: approval.id, tool: 'Bash', preview: '{"command":"git push -f origin main"}', command: 'git push -f origin main', expiresAt: approval.expiresAt,
      full: { fields: [{ name: 'command', value: 'git push -f origin main' }] } } },
    { target: 'question', id: question.id, index: 0, outlet: 'app', createdAt: question.createdAt, expiresAt: question.expiresAt, eventId: 4, question: { id: question.id, index: 0, kind: 'ask', item: ASK[0], expiresAt: question.expiresAt }, answered: false },
  ] });
  // Words typed in the Discord DM, quoting nothing, while heya waits in the App: a new message, so it interrupts.
  await f.accept(dm('1300000000000000001', '先别推'));
  assert.equal(f.store.agentInterrupt(batchId)?.requestId, 'discord:1300000000000000001');
  await f.router.pump();
  assert.deepEqual(f.timeline.filter(entry => entry.startsWith('keys:')), ['keys:heya-main-1:esc']);
  // The App hears of it as events: the message, then what became of the two cards, decided by heya itself.
  await until(() => open.events().length === 3, 'the message and the two decisions');
  assert.deepEqual(open.events().map(bare), [
    { kind: 'in', outlet: 'discord-dm', text: '先别推', via: 'discord' },
    { kind: 'decision', outlet: 'app', target: 'approval', targetId: approval.id, status: 'voided', via: 'system', text: VOIDED },
    { kind: 'decision', outlet: 'app', target: 'question', targetId: question.id, status: 'ended', via: 'system', text: ENDED },
  ]);
  // Pressing either card too late: 409 with what became of it, and nothing changes.
  assert.deepEqual(result(await f.request('POST', `/api/approvals/${approval.id}`, { decision: 'approve' })), [409, { error: 'decided', status: 'voided', text: '没回答，这条命令没有执行' }]);
  assert.deepEqual(result(await f.request('POST', `/api/approvals/${approval.id}`, { decision: 'reject', reason: '不推了' })), [409, { error: 'decided', status: 'voided', text: '没回答，这条命令没有执行' }]);
  assert.deepEqual(result(await f.request('POST', `/api/questions/${question.id}`, { index: 0, selected: [0] })), [409, { error: 'decided', status: 'ended', text: '这轮已经结束，现在回答会作为新消息发给 heya' }]);
  assert.deepEqual(result(await f.request('POST', `/api/questions/${question.id}`, { index: 0, text: 'A 吧' })), [409, { error: 'decided', status: 'ended', text: '这轮已经结束，现在回答会作为新消息发给 heya' }]);
  assert.deepEqual([f.store.approval(approval.id)!.status, f.store.agentQuestion(question.id)!.status], ['expired', 'ended']);
  // Gone from the waiting list; the stream was pushed the new count, without anything else happening.
  assert.deepEqual((await f.request('GET', '/api/pending')).json, { items: [] });
  await until(() => f.counts(open).at(-1) === 0, 'the new count');
  assert.deepEqual(f.counts(open), [2, 0]);
  // Answering the question again is a new message quoting it: it answers no card, carries its quote and no handled, and queues.
  assert.equal(f.store.questionReanswerable(question.id), true);
  const quote = { target: 'question', id: question.id, index: 0 };
  assert.equal((await f.say('用哪个方案？\nA', quote)).status, 200);
  await until(() => open.events().length === 4, 'the answer again');
  const { clientId, ...again } = bare(open.events()[3]);
  assert.equal(typeof clientId, 'string');
  assert.deepEqual(again, { kind: 'in', outlet: 'app', text: '用哪个方案？\nA', via: 'app', quote });
  assert.equal(f.store.agentQuestion(question.id)!.status, 'ended');
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.content), ['先别推', onDevice('用哪个方案？\nA')]);
  // The agent takes the deny and ends its turn: both go in, one outlet at a time, the Discord one first.
  f.hook('Stop', { prompt_id: 'p1', last_assistant_message: '好，停下了' });
  await f.router.pump();
  assert.equal(f.store.agentRequest(f.store.agentInterrupt(batchId)!.requestId)!.status, 'sending');
  assert.deepEqual(f.timeline.filter(entry => entry.startsWith('prompt:') || entry.startsWith('keys:')),
    [`prompt:heya-main-1:${onDevice('帮我推一下')}`, 'keys:heya-main-1:esc', 'prompt:heya-main-1:先别推']);
});

test('app and interrupt: handled on in events is what the contract names: command, approval (a quoted Discord reply), question; the App\'s typed words get none', async t => {
  const f = await setup(t);
  // An approval and a question waiting in the owner's Discord DM, answered there.
  const approval = f.approval(OWNER);
  f.store.db.prepare("UPDATE outbox SET status='sent', platformId='msg-approval' WHERE approvalId=?").run(approval.id);
  await f.accept(dm('1300000000000000001', '批准', 'msg-approval'));
  const question = f.question(OWNER);
  await f.accept(dm('1300000000000000002', 'B'));
  assert.deepEqual([f.store.approval(approval.id)!.status, f.store.agentQuestion(question.id)!.status], ['approved', 'answered']);
  // In the App: a command, then words that would have decided the approval on Discord.
  assert.equal((await f.say('/status')).status, 200);
  assert.equal((await f.say('批准')).status, 200);
  const events = ((await f.request('GET', '/api/history')).json as { events: Json[] }).events.reverse();
  assert.deepEqual(events.filter(event => event.kind === 'in').map(event => [event.outlet, event.text, event.handled]), [
    ['discord-dm', '批准', 'approval'], ['discord-dm', 'B', 'question'], ['app', '/status', 'command'], ['app', '批准', undefined]]);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.content), [onDevice('批准')]);
});

test('app and interrupt: with /new waiting, the interrupted turn ends first; then the handoff goes alone, the rotation is recorded, and only then the new message goes to the new session', async t => {
  const f = await setup(t);
  const batchId = await f.begin('帮我推一下', 'p1');
  const approval = f.approval('app'), question = f.question('app');
  // /new while heya waits: a command, which interrupts nothing; the session is changed once this turn is over.
  assert.equal((await f.say('/new')).status, 200);
  assert.deepEqual([f.store.approval(approval.id)!.status, f.store.agentInterrupt(batchId)], ['pending', undefined]);
  const open = await f.events();
  await until(() => f.counts(open).length && f.states(open).length, 'the snapshots');
  // Then words: they interrupt the turn; Esc goes out.
  assert.equal((await f.say('先别推')).status, 200);
  assert.equal(f.store.agentInterrupt(batchId)?.open, true);
  await f.router.pump();
  // The agent takes the deny and ends its turn: it ends interrupted, and in the same pass the rotation begins: the handoff goes alone.
  f.hook('Stop', { prompt_id: 'p1', last_assistant_message: '好，停下了' });
  await f.router.pump();
  assert.equal(f.store.agentRequestsInBatch(batchId)[0].status, 'interrupted');
  const handoff = f.store.inFlightAgentRequests('main');
  assert.deepEqual(handoff.map(request => request.destination), [HANDOFF_OUTLET]);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.content), [onDevice('先别推')]);
  // The handoff turn is never interrupted: a message now waits for the new session, even while that turn waits on the owner.
  f.hook('UserPromptSubmit', { prompt: submitted(f.store, 'main', HANDOFF_PROMPT), prompt_id: 'p2' });
  await f.router.pump();
  const late = f.approval('app');
  assert.equal((await f.say('还有这个')).status, 200);
  assert.equal(f.store.agentInterrupt(handoff[0].batchId!), undefined);
  assert.deepEqual(result(await f.request('POST', `/api/approvals/${late.id}`, { decision: 'approve' })), [200, { status: 'approved' }]);
  assert.equal(f.store.questionReanswerable(question.id), true);
  // The summary is written: the old session ends, the rotation is recorded, and the waiting messages go to the new session.
  f.hook('Stop', { prompt_id: 'p2', last_assistant_message: '交接摘要：老板让先别推。' });
  await f.router.pump();
  assert.deepEqual(f.timeline, [
    'queued:帮我推一下', `prompt:heya-main-1:${onDevice('帮我推一下')}`,
    'queued:先别推', 'keys:heya-main-1:esc',
    'beginAppRotation:new', 'state:rotating', 'queued:HANDOFF', 'prompt:heya-main-1:HANDOFF',
    'queued:还有这个',
    'end:heya-main-1', 'recordRotation:new', 'state:ready', `prompt:heya-main-2:${onDevice('先别推')}\n\n${onDevice('还有这个')}`,
  ]);
  // The App was told the same: rotating, then ready, then the rotation as a lasting event after the question ended,
  // which is how it knows the question can no longer be answered again; the store agrees.
  await until(() => f.states(open).length === 3, 'ready');
  assert.deepEqual(f.states(open), [{ state: 'ready' }, { state: 'rotating', reason: 'new' }, { state: 'ready' }]);
  const events = open.events();
  const ended = events.findIndex(event => event.kind === 'decision' && event.targetId === question.id);
  const rotated = events.findIndex(event => event.kind === 'session');
  assert.deepEqual([events[ended].status, events[rotated].reason], ['ended', 'new']);
  assert.ok(ended < rotated);
  assert.equal(f.store.questionReanswerable(question.id), false);
  assert.deepEqual(f.counts(open), [2, 0, 1, 0]);
});

test('app images: image message interrupts a waiting main turn and claims its image in the admission transaction', async t => {
  const f = await setup(t), batchId = await f.begin('看一下', 'image-prompt');
  f.question('app');
  const m = { id: `app:${randomUUID()}`, requestId: '', authorId: 'image-device', dm: false, via: 'app' as const, content: '再看看图', attachments: [] as string[] };
  m.requestId = m.id;
  // Taking the message checks the image against the real clock.
  const image = f.store.uploadAppAttachment(m.authorId, Buffer.from('GIF89a'), 'image/gif', Date.now());
  m.attachments.push(image.id);
  await f.accept(m);
  assert.equal(f.store.agentInterrupt(batchId)?.requestId, m.requestId);
  assert.equal(f.store.appAttachment(image.id)?.usedBy, m.requestId);
  assert.equal(f.store.agentRequest(m.requestId)?.content, `再看看图\n\n[用户发来的图片] ${image.path}`);
  const event = f.store.eventsAfter(0,100).find(e => e.requestId === m.requestId)!;
  assert.equal(event.text, '再看看图'); assert.equal(JSON.stringify(event).includes(image.path), false);
  await f.router.pump();
  assert.ok(f.timeline.some(line => line === 'keys:heya-main-1:esc'));
});
