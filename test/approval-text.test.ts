import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import { parseApprovalText } from '../src/store/approval.ts';
import { Store } from '../src/store/index.ts';

const OWNER = '111', HOME = '999', OUTLET = `channel:${HOME}`;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'heya-approval-text-'));
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let n = 0;
  // An approval as delivered: the outbox row carries the platform message ID.
  const approval = (to = OUTLET) => {
    const row = store.createApproval(`agent:1:s:${++n}`, 'Bash', { command: 'git reset --hard' }, to, 60_000);
    store.db.prepare('UPDATE outbox SET status=\'sent\', platformId=? WHERE approvalId=?').run(`msg-${n}`, row.id);
    return { ...row, platformId: `msg-${n}` };
  };
  const router = new AgentRouter({ home: root, store, herdr: { prompt: async () => {}, getAgent: async () => undefined },
    sessions: { ensure: async () => ({ state: 'offline' }) } as never, ownerUserId: OWNER, homeChannelId: HOME, now: () => Date.now(), log: () => {} });
  return { store, approval, router };
}

test('parseApprovalText accepts whole approve words and reject words with an optional reason', () => {
  for (const text of ['批准', '同意。', ' 可以！', 'OK', 'yes', '确认', '执行']) assert.deepEqual(parseApprovalText(text), { decision: 'approve' }, text);
  for (const text of ['拒绝', '不行！', 'no', '不要。']) assert.deepEqual(parseApprovalText(text), { decision: 'reject' }, text);
  assert.deepEqual(parseApprovalText('拒绝，先备份再说'), { decision: 'reject', reason: '先备份再说' });
  assert.deepEqual(parseApprovalText('不行: 用 git stash'), { decision: 'reject', reason: '用 git stash' });
  for (const text of ['好', '批准一下那个', '可以吗？', '我拒绝了吗', '不行的话怎么办', 'nope', '']) assert.equal(parseApprovalText(text), undefined, text);
  assert.equal(parseApprovalText(`拒绝，${'x'.repeat(900)}`)!.reason!.length, 500);
});

test('a typed decision counts only as a quoted reply to the approval message, in the outlet that shows it', t => {
  const f = fixture(t);
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '批准'), undefined, 'nothing pending');
  const only = f.approval();
  // Exactly one approval waits in this outlet; an unquoted decision still decides nothing.
  for (const text of ['批准', 'ok', '拒绝', '拒绝，换个办法'])
    assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, text), undefined, text);
  assert.equal(f.store.approval(only.id)!.status, 'pending');
  assert.equal(f.store.approvalReason(only.id), undefined);
  assert.equal(f.store.decideApprovalByText(OUTLET, '222', OWNER, '批准', only.platformId), undefined, 'not the owner');
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '随便聊聊', only.platformId), undefined, 'not a decision');
  assert.equal(f.store.approval(only.id)!.status, 'pending');
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '批准', only.platformId), 'approve');
  assert.equal(f.store.approval(only.id)!.status, 'approved');
  const a = f.approval(), b = f.approval(), dm = f.approval(OWNER);
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '拒绝，换个办法', b.platformId), 'reject');
  assert.equal(f.store.approval(b.id)!.status, 'rejected');
  assert.equal(f.store.approvalReason(b.id), '换个办法');
  assert.equal(f.store.approval(a.id)!.status, 'pending');
  assert.equal(f.store.decideApprovalByText(OWNER, OWNER, OWNER, '批准', a.platformId), undefined, 'quoted in the wrong outlet');
  assert.equal(f.store.decideApprovalByText('channel:555', OWNER, OWNER, '批准', a.platformId), undefined, 'quoted in another channel');
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '批准', dm.platformId), undefined, 'a DM approval quoted in the channel');
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '批准', 'msg-unrelated'), undefined, 'quoting another message');
  assert.equal(f.store.approval(a.id)!.status, 'pending');
  assert.equal(f.store.approval(dm.id)!.status, 'pending');
  assert.equal(f.store.approvalReason(a.id), undefined);
});

