import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashAgentToken } from '../src/agent/token.ts';
import type { Channel } from '../src/channels/types.ts';
import { DiscordChannel, type ApprovalButtons, type DiscordClient, type DiscordInteraction, type DiscordTarget } from '../src/channels/discord/index.ts';
import type { DiscordConfig } from '../src/config/index.ts';
import { deliver } from '../src/outbox/index.ts';
import type { Approval } from '../src/store/approval.ts';
import { Store, counts, decidedMessage, type AgentQuestion, type AgentQuestionItem } from '../src/store/index.ts';

const OWNER = '111', HOME = '222', OTHER = '333';
// The owner DM and the home channel are the owner's outlets; OTHER is only allowed.
const DM = OWNER, HOME_OUTLET = `channel:${HOME}`, OTHER_OUTLET = `channel:${OTHER}`;
const config: DiscordConfig = { transport: 'discord', ownerUserId: OWNER, tokenEnv: 'HEYA_UNIT_DISCORD_TOKEN', allowedChannelIds: [HOME, OTHER], homeChannelId: HOME };
const SECRET = 'sk-abcdef1234567890';

type Payload = { content: string; components: ApprovalButtons };
type Edit = { to: string; messageId: string; content: string; components?: ApprovalButtons };
// Discord as heya's client sees it: every send gets a message ID; edits are recorded.
class FakeClient implements DiscordClient {
  userId = 'bot';
  sends: { to: string; content: string; components?: ApprovalButtons }[] = [];
  edits: Edit[] = [];
  // The next edits fail with these, one each.
  failures: object[] = [];
  on() {}
  async login() {}
  private sent(to: string, content: string, components?: ApprovalButtons) {
    this.sends.push({ to, content, ...(components ? { components } : {}) });
    return { id: `msg-${this.sends.length}` };
  }
  async sendDM(userId: string, content: string, components?: ApprovalButtons) { return this.sent(userId, content, components); }
  async sendChannel(channelId: string, content: string, components?: ApprovalButtons) { return this.sent(`channel:${channelId}`, content, components); }
  async react() {}
  // Without components the real client clears the message's buttons.
  async editMessage(target: DiscordTarget, messageId: string, content: string, components?: ApprovalButtons) {
    this.edits.push({ to: 'userId' in target ? target.userId : `channel:${target.channelId}`, messageId, content, ...(components ? { components } : {}) });
    const failure = this.failures.shift();
    if (failure) throw failure;
  }
  destroy() {}
}
// What Discord answers to a request it refuses.
const rateLimited = (seconds = 0) => Object.assign(new Error('rate limited'), { status: 429, retry_after: seconds });
const forbidden = () => Object.assign(new Error('Missing Access'), { status: 403 });

// A store with the owner's outlets set, a main session and a Discord channel over the fake client.
function fixture(t: TestContext, outlets = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-decision-'));
  const store = new Store(join(home, 'heya.db'));
  const client = new FakeClient();
  const channel = new DiscordChannel(config, client, () => {}, store);
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  if (outlets) store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-d', cwd: home, tokenHash: hashAgentToken('fake-decision-token') });
  let serial = 0;
  return {
    store, client, channel,
    approval: (to = DM, callId = `agent:${main.id}:sess-1:toolu_${++serial}`, now = Date.now()): Approval =>
      store.createApproval(callId, 'Bash', { command: 'git reset --hard' }, to, 60_000, now),
    question: (destination: string, kind: 'ask' | 'plan', questions: AgentQuestionItem[], logical = 'main'): AgentQuestion =>
      store.createAgentQuestion({ callId: `agent:${main.id}:sess-1:q${++serial}`, logical, destination, kind, questions }, 60_000),
    // Sends and edits what is due, then what that lets through, until nothing is.
    async flush(now = Date.now()) { for (let i = 0; i < 5 && (store.due(now).length || store.dueEdits(now).length); i++) await deliver(store, channel, 100, now); },
    // The message an outbox source went out as (its last chunk): platform ID and text.
    message: (source: string) => store.db.prepare('SELECT platformId, content FROM outbox WHERE sourceReplyId=? ORDER BY chunk DESC LIMIT 1').get(source) as
      { platformId: string; content: string },
    // The owner presses a button; returns what the message shows at once.
    async press(customId: string): Promise<Payload> {
      const shown: Payload[] = [];
      const interaction: DiscordInteraction = { customId, user: { id: OWNER }, isButton: () => true,
        async deferUpdate() {}, async reply() {}, async editReply(payload) { shown.push(payload); } };
      await channel.handleInteraction(interaction, store);
      assert.equal(shown.length, 1);
      return shown[0];
    },
    watermark: () => store.eventBounds().watermark,
    events: (after: number) => store.eventsAfter(after, 100).map(event => ({ kind: event.kind, outlet: event.outlet, text: event.text, data: event.data })),
    edits: () => store.edits(),
    // Nothing heya keeps of the messages, edits included, holds the secret.
    clean: () => assert.ok(![...store.list(), ...store.edits()].some(row => row.content.includes(SECRET))),
  };
}
type Fixture = ReturnType<typeof fixture>;

