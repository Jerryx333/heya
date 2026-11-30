import { reopenTask } from '../src/agent/reopen.ts';

import { stopForSafeguard } from '../src/agent/task-safeguards.ts';
import { clearTaskSafeguard, taskSafeguard } from '../src/store/task-safeguards.ts';
import { due } from '../src/computers/outbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/index.ts';
import { acceptOwnerTaskMessage, readTopicGate, topicMessage, type OwnerTaskMessage } from '../src/store/task-topic-routes.ts';
import { recoverTaskTopics } from '../src/agent/task-topic-routing.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { endStandInAsks } from '../src/computers/handoff-asks.ts';
import { taskPresentation, taskTimeline } from '../src/channels/app/tasks.ts';

// Tasks running on the owner's other computer are judged here; 评审 found what that exposed.
const opts = { enabled: true, available: true };
function setup(t: import('node:test').TestContext) {
  const store = new Store(':memory:'), now = Date.now();
  t.after(() => store.close());
  const handoff = new Handoff({ store, now: () => now, poke() {}, log() {}, send: async () => ({ stored: [] }) } as never);
  const accept = (ref: string): OwnerTaskMessage => {
    const task = store.createAgentTask({ title: 'Footer', cwd: process.cwd(), kind: 'claude', model: null, effort: null, outlet: 'app', allow: '{}' }, () => 'Fix the footer', now);
    store.prepare("UPDATE agent_tasks SET machine='peer:B',status='idle' WHERE id=?").run(task.id);
    store.prepare('INSERT INTO computer_away(task,peer,epoch,at) VALUES(?,?,?,?)').run(task.id, 'B', 2, now);
    store.reportAgentTask(`r:${ref}`, [], task.id, '页脚修好了', 'answered', now);
    const m: OwnerTaskMessage = { requestId: ref, taskId: task.id, deviceId: 'd', text: '帮我订下周去上海的酒店', source: 'composer' };
    assert.equal(acceptOwnerTaskMessage(store, m, now, opts) && topicMessage(store, ref)?.eligible, 1);
    return m;
  };
  const inbox = (m: OwnerTaskMessage, e: Record<string, unknown>) => handoff.inbox('B', { envelopes: [{ task: m.taskId, ...e }] });
  return { store, now, handoff, accept, inbox };
}

test('closed on the other computer while judged: the words stay in the timeline, not vanish', t => {
  const { store, now, accept, inbox } = setup(t), m = accept('app:remote');
  inbox(m, { id: 'close', epoch: 2, kind: 'state', seq: 1, status: 'closed' });
  assert.equal(store.agentTask(m.taskId)?.status, 'closed');
  assert.equal(topicMessage(store, m.requestId)?.state, 'original');
  recoverTaskTopics(store, now);
  // Ended as a local close leaves queued words: on its page, not sent by a reopen.
  assert.equal(store.agentRequest(m.requestId)?.uncertainReason, 'abandoned');
  assert.match(JSON.stringify(taskTimeline(store, m.taskId)), /上海的酒店/);
});

test('closed here on a task of the other computer: held words kept, not sent by a reopen', t => {
  const { store, handoff, accept } = setup(t), m = accept('app:local');
  handoff.action(store.agentTask(m.taskId)!, 'close');
  assert.equal(topicMessage(store, m.requestId)?.state, 'original');
  assert.equal(store.agentRequest(m.requestId)?.status, 'uncertain');
  handoff.action(store.agentTask(m.taskId)!, 'reopen');
  assert.equal(store.agentRequest(m.requestId)?.status, 'uncertain');
});

