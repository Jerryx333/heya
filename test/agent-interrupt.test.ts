import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildGuard, ownerApproved, writeGuard } from '../src/agent/guard.ts';
import type { HerdrAgent } from '../src/agent/herdr.ts';
import { AgentHookServer, INTERRUPTED } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { AgentProgress, discordProgressText, type ProgressState } from '../src/agent/progress.ts';
import { AgentRouter, type AgentRouterDeps } from '../src/agent/router.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { DiscordChannel, type ApprovalButtons, type DiscordClient, type DiscordInteraction, type DiscordTarget } from '../src/channels/discord/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import type { DiscordConfig } from '../src/config/index.ts';
import { deliver } from '../src/outbox/index.ts';
import { Store } from '../src/store/index.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';

// The owner's new message interrupting a turn that waits on the owner
// (docs/design.md「防误操作」), end to end: a real store, the real hook CLI over
// the real hook socket, the router with a fake herdr, Discord over a fake client.

const cli = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
const OWNER = '111', HOME = '222';
const DM = OWNER, HOME_OUTLET = `channel:${HOME}`;
const config: DiscordConfig = { transport: 'discord', ownerUserId: OWNER, tokenEnv: 'HEYA_UNIT_DISCORD_TOKEN', allowedChannelIds: [HOME], homeChannelId: HOME };
// Message bodies, errors and hook tokens never reach a log.
const SECRET = 'fake-interrupt-SECRET-words';
const VOIDED = '没回答，这条命令没有执行';
const ENDED = '这轮已经结束，现在回答会作为新消息发给 heya';
const STUCK = '上一轮按了 Esc 还没停下，你的新消息先排着，等它停下再处理；要马上结束这一轮，发 /stop。';
const ASK = [{ question: '用哪个方案？', header: '方案', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }];
// What the hook CLI prints.
const denied = (reason: string) => ({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason });
const allowed = { hookEventName: 'PreToolUse', permissionDecision: 'allow', additionalContext: ownerApproved('app') };
const refused = (message: string) => ({ hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } });

const dm = (id: string, content: string, replyToId?: string): InboundMessage =>
  ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content, ...(replyToId ? { replyToId } : {}) });
const inHome = (id: string, content: string): InboundMessage =>
  ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: false, channelId: HOME, content });
// As the App channel hands over a request it has verified.
const app = (id: string, content: string): InboundMessage =>
  ({ id: `app:${id}`, requestId: `app:${id}`, authorId: 'device-1', dm: false, via: 'app', content });

// Transcript entries as Claude writes them.
const at = (ms: number) => new Date(ms).toISOString();
const said = (promptId: string, content: string, ms: number) =>
  ({ type: 'user', promptId, origin: { kind: 'human' }, timestamp: at(ms), message: { role: 'user', content } });
const working = (id: string, ms: number) =>
  ({ type: 'assistant', timestamp: at(ms), message: { id, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'text', text: '在做' }] } });