type ApprovalCase = { name: string; approved?: true; act(f: Fixture, approval: Approval, platformId: string): unknown; button?: true; status: string; via: string; text: string };
const APPROVAL_CASES: ApprovalCase[] = [
  { name: 'a button approve', button: true, act: (f, approval) => f.press(`heya:approve:${approval.id}`), status: 'approved', via: 'discord', text: '✅ 已批准' },
  { name: 'a button reject', button: true, act: (f, approval) => f.press(`heya:reject:${approval.id}`), status: 'rejected', via: 'discord', text: '❌ 已拒绝' },
  // As the App's card will decide in phase 2: a reason, one line of at most 200.
  { name: 'a reject with a reason', act: (f, approval) => assert.ok(f.store.decideApproval(approval.id, 'reject', OWNER, OWNER, Date.now(),
    `先备份 ${SECRET}\n\n${'很'.repeat(300)}`, 'app')), status: 'rejected', via: 'app', text: `❌ 已拒绝：先备份 *** ${'很'.repeat(192)}` },
  { name: 'a quoted 批准', act: (f, _, platformId) => assert.equal(f.store.decideApprovalByText(DM, OWNER, OWNER, '批准', platformId), 'approve'),
    status: 'approved', via: 'discord', text: '✅ 已批准' },
  { name: 'a quoted 拒绝 with a reason', act: (f, _, platformId) => assert.equal(f.store.decideApprovalByText(DM, OWNER, OWNER, '拒绝，先备份', platformId), 'reject'),
    status: 'rejected', via: 'discord', text: '❌ 已拒绝：先备份' },
  { name: 'its time running out', act: (f, approval) => f.store.expireApproval(approval.id, approval.expiresAt),
    status: 'expired', via: 'timeout', text: '⌛ 过期没批，这条命令没有执行' },
  { name: 'its hook going away', act: (f, approval) => f.store.voidApproval(approval.id), status: 'voided', via: 'system', text: '没回答，这条命令没有执行' },
  { name: 'its hook going away after the approval', approved: true, act: (f, approval) => f.store.voidApproval(approval.id),
    status: 'voided', via: 'system', text: '批准了，但 heya 那边已经不等了，没有执行' },
];

for (const c of APPROVAL_CASES) test(`approval: ${c.name} writes one decision event and edits the Discord message to what was asked plus the result, without buttons`, async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  const asked = f.message(`approval:${approval.id}`);
  assert.ok(f.client.sends[0].components, 'sent with its buttons');
  if (c.approved) { assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER)); await f.flush(); }
  const watermark = f.watermark(), edits = f.client.edits.length;
  const shown = await c.act(f, approval, asked.platformId);
  assert.deepEqual(f.events(watermark), [{ kind: 'decision', outlet: DM, text: c.text,
    data: { target: 'approval', targetId: approval.id, status: c.status, via: c.via } }]);
  await f.flush();
  const content = `${asked.content}\n\n${c.text}`;
  assert.deepEqual(f.client.edits.slice(edits), [{ to: DM, messageId: asked.platformId, content }]);
  assert.equal(f.client.sends.length, 1, 'an edit sends nothing new');
  if (c.button) assert.deepEqual(shown, { content, components: [] }, 'the press shows at once what the edit writes');
  // Its end is final (an approval once its hook used it): nothing later changes it or writes for it.
  if (c.status === 'approved') assert.ok(f.store.useApproval(approval.callId, 'Bash', { command: 'git reset --hard' }));
  const after = f.watermark();
  f.store.decideApproval(approval.id, 'approve', OWNER, OWNER);
  f.store.expireApprovals(approval.expiresAt);
  f.store.voidAgentApprovals();
  // A late press shows what was decided, as the edit does, and changes nothing.
  for (const press of ['approve', 'reject']) assert.deepEqual(await f.press(`heya:${press}:${approval.id}`), { content, components: [] });
  assert.deepEqual(f.events(after), []);
  assert.ok(f.edits().every(row => row.status === 'sent'));
  f.clean();
});