test("an old move's card or an expired one does not open here nor hold words back", t => {
  const { store, now, accept, inbox } = setup(t), m = accept('app:cards');
  inbox(m, { id: 'old', epoch: 1, kind: 'ask', approval: 'a'.repeat(32), at: now, expiresAt: now + 600_000 });
  inbox(m, { id: 'gone', epoch: 2, kind: 'ask', approval: 'b'.repeat(32), at: now - 120_000, expiresAt: now - 60_000 });
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'").get()?.n, 0);
  assert.equal(topicMessage(store, m.requestId)?.eligible, 1);
  assert.equal(readTopicGate(store, m, now, opts).kind, 'eligible');
  const r = inbox(m, { id: 'live', epoch: 2, kind: 'ask', approval: 'c'.repeat(32), at: now, expiresAt: now + 600_000 });
  assert.equal(r.status, 200);
  assert.deepEqual(readTopicGate(store, m, now, opts), { kind: 'keep', reason: 'owner-wait' });
  assert.equal(topicMessage(store, m.requestId)?.eligible, 0);
});

test('a card of the computer the task moved from, still shown in Heya, still holds words back', t => {
  const { store, now, accept, inbox } = setup(t), m = accept('app:moved');
  inbox(m, { id: 'live', epoch: 2, kind: 'ask', approval: 'd'.repeat(32), at: now, expiresAt: now + 600_000 });
  store.prepare("UPDATE agent_tasks SET machine='peer:C' WHERE id=?").run(m.taskId);
  const next: OwnerTaskMessage = { ...m, requestId: 'app:moved-2' };
  assert.deepEqual(readTopicGate(store, next, now, opts), { kind: 'keep', reason: 'owner-wait' });
});

test('a card with a bad time still ends when its host says', t => {
  const { store, now, accept, inbox } = setup(t), m = accept('app:bad-at');
  inbox(m, { id: 'bad', epoch: 2, kind: 'ask', approval: 'e'.repeat(32), at: 'bad', expiresAt: now + 90_000 });
  const card = store.prepare("SELECT expiresAt FROM approvals WHERE status='pending'").get() as { expiresAt: number };
  assert.equal(card.expiresAt - now, 90_000);
});

test('a move ends the cards of the computer it left', t => {
  const { store, now, accept, inbox } = setup(t), m = accept('app:move-end');
  inbox(m, { id: 'live', epoch: 2, kind: 'ask', approval: 'f'.repeat(32), at: now, expiresAt: now + 600_000 });
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'").get()?.n, 1);
  store.transaction(() => endStandInAsks(store, m.taskId, now));
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'").get()?.n, 0);
  assert.equal(readTopicGate(store, { ...m, requestId: 'app:move-end-2' }, now, opts).kind, 'eligible');
});

test('closed by heya task close (closing first) on a task of the other computer: held words not sent by a reopen', t => {
  const { store, now, handoff, accept } = setup(t), m = accept('app:cli');
  store.setAgentTaskStatus(m.taskId, 'closing', now);
  handoff.action(store.agentTask(m.taskId)!, 'close');
  handoff.action(store.agentTask(m.taskId)!, 'reopen');
  assert.equal(store.agentRequest(m.requestId)?.uncertainReason, 'abandoned');
});

