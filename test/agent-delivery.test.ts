import { continuation, queueContinuation, ensureContinues } from '../src/store/agent-continues.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestSpool } from '../src/agent/ingest.ts';
import { taskRebrief } from '../src/agent/tasks.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { markRebrief, pendingRebrief } from '../src/agent/reopen.ts';
import { noteStartPrompt, startPromptState, startPromptWaiting, takeBack } from '../src/agent/start-batch.ts';
import { requestProvenance } from '../src/store/agent-requests.ts';
import { Store, taskLogical } from '../src/store/index.ts';
import { archiveRequests } from '../src/store/request-archive.ts';

// a batch is delivered when the UserPromptSubmit names the marker heya
// typed into it, and answered when that turn's Stop carries the same ID.

const TOKEN = 'fake-delivery-token-1014', TASK_TOKEN = 'fake-delivery-task-token-1014';
const marker = (seed: string) => `[heya-delivery:v1:${seed.repeat(32).slice(0, 32)}]`;

function fixture(t: TestContext, kind = 'claude') {
  const home = mkdtempSync(join(tmpdir(), 'heya-delivery-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const spool = join(home, 'agent', 'spool');
  mkdirSync(spool, { recursive: true, mode: 0o700 });
  const store = new Store(join(home, 'heya.db'));
  const session = store.createAgentSession({ logical: 'main', kind, agentName: 'heya-main', cwd: home,
    tokenHash: hashAgentToken(TOKEN) }, 10);
  store.updateAgentSessionIds(session.id, { sessionId: 'session-1' });
  store.setAgentSessionStatus(session.id, 'active', 10);
  const logs: string[] = [];
  let now = 100, serial = 0;
  const deps = { now: () => now, log: (line: string) => logs.push(line), defaultDestination: () => 'default-channel' };
  const send = (ids: string[], mark: string, logical = 'main', row = session.id, startGen = session.startGen,
    contents = ids.map(id => `content ${id}`)) => {
    for (const [i, requestId] of ids.entries()) store.enqueueAgentRequest({ requestId, logical, destination: 'owner',
      replyTo: requestId, content: contents[i] }, 20 + i);
    store.beginAgentDelivery(ids, { marker: mark, protocol: 1, logical, batchId: `batch-${mark}`, sessionRow: row, startGen }, 30);
  };
  const eventAs = (token: string, sessionId: string, name: string, payload: Record<string, unknown> = {}) => {
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`), JSON.stringify({
      v: 1, event: name, token, receivedAt: now, payload: { session_id: sessionId, ...payload },
    }), { mode: 0o600 });
  };
  const event = (name: string, payload: Record<string, unknown> = {}) => eventAs(TOKEN, 'session-1', name, payload);
  const run = () => ingestSpool(home, store, deps);
  const status = (id: string) => store.agentRequest(id);
  t.after(() => {
    try {
      for (const line of logs) assert.ok(Object.keys(JSON.parse(line)).every(key => ['event', 'logical', 'length', 'result', 'waitedMs'].includes(key)));
    } finally {
      store.close();
      if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
  return { home, store, session, logs, deps, send, event, eventAs, run, status, advance: (ms: number) => { now += ms; } };
}

test('a Claude Code submission claims its batch by the marker and its Stop answers it', t => {
  const f = fixture(t), m = marker('a');
  f.send(['discord:one'], m);
  f.event('UserPromptSubmit', { prompt: `[老板直接发来]\n做点事\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status('discord:one')!.status, 'sent');
  assert.equal(f.status('discord:one')!.promptId, 'p1');
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '好了' });
  f.run();
  assert.equal(f.status('discord:one')!.status, 'answered');
});

