import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGuard, OWNER_UNREACHABLE, writeGuard } from '../src/agent/guard.ts';
import { AgentHookServer, OWNER_SILENT } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store } from '../src/store/index.ts';

const cli = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
const OWNER = '111';
const HOME_CHANNEL = 'channel:222';

function fixture(t: TestContext, ttlMs = 60_000) {
  const root = mkdtempSync('/tmp/heya-ask-');
  const home = join(root, 'home');
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-x', cwd: home, tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'sess-1' });
  const guard = buildGuard({}, [], ttlMs);
  writeGuard(home, guard);
  let destination = OWNER;
  const server = new AgentHookServer({ store, ownerUserId: OWNER, guard, now: () => Date.now(), log: () => {}, pollMs: 10,
    destination: () => destination });
  let listener: Awaited<ReturnType<typeof listenHookSocket>> | undefined;
  t.after(() => listener?.close().catch(() => {}));
  function ask(tool: string, toolInput: Record<string, unknown>, env: Record<string, string | undefined> = {}) {
    const child = spawn(cli, ['PermissionRequest'], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root,
      HEYA_HOME: home, HEYA_AGENT_TOKEN: token, ...env } as NodeJS.ProcessEnv });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stdin.end(JSON.stringify({ session_id: 'sess-1', hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: toolInput }));
    return { child, done: new Promise<unknown>(resolve => child.on('close', () => resolve(stdout ? JSON.parse(stdout).hookSpecificOutput : undefined))) };
  }
  async function pending() {
    const deadline = Date.now() + 5000;
    for (;;) {
      const row = store.db.prepare("SELECT id FROM agent_questions WHERE status='pending' ORDER BY createdAt DESC LIMIT 1").get();
      if (row) return String(row.id);
      assert.ok(Date.now() < deadline, 'question did not appear');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  // Simulate delivery: the channel reports a platform message ID per row.
  function deliverAll() {
    // due() releases one row per destination at a time, in order.
    for (let rows = store.due(Date.now()); rows.length; rows = store.due(Date.now())) for (const row of rows) {
      store.beginSend(row.id); store.recordPlatformId(row.id, `m${row.id}`); store.finishSend(row.id, 'sent', 1);
    }
  }
  const rows = (id: string) => store.db.prepare('SELECT id,toUser,content,actions,chunk,chunks,sourceReplyId FROM outbox WHERE sourceReplyId LIKE ? ORDER BY id')
    .all(`question:${id}:%`) as { id: number; toUser: string; content: string; actions: string | null; chunk: number; chunks: number; sourceReplyId: string }[];
  return { store, home, listen: async () => { listener = await listenHookSocket(home, () => {}, server.handle); },
    close: () => listener!.close(), setDestination: (value: string) => { destination = value; }, ask, pending, deliverAll, rows };
}

const QUESTIONS = [
  { question: '用哪个方案？', header: '方案', options: [{ label: 'A', description: '快' }, { label: 'B' }], multiSelect: false },
  { question: '要哪些功能？', header: '功能', options: [{ label: '甲' }, { label: '乙' }, { label: '丙' }], multiSelect: true },
  { question: '还有什么要说的？', header: '补充', options: [], multiSelect: false },
];

test('question: each question is one message with buttons; buttons and quoted text answer it', async t => {
  const f = fixture(t);
  await f.listen();
  f.setDestination(HOME_CHANNEL);
  const call = f.ask('AskUserQuestion', { questions: QUESTIONS });
  const id = await f.pending();
  const rows = f.rows(id);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(row => row.toUser === HOME_CHANNEL));
  assert.match(rows[0].content, /^heya 提问 1\/3（方案）：用哪个方案？\n1\. A — 快\n2\. B\n/);
  assert.deepEqual(JSON.parse(rows[0].actions!).map((action: { id: string }) => action.id), [`q:${id}:0:0`, `q:${id}:0:1`]);
  assert.deepEqual(JSON.parse(rows[1].actions!).map((action: { label: string }) => action.label), ['甲', '乙', '丙', '完成']);
  assert.equal(rows[2].actions, null);

  assert.equal(f.store.questionAction(`q:${id}:0:1`, '999', OWNER), undefined, 'only the owner answers');
  const answered = f.store.questionAction(`q:${id}:0:1`, OWNER, OWNER)!;
  assert.match(answered.content, /\n\n✅ 已回答：B$/);
  assert.deepEqual(f.store.questionAction(`q:${id}:0:0`, OWNER, OWNER), answered, 'an answered question stays answered and shows its answer');
  // Multi-select: toggles keep the buttons; "done" needs a selection.
  const empty = f.store.questionAction(`q:${id}:1:done`, OWNER, OWNER)!;
  assert.match(empty.content, /请至少选一项，再按「完成」$/);
  assert.deepEqual(empty.actions.map(action => action.label), ['甲', '乙', '丙', '完成'], 'the buttons stay');
  assert.equal(f.store.agentQuestion(id)!.status, 'pending');
  const toggled = f.store.questionAction(`q:${id}:1:2`, OWNER, OWNER)!;
  assert.match(toggled.content, /当前已选：丙$/);
  assert.equal(toggled.actions[2].label, '✓ 丙');
  f.store.questionAction(`q:${id}:1:0`, OWNER, OWNER);
  assert.match(f.store.questionAction(`q:${id}:1:done`, OWNER, OWNER)!.content, /\n\n✅ 已回答：甲、丙$/);

  f.deliverAll();
  const [, , third] = f.rows(id);
  const platform = String(f.store.db.prepare('SELECT platformId FROM outbox WHERE id=?').get(third.id)!.platformId);
  // A reply in another outlet, or by someone else, is not an answer.
  assert.equal(f.store.answerQuestionByReply(platform, OWNER, OWNER, OWNER, '私聊里的回复'), false);
  assert.equal(f.store.answerQuestionByReply(platform, HOME_CHANNEL, '999', OWNER, '别人'), false);
  assert.equal(f.store.answerQuestionByReply(platform, HOME_CHANNEL, OWNER, OWNER, '周五前交'), true);
  assert.deepEqual(await call.done, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow',
    updatedInput: { questions: QUESTIONS, answers: { '用哪个方案？': 'B', '要哪些功能？': '甲, 丙', '还有什么要说的？': '周五前交' } } } });
  assert.equal(f.store.answerQuestionByReply(platform, HOME_CHANNEL, OWNER, OWNER, '再答一次'), false);
});