const finished = (id: string, text: string, ms: number) =>
  ({ type: 'assistant', timestamp: at(ms), message: { id, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
// What Claude writes once Esc interrupted the turn.
const escaped = (promptId: string, ms: number) =>
  ({ type: 'user', promptId, timestamp: at(ms), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });

const within = <T>(promise: Promise<T>, what: string, ms = 10_000): Promise<T> =>
  Promise.race([promise, sleep(ms, undefined, { ref: false }).then((): never => { throw new Error(`${what} timed out`); })]);
async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    assert.ok(Date.now() < deadline, `${what} did not happen`);
    await sleep(10);
  }
}

type Payload = { content: string; components: ApprovalButtons };
// Discord as heya's client sees it: every send gets a message ID; edits are recorded.
class FakeClient implements DiscordClient {
  userId = 'bot';
  sends: { to: string; content: string }[] = [];
  edits: { to: string; messageId: string; content: string; components?: ApprovalButtons }[] = [];
  on() {}
  async login() {}
  private sent(to: string, content: string) { this.sends.push({ to, content }); return { id: `msg-${this.sends.length}` }; }
  async sendDM(userId: string, content: string) { return this.sent(userId, content); }
  async sendChannel(channelId: string, content: string) { return this.sent(`channel:${channelId}`, content); }
  async react() {}
  async editMessage(target: DiscordTarget, messageId: string, content: string, components?: ApprovalButtons) {
    this.edits.push({ to: 'userId' in target ? target.userId : `channel:${target.channelId}`, messageId, content, ...(components ? { components } : {}) });
  }
  destroy() {}
}

function fixture(t: TestContext, options: { sendKeys?: false } = {}) {
  // Unix socket paths stay short on macOS, whatever its TMPDIR.
  const root = mkdtempSync(join(tmpdir(), 'heya-int-'));
  const home = join(root, 'home');
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(root, 'heya.db'));
  store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  const client = new FakeClient();
  const channel = new DiscordChannel(config, client, () => {}, store);
  // heya's clock (router, hook server, progress): it moves only when a test moves it.
  let clock = Math.floor(Date.now() / 1000) * 1000;
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-i', cwd: home, tokenHash: hashAgentToken(token) }, clock);
  store.updateAgentSessionIds(session.id, { sessionId: 'sess-1', paneId: 'pane-1' });
  store.setAgentSessionStatus(session.id, 'active', clock);
  const guard = buildGuard({}, [], 600_000);
  writeGuard(home, guard);
  const logs: string[] = [], prompts: string[] = [], keys: string[] = [];
  let agent: HerdrAgent | undefined = { pane_id: 'pane-1', agent_status: 'working' };
  let onKeys = async () => {};
  let keysFail = false;
  const herdr: AgentRouterDeps['herdr'] = {
    async prompt(_name, text) { prompts.push(text); },
    async getAgent() { return agent; },
    ...options.sendKeys === false ? {} : { async sendKeys(name: string, sent: string[]) {
      if (keysFail) throw new Error(SECRET);
      keys.push(`${name}:${sent.join(',')}`);
      await onKeys();
    } },
  };
  const deps: AgentRouterDeps = { home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: line => { logs.push(line); }, herdr,
    sessions: { async ensure(logical = 'main') {
      const current = store.currentAgentSession(logical)!;
      return { state: 'ready', session: current, agentName: current.agentName };
    } } };
  let router = new AgentRouter(deps);
  // Progress as the daemon wires it, with the status message at once.
  const sends: string[] = [], edits: string[] = [], states: ProgressState[] = [];
  const progress = new AgentProgress({ store, now: () => clock, log: () => {}, statusAfterMs: 0,
    send: async (_to, text) => { sends.push(text); return 'status-1'; }, edit: async (_to, _id, text) => { edits.push(text); } });
  progress.subscribe(state => { states.push(state); });
  const server = new AgentHookServer({ store, ownerUserId: OWNER, homeChannelId: HOME, guard, now: () => clock, log: line => { logs.push(line); },
    pollMs: 10, destination: logical => router.outlet(logical), progress: progress.note });
  // Hook calls the server is answering right now.
  let active = 0;
  let listener: Awaited<ReturnType<typeof listenHookSocket>> | undefined;
  const children = new Set<ChildProcess>();
  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    await listener?.close().catch(() => {});
    await channel.close();
    try {
      for (const line of logs) {
        assert.ok(!line.includes('SECRET') && !line.includes(token), 'logs omit message bodies, errors and tokens');
        assert.ok(Object.keys(JSON.parse(line) as object).every(key => ['event', 'logical', 'count', 'length', 'result', 'waitedMs'].includes(key)), line);
      }
    } finally {
      store.close();
      if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
      rmSync(root, { recursive: true, force: true });
    }
  });
  // A hook as Claude runs it: bin/heya-hook, its JSON on stdin.
  function hook(event: 'PreToolUse' | 'PermissionRequest', input: Record<string, unknown>, as = { token, sessionId: 'sess-1' }) {
    const child = spawn(cli, [event], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root,
      HEYA_HOME: home, HEYA_AGENT_TOKEN: as.token, TMPDIR: '/tmp/' } });
    children.add(child);
    let stdout = '', stderr = '', closed = false;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.end(JSON.stringify({ session_id: as.sessionId, hook_event_name: event, ...input }));
    const done = new Promise<{ signal: NodeJS.Signals | null; output: unknown }>(resolve => child.on('close', (_code, signal) => {
      closed = true;
      children.delete(child);
      assert.ok(!stdout.includes(as.token) && !stderr.includes(as.token));
      resolve({ signal, output: stdout ? (JSON.parse(stdout) as { hookSpecificOutput: unknown }).hookSpecificOutput : undefined });
    }));
    return { child, done, closed: () => closed };
  }
  let calls = 0;
  const bash = (command = 'git push -f origin main') =>
    hook('PreToolUse', { tool_name: 'Bash', tool_use_id: `toolu_${++calls}`, tool_input: { command } });
  const ask = () => hook('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions: ASK } });
  const plan = () => hook('PermissionRequest', { tool_name: 'ExitPlanMode', tool_input: { plan: '先改登录，再改支付' } });
  // The newest pending approval or question.
  const pending = (table: 'approvals' | 'agent_questions') => {
    const row = store.db.prepare(`SELECT id FROM ${table} WHERE status='pending' ORDER BY rowid DESC LIMIT 1`).get();
    return row ? String(row.id) : undefined;
  };
  const spool = join(home, 'agent', 'spool'), transcriptPath = join(root, 'session.jsonl'), entries: object[] = [];
  let serial = 0;
  // A hook event of the main session, as the hook spools it.
  const event = (name: string, payload: Record<string, unknown>, as = { token, sessionId: 'sess-1' }) => {
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    const path = join(spool, `${String(++serial).padStart(4, '0')}.json`);
    writeFileSync(path,
      JSON.stringify({ v: 1, event: name, token: as.token, receivedAt: clock, payload: { session_id: as.sessionId, ...payload } }), { mode: 0o600 });
    return path;
  };
  const transcript = (...more: object[]) => {
    entries.push(...more);
    writeFileSync(transcriptPath, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  };
  const core = { async submit() { assert.fail('the owner\'s messages go to the main session'); } };
  const accept = (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [HOME], HOME, router);
  // The message enters the main session, goes to the agent and is confirmed as prompt `promptId`; the agent works on it.
  async function begin(message: InboundMessage, promptId: string): Promise<string> {
    await accept(message);
    await router.pump();
    assert.equal(withoutMarker(prompts.at(-1)!), message.content);
    event('UserPromptSubmit', { prompt: submitted(store, 'main', message.content), prompt_id: promptId, transcript_path: transcriptPath });
    router.ingest();
    transcript(said(promptId, message.content, clock), working(`${promptId}-1`, clock));
    const batch = store.inFlightAgentRequests('main');
    assert.deepEqual(batch.map(request => request.status), ['sent']);
    return batch[0].batchId!;
  }
  // Sends and edits what is due on Discord, then what that lets through.
  async function flush() {
    for (let i = 0; i < 5 && (store.due(clock).length || store.dueEdits(clock).length); i++) await deliver(store, channel, 100, clock);
  }
  // The owner presses a button; returns what the message shows at once.
  async function press(customId: string): Promise<Payload> {
    const shown: Payload[] = [];
    const interaction: DiscordInteraction = { customId, user: { id: OWNER }, isButton: () => true,
      async deferUpdate() {}, async reply() {}, async editReply(payload) { shown.push(payload); } };
    await channel.handleInteraction(interaction, store);
    assert.equal(shown.length, 1);
    return shown[0];
  }
  return {
    store, client, session, home, prompts, keys, sends, edits, states, progress, hook, bash, ask, plan, pending, event, transcript,
    accept, begin, flush, press,
    listen: async () => {
      listener = await listenHookSocket(home, () => {}, (request, signal) => {
        active++;
        return server.handle(request, signal).finally(() => { active--; });
      });
    },
    active: () => active,
    get router() { return router; },
    // heya restarts: a new router over the same store.
    restart: () => { router = new AgentRouter(deps); },
    now: () => clock, advance: (ms: number) => { clock += ms; }, set: (ms: number) => { clock = ms; },
    tick: async () => { clock += 1_000; await progress.tick(); },
    setAgent: (value: HerdrAgent | undefined) => { agent = value; },
    onKeys: (callback: () => Promise<void>) => { onKeys = callback; },
    failKeys: (value: boolean) => { keysFail = value; },
    // The message an outbox source went out as.
    message: (source: string) => store.db.prepare('SELECT platformId, content FROM outbox WHERE sourceReplyId=? ORDER BY chunk DESC LIMIT 1').get(source) as
      { platformId: string; content: string },
    watermark: () => store.eventBounds().watermark,
    events: (after: number) => store.eventsAfter(after, 100).map(item => ({ kind: item.kind, outlet: item.outlet, requestId: item.requestId, text: item.text, data: item.data })),
    // What heya said besides its approval and question messages: replies and notices.
    replies: () => store.db.prepare("SELECT toUser, content FROM outbox WHERE approvalId IS NULL AND sourceReplyId NOT LIKE 'question:%' ORDER BY id").all()
      .map(row => [String(row.toUser), String(row.content)]),
    // The results logged for an event (a hook op is `hook:<op>`), in order.
    results: (name: string) => logs.map(line => JSON.parse(line) as { event: string; result: string }).filter(line => line.event === name).map(line => line.result),
  };
}

test('Heya: a completed hook leaves the card pending while the next owner message reaches the session', async t => {
  const f = fixture(t);
  await f.listen();
  const batchId = await f.begin(app('a1', '准备操作'), 'p1');
  const call = await within(f.bash().done, 'the immediate approval denial', 3000);
  assert.match((call.output as { permissionDecisionReason: string }).permissionDecisionReason, /请先结束本轮/);
  const card = f.pending('approvals')!;
  await f.accept(app('a2', '先告诉我目前的情况'));
  assert.equal(f.store.approval(card)?.status, 'pending');
  assert.equal(f.store.agentInterrupt(batchId), undefined);
  assert.deepEqual(f.keys, []);
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '已交老板审批。' });
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  await f.router.pump();
  assert.equal(withoutMarker(f.prompts.at(-1)!), '先告诉我目前的情况');
  assert.equal(f.store.approval(card)?.status, 'pending');

  f.event('UserPromptSubmit', { prompt: submitted(f.store, 'main', '先告诉我目前的情况'), prompt_id: 'p2' });
  f.router.ingest();
  assert.equal(f.store.decideAppApproval(card, 'approve', undefined, f.now()), 'approved');
  assert.equal(f.store.decideAppApproval(card, 'approve', undefined, f.now()), 'approved');
  assert.equal(f.store.queuedAgentRequests('main').filter(row => row.requestId === `approval-retry:${card}`).length, 1);
  f.event('Stop', { prompt_id: 'p2', last_assistant_message: '还在等批。' });
  await f.router.pump();
  assert.match(withoutMarker(f.prompts.at(-1)!), /老板已批准，请原样重新执行：git push -f origin main/);
});

