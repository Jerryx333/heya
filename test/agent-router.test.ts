import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter, type AgentRouterDeps } from '../src/agent/router.ts';
import { closeStartTerminal, noteStartPrompt } from '../src/agent/start-batch.ts';
import { HerdrError, type HerdrAgent } from '../src/agent/herdr.ts';
import { deliverComposed } from '../src/agent/send-batch.ts';
import { DELIVERY_NOTE } from '../src/agent/delivery.ts';
import { AgentSessionManager, type AgentSessionResult, type FirstPrompt } from '../src/agent/session.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { waitObservation } from '../src/agent/task-wait-observation.ts';
import { nativeAware } from '../src/daemon/native.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store, taskLogical } from '../src/store/index.ts';

const SECRET = 'fake-router-SECRET-private-message';
const TOKEN = 'fake-router-SECRET-hook-token';
const OWNER = 'owner', CHANNEL = 'home-channel';
const message = (id: string, content = SECRET, dm = true): InboundMessage => ({
  id, requestId: `discord:${id}`, authorId: OWNER, content, dm, ...(dm ? {} : { channelId: CHANNEL }),
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(t: TestContext, homeChannelId: string | null = CHANNEL, kind: 'claude' | 'codex' = 'claude') {
  const home = mkdtempSync(join(tmpdir(), 'heya-agent-router-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  const session = store.createAgentSession({ logical: 'main', kind, agentName: 'heya-main',
    cwd: home, tokenHash: hashAgentToken(TOKEN) }, 1);
  store.updateAgentSessionIds(session.id, { sessionId: 'session-1', paneId: 'pane-1' });
  store.setAgentSessionStatus(session.id, 'active', 2);
  const logs: string[] = [], prompts: { name: string; text: string }[] = [], ensures: string[] = [], gets: string[] = [];
  const closed: string[] = [], keys: string[][] = [], reads: string[] = [];
  let clock = 100, serial = 0;
  let result: AgentSessionResult = { state: 'ready', session: store.currentAgentSession('main')!, agentName: session.agentName };
  let agent: HerdrAgent | undefined = { pane_id: 'pane-1', agent_status: 'working' };
  // The start's terminal: closing it ends it; a terminal that stays live cannot be confirmed gone.
  let terminal: string | undefined = 'pane-1';
  let closeError: Error | undefined, paneError: Error | undefined, screen = '';
  let onPrompt = async (_name: string, _text: string) => {};
  let onEnsure = async () => {};
  let onGet = async () => {};
  let onKeys = async () => {};
  // A fake session manager's start: the test may run the offered first prompt itself and
  // answer with whatever the real one would (starting, exited...).
  let onStart: ((first: FirstPrompt | undefined, logical: string) => Promise<AgentSessionResult>) | undefined;
  const deps: AgentRouterDeps = {
    home, store, ownerUserId: OWNER, homeChannelId: homeChannelId ?? undefined,
    now: () => clock, log: line => { logs.push(line); },
    herdr: {
      async prompt(name, text) { prompts.push({ name, text }); await onPrompt(name, text); },
      async getAgent(name) { gets.push(name); await onGet(); return agent; },
      async closeWorkspace(id) { if (closeError) throw closeError; closed.push(id); terminal = undefined; },
      async paneTerminal() { if (paneError) throw paneError; return terminal; },
      async readAgent(name) { reads.push(name); return screen; },
      async sendKeys(_name, pressed) { keys.push(pressed); await onKeys(); },
    },
    sessions: { async ensure(logical = 'main', first?: FirstPrompt) {
      ensures.push(logical); await onEnsure();
      if (onStart) return onStart(first, logical);
      // The real manager answers with the session row as it is now, not as the fixture began.
      return result.state === 'ready' ? { ...result, session: store.currentAgentSession(logical) ?? result.session } : result;
    } },
  };
  const router = new AgentRouter(deps);
  const spool = join(home, 'agent', 'spool');
  // Body without the delivery marker and its note.
  const body = (text: string) => text.replace(/\n(?:（下一行是传输记号，不用回应，也不要复述）\n)?\[heya-delivery:v1:[0-9a-f]{32}\]$/, '');
  let turns = 0, pendingTurn: string | undefined;
  const event = (event: 'Stop' | 'StopFailure' | 'UserPromptSubmit' | 'SessionStart', payload: Record<string, unknown>, gen?: number, token = TOKEN, receivedAt = clock) => {
    // A real TUI submits what heya typed, marker included, and reports the turn's
    // prompt ID on the Stop. `markerless: true` / an explicit empty `prompt_id`
    // keep a test able to send a submission that is not the batch's.
    const batch = store.inFlightAgentRequests('main')[0];
    const markers = batch?.batchId ? store.agentDeliveryMarkers(batch.batchId) : [];
    if (event === 'UserPromptSubmit') {
      const prompt = String(payload.prompt ?? '');
      const withMarker = payload.markerless !== true && markers.length && !prompt.includes('[heya-delivery:')
        ? `${prompt}\n\n${markers.at(-1)}` : prompt;
      const id = 'prompt_id' in payload ? payload.prompt_id : `turn-${++turns}`;
      if (typeof id === 'string' && id) pendingTurn = id;
      payload = { ...payload, prompt: withMarker, prompt_id: id };
    } else if (!('prompt_id' in payload)) {
      const id = pendingTurn ?? batch?.promptId;
      if (id) payload = { ...payload, prompt_id: id };
      pendingTurn = undefined;
    }
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`), JSON.stringify({
      v: 1, event, token, receivedAt, ...(gen === undefined ? {} : { gen }), payload: { session_id: 'session-1', ...payload },
    }), { mode: 0o600 });
  };
  const rows = () => store.db.prepare('SELECT sourceReplyId,toUser,content,replyTo,chunk,chunks FROM outbox ORDER BY id').all();
  const request = (id: string) => store.agentRequest(`discord:${id}`)!;
  const statuses = (...ids: string[]) => ids.map(id => request(id).status);
  t.after(() => {
    try {
      assert.ok(!logs.join('\n').includes('SECRET'), 'logs must omit message bodies, exception details and tokens');
      for (const line of logs) assert.ok(Object.keys(JSON.parse(line)).every(key =>
        ['event', 'logical', 'count', 'length', 'result', 'waitedMs', 'batchId', 'sessionRow', 'startGen', 'at', 'stage', 'reason'].includes(key)));
    } finally {
      store.close();
      if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
  return { router, deps, home, store, session, logs, prompts, ensures, gets, closed, keys, reads, rows, event, body, request, statuses,
    setScreen: (value: string) => { screen = value; },
    setPaneError: (value: Error | undefined) => { paneError = value; },
    onKeys: (callback: typeof onKeys) => { onKeys = callback; },
    setResult: (value: AgentSessionResult) => { result = value; },
    setCloseError: (value: Error | undefined) => { closeError = value; },
    setAgent: (value: HerdrAgent | undefined) => { agent = value; },
    setTerminal: (value: string | undefined) => { terminal = value; },
    advance: (ms = 1) => { clock += ms; },
    onPrompt: (callback: typeof onPrompt) => { onPrompt = callback; },
    onEnsure: (callback: typeof onEnsure) => { onEnsure = callback; },
    onGet: (callback: typeof onGet) => { onGet = callback; },
    onStart: (callback: typeof onStart) => { onStart = callback; },
  };
}

test('router: admission persists exact routes/content, is idempotent and leaves caller accounting alone', t => {
  const f = fixture(t);
  const dm = message('dm'), channel = message('channel', 'channel original', false);
  assert.equal(f.router.rootBound(dm), true);
  assert.equal(f.router.rootBound(channel), true);
  assert.equal(f.router.rootBound({ ...channel, channelId: 'other' }), false);
  assert.equal(f.router.rootBound({ ...channel, channelId: undefined }), false);
  assert.equal(f.router.defaultDestination('main'), `channel:${CHANNEL}`);
  f.router.admit(dm);
  f.router.admit(channel);
  const before = f.request('dm');
  f.advance();
  f.router.admit({ ...dm, content: 'changed', dm: false, channelId: CHANNEL });
  assert.deepEqual(f.request('dm'), before);
  assert.deepEqual(['dm', 'channel'].map(id => {
    const row = f.request(id);
    return [row.logical, row.destination, row.replyTo, row.content, row.status];
  }), [['main', OWNER, 'dm', SECRET, 'queued'], ['main', `channel:${CHANNEL}`, 'channel', 'channel original', 'queued']]);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM request_destinations').get()!.n, 0);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM accepted_requests').get()!.n, 0);
});

test('router: no home channel defaults to owner and only DMs bind to root', t => {
  const f = fixture(t, null);
  assert.equal(f.router.defaultDestination('main'), OWNER);
  assert.equal(f.router.rootBound(message('dm')), true);
  assert.equal(f.router.rootBound(message('channel', '', false)), false);
  assert.equal(f.router.rootBound({ ...message('channel', '', false), channelId: undefined }), false);
});

test('router: notice deduplicates keys and supports the session-manager callback', t => {
  const f = fixture(t);
  const notice = (kind: 'blocked' | 'offline', content: string) => f.router.notice(`${kind}:${f.deps.now()}`, content);
  notice('blocked', 'blocked notice');
  notice('blocked', 'ignored duplicate');
  notice('offline', 'offline notice');
  f.router.notice('explicit', 'direct notice', OWNER);
  assert.deepEqual(f.rows().map(row => [row.sourceReplyId, row.toUser, row.content, row.replyTo, row.chunk, row.chunks]), [
    ['agent-notice:blocked:100', `channel:${CHANNEL}`, 'blocked notice', 'agent-notice:blocked:100', 0, 1],
    ['agent-notice:offline:100', `channel:${CHANNEL}`, 'offline notice', 'agent-notice:offline:100', 0, 1],
    ['agent-notice:explicit', OWNER, 'direct notice', 'agent-notice:explicit', 0, 1],
  ]);
});

test('router: ready dispatch preserves the entire prompt and remains sending until hooks', async t => {
  const f = fixture(t), content = ` \t/model literal\n${SECRET}\n\n `;
  await f.router.pump();
  assert.deepEqual(f.ensures, []);
  f.router.admit(message('one', content));
  await f.router.pump();
  assert.deepEqual(f.prompts.map(prompt => ({ ...prompt, text: f.body(prompt.text) })), [{ name: 'heya-main', text: content }]);
  assert.equal(f.request('one').status, 'sending');
  assert.equal(f.request('one').sessionRow, f.session.id);
  assert.ok(f.request('one').batchId);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.ensures, ['main']);
  assert.deepEqual(f.rows(), []);
});

// a new session's first batch goes in with the start, not typed after it. Its
// marker receipt is written against this start's generation before the process runs.
test('router: a new session takes the first batch as its start prompt, claimed only by its marker', async t => {
  const f = fixture(t);
  let carried: string | undefined, gen = 0;
  f.onStart(async first => {
    const row = f.store.currentAgentSession('main')!;
    gen = f.store.beginAgentStart(row.id, f.deps.now());
    carried = await first?.({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.deepEqual(f.prompts, [], 'nothing typed: the words went in at the start');
  assert.equal(f.request('one').status, 'sending');
  assert.ok(carried!.includes(SECRET));
  const marker = /\[heya-delivery:v1:[0-9a-f]{32}\]/.exec(carried!)![0];
  const receipt = f.store.agentDeliveryReceipt(marker)!;
  assert.deepEqual([receipt.status, receipt.sessionRow, receipt.startGen, receipt.logical], ['pending', f.session.id, gen, 'main']);
  assert.ok(f.logs.some(line => JSON.parse(line).result === 'sending:start'));
  // The marked submission claims it; it becomes sent with that turn's ID.
  f.event('UserPromptSubmit', { prompt: 'whatever the owner said' });
  await f.router.pump();
  assert.equal(f.request('one').status, 'sent');
  assert.equal(f.request('one').promptId, 'turn-1');
  assert.equal(f.store.agentDeliveryReceipt(marker)!.status, 'submitted');
  f.event('Stop', { last_assistant_message: '好了' });
  await f.router.pump();
  assert.equal(f.request('one').status, 'answered');
  assert.deepEqual(f.prompts, []);
});

test('router: a start that exits at once takes the batch back, and the next send has a new marker', async t => {
  const f = fixture(t);
  let oldMarker: string | undefined, oldBatch: string | undefined;
  f.onStart(async first => {
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    const text = await first?.({ ...row, startGen: gen });
    oldMarker = /\[heya-delivery:v1:[0-9a-f]{32}\]/.exec(text!)![0];
    oldBatch = f.store.inFlightAgentRequests('main')[0]!.batchId!;
    return { state: 'exited' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'queued');
  assert.equal(f.request('one').batchId, null);
  assert.equal(f.store.agentDeliveryReceipt(oldMarker!)!.status, 'pending');
  assert.ok(f.store.db.prepare('SELECT 1 FROM agent_delivery_requests WHERE marker=? AND requestId=?').get(oldMarker!, 'discord:one'),
    'the old marker keeps its requests');
  assert.ok(f.logs.some(line => JSON.parse(line).result === 'start-requeued'));
  // The next send writes a new marker; the old association stays for a late submission.
  f.onStart(undefined);
  f.advance(1000);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.request('one').status, 'sending');
  assert.notEqual(f.request('one').batchId, oldBatch);
  assert.notEqual(f.store.agentDeliveryMarkers(f.request('one').batchId!)[0], oldMarker);
  assert.equal(f.store.agentDeliveryReceipt(oldMarker!)!.status, 'pending');
});

test('router: a carried batch waits for its start, and its 120 s counts from SessionStart', async t => {
  const f = fixture(t);
  let gen = 0;
  f.onStart(async first => {
    const row = f.store.currentAgentSession('main')!;
    gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first?.({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  // The start has not reported in: the 120 s check does not run, however long it takes.
  f.onStart(async () => ({ state: 'starting' }));
  f.advance(121_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  assert.deepEqual(f.rows(), []);
  // SessionStart reports in; the check counts from here.
  f.event('SessionStart', { source: 'startup' }, gen);
  await f.router.pump();
  assert.equal(f.store.currentAgentSession('main')!.status, 'active');
  f.advance(119_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  assert.deepEqual(f.rows(), []);
  f.advance(2000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.equal(f.rows().length, 1);
});

// A start carrying the first batch, as router.send() starts a new session.
function carriedStart(f: ReturnType<typeof fixture>) {
  let gen = 0;
  f.onStart(async first => {
    const row = f.store.currentAgentSession('main')!;
    gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first?.({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  return () => gen;
}

test('router: a restart puts a carried batch back in the queue when its start never reported', async t => {
  const f = fixture(t), gen = carriedStart(f);
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  assert.ok(gen() > 0);
  // The daemon goes down before that start's SessionStart comes in: the words never
  // reached a start, so the next start takes them, with a new marker.
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  assert.equal(f.request('one').status, 'queued');
  assert.deepEqual(f.rows(), []);
});

// review: a waiting start's process may still be alive (a popup, a login shell), so
// a daemon restart closes its terminal before the batch goes back. A submission naming the
// old marker afterwards claims nothing: the request is queued, and #1014 claims only
// sending or delivery-uncertain requests.
test('router: a restart closes the waiting start\'s terminal before the batch goes back', async t => {
  const f = fixture(t);
  let marker = '', batchId = '';
  f.onStart(async first => {
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    const text = await first?.({ ...row, startGen: gen }) ?? '';
    marker = /\[heya-delivery:v1:[0-9a-f]{32}\]/.exec(text)![0];
    batchId = f.store.inFlightAgentRequests('main')[0]!.batchId!;
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  assert.equal(f.request('one').batchId, batchId);
  assert.deepEqual(f.closed, [], 'nothing is closed while the batch waits');
  await new AgentRouter(f.deps).recover();
  assert.deepEqual(f.closed, ['pane-1'], 'the terminal that carried the words was closed first');
  assert.equal(f.request('one').status, 'queued');
  assert.equal(f.request('one').batchId, null);
  assert.ok(f.logs.some(line => JSON.parse(line).result === 'start-requeued'));
  // The process is gone; a late submission naming the old marker arrives anyway. It is not
  // this queued request's claim, and the next send writes a new marker.
  f.event('UserPromptSubmit', { prompt: `late\n\n${marker}`, markerless: true });
  f.router.ingest();
  assert.equal(f.request('one').status, 'queued');
  assert.equal(f.request('one').batchId, null);
  assert.equal(f.store.agentDeliveryReceipt(marker)!.status, 'submitted');
});

// review: a terminal that cannot be closed (or cannot be confirmed gone) is no
// proof the process is gone. The batch stays sending through the normal watch's retries
// and is reported uncertain once at this start's own limit, never resent.
test('router: a waiting start whose terminal cannot be closed stays sending until its own limit, then is uncertain', async t => {
  const f = fixture(t), gen = carriedStart(f);
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  assert.ok(gen() > 0);
  f.setCloseError(new HerdrError('terminal.kill', 'unavailable', 'down'));
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  assert.equal(f.request('one').status, 'sending', 'a terminal that cannot be closed is no verdict');
  assert.ok(!f.logs.some(line => JSON.parse(line).result === 'start-requeued'), 'not taken back');
  assert.deepEqual(f.rows(), [], 'the owner is not told before this start\'s own limit');
  // A repeated look at a start still starting does not begin another one, so the normal
  // watch keeps retrying the same terminal until that start's limit.
  f.onStart(async () => ({ state: 'starting' }));
  f.advance(600_000);
  await restarted.pump();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.ok(!f.logs.some(line => JSON.parse(line).result === 'start-requeued'), 'not taken back');
  assert.equal(f.rows().length, 1);
  assert.match(String(f.rows()[0]!.content), /不确定 Heya 收到没有/);
});

// review: a failed look at the start (ensure throws) is no proof its process is
// gone. Its terminal is closed first, then the batch goes back.
test('router: a failed ensure closes the start\'s terminal before the batch goes back', async t => {
  const f = fixture(t);
  f.onStart(async first => {
    if (!first) throw new Error('look failed');
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  f.advance(1000);
  await f.router.pump();
  assert.deepEqual(f.closed, ['pane-1'], 'closed before the batch went back');
  assert.equal(f.request('one').status, 'queued');
  assert.ok(f.logs.some(line => JSON.parse(line).result === 'start-requeued'));
});

test('router: a restart reports a carried batch its start reported but never submitted, without resending', async t => {
  const f = fixture(t), gen = carriedStart(f);
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  f.event('SessionStart', { source: 'startup' }, gen());
  await f.router.pump();
  assert.equal(f.store.currentAgentSession('main')!.status, 'active');
  // The process carried the words and reported in, but no submission named the batch.
  // At a restart that is uncertain once, not a requeue: it is never sent again.
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.equal(f.rows().length, 1);
  assert.match(String(f.rows()[0].content), /不确定 Heya 收到没有/);
  // Never sent again: no second start, and it stays uncertain.
  await restarted.pump();
  assert.equal(f.ensures.length, 1);
  assert.equal(f.request('one').status, 'uncertain');
});

// review: a fault after terminal.run may have left the process carrying the
// words. The batch stays sending, gets its 120 s from the start's report, and is
// never typed again.
test('router: a start that may have carried the batch keeps it sending and is never resent', async t => {
  const f = fixture(t);
  let gen = 0;
  f.onStart(async first => {
    if (!first) return { state: 'starting' };
    const row = f.store.currentAgentSession('main')!;
    gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    // terminal.run went in; the poll could not read the terminal.
    return { state: 'offline' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  assert.notEqual(f.request('one').batchId, null);
  assert.deepEqual(f.prompts, []);
  assert.ok(!f.logs.some(line => JSON.parse(line).result === 'start-requeued'), 'not taken back');
  // Its start reports in; from there the usual 120 s decides. No second copy is typed.
  f.event('SessionStart', { source: 'startup' }, gen);
  await f.router.pump();
  f.advance(121_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.deepEqual(f.prompts, []);
});

// review: the main session has no task start limit to fall back on. After the
// same limit with its start still unreported, the batch goes back and the owner hears
// the missing-hook notice once.
test('router: a main start that never reports puts the batch back at the start limit', async t => {
  const f = fixture(t);
  let started = false;
  f.onStart(async first => {
    // Only the first ensure runs a process; later ones look at the same stuck start.
    if (!first || started) return { state: 'starting' };
    started = true;
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  f.advance(9 * 60_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending', 'under the limit it waits');
  f.advance(61_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'queued');
  assert.equal(f.request('one').batchId, null);
  const notices = () => f.rows().filter(row => String(row.sourceReplyId).startsWith('agent-notice:start-expired:'));
  assert.equal(notices().length, 1);
  assert.match(String(notices()[0]!.content), /没收到它的启动事件/);
  // The same start is told once, not on every later pass.
  f.advance(60_000);
  await f.router.pump();
  assert.equal(notices().length, 1);
});

// review: the main session's own start limit closes the terminal before putting the
// batch back; if that terminal cannot be closed, the batch stays sending and is reported
// uncertain once, never requeued or resent.
test('router: at the main start limit an uncloseable terminal is reported uncertain, not requeued', async t => {
  const f = fixture(t);
  let started = false;
  f.onStart(async first => {
    if (!first || started) return { state: 'starting' };
    started = true;
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  f.setCloseError(new HerdrError('terminal.kill', 'unavailable', 'down'));
  f.advance(10 * 60_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.ok(!f.logs.some(line => JSON.parse(line).result === 'start-requeued'), 'not taken back');
  assert.equal(f.rows().filter(row => String(row.sourceReplyId).startsWith('agent-notice:start-expired:')).length, 0,
    'the queued-up notice is only for a batch that really went back');
  assert.equal(f.rows().length, 1);
});

// review: the main session's start limit is each start's own. A clock a first start
// left behind must not expire a later start's batch at once (the shared notReadySince did).
test('router: a later main start is not expired by an earlier start\'s limit', async t => {
  const f = fixture(t);
  const gens: number[] = [];
  f.onStart(async first => {
    if (!first) return { state: 'starting' };
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    gens.push(gen);
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  f.advance(10 * 60_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'queued');
  // Both messages go into a second start, which begins now with its own clock.
  f.router.admit(message('two'));
  await f.router.pump();
  assert.equal(f.request('two').status, 'sending');
  assert.equal(gens.length, 2);
  // The very next pass must not judge it by the first start's clock.
  await f.router.pump();
  assert.equal(f.request('two').status, 'sending');
  f.advance(60_000);
  await f.router.pump();
  assert.equal(f.request('two').status, 'sending', 'a minute into its own start');
  const notices = () => f.rows().filter(row => String(row.sourceReplyId).startsWith('agent-notice:start-expired:'));
  assert.equal(notices().length, 1, 'only the first start hit its limit');
});

// review: a task's carried batch has its own start limit too. A start whose terminal
// cannot be closed (another Mac away, hc down) is reported uncertain at that limit instead of
// staying sending for good, and the task still takes the owner's next message.
test('router: a task start batch that cannot be closed is uncertain at its own limit, and the next message goes in', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '查资料', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' },
    id => `任务 ${id} 的正文`, f.deps.now());
  const logical = taskLogical(task.id), taskToken = hashAgentToken('fake-router-task-token');
  let carries = 0;
  f.onStart(async (first, started) => {
    if (started === 'main') return { state: 'ready', session: f.store.currentAgentSession('main')!, agentName: f.session.agentName };
    let row = f.store.currentAgentSession(started);
    if (!row) {
      row = f.store.createAgentSession({ logical: started, kind: 'claude', agentName: 'heya-task-1', cwd: f.home, tokenHash: taskToken }, f.deps.now());
      f.store.updateAgentSessionIds(row.id, { sessionId: 'task-session', paneId: 'task-pane', workspaceId: 'task-ws' });
    }
    // The first start carries the words and stays starting, as one on a login shell would.
    if (first && carries++ === 0) {
      const gen = f.store.beginAgentStart(row.id, f.deps.now());
      await first({ ...row, startGen: gen });
      return { state: 'starting' };
    }
    // The replacement start is up: the next words are typed into it as usual.
    return first ? { state: 'ready', session: row, agentName: row.agentName } : { state: 'starting' };
  });
  await f.router.pump();
  const carried = f.store.inFlightAgentRequests(logical)[0]!;
  assert.equal(carried.status, 'sending');
  // That start's terminal cannot be closed now (another Mac away, or hc unreachable).
  f.setCloseError(new HerdrError('workspace close', 'machine_unavailable', 'down'));
  f.advance(10 * 60_000);
  await f.router.pump();
  assert.equal(f.store.agentRequest(carried.requestId)!.status, 'uncertain');
  assert.equal(f.store.agentRequest(carried.requestId)!.uncertainReason, 'delivery');
  assert.deepEqual(f.closed, [], 'nothing was put back while its terminal could not be closed');
  assert.ok(!f.logs.some(line => JSON.parse(line).result === 'start-requeued'));
  const report = f.store.agentRequest(f.store.latestAppTaskReport(task.id)!)!;
  assert.match(report.content, /不确定 Heya 收到没有/);
  assert.equal(JSON.parse(report.provenance!).delivery, true);
  // The task still takes the owner's next words: queued and typed into the new start.
  f.setCloseError(undefined);
  assert.equal(f.store.sendAgentTask(task.id, '再来一句', f.deps.now()), true);
  await f.router.pump();
  assert.equal(f.store.agentRequest(`${logical}:2`)!.status, 'sending');
  assert.ok(f.prompts.some(prompt => prompt.name === 'heya-task-1' && prompt.text.includes('再来一句')));
});

// review: a session row's terminal name is the same for every generation. After a new
// generation began, closing the old start note's terminal by that name would close the new
// process: nothing is closed, and only a terminal of that name that is certainly gone proves
// the old process is dead (the "process exited" way back).
test('router: a replaced start generation is not closed by name', async t => {
  const f = fixture(t);
  const row = f.store.currentAgentSession('main')!;
  noteStartPrompt(f.store, 'batch-replaced', row.id, row.startGen, f.deps.now(), false,
    { workspaceId: 'heya-main', paneId: 'heya-main' });
  // The next pass closed that start's terminal and began generation 2, which is up now.
  f.store.beginAgentStart(row.id, f.deps.now());
  assert.equal(await closeStartTerminal(f.store, f.deps.herdr, 'batch-replaced'), false);
  assert.deepEqual(f.closed, [], 'the new generation\'s terminal was not closed');
  // The name has no live terminal at all: the old process is certainly gone.
  f.setTerminal(undefined);
  assert.equal(await closeStartTerminal(f.store, f.deps.herdr, 'batch-replaced'), true);
  assert.deepEqual(f.closed, []);
});

test('router: in-flight arrivals wait, Stop replies use the batch exit, and queued DMs merge once', async t => {
  const f = fixture(t);
  f.router.admit(message('first', SECRET, false));
  await f.router.pump();
  const firstBatch = f.request('first').batchId;
  f.router.admit(message('next', ' \tsecond\n'));
  f.router.admit(message('last', 'third\n '));
  await f.router.pump();
  assert.deepEqual(f.statuses('first', 'next', 'last'), ['sending', 'queued', 'queued']);

  assert.equal(f.prompts.length, 1);
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.router.ingest();
  assert.equal(f.request('first').status, 'sent');
  f.event('Stop', { prompt_id: 'turn-1', last_assistant_message: 'channel reply' });
  await f.router.pump();
  assert.deepEqual(f.statuses('first', 'next', 'last'), ['answered', 'sending', 'sending']);
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [SECRET, ' \tsecond\n\n\nthird\n ']);
  assert.equal(f.request('next').batchId, f.request('last').batchId);
  assert.notEqual(f.request('next').batchId, firstBatch);
  assert.deepEqual(f.rows().map(row => [row.content, row.toUser, row.replyTo]), [['channel reply', `channel:${CHANNEL}`, 'first']]);
  f.event('UserPromptSubmit', { prompt: f.prompts[1].text });
  f.event('Stop', { prompt_id: 'turn-2', last_assistant_message: 'DM reply' });
  await f.router.pump();
  assert.deepEqual(f.statuses('next', 'last'), ['answered', 'answered']);
  assert.deepEqual(f.rows().map(row => [row.content, row.toUser, row.replyTo]), [
    ['channel reply', `channel:${CHANNEL}`, 'first'], ['DM reply', OWNER, 'last'],
  ]);
  assert.equal(f.prompts.length, 2);
});

test('router: a batch left sending across a restart is reported at its last request\'s outlet', async t => {
  const f = fixture(t);
  f.router.admit(message('channel2', 'channel two', false));
  f.router.admit(message('dm2', 'dm two'));
  f.store.transitionAgentRequests(['discord:channel2', 'discord:dm2'], 'sending', { batchId: 'restart-batch', sessionRow: f.session.id }, f.deps.now());
  await new AgentRouter(f.deps).recover();
  assert.deepEqual(f.statuses('channel2', 'dm2'), ['uncertain', 'uncertain']);
  assert.deepEqual([f.rows()[0].toUser, f.rows()[0].content], [OWNER, '刚才重启时，这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：channel two；dm two']);
});

test('router: Discord and App messages queued in turn go in one turn per outlet, each reply to its own outlet', async t => {
  const f = fixture(t);
  const app = (clientId: string, content: string): InboundMessage => ({ id: `app:${clientId}`, requestId: `app:${clientId}`,
    authorId: 'device-1', dm: false, via: 'app', content });
  f.router.admit(message('d1', 'from discord'));
  f.router.admit(app('a1', 'from app'));
  f.router.admit(app('a2', 'more from app'));
  f.router.admit(message('d2', 'discord again'));
  f.router.admit(message('d3', 'home channel', false));
  f.router.admit(app('a3', 'app last'));
  await f.router.pump();
  const outlets: string[] = [];
  const turn = async (reply: string) => {
    outlets.push(f.router.outlet('main'));
    f.event('UserPromptSubmit', { prompt: f.prompts.at(-1)!.text });
    f.event('Stop', { last_assistant_message: reply });
    await f.router.pump();
  };
  for (const reply of ['to discord', 'to app', 'to discord again', 'to the channel', 'to app again']) await turn(reply);
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), ['from discord', 'from app\n\nmore from app', 'discord again', 'home channel', 'app last']);
  // Questions and approvals raised during a turn go to that turn's outlet.
  assert.deepEqual(outlets, [OWNER, 'app', OWNER, `channel:${CHANNEL}`, 'app']);
  assert.deepEqual(f.rows().map(row => [row.content, row.toUser, row.replyTo]), [
    ['to discord', OWNER, 'd1'], ['to app', 'app', 'app:a2'], ['to discord again', OWNER, 'd2'],
    ['to the channel', `channel:${CHANNEL}`, 'd3'], ['to app again', 'app', 'app:a3'],
  ]);
  assert.deepEqual(['discord:d1', 'app:a1', 'app:a2', 'discord:d2', 'discord:d3', 'app:a3'].map(id => f.store.agentRequest(id)!.status),
    Array(6).fill('answered'));
});

for (const code of ['agent_blocked', 'agent_not_found', 'unavailable']) {
  test(`router: ${code} safely returns the batch to the queue without a notice`, async t => {
    const f = fixture(t);
    // One batch holds one outlet: both from the home channel.
    f.router.admit(message('one', SECRET, false));
    f.router.admit(message('two', 'second', false));
    f.onPrompt(async () => { throw new HerdrError('agent prompt', code, SECRET); });
    await f.router.pump();
    assert.deepEqual(f.statuses('one', 'two'), ['queued', 'queued']);
    for (const id of ['one', 'two']) {
      assert.equal(f.request(id).batchId, null);
      assert.equal(f.request(id).sessionRow, null);
    }
    assert.deepEqual(f.rows(), []);
    assert.equal(JSON.parse(f.logs.at(-1)!).result, code);
    f.onPrompt(async () => {});
    await f.router.pump();
    assert.deepEqual(f.statuses('one', 'two'), ['sending', 'sending']);
    assert.equal(f.prompts.length, 2);
    assert.deepEqual(f.prompts[1].name, f.prompts[0].name);
    assert.equal(f.body(f.prompts[1].text), f.body(f.prompts[0].text));
    assert.deepEqual(f.ensures, ['main', 'main']);
  });
}

for (const code of ['timeout', 'protocol', 'usage', 'output_limit', 'unknown', 'sensitive-code', 'non-HerdrError', 'plain-object']) {
  test(`router: ambiguous prompt failure (${code}) is never retried and emits one notice`, async t => {
    const f = fixture(t), first = `${SECRET}${'a'.repeat(50)}`, last = `最后一条${'字'.repeat(50)}`;
    // One batch holds one outlet: both from the home channel.
    f.router.admit(message('one', first, false));
    f.router.admit(message('two', last, false));
    f.onPrompt(async () => {
      if (code === 'non-HerdrError') throw new Error(SECRET);
      if (code === 'plain-object') throw { code: 'unavailable', message: SECRET };
      throw new HerdrError('agent prompt', code === 'sensitive-code' ? SECRET : code, SECRET);
    });
    await f.router.pump();
    assert.deepEqual(f.statuses('one', 'two'), ['uncertain', 'uncertain']);
    assert.equal(f.rows().length, 1);
    assert.equal(f.rows()[0].sourceReplyId, `agent-notice:uncertain:${f.request('one').batchId}`);
    assert.equal(f.rows()[0].toUser, `channel:${CHANNEL}`);
    assert.equal(f.rows()[0].content, `这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：${first.slice(0, 40)}；${last.slice(0, 40)}`);
    f.onPrompt(async () => {});
    await f.router.pump();
    await f.router.pump();
    assert.equal(f.rows().length, 1);
    assert.equal(f.prompts.length, 1);
    f.router.admit(message('new', 'new work'));
    await f.router.pump();
    assert.equal(f.prompts.length, 2);
    assert.equal(f.body(f.prompts[1].text), 'new work');
    assert.deepEqual(f.statuses('one', 'two', 'new'), ['uncertain', 'uncertain', 'sending']);
  });
}

for (const state of ['blocked', 'offline', 'starting'] as const) {
  test(`router: sessions.ensure ${state} leaves requests unchanged`, async t => {
    const f = fixture(t);
    f.router.admit(message('one'));
    const before = f.request('one');
    f.setResult({ state });
    await f.router.pump();
    assert.deepEqual(f.request('one'), before);
    assert.deepEqual(f.prompts, []);
    assert.deepEqual(f.rows(), []);
  });
}

test('router: recovery marks sending uncertain once at the last destination and never sends it', async t => {
  const f = fixture(t);
  // One batch holds one outlet: both from the owner DM.
  f.router.admit(message('one', SECRET));
  f.router.admit(message('two', 'last DM'));
  await f.router.pump();
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  await restarted.recover();
  assert.deepEqual(f.statuses('one', 'two'), ['uncertain', 'uncertain']);
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].sourceReplyId, `agent-notice:uncertain:${f.request('one').batchId}`);
  assert.equal(f.rows()[0].content, `刚才重启时，这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：${SECRET}；last DM`);
  assert.equal(f.rows()[0].toUser, OWNER);
  await restarted.pump();
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.gets, []);
});

for (const present of [false, true]) {
  test(`router: recovery ingests confirmation first and handles sent agent ${present ? 'present' : 'absent'}`, async t => {
    const f = fixture(t);
    // One batch holds one outlet: both from the home channel.
    f.router.admit(message('one', SECRET, false));
    f.router.admit(message('two', 'last channel', false));
    await f.router.pump();
    f.event('UserPromptSubmit', { prompt: f.prompts[0].text });
    f.setAgent(present ? { pane_id: 'pane-1', agent_status: 'working' } : undefined);
    const restarted = new AgentRouter(f.deps);
    await restarted.recover();
    await restarted.recover();
    assert.deepEqual(f.statuses('one', 'two'), present ? ['sent', 'sent'] : ['uncertain', 'uncertain']);
    assert.ok(f.gets.every(name => name === 'heya-main'));
    if (present) {
      assert.deepEqual(f.rows(), []);
      await restarted.pump();
      assert.equal(f.prompts.length, 1);
      f.event('Stop', { last_assistant_message: 'eventual reply' });
      await restarted.pump();
      assert.deepEqual(f.statuses('one', 'two'), ['answered', 'answered']);
      assert.equal(f.rows()[0].content, 'eventual reply');
    } else {
      assert.equal(f.rows().length, 1);
      assert.equal(f.rows()[0].sourceReplyId, `agent-notice:interrupted:${f.request('one').batchId}`);
      assert.equal(f.rows()[0].content, 'heya 上一轮被中断，结果未知，没有自动重做');
      assert.equal(f.rows()[0].toUser, `channel:${CHANNEL}`);
    }
  });
}

test('router: recovery ingests Stop before deciding whether an old batch is uncertain', async t => {
  const f = fixture(t);
  f.router.admit(message('one'));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt: f.prompts[0].text });
  f.event('Stop', { last_assistant_message: 'completed before restart' });
  await new AgentRouter(f.deps).recover();
  assert.equal(f.request('one').status, 'answered');
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].content, 'completed before restart');
  assert.deepEqual(f.gets, []);
});

test('router: a sent batch from before #1014 that no turn can name ends uncertain and does not hold the queue', async t => {
  const f = fixture(t);
  // A batch the previous version left `sent`, with no marker and no hook delivery.
  f.store.enqueueAgentRequest({ requestId: 'discord:old', logical: 'main', destination: `channel:${CHANNEL}`, replyTo: 'old', content: SECRET });
  f.store.transitionAgentRequests(['discord:old'], 'sending', { batchId: 'batch-old', sessionRow: f.session.id }, 60);
  f.store.transitionAgentRequests(['discord:old'], 'sent', undefined, 70);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  await f.router.pump();
  await f.router.pump();
  assert.equal(f.request('old').status, 'uncertain');
  assert.equal(f.request('old').uncertainReason, 'answer');
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].sourceReplyId, 'agent-notice:uncertain:batch-old');
  assert.equal(f.rows()[0].toUser, `channel:${CHANNEL}`);
  // The queue is not held: the owner's next message is sent normally.
  f.router.admit(message('new', 'new work'));
  await f.router.pump();
  assert.equal(f.request('new').status, 'sending');
  assert.equal(f.prompts.length, 1);
  assert.equal(f.body(f.prompts[0].text), 'new work');
});

test('router: recovery lookup failure preserves sent rather than guessing absence', async t => {
  const f = fixture(t);
  f.router.admit(message('one'));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.onGet(async () => { throw new HerdrError('agent get', 'unavailable', SECRET); });
  await assert.rejects(f.router.recover(), HerdrError);
  assert.equal(f.request('one').status, 'sent');
  assert.deepEqual(f.rows(), []);
});

test('router: drain completes without starting an idle dispatch', async t => {
  const f = fixture(t);
  await f.router.drain();
  f.router.admit(message('one'));
  await f.router.drain();
  assert.deepEqual(f.ensures, []);
  assert.deepEqual(f.prompts, []);
  assert.equal(f.request('one').status, 'queued');
});

for (const fails of [false, true]) {
  test(`router: drain waits for dispatch and resolves on ${fails ? 'failure' : 'success'}`, async t => {
    const f = fixture(t), entered = deferred(), release = deferred();
    f.router.admit(message('one'));
    f.onEnsure(async () => {
      entered.resolve();
      await release.promise;
      if (fails) throw new Error(SECRET + TOKEN);
    });
    f.router.poke();
    await entered.promise;
    let drained = false;
    const draining = f.router.drain().then(() => { drained = true; });
    await Promise.resolve();
    assert.equal(drained, false);
    release.resolve();
    await draining;
    assert.equal(drained, true);
    assert.equal(f.request('one').status, fails ? 'queued' : 'sending');
    assert.equal(f.prompts.length, fails ? 0 : 1);
    await f.router.drain();
  });
}

test('router: drain includes a follow-up pass requested while waiting', async t => {
  const f = fixture(t), firstEntered = deferred(), firstRelease = deferred();
  const nextEntered = deferred(), nextRelease = deferred();
  f.router.admit(message('one'));
  f.onPrompt(async (_name, text) => {
    if (f.body(text) === SECRET) { firstEntered.resolve(); await firstRelease.promise; }
    else { nextEntered.resolve(); await nextRelease.promise; }
  });
  f.router.poke();
  await firstEntered.promise;
  let drained = false;
  const draining = f.router.drain().then(() => { drained = true; });
  f.router.admit(message('two', 'next'));
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.event('Stop', { last_assistant_message: 'first reply' });
  f.router.poke();
  firstRelease.resolve();
  await nextEntered.promise;
  assert.equal(drained, false);
  nextRelease.resolve();
  await draining;
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [SECRET, 'next']);
  assert.deepEqual(f.statuses('one', 'two'), ['answered', 'sending']);
});

test('router: concurrent calls coalesce while an in-flight prompt is outstanding', async t => {
  const f = fixture(t), entered = deferred(), release = deferred();
  f.router.admit(message('one'));
  f.onPrompt(async () => { entered.resolve(); await release.promise; });
  const first = f.router.pump();
  const second = f.router.pump();
  assert.equal(second, first);
  await entered.promise;
  f.router.admit(message('two', 'next'));
  const third = f.router.pump();
  release.resolve();
  await Promise.all([first, second, third]);
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.statuses('one', 'two'), ['sending', 'queued']);
});

test('router: a concurrent wake-up reruns ingestion and dispatches arrivals after Stop', async t => {
  const f = fixture(t), entered = deferred(), release = deferred();
  f.router.admit(message('one'));
  f.onPrompt(async (_name, text) => {
    if (f.body(text) === SECRET) { entered.resolve(); await release.promise; }
  });
  const first = f.router.pump();
  await entered.promise;
  f.router.admit(message('two', 'next'));
  f.router.admit(message('three', 'last'));
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.event('Stop', { last_assistant_message: 'first reply' });
  const second = f.router.pump();
  const third = f.router.pump();
  release.resolve();
  await Promise.all([first, second, third]);
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [SECRET, 'next\n\nlast']);
  assert.deepEqual(f.statuses('one', 'two', 'three'), ['answered', 'sending', 'sending']);
  assert.equal(f.rows().length, 1);
});

test('router: an immediate second pump request schedules a second pass', async t => {
  const f = fixture(t);
  f.router.admit(message('one'));
  f.setResult({ state: 'starting' });
  f.onEnsure(async () => { f.event('Stop', { last_assistant_message: 'between passes' }); });
  await Promise.all([f.router.pump(), f.router.pump()]);
  assert.deepEqual(f.ensures, ['main']);
  assert.equal(f.rows()[0].content, 'between passes');
  assert.deepEqual(f.prompts, []);
});

test('router: a session that was starting goes in as soon as it reports in, not a second after the start', async t => {
  const f = fixture(t);
  f.store.setAgentSessionStatus(f.session.id, 'starting', 3);
  f.router.admit(message('one'));
  f.setResult({ state: 'starting' });
  await f.router.pump();
  // Still starting: the next pass within the second does not ask again.
  await f.router.pump();
  assert.deepEqual(f.ensures, ['main']);
  // SessionStart came in: the same clock, it goes in at once.
  f.store.setAgentSessionStatus(f.session.id, 'active', 4);
  f.setResult({ state: 'ready', session: f.store.currentAgentSession('main')!, agentName: f.session.agentName });
  await f.router.pump();
  assert.deepEqual(f.ensures, ['main', 'main']);
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [SECRET]);
});

test('router: an active session not ready yet still waits its second', async t => {
  const f = fixture(t);
  f.router.admit(message('one'));
  f.setResult({ state: 'starting' });
  await f.router.pump();
  f.setResult({ state: 'ready', session: f.store.currentAgentSession('main')!, agentName: f.session.agentName });
  await f.router.pump();
  assert.deepEqual(f.ensures, ['main'], 'it was active already: nothing new to wait for');
  f.advance(1000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [SECRET]);
});

test('router: pump releases its guard after failure; poke handles rejection without throwing', async t => {
  const f = fixture(t);
  f.router.admit(message('one'));
  f.onEnsure(async () => { throw new Error(SECRET); });
  await assert.rejects(f.router.pump());
  const failed = deferred();
  f.deps.log = line => { f.logs.push(line); failed.resolve(); };
  assert.doesNotThrow(() => f.router.poke());
  await failed.promise;
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'failed');
  f.onEnsure(async () => {});
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.request('one').status, 'sending');
});

test('router: sending watchdog waits 120 seconds from the newest update, notices once and unblocks the queue', async t => {
  const f = fixture(t);
  // One batch holds one outlet: both from the home channel.
  f.router.admit(message('one', SECRET, false));
  f.router.admit(message('two', 'last channel', false));
  await f.router.pump();
  f.advance(1000);
  f.store.db.prepare('UPDATE agent_requests SET updatedAt=? WHERE requestId=?').run(f.deps.now(), 'discord:two');
  f.router.admit(message('next', 'next work'));
  f.advance(119_000);
  await f.router.pump();
  assert.deepEqual(f.statuses('one', 'two', 'next'), ['sending', 'sending', 'queued']);
  assert.deepEqual(f.rows(), []);
  // The first Enter look, at about 10 s: a look, not a verdict (still sending a second
  // before 120 s), and the working agent's box is not touched.
  assert.deepEqual(f.gets, ['heya-main']);
  assert.deepEqual(f.keys, []);
  // A second later the batch is exactly at its 120 s (119 s since its newest update
  // so far): still sending, so the second look runs, and the clock alone decides.
  f.advance(1000);
  await f.router.pump();
  assert.deepEqual(f.statuses('one', 'two'), ['uncertain', 'uncertain']);
  assert.deepEqual(f.gets, ['heya-main', 'heya-main'], 'looked again exactly at 120 s');
  assert.equal(f.rows().length, 1);
  assert.deepEqual([f.rows()[0].sourceReplyId, f.rows()[0].toUser, f.rows()[0].content], [
    `agent-notice:uncertain:${f.request('one').batchId}`, `channel:${CHANNEL}`,
    `这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：${SECRET}；last channel`,
  ]);
  await f.router.pump();
  await f.router.pump();
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [`${SECRET}\n\nlast channel`, 'next work']);
  assert.equal(f.request('next').status, 'sending');
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.gets, ['heya-main', 'heya-main'], 'exactly the two Enter looks, nothing else');
  assert.deepEqual(f.keys, [], 'no Enter was pressed at any point');
});

test('router: sent watchdog checks at most every 30 seconds and notices an absent agent once', async t => {
  const f = fixture(t);
  // One batch holds one outlet: both from the home channel.
  f.router.admit(message('one', SECRET, false));
  f.router.admit(message('two', 'last channel', false));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt: f.prompts[0].text });
  await f.router.pump();
  assert.deepEqual(f.statuses('one', 'two'), ['sent', 'sent']);
  assert.deepEqual(f.gets, ['heya-main']);
  assert.deepEqual(f.rows(), []);
  f.setAgent(undefined);
  for (let i = 0; i < 100; i++) { f.advance(299); await f.router.pump(); }
  assert.equal(f.gets.length, 1);
  assert.deepEqual(f.statuses('one', 'two'), ['sent', 'sent']);
  f.advance(100);
  await f.router.pump();
  assert.equal(f.gets.length, 2);
  assert.deepEqual(f.statuses('one', 'two'), ['uncertain', 'uncertain']);
  assert.deepEqual(f.rows().map(row => [row.sourceReplyId, row.toUser, row.content]), [[
    `agent-notice:interrupted:${f.request('one').batchId}`, `channel:${CHANNEL}`,
    'heya 上一轮被中断，结果未知，没有自动重做',
  ]]);
  f.router.admit(message('next', 'next work'));
  await f.router.pump();
  await f.router.pump();
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [`${SECRET}\n\nlast channel`, 'next work']);
});

test('router: sent watchdog lookup errors preserve state and log only metadata once per interval', async t => {
  const f = fixture(t);
  f.router.admit(message('one'));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.router.ingest();
  const before = f.request('one'), logCount = f.logs.length;
  f.onGet(async () => { throw new Error(SECRET + TOKEN); });
  await f.router.pump();
  for (let i = 0; i < 100; i++) await f.router.pump();
  assert.deepEqual(f.request('one'), before);
  assert.deepEqual(f.rows(), []);
  assert.equal(f.gets.length, 1);
  assert.equal(f.logs.length, logCount + 1);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'failed');
  f.advance(30_000);
  f.onGet(async () => {});
  await f.router.pump();
  assert.equal(f.gets.length, 2);
  assert.deepEqual(f.request('one'), before);
});

for (const replaced of [false, true]) {
  test(`router: sent watchdog interrupts when the original session is ${replaced ? 'replaced' : 'missing'}`, async t => {
    const f = fixture(t);
    f.router.admit(message('one'));
    await f.router.pump();
    f.event('UserPromptSubmit', { prompt: SECRET });
    await f.router.pump();
    f.store.setAgentSessionStatus(f.session.id, 'ended', f.deps.now());
    if (replaced) f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-new',
      cwd: f.home, tokenHash: hashAgentToken('replacement-token') }, f.deps.now());
    f.advance(30_000);
    await f.router.pump();
    assert.equal(f.request('one').status, 'uncertain');
    assert.deepEqual(f.gets, ['heya-main']);
    assert.equal(f.rows().length, 1);
    assert.equal(f.rows()[0].sourceReplyId, `agent-notice:interrupted:${f.request('one').batchId}`);
    assert.equal(f.rows()[0].content, 'heya 上一轮被中断，结果未知，没有自动重做');
    assert.equal(f.rows()[0].toUser, OWNER);
  });
}

for (const state of ['blocked', 'starting', 'offline'] as const) {
  test(`router: ensure ${state} is throttled for exactly one second and ready removes the throttle`, async t => {
    const f = fixture(t);
    f.router.admit(message('one'));
    f.setResult({ state });
    const before = f.request('one');
    for (let i = 0; i < 10; i++) { await f.router.pump(); f.advance(99); }
    assert.equal(f.ensures.length, 1);
    assert.deepEqual(f.request('one'), before);
    f.advance(10);
    f.setResult({ state: 'ready', session: f.session, agentName: f.session.agentName });
    await f.router.pump();
    assert.equal(f.ensures.length, 2);
    assert.equal(f.request('one').status, 'sending');
    f.event('UserPromptSubmit', { prompt: f.prompts[0].text });
    f.event('Stop', { last_assistant_message: 'finished' });
    f.router.admit(message('next', 'next work'));
    await f.router.pump();
    assert.equal(f.ensures.length, 3);
    assert.equal(f.request('next').status, 'sending');
  });
}

for (const sent of [false, true]) {
  test(`router: ${sent ? 'sent' : 'sending'} watchdog rolls back a failed notice and retries atomically`, async t => {
    const f = fixture(t);
    f.router.admit(message('one'));
    f.router.admit(message('two', 'second'));
    await f.router.pump();
    if (sent) {
      f.event('UserPromptSubmit', { prompt: f.prompts[0].text });
      f.router.ingest();
      f.setAgent(undefined);
    } else f.advance(120_000);
    const before = ['one', 'two'].map(f.request);
    f.store.db.exec("CREATE TRIGGER reject_notice BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'notice storage failure'); END");
    await assert.rejects(f.router.pump(), /notice storage failure/);
    assert.deepEqual(['one', 'two'].map(f.request), before);
    assert.deepEqual(f.rows(), []);
    f.store.db.exec('DROP TRIGGER reject_notice');
    if (sent) f.advance(30_000);
    await f.router.pump();
    assert.deepEqual(f.statuses('one', 'two'), ['uncertain', 'uncertain']);
    assert.equal(f.rows().length, 1);
    await f.router.pump();
    assert.equal(f.rows().length, 1);
    assert.equal(f.prompts.length, 1);
  });
}

test('router: an agent stopped at a popup mid-turn is reported through the session manager, unless it waits on the owner', async t => {
  const f = fixture(t);
  const blocked: number[] = [], unblocked: number[] = [];
  f.deps.sessions.handleBlocked = async session => { blocked.push(session.id); return false; };
  f.deps.sessions.unblocked = id => { unblocked.push(id); };
  f.router.admit(message('one', 'hello', false));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt: f.prompts[0].text });
  f.setAgent({ pane_id: 'pane-1', agent_status: 'blocked' });
  await f.router.pump();
  assert.deepEqual(f.statuses('one'), ['sent']);
  assert.deepEqual(blocked, [f.session.id]);
  // Checked every 30 s; the manager answers a known popup or tells about it once.
  await f.router.pump();
  assert.deepEqual(blocked, [f.session.id]);
  f.advance(30_000);
  await f.router.pump();
  assert.deepEqual(blocked, [f.session.id, f.session.id]);
  // A hook waiting on the owner's card is no popup of Claude's own.
  f.store.createApproval(`agent:${f.session.id}:session-1:tool-1`, 'Bash', { command: 'ls' }, OWNER, 3_600_000, f.deps.now());
  f.advance(30_000);
  await f.router.pump();
  assert.equal(blocked.length, 2);
  // Back at work: the next popup may be told again.
  f.setAgent({ pane_id: 'pane-1', agent_status: 'working' });
  f.advance(30_000);
  await f.router.pump();
  assert.deepEqual(unblocked, [f.session.id]);
  assert.deepEqual(f.statuses('one'), ['sent']);
  // A failed read of the popup is logged as an event and changes nothing.
  f.deps.sessions.handleBlocked = async () => { throw new Error('herdr read failed SECRET'); };
  f.store.db.prepare("UPDATE approvals SET status='expired'").run();
  f.setAgent({ pane_id: 'pane-1', agent_status: 'blocked' });
  f.advance(30_000);
  await f.router.pump();
  assert.ok(f.logs.some(line => JSON.parse(line).result === 'blocked-notice-failed'));
  assert.deepEqual(f.statuses('one'), ['sent']);
});

// The daemon loop no longer pokes every 50 ms: a wait no event ends pokes itself.
test('router: a session not ready yet is asked again once its second is up, with no poke from outside', async t => {
  const f = fixture(t);
  t.after(() => f.router.close());
  f.router.admit(message('one'));
  f.setResult({ state: 'starting' });
  await f.router.pump();
  assert.deepEqual(f.ensures, ['main']);
  f.setResult({ state: 'ready', session: f.store.currentAgentSession('main')!, agentName: f.session.agentName });
  f.advance(1000);
  for (let n = 0; n < 60 && !f.prompts.length; n++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(f.ensures, ['main', 'main']);
  assert.deepEqual(f.prompts.map(prompt => f.body(prompt.text)), [SECRET]);
});

test('router: words to a task go through attachments (another Mac\'s paths, #327); the main session\'s do not', async t => {
  const f = fixture(t), seen: string[] = [];
  f.deps.attachments = async (logical, text) => { seen.push(logical); return text.replace('/local/inbox/x', '/remote/inbox/x'); };
  f.router.admit(message('one', 'hi'));
  await f.router.pump();
  assert.deepEqual(seen, []);
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: `channel:${CHANNEL}`, machine: 'mac-b' },
    () => 'look at [老板发来的图片] /local/inbox/x', 3);
  const session = f.store.createAgentSession({ logical: taskLogical(task.id), kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken('task-token') }, 3);
  f.store.setAgentSessionStatus(session.id, 'active', 3);
  f.setResult({ state: 'ready', session: f.store.currentAgentSession(taskLogical(task.id))!, agentName: 'heya-task' });
  await f.router.pump();
  assert.deepEqual(seen, [taskLogical(task.id)]);
  const sent = f.prompts.find(p => p.name === 'heya-task')!;
  assert.match(sent.text, /\[老板发来的图片\] \/remote\/inbox\/x/);
  assert.doesNotMatch(sent.text, /\/local\/inbox/);
});

test('router: attachments that cannot reach the other Mac send nothing there, and the words are not left sending', async t => {
  const f = fixture(t);
  f.deps.attachments = async () => { throw new HerdrError('machine copy', 'machine_unavailable', 'attachments copy to machine failed'); };
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: `channel:${CHANNEL}`, machine: 'mac-b' },
    () => 'look at [老板发来的图片] /local/inbox/x', 3);
  const session = f.store.createAgentSession({ logical: taskLogical(task.id), kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken('task-token') }, 3);
  f.store.setAgentSessionStatus(session.id, 'active', 3);
  f.setResult({ state: 'ready', session: f.store.currentAgentSession(taskLogical(task.id))!, agentName: 'heya-task' });
  await f.router.pump();
  assert.equal(f.prompts.filter(p => p.name === 'heya-task').length, 0);
  assert.equal(f.store.agentRequest(`${taskLogical(task.id)}:1`)!.status, 'uncertain');
});

// no text is ever typed twice. A batch not named by a submission within
// two minutes is reported unknown; its marker can still bring it back later.
test('router: a sending batch nobody named is reported once, never resent', async t => {
  const f = fixture(t), path = join(f.home, 'transcript.jsonl');
  f.store.setAgentTranscript(f.session.id, path);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('one'));
  await f.router.pump();
  f.advance(120_000);
  await f.router.pump();
  await f.router.pump();
  assert.equal(f.prompts.length, 1, 'never typed twice');
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.equal(f.rows().length, 1, 'the owner hears once');
  f.advance(600_000);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
});

for (const [name, setup] of [
  ['a prompt in the transcript since', (f: ReturnType<typeof fixture>, path: string) => writeFileSync(path,
    JSON.stringify({ type: 'user', timestamp: new Date(f.deps.now()).toISOString(), message: { role: 'user', content: 'x' } }) + '\n')],
  ['a busy agent', (f: ReturnType<typeof fixture>) => f.setAgent({ pane_id: 'pane-1', agent_status: 'working' })],
  ['an unreadable transcript line time', (_f: ReturnType<typeof fixture>, path: string) => writeFileSync(path,
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' } }) + '\n')],
] as const) {
  test(`router: a sending batch is reported unknown after two minutes with ${name}`, async t => {
    const f = fixture(t), path = join(f.home, 'transcript.jsonl');
    f.store.setAgentTranscript(f.session.id, path);
    f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
    f.router.admit(message('one'));
    await f.router.pump();
    setup(f, path);
    f.advance(120_000);
    await f.router.pump();
    assert.equal(f.request('one').status, 'uncertain');
    assert.equal(f.prompts.length, 1);
  });
}

test('router: an old prompt before the batch went out does not confirm or resend it', async t => {
  const f = fixture(t), path = join(f.home, 'transcript.jsonl');
  f.store.setAgentTranscript(f.session.id, path);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'done' });
  writeFileSync(path, JSON.stringify({ type: 'user', timestamp: new Date(f.deps.now() - 60_000).toISOString(), message: { content: 'old' } }) + '\n'
    + JSON.stringify({ type: 'user', timestamp: new Date(f.deps.now() + 10).toISOString(), message: { content: [{ type: 'tool_result' }] } }) + '\n');
  f.router.admit(message('one'));
  await f.router.pump();
  f.advance(120_000);
  await f.router.pump(); await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.request('one').status, 'uncertain');
});

test('router: at a restart a sending batch is reported, not sent again', async t => {
  const f = fixture(t);
  f.store.setAgentTranscript(f.session.id, join(f.home, 'transcript.jsonl'));
  f.router.admit(message('one'));
  await f.router.pump();
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  await restarted.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.rows().length, 1);
});

test('router: a submission carrying the batch marker settles the wait', async t => {
  const f = fixture(t), path = join(f.home, 'transcript.jsonl');
  f.store.setAgentTranscript(f.session.id, path);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  f.advance(119_000);
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.router.ingest();
  assert.equal(f.request('one').status, 'sent');
  assert.equal(f.prompts.length, 1);
  f.advance(120_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sent', 'a confirmed submission is not reported unknown');
});

// review: the one screen action heya takes. A typed Claude batch still sending whose
// words are recognizably in the input box gets a single Enter; the marker-bearing
// UserPromptSubmit alone still claims it, and nothing is ever typed again.
const inputBox = (...lines: string[]) =>
  ['────────────────', ...lines, '────────────────', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');
const markerOf = (text: string) => /\[heya-delivery:v1:[0-9a-f]{32}\]/.exec(text)![0];

test('router: a typed batch left in the input box gets one Enter, then its marker claims it', async t => {
  const f = fixture(t);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('one'));
  await f.router.pump();
  const marker = markerOf(f.prompts[0]!.text);
  f.setScreen(inputBox(`❯ ${SECRET}`, `  ${DELIVERY_NOTE}`, `  ${marker}`));
  f.advance(10_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']], 'exactly one Enter');
  assert.equal(f.prompts.length, 1, 'never typed a second time');
  f.event('UserPromptSubmit', { prompt: SECRET });
  f.router.ingest();
  await f.router.pump();
  assert.equal(f.request('one').status, 'sent', 'the marker still claims the turn');
  assert.deepEqual(f.keys, [['enter']], 'nothing pressed after the claim');
});

test('router: an empty input box is never pressed, and the batch is uncertain at 120 s', async t => {
  const f = fixture(t);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('one'));
  await f.router.pump();
  f.setScreen(inputBox('❯ Try "fix lint errors"'));
  f.advance(10_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [], 'the grey example is not the batch');
  f.advance(110_000);
  await f.router.pump();
  assert.deepEqual(f.keys, []);
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
});

for (const status of ['blocked', 'working'] as const) {
  test(`router: a ${status} agent is never pressed`, async t => {
    const f = fixture(t);
    f.setAgent({ pane_id: 'pane-1', agent_status: status });
    f.router.admit(message('one'));
    await f.router.pump();
    const marker = markerOf(f.prompts[0]!.text);
    f.setScreen(inputBox(`❯ ${SECRET}`, `  ${DELIVERY_NOTE}`, `  ${marker}`));
    f.advance(10_000);
    await f.router.pump();
    assert.deepEqual(f.keys, []);
    f.advance(110_000);
    await f.router.pump();
    assert.deepEqual(f.keys, [], 'not even at the 120 s check');
  });
}

test('router: a batch is pressed at most once, also across a daemon restart', async t => {
  const f = fixture(t);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('one'));
  await f.router.pump();
  const batchId = f.request('one').batchId!;
  const marker = markerOf(f.prompts[0]!.text);
  f.setScreen(inputBox(`❯ ${SECRET}`, `  ${DELIVERY_NOTE}`, `  ${marker}`));
  f.advance(10_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']]);
  assert.equal(f.store.promptEnter(batchId)!.pressed, 1, 'the record survives the process');
  f.advance(20_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']], 'no second press');
  // A daemon restart reads the same record: nothing is pressed again.
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  await restarted.pump();
  assert.deepEqual(f.keys, [['enter']]);
  assert.equal(f.store.promptEnter(batchId)!.pressed, 1);
});

test('router: a 120 s check that just pressed Enter waits 10 s before calling the batch uncertain', async t => {
  const f = fixture(t);
  // The send is at clock 100, so this batch's 120 s is at 120100.
  f.setAgent({ pane_id: 'pane-1', agent_status: 'working' });
  f.router.admit(message('one'));
  await f.router.pump();
  const marker = markerOf(f.prompts[0]!.text);
  // The first look, at 10000 ms (clock 10100), sees a working agent: nothing is pressed.
  f.advance(10_000);
  await f.router.pump();
  assert.deepEqual(f.keys, []);
  // At exactly 120000 ms (clock 120100) the agent is idle and the words are in the box:
  // this very check presses Enter. The press must not be a verdict in the same pass.
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.setScreen(inputBox(`❯ ${SECRET}`, `  ${DELIVERY_NOTE}`, `  ${marker}`));
  f.advance(110_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']], 'pressed at the 120 s check');
  assert.equal(f.request('one').status, 'sending', 'a just-pressed Enter is no verdict');
  assert.deepEqual(f.rows(), []);
  // 9999 ms after the press (clock 130099): the grace has not run out, so not yet uncertain.
  f.advance(9_999);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending', 'within the 10 s grace');
  assert.deepEqual(f.keys, [['enter']], 'never pressed twice');
  // The 10000th ms after the press (clock 130100): still unclaimed, so uncertain now.
  f.advance(1);
  await f.router.pump();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.deepEqual(f.keys, [['enter']], 'the grace never presses again');
});

test('router: a sendKeys that throws is recorded before the key and never pressed again', async t => {
  const f = fixture(t);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('one'));
  await f.router.pump();
  const batchId = f.request('one').batchId!;
  const marker = markerOf(f.prompts[0]!.text);
  f.setScreen(inputBox(`❯ ${SECRET}`, `  ${DELIVERY_NOTE}`, `  ${marker}`));
  f.onKeys(async () => { throw new Error('key input failed'); });
  // The send is at clock 100; 10000 ms later (clock 10100) the first look presses.
  f.advance(10_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']], 'the attempt was made once');
  // The attempt was recorded before sendKeys threw, so the restarted/next pass backs off.
  assert.equal(f.store.promptEnter(batchId)!.pressed, 1, 'the attempt is on record');
  f.onKeys(async () => {});
  // 30000 ms after the send (clock 30100): still sending, and nothing is pressed again.
  f.advance(20_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']], 'a throw is never retried');
  // 120000 ms after the send (clock 120100): the same record still forbids a second press.
  f.advance(90_000);
  assert.equal(f.deps.now() - f.request('one').updatedAt, 120_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [['enter']], 'not at the 120 s check either');
  assert.equal(f.request('one').status, 'uncertain');
});

test('router: a batch carried in the start argv is never pressed', async t => {
  const f = fixture(t);
  let gen = 0;
  f.onStart(async first => {
    if (!first || gen) return { state: 'starting' };
    const row = f.store.currentAgentSession('main')!;
    gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  const batchId = f.request('one').batchId!;
  const marker = f.store.agentDeliveryMarkers(batchId)[0]!;
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.setScreen(inputBox(`❯ ${SECRET}`, `  ${DELIVERY_NOTE}`, `  ${marker}`));
  f.advance(10_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [], 'the words are not in the box; they are in the argv');
  assert.equal(f.store.promptEnter(batchId), undefined);
  assert.ok(gen > 0);
});

// review: a close/query that fails once is no verdict. The batch stays sending and
// the next pass tries again; only this start's own limit may report it uncertain.
test('router: a momentary close failure on a lost start keeps the batch sending, and the next pass puts it back', async t => {
  const f = fixture(t);
  let started = false;
  f.onStart(async first => {
    if (!first || started) return { state: 'starting' };
    started = true;
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  // A later generation replaced the start without session.ts seeing the old terminal gone
  // (only session.ts may mark the note closed); this path keeps it open and asks the terminal.
  const note = f.store.db.prepare('SELECT closed FROM agent_start_prompts WHERE batchId=?').get(f.request('one').batchId) as { closed: number };
  assert.equal(Number(note.closed), 0, 'the note stays open: no start saw the old terminal gone');
  f.store.beginAgentStart(f.store.currentAgentSession('main')!.id, f.deps.now());
  f.setPaneError(new HerdrError('terminal.get', 'unavailable', 'down'));
  f.advance(1000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending', 'one failure is no verdict');
  assert.equal(f.rows().length, 0);
  f.setPaneError(undefined);
  f.setTerminal(undefined);
  await f.router.pump();
  assert.equal(f.request('one').status, 'queued');
  assert.equal(f.request('one').batchId, null);
  assert.equal(f.rows().length, 0, 'put back, never uncertain');
  assert.ok(f.logs.some(line => JSON.parse(line).result === 'start-requeued'));
});

test('router: a lost start whose terminal cannot be confirmed is uncertain only at its own limit', async t => {
  const f = fixture(t);
  let started = false;
  f.onStart(async first => {
    if (!first || started) return { state: 'starting' };
    started = true;
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  f.store.beginAgentStart(f.store.currentAgentSession('main')!.id, f.deps.now());
  f.setPaneError(new HerdrError('terminal.get', 'unavailable', 'down'));
  f.advance(9 * 60_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending', 'under the limit it keeps trying');
  assert.equal(f.rows().length, 0);
  f.advance(61_000);
  await f.router.pump();
  assert.equal(f.request('one').status, 'uncertain');
  assert.equal(f.request('one').uncertainReason, 'delivery');
  assert.equal(f.rows().length, 1, 'the owner hears once');
  f.advance(60_000);
  await f.router.pump();
  assert.equal(f.rows().length, 1, 'never told twice');
});

// review: recoverStart follows the same rule. A terminal that cannot be closed at a
// daemon restart keeps the batch sending; the normal watch retries until the limit.
test('router: at a restart an uncloseable start terminal keeps the batch sending', async t => {
  const f = fixture(t);
  let started = false;
  f.onStart(async first => {
    if (!first || started) return { state: 'starting' };
    started = true;
    const row = f.store.currentAgentSession('main')!;
    const gen = f.store.beginAgentStart(row.id, f.deps.now());
    await first({ ...row, startGen: gen });
    return { state: 'starting' };
  });
  f.router.admit(message('one'));
  await f.router.pump();
  assert.equal(f.request('one').status, 'sending');
  f.setCloseError(new HerdrError('terminal.kill', 'unavailable', 'down'));
  const restarted = new AgentRouter(f.deps);
  await restarted.recover();
  assert.equal(f.request('one').status, 'sending', 'not uncertain at once');
  assert.equal(f.rows().length, 0);
  assert.deepEqual(f.closed, []);
  // The terminal can be closed at the limit: the batch goes back and the owner is told once.
  f.setCloseError(undefined);
  f.advance(10 * 60_000);
  await restarted.pump();
  assert.equal(f.request('one').status, 'queued');
  assert.equal(f.rows().filter(row => String(row.sourceReplyId).startsWith('agent-notice:start-expired:')).length, 1);
});

for (const scenario of ['marker', 'history', 'claimed', 'different marker', 'long paste', 'truncated LONG6 paste', 'old truncated paste', 'ambiguous truncated paste'] as const) {
  test(`Windows Codex supplemental Enter: ${scenario}`, async t => {
    const f = fixture(t, CHANNEL, 'codex');
    f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
    f.router.admit(message('win'));
    const visible = '长消息测试：下面是一段填充文字，请忽略内容，最后只回 LONG6-OK。填充填充';
    const truncated = scenario === 'truncated LONG6 paste' || scenario === 'old truncated paste' || scenario === 'ambiguous truncated paste';
    const prompt = truncated ? visible + '填充'.repeat(900) : scenario === 'long paste' ? '中🙂\r\n'.repeat(600) : SECRET;
    await deliverComposed({
      store: f.store, logical: 'main', now: f.deps.now!, event() {}, preview: () => '',
      uncertain: () => assert.fail('unexpected uncertain delivery'), herdr: f.deps.herdr, log: f.deps.log,
      clearRebrief() {}, pokeIn() {},
    }, f.store.currentAgentSession('main')!, f.session.agentName, { batch: [f.request('win')], prompt }, true);
    const marker = markerOf(f.prompts[0]!.text);
    if (scenario === 'ambiguous truncated paste') {
      const session = f.store.currentAgentSession('main')!;
      f.store.recordPromptEnter('older-batch', marker, 3, session.id, session.startGen, f.deps.now!() - 1000,
        prompt.length, prompt + 'older suffix');
    }
    const screen = `› ${SECRET}\n  ${DELIVERY_NOTE}\n  ${scenario === 'different marker' ? '[heya-delivery:v1:other]' : marker}`;
    const pasteChars = 600 * 3 + [...f.prompts[0]!.text.slice(prompt.length)].length;
    f.setScreen(scenario === 'long paste' ? `› [Pasted Content ${pasteChars} chars]`
      : scenario === 'history' ? `${screen}\n\n› Try fixing a bug`
      : truncated ? `› ${scenario === 'old truncated paste' ? visible.replace('LONG6', 'LONG5') : visible}\n  填充填充填充\n  GPT-6.1-Sol xhigh · ~ HeyaTest` : screen);
    const keys = scenario === 'marker' || scenario === 'long paste' || scenario === 'truncated LONG6 paste' ? [['enter']] : [];
    if (scenario === 'claimed') {
      f.event('UserPromptSubmit', { prompt: SECRET, turn_id: 'turn-win' });
      f.router.ingest();
      assert.equal(f.request('win').status, 'sent');
    }
    f.advance(9_999);
    await f.router.pump();
    assert.deepEqual(f.keys, []);
    f.advance(1);
    await f.router.pump();
    assert.deepEqual(f.keys, keys);
    const retry = f.logs.map(line => JSON.parse(line)).filter(entry => entry.stage === 'enter-retry');
    assert.deepEqual(retry.map(entry => entry.result), keys.length ? ['attempt', 'rpc-ok']
      : scenario === 'claimed' ? [] : ['skipped-composer-mismatch']);
    f.advance(120_000);
    await f.router.pump();
    assert.deepEqual(f.keys, keys);
    assert.equal(f.prompts.length, 1);
  });
}


for (const outcome of ['recognizes long paste', 'expires after read failures'] as const) {
  test(`Windows Codex supplemental Enter retries screen reads every 10 seconds: ${outcome}`, async t => {
    const f = fixture(t, CHANNEL, 'codex');
    Object.assign(f.deps, { windows: true });
    f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
    f.router.admit(message('win', '中文'.repeat(1000)));
    await f.router.pump();
    assert.equal(f.prompts.length, 1);
    const chars = [...f.prompts[0]!.text].length;
    const expires = outcome === 'expires after read failures';
    let checks = 0, reads = 0;
    f.onGet(async () => {
      checks++;
      if (checks === 2) throw new HerdrError('terminal.get', 'unavailable', SECRET);
    });
    f.deps.herdr.readAgent = async () => {
      reads++;
      if (checks === 1) throw new HerdrError('terminal.read', 'timeout', SECRET);
      if (expires) throw new Error(SECRET);
      if (checks === 3) return '› Try fixing a bug';
      return `› [Pasted Content ${chars} chars]`;
    };
    const started = f.deps.now!();
    for (let attempt = 1; attempt <= (expires ? 12 : 4); attempt++) {
      f.advance(9_999);
      await f.router.pump();
      assert.equal(checks, attempt - 1);
      f.advance(1);
      await f.router.pump();
      assert.equal(checks, attempt);
    }
    assert.equal(f.request('win').status, expires ? 'uncertain' : 'sending');
    assert.deepEqual(f.keys, expires ? [] : [['enter']]);
    const failures = f.logs.map(line => JSON.parse(line)).filter(entry => entry.result === 'skipped-check-failed');
    assert.deepEqual(failures.map(entry => [entry.at - started, entry.reason]),
      Array.from({ length: expires ? 12 : 2 }, (_, index) => [(index + 1) * 10_000, ['timeout', 'unavailable'][index] ?? 'read-error']));
    f.advance(130_000);
    await f.router.pump();
    assert.equal(checks, expires ? 12 : 4);
    assert.equal(reads, checks - 1);
    assert.deepEqual(f.keys, expires ? [] : [['enter']]);
    assert.equal(f.prompts.length, 1);
  });
}

for (const arrival of ['after rotate', 'during rotate']) {
  test(`Windows Codex first prompt ${arrival} survives an unconfirmed paste write`, async t => {
    const f = fixture(t, CHANNEL, 'codex');
    Object.assign(f.deps, { windows: true });
    const ending = deferred(), ended = deferred();
    const newToken = TOKEN + '-new';
    f.store.forgetAgentSessionId(f.session.id);
    f.store.setAgentSessionOptions(f.session.id, { pendingAction: 'new' });
    f.deps.sessions.end = async session => {
      ending.resolve();
      await ended.promise;
      f.store.setAgentSessionStatus(session.id, 'ended', f.deps.now!());
    };
    f.setAgent({ pane_id: 'new-pane', agent_status: 'idle' });
    f.onStart(async (_first, logical) => {
      let session = f.store.currentAgentSession(logical);
      if (!session) {
        session = f.store.createAgentSession({ logical, kind: 'codex', agentName: 'heya-new', cwd: f.home,
          tokenHash: hashAgentToken(newToken) }, f.deps.now!());
        f.store.beginAgentStart(session.id, f.deps.now!());
        f.store.setAgentSessionStatus(session.id, 'active', f.deps.now!());
        return { state: 'starting' };
      }
      return { state: 'ready', session, agentName: session.agentName };
    });
    f.onPrompt(async (name, text) => {
      assert.equal(name, 'heya-new');
      f.setScreen(`› ${SECRET}\n  ${DELIVERY_NOTE}\n  ${markerOf(text)}`);
      throw new HerdrError('agent prompt', 'paste_unconfirmed', 'transport closed after paste');
    });
    const rotation = f.router.pump();
    await ending.promise;
    if (arrival === 'during rotate') f.router.admit(message('win'));
    ended.resolve();
    await rotation;
    if (arrival === 'after rotate') f.router.admit(message('win'));
    await f.router.pump();
    f.advance(1_000);
    await f.router.pump();
    assert.equal(f.request('win').status, 'sending');
    assert.equal(f.request('win').sessionRow, f.store.currentAgentSession('main')!.id);
    assert.equal(f.prompts.length, 1);
    f.advance(10_000);
    await f.router.pump();
    assert.deepEqual(f.keys, [['enter']]);
    const retry = f.logs.map(line => JSON.parse(line)).filter(entry => entry.stage === 'enter-retry');
    assert.deepEqual(retry.map(entry => [entry.at, entry.result]), [[f.deps.now!(), 'attempt'], [f.deps.now!(), 'rpc-ok']]);
    assert.ok(retry.every(entry => entry.batchId === f.request('win').batchId && entry.sessionRow === f.request('win').sessionRow));
    f.event('SessionStart', { session_id: 'session-new' }, f.store.currentAgentSession('main')!.startGen, newToken);
    f.event('UserPromptSubmit', { session_id: 'session-new', prompt: f.prompts[0]!.text }, undefined, newToken);
    f.router.ingest();
    assert.equal(f.request('win').status, 'sent');
    assert.equal(f.prompts.length, 1);
  });
}

test('Windows Claude splits the main prompt and only a matching hook claims it', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  let typed = '';
  f.deps.herdr.prompt = async (_name, text, beforeEnter, report) => {
    typed = text;
    f.setScreen(windowsClaudeScreen(markerOf(text)));
    assert.equal(await beforeEnter?.(), true);
    report?.('paste', 'written');
    report?.('enter', 'rpc-ok');
  };
  f.router.admit(message('win-claude'));
  await f.router.pump();
  assert.equal(f.request('win-claude').status, 'sending');
  assert.ok(typed.includes(markerOf(typed)));
  f.event('UserPromptSubmit', { prompt: 'unrelated', prompt_id: 'local-1', markerless: true });
  f.router.ingest();
  assert.equal(f.request('win-claude').status, 'sending');
  f.event('UserPromptSubmit', { prompt: typed, prompt_id: 'delivery-1' });
  f.router.ingest();
  assert.equal(f.request('win-claude').status, 'sent');
  const stages = f.logs.map(line => JSON.parse(line)).filter(entry => entry.event === 'windows-claude-prompt');
  assert.deepEqual(stages.map(e => [e.stage, e.result]), [['paste', 'written'], ['enter', 'rpc-ok']]);
});

for (const scenario of ['same-length draft', 'different marker', 'visible batch marker'] as const) {
  test(`Windows Claude unknown 的补按回车检查可见标记：${scenario}`, async t => {
    const f = fixture(t);
    f.deps.windows = true;
    f.setAgent({ pane_id: 'pane-1', agent_status: 'unknown' });
    f.router.admit(message('win-claude-retry'));
    await f.router.pump();
    const typed = f.prompts[0]!.text;
    const marker = markerOf(typed);
    const content = scenario === 'same-length draft' ? `[Pasted text #2 +${typed.split('\n').length} lines]`
      : scenario === 'different marker' ? '[heya-delivery:v1:different]' : marker;
    f.setScreen(`────────────\n❯ ${content}\n────────────\n  bypass permissions on (shift+tab to cycle)`);
    f.event('UserPromptSubmit', { prompt: 'unrelated', prompt_id: 'local-1', markerless: true });
    f.router.ingest();
    assert.equal(f.request('win-claude-retry').status, 'sending');
    f.advance(10_001);
    await f.router.pump();
    assert.deepEqual(f.keys, scenario === 'visible batch marker' ? [['enter']] : []);
    assert.equal(f.request('win-claude-retry').status, 'sending');
  });
}

test('Windows Claude 粘贴前发现本地草稿时将消息留在队列', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  f.deps.herdr.prompt = async (_name, _text, _beforeEnter, _report, beforePaste) => {
    f.setScreen('────────────\n❯ local draft\n────────────\n  bypass permissions on (shift+tab to cycle)');
    assert.equal(await beforePaste?.(), false);
    throw new HerdrError('agent prompt', 'agent_blocked', 'composer changed');
  };
  f.router.admit(message('win-claude-draft'));
  await f.router.pump();
  assert.equal(f.request('win-claude-draft').status, 'queued');
  assert.equal(f.reads.length, 1);
  assert.deepEqual(f.keys, []);
});

test('router: queued main chat waits for the old launch to become idle and restarts before dispatch', async t => {
  const f = fixture(t, CHANNEL, 'codex');
  let reloading = true, changed = true, restarted = 0;
  f.deps.launchReloadPending = () => reloading;
  f.deps.sessions.launchChanged = () => changed;
  f.deps.sessions.restart = async () => {
    assert.equal(f.prompts.length, 0);
    restarted++;
    changed = false;
    return true;
  };
  f.router.admit(message('switch'));
  await f.router.pump();
  assert.deepEqual(f.gets, []);
  reloading = false;
  await f.router.pump();
  assert.equal(restarted, 0);
  assert.equal(f.request('switch').status, 'queued');
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  await f.router.pump();
  assert.equal(restarted, 1);
  assert.equal(f.prompts.length, 0);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(restarted, 1);
});

test('Windows Claude model failure releases the current turn but a late Stop does not release the next turn', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  f.router.admit(message('model-error'));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt_id: 'failed-turn' });
  f.router.ingest();
  f.advance();
  f.event('StopFailure', { prompt_id: 'failed-turn', error: 'invalid_request', last_assistant_message: 'unsupported model' });
  f.router.ingest();
  assert.equal(f.request('model-error').status, 'uncertain');
  assert.ok(f.store.currentAgentSession('main')!.lastTurnAt! >= f.store.currentAgentSession('main')!.promptAt!);
  f.router.admit(message('resend'));
  await f.router.pump();
  assert.equal(f.request('resend').status, 'sending');
  f.advance();
  f.event('UserPromptSubmit', { prompt_id: 'next-turn' });
  f.router.ingest();
  f.advance();
  f.event('Stop', { prompt_id: 'failed-turn', last_assistant_message: 'late reply' });
  f.router.ingest();
  const current = f.store.currentAgentSession('main')!;
  assert.ok(current.lastTurnAt! < current.promptAt!);
  assert.equal(f.request('resend').status, 'sent');
});