test('question: quoted replies are consumed before routing; other messages queue as usual', async t => {
  const f = fixture(t);
  await f.listen();
  const call = f.ask('AskUserQuestion', { questions: [QUESTIONS[0]] });
  const id = await f.pending();
  f.deliverAll();
  const platform = String(f.store.db.prepare('SELECT platformId FROM outbox WHERE sourceReplyId=?').get(`question:${id}:0`)!.platformId);
  const admitted: string[] = [];
  const agent = {
    rootBound: () => true, admit: (message: InboundMessage) => { admitted.push(message.id); },
    answer: (message: InboundMessage) => !!message.replyToId && f.store.answerQuestionByReply(message.replyToId,
      message.dm ? OWNER : `channel:${message.channelId}`, message.authorId, OWNER, message.content),
  };
  const message = (id: string, extra: Partial<InboundMessage> = {}): InboundMessage =>
    ({ id, authorId: OWNER, dm: true, content: `内容 ${id}`, requestId: `discord:${id}`, ...extra });
  const core = { submit: async () => { throw new Error('light mode must not run'); } };
  await acceptMessage(message('1'), OWNER, f.store, core, () => {}, [], undefined, agent);
  await acceptMessage(message('2', { replyToId: 'unrelated' }), OWNER, f.store, core, () => {}, [], undefined, agent);
  await acceptMessage(message('3', { replyToId: platform, content: 'C 方案' }), OWNER, f.store, core, () => {}, [], undefined, agent);
  assert.deepEqual(admitted, ['1', '2']);
  assert.ok(f.store.hasRequest('discord:3'));
  assert.deepEqual(((await call.done) as { decision: { updatedInput: { answers: unknown } } }).decision.updatedInput.answers, { '用哪个方案？': 'C 方案' });
});