test('a codex turn_id is stored as the prompt ID and the same turn ends it', t => {
  const f = fixture(t, 'codex'), m = marker('b');
  f.send(['discord:codex'], m);
  f.event('UserPromptSubmit', { prompt: `做点事\n\n${m}`, turn_id: 'turn-9' });
  f.run();
  assert.equal(f.status('discord:codex')!.status, 'sent');
  assert.equal(f.status('discord:codex')!.promptId, 'turn-9');
  f.event('Stop', { turn_id: 'turn-9', last_assistant_message: '好了' });
  f.run();
  assert.equal(f.status('discord:codex')!.status, 'answered');
});

for (const separator of ['\n', '\r\n', '', ' ', '\r']) {
  test(`Codex claims the delivery marker after ${JSON.stringify(separator)}`, t => {
    const f = fixture(t, 'codex'), current = marker('21aecc'), old = marker('abcd');
    const body = 'Windows 粘贴回归测试，请只回复收到。';
    f.send(['old'], old);
    const prompt = (mark: string) => `${body}${separator === '\r\n' ? '\r\n' : '\n'}`
      + `（下一行是传输记号，不用回应，也不要复述）${separator}${mark}`;
    f.event('UserPromptSubmit', { prompt: `上一次提交\n${old}`, turn_id: 'old-turn' });
    f.run();
    f.event('Stop', { turn_id: 'old-turn', last_assistant_message: '收到' });
    f.run();
    assert.equal(f.status('old')!.status, 'answered');

    f.send(['current'], current, 'main', f.session.id, f.session.startGen, [body]);
    f.event('UserPromptSubmit', { prompt: prompt(old), turn_id: 'stale-turn' });
    f.run();
    assert.equal(f.status('current')!.status, 'sending');
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'prompt-unmatched');

    if (separator === '' || separator === ' ') {
      f.event('UserPromptSubmit', { prompt: prompt(current).replace('（下一行', '引用：（下一行'), turn_id: 'quoted-turn' });
      f.run();
      assert.equal(f.status('current')!.status, 'sending');
    }
    f.event('UserPromptSubmit', { prompt: prompt(current), turn_id: 'current-turn' });
    f.run();
    assert.equal(f.status('current')!.status, 'sent');
    assert.equal(f.status('current')!.promptId, 'current-turn');
    f.event('Stop', { turn_id: 'current-turn', last_assistant_message: '收到' });
    f.run();
    assert.equal(f.status('current')!.status, 'answered');
  });
}