test('approval: used once approved writes no decision event and edits nothing more', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER));
  const watermark = f.watermark();
  assert.equal(f.store.useApproval(approval.callId, 'Bash', { command: 'git reset --hard' }), true);
  assert.deepEqual(f.events(watermark), []);
  await f.flush();
  assert.deepEqual(f.client.edits.map(edit => edit.content.split('\n').at(-1)), ['✅ 已批准']);
});

test('approval: a batch expiry and a restart write one decision event per approval and edit each message', async t => {
  const f = fixture(t);
  const now = Date.now();
  const waiting = f.approval(DM, undefined, now), approved = f.approval(HOME_OUTLET, undefined, now), later = f.approval(DM, undefined, now + 30_000);
  // Not an agent hook call: a restart leaves it for its own waiter.
  const light = f.approval(DM, 'light-mode-call', now + 30_000);
  await f.flush();
  assert.ok(f.store.decideApproval(approved.id, 'approve', OWNER, OWNER, now));
  await f.flush();
  const asked = (approval: Approval) => f.message(`approval:${approval.id}`);
  let watermark = f.watermark(), edits = f.client.edits.length;
  f.store.expireApprovals(now + 60_000);
  assert.deepEqual(f.events(watermark), [
    { kind: 'decision', outlet: DM, text: '⌛ 过期没批，这条命令没有执行', data: { target: 'approval', targetId: waiting.id, status: 'expired', via: 'timeout' } },
    { kind: 'decision', outlet: HOME_OUTLET, text: '批准了，但 heya 那边已经不等了，没有执行',
      data: { target: 'approval', targetId: approved.id, status: 'voided', via: 'timeout' } },
  ]);
  await f.flush();
  assert.deepEqual(f.client.edits.slice(edits), [
    { to: DM, messageId: asked(waiting).platformId, content: `${asked(waiting).content}\n\n⌛ 过期没批，这条命令没有执行` },
    { to: HOME_OUTLET, messageId: asked(approved).platformId, content: `${asked(approved).content}\n\n批准了，但 heya 那边已经不等了，没有执行` },
  ]);
  watermark = f.watermark(); edits = f.client.edits.length;
  const another = f.approval(HOME_OUTLET);
  await f.flush();
  assert.equal(f.store.voidAgentApprovals(), 2);
  assert.deepEqual(f.events(watermark).filter(event => event.kind === 'decision'), [
    { kind: 'decision', outlet: DM, text: '没回答，这条命令没有执行', data: { target: 'approval', targetId: later.id, status: 'voided', via: 'system' } },
    { kind: 'decision', outlet: HOME_OUTLET, text: '没回答，这条命令没有执行', data: { target: 'approval', targetId: another.id, status: 'voided', via: 'system' } },
  ]);
  await f.flush();
  assert.deepEqual(f.client.edits.slice(edits).map(edit => [edit.messageId, edit.content]), [
    [asked(later).platformId, `${asked(later).content}\n\n没回答，这条命令没有执行`],
    [asked(another).platformId, `${asked(another).content}\n\n没回答，这条命令没有执行`],
  ]);
  assert.equal(f.store.approval(light.id)!.status, 'pending');
});

const ASK: AgentQuestionItem[] = [
  { question: '用哪个方案？', header: '方案', options: [{ label: 'A', description: '快' }, { label: 'B' }], multiSelect: false },
  { question: '要哪些功能？', header: '功能', options: [{ label: '甲' }, { label: '乙' }, { label: '丙' }], multiSelect: true },
  { question: '还有什么要说的？', header: '补充', options: [], multiSelect: false },
];
const PLAN: AgentQuestionItem[] = [{ question: '1. 改 A\n2. 测 B', options: [], multiSelect: false }];
type QuestionCase = { name: string; outlet: string; kind: 'ask' | 'plan'; questions: AgentQuestionItem[]; index: number; presses?: string[];
  act?(f: Fixture, platformId: string): boolean; answer: string };