const windowsClaudeScreen = (content: string) =>
  `────────────\n❯ ${content}\n────────────\n  bypass permissions on (shift+tab to cycle)`;

for (const status of ['idle', 'done'] as const) {
  test(`Windows Claude ${status} never retries Enter on an unrelated folded paste`, async t => {
    const f = fixture(t);
    f.deps.windows = true;
    f.setAgent({ pane_id: 'pane-1', agent_status: status });
    f.router.admit(message('folded'));
    await f.router.pump();
    f.setScreen(windowsClaudeScreen(`[Pasted text #2 +${f.prompts[0]!.text.split('\n').length} lines]`));
    f.advance(10_001);
    await f.router.pump();
    assert.deepEqual(f.keys, []);
  });
}

test('Windows Claude first Enter checks that the paste still has the batch marker', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  f.deps.herdr.prompt = async (_name, text, beforeEnter, _report, beforePaste) => {
    f.setScreen(windowsClaudeScreen(''));
    assert.equal(await beforePaste?.(), true);
    f.setScreen(windowsClaudeScreen('unrelated draft'));
    assert.equal(await beforeEnter?.(), false);
    f.setScreen(windowsClaudeScreen(`[Pasted text #1 +40 lines]\n  ${markerOf(text)}`));
    assert.equal(await beforeEnter?.(), true);
  };
  f.router.admit(message('first-enter'));
  await f.router.pump();
  assert.equal(f.request('first-enter').status, 'sending');
});