test('a marker inside the pasted wrapper is extracted; one mid-line is not', t => {
  const f = fixture(t), m = marker('c');
  f.send(['discord:paste'], m);
  f.event('UserPromptSubmit', { prompt: `\n\n<pasted_content id="a1">\n两行\n\n${m}\n</pasted_content id="a1">\n`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status('discord:paste')!.status, 'sent');
  const g = fixture(t), n = marker('d');
  g.send(['discord:inline'], n);
  g.event('UserPromptSubmit', { prompt: `这句里带着 ${n}`, prompt_id: 'p1' });
  g.run();
  assert.equal(g.status('discord:inline')!.status, 'sending');
  // Nor is a marked batch ever claimed by words that happen to match it exactly.
  const h = fixture(t), p = marker('9');
  h.send(['discord:words'], p, 'main', h.session.id, h.session.startGen, ['content discord:words']);
  h.event('UserPromptSubmit', { prompt: 'content discord:words', prompt_id: 'p1' });
  h.run();
  assert.equal(h.status('discord:words')!.status, 'sending');
  assert.equal(JSON.parse(h.logs.at(-1)!).result, 'prompt-unmatched');
});

test('a delivery-uncertain batch comes back only through its marker, then its own Stop answers it', t => {
  const f = fixture(t), m = marker('e');
  f.send(['discord:late'], m);
  f.store.markAgentRequestsUncertain(['discord:late'], 'agent-notice:uncertain:batch-e', undefined, 40, 'delivery');
  assert.equal(f.status('discord:late')!.status, 'uncertain');
  f.event('UserPromptSubmit', { prompt: `重新提交\n\n${m}`, prompt_id: 'p-late' });
  f.run();
  assert.equal(f.status('discord:late')!.status, 'sent');
  assert.equal(f.status('discord:late')!.promptId, 'p-late');
  assert.equal(f.status('discord:late')!.uncertainReason, null);
  // The owner hears that the earlier "may not have arrived" notice was a false alarm.
  assert.ok((f.store.db.prepare("SELECT 1 FROM outbox WHERE sourceReplyId='agent-notice:delivery-recovered:p-late'").get()));
  f.event('Stop', { prompt_id: 'p-late', last_assistant_message: '这回到了' });
  f.run();
  assert.equal(f.status('discord:late')!.status, 'answered');
});

test('only a delivery-uncertain batch recovers: execution failures and interruptions do not', t => {
  // Legal hex seeds: an invalid marker would be dropped before any reason gate.
  for (const [index, reason] of (['execution', 'interrupted', 'stopped', 'abandoned', 'answer'] as const).entries()) {
    const f = fixture(t), m = marker(index.toString(16));
    f.send([`discord:${reason}`], m);
    f.store.markAgentRequestsUncertain([`discord:${reason}`], 'source', undefined, 40, reason);
    f.event('UserPromptSubmit', { prompt: `again\n\n${m}`, prompt_id: 'p1' });
    f.run();
    assert.equal(f.status(`discord:${reason}`)!.status, 'uncertain', reason);
    assert.equal(f.status(`discord:${reason}`)!.uncertainReason, reason, reason);
  }
});

test('a duplicate submission is harmless, and an ID-less Stop confirms nothing', t => {
  const f = fixture(t), m = marker('f');
  f.send(['discord:dup'], m);
  f.event('UserPromptSubmit', { prompt: `一次\n\n${m}`, prompt_id: 'p1' });
  f.run();
  f.event('UserPromptSubmit', { prompt: `一次\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status('discord:dup')!.status, 'sent');
  f.event('Stop', { prompt_id: '', last_assistant_message: '没有编号' });
  f.run();
  assert.equal(f.status('discord:dup')!.status, 'sent');
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '有编号' });
  f.run();
  assert.equal(f.status('discord:dup')!.status, 'answered');
});

test('a Stop before the submission does not answer the batch; the later matching Stop does', t => {
  const f = fixture(t), m = marker('1');
  f.send(['discord:early'], m);
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '早到的回复' });
  f.run();
  assert.equal(f.status('discord:early')!.status, 'sending', 'a Stop without a claimed submission is not ours');
  f.event('UserPromptSubmit', { prompt: `提交\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status('discord:early')!.status, 'sent');
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '真正的回复' });
  f.run();
  assert.equal(f.status('discord:early')!.status, 'answered');
});

test('another session row or another start generation can never claim a receipt', t => {
  const f = fixture(t), m = marker('2');
  f.send(['discord:gen'], m);
  const gen = f.store.beginAgentStart(f.session.id, 50);
  assert.equal(gen, 1);
  f.event('UserPromptSubmit', { prompt: `提交\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status('discord:gen')!.status, 'sending', 'a new start generation rejects the old marker');
  // A receipt written for another logical session is not this session's either.
  const n = marker('3');
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 60);
  const logical = taskLogical(task.id);
  const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken('task-token') }, 60);
  f.store.setAgentSessionStatus(row.id, 'active', 60);
  f.send([`${logical}:1`], n, logical, row.id, row.startGen);
  f.event('UserPromptSubmit', { prompt: `提交\n\n${n}`, prompt_id: 'p2' });
  f.run();
  assert.equal(f.status(`${logical}:1`)!.status, 'sending');
});

test('a receipt of the same logical session on a rotated-away row is refused', t => {
  const f = fixture(t), m = marker('7');
  f.send(['discord:row'], m);
  // A rotation ends the old row and starts a new one for the same logical session:
  // the old row's receipt is not the new row's own.
  f.store.setAgentSessionStatus(f.session.id, 'ended', 55);
  const next = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-2', cwd: f.home, tokenHash: hashAgentToken('rotated-token') }, 60);
  f.store.updateAgentSessionIds(next.id, { sessionId: 'session-2' });
  f.store.setAgentSessionStatus(next.id, 'active', 60);
  f.eventAs('rotated-token', 'session-2', 'UserPromptSubmit', { prompt: `提交\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status('discord:row')!.status, 'sending', 'the rotated-away row cannot claim it');
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'prompt-unmatched');
});