const QUESTION_CASES: QuestionCase[] = [
  { name: 'a button for one option', outlet: HOME_OUTLET, kind: 'ask', questions: ASK, index: 0, presses: ['0:1'], answer: 'B' },
  { name: 'options pressed in a multi-select, then 完成', outlet: DM, kind: 'ask', questions: ASK, index: 1, presses: ['1:2', '1:1', '1:0', '1:1', '1:done'], answer: '甲、丙' },
  { name: 'a quoted reply', outlet: HOME_OUTLET, kind: 'ask', questions: ASK, index: 2,
    act: (f, platformId) => f.store.answerQuestionByReply(platformId, HOME_OUTLET, OWNER, OWNER, `周五前交，${SECRET}`), answer: '周五前交，***' },
  { name: 'typed words', outlet: DM, kind: 'ask', questions: [ASK[0]], index: 0, act: f => f.store.answerQuestionByText(DM, OWNER, OWNER, '先修\n登录'), answer: '先修 登录' },
  { name: 'a plan approved with its button', outlet: DM, kind: 'plan', questions: PLAN, index: 0, presses: ['0:approve'], answer: '批准' },
  { name: 'a plan approved by typing 批准', outlet: HOME_OUTLET, kind: 'plan', questions: PLAN, index: 0, act: f => f.store.answerQuestionByText(HOME_OUTLET, OWNER, OWNER, '批准'), answer: '批准' },
  { name: 'a plan sent back with its button', outlet: HOME_OUTLET, kind: 'plan', questions: PLAN, index: 0, presses: ['0:revise'], answer: '继续规划' },
  { name: 'a plan sent back with a quoted note', outlet: DM, kind: 'plan', questions: PLAN, index: 0,
    act: (f, platformId) => f.store.answerQuestionByReply(platformId, DM, OWNER, OWNER, '先别动数据库'), answer: '继续规划：先别动数据库' },
];

for (const c of QUESTION_CASES) test(`question: ${c.name} writes one decision event and edits that item's Discord message, without buttons`, async t => {
  const f = fixture(t);
  const question = f.question(c.outlet, c.kind, c.questions);
  await f.flush();
  const asked = f.message(`question:${question.id}:${c.index}`);
  const watermark = f.watermark(), edits = f.client.edits.length, sends = f.client.sends.length;
  let shown: Payload | undefined;
  for (const press of c.presses ?? []) shown = await f.press(`heya:act:q:${question.id}:${press}`);
  if (c.act) assert.equal(c.act(f, asked.platformId), true);
  const text = `✅ 已回答：${c.answer}`;
  assert.deepEqual(f.events(watermark), [{ kind: 'decision', outlet: c.outlet, text,
    data: { target: 'question', targetId: question.id, index: c.index, status: 'answered', via: 'discord', answer: c.answer } }]);
  await f.flush();
  const content = `${asked.content}\n\n${text}`;
  assert.deepEqual(f.client.edits.slice(edits), [{ to: c.outlet, messageId: asked.platformId, content }]);
  assert.equal(f.client.sends.length, sends, 'an edit sends nothing new');
  if (shown) assert.deepEqual(shown, { content, components: [] }, 'the press shows at once what the edit writes');
  // A late press on any of its buttons shows what was decided, as the edit does, and changes nothing.
  const after = f.watermark();
  for (const press of c.kind === 'plan' ? ['approve', 'revise'] : ['0', 'done'])
    assert.deepEqual(await f.press(`heya:act:q:${question.id}:${c.index}:${press}`), { content, components: [] });
  assert.deepEqual(f.events(after), []);
  assert.ok(f.edits().every(row => row.status === 'sent'));
  f.clean();
});

type QuestionEnd = [name: string, end: (f: Fixture, question: AgentQuestion) => unknown, status: string, via: string, text: string];
const QUESTION_ENDS: QuestionEnd[] = [
  ['its time running out', (f, question) => f.store.expireAgentQuestion(question.id, question.expiresAt), 'expired', 'timeout', '⌛ 过期没答'],
  ['its hook going away', (f, question) => f.store.voidAgentQuestion(question.id), 'voided', 'system', '这轮已经结束，没有回答'],
  ['a restart', f => assert.equal(f.store.voidAgentQuestions(), 1), 'voided', 'system', '这轮已经结束，没有回答'],
  ['/stop', f => assert.equal(f.store.voidAgentQuestions('main'), 1), 'voided', 'system', '这轮已经结束，没有回答'],
];
for (const [name, end, status, via, text] of QUESTION_ENDS)
  test(`question: ${name} ends the whole question with one decision event; each item not yet answered shows it`, async t => {
    const f = fixture(t);
    const question = f.question(HOME_OUTLET, 'ask', ASK);
    await f.flush();
    await f.press(`heya:act:q:${question.id}:0:1`);
    await f.flush();
    const asked = [1, 2].map(index => f.message(`question:${question.id}:${index}`));
    const watermark = f.watermark(), edits = f.client.edits.length;
    end(f, question);
    assert.deepEqual(f.events(watermark), [{ kind: 'decision', outlet: HOME_OUTLET, text, data: { target: 'question', targetId: question.id, status, via } }]);
    await f.flush();
    assert.deepEqual(f.client.edits.slice(edits), asked.map(item => ({ to: HOME_OUTLET, messageId: item.platformId, content: `${item.content}\n\n${text}` })));
    // Too late: each item shows what became of it, as its edit does; nothing more is written.
    const after = f.watermark();
    assert.deepEqual(await f.press(`heya:act:q:${question.id}:1:0`), { content: `${asked[0].content}\n\n${text}`, components: [] });
    assert.deepEqual(await f.press(`heya:act:q:${question.id}:0:0`),
      { content: `${f.message(`question:${question.id}:0`).content}\n\n✅ 已回答：B`, components: [] });
    assert.equal(f.store.answerQuestionByText(HOME_OUTLET, OWNER, OWNER, '晚了'), false);
    f.store.expireAgentQuestion(question.id, question.expiresAt);
    f.store.voidAgentQuestions();
    assert.deepEqual(f.events(after), []);
    assert.deepEqual(f.store.agentQuestion(question.id)!.answers[0], { selected: [1], done: true });
  });