test('interrupt: a new message while an approval waits voids it; its hook is held until Esc ends it; the message goes in once the turn has ended', async t => {
  const f = fixture(t);
  await f.listen();
  const batchId = await f.begin(dm('m1', `推一下，${SECRET}`), 'p1');
  const call = f.bash();
  const id = await until(() => f.pending('approvals'), 'the approval');
  await f.flush();
  const asked = f.message(`approval:${id}`);
  // The owner writes again in the same DM, quoting nothing: a new message, so it interrupts.
  const watermark = f.watermark(), interruptedAt = f.now();
  await f.accept(dm('m2', `先别推，${SECRET}`));
  assert.equal(f.store.approval(id)!.status, 'expired');
  assert.deepEqual(f.events(watermark), [
    { kind: 'in', outlet: DM, requestId: 'discord:m2', text: `先别推，${SECRET}`, data: { via: 'discord' } },
    { kind: 'decision', outlet: DM, requestId: null, text: VOIDED, data: { target: 'approval', targetId: id, status: 'voided', via: 'system' } },
  ]);
  assert.deepEqual(f.store.agentInterrupt(batchId),
    { batchId, logical: 'main', requestId: 'discord:m2', createdAt: interruptedAt, keysAt: null, keys: 0, open: true });
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.requestId), ['discord:m2']);
  await f.flush();
  assert.deepEqual(f.client.edits, [{ to: DM, messageId: asked.platformId, content: `${asked.content}\n\n${VOIDED}` }]);
  // The hook is held: the agent gets no deny to carry on with before Esc.
  await sleep(150);
  assert.equal(call.closed(), false);
  // Esc ends the turn, and the hook with it (Claude Code ends a running hook on Esc; to be checked in a real session).
  f.onKeys(async () => { call.child.kill('SIGTERM'); await call.done; });
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc']);
  assert.deepEqual(await call.done, { signal: 'SIGTERM', output: undefined });
  await until(() => f.results('hook:pretool').includes('disconnected') || undefined, 'the hook disconnecting');
  const interrupt = f.store.agentInterrupt(batchId)!;
  assert.deepEqual([interrupt.keys, interrupt.keysAt], [1, f.now()]);
  // Until the turn is seen to end, the message waits.
  f.advance(1_000);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.store.agentRequest('discord:m2')!.status, 'queued');
  // The transcript shows the interruption: the turn ends interrupted and the message goes in, in the same pass.
  f.transcript(escaped('p1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), [`推一下，${SECRET}`, `先别推，${SECRET}`]);
  assert.deepEqual(['discord:m1', 'discord:m2'].map(request => f.store.agentRequest(request)!.status), ['interrupted', 'sending']);
  assert.equal(f.store.agentInterrupt(batchId)!.open, false);
  // No reply, no notice: the approval's message already says what became of it.
  assert.deepEqual(f.replies(), []);
  // The old turn's late Stop is only recorded: never sent, never a completed turn; nor is a replay of it.
  for (let i = 0; i < 2; i++) {
    f.event('Stop', { prompt_id: 'p1', last_assistant_message: `那我不推了，${SECRET}` });
    f.router.ingest();
  }
  assert.deepEqual(f.results('Stop'), ['late-interrupted', 'duplicate']);
  assert.deepEqual(f.replies(), []);
  assert.deepEqual(['discord:m1', 'discord:m2'].map(request => f.store.agentRequest(request)!.status), ['interrupted', 'sending']);
});

test('interrupt: when Esc does not end the hook, the hold runs out 15 s after the first Esc; calls made meanwhile get no card and the same deny', async t => {
  const f = fixture(t);
  await f.listen();
  await f.begin(dm('m1', '清理一下分支'), 'p1');
  const call = f.bash();
  await until(() => f.pending('approvals'), 'the approval');
  await f.accept(dm('m2', '先别清理'));
  // A call while the interrupt is under way (a parallel tool call, say) is held too: no approval, nothing for the owner.
  const parallel = f.bash('git reset --hard');
  await until(() => f.active() === 2 || undefined, 'the second hook call');
  await sleep(100);
  assert.equal(Number(f.store.db.prepare('SELECT count(*) AS n FROM approvals').get()!.n), 1);
  assert.equal(f.store.list().length, 1, 'only the first approval\'s message');
  await f.router.pump();
  const keysAt = f.now();
  assert.deepEqual(f.keys, ['heya-main-i:esc']);
  // Nothing confirmed the end 5 s on: one more Esc, never two in a row.
  f.set(keysAt + 4_000);
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc']);
  f.set(keysAt + 5_000);
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc', 'heya-main-i:esc']);
  assert.equal(f.store.agentInterrupt(f.store.agentRequest('discord:m1')!.batchId!)!.keysAt, keysAt, 'the hold counts from the first Esc');
  f.set(keysAt + 14_999);
  await sleep(150);
  assert.deepEqual([call.closed(), parallel.closed()], [false, false]);
  f.set(keysAt + 15_000);
  for (const held of [call, parallel]) assert.deepEqual(await within(held.done, 'the hold'), { signal: null, output: denied(INTERRUPTED) });
  assert.deepEqual(f.results('hook:pretool'), ['interrupted', 'interrupted']);
  // The turn has not ended yet: the message still waits.
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'sent');
  assert.equal(f.prompts.length, 1);
  // The agent takes the deny and ends its turn: its Stop ends it interrupted, and its words are only recorded.
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: `好，停下了，${SECRET}` });
  await f.router.pump();
  assert.deepEqual(f.results('Stop'), ['interrupted']);
  assert.deepEqual(f.prompts.map(withoutMarker), ['清理一下分支', '先别清理']);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
  assert.deepEqual(f.replies(), []);
});