for (const [status, scenario] of [['idle', 'local turn'], ['done', 'local draft'], ['idle', 'turn begins during screen read']] as const) {
  test(`Windows Claude profile change keeps the pane with hc ${status} and ${scenario}`, async t => {
    const f = fixture(t);
    f.deps.windows = true;
    f.deps.sessions.launchChanged = () => true;
    let closed = 0;
    f.deps.sessions.restart = async () => { closed++; return true; };
    f.setAgent({ pane_id: 'pane-1', agent_status: status });
    f.setScreen(windowsClaudeScreen(scenario === 'local draft' ? 'draft' : ''));
    const localTurn = () => {
      f.event('UserPromptSubmit', { prompt: 'terminal prompt', markerless: true });
      f.router.ingest();
    };
    if (scenario === 'local turn') localTurn();
    if (scenario === 'turn begins during screen read') {
      const read = f.deps.herdr.readAgent!;
      f.deps.herdr.readAgent = async (...args) => {
        const screen = await read(...args);
        localTurn();
        return screen;
      };
    }
    f.router.admit(message('profile-change'));
    await f.router.pump();
    assert.equal(closed, 0);
    assert.equal(f.request('profile-change').status, 'queued');
  });
}

test('Windows Claude ignores a Stop from the previous generation even if the prompt ID matches', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  const gen = f.store.beginAgentStart(f.session.id, f.deps.now());
  f.event('SessionStart', {}, gen);
  f.router.ingest();
  f.router.admit(message('current-generation'));
  await f.router.pump();
  f.event('UserPromptSubmit', { prompt_id: 'repeated-id' }, gen);
  f.router.ingest();
  f.event('Stop', { prompt_id: 'repeated-id', last_assistant_message: 'stale reply' });
  f.router.ingest();
  assert.equal(f.request('current-generation').status, 'sent');
  f.event('Stop', { prompt_id: 'repeated-id', last_assistant_message: 'current reply' }, gen);
  f.router.ingest();
  assert.equal(f.request('current-generation').status, 'answered');
});