test('decision events: an outlet that is not the owner\'s gets none, nor does a store without event outlets; the Discord message is still edited', async t => {
  // Questions may go to any allowed channel; approvals only to the owner's outlets.
  for (const outlets of [true, false]) {
    const f = fixture(t, outlets), to = outlets ? OTHER_OUTLET : DM;
    const question = f.question(to, 'ask', [ASK[0]]), ended = f.question(to, 'plan', PLAN), approval = outlets ? undefined : f.approval(to);
    await f.flush();
    const watermark = f.watermark();
    await f.press(`heya:act:q:${question.id}:0:0`);
    f.store.voidAgentQuestion(ended.id);
    if (approval) await f.press(`heya:approve:${approval.id}`);
    assert.deepEqual(f.events(watermark), [], `${to}: no event`);
    await f.flush();
    assert.deepEqual(f.client.edits.map(edit => [edit.to, edit.content.split('\n').at(-1)]),
      [[to, '✅ 已回答：A'], [to, '这轮已经结束，没有回答'], ...approval ? [[to, '✅ 已批准']] : []], `${to}: edited`);
  }
});

test('an App outlet gets decision events and no edits', async t => {
  const f = fixture(t);
  const approval = f.approval('app'), question = f.question('app', 'ask', [ASK[0]]);
  const watermark = f.watermark();
  assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER, Date.now(), undefined, 'app'));
  f.store.expireAgentQuestion(question.id, question.expiresAt);
  assert.deepEqual(f.events(watermark).map(event => [event.kind, event.outlet, event.data?.status, event.data?.via]),
    [['decision', 'app', 'approved', 'app'], ['decision', 'app', 'expired', 'timeout']]);
  assert.deepEqual(f.edits(), []);
});

test('an edit whose message is not out yet changes that message, which goes out decided and without buttons; one with nothing to change is dropped', async t => {
  const f = fixture(t);
  // Too long for one Discord message: two chunks, the buttons on the last.
  const question = f.question(DM, 'ask', [{ question: `${'很长的问题'.repeat(450)}？`, options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }]);
  const chunks = f.store.db.prepare('SELECT id, content FROM outbox WHERE sourceReplyId=? ORDER BY chunk').all(`question:${question.id}:0`) as { id: number; content: string }[];
  assert.equal(chunks.length, 2);
  // The first chunk failed, so the last waits behind it; for now it is being sent.
  f.store.db.prepare("UPDATE outbox SET status='failed' WHERE id=?").run(chunks[0].id);
  f.store.db.prepare("UPDATE outbox SET status='sending' WHERE id=?").run(chunks[1].id);
  assert.equal(f.store.answerQuestionByText(DM, OWNER, OWNER, 'B'), true);
  const content = decidedMessage(chunks[1].content, '✅ 已回答：B');
  assert.equal(content, `${chunks[1].content}\n\n✅ 已回答：B`);
  const row = (id: number) => ({ ...f.store.db.prepare('SELECT status, content, actions FROM outbox WHERE id=?').get(id) });
  await f.flush();
  assert.deepEqual(f.edits().map(edit => edit.status), ['pending'], 'tried again next time');
  assert.equal(row(chunks[1].id).content, chunks[1].content);
  f.store.db.prepare("UPDATE outbox SET status='pending' WHERE id=?").run(chunks[1].id);
  await f.flush();
  assert.deepEqual(row(chunks[1].id), { status: 'pending', content, actions: null });
  assert.deepEqual(f.edits().map(edit => edit.status), ['sent']);
  assert.deepEqual([f.client.sends, f.client.edits], [[], []]);
  f.store.resolve(chunks[0].id, 'retry');
  await f.flush();
  assert.deepEqual(f.client.sends, [{ to: DM, content: chunks[0].content }, { to: DM, content }]);
  assert.deepEqual(f.client.edits, []);

  // A message that failed, or one sent without a message ID, leaves the edit nothing to change.
  const failed = f.approval(), unnamed = f.approval(), sends = f.client.sends.length;
  f.store.db.prepare("UPDATE outbox SET status='failed' WHERE approvalId=?").run(failed.id);
  f.store.db.prepare("UPDATE outbox SET status='sent' WHERE approvalId=?").run(unnamed.id);
  assert.ok(f.store.decideApproval(failed.id, 'reject', OWNER, OWNER));
  assert.ok(f.store.decideApproval(unnamed.id, 'approve', OWNER, OWNER));
  await f.flush();
  assert.deepEqual(f.edits().slice(1).map(edit => [edit.status, edit.lastError]),
    [['dropped', 'Outbox edit has no message to change'], ['dropped', 'Outbox edit has no message to change']]);
  assert.deepEqual([f.client.sends.length, f.client.edits], [sends, []]);
});