for (const kind of ['ask', 'plan'] as const) {
  test(`interrupt: a ${kind === 'ask' ? 'question' : 'plan'} waiting ends as ended; a late press shows that, typing answers nothing, and the turn ending lets its hook go`, async t => {
    const f = fixture(t);
    await f.listen();
    await f.begin(dm('m1', '帮我想想'), 'p1');
    const call = kind === 'ask' ? f.ask() : f.plan();
    const id = await until(() => f.pending('agent_questions'), 'the question');
    await f.flush();
    const asked = f.message(`question:${id}:0`);
    // Words typed in the App are never an answer: while heya waits, they interrupt.
    const watermark = f.watermark();
    await f.accept(app('a1', `换个话题，${SECRET}`));
    assert.equal(f.store.agentQuestion(id)!.status, 'ended');
    assert.deepEqual(f.events(watermark), [
      { kind: 'in', outlet: 'app', requestId: 'app:a1', text: `换个话题，${SECRET}`, data: { via: 'app' } },
      { kind: 'decision', outlet: DM, requestId: null, text: ENDED, data: { target: 'question', targetId: id, status: 'ended', via: 'system' } },
    ]);
    await f.flush();
    assert.deepEqual(f.client.edits, [{ to: DM, messageId: asked.platformId, content: `${asked.content}\n\n${ENDED}` }]);
    // Too late: a press shows what became of it and changes nothing; neither typing nor quoting answers it.
    const after = f.watermark();
    for (const choice of kind === 'ask' ? ['0', '1'] : ['approve', 'revise'])
      assert.deepEqual(await f.press(`heya:act:q:${id}:0:${choice}`), { content: `${asked.content}\n\n${ENDED}`, components: [] });
    assert.equal(f.store.answerQuestionByText(DM, OWNER, OWNER, '批准'), false);
    assert.equal(f.store.answerQuestionByReply(asked.platformId, DM, OWNER, OWNER, 'A'), false);
    assert.deepEqual(f.events(after), []);
    assert.equal(f.store.agentQuestion(id)!.status, 'ended');
    // Esc does not end this hook; the turn ending, well before the hold runs out, lets it go.
    await f.router.pump();
    assert.deepEqual(f.keys, ['heya-main-i:esc']);
    await sleep(150);
    assert.equal(call.closed(), false);
    f.transcript(escaped('p1', f.now()));
    f.advance(1_000);
    await f.router.pump();
    assert.deepEqual(f.prompts.map(withoutMarker), ['帮我想想', `换个话题，${SECRET}`]);
    assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
    assert.deepEqual(await within(call.done, 'the question hook'), { signal: null, output: refused(INTERRUPTED) });
    assert.deepEqual(f.results('hook:permission'), ['interrupted']);
  });
}