test('Windows Claude profile change closes an empty pane after a matching terminal turn ends', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  f.deps.sessions.launchChanged = () => true;
  let closed = 0;
  f.deps.sessions.restart = async () => { closed++; return true; };
  f.setAgent({ pane_id: 'pane-1', agent_status: 'unknown' });
  f.setScreen(windowsClaudeScreen(''));
  f.event('UserPromptSubmit', { prompt: 'terminal prompt', markerless: true });
  f.router.ingest();
  await f.router.pump();
  assert.equal(closed, 0);
  f.advance();
  f.event('StopFailure', { error: 'invalid_request' });
  f.router.ingest();
  await f.router.pump();
  assert.equal(closed, 1);
});

test('Windows Claude transcript-confirmed Esc releases the current turn', async t => {
  const f = fixture(t), path = join(f.home, 'transcript.jsonl');
  f.deps.windows = true;
  f.store.setAgentTranscript(f.session.id, path);
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('escape'));
  await f.router.pump();
  const text = f.prompts[0]!.text;
  f.event('UserPromptSubmit', { prompt: text, prompt_id: 'escaped-turn' });
  f.router.ingest();
  writeFileSync(path, [
    { type: 'user', promptId: 'escaped-turn', message: { content: text } },
    { type: 'user', message: { content: '[Request interrupted by user]' } },
  ].map(record => JSON.stringify(record)).join('\n') + '\n');
  f.advance(60_000);
  await f.router.pump();
  assert.equal(f.request('escape').status, 'uncertain');
  const current = f.store.currentAgentSession('main')!;
  assert.ok(current.lastTurnAt! >= current.promptAt!);
  assert.equal(current.activePromptId, null);
});