test('an edit that fails is retried by the outbox rules; neither the retry nor a repeated decision duplicates it', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  const asked = f.message(`approval:${approval.id}`);
  f.client.failures.push(rateLimited());
  assert.ok(f.store.decideApproval(approval.id, 'reject', OWNER, OWNER));
  assert.equal(f.store.decideApproval(approval.id, 'reject', OWNER, OWNER), false);
  f.store.expireApprovals(approval.expiresAt);
  const now = Date.now();
  await f.flush(now);
  const [edit] = f.edits();
  assert.deepEqual([edit.status, edit.attempts, edit.lastError], ['pending', 1, 'Outbox edit failed; retrying']);
  assert.ok(edit.nextRetry > now);
  await f.flush(edit.nextRetry - 1);
  assert.equal(f.client.edits.length, 1, 'not before its retry time');
  await f.flush(edit.nextRetry);
  const content = `${asked.content}\n\n❌ 已拒绝`;
  assert.deepEqual(f.client.edits, [{ to: DM, messageId: asked.platformId, content }, { to: DM, messageId: asked.platformId, content }]);
  assert.deepEqual(f.edits().map(row => [row.status, row.attempts]), [['sent', 2]]);
  assert.equal(f.client.sends.length, 1);
  assert.equal(f.events(0).filter(event => event.kind === 'decision').length, 1);
  assert.deepEqual(f.events(0).filter(event => event.kind === 'out').map(event => event.data?.type), ['approval'], 'an edit writes no out event');
});

test('a decided message keeps the whole result within one Discord message', () => {
  const result = '❌ 已拒绝：先备份';
  assert.equal(decidedMessage('批准吗？', result), `批准吗？\n\n${result}`);
  // Cut short where the cut would split the emoji's surrogate pair.
  const long = decidedMessage(`${'问'.repeat(1987)}😀😀`, result);
  assert.ok(long.length <= 2000);
  assert.equal(long, `${'问'.repeat(1987)}…\n\n${result}`);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(long), 'no half of a surrogate pair');
  assert.equal(decidedMessage(`问 ${SECRET}`, '✅ 已批准'), '问 ***\n\n✅ 已批准');
});

test('two presses in flight at once: the second shows what the first decided, on approval and question buttons alike', async t => {
  const f = fixture(t);
  const approval = f.approval(), question = f.question(DM, 'ask', [ASK[0]]);
  await f.flush();
  const asked = f.message(`approval:${approval.id}`), item = f.message(`question:${question.id}:0`);
  const approved = { content: `${asked.content}\n\n✅ 已批准`, components: [] };
  assert.deepEqual(await Promise.all([f.press(`heya:approve:${approval.id}`), f.press(`heya:reject:${approval.id}`)]), [approved, approved]);
  const answered = { content: `${item.content}\n\n✅ 已回答：B`, components: [] };
  assert.deepEqual(await Promise.all([f.press(`heya:act:q:${question.id}:0:1`), f.press(`heya:act:q:${question.id}:0:0`)]), [answered, answered]);
  await f.flush();
  // The messages end as decided: one edit each, nothing written over them.
  assert.deepEqual(f.client.edits.map(edit => edit.content), [approved.content, answered.content]);
});