test('router consumes a quoted typed decision and confirms it in the same outlet instead of queueing it for the agent', t => {
  const f = fixture(t);
  const row = f.approval();
  const message = { id: 'in-1', authorId: OWNER, dm: false, channelId: HOME, content: '批准', requestId: 'discord:in-1', replyToId: row.platformId };
  assert.equal(f.router.answer(message), 'approval');
  assert.equal(f.store.approval(row.id)!.status, 'approved');
  assert.deepEqual(f.store.list().filter(r => r.content.includes('已按你的回复')).map(r => [r.to, r.content]), [[OUTLET, '✅ 已按你的回复批准']]);
  assert.equal(f.router.answer({ ...message, id: 'in-2', requestId: 'discord:in-2' }), false, 'already decided: a normal message');
});

test('an unquoted 「批准」 is a new message for the agent even when exactly one approval waits in that outlet', async t => {
  const f = fixture(t);
  const row = f.approval();
  const message = { id: 'in-1', authorId: OWNER, dm: false, channelId: HOME, content: '批准', requestId: 'discord:in-1' };
  assert.equal(f.router.answer(message), false);
  await acceptMessage(message, OWNER, f.store, { async submit() { assert.fail('the home channel belongs to the agent'); } }, () => {}, [HOME], HOME, f.router);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => [request.requestId, request.destination, request.content]),
    [['discord:in-1', OUTLET, '批准']]);
  assert.equal(f.store.approval(row.id)!.status, 'pending');
  assert.ok(!f.store.list().some(r => r.content.includes('已按你的回复')), 'no confirmation: nothing was decided');
});

test('a plain message answers the only unanswered question in its outlet; otherwise it stays a normal message', t => {
  const f = fixture(t);
  const ask = (destination: string, items = 1) => f.store.createAgentQuestion({ callId: `agent:q:${Math.random()}`, logical: 'main', destination, kind: 'ask',
    questions: Array.from({ length: items }, (_, n) => ({ question: `q${n}`, options: [{ label: 'a' }, { label: 'b' }], multiSelect: false })) }, 60_000);
  const message = (id: string, content: string, extra: object = {}) => ({ id, authorId: OWNER, dm: false, channelId: HOME, content, requestId: `discord:${id}`, ...extra });
  const two = ask(OUTLET, 2);
  assert.equal(f.router.answer(message('1', '截图发我')), false, 'two items wait: ambiguous');
  f.store.questionAction(`q:${two.id}:0:1`, OWNER, OWNER);
  assert.equal(f.router.answer(message('2', '截图发我', { authorId: '222' })), false, 'not the owner');
  assert.equal(f.router.answer(message('3', '截图发我', { replyToId: 'some-other-message' })), 'question', 'quoting an unrelated message still answers');
  const answered = f.store.agentQuestion(two.id)!;
  assert.equal(answered.status, 'answered');
  assert.deepEqual(answered.answers[1], { selected: [], done: true, text: '截图发我' });
  assert.ok(f.store.list().some(r => r.to === OUTLET && r.content === '✅ 已把你这句话作为提问的回答'));
  ask(OWNER);
  assert.equal(f.router.answer(message('4', '随便说说')), false, 'the waiting question is in another outlet');
  const plan = f.store.createAgentQuestion({ callId: 'agent:plan', logical: 'main', destination: OUTLET, kind: 'plan',
    questions: [{ question: 'plan', options: [], multiSelect: false }] }, 60_000);
  assert.equal(f.router.answer(message('5', '批准')), 'question');
  assert.equal(f.store.agentQuestion(plan.id)!.answers[0].decision, 'approve');
});

test('while an approval waits in the outlet, an approval word answers no question: it is a new message; other words still answer', async t => {
  const f = fixture(t);
  const message = (id: string, content: string) => ({ id, authorId: OWNER, dm: false, channelId: HOME, content, requestId: `discord:${id}` });
  const deliver = (m: ReturnType<typeof message>) =>
    acceptMessage(m, OWNER, f.store, { async submit() { assert.fail('the home channel belongs to the agent'); } }, () => {}, [HOME], HOME, f.router);
  // A task's guard approval and the main session's plan, both in the home channel.
  const approval = f.approval();
  const plan = f.store.createAgentQuestion({ callId: 'agent:plan', logical: 'main', destination: OUTLET, kind: 'plan',
    questions: [{ question: 'plan', options: [], multiSelect: false }] }, 60_000);
  for (const [id, text] of [['1', '批准'], ['2', '拒绝'], ['3', '拒绝，先别动']]) {
    assert.equal(f.router.answer(message(id, text)), false, text);
    await deliver(message(id, text));
  }
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => [request.requestId, request.content]),
    [['discord:1', '批准'], ['discord:2', '拒绝'], ['discord:3', '拒绝，先别动']]);
  assert.equal(f.store.approval(approval.id)!.status, 'pending');
  assert.equal(f.store.agentQuestion(plan.id)!.status, 'pending');
  assert.ok(!f.store.list().some(r => r.content.includes('已把你这句话')), 'nothing was answered');
  // Once it is decided, 「批准」 approves the plan; an approval waiting in another
  // outlet, or one past its expiry, holds nothing back.
  assert.equal(f.store.decideApprovalByText(OUTLET, OWNER, OWNER, '拒绝', approval.platformId), 'reject');
  f.approval(OWNER);
  const late = f.approval();
  f.store.db.prepare('UPDATE approvals SET expiresAt=? WHERE id=?').run(Date.now() - 1, late.id);
  assert.equal(f.router.answer(message('4', '批准')), 'question');
  assert.equal(f.store.agentQuestion(plan.id)!.answers[0].decision, 'approve');
});