test('a late submission does not reopen a stopped task', t => {
  const f = fixture(t), m = marker('4');
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 20);
  const logical = taskLogical(task.id);
  const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken(TASK_TOKEN) }, 20);
  f.store.setAgentSessionStatus(row.id, 'active', 20);
  f.send([`${logical}:1`], m, logical, row.id, row.startGen);
  f.store.abandonAgentRequests(logical, 40);
  f.store.setAgentTaskStatus(task.id, 'stopped', 50);
  f.eventAs(TASK_TOKEN, 'task-session', 'UserPromptSubmit', { prompt: `迟到\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status(`${logical}:1`)!.status, 'uncertain');
  assert.equal(f.store.agentTask(task.id)!.status, 'stopped');
});

test('recovery corrects only the latest delivery misreport, never a later real error', t => {
  const f = fixture(t), m = marker('5');
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 20);
  const logical = taskLogical(task.id), id = `${logical}:1`;
  const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken(TASK_TOKEN) }, 20);
  f.store.setAgentSessionStatus(row.id, 'active', 20);
  f.send([id], m, logical, row.id, row.startGen);
  f.store.reportAgentTask('delivery-source', [id], task.id, '不确定 Heya 收到没有', 'uncertain', 30, 'error', undefined, 'delivery');
  const misreport = f.store.latestAppTaskReport(task.id)!;
  assert.equal(requestProvenance(f.store.agentRequest(misreport)!)!.kind === 'task'
    && (requestProvenance(f.store.agentRequest(misreport)!) as { event?: string }).event, 'error');
  f.eventAs(TASK_TOKEN, 'task-session', 'UserPromptSubmit', { prompt: `提交\n\n${m}`, prompt_id: 'p1' });
  f.run();
  const corrected = f.store.latestAppTaskReport(task.id);
  assert.notEqual(corrected, misreport, 'a correction is recorded for the task page');
  assert.equal((requestProvenance(f.store.agentRequest(corrected!)!) as { event?: string }).event, 'report');
  assert.ok(['running', 'idle'].includes(f.store.agentTask(task.id)!.status), 'the task is not reopened or stopped');
  // A later real error stays the latest report: a later recovery must not mask it.
  const g = fixture(t), n = marker('6');
  const taskB = g.store.createAgentTask({ title: 't', cwd: g.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 20);
  const logicalB = taskLogical(taskB.id), idB = `${logicalB}:1`;
  const rowB = g.store.createAgentSession({ logical: logicalB, kind: 'claude', agentName: 'heya-task', cwd: g.home, tokenHash: hashAgentToken(TASK_TOKEN) }, 20);
  g.store.setAgentSessionStatus(rowB.id, 'active', 20);
  g.send([idB], n, logicalB, rowB.id, rowB.startGen);
  g.store.reportAgentTask('delivery-source-b', [idB], taskB.id, '不确定 Heya 收到没有', 'uncertain', 30, 'error', undefined, 'delivery');
  g.store.reportAgentTask('real-error', [], taskB.id, '真正的错误', 'uncertain', 40, 'error', undefined, 'execution');
  const realError = g.store.latestAppTaskReport(taskB.id)!;
  g.eventAs(TASK_TOKEN, 'task-session', 'UserPromptSubmit', { prompt: `提交\n\n${n}`, prompt_id: 'p1' });
  g.run();
  assert.equal(g.store.latestAppTaskReport(taskB.id), realError, 'the later real error is not masked');
});

// review: #1014 claims only a sending (or delivery-uncertain) batch. A request put
// back in the queue is not reclaimed by its old marker, so a take-back must be certain.
test('a late old marker does not claim a batch put back in the queue', t => {
  const f = fixture(t), m = marker('7');
  f.send(['discord:back'], m);
  f.store.requeueAgentRequests(['discord:back'], 35);
  assert.equal(f.status('discord:back')!.status, 'queued');
  f.event('UserPromptSubmit', { prompt: `做点事\n\n${m}`, prompt_id: 'p-old' });
  f.run();
  assert.equal(f.status('discord:back')!.status, 'queued');
  assert.equal(f.status('discord:back')!.promptId, null);
});

// review: a busy session's hook hands over only queued requests; a batch carried
// into the start is already sending before the process exists, so it is never sent twice.
test('a hook hand-over takes only queued requests, never a carried batch that is sending', t => {
  const f = fixture(t), m = marker('6');
  f.send(['discord:carried'], m);
  assert.equal(f.status('discord:carried')!.status, 'sending');
  assert.deepEqual(f.store.deliverAgentRequests(f.session, 'PostToolUse', null, 8000, 50), []);
  assert.equal(f.status('discord:carried')!.status, 'sending');
});

// review: a task's pending rebrief travels with the batch. A start that certainly
// did not take it puts the batch back with the rebrief still owed; only the marked
// submission that claims the batch clears it (also after a daemon restart: it is in the store).
test('a carried rebrief survives a take-back and is cleared only by the marked claim', t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 20);
  const logical = taskLogical(task.id);
  const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken(TASK_TOKEN) }, 20);
  markRebrief(f.store, task.id, '重新打开后换了会话', 25);
  f.store.enqueueAgentRequest({ requestId: `${logical}:1`, logical, destination: 'owner', replyTo: `${logical}:1`, content: '做点事' }, 20);
  f.store.beginAgentDelivery([`${logical}:1`], { marker: marker('e'), protocol: 1, logical, batchId: 'batch-e', sessionRow: row.id, startGen: row.startGen }, 25);
  noteStartPrompt(f.store, 'batch-e', row.id, row.startGen, 25, true);
  assert.equal(startPromptState(f.store, f.store.inFlightAgentRequests(logical), row), 'waiting');
  // Certainly not taken: the note goes with the take-back, the rebrief stays owed.
  assert.equal(takeBack(f.store, 'batch-e', f.store.inFlightAgentRequests(logical), () => {}, 30), true);
  assert.equal(f.store.agentRequest(`${logical}:1`)!.status, 'queued');
  assert.equal(pendingRebrief(f.store, task.id), '重新打开后换了会话');
  assert.equal(startPromptState(f.store, f.store.inFlightAgentRequests(logical), row), undefined);
  // The next start carries the same rebrief under a fresh marker. It is cleared only
  // when the marked submission claims that batch.
  f.send([`${logical}:1`], marker('f'), logical, row.id, row.startGen);
  noteStartPrompt(f.store, `batch-${marker('f')}`, row.id, row.startGen, 40, true);
  assert.equal(pendingRebrief(f.store, task.id), '重新打开后换了会话');
  f.eventAs(TASK_TOKEN, 'task-session', 'UserPromptSubmit', { prompt: `做点事\n\n${marker('f')}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.store.agentRequest(`${logical}:1`)!.status, 'sent');
  assert.equal(pendingRebrief(f.store, task.id), undefined);
});

