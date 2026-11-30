import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store/index.ts';
import { AttachmentError } from '../src/store/app-attachments.ts';
import { acceptOwnerTaskMessage, readTopicGate, TOPIC_BUDGET_MS, topicMessage, topicQueueAction, topicQueueItems, type OwnerTaskMessage } from '../src/store/task-topic-routes.ts';
import { classifyTaskTopic, type Classifier } from '../src/team/classify.ts';
import { recoverTaskTopics, settleTaskTopic, taskTopicRouting } from '../src/agent/task-topic-routing.ts';
import { taskTimeline } from '../src/channels/app/tasks.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { markPrivateTask } from '../src/security/privacy-state.ts';
import { setTaskDestination } from '../src/store/task-destinations.ts';

const opts = { available: true, enabled: true };
function fixture(t: TestContext, available = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-topic-'));
  const path = join(home, 'heya.db'), stop = new AbortController();
  let store = new Store(path);
  t.after(() => { stop.abort(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const make = () => {
    const task = store.createAgentTask({ title: '网站首页', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', allow: '{"write":"parent-only"}' },
      () => '修改网站首页的页脚', Date.now());
    store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(`task:${task.id}:1`);
    return task.id;
  };
  const id = make(), calls: { data: string; resolve(value: string): void; signal?: AbortSignal }[] = [];
  const classifier: Classifier = { model: (_instructions, data, signal) => new Promise(resolve => calls.push({ data: data(), resolve, signal })) };
  const now = Date.now;
  const worker = taskTopicRouting({ store, now, enabled: () => true, classifier: available ? classifier : undefined,
    stop: stop.signal, changed() {}, start: () => ({ store, now, defaultCwd: join(home, 'tasks'), kinds: ['claude'],
      heyaHome: home, destination: () => 'app', poke() {} }) });
  let n = 0, lastTopic: string | undefined;
  const message = (patch: Partial<OwnerTaskMessage> = {}): OwnerTaskMessage =>
    ({ requestId: `app:${++n}`, taskId: id, deviceId: 'device', text: '准备一份独立的播客访谈提纲', source: 'composer', ...patch });
  const accept = (m: OwnerTaskMessage) => {
    const accepted = acceptOwnerTaskMessage(store, m, now(), worker.options());
    assert.ok('requestId' in accepted && accepted.requestId === m.requestId);
    lastTopic = 'topic' in accepted ? accepted.topic : undefined;
    worker.poke();
    return topicMessage(store, m.requestId)!;
  };
  const original = (m: OwnerTaskMessage) => {
    assert.equal(topicMessage(store, m.requestId)?.state, 'original');
    assert.equal(store.agentRequest(m.requestId)?.logical, `task:${m.taskId}`);
    assert.equal(store.agentRequest(m.requestId)?.originalText, m.text);
  };
  const wait = async (condition: () => unknown, timeout = 1500) => {
    const until = now() + timeout;
    while (!condition()) { assert.ok(now() < until, 'condition timed out'); await delay(10); }
  };
  const question = () => store.createAgentQuestion({ callId: 'question', logical: `task:${id}`, destination: 'app', kind: 'ask',
    questions: [{ multiSelect: false, question: '用哪个测试环境？', options: [{ label: 'staging' }, { label: 'local' }] }] }, 60_000);
  return { get lastTopic() { return lastTopic; }, get store() { return store; }, home, make, id, calls, classifier, message, accept, original, wait, question,
    restart() { stop.abort(); store.close(); store = new Store(path); recoverTaskTopics(store, now()); } };
}

test('clear new topic is held outside the dispatch queue, then put only in a single standard child', async t => {
  const f = fixture(t), m = f.message(), s = f.store;
  s.reportAgentTask('report-1', [], f.id, '页脚测试还差两条', 'answered');
  const row = f.accept(m);
  assert.equal(s.agentRequest(m.requestId), undefined);
  assert.deepEqual(s.queuedAgentRequests(`task:${f.id}`), []);
  assert.equal(taskTimeline(s, f.id).at(-1)?.status, 'queued');
  await f.wait(() => f.calls.length);
  assert.match(f.calls[0].data, /页脚测试还差两条/);
  f.calls[0].resolve('clear-new-topic');
  await f.wait(() => topicMessage(s, m.requestId)?.state === 'child');
  const child = s.childAgentTasks(f.id)[0];
  assert.ok(child);
  assert.notEqual(child.cwd, f.home);
  assert.doesNotMatch(child.allow ?? '', /parent-only/);
  assert.equal(s.agentRequest(m.requestId), undefined);
  assert.equal(s.agentRequest(`task:${child.id}:1`)?.originalText, m.text);
  const notices = taskTimeline(s, f.id).filter(item => item.kind === 'heya' && item.id === undefined);
  assert.equal(notices.length, 1);
  assert.match(String(notices[0].text), new RegExp(`#${child.id}`));
  assert.deepEqual(settleTaskTopic(s, row, 'clear-new-topic', Date.now()), { kind: 'child', childId: child.id, firstRequestId: `task:${child.id}:1` });
  f.accept(m);
  f.restart();
  assert.equal(f.store.childAgentTasks(f.id).length, 1);
});

test('follow-up and continuation stay, with a zero-call continuation shortcut', async t => {
  const f = fixture(t);
  const follow = f.message({ text: '页脚的文字也改一下' });
  f.accept(follow);
  await f.wait(() => f.calls.length);
  f.calls[0].resolve('same-topic');
  await f.wait(() => f.store.agentRequest(follow.requestId));
  f.original(follow);
  const onward = f.message({ text: '继续' });
  f.accept(onward);
  f.original(onward);
  assert.equal(f.calls.length, 1);
});

test('an open question card holds the words back; a report that asked (ask/do) is still judged', async t => {
  const f = fixture(t);
  f.question();
  const m = f.message({ text: '用 staging' }); f.accept(m); f.original(m);
  assert.equal(f.lastTopic, 'owner-wait');
  await delay(35);
  assert.equal(f.calls.length, 0);
  f.store.voidAgentQuestions(`task:${f.id}`);
  const asked: OwnerTaskMessage[] = [];
  for (const destination of ['ask', 'do'] as const) {
    const taskId = f.make();
    setTaskDestination(f.store.db, taskId, destination, '说明', Date.now());
    const m = f.message({ taskId }); f.accept(m); asked.push(m);
    assert.equal(f.lastTopic, 'judge');
  }
  await f.wait(() => f.calls.length === 2);
  for (const call of f.calls) call.resolve('same-topic');
  for (const m of asked) { await f.wait(() => topicMessage(f.store, m.requestId)?.state === 'original'); f.original(m); }
});

test('question appearing and then disappearing during a verdict permanently disables splitting', async t => {
  const f = fixture(t), m = f.message(), row = f.accept(m);
  await f.wait(() => f.calls.length);
  f.question();
  assert.equal(topicMessage(f.store, row.requestId)?.eligible, 0);
  f.store.voidAgentQuestions(`task:${f.id}`);
  f.store.transaction(() => {
    setTaskDestination(f.store.db, f.id, 'do', '', Date.now());
    setTaskDestination(f.store.db, f.id, 'done', '', Date.now());
  });
  assert.equal(topicMessage(f.store, row.requestId)?.eligible, 0);
  f.calls[0].resolve('clear-new-topic');
  await f.wait(() => f.store.agentRequest(m.requestId));
  f.original(m);
  assert.deepEqual(f.store.childAgentTasks(f.id), []);
});

test('a second message while a verdict is outstanding sends both originals in order', async t => {
  const f = fixture(t), one = f.message(), two = f.message({ text: '以及访谈的开场白' });
  f.accept(one);
  await f.wait(() => f.calls.length);
  f.accept(two);
  assert.deepEqual(f.store.queuedAgentRequests(`task:${f.id}`).map(row => row.requestId), [one.requestId, two.requestId]);
  f.calls[0].resolve('clear-new-topic');
  await delay(30);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.store.childAgentTasks(f.id), []);
});

for (const action of ['close', 'stop'] as const) test(`${action} settles accepted words in the closing transaction and a late verdict does nothing`, async t => {
  const f = fixture(t), m = f.message(), row = f.accept(m), s = f.store;
  await f.wait(() => f.calls.length);
  s.db.exec(`CREATE TRIGGER topic_test_close BEFORE UPDATE OF status ON agent_tasks
    WHEN NEW.status IN ('closing','stopping') AND NOT EXISTS (SELECT 1 FROM agent_requests WHERE requestId='${m.requestId}')
    BEGIN SELECT RAISE(ABORT, 'accepted message must already be in the original queue'); END`);
  const router = new AgentRouter({ home: f.home, store: s, ownerUserId: 'owner', now: Date.now, log() {},
    herdr: { async prompt() {}, async getAgent() { return undefined; }, async closeWorkspace() {} },
    sessions: { async ensure() { throw new Error('closing should not dispatch'); } } });
  const result = await router.taskAction(f.id, action);
  assert.equal(result?.status, action === 'close' ? 'closed' : 'stopped');
  f.calls[0].resolve('clear-new-topic');
  assert.deepEqual(settleTaskTopic(s, row, 'clear-new-topic', Date.now()), { kind: 'original', requestId: m.requestId });
  f.original(m);
  assert.deepEqual(s.childAgentTasks(f.id), []);
});

test('deadline aborts the model and releases the original; unknown labels yield unsure', async t => {
  const f = fixture(t), m = f.message();
  f.accept(m);
  await f.wait(() => f.calls.length);
  await f.wait(() => f.store.agentRequest(m.requestId), TOPIC_BUDGET_MS + 800);
  assert.equal(f.calls[0].signal?.aborted, true);
  f.original(m);
  assert.equal(await classifyTaskTopic({ message: '测试' }, { timeoutMs: 20, classifier: { model: async () => 'unknown' } }), 'unsure');
});

test('unavailable classifier, action, legacy, reply and slash bypass', async t => {
  const off = fixture(t, false), m = off.message(); off.accept(m); off.original(m);
  const f = fixture(t);
  const reasons: (string | undefined)[] = [];
  for (const patch of [{ source: 'action' }, { source: 'legacy' }, { reply: 'report:test' }, { text: '/status' }] as const) {
    const m = f.message(patch); f.accept(m); f.original(m); reasons.push(f.lastTopic);
  }
  // The log line says why each went straight through (never the words).
  assert.deepEqual(reasons, ['reply-or-action', 'reply-or-action', 'reply-or-action', 'slash-command']);
  await delay(35);
  assert.equal(f.calls.length + off.calls.length, 0);
});

test('duplicate client ID keeps the original acceptance and restart releases an uncommitted split', async t => {
  const f = fixture(t), m = f.message(), first = f.accept(m);
  const duplicate = f.accept({ ...m, text: '这不是第一次的文字' });
  assert.equal(duplicate.attemptId, first.attemptId);
  assert.throws(() => f.store.transaction(() => {
    settleTaskTopic(f.store, first, 'clear-new-topic', Date.now(), opts, () => ({
      write: () => ({ id: f.store.createAgentTask({ title: '临时子任务', cwd: f.home, kind: 'claude', model: null,
        effort: null, outlet: 'app', parent: f.id }, () => '临时', Date.now()).id }),
      afterCommit() {},
    }));
    throw new Error('simulated crash before commit');
  }), /simulated crash/);
  assert.deepEqual(f.store.childAgentTasks(f.id), []);
  f.restart();
  f.original(m);
  assert.deepEqual(f.store.childAgentTasks(f.id), []);
});

test('held, locked, private, hosted-for-another and attachment-only messages bypass', async t => {
  const f = fixture(t), s = f.store;
  const locked = f.make(), secret = f.make(), hosted = f.make(), held = f.make();
  setTaskLock(s.db, locked, { makers: ['claude'] }, Date.now());
  markPrivateTask(s, secret);
  s.db.exec('CREATE TABLE computer_hosted (task INTEGER PRIMARY KEY)');
  s.db.prepare('INSERT INTO computer_hosted VALUES (?)').run(hosted);
  s.holdAgentQueue(`task:${held}`);
  for (const taskId of [locked, secret, hosted, held]) {
    const m = f.message({ taskId }); f.accept(m); f.original(m);
  }
  assert.deepEqual(readTopicGate(s, f.message({ text: '  ', attachments: ['attachment'] }), Date.now(), opts), { kind: 'keep', reason: 'attachment-only' });
  await delay(35);
  assert.equal(f.calls.length, 0);
});

test('a screenshot with words about something else is judged by its words and goes to the child with them', async t => {
  const f = fixture(t), s = f.store;
  const image = s.uploadAppAttachment('device', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'), 'image/png');
  // A bad file is refused at once, as the original queue would.
  assert.throws(() => f.accept(f.message({ attachments: ['missing'] })), AttachmentError);
  const m = f.message({ text: '这里语音好怪，怎么垃圾两个字读的很慢？', attachments: [image.id] });
  f.accept(m);
  assert.equal(f.lastTopic, 'judge');
  await f.wait(() => f.calls.length);
  f.calls[0].resolve('clear-new-topic');
  await f.wait(() => topicMessage(s, m.requestId)?.state === 'child');
  const child = s.childAgentTasks(f.id)[0]!;
  assert.deepEqual(s.requestAttachmentIds(`task:${child.id}:1`), [image.id]);
  assert.equal(s.agentRequest(m.requestId), undefined);
});

test('pending queue supports withdrawal and immediate original delivery', t => {
  const f = fixture(t), m = f.message(), s = f.store;
  f.accept(m);
  const [item] = topicQueueItems(s, f.id);
  assert.deepEqual(topicQueueAction(s, item.id, true, Date.now()), { kind: 'withdrawn', text: m.text, attachments: [] });
  assert.equal(s.agentRequest(m.requestId), undefined);
  const next = f.message(); f.accept(next);
  assert.equal(topicQueueAction(s, topicQueueItems(s, f.id)[0].id, false, Date.now())?.kind, 'original');
  f.original(next);
});

test('only two topics classify at once and a queued attempt uses its original deadline', async t => {
  const f = fixture(t), one = f.message(), two = f.message({ taskId: f.make() }), three = f.message({ taskId: f.make() });
  for (const m of [one, two, three]) f.accept(m);
  await f.wait(() => f.calls.length === 2);
  f.store.db.prepare('UPDATE task_topic_routes SET deadlineAt=? WHERE requestId=?').run(Date.now() - 1, three.requestId);
  await f.wait(() => f.store.agentRequest(three.requestId));
  assert.equal(f.calls.length, 2);
  f.original(three);
  for (const call of f.calls) call.resolve('unsure');
  await f.wait(() => f.store.agentRequest(one.requestId) && f.store.agentRequest(two.requestId));
});

test('an approval that appears during classification cancels the verdict in its write transaction', async t => {
  const f = fixture(t), m = f.message(), row = f.accept(m);
  await f.wait(() => f.calls.length);
  const session = f.store.createAgentSession({ logical: `task:${f.id}`, kind: 'claude', agentName: 'test',
    cwd: f.home, tokenHash: 'a'.repeat(64) }, Date.now());
  const approval = f.store.createApproval(`agent:${session.id}:call`, 'test', {}, 'owner', 60_000);
  assert.equal(topicMessage(f.store, row.requestId)?.eligible, 0);
  f.store.voidApproval(approval.id);
  f.calls[0].resolve('clear-new-topic');
  await f.wait(() => f.store.agentRequest(m.requestId));
  f.original(m);
});

test('restart recovery survives a pending message whose task was stopped behind its back', async t => {
  const f = fixture(t), m = f.message();
  f.store.reportAgentTask('report-1', [], f.id, '页脚测试还差两条', 'answered');
  f.accept(m);
  await f.wait(() => f.calls.length === 1);
  // bindLocalTask stops a task with a bare UPDATE, which does not settle its pending message.
  f.store.db.prepare("UPDATE agent_tasks SET status='stopped', closedAt=?, updatedAt=? WHERE id=?").run(Date.now(), Date.now(), f.id);
  assert.doesNotThrow(() => f.restart());
  assert.equal(topicMessage(f.store, m.requestId)?.state, 'original');
  // Kept where the owner sees it, ended as a stop leaves queued words.
  assert.equal(f.store.agentRequest(m.requestId)?.uncertainReason, 'abandoned');
  assert.match(JSON.stringify(taskTimeline(f.store, f.id)), new RegExp(m.text));
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('held words keep their files: no other message takes them, withdrawal gives them back', async t => {
  const f = fixture(t), s = f.store, other = f.make();
  const image = s.uploadAppAttachment('device', PNG, 'image/png');
  const m = f.message({ text: '看下这张图', attachments: [image.id] });
  f.accept(m);
  assert.equal(s.appAttachment(image.id)?.usedBy, m.requestId);
  assert.throws(() => f.accept(f.message({ taskId: other, source: 'action', attachments: [image.id] })), AttachmentError);
  const [item] = topicQueueItems(s, f.id);
  assert.deepEqual(topicQueueAction(s, item.id, true, Date.now()), { kind: 'withdrawn', text: m.text, attachments: [image.id] });
  assert.equal(s.appAttachment(image.id)?.usedBy, null);
  const again = f.message({ text: '看下这张图', attachments: [image.id] });
  f.accept(again);
  await f.wait(() => f.calls.length);
  f.calls.at(-1)!.resolve('same-topic');
  await f.wait(() => topicMessage(s, again.requestId)?.state === 'original');
  assert.deepEqual(s.requestAttachmentIds(again.requestId), [image.id]);
});

test('a held file gone from disk: restart recovery still sends the words and says so', t => {
  const f = fixture(t), s = f.store;
  const image = s.uploadAppAttachment('device', PNG, 'image/png');
  const m = f.message({ text: '看下这张图', attachments: [image.id] });
  f.accept(m);
  rmSync(s.appAttachment(image.id)!.path);
  f.restart();
  assert.equal(topicMessage(f.store, m.requestId)?.state, 'original');
  assert.match(f.store.agentRequest(m.requestId)?.content ?? '', /附件已失效/);
});

test('a file reserved just before its first day ends still goes to the child', async t => {
  const f = fixture(t), s = f.store;
  const image = s.uploadAppAttachment('device', PNG, 'image/png');
  s.prepare('UPDATE app_attachments SET createdAt=? WHERE id=?').run(Date.now() - 86_400_000 + 1_000, image.id);
  const m = f.message({ text: '这里语音好怪，怎么垃圾两个字读的很慢？', attachments: [image.id] });
  f.accept(m);
  s.prepare('UPDATE app_attachments SET createdAt=createdAt-2000 WHERE id=?').run(image.id);
  await f.wait(() => f.calls.length);
  f.calls[0].resolve('clear-new-topic');
  await f.wait(() => topicMessage(s, m.requestId)?.state === 'child');
  assert.deepEqual(s.requestAttachmentIds(`task:${s.childAgentTasks(f.id)[0]!.id}:1`), [image.id]);
});

test('a task on the other computer is judged here; its open stand-in card holds the words back', async t => {
  const f = fixture(t), s = f.store, remote = f.make(), card = (n: string) => `peer:other:${remote}:${n.repeat(32)}`;
  s.db.prepare("UPDATE agent_tasks SET machine='peer:other' WHERE id=?").run(remote);
  // A card the other computer opened, shown here: typed words answer it.
  s.createApproval(card('a'), 'tool', {}, 'app', 60_000, Date.now());
  const answer = f.message({ taskId: remote }); f.accept(answer);
  assert.equal(f.lastTopic, 'owner-wait');
  f.original(answer);
  s.db.prepare("UPDATE approvals SET status='expired' WHERE callId=?").run(card('a'));
  // With none open it is judged, and a card arriving meanwhile voids the judgment.
  const late = f.message({ taskId: remote }); f.accept(late);
  assert.equal(f.lastTopic, 'judge');
  await f.wait(() => f.calls.length === 1);
  s.createApproval(card('b'), 'tool', {}, 'app', 60_000, Date.now());
  f.calls[0].resolve('clear-new-topic');
  await f.wait(() => topicMessage(s, late.requestId)?.state === 'original');
  assert.equal(s.childAgentTasks(remote).length, 0);
  s.db.prepare("UPDATE approvals SET status='expired' WHERE callId=?").run(card('b'));
  // A clear new topic becomes a child of the remote task, started here by the ordinary rules.
  const fresh = f.message({ taskId: remote }); f.accept(fresh);
  await f.wait(() => f.calls.length === 2);
  f.calls[1].resolve('clear-new-topic');
  await f.wait(() => topicMessage(s, fresh.requestId)?.state === 'child');
  const child = s.childAgentTasks(remote)[0]!;
  assert.equal(child.machine ?? null, null);
  assert.equal(s.agentRequest(`task:${child.id}:1`)?.originalText, fresh.text);
});

test('a held file still goes with words whose task was stopped behind their back', async t => {
  const f = fixture(t), s = f.store;
  const image = s.uploadAppAttachment('device', PNG, 'image/png');
  const m = f.message({ attachments: [image.id] }); f.accept(m);
  s.db.prepare("UPDATE agent_tasks SET status='stopped', closedAt=?, updatedAt=? WHERE id=?").run(Date.now(), Date.now(), f.id);
  f.restart();
  assert.deepEqual(f.store.requestAttachmentIds(m.requestId), [image.id]);
  assert.ok(f.store.agentRequest(m.requestId)?.content.includes(f.store.appAttachment(image.id)!.path));
});
