import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { contextUsage, DEFAULT_ROTATE, HANDOFF_PROMPT, handoffRequestId, rotationReason } from '../src/agent/rotation.ts';
import { contextText, sessionContext } from '../src/agent/persona.ts';
import { FALLBACK_HEAD } from '../src/agent/history.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { submitSchedule } from '../src/schedule/index.ts';
import type { AgentSession } from '../src/store/index.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store } from '../src/store/index.ts';
import { withoutMarker } from './delivery-fixtures.ts';

const OWNER = 'owner', HOME = 'home-channel', TOKEN = 'fake-rotation-token';
const HOUR = 3_600_000;
const message = (id: string, content: string, dm = false): InboundMessage => ({
  id, requestId: `discord:${id}`, authorId: OWNER, content, dm, ...(dm ? {} : { channelId: HOME }) });
const usageLine = (tokens: number, extra: object = {}) => JSON.stringify({ type: 'assistant', ...extra,
  message: { usage: { input_tokens: tokens, cache_creation_input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 99 } } });

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'pal-rotation-'));
  const store = new Store(join(home, 'pal.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  let clock = 10 * HOUR, serial = 0;
  const start = (sessionId: string | null = 'session-1') => {
    const row = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: `pal-main-${++serial}`, cwd: home, tokenHash: hashAgentToken(`${TOKEN}-${serial}`) }, clock);
    if (sessionId) store.updateAgentSessionIds(row.id, { sessionId, paneId: 'pane', workspaceId: 'ws' });
    store.setAgentSessionStatus(row.id, 'active', clock);
    return row;
  };
  start();
  const prompts: string[] = [], keys: string[][] = [], ended: number[] = [], restarted: number[] = [];
  let status: 'idle' | 'working' = 'idle', keyError: Error | undefined, archives = 0;
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: () => {},
    archiveTranscripts: () => { archives++; },
    rotate: DEFAULT_ROTATE, dateOf: ms => new Date(ms).toISOString().slice(0, 10),
    herdr: { async prompt(_name, text) { prompts.push(text); }, async getAgent() { return { pane_id: 'pane', agent_status: status }; },
      async sendKeys(_name, value) { if (keyError) throw keyError; keys.push(value); } },
    sessions: {
      async ensure() {
        const session = store.currentAgentSession('main') ?? start();
        return { state: 'ready', session, agentName: session.agentName };
      },
      async restart(session: AgentSession) { restarted.push(session.id); return true; },
      async end(session: AgentSession) { ended.push(session.id); store.setAgentSessionStatus(session.id, 'ended', clock); },
    } });
  const spool = join(home, 'agent', 'spool');
  // Hook records as the agent session writes them.
  const hook = (event: 'Stop' | 'UserPromptSubmit', payload: Record<string, unknown>) => {
    const session = store.currentAgentSession('main')!;
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`), JSON.stringify({
      v: 1, event, token: `${TOKEN}-${session.agentName.split('-').at(-1)}`, receivedAt: clock,
      payload: { session_id: session.sessionId ?? 'session-new', ...payload } }), { mode: 0o600 });
  };
  const failure = (payload: Record<string, unknown>) => {
    const session = store.currentAgentSession('main')!;
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`), JSON.stringify({
      v: 1, event: 'StopFailure', token: `${TOKEN}-${session.agentName.split('-').at(-1)}`, receivedAt: clock,
      payload: { session_id: session.sessionId, error: 'rate_limit', last_assistant_message: 'SUMMARY-FRAGMENT', ...payload } }), { mode: 0o600 });
  };
  // One full turn: the prompt is confirmed, then answered.
  const turn = async (reply: string, transcript?: string) => {
    await router.pump();
    hook('UserPromptSubmit', { prompt: prompts.at(-1), prompt_id: `p${serial}` });
    router.ingest();
    const promptId = store.inFlightAgentRequests('main')[0]?.promptId;
    hook('Stop', { last_assistant_message: reply, prompt_id: promptId, ...(transcript ? { transcript_path: transcript } : {}) });
    await router.pump();
  };
  const said = () => store.list().map(row => row.content);
  return { home, store, router, prompts, keys, ended, restarted, turn, said, start, hook, failure,
    setStatus: (value: typeof status) => { status = value; }, setKeyError: (value?: Error) => { keyError = value; },
    advance: (ms: number) => { clock += ms; }, now: () => clock, archives: () => archives };
}