test('interrupt: typed words answer the only question in its own outlet without interrupting; typed in another outlet they interrupt', async t => {
  const f = fixture(t);
  await f.listen();
  const batchId = await f.begin(inHome('c1', '帮我选一个'), 'p1');
  const first = f.ask();
  const id = await until(() => f.pending('agent_questions'), 'the question');
  assert.equal(f.store.agentQuestion(id)!.destination, HOME_OUTLET);
  const watermark = f.watermark();
  await f.accept(inHome('c2', 'B'));
  assert.equal(f.store.agentQuestion(id)!.status, 'answered');
  const answered = await within(first.done, 'the answered hook');
  assert.equal((answered.output as { decision: { behavior: string } }).decision.behavior, 'allow');
  assert.deepEqual(f.events(watermark).filter(event => event.kind === 'in'),
    [{ kind: 'in', outlet: HOME_OUTLET, requestId: 'discord:c2', text: 'B', data: { via: 'discord', handled: 'question' } }]);
  assert.equal(f.store.agentInterrupt(batchId), undefined);
  assert.deepEqual(f.store.queuedAgentRequests('main'), []);
  await f.router.pump();
  assert.deepEqual(f.keys, []);
  // The turn asks again; this time the owner types in the DM, not the question's outlet: that interrupts.
  const second = f.ask();
  const id2 = await until(() => f.pending('agent_questions'), 'the second question');
  await f.accept(dm('d1', '先停一下'));
  assert.equal(f.store.agentQuestion(id2)!.status, 'ended');
  assert.equal(f.store.agentInterrupt(batchId)!.requestId, 'discord:d1');
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc']);
  f.transcript(escaped('p1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), ['帮我选一个', '先停一下']);
  assert.deepEqual(await within(second.done, 'the second hook'), { signal: null, output: refused(INTERRUPTED) });
});

test('interrupt: of an answer and an interrupting message, the one committed first counts; an approval given first still runs', async t => {
  const f = fixture(t);
  await f.listen();
  const batchId = await f.begin(dm('m1', '发布新版本'), 'p1');
  // The App card approves first: the message right after finds nothing waiting, so it only queues.
  const first = f.bash();
  const a1 = await until(() => f.pending('approvals'), 'the first approval');
  assert.ok(f.store.decideApproval(a1, 'approve', OWNER, OWNER, f.now(), undefined, 'app'));
  await f.accept(dm('m2', '顺便更新文档'));
  assert.equal(f.store.agentInterrupt(batchId), undefined);
  assert.deepEqual(await within(first.done, 'the approved hook'), { signal: null, output: allowed });
  // An approval and a question wait together. The approval is given and, before its hook has used it, a
  // message arrives from the App (in the DM, typing would answer the question): it interrupts for the
  // question and leaves the approval as given.
  const second = f.bash('git reset --hard'), question = f.ask();
  const a2 = await until(() => f.pending('approvals'), 'the second approval');
  const q = await until(() => f.pending('agent_questions'), 'the question');
  await f.flush();
  const asked = f.message(`question:${q}:0`);
  assert.ok(f.store.decideApproval(a2, 'approve', OWNER, OWNER, f.now(), undefined, 'app'));
  const watermark = f.watermark();
  await f.accept(app('a3', '算了，都别做了'));
  assert.equal(f.store.agentInterrupt(batchId)!.requestId, 'app:a3');
  assert.equal(f.store.agentQuestion(q)!.status, 'ended');
  assert.deepEqual(f.events(watermark).map(event => [event.kind, event.data?.target ?? null, event.data?.status ?? null]),
    [['in', null, null], ['decision', 'question', 'ended']]);
  assert.deepEqual(await within(second.done, 'the second approved hook'), { signal: null, output: allowed });
  assert.equal(f.store.approval(a2)!.status, 'used');
  // The question's button, pressed after the message committed, changes nothing.
  assert.deepEqual(await f.press(`heya:act:q:${q}:0:0`), { content: `${asked.content}\n\n${ENDED}`, components: [] });
  assert.equal(f.store.agentQuestion(q)!.status, 'ended');
  // Once the turn has ended, the queued messages go in, in their order, one outlet per turn.
  await f.router.pump();
  f.transcript(escaped('p1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), ['发布新版本', '顺便更新文档']);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.requestId), ['app:a3']);
  assert.deepEqual(await within(question.done, 'the question hook'), { signal: null, output: refused(INTERRUPTED) });
});

test('re-answering: an ended question is answered again only as a new message, and not once its session has ended', async t => {
  const f = fixture(t);
  await f.listen();
  await f.begin(dm('m1', '帮我挑一个'), 'p1');
  const call = f.ask();
  const id = await until(() => f.pending('agent_questions'), 'the question');
  await f.flush();
  const asked = f.message(`question:${id}:0`);
  await f.accept(app('a1', '先说别的'));
  const before = f.store.agentQuestion(id)!;
  assert.equal(before.status, 'ended');
  assert.equal(f.store.questionReanswerable(id), true);
  // Quoting the ended question on Discord answers nothing: the words go in as a new message.
  const watermark = f.watermark();
  await f.accept(dm('m2', 'B', asked.platformId));
  assert.deepEqual(f.store.agentQuestion(id), before);
  assert.deepEqual(f.events(watermark), [{ kind: 'in', outlet: DM, requestId: 'discord:m2', text: 'B', data: { via: 'discord' } }]);
  // The App writes its re-answer itself and sends it as a new message.
  await f.accept(app('a2', '回答「用哪个方案？」：B'));
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.requestId), ['app:a1', 'discord:m2', 'app:a2']);
  // They go in once the old turn has ended, one outlet per turn, in their order.
  await f.router.pump();
  f.transcript(escaped('p1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), ['帮我挑一个', '先说别的']);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.requestId), ['discord:m2', 'app:a2']);
  assert.deepEqual(await within(call.done, 'the question hook'), { signal: null, output: refused(INTERRUPTED) });
  // /model or /effort restarts the same session: the question can still be answered again.
  f.store.setAgentSessionOptions(f.session.id, { model: 'opus', pendingAction: 'restart' });
  assert.equal(f.store.questionReanswerable(id), true);
  // A question that ended otherwise (its hook went away) never can.
  const voided = f.store.createAgentQuestion({ callId: `agent:${f.session.id}:sess-1:q:void`, logical: 'main', destination: DM, kind: 'ask', questions: ASK }, 600_000, f.now());
  f.store.voidAgentQuestion(voided.id);
  assert.equal(f.store.questionReanswerable(voided.id), false);
  // A new session (/new, or a rotation) ends this one: no more answering again.
  f.store.setAgentSessionStatus(f.session.id, 'ended', f.now());
  assert.equal(f.store.questionReanswerable(id), false);
});

test('interrupt: a task\'s approval is answered only on its own card; a message for the main session neither voids nor holds it', async t => {
  const f = fixture(t);
  await f.listen();
  // A task session waits on a guarded call (with no task row the router leaves the session alone).
  const taskToken = generateAgentToken();
  const task = f.store.createAgentSession({ logical: 'task:1', kind: 'claude', agentName: 'heya-task-1', cwd: f.home, tokenHash: hashAgentToken(taskToken) }, f.now());
  f.store.updateAgentSessionIds(task.id, { sessionId: 'task-sess' });
  f.store.setAgentSessionStatus(task.id, 'active', f.now());
  const batchId = await f.begin(dm('m1', '看看任务进度'), 'p1');
  const taskCall = f.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_task', tool_input: { command: 'HEYA_LESSON_OK=merge-queue git push -f origin main' } },
    { token: taskToken, sessionId: 'task-sess' });
  const taskApproval = await until(() => f.pending('approvals'), 'the task approval');
  // The main session itself waits on nothing: its new message only queues.
  await f.accept(dm('m2', '顺便看看日志'));
  assert.equal(f.store.agentInterrupt(batchId), undefined);
  assert.equal(f.store.approval(taskApproval)!.status, 'pending');
  // Once the main session waits too, a message interrupts the main session's turn only.
  const mainCall = f.bash('git reset --hard');
  const mainApproval = await until(() => { const id = f.pending('approvals'); return id === taskApproval ? undefined : id; }, 'the main approval');
  await f.accept(dm('m3', '先停'));
  assert.deepEqual([f.store.approval(mainApproval)!.status, f.store.approval(taskApproval)!.status], ['expired', 'pending']);
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc']);
  await sleep(150);
  assert.equal(taskCall.closed(), false, 'the task\'s hook still waits for its card');
  assert.ok(f.store.decideApproval(taskApproval, 'approve', OWNER, OWNER, f.now(), undefined, 'app'));
  assert.deepEqual(await within(taskCall.done, 'the task hook'), { signal: null, output: allowed });
  f.transcript(escaped('p1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), ['看看任务进度', '顺便看看日志\n\n先停']);
  assert.deepEqual(await within(mainCall.done, 'the main hook'), { signal: null, output: denied(INTERRUPTED) });
});

test('interrupt: the owner writing to a task whose turn waits on its card voids the card, Esc goes to the task, and the words go in once the turn ends ; heya\'s follow-up only queues', async t => {
  const f = fixture(t);
  await f.listen();
  const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: OWNER }, () => '推一下', f.now());
  const logical = `task:${task.id}`;
  const taskToken = generateAgentToken();
  const session = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task-i', cwd: f.home, tokenHash: hashAgentToken(taskToken) }, f.now());
  f.store.updateAgentSessionIds(session.id, { sessionId: 'task-sess', paneId: 'pane-t' });
  f.store.setAgentSessionStatus(session.id, 'active', f.now());
  const as = { token: taskToken, sessionId: 'task-sess' };
  await f.router.pump();
  assert.equal(withoutMarker(f.prompts.at(-1)!), '推一下');
  f.event('UserPromptSubmit', { prompt: submitted(f.store, logical, '推一下'), prompt_id: 't1', transcript_path: join(f.home, '..', 'session.jsonl') }, as);
  f.router.ingest();
  f.transcript(said('t1', '推一下', f.now()), working('t1-1', f.now()));
  const batch = f.store.inFlightAgentRequests(logical);
  assert.deepEqual(batch.map(request => request.status), ['sent']);
  const batchId = batch[0].batchId!;
  const call = f.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_t', tool_input: { command: 'HEYA_LESSON_OK=merge-queue git push -f origin main' } }, as);
  const id = await until(() => f.pending('approvals'), 'the task approval');
  // heya's own follow-up does not touch the card.
  assert.ok(f.store.sendAgentTask(task.id, '主会话补充', f.now()));
  assert.equal(f.store.approval(id)!.status, 'pending');
  assert.equal(f.store.agentInterrupt(batchId), undefined);
  // The owner's words void it and interrupt the task's turn.
  assert.ok(f.store.sendAgentTask(task.id, '先别推', f.now(), { requestId: 'app:t2', text: '先别推' }));
  assert.equal(f.store.approval(id)!.status, 'expired');
  assert.equal(f.store.agentInterrupt(batchId)!.logical, logical);
  assert.equal(f.store.agentInterrupt(batchId)!.requestId, 'app:t2');
  f.onKeys(async () => { call.child.kill('SIGTERM'); await call.done; });
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-task-i:esc']);
  await call.done;
  f.transcript(escaped('t1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.equal(f.store.agentRequest(batch[0].requestId)!.status, 'interrupted');
  assert.equal(f.store.agentRequest('app:t2')!.status, 'sending');
  assert.ok(f.prompts.at(-1)!.includes('先别推') && f.prompts.at(-1)!.includes('主会话补充'));
  // The main session's chat hears nothing of it.
  assert.deepEqual(f.replies(), []);
});

test('interrupt: a failed Esc is tried again; a turn not seen to end gets one notice why the message waits, and 60 s after Esc an idle agent lets it go', async t => {
  const f = fixture(t);
  await f.listen();
  const batchId = await f.begin(dm('m1', '整理文件'), 'p1');
  const call = f.bash();
  await until(() => f.pending('approvals'), 'the approval');
  await f.accept(dm('m2', '先别动'));
  f.failKeys(true);
  await f.router.pump();
  assert.equal(f.store.agentInterrupt(batchId)!.keysAt, null);
  f.failKeys(false);
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.keys, [], 'tried again only 2 s later');
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc']);
  const keysAt = f.now();
  assert.equal(f.store.agentInterrupt(batchId)!.keysAt, keysAt);
  assert.deepEqual(f.results('interrupt'), ['keys-failed', 'keys']);
  f.set(keysAt + 5_000);
  await f.router.pump();
  f.set(keysAt + 15_000);
  assert.deepEqual(await within(call.done, 'the hold'), { signal: null, output: denied(INTERRUPTED) });
  // The agent goes on working and nothing shows the turn ended: the message waits, and the owner hears why, once.
  f.set(keysAt + 55_000);
  await f.router.pump();
  assert.deepEqual(f.replies(), []);
  f.set(keysAt + 60_000);
  await f.router.pump();
  assert.deepEqual(f.replies(), [[DM, STUCK]]);
  f.set(keysAt + 65_000);
  await f.router.pump();
  assert.deepEqual(f.replies(), [[DM, STUCK]], 'said once');
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.keys, ['heya-main-i:esc', 'heya-main-i:esc'], 'one more Esc 5 s after the first, and no more');
  // Long past the hold no hook waits on heya, so herdr's idle is trusted, checked every 5 s.
  f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
  f.set(keysAt + 69_000);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  f.set(keysAt + 70_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), ['整理文件', '先别动']);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
  assert.deepEqual(f.results('interrupt').at(-1), 'unconfirmed');
});

test('interrupt: with no Esc to send, the hold counts from the interrupt; a turn the agent finishes itself ends interrupted, its reply only recorded', async t => {
  const f = fixture(t, { sendKeys: false });
  await f.listen();
  await f.begin(dm('m1', '整理文件'), 'p1');
  const call = f.bash();
  await until(() => f.pending('approvals'), 'the approval');
  const interruptedAt = f.now();
  await f.accept(dm('m2', '先别动'));
  await f.router.pump();
  f.set(interruptedAt + 14_999);
  await sleep(150);
  assert.equal(call.closed(), false);
  f.set(interruptedAt + 15_000);
  assert.deepEqual(await within(call.done, 'the hold'), { signal: null, output: denied(INTERRUPTED) });
  // The agent takes the deny and finishes the turn; the transcript shows it before any Stop arrives.
  f.transcript(finished('p1-2', `不动了，${SECRET}`, f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(withoutMarker), ['整理文件', '先别动']);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
  // Its Stop, arriving late with the same words, is the same reply: a duplicate, never sent.
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: `不动了，${SECRET}` });
  f.router.ingest();
  assert.deepEqual(f.results('Stop'), ['duplicate']);
  assert.deepEqual(f.replies(), []);
});

for (const [name, payload] of [
  ['Stop', { prompt_id: 'p1', last_assistant_message: `停下了，${SECRET}` }],
  ['StopFailure', { prompt_id: 'p1', error: 'rate_limit', last_assistant_message: SECRET }],
  ['Notification', { notification_type: 'idle_prompt', prompt_id: 'p1' }],
] as const) {
  test(`interrupt: ${name === 'Notification' ? 'an idle_prompt' : `a ${name}`} of the interrupted turn ends it interrupted, with nothing sent`, async t => {
    const f = fixture(t);
    await f.begin(dm('m1', '做点事'), 'p1');
    // An approval waits, as its hook made it.
    f.store.createApproval(`agent:${f.session.id}:sess-1:toolu_x`, 'Bash', { command: 'git push -f' }, DM, 600_000, f.now());
    await f.accept(dm('m2', '先停'));
    await f.router.pump();
    assert.deepEqual(f.keys, ['heya-main-i:esc']);
    f.event(name, payload);
    await f.router.pump();
    assert.deepEqual(f.results(name), ['interrupted']);
    assert.deepEqual(f.prompts.map(withoutMarker), ['做点事', '先停']);
    assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
    assert.deepEqual(f.replies(), []);
  });
}

for (const ending of ['transcript', 'idle fallback'] as const) {
  test(`interrupt: a StopFailure arriving after ${ending} ended the interrupted turn only records a tombstone; replay is duplicate`, async t => {
    const f = fixture(t);
    await f.begin(dm('m1', '做点事'), 'p1');
    f.store.createApproval(`agent:${f.session.id}:sess-1:toolu_x`, 'Bash', { command: 'git push -f' }, DM, 600_000, f.now());
    await f.accept(dm('m2', '先停'));
    await f.router.pump();
    if (ending === 'transcript') {
      f.transcript(escaped('p1', f.now()));
      f.advance(1_000);
    } else {
      f.setAgent({ pane_id: 'pane-1', agent_status: 'idle' });
      f.advance(55_000);
      await f.router.pump();
      assert.equal(f.store.agentRequest('discord:m1')!.status, 'sent');
      f.advance(5_000);
    }
    await f.router.pump();
    assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
    assert.deepEqual(f.prompts.map(withoutMarker), ['做点事', '先停']);
    if (ending === 'idle fallback') assert.equal(f.results('interrupt').at(-1), 'unconfirmed');
    const watermark = f.watermark();
    const path = f.event('StopFailure', { prompt_id: 'p1', error: 'rate_limit', last_assistant_message: SECRET });
    const record = readFileSync(path);
    const source = `agent-failure:${path.split('/').at(-1)!.slice(0, -5)}`;
    assert.equal(f.store.hasReply(source), false);
    f.router.ingest();
    assert.deepEqual(f.results('StopFailure'), ['late-interrupted']);
    assert.ok(f.store.db.prepare('SELECT 1 FROM reply_tombstones WHERE sourceReplyId=?').get(source));
    assert.deepEqual(f.replies(), []);
    assert.deepEqual(f.events(watermark), []);
    writeFileSync(path, record, { mode: 0o600 });
    f.router.ingest();
    assert.deepEqual(f.results('StopFailure'), ['late-interrupted', 'duplicate']);
    assert.deepEqual(f.replies(), []);
    assert.deepEqual(f.events(watermark), []);
    assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
    assert.equal(f.store.agentRequest('discord:m2')!.status, 'sending');
  });
}

test('interrupt: a late StopFailure for a turn that was not interrupted still sends its error to the default outlet', async t => {
  const f = fixture(t);
  await f.begin(dm('m1', '做点事'), 'p1');
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '做好了' });
  f.router.ingest();
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'answered');
  const watermark = f.watermark();
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error', last_assistant_message: '旧回复'.repeat(300) });
  f.router.ingest();
  const content = `Heya 有一轮因为 API 出错中断（模型服务出错）。\n${'旧回复'.repeat(300).slice(0, 500)}`;
  assert.deepEqual(f.results('StopFailure'), ['enqueued']);
  assert.deepEqual(f.replies(), [[DM, '做好了'], [HOME_OUTLET, content]]);
  assert.deepEqual(f.events(watermark).map(event => [event.kind, event.outlet, event.text]), [['out', HOME_OUTLET, content]]);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'answered');
});