test('a late press on a message from before decisions were kept falls back to a plain line', async t => {
  const f = fixture(t);
  const approval = f.approval(), question = f.question(DM, 'ask', [ASK[0]]);
  await f.flush();
  assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER));
  f.store.voidAgentQuestion(question.id);
  // As if decided before phase 2a: nothing kept of how they ended.
  f.store.db.exec('DELETE FROM outbox_edits');
  assert.deepEqual(await f.press(`heya:approve:${approval.id}`),
    { content: `${f.message(`approval:${approval.id}`).content}\n\n已过期或已处理`, components: [] });
  assert.deepEqual(await f.press(`heya:act:q:${question.id}:0:0`),
    { content: `${f.message(`question:${question.id}:0`).content}\n\n已过期或已处理`, components: [] });
});

test('an edit waiting out a rate limit holds up no reply on its outlet', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  f.client.failures.push(rateLimited(600));
  assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER));
  const now = Date.now();
  await f.flush(now);
  const [edit] = f.edits();
  assert.equal(edit.status, 'pending');
  assert.ok(edit.nextRetry >= now + 600_000, 'it waits out retry_after');
  f.store.enqueue('reply-after-edit', { to: DM, content: '后面的回复', replyTo: 'r1', chunk: 0, chunks: 1 });
  await f.flush(now + 1_000);
  assert.deepEqual(f.client.sends.slice(1).map(send => send.content), ['后面的回复']);
  assert.deepEqual(f.edits().map(row => [row.status, row.attempts]), [['pending', 1]]);
  await f.flush(edit.nextRetry);
  assert.deepEqual(f.edits().map(row => [row.status, row.attempts]), [['sent', 2]]);
});

test('a message\'s edits go out in order: each waits for the one before it to end', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  const asked = f.message(`approval:${approval.id}`);
  f.client.failures.push(rateLimited());
  assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER));
  const now = Date.now();
  await f.flush(now);
  // Approved, never used, and then its hook is gone.
  f.store.voidApproval(approval.id);
  await f.flush(now);
  assert.deepEqual(f.edits().map(edit => edit.status), ['pending', 'pending'], 'the second waits for the first');
  assert.equal(f.client.edits.length, 1);
  await f.flush(f.edits()[0].nextRetry);
  const approved = `${asked.content}\n\n✅ 已批准`;
  assert.deepEqual(f.client.edits.map(edit => edit.content), [approved, approved, `${asked.content}\n\n批准了，但 heya 那边已经不等了，没有执行`]);
  assert.deepEqual(f.edits().map(edit => edit.status), ['sent', 'sent']);
});

test('an edit cut short by a restart is made again', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  assert.ok(f.store.decideApproval(approval.id, 'reject', OWNER, OWNER));
  const [edit] = f.edits();
  assert.ok(f.store.beginEdit(edit.id));
  f.store.recoverSending();
  assert.deepEqual(f.edits().map(row => [row.status, row.attempts]), [['pending', 1]]);
  await f.flush();
  assert.deepEqual(f.edits().map(row => [row.status, row.attempts]), [['sent', 2]]);
  assert.equal(f.client.edits.length, 1);
});