test('Windows Claude an ID-less local Stop releases its turn and a duplicate does not release the next', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  f.advance();
  f.event('UserPromptSubmit', { prompt: 'typed locally', prompt_id: '' });
  f.router.ingest();
  f.advance();
  f.event('Stop', { prompt_id: '', last_assistant_message: 'first local result' });
  f.router.ingest();
  const first = f.store.currentAgentSession('main')!;
  assert.ok(first.lastTurnAt !== null && first.lastTurnAt >= first.promptAt!);
  f.advance();
  f.event('UserPromptSubmit', { prompt: 'typed locally again', prompt_id: '' });
  f.router.ingest();
  f.advance();
  f.event('Stop', { prompt_id: '', last_assistant_message: 'first local result' }, undefined, TOKEN, first.lastTurnAt!);
  f.router.ingest();
  const second = f.store.currentAgentSession('main')!;
  assert.ok(second.lastTurnAt! < second.promptAt!);
  f.advance();
  f.event('Stop', { prompt_id: '', last_assistant_message: 'first local result' });
  f.router.ingest();
  f.setScreen(windowsClaudeScreen(''));
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.router.admit(message('after-idless-turn'));
  await f.router.pump();
  assert.equal(f.request('after-idless-turn').status, 'sending');
});

test('an outstanding deferred approval does not block a requested main rotation', async t => {
  const f = fixture(t);
  f.store.forgetAgentSessionId(f.session.id);
  f.store.setAgentSessionOptions(f.session.id, { pendingAction: 'new' });
  f.store.createApproval(`agent:${f.session.id}:session-1:retry:args:call`, 'Bash', {}, 'app', 60_000, f.deps.now!(),
    undefined, { noDeadline: true });
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.deps.sessions.end = async session => { f.store.setAgentSessionStatus(session.id, 'ended', f.deps.now!()); };
  await f.router.pump();
  assert.equal(f.store.agentSession(f.session.id)?.status, 'ended');
});