// review: a batch reported uncertain(delivery) is no longer in flight, so a late
// submission that brings it back cannot find its start note through the in-flight batch:
// the note is found by the receipt's own batch, and only then is the rebrief it carried cleared.
test('a late submission brings back the start note of an uncertain batch', t => {
  const f = fixture(t), m = marker('c');
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 20);
  const logical = taskLogical(task.id);
  const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken(TASK_TOKEN) }, 20);
  markRebrief(f.store, task.id, '重新打开后换了会话', 25);
  f.send([`${logical}:1`], m, logical, row.id, row.startGen, ['做点事']);
  noteStartPrompt(f.store, `batch-${m}`, row.id, row.startGen, 25, true);
  f.store.markAgentRequestsUncertain([`${logical}:1`], 'agent-notice:uncertain:left', undefined, 30, 'delivery');
  assert.equal(startPromptWaiting(f.store, row.id, row.startGen), false, 'not the in-flight batch any more');
  assert.equal(pendingRebrief(f.store, task.id), '重新打开后换了会话', 'the rebrief waits for a marked claim');
  f.eventAs(TASK_TOKEN, 'task-session', 'UserPromptSubmit', { prompt: `做点事\n\n${m}`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.status(`${logical}:1`)!.status, 'sent');
  assert.equal(pendingRebrief(f.store, task.id), undefined);
  assert.equal(f.store.db.prepare('SELECT 1 FROM agent_start_prompts WHERE batchId=?').get(`batch-${m}`), undefined);
});