test('contextUsage reads the last main-thread assistant usage from the transcript tail', t => {
  const root = mkdtempSync(join(tmpdir(), 'pal-usage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'session.jsonl');
  writeFileSync(path, [usageLine(100), JSON.stringify({ type: 'user', message: { content: 'usage' } }), usageLine(5000),
    usageLine(9, { isSidechain: true }), '{"broken', ''].join('\n'));
  assert.equal(contextUsage(path), 5015);
  assert.equal(contextUsage(path, 120), undefined, 'a tail without a whole usage line gives nothing');
  assert.equal(contextUsage('session.jsonl'), undefined, 'relative paths are refused');
  assert.equal(contextUsage(join(root, 'missing.jsonl')), undefined);
  symlinkSync(path, join(root, 'link.jsonl'));
  assert.equal(contextUsage(join(root, 'link.jsonl')), undefined, 'symlinks are not followed');
  assert.equal(contextUsage(42), undefined);
});

test('rotationReason: /new, context over the ratio, or idle hours across a date change', () => {
  const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const base = { pendingAction: null, contextTokens: null, lastTurnAt: null };
  const day = Date.parse('2026-10-21T10:00:00Z');
  assert.equal(rotationReason(base, DEFAULT_ROTATE, day, dateOf), undefined);
  assert.equal(rotationReason({ ...base, pendingAction: 'new' }, DEFAULT_ROTATE, day, dateOf), 'new');
  assert.equal(rotationReason({ ...base, pendingAction: 'restart' }, DEFAULT_ROTATE, day, dateOf), undefined);
  assert.equal(rotationReason({ ...base, contextTokens: 120_000 }, DEFAULT_ROTATE, day, dateOf), undefined);
  assert.equal(rotationReason({ ...base, contextTokens: 120_001 }, DEFAULT_ROTATE, day, dateOf), 'context');
  assert.equal(rotationReason({ ...base, lastTurnAt: day - 5 * HOUR }, DEFAULT_ROTATE, day + 14 * HOUR, dateOf), 'idle');
  assert.equal(rotationReason({ ...base, lastTurnAt: day - 9 * HOUR }, DEFAULT_ROTATE, day, dateOf), undefined, 'same date');
  assert.equal(rotationReason({ ...base, lastTurnAt: day + 13 * HOUR }, DEFAULT_ROTATE, day + 15 * HOUR, dateOf), undefined, 'date changed but under 6 hours');
});

test('/new: the old session writes a handoff alone, it is stored not sent, and the next session gets it', async t => {
  const f = fixture(t);
  const first = f.store.currentAgentSession('main')!;
  assert.equal(f.router.answer(message('n1', '/new')), 'command');
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, 'new');
  assert.match(f.said().at(-1)!, /先让旧会话写交接摘要/);
  f.router.admit(message('m1', '接着昨天的事'));
  await f.turn('- 小红书已登录，评论还没读');
  assert.equal(withoutMarker(f.prompts[0]!), HANDOFF_PROMPT, 'the handoff goes alone, before the queued message');
  assert.equal(f.store.agentRequest(handoffRequestId(first.id))!.status, 'answered');
  assert.equal(f.store.latestAgentHandoff('main'), '- 小红书已登录，评论还没读');
  assert.ok(!f.said().some(content => content.includes('小红书已登录')), 'the summary never reaches the owner');
  assert.deepEqual(f.ended, [first.id]);
  assert.ok(f.said().includes('✅ 已换新会话，带上了上一会话的交接摘要。'));
  const second = f.store.currentAgentSession('main')!;
  assert.notEqual(second.id, first.id);
  assert.equal(withoutMarker(f.prompts[1]!), '接着昨天的事', 'the queued message goes to the new session');
  const context = contextText(sessionContext(f.store, 'main', { digestChars: 0, dateOf: () => '2026-10-21' }))!;
  assert.match(context, /上一会话的交接摘要[\s\S]*小红书已登录/);
});

// 老板 2026-10-31「现在已经看不懂了」: a notice each time the context filled was most of the chat.
test('context rotation: a handoff that came back says nothing to the owner', async t => {
  const f = fixture(t);
  const transcript = join(f.home, 'session.jsonl');
  writeFileSync(transcript, usageLine(150_000) + '\n');
  f.router.admit(message('m1', '第一条'));
  await f.turn('好的', transcript);
  const first = f.store.currentAgentSession('main')!;
  f.router.admit(message('m2', '第二条'));
  await f.turn('- 在等 #12 回报');
  assert.equal(f.store.agentRequest(handoffRequestId(first.id))!.replyTo, 'context');
  assert.deepEqual(f.ended, [first.id]);
  assert.equal(f.store.latestAgentHandoff('main'), '- 在等 #12 回报');
  assert.ok(!f.said().some(content => /已换新会话|上下文快满了/.test(content)), 'no notice');
  assert.equal(withoutMarker(f.prompts.at(-1)!), '第二条');
});

test('context rotation waits for a queued message and pending owner decisions; a failed handoff still rotates', async t => {
  const f = fixture(t);
  const transcript = join(f.home, 'session.jsonl');
  writeFileSync(transcript, usageLine(150_000) + '\n');
  f.router.admit(message('m1', '第一条'));
  await f.turn('好的', transcript);
  const first = f.store.currentAgentSession('main')!;
  assert.equal(first.contextTokens, 150_015);
  assert.equal(first.lastTurnAt, f.now());
  await f.router.pump();
  assert.equal(f.store.agentRequest(handoffRequestId(first.id)), undefined, 'nothing queued: no rotation yet');
  f.store.createApproval('agent:1:s:t', 'Bash', { command: 'x' }, OWNER, 60_000, f.now());
  f.router.admit(message('m2', '第二条'));
  // The pending approval is stale here (no turn in flight), but rotation still waits for it.
  await f.router.pump();
  assert.equal(f.store.agentRequest(handoffRequestId(first.id)), undefined);
  f.store.voidAgentApprovals();
  f.store.db.prepare("UPDATE agent_requests SET status='queued',batchId=NULL WHERE requestId='discord:m2'").run();
  await f.router.pump();
  const handoff = f.store.agentRequest(handoffRequestId(first.id))!;
  assert.equal(handoff.status, 'sending');
  assert.equal(handoff.replyTo, 'context');
  // An empty summary counts as a failed handoff.
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(handoff.requestId);
  f.store.completeAgentHandoff('agent:x', [handoff.requestId], 'main', first.id, '  ', f.now());
  await f.router.pump();
  assert.deepEqual(f.ended, [first.id]);
  assert.equal(f.store.latestAgentHandoff('main'), undefined);
  assert.ok(f.said().includes('交接摘要没写成，已换新会话，这次不带交接。'));
  assert.equal(withoutMarker(f.prompts.at(-1)!), '第二条');
});

test('a failed handoff hands over what the transcript shows, marked as not a summary', async t => {
  const f = fixture(t);
  const secret = 'fake-fallback-secret-8841';
  rememberSecret(secret);
  const transcript = join(f.home, 'session.jsonl');
  const line = (o: object) => JSON.stringify({ timestamp: '2026-10-26T02:00:00Z', ...o });
  writeFileSync(transcript, [
    line({ type: 'user', message: { content: '把 pal-memory 的分支推上去' } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', content: `TOOL-OUTPUT ${secret}` }] } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: `推好了，令牌 ${secret} 没写进去` }] } }),
    line({ type: 'user', message: { content: HANDOFF_PROMPT } }),
  ].join('\n') + '\n');
  f.store.setAgentTranscript(f.store.currentAgentSession('main')!.id, transcript);
  f.store.createAgentTask({ title: '整理记忆检索', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: OWNER }, id => `[pal 任务 #${id}] 说明`, f.now());
  f.router.admit(message('m1', '第一条'));
  await f.turn('好的');
  const first = f.store.currentAgentSession('main')!;
  f.router.answer(message('n1', '/new'));
  await f.router.pump();
  const handoff = f.store.agentRequest(handoffRequestId(first.id))!;
  f.store.db.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(handoff.requestId);
  f.store.completeAgentHandoff('agent:x', [handoff.requestId], 'main', first.id, undefined, f.now());
  await f.router.pump();
  assert.deepEqual(f.ended, [first.id]);
  assert.equal(f.archives(), 1, 'the transcript of the ended session is copied');
  const fallback = f.store.latestAgentHandoff('main')!;
  assert.ok(fallback.startsWith(FALLBACK_HEAD), fallback);
  assert.match(fallback, /把 pal-memory 的分支推上去/);
  assert.match(fallback, /推好了/);
  assert.match(fallback, /#1 整理记忆检索/);
  assert.match(fallback, new RegExp(`pal history search --session ${first.id} `));
  assert.ok(!fallback.includes('[pal 交接]') && !fallback.includes('TOOL-OUTPUT') && !fallback.includes(secret), fallback);
  assert.ok(f.said().includes('交接摘要没写成，已换新会话，带上了系统从记录里摘的最近内容。'));
  const context = contextText(sessionContext(f.store, 'main', { digestChars: 0, dateOf: () => '2026-10-26' }))!;
  assert.match(context, /【系统拼的，不是摘要】/);
  assert.match(context, new RegExp(`上一会话是 #${first.id}（2026-10-26 起，2026-10-26 止）`));
});

test('/model and /effort restart the idle session with --resume options that survive rotation', async t => {
  const f = fixture(t);
  const first = f.store.currentAgentSession('main')!;
  f.router.answer(message('c1', '/model'));
  assert.match(f.said().at(-1)!, /现在的模型：Claude 默认/);
  f.router.answer(message('c2', '/effort turbo'));
  assert.match(f.said().at(-1)!, /档位只能是/);
  f.router.answer(message('c3', '/model claude-opus-5-5'));
  f.router.answer(message('c4', '/effort HIGH'));
  let session = f.store.currentAgentSession('main')!;
  assert.deepEqual([session.model, session.effort, session.pendingAction], ['claude-opus-5-5', 'high', 'restart']);
  await f.router.pump();
  assert.deepEqual(f.restarted, [first.id]);
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, null);
  // Rotation keeps the owner's choices.
  assert.deepEqual({ ...f.store.previousAgentOptions('main') }, { seat: null, model: 'claude-opus-5-5', effort: 'high' });
  f.router.answer(message('c5', '/new'));
  session = f.store.currentAgentSession('main')!;
  assert.equal(session.pendingAction, 'new');
  f.router.answer(message('c6', '/model sonnet'));
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, 'new', 'a pending rotation is not downgraded to a restart');
});

test('/stop sends Esc, voids waiting approvals and questions, and ends the batch with a notice', async t => {
  const f = fixture(t);
  f.router.admit(message('m1', '跑个长任务'));
  await f.router.pump();
  const approval = f.store.createApproval('agent:1:s:t', 'Bash', { command: 'x' }, OWNER, 60_000, f.now());
  const question = f.store.createAgentQuestion({ callId: 'agent:q', logical: 'main', destination: `channel:${HOME}`, kind: 'ask',
    questions: [{ question: 'q', options: [], multiSelect: false }] }, 60_000, f.now());
  assert.equal(f.router.answer(message('s1', '/stop')), 'command');
  await f.router.pump();
  assert.deepEqual(f.keys, [['esc']]);
  assert.equal(f.store.approval(approval.id)!.status, 'expired');
  assert.equal(f.store.agentQuestion(question.id)!.status, 'expired');
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.ok(f.said().includes('⏹ 已按你的 /stop 停下这一轮。'));
  f.router.answer(message('s2', '/stop'));
  await f.router.pump();
  assert.equal(f.said().at(-1), '现在没有在跑的一轮。');
});

test('/status shows model, context use, session and queue; commands only for the owner in DM or home channel', async t => {
  const f = fixture(t);
  f.store.recordAgentTurn(f.store.currentAgentSession('main')!.id, 90_000, f.now());
  f.router.answer(message('st', '/STATUS'));
  const status = f.said().at(-1)!;
  assert.match(status, /模型：Claude 默认/);
  assert.match(status, /约 90k \/ 200k（45%）/);
  assert.match(status, /排队 0 条；待批审批 0 个；待答提问 0 个/);
  assert.equal(f.router.answer({ ...message('x1', '/status'), authorId: 'someone' }), false);
  assert.equal(f.router.answer({ ...message('x2', '/status'), channelId: 'other' }), false);
  assert.equal(f.router.answer(message('x3', '/compact')), false, "Claude's own commands pass through");
  assert.equal(f.router.answer(message('x4', '/status please now')), false, 'not exactly a command');
});

test('a job with agentPrompt is admitted to the agent main session, once per date, to the home channel', async t => {
  const f = fixture(t);
  const job = { id: 'memory_digest', at: '22:30', days: 'daily' as const, prompt: 'root prompt', agentPrompt: 'agent prompt' };
  for (let n = 0; n < 2; n++)
    await submitSchedule({ ...job, prompt: job.agentPrompt }, '2026-10-21', OWNER, { submit: f.router.admitScheduled }, f.store, HOME);
  const request = f.store.agentRequest('cron:memory_digest:2026-10-21')!;
  assert.equal(request.destination, `channel:${HOME}`);
  assert.equal(request.content, '[定时任务 memory_digest] 本条是用户在配置里排好的定时任务，到点由系统发来，不是用户此刻的输入。\nagent prompt');
  assert.deepEqual(JSON.parse(String(request.provenance)), { kind: 'schedule', job: 'memory_digest' });
  assert.equal(f.store.queuedAgentRequests('main').length + f.store.inFlightAgentRequests('main').length, 1);
});

test('a failed handoff injects no older summary; its error text and late replies never reach the owner', async t => {
  const f = fixture(t);
  f.router.answer(message('n1', '/new'));
  await f.turn('OLD-SUMMARY');
  assert.equal(f.store.latestAgentHandoff('main'), 'OLD-SUMMARY');
  // The second session talks once, then its handoff fails with an API error.
  f.router.admit(message('m1', '你好'));
  await f.turn('你好呀');
  const second = f.store.currentAgentSession('main')!;
  f.router.answer(message('n2', '/new'));
  await f.router.pump();
  assert.equal(withoutMarker(f.prompts.at(-1)!), HANDOFF_PROMPT);
  f.hook('UserPromptSubmit', { prompt: f.prompts.at(-1)!, prompt_id: 'handoff-turn' });
  f.router.ingest();
  f.failure({ prompt_id: 'handoff-turn' });
  // A late Stop of the same handoff era must not be sent either.
  f.hook('Stop', { last_assistant_message: 'LATE-SUMMARY', prompt_id: 'handoff-turn' });
  await f.router.pump();
  assert.equal(f.store.agentRequest(handoffRequestId(second.id))!.status, 'uncertain');
  assert.ok(f.ended.includes(second.id));
  assert.ok(!f.said().some(content => /SUMMARY|请重发/.test(content)), 'no fragment, no resend prompt');
  assert.ok(f.said().includes('交接摘要没写成，已换新会话，这次不带交接。'));
  assert.equal(f.store.latestAgentHandoff('main'), undefined, 'the older summary is not reused');
});

test('/stop that cannot send Esc leaves the batch running; restarts wait for an idle agent; commands are exact', async t => {
  const f = fixture(t);
  f.router.admit(message('m1', '长任务'));
  await f.router.pump();
  const approval = f.store.createApproval('agent:1:s:t', 'Bash', { command: 'x' }, OWNER, 60_000, f.now());
  f.setKeyError(new Error('herdr down'));
  f.router.answer(message('s1', '/stop'));
  await f.router.pump();
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'sending');
  assert.equal(f.store.approval(approval.id)!.status, 'pending');
  assert.match(f.said().at(-1)!, /没能给 pal 发出停止键/);
  f.setKeyError();
  f.router.answer(message('s2', '/stop'));
  await f.router.pump();
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  f.router.answer(message('e1', '/effort max'));
  f.setStatus('working');
  await f.router.pump();
  assert.deepEqual(f.restarted, [], 'the agent is busy with a turn pal did not start');
  f.setStatus('idle');
  await f.router.pump();
  assert.equal(f.restarted.length, 1);
  for (const text of ['/new 项目', '/stop now', '/model -x', '/model a b'])
    assert.equal(f.router.answer(message(`x-${text}`, text)), text === '/model -x' ? 'command' : false, text);
  assert.equal(f.said().at(-1), '模型名无效。');
});

test('App rotation announces handoff and silent-session rotation with the rotationReason', async t => {
  const f = fixture(t), states: unknown[] = [];
  // Exercise maintain through the router; no changes to dispatch or answer semantics.
  const router = new AgentRouter({ home: f.home, store: f.store, ownerUserId: OWNER, now: f.now, log() {},
    sessionState: state => states.push(state),
    herdr: { prompt: async () => {}, getAgent: async () => ({ pane_id: 'pane', agent_status: 'idle' }) },
    sessions: { ensure: async () => ({ state: 'offline' }), end: async session => { f.store.setAgentSessionStatus(session.id, 'ended', f.now()); } } });
  f.store.setAgentSessionOptions(f.store.currentAgentSession('main')!.id, { pendingAction: 'new' });
  await router.pump(); await router.pump();
  assert.deepEqual(states, [{ state: 'rotating', reason: 'new' }]);
  const old = f.store.currentAgentSession('main')!;
  assert.equal(f.store.agentRequest(handoffRequestId(old.id))!.replyTo, 'new');
  assert.equal(f.store.appRotationReason(old.id), 'new');
  f.store.transitionAgentRequests([handoffRequestId(old.id)], 'sending', { batchId: 'handoff-test', sessionRow: old.id });
  f.store.transitionAgentRequests([handoffRequestId(old.id)], 'sent');
  f.store.transitionAgentRequests([handoffRequestId(old.id)], 'answered');
  await router.pump();
  const silent = f.start(null);
  f.store.setAgentSessionOptions(silent.id, { pendingAction: 'new' });
  await router.pump();
  assert.deepEqual(states, [{ state: 'rotating', reason: 'new' }, { state: 'ready' }, { state: 'rotating', reason: 'new' }, { state: 'ready' }]);
  assert.equal(f.store.agentSession(silent.id)!.status, 'ended');
});