test('a queued switch resamples the terminal permission without a sent batch', async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => f.router.close());
  f.deps.herdr = nativeAware(f.deps.herdr, f.store, () => undefined);
  const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' },
    () => '排队的话', f.deps.now());
  const logical = taskLogical(task.id);
  const session = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'local-task', cwd: f.home,
    tokenHash: hashAgentToken(TOKEN + '-local') }, f.deps.now());
  f.store.updateAgentSessionIds(session.id, { workspaceId: 'task-ws', paneId: 'task-pane' });
  f.store.setAgentSessionStatus(session.id, 'active', f.deps.now());
  f.store.noteAgentPrompt(session.id, f.deps.now(), 'terminal-turn');
  f.store.setAgentSessionOptions(session.id, { pendingAction: 'new' });
  f.deps.sessions.end = async () => assert.fail('a working session must stay open');
  f.setAgent({ agent_status: 'blocked', blockedKind: 'permission', turn: 1 });
  await f.router.pump();
  assert.equal(waitObservation(f.store, logical)?.kind, 'permission');
  assert.equal(f.store.inFlightAgentRequests(logical).length, 0);
  const advance = async (ms: number) => {
    f.advance(ms);
    t.mock.timers.tick(ms);
    await f.router.drain();
  };
  await advance(30_000);
  assert.equal(f.gets.filter(name => name === 'local-task').length, 2);
  assert.equal(waitObservation(f.store, logical)?.kind, 'permission');
  f.setAgent({ agent_status: 'working', turn: 1 });
  await f.router.pump();
  assert.equal(f.gets.filter(name => name === 'local-task').length, 2);
  await advance(30_000);
  assert.equal(waitObservation(f.store, logical), undefined);
  assert.equal(f.store.inFlightAgentRequests(logical).length, 0);
  assert.deepEqual(f.keys, []);
});