// review: when a batch leaves sending by any other way its note stays (a late
// submission may still clear the rebrief it carried), but the start must stop waiting for
// that first prompt — or a codex start would never count as active.
for (const exit of ['uncertain', 'interrupted', 'abandoned'] as const) {
  test(`a start stops waiting once its batch leaves sending (${exit})`, t => {
    const f = fixture(t), m = marker('d');
    f.send(['discord:left'], m);
    noteStartPrompt(f.store, `batch-${m}`, f.session.id, f.session.startGen, 35);
    assert.equal(startPromptWaiting(f.store, f.session.id, f.session.startGen), true);
    if (exit === 'uncertain') f.store.markAgentRequestsUncertain(['discord:left'], 'agent-notice:uncertain:left', undefined, 40, 'delivery');
    if (exit === 'interrupted') f.store.endInterruptedTurn(['discord:left'], undefined, 40);
    if (exit === 'abandoned') f.store.abandonAgentRequests('main', 40);
    assert.equal(startPromptWaiting(f.store, f.session.id, f.session.startGen), false);
    assert.ok(f.store.db.prepare('SELECT 1 FROM agent_start_prompts WHERE batchId=?').get(`batch-${m}`), 'the note (and its rebrief) stays');
  });
}

test('a replayed old submission cannot claim the batch resent under a new marker', t => {
  const f = fixture(t), old = marker('8'), fresh = marker('9');
  f.send(['discord:retry'], old);
  // The send failed after typing: back to the queue, then typed again under a new marker.
  f.store.requeueAgentRequests(['discord:retry'], 35);
  f.send(['discord:retry'], fresh);
  assert.equal(f.status('discord:retry')!.batchId, `batch-${fresh}`);
  // The old UserPromptSubmit spool file is replayed because deleting it failed.
  f.event('UserPromptSubmit', { prompt: `做点事\n\n${old}`, prompt_id: 'p-old' });
  f.run();
  assert.equal(f.status('discord:retry')!.status, 'sending');
  assert.equal(f.status('discord:retry')!.batchId, `batch-${fresh}`, 'the new batch is not rewritten');
  assert.equal(f.status('discord:retry')!.promptId, null, 'nor given the old submission ID');
  // The real new submission and its Stop still settle it.
  f.event('UserPromptSubmit', { prompt: `做点事\n\n${fresh}`, prompt_id: 'p-new' });
  f.run();
  assert.equal(f.status('discord:retry')!.status, 'sent');
  assert.equal(f.status('discord:retry')!.promptId, 'p-new');
  f.event('Stop', { prompt_id: 'p-new', last_assistant_message: '好了' });
  f.run();
  assert.equal(f.status('discord:retry')!.status, 'answered');
});