test('an edit Discord refuses fails at once and counts with the outbox failures; a database from before edits counts none', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  f.client.failures.push(forbidden());
  assert.ok(f.store.decideApproval(approval.id, 'reject', OWNER, OWNER));
  await f.flush();
  assert.deepEqual(f.edits().map(edit => [edit.status, edit.attempts, edit.lastError]), [['failed', 1, 'Outbox edit permanently failed']]);
  assert.deepEqual(counts(f.store.db), { pending: 0, sent: 1, unknown: 0, failed: 1 });
  // `heya status` reads the database as it is, which may predate the edit table.
  const home = mkdtempSync(join(tmpdir(), 'heya-decision-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'heya.db');
  new Store(path).close();
  const db = new DatabaseSync(path);
  db.exec('DROP TABLE outbox_edits');
  db.close();
  const old = new DatabaseSync(path, { readOnly: true });
  try { assert.deepEqual(counts(old), { pending: 0, sent: 0, unknown: 0, failed: 0 }); } finally { old.close(); }
});

test('cleanup keeps an edit as long as the outbox keeps its message', async t => {
  const f = fixture(t);
  const kept = f.approval(), gone = f.approval();
  await f.flush();
  f.client.failures.push(forbidden());
  assert.ok(f.store.decideApproval(kept.id, 'reject', OWNER, OWNER));
  assert.ok(f.store.decideApproval(gone.id, 'approve', OWNER, OWNER));
  await f.flush();
  assert.deepEqual(f.edits().map(edit => edit.status), ['failed', 'sent']);
  const now = Date.now(), old = now - 91 * 86_400_000, date = new Date(now).toISOString().slice(0, 10);
  // All of it older than 90 days but the message of `kept`.
  f.store.db.prepare('UPDATE outbox SET createdAt=?').run(old);
  f.store.db.prepare('UPDATE outbox SET createdAt=? WHERE approvalId=?').run(now, kept.id);
  f.store.db.prepare('UPDATE outbox_edits SET createdAt=?').run(old);
  f.store.cleanup(now, date);
  assert.deepEqual(f.edits().map(edit => edit.status), ['failed'], 'a finished edit goes after 90 days; a failed one stays with its message');
  f.store.db.prepare('UPDATE outbox SET createdAt=?').run(old);
  f.store.cleanup(now, date);
  assert.deepEqual(f.edits(), [], 'and goes with it');
});

// What code from before edits asks the outbox for: due() at 78a427f, verbatim.
const DUE_BEFORE_EDITS = `SELECT id,toUser AS "to",content,replyTo,chunk,chunks,status,attempts,nextRetry,lastError,approvalId,actions,attachments FROM outbox a
      WHERE status='pending' AND nextRetry<=? AND NOT EXISTS
      (SELECT 1 FROM outbox b WHERE b.toUser=a.toUser AND b.id<a.id AND
        ((b.status IN ('pending','sending') AND NOT EXISTS
          (SELECT 1 FROM outbox c WHERE c.sourceReplyId=b.sourceReplyId AND c.id<b.id AND c.status IN ('unknown','failed'))) OR
         (b.sourceReplyId=a.sourceReplyId AND b.status IN ('unknown','failed')))) ORDER BY id`;

test('rollback: code from before edits finds none of them, so none goes out as a new message', async t => {
  const f = fixture(t);
  const approval = f.approval(), question = f.question(HOME_OUTLET, 'ask', [ASK[0]]);
  await f.flush();
  assert.ok(f.store.decideApproval(approval.id, 'approve', OWNER, OWNER));
  await f.press(`heya:act:q:${question.id}:0:1`);
  f.store.enqueue('reply-after-decisions', { to: DM, content: '之后的回复', replyTo: 'r1', chunk: 0, chunks: 1 });
  assert.deepEqual(f.edits().map(edit => edit.status), ['pending', 'pending']);
  // Rolled back, only the reply is due; the edits wait in a table that code never reads.
  assert.deepEqual(f.store.db.prepare(DUE_BEFORE_EDITS).all(Date.now() + 86_400_000).map(row => row.content), ['之后的回复']);
  assert.ok(!f.store.db.prepare('PRAGMA table_info(outbox)').all().some(column => column.name === 'editOf'), 'the outbox keeps its columns');
  // Back on this code, they go out as edits.
  await f.flush();
  assert.deepEqual(f.edits().map(edit => edit.status), ['sent', 'sent']);
  assert.deepEqual(f.client.sends.slice(2).map(send => send.content), ['之后的回复']);
  assert.equal(f.client.edits.length, 2);
});

test('an edit that keeps failing is given up after 8 attempts; a channel that cannot edit drops it', async t => {
  const f = fixture(t);
  const approval = f.approval();
  await f.flush();
  for (let i = 0; i < 8; i++) f.client.failures.push(rateLimited());
  assert.ok(f.store.decideApproval(approval.id, 'reject', OWNER, OWNER));
  let now = Date.now();
  for (let attempt = 1; attempt <= 8; attempt++) {
    await deliver(f.store, f.channel, 100, now);
    const [edit] = f.edits();
    assert.equal(edit.attempts, attempt);
    if (attempt < 8) { assert.deepEqual([edit.status, edit.lastError], ['pending', 'Outbox edit failed; retrying']); now = edit.nextRetry; }
    else assert.deepEqual([edit.status, edit.lastError], ['failed', 'Outbox edit failed after 8 attempts']);
  }
  await f.flush(now + 3_600_000);
  assert.deepEqual([f.edits()[0].status, f.edits()[0].attempts, f.client.edits.length], ['failed', 8, 8], 'not tried a ninth time');

  const other = f.approval();
  await f.flush();
  assert.ok(f.store.decideApproval(other.id, 'approve', OWNER, OWNER));
  const plain = { send: f.channel.send.bind(f.channel) } as unknown as Channel;
  await deliver(f.store, plain, 100, Date.now());
  assert.deepEqual([f.edits()[1].status, f.edits()[1].lastError], ['dropped', 'Outbox edit unsupported by this channel']);
});