test('store: failure writing agent_interrupts rolls back the new message, decisions and events', async t => {
  const f = fixture(t);
  const batchId = await f.begin(dm('m1', '做点事'), 'p1');
  const approval = f.store.createApproval(`agent:${f.session.id}:sess-1:toolu_x`, 'Bash', { command: 'git push -f' }, DM, 600_000, f.now());
  const question = f.store.createAgentQuestion({ callId: `agent:${f.session.id}:sess-1:q:rollback`, logical: 'main', destination: DM, kind: 'ask', questions: ASK }, 600_000, f.now());
  const watermark = f.watermark();
  const before = [f.store.approval(approval.id), f.store.agentQuestion(question.id)];
  const edits = f.store.db.prepare('SELECT * FROM outbox_edits ORDER BY rowid').all();
  f.store.db.exec(`CREATE TEMP TRIGGER fail_interrupt BEFORE INSERT ON agent_interrupts
    BEGIN SELECT RAISE(ABORT, 'test interrupt write failure'); END`);
  assert.throws(() => f.store.interruptAgentTurn({ requestId: 'discord:m2', logical: 'main', destination: DM, replyTo: 'm2', content: '先停' }, batchId, f.now()),
    /test interrupt write failure/);
  assert.equal(f.store.agentRequest('discord:m2'), undefined);
  assert.deepEqual(f.store.queuedAgentRequests('main'), []);
  assert.deepEqual([f.store.approval(approval.id), f.store.agentQuestion(question.id)], before);
  assert.deepEqual(f.store.db.prepare('SELECT * FROM outbox_edits ORDER BY rowid').all(), edits);
  assert.equal(f.store.agentInterrupt(batchId), undefined);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'sent');
  assert.deepEqual(f.events(watermark), []);
  assert.equal(f.watermark(), watermark);
});