test('a late marker closes its own batch beside a newer one; no batch stays sent', t => {
  const f = fixture(t), a = marker('a'), b = marker('b');
  f.send(['discord:a'], a);
  f.store.markAgentRequestsUncertain(['discord:a'], 'agent-notice:uncertain:batch-a', undefined, 40, 'delivery');
  f.send(['discord:b'], b);
  // A's late submission arrives while B is still unconfirmed.
  f.event('UserPromptSubmit', { prompt: `迟到的旧提交\n\n${a}`, prompt_id: 'p-a' });
  f.run();
  assert.equal(f.status('discord:a')!.status, 'sent');
  assert.equal(f.status('discord:b')!.status, 'sending');
  // A's Stop ends A alone.
  f.event('Stop', { prompt_id: 'p-a', last_assistant_message: 'A 的回复' });
  f.run();
  assert.equal(f.status('discord:a')!.status, 'answered');
  assert.equal(f.status('discord:b')!.status, 'sending');
  // B's own submission and Stop settle B, and nothing is left in flight.
  f.event('UserPromptSubmit', { prompt: `B 的提交\n\n${b}`, prompt_id: 'p-b' });
  f.run();
  assert.equal(f.status('discord:b')!.status, 'sent');
  assert.equal(f.status('discord:b')!.promptId, 'p-b');
  f.event('Stop', { prompt_id: 'p-b', last_assistant_message: 'B 的回复' });
  f.run();
  assert.equal(f.status('discord:b')!.status, 'answered');
  assert.equal(f.store.inFlightAgentRequests('main').length, 0, 'nothing stays sent');
});

test('a late recovery corrects only the report its own source named', t => {
  const f = fixture(t), a = marker('c'), b = marker('d');
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 20);
  const logical = taskLogical(task.id), row = f.store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: f.home, tokenHash: hashAgentToken(TASK_TOKEN) }, 20);
  f.store.setAgentSessionStatus(row.id, 'active', 20);
  f.send([`${logical}:1`], a, logical, row.id, row.startGen);
  f.store.reportAgentTask('source-a', [`${logical}:1`], task.id, '不确定 Heya 收到没有', 'uncertain', 30, 'error', undefined, 'delivery');
  f.send([`${logical}:2`], b, logical, row.id, row.startGen);
  f.store.reportAgentTask('source-b', [`${logical}:2`], task.id, '不确定 Heya 收到没有', 'uncertain', 50, 'error', undefined, 'delivery');
  const later = f.store.latestAppTaskReport(task.id)!;
  // A's marker recovers after B's error became the latest report: B's display stays.
  f.eventAs(TASK_TOKEN, 'task-session', 'UserPromptSubmit', { prompt: `旧提交\n\n${a}`, prompt_id: 'p-a' });
  f.run();
  assert.equal(f.status(`${logical}:1`)!.status, 'sent');
  assert.equal(f.store.latestAppTaskReport(task.id), later, 'the later delivery error is not corrected by A');
});

test('a repeated marker never reaches the owner, a task report or a rebrief', t => {
  const f = fixture(t), m = marker('e'), echoed = marker('f');
  f.send(['discord:echo'], m);
  f.event('UserPromptSubmit', { prompt: `做\n\n${m}`, prompt_id: 'p1' });
  f.run();
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: `好了\n${echoed}\n结束` });
  f.run();
  const reply = f.store.db.prepare('SELECT content FROM outbox ORDER BY id DESC LIMIT 1').get() as { content: string };
  assert.equal(reply.content, '好了\n结束');
  const task = f.store.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 60);
  f.store.reportAgentTask('echo', [], task.id, `报告\n${echoed}\n完`, 'answered', 200);
  assert.equal(f.store.agentRequest(f.store.latestAppTaskReport(task.id)!)!.content, '报告\n完');
  assert.ok(!taskRebrief({ id: task.id, machine: undefined, cwd: f.home }, `开头\n${echoed}`, `历史\n${echoed}`).includes(echoed));
});