test('a queued message without a switch clears the terminal permission when work resumes', async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => f.router.close());
  const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' },
    () => '排队的话', f.deps.now());
  const logical = taskLogical(task.id);
  const session = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'local-task', cwd: f.home,
    tokenHash: hashAgentToken(TOKEN + '-local') }, f.deps.now());
  f.store.updateAgentSessionIds(session.id, { workspaceId: 'task-ws', paneId: 'task-pane' });
  f.store.setAgentSessionStatus(session.id, 'active', f.deps.now());
  f.store.noteAgentPrompt(session.id, f.deps.now(), 'terminal-turn');
  const herdr = nativeAware(f.deps.herdr, f.store, () => undefined);
  f.deps.herdr = herdr;
  f.deps.sessions = new AgentSessionManager({
    home: f.home, store: f.store, repoRoot: f.home, now: f.deps.now,
    herdr: {
      ...herdr,
      async createWorkspace() { assert.fail('the task must keep its workspace'); },
      async closeWorkspace() { assert.fail('the task must keep its workspace'); },
      async startClaude() { assert.fail('the task must keep its session'); },
      async paneTerminal() { assert.fail('the task must keep its pane'); },
      async readAgent() { return ''; },
    },
    config: {
      kind: 'claude', herdrSession: 'test', runtime: 'hc', hcBin: 'hc', guard: { rules: [] },
      rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 },
      transcripts: { keepDays: 30, maxMiB: 100 },
    },
    context: () => ({}), approvalTtlMs: 60_000, log: () => {}, ingest: () => {}, notice: () => {},
  });
  f.setAgent({ pane_id: 'task-pane', agent_status: 'blocked', blockedKind: 'permission', turn: 1 });
  await f.router.pump();
  assert.equal(waitObservation(f.store, logical)?.kind, 'permission');
  assert.equal(f.store.queuedAgentRequests(logical).length, 1);
  assert.equal(f.store.inFlightAgentRequests(logical).length, 0);

  f.setAgent({ pane_id: 'task-pane', agent_status: 'working', turn: 1 });
  f.advance(1000);
  t.mock.timers.tick(1000);
  await f.router.drain();
  assert.equal(waitObservation(f.store, logical), undefined);
  assert.equal(f.store.currentAgentSession(logical)?.id, session.id);
  assert.equal(f.store.queuedAgentRequests(logical).length, 1);
  assert.equal(f.store.inFlightAgentRequests(logical).length, 0);
});