test('interrupt: /stop during an interrupt ends the turn as /stop does, lets the held hook go, and the message waits for the owner', async t => {
  const f = fixture(t);
  await f.listen();
  await f.begin(dm('m1', '整理文件'), 'p1');
  const call = f.bash();
  await until(() => f.pending('approvals'), 'the approval');
  await f.accept(dm('m2', '先别动'));
  await f.router.pump();
  await f.accept(dm('s1', '/stop'));
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-i:esc', 'heya-main-i:esc']);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.store.agentRequest('discord:m1')!.uncertainReason, 'stopped', 'the owner\'s /stop is not a delivery uncertainty');
  assert.deepEqual(f.replies(), [[DM, '⏹ 已按你的 /stop 停下这一轮。']]);
  assert.deepEqual(await within(call.done, 'the hook'), { signal: null, output: denied(INTERRUPTED) });
  // /stop holds the queue (docs/design.md「#11 实现方案」): the owner writing again sends it on.
  assert.deepEqual(f.prompts.map(withoutMarker), ['整理文件']);
  await f.accept(dm('m3', '好，接着来'));
  await f.router.pump();
  assert.equal(f.prompts.length, 2);
  assert.match(f.prompts[1]!, /先别动[\s\S]*好，接着来/);
});

for (const present of [true, false]) {
  test(`interrupt: after a restart heya goes on from the stored interrupt${present ? '' : '; an agent gone meanwhile ends the turn interrupted, with no notice'}`, async t => {
    const f = fixture(t);
    await f.listen();
    await f.begin(dm('m1', '跑一下测试'), 'p1');
    const call = f.bash();
    await until(() => f.pending('approvals'), 'the approval');
    await f.accept(dm('m2', '先停'));
    await f.router.pump();
    assert.deepEqual(f.keys, ['heya-main-i:esc']);
    // heya restarts: its hook connection goes with it, and a new router starts from the store.
    call.child.kill('SIGTERM');
    await call.done;
    f.restart();
    if (!present) f.setAgent(undefined);
    await f.router.recover();
    if (present) {
      assert.equal(f.store.agentRequest('discord:m1')!.status, 'sent');
      f.advance(1_000);
      await f.router.pump();
      assert.deepEqual(f.keys, ['heya-main-i:esc'], 'Esc already reached it');
      assert.equal(f.prompts.length, 1);
      f.transcript(escaped('p1', f.now()));
      f.advance(1_000);
    } else assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
    await f.router.pump();
    assert.deepEqual(f.prompts.map(withoutMarker), ['跑一下测试', '先停']);
    assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
    assert.deepEqual(f.replies(), [], 'no 「结果未知」 notice either');
  });
}

test('progress: an interrupted turn ends as done with interrupted, and its Discord status message ends with 被新消息打断', async t => {
  const f = fixture(t);
  await f.listen();
  const batchId = await f.begin(dm('m1', '整理一下'), 'p1');
  const startedAt = f.now();
  await f.tick();
  assert.deepEqual(f.sends, ['⏳ 还在做（已 1 秒）']);
  const call = f.bash();
  await until(() => f.pending('approvals'), 'the approval');
  assert.equal(f.progress.current()!.phase, 'waiting');
  await f.accept(dm('m2', '换个事'));
  await f.router.pump();
  f.transcript(escaped('p1', f.now()));
  f.advance(1_000);
  await f.router.pump();
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'interrupted');
  await f.tick();
  const ended = f.states.filter(state => state.batchId === batchId).at(-1)!;
  assert.deepEqual([ended.phase, ended.interrupted, ended.endedAt], ['done', true, f.now()]);
  assert.equal(f.edits.at(-1), `⏹ 被新消息打断，用时 ${(f.now() - startedAt) / 1000} 秒`);
  assert.equal(discordProgressText(ended, f.now() + 60_000), f.edits.at(-1));
  // A turn that simply ends still reads 完成.
  assert.equal(discordProgressText({ ...ended, interrupted: undefined }, f.now()), `✅ 完成，用时 ${(f.now() - startedAt) / 1000} 秒`);
  assert.deepEqual(await within(call.done, 'the hook'), { signal: null, output: denied(INTERRUPTED) });
});