test('plan: approve allows the plan; a quoted note keeps planning', async t => {
  const f = fixture(t);
  await f.listen();
  const plan = '1. 改 A\n2. 测 B';
  const approved = f.ask('ExitPlanMode', { plan });
  const id = await f.pending();
  const [row] = f.rows(id);
  assert.match(row.content, /^heya 拟好了计划，等你批准/);
  assert.ok(row.content.endsWith(plan));
  assert.deepEqual(JSON.parse(row.actions!).map((action: { label: string }) => action.label), ['批准', '继续规划']);
  assert.match(f.store.questionAction(`q:${id}:0:approve`, OWNER, OWNER)!.content, /\n\n✅ 已回答：批准$/);
  assert.deepEqual(await approved.done, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { plan } } });

  const revised = f.ask('ExitPlanMode', { plan });
  const second = await f.pending();
  f.deliverAll();
  const platform = String(f.store.db.prepare('SELECT platformId FROM outbox WHERE sourceReplyId=?').get(`question:${second}:0`)!.platformId);
  assert.ok(f.store.answerQuestionByReply(platform, OWNER, OWNER, OWNER, '先别动数据库'));
  assert.deepEqual(await revised.done, { hookEventName: 'PermissionRequest',
    decision: { behavior: 'deny', message: '用户要求继续规划，先不要执行。用户的意见：先别动数据库' } });

  const button = f.ask('ExitPlanMode', { plan });
  const third = await f.pending();
  f.store.questionAction(`q:${third}:0:revise`, OWNER, OWNER);
  assert.deepEqual(await button.done, { hookEventName: 'PermissionRequest',
    decision: { behavior: 'deny', message: '用户要求继续规划，先不要执行。有疑问用文字问用户。' } });
});

test('question: timeout, unreachable daemon, disconnect and invalid input deny; other tools are untouched', async t => {
  const f = fixture(t, 300);
  assert.equal(await f.ask('Bash', { command: 'ls' }).done, undefined);
  assert.deepEqual(await f.ask('AskUserQuestion', { questions: [QUESTIONS[0]] }).done,
    { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: OWNER_UNREACHABLE } });
  assert.deepEqual(await f.ask('ExitPlanMode', { plan: 'x' }, { HEYA_AGENT_TOKEN: undefined }).done,
    { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: OWNER_UNREACHABLE } });
  await f.listen();
  const silent = f.ask('AskUserQuestion', { questions: [QUESTIONS[0]] });
  const id = await f.pending();
  assert.deepEqual(await silent.done, { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: OWNER_SILENT } });
  assert.match(f.store.questionAction(`q:${id}:0:0`, OWNER, OWNER)!.content, /\n\n⌛ 过期没答$/, 'a late press shows that it expired');
  for (const questions of [[], [{ question: 'x', options: [{ label: 'only' }] }], 'x', Array(5).fill(QUESTIONS[0])]) {
    const denied = await f.ask('AskUserQuestion', { questions }).done as { decision: { behavior: string } };
    assert.equal(denied.decision.behavior, 'deny');
  }
  const killed = f.ask('AskUserQuestion', { questions: [QUESTIONS[0]] });
  const second = await f.pending();
  killed.child.kill('SIGKILL');
  await killed.done;
  const deadline = Date.now() + 5000;
  while (f.store.agentQuestion(second)!.status === 'pending') {
    assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(f.store.agentQuestion(second)!.status, 'expired');
  f.store.createAgentQuestion({ callId: 'agent:x', logical: 'main', destination: OWNER, kind: 'plan', questions: [{ question: 'p', options: [], multiSelect: false }] }, 60_000);
  assert.equal(f.store.voidAgentQuestions(), 1);
});