function loadTask(t: TestContext, mode: 'new' | 'parked' | 'running' | 'remote' = 'new') {
  const f = fixture(t);
  t.after(() => f.router.close());
  const task = f.store.createAgentTask({ title: 'load task', cwd: f.home, kind: 'claude', model: null, effort: null,
    outlet: 'app', ...(mode === 'remote' ? { machine: 'mac-b' } : {}) }, () => 'work', f.deps.now());
  const logical = taskLogical(task.id);
  if (mode !== 'new') {
    const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'load-task', cwd: f.home,
      tokenHash: hashAgentToken(TOKEN + '-load') }, f.deps.now());
    if (mode === 'running') f.store.updateAgentSessionIds(row.id, { workspaceId: 'ws', paneId: 'pane' });
    f.store.setAgentSessionStatus(row.id, 'active', f.deps.now());
  }
  f.setResult({ state: 'starting' });
  let overloaded = true, checks = 0;
  f.deps.loadGate = { overloaded: () => { checks++; return { overloaded }; } };
  return { ...f, task, logical, checks: () => checks, healthy: () => { overloaded = false; },
    results: () => f.logs.map(line => JSON.parse(line).result) };
}

for (const mode of ['new', 'parked'] as const) test(`router load: ${mode} waits once, pokes, excludes load wait from start clock`, async t => {
  const f = loadTask(t, mode);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await f.router.pump();
  assert.deepEqual(f.ensures, []);
  assert.equal(f.results().filter(r => r === 'load-wait').length, 1);
  f.advance(60_000);
  t.mock.timers.tick(60_000);
  await f.router.drain();
  assert.equal(f.checks(), 2, 'scheduled wake checks load again');
  f.advance(10 * 60_000);
  await f.router.pump();
  assert.deepEqual(f.ensures, []);
  assert.equal(f.results().filter(r => r === 'load-wait').length, 1);
  f.healthy();
  await f.router.pump();
  assert.deepEqual(f.ensures, [f.logical]);
  assert.equal(f.store.queuedAgentRequests(f.logical).length, 1, 'load waiting must not exhaust the start limit');
  assert.equal(f.store.agentTask(f.task.id)!.status, 'running');
});

test('router load: at 15 minutes allows one attempt and resets the load wait', async t => {
  const f = loadTask(t);
  await f.router.pump();
  f.advance(15 * 60_000 - 1);
  await f.router.pump();
  assert.equal(f.ensures.length, 0);
  f.advance(1);
  await f.router.pump();
  assert.deepEqual(f.ensures, [f.logical]);
  assert.equal(f.results().filter(r => r === 'load-wait-expired').length, 1);
  f.advance(1000);
  await f.router.pump();
  assert.equal(f.ensures.length, 1);
  assert.equal(f.results().filter(r => r === 'load-wait').length, 2);
});

for (const mode of ['new', 'running', 'remote'] as const) test(`router load: ${mode} passes when healthy or exempt`, async t => {
  const f = loadTask(t, mode);
  if (mode === 'new') f.healthy();
  await f.router.pump();
  assert.deepEqual(f.ensures, [f.logical]);
  assert.ok(!f.results().includes('load-wait'));
  assert.equal(f.checks(), mode === 'new' ? 1 : 0);
});

test('router load: main and pending restart are not gated', async t => {
  const f = loadTask(t, 'parked');
  const row = f.store.currentAgentSession(f.logical)!;
  f.store.setAgentSessionOptions(row.id, { pendingAction: 'restart' });
  let restarts = 0;
  f.deps.sessions.restart = async () => { restarts++; return true; };
  f.router.admit(message('load-main'));
  await f.router.pump();
  assert.ok(f.ensures.includes('main'));
  assert.equal(restarts, 1);
  assert.equal(f.checks(), 0);
});

test('router load: sleep keeps workspace IDs, but waking the sleeping process waits', async t => {
  const f = loadTask(t, 'running');
  const row = f.store.currentAgentSession(f.logical)!;
  const requests = f.store.queuedAgentRequests(f.logical).map(r => r.requestId);
  f.store.transitionAgentRequests(requests, 'sending', { batchId: 'sleep-batch', sessionRow: row.id }, f.deps.now());
  f.store.transitionAgentRequests(requests, 'sent', undefined, f.deps.now());
  f.store.transitionAgentRequests(requests, 'answered', undefined, f.deps.now());
  f.store.setAgentTaskStatus(f.task.id, 'idle', f.deps.now());
  f.store.recordAgentTurn(row.id, undefined, f.deps.now());
  f.deps.sessions.restart = async () => true;
  f.advance(31 * 60_000);
  f.setAgent(undefined);
  await f.router.pump();
  assert.notEqual(f.store.currentAgentSession(f.logical)!.workspaceId, null);
  assert.ok(f.store.sendAgentTask(f.task.id, 'wake', f.deps.now()));
  await f.router.pump();
  assert.equal(f.ensures.length, 0);
  assert.ok(f.results().includes('load-wait'));
});