// The two tables as older code made them; the oldest agent_requests got promptId by ALTER TABLE, as its last column.
const OLD_REQUESTS = `CREATE TABLE IF NOT EXISTS agent_requests (
  requestId TEXT PRIMARY KEY, logical TEXT NOT NULL, destination TEXT NOT NULL, replyTo TEXT NOT NULL,
  content TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','answered','uncertain')),
  batchId TEXT, sessionRow INTEGER, promptId TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);`;
const OLDEST_REQUESTS = `CREATE TABLE IF NOT EXISTS agent_requests (
  requestId TEXT PRIMARY KEY, logical TEXT NOT NULL, destination TEXT NOT NULL, replyTo TEXT NOT NULL,
  content TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','answered','uncertain')),
  batchId TEXT, sessionRow INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
  ALTER TABLE agent_requests ADD COLUMN promptId TEXT;`;
const OLD_QUESTIONS = `CREATE TABLE IF NOT EXISTS agent_questions (
  id TEXT PRIMARY KEY, callId TEXT NOT NULL UNIQUE, logical TEXT NOT NULL, destination TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('ask','plan')), questions TEXT NOT NULL, answers TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','answered','expired')),
  createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, answeredAt INTEGER);`;

for (const [name, requests] of [['older', OLD_REQUESTS], ['oldest (promptId added by ALTER)', OLDEST_REQUESTS]] as const) {
  test(`store: an ${name} database gains interrupted and ended by a rebuild that keeps rows, rowids, column order and indexes, once`, t => {
    const root = mkdtempSync(join(tmpdir(), 'heya-interrupt-db-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const path = join(root, 'heya.db');
    new Store(path).close();
    const old = new DatabaseSync(path);
    old.exec(`DROP TABLE agent_requests; DROP TABLE agent_questions; ${requests} ${OLD_QUESTIONS}
      CREATE INDEX agent_requests_waiting ON agent_requests(logical,status);`);
    // Rows out of rowid order, with gaps: the queue is read in rowid order.
    const request = old.prepare(`INSERT INTO agent_requests(rowid,requestId,logical,destination,replyTo,content,status,batchId,sessionRow,promptId,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    request.run(7, 'discord:b', 'main', OWNER, 'b', '第二条', 'queued', null, null, null, 2, 2);
    request.run(3, 'discord:a', 'main', OWNER, 'a', '第一条', 'queued', null, null, null, 1, 1);
    request.run(12, 'discord:c', 'main', HOME_OUTLET, 'c', '更早的', 'answered', 'batch-0', 1, 'p0', 0, 3);
    request.run(20, 'discord:d', 'main', OWNER, 'd', '在途', 'sent', 'batch-1', 1, 'p1', 4, 5);
    old.prepare(`INSERT INTO agent_questions(rowid,id,callId,logical,destination,kind,questions,answers,status,createdAt,expiresAt,answeredAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(5, 'a'.repeat(32), 'agent:1:s:q:1', 'main', OWNER, 'ask', JSON.stringify(ASK),
      JSON.stringify([{ selected: [], done: false }]), 'pending', 1, 999, null);
    const snapshot = (db: DatabaseSync) => ({
      requests: db.prepare('SELECT rowid AS position, * FROM agent_requests ORDER BY rowid').all(),
      questions: db.prepare('SELECT rowid AS position, * FROM agent_questions ORDER BY rowid').all(),
      columns: ['agent_requests', 'agent_questions'].map(table => db.prepare(`PRAGMA table_info(${table})`).all()),
      indexes: db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('agent_requests','agent_questions') ORDER BY name").all(),
    });
    const before = snapshot(old);
    assert.equal((before.columns[0] as { name: string }[]).at(-1)!.name, name === 'older' ? 'updatedAt' : 'promptId');
    // Opening the old database appends these columns before rebuilding the CHECK (archivedAt: request-archive.ts, #533;
    // uncertainReason/uncertainSource: #1014), and turnSeat after it (store/seat-faults.ts, #160).
    for (const row of before.requests) Object.assign(row, { origin: 'heya', originalText: null, provenance: null, uncertainReason: null, uncertainSource: null, autoRetryAt: null, archivedAt: null, turnSeat: null });
    const nextColumn = before.columns[0].length;
    before.columns[0].push(
      Object.assign(Object.create(null), { cid: nextColumn, name: 'origin', type: 'TEXT', notnull: 1, dflt_value: "'heya'", pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 1, name: 'originalText', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 2, name: 'provenance', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 3, name: 'uncertainReason', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 4, name: 'uncertainSource', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 5, name: 'autoRetryAt', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 6, name: 'archivedAt', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 0 }),
      Object.assign(Object.create(null), { cid: nextColumn + 7, name: 'turnSeat', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }),
    );
    // Opening also adds the request indexes newer code reads by.
    before.indexes.push(
      Object.assign(Object.create(null), { name: 'agent_requests_reply', tbl_name: 'agent_requests', sql: 'CREATE INDEX agent_requests_reply ON agent_requests(logical, replyTo, createdAt)' }),
      Object.assign(Object.create(null), { name: 'agent_requests_created', tbl_name: 'agent_requests', sql: 'CREATE INDEX agent_requests_created ON agent_requests(logical, createdAt)' }),
      Object.assign(Object.create(null), { name: 'agent_requests_status', tbl_name: 'agent_requests', sql: 'CREATE INDEX agent_requests_status ON agent_requests(logical, status)' }),
    );
    before.indexes.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    old.close();
    const schema = (db: DatabaseSync) => db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all();
    const store = new Store(path);
    let rebuilt: unknown;
    let after: ReturnType<typeof snapshot>;
    try {
      assert.deepEqual(snapshot(store.db), before);
      const sql = (table: string) => String(store.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)!.sql);
      assert.match(sql('agent_requests'), /CHECK\(status IN \('queued','sending','sent','answered','uncertain','interrupted','withdrawn'\)\)/);
      assert.match(sql('agent_questions'), /CHECK\(status IN \('pending','answered','expired','ended'\)\)/);
      assert.deepEqual(store.queuedAgentRequests('main').map(row => row.requestId), ['discord:a', 'discord:b']);
      // The new values go in; anything else is still refused.
      store.endInterruptedTurn(['discord:d'], undefined, 10);
      assert.equal(store.agentRequest('discord:d')!.status, 'interrupted');
      store.db.prepare("UPDATE agent_questions SET status='ended'").run();
      assert.throws(() => store.db.prepare("UPDATE agent_requests SET status='bogus'").run(), /CHECK constraint failed/);
      assert.throws(() => store.db.prepare("UPDATE agent_questions SET status='bogus'").run(), /CHECK constraint failed/);
      store.db.prepare("UPDATE agent_requests SET origin='owner',originalText=? WHERE requestId='discord:a'").run('老板的原话');
      after = snapshot(store.db);
      rebuilt = schema(store.db);
    } finally { store.close(); }
    // Opened again, nothing is rebuilt: the schema text already holds the values.
    const again = new Store(path);
    try {
      assert.deepEqual(schema(again.db), rebuilt);
      assert.deepEqual(snapshot(again.db), after);
    }
    finally { again.close(); }
  });
}