test('while an approval waits, words that are not a decision still answer the only waiting ask question', t => {
  const f = fixture(t);
  const message = (id: string, content: string) => ({ id, authorId: OWNER, dm: false, channelId: HOME, content, requestId: `discord:${id}` });
  const approval = f.approval();
  const ask = f.store.createAgentQuestion({ callId: 'agent:ask', logical: 'main', destination: OUTLET, kind: 'ask',
    questions: [{ question: '删掉吗？', options: [{ label: '删' }, { label: '留' }], multiSelect: false }] }, 60_000);
  for (const text of ['可以', 'ok', '不行'])
    assert.equal(f.router.answer(message(text, text)), false, text);
  assert.equal(f.store.agentQuestion(ask.id)!.status, 'pending');
  assert.equal(f.router.answer(message('5', '先留着，下周再说')), 'question');
  assert.deepEqual(f.store.agentQuestion(ask.id)!.answers[0], { selected: [], done: true, text: '先留着，下周再说' });
  assert.equal(f.store.approval(approval.id)!.status, 'pending');
});

test('a quoted 「批准」 that decides no approval (expired or already handled) answers no question either: it is a new message', async t => {
  const f = fixture(t);
  const message = (id: string, content: string, replyToId?: string) =>
    ({ id, authorId: OWNER, dm: false, channelId: HOME, content, requestId: `discord:${id}`, ...(replyToId === undefined ? {} : { replyToId }) });
  const deliver = (m: ReturnType<typeof message>) =>
    acceptMessage(m, OWNER, f.store, { async submit() { assert.fail('the home channel belongs to the agent'); } }, () => {}, [HOME], HOME, f.router);
  const plan = f.store.createAgentQuestion({ callId: 'agent:plan', logical: 'main', destination: OUTLET, kind: 'plan',
    questions: [{ question: 'plan', options: [], multiSelect: false }] }, 60_000);
  const expired = f.approval(), handled = f.approval();
  f.store.db.prepare('UPDATE approvals SET expiresAt=? WHERE id=?').run(Date.now() - 1, expired.id);
  assert.ok(f.store.decideApproval(handled.id, 'approve', OWNER, OWNER));
  for (const m of [message('1', '批准', expired.platformId), message('2', '拒绝', handled.platformId)]) {
    assert.equal(f.router.answer(m), false, m.content);
    await deliver(m);
  }
  // Each brings the approval it quotes, which the main session could not see.
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => [request.requestId, request.content.split('\n\n[用户引用] ')[0]]),
    [['discord:1', '批准'], ['discord:2', '拒绝']]);
  assert.ok(f.store.queuedAgentRequests('main').every(request => request.content.includes('\n\n[用户引用] 用户在 Discord 上引用回复的是 heya 之前发的这条：\n> 审批请求：Bash\n')));
  assert.equal(f.store.agentQuestion(plan.id)!.status, 'pending');
  assert.deepEqual([f.store.approval(expired.id)!.status, f.store.approval(handled.id)!.status], ['expired', 'approved']);
  assert.ok(!f.store.list().some(r => /已按你的回复|已把你这句话/.test(r.content)), 'nothing was decided or answered');
  // Unquoted, with no approval waiting, 「批准」 still approves the only waiting plan.
  assert.equal(f.router.answer(message('3', '批准')), 'question');
  assert.equal(f.store.agentQuestion(plan.id)!.answers[0].decision, 'approve');
});