test('跨机拦截回报按发起端编号提醒一次，只有 Heya 恢复指向本次拦截', async t => {
  const { store, now, handoff, accept, inbox } = setup(t), m = accept('app:before-safeguard');
  store.setEventOutlets({ ownerUserId: 'owner', alertOutlet: 'app' });
  const host = new Store(':memory:');
  t.after(() => host.close());
  const mirror = new Handoff({ store: host, heyaHome: process.cwd(), now: () => now, poke() {}, log() {}, send: async () => ({ stored: [] }) } as never);
  const execution = host.createAgentTask({ title: 'Footer', cwd: process.cwd(), kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '原任务', now);
  host.prepare('INSERT INTO computer_hosted(origin,originTask,task,epoch,at) VALUES (?,?,?,?,?)').run('A', m.taskId, execution.id, 2, now);
  const source = 'agent:test-refusal';
  assert.equal(stopForSafeguard(host, `task:${execution.id}`, source, [], { explanation: '经过脱敏的说明' }, now), true);
  const report = { id: 'remote-refusal', epoch: 2, kind: 'report', event: 'error', source, remote: execution.id + 7, safeguardExplanation: '经过脱敏的说明' };
  inbox(m, report);
  inbox(m, { ...report, id: 'duplicate-remote-refusal' });
  const alerts = () => store.prepare('SELECT content FROM outbox WHERE sourceReplyId LIKE ?').all(`local-alert:task-safeguard-${m.taskId}:%`);
  assert.equal(alerts().length, 1);
  assert.match(String(alerts()[0]?.content), new RegExp(`任务 #${m.taskId}`));
  assert.match(String(alerts()[0]?.content), /经过脱敏的说明/);
  assert.equal(taskSafeguard(store.db, m.taskId)?.source, source);
  assert.equal(topicMessage(store, m.requestId)?.state, 'original');
  assert.match(JSON.stringify(taskTimeline(store, m.taskId)), new RegExp(`任务 #${m.taskId} .*已停住`));
  assert.equal(store.sendAgentTask(m.taskId, '转告', now + 1), false);

  const relay = (values: Record<string, unknown>) => mirror.inbox('A', { envelopes: [{ task: m.taskId, epoch: 2, kind: 'message', ...values }] });
  relay({ id: 'stale-owner-message', ref: 'app:stale', owner: true, text: '拦截前就发出的话' });
  assert.equal(taskSafeguard(host.db, execution.id)?.source, source);
  assert.equal(host.queuedAgentRequests(`task:${execution.id}`).length, 0);
  handoff.action(store.agentTask(m.taskId)!, 'reopen');
  assert.equal(taskSafeguard(store.db, m.taskId), undefined);
  // 第一次重开的信未送达。发起端已记过 source，执行端仍按 source 拒绝新消息。
  assert.equal(store.hasReply(source), true);
  assert.equal('error' in acceptOwnerTaskMessage(store, { ...m, requestId: 'app:after-lost-reopen' }, now + 1), false);
  handoff.forward(store.agentTask(m.taskId)!);
  const afterLostReopen = due(store.db, 'B').find(e => e.kind === 'message' && e.ref === 'app:after-lost-reopen')!;
  assert.equal(afterLostReopen.safeguardSource, undefined);
  relay(afterLostReopen);
  const refused = due(host.db, 'A').find(e => e.kind === 'message-refused' && e.ref === afterLostReopen.ref)!;
  handoff.inbox('B', { envelopes: [refused, refused] });
  assert.equal(store.hasReply(`computer:B:${refused.id}`), true);
  assert.equal(taskSafeguard(store.db, m.taskId)?.source, source);
  assert.equal(taskPresentation(store, store.agentTask(m.taskId)!, now).displayState, 'error');
  assert.equal(alerts().length, 1, 'refusal after lost reopen still represents the same interception');

  const result = acceptOwnerTaskMessage(store, { ...m, requestId: 'app:safeguard-resume', text: '我已查看说明，请继续' }, now + 2, opts);
  assert.equal('error' in result, false);
  handoff.forward(store.agentTask(m.taskId)!);
  const message = due(store.db, 'B').find(e => e.kind === 'message' && e.ref === 'app:safeguard-resume')!;
  assert.equal(message.safeguardSource, source);
  assert.deepEqual(relay({ ...message, id: 'fresh-owner-message' }).body, { stored: ['fresh-owner-message'], pauses: [] });
  assert.equal(taskSafeguard(host.db, execution.id), undefined);
  assert.equal(host.queuedAgentRequests(`task:${execution.id}`).length, 1);
  await Promise.all([handoff.tick(), mirror.tick()]);
});

test('未收到拦截回报时，拒绝消息和无来源重开都会回传拦截，只提醒一次，重开后的话可重投', async t => {
  const { store, now, handoff, accept } = setup(t), m = accept('app:before-sync');
  store.setEventOutlets({ ownerUserId: 'owner', alertOutlet: 'app' });
  const host = new Store(':memory:');
  t.after(() => host.close());
  const mirror = new Handoff({ store: host, heyaHome: process.cwd(), now: () => now, poke() {}, log() {}, send: async () => ({ stored: [] }),
    taskAction: (id: number) => reopenTask(host, process.cwd(), id, undefined, new Set(), now, true) } as never);
  const execution = host.createAgentTask({ title: '任务', cwd: process.cwd(), kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '原任务', now);
  host.prepare('INSERT INTO computer_hosted(origin,originTask,task,epoch,at) VALUES (?,?,?,?,?)').run('A', m.taskId, execution.id, 2, now);
  stopForSafeguard(host, `task:${execution.id}`, 'agent:refusal', [], { explanation: '说明' }, now);

  handoff.action(store.agentTask(m.taskId)!, 'reopen');
  const blind = due(store.db, 'B').find(e => e.kind === 'action')!;
  const msg = { id: 'blind-message', task: m.taskId, epoch: 2, kind: 'message', owner: true, ref: m.requestId, text: '还没看到拦截' };
  mirror.inbox('A', { envelopes: [blind, msg] });
  const refusals = due(host.db, 'A').filter(e => e.kind === 'message-refused');
  assert.equal(refusals.length, 2);
  assert.equal(refusals[0]?.safeguardSource, 'agent:refusal');
  assert.equal(refusals[1]?.safeguardSource, 'agent:refusal');
  assert.equal(host.queuedAgentRequests(`task:${execution.id}`).length, 0);
  handoff.inbox('B', { envelopes: refusals });
  assert.equal(taskSafeguard(store.db, m.taskId)?.source, 'agent:refusal');
  assert.match(JSON.stringify(taskTimeline(store, m.taskId)), /已停住/);
  const alerts = store.prepare('SELECT toUser,content FROM outbox WHERE sourceReplyId LIKE ?')
    .all(`local-alert:task-safeguard-${m.taskId}:%`);
  assert.equal(alerts.length, 1, 'two distinct refusal envelopes for one interception queue one alert');
  assert.equal(alerts[0]?.toUser, 'app');
  assert.match(String(alerts[0]?.content), new RegExp(`任务 #${m.taskId}`));
  assert.match(String(alerts[0]?.content), /「Footer」[\s\S]*做的事可能有问题[\s\S]*已脱敏/);
  assert.doesNotMatch(String(alerts[0]?.content), /换个说法|申请放行/);

  handoff.action(store.agentTask(m.taskId)!, 'reopen');
  const reopen = due(store.db, 'B').find(e => e.kind === 'action' && e.safeguardSource === 'agent:refusal')!;
  const follow = { ...msg, id: 'follow-reopen', ref: 'app:follow-reopen', text: '继续' };
  assert.deepEqual(mirror.inbox('A', { envelopes: [reopen, follow] }).body, { stored: [reopen.id], pauses: [] });
  await mirror.tick();
  assert.equal(taskSafeguard(host.db, execution.id), undefined);
  assert.deepEqual(mirror.inbox('A', { envelopes: [follow] }).body, { stored: [follow.id], pauses: [] });
  assert.equal(host.queuedAgentRequests(`task:${execution.id}`).at(-1)?.content, '继续');

  stopForSafeguard(host, `task:${execution.id}`, 'agent:older', [], { explanation: '旧拦截' }, now);
  const delayed = { ...reopen, id: 'delayed-reopen', safeguardSource: 'agent:older' };
  mirror.inbox('A', { envelopes: [delayed] });
  clearTaskSafeguard(host, execution.id);
  stopForSafeguard(host, `task:${execution.id}`, 'agent:newer', [], { explanation: '新拦截' }, now);
  await mirror.tick();
  assert.equal(taskSafeguard(host.db, execution.id)?.source, 'agent:newer');
  assert.ok(due(host.db, 'A').some(e => e.kind === 'message-refused' && e.safeguardSource === 'agent:newer'));
  await Promise.all([handoff.tick(), mirror.tick()]);
});