test('receipts are indexed by batch and go with archived requests', t => {
  const f = fixture(t), m = marker('6');
  const indexes = f.store.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='agent_delivery_receipts'").all().map(row => String((row as { name: string }).name));
  assert.ok(indexes.includes('agent_delivery_receipts_batch'), indexes.join(','));
  assert.ok(!indexes.includes('agent_delivery_receipts_session'), indexes.join(','));
  f.send(['discord:old'], m);
  f.store.db.prepare("UPDATE agent_requests SET status='answered',updatedAt=1 WHERE requestId='discord:old'").run();
  f.store.db.prepare('UPDATE agent_delivery_receipts SET createdAt=1 WHERE marker=?').run(m);
  const day = 86_400_000;
  assert.equal(archiveRequests(f.store.db, 40 * day + 1).archived, 1);
  assert.equal(f.store.agentDeliveryReceipt(m), undefined, 'an archived batch leaves no receipt');
});

test('the production paths record the reason that gates recovery', t => {
  // StopFailure: the turn failed while running.
  const a = fixture(t), m = marker('1');
  a.send(['discord:fail'], m);
  a.event('UserPromptSubmit', { prompt: `做\n\n${m}`, prompt_id: 'p1' });
  a.run();
  a.event('StopFailure', { prompt_id: 'p1', error: 'invalid_request', last_assistant_message: '崩了' });
  a.run();
  assert.equal(a.status('discord:fail')!.status, 'uncertain');
  assert.equal(a.status('discord:fail')!.uncertainReason, 'execution');
  // idle_prompt without a reply: the turn stopped but left nothing.
  const b = fixture(t), n = marker('2');
  b.send(['discord:idle'], n);
  b.event('UserPromptSubmit', { prompt: `做\n\n${n}`, prompt_id: 'p1' });
  b.run();
  b.event('Notification', { notification_type: 'idle_prompt', prompt_id: 'p1' });
  b.run();
  assert.equal(b.status('discord:idle')!.status, 'uncertain');
  assert.equal(b.status('discord:idle')!.uncertainReason, 'answer');
  // An Esc in the terminal: the transcript says the turn was interrupted.
  const c = fixture(t), p = marker('3'), path = join(c.home, 'transcript.jsonl');
  c.store.setAgentTranscript(c.session.id, path);
  writeFileSync(path, [JSON.stringify({ type: 'user', promptId: 'p1', message: { role: 'user', content: '做' } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } })].join('\n') + '\n');
  c.send(['discord:esc'], p);
  c.event('UserPromptSubmit', { prompt: `做\n\n${p}`, prompt_id: 'p1' });
  c.run();
  c.event('Notification', { notification_type: 'idle_prompt', prompt_id: 'p1', transcript_path: path });
  c.run();
  assert.equal(c.status('discord:esc')!.status, 'uncertain');
  assert.equal(c.status('discord:esc')!.uncertainReason, 'interrupted');
});

test('v3: late delivery preserves continuation attempts across recovery and reopen cleanup', t => {
  const f = fixture(t), m = marker('f');
  f.send(['discord:retry'], marker('a'));
  f.event('UserPromptSubmit', { prompt: marker('a'), prompt_id: 'p1' }); f.run();
  queueContinuation(f.store, f.session, [f.status('discord:retry')!], 'p1', 'failure', 100, 'session-1');
  f.store.beginAgentDelivery(['discord:retry'], { marker: m, protocol: 1, logical: 'main', batchId: 'retry', sessionRow: f.session.id, startGen: f.session.startGen }, 200);
  f.store.markAgentRequestsUncertain(['discord:retry'], 'uncertain-retry', undefined, 300, 'delivery');
  ensureContinues(f.store);
  f.event('UserPromptSubmit', { prompt: m, prompt_id: 'p2' }); f.run();
  assert.equal(f.status('discord:retry')!.status, 'sent');
  assert.equal(continuation(f.store, [f.status('discord:retry')!])?.attempts, 1);
  assert.ok(f.store.prepare('SELECT 1 FROM agent_continue_sent').get());
  f.event('StopFailure', { prompt_id: 'p2', error: 'server_error' }); f.run();
  assert.equal(continuation(f.store, [f.status('discord:retry')!])?.attempts, 2);
});
