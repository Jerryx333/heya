import { configurePersonal } from '../src/agent/personal.ts';
import { stopForSafeguard } from '../src/agent/task-safeguards.ts';

import { resetLangForTest } from '../src/l10n/index.ts';
import { columnOf } from '../src/channels/app/task-family-view.ts';
import { taskSafeguard } from '../src/store/task-safeguards.ts';
import { enqueueLocalAlert, HOURLY_MAX } from '../src/store/local-alerts.ts';
import { acceptOwnerTaskMessage } from '../src/store/task-topic-routes.ts';
import { reopenTask } from '../src/agent/reopen.ts';
import { taskSend } from '../src/agent/task-send.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { rememberSecret } from '../src/security/redact.ts';

import { queueContinuation, continuation, CONTINUE_PROMPT } from '../src/store/agent-continues.ts';
import { composeBatch } from '../src/agent/send-batch.ts';
import { continueBatch } from '../src/agent/router-continue.ts';
import type { AgentRouterDeps } from '../src/agent/router.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { taskPresentation, taskTimeline } from '../src/channels/app/tasks.ts';
import { HANDOFF_OUTLET } from '../src/agent/rotation.ts';
import { seatAnswers, seatFaults } from '../src/store/seat-faults.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { buildBatchPrompt, ingestSpool, SPOOL_TRIES } from '../src/agent/ingest.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { Store } from '../src/store/index.ts';

const SECRET_TOKEN = 'fake-ingest-SECRET-token-94ef';
const SECRET_BODY = 'fake-ingest-SECRET-reply-162b';
const emptyReply = '（Heya 这一轮没有文字回复）';
const oversizedReply = '（Heya 这一轮的回复太长，没能转发）';
const sourceId = (sessionId: string, body: string, promptId = '') => `agent:${createHash('sha256').update(`${sessionId}\0${promptId}\0${body}`).digest('hex')}`;

function fixture(t: TestContext, kind = 'claude') {
  const home = mkdtempSync(join(tmpdir(), 'heya-agent-ingest-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const spool = join(home, 'agent', 'spool');
  mkdirSync(spool, { recursive: true, mode: 0o700 });
  const store = new Store(join(home, 'heya.db'));
  const session = store.createAgentSession({ logical: 'main', kind, agentName: 'heya-main', cwd: home,
    tokenHash: hashAgentToken(SECRET_TOKEN) }, 10);
  const logs: string[] = [], filenames: string[] = [];
  const destinations: string[] = [];
  let serial = 0, markerSerial = 0, lastMarker = '', now = 1234;
  const deps = { now: () => now, log: (line: string) => logs.push(line), defaultDestination: (logical: string) => {
    destinations.push(logical); return 'default-channel';
  } };
  const run = (expectedAttempts?: number) => {
    const count = readdirSync(spool).filter(name => name.endsWith('.json') && !name.startsWith('.tmp-')).length;
    const before = logs.length;
    ingestSpool(home, store, deps);
    assert.equal(logs.length - before, expectedAttempts ?? count, 'exactly one metadata log per attempted file');
  };
  const file = (record: unknown, name = `${String(++serial).padStart(4, '0')}-private-spool-name.json`) => {
    filenames.push(name);
    const path = join(spool, name);
    writeFileSync(path, JSON.stringify(record), { mode: 0o600 });
    return path;
  };
  const event = (eventName: string, payload: Record<string, unknown> = {}, extras: Record<string, unknown> = {}, name?: string) =>
    file({ v: 1, event: eventName, token: SECRET_TOKEN, receivedAt: 20, payload: { session_id: 'session-1', ...payload }, ...extras }, name);
  const batch = (ids: string[], status: 'sending' | 'sent' = 'sending', contents = ids.map(id => `prompt ${id}`)) => {
    for (const [i, requestId] of ids.entries()) store.enqueueAgentRequest({ requestId, logical: 'main', destination: `channel-${i}`,
      replyTo: 'ignored-stored-replyTo', content: contents[i] }, 50 - i);
    store.transitionAgentRequests(ids, 'sending', { batchId: `batch-${ids[0]}`, sessionRow: session.id }, 60);
    if (status === 'sent') store.transitionAgentRequests(ids, 'sent', undefined, 70);
  };
  // A batch sent the #1014 way: its requests and delivery receipt in one step.
  const deliver = (ids: string[], marker: string, contents = ids.map(id => `prompt ${id}`)) => {
    for (const [i, requestId] of ids.entries()) store.enqueueAgentRequest({ requestId, logical: 'main', destination: `channel-${i}`,
      replyTo: 'ignored-stored-replyTo', content: contents[i] }, 50 - i);
    store.beginAgentDelivery(ids, { marker, protocol: 1, logical: 'main', batchId: `batch-${ids[0]}`, sessionRow: session.id, startGen: session.startGen }, 60);
    lastMarker = marker;
  };
  // A typed batch (a fresh marker per call), unconfirmed until its marker comes back.
  const typed = (ids: string[], contents = ids.map(id => `prompt ${id}`)) => {
    const marker = `[heya-delivery:v1:${(++markerSerial).toString(16).padStart(32, '0')}]`;
    deliver(ids, marker, contents);
    return marker;
  };
  // A batch handed to the session's own turn by a hook: sent, no marker.
  const hookBatch = (ids: string[], contents = ids.map(id => `prompt ${id}`)) => {
    for (const [i, requestId] of ids.entries()) store.enqueueAgentRequest({ requestId, logical: 'main', destination: `channel-${i}`,
      replyTo: 'ignored-stored-replyTo', content: contents[i] }, 50 - i);
    store.deliverAgentRequests(session, 'PostToolUse', null, 8000, 60);
  };
  const uncertain = (ids: string[], reason: 'delivery' | 'execution' = 'delivery') =>
    store.markAgentRequestsUncertain(ids, 'agent-notice:uncertain:batch', undefined, 80, reason);
  const statuses = (ids: string[]) => ids.map(id => store.agentRequest(id)?.status);
  const rows = () => store.db.prepare('SELECT sourceReplyId,toUser,content,replyTo,chunk,chunks,createdAt FROM outbox ORDER BY id').all();
  const badCount = () => existsSync(join(spool, 'bad')) ? readdirSync(join(spool, 'bad')).length : 0;
  t.after(() => {
    try {
      const output = logs.join('\n');
      for (const secret of [SECRET_TOKEN, SECRET_BODY, ...filenames]) assert.ok(!output.includes(secret), 'logs must omit secrets and filenames');
      for (const line of logs) {
        const metadata = JSON.parse(line);
        assert.ok(Object.keys(metadata).every(key => ['event', 'logical', 'length', 'result', 'waitedMs'].includes(key)));
        if ('waitedMs' in metadata) assert.ok(String(metadata.result).startsWith('sent') && Number.isSafeInteger(metadata.waitedMs) && metadata.waitedMs >= 0);
        assert.ok(['unknown', 'Stop', 'StopFailure', 'SessionStart', 'SessionEnd', 'Notification', 'UserPromptSubmit'].includes(metadata.event));
      }
    } finally {
      store.close();
      if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
  return { home, spool, store, session, logs, destinations, deps, run, file, event, batch, deliver, typed, hookBatch, uncertain, statuses, rows, badCount,
    get lastMarker() { return lastMarker; }, advance: (ms: number) => { now += ms; } };
}

test('ingest: UserPromptSubmit matches the batch with a notice stored in its first request', t => {
  const f = fixture(t);
  f.store.replaceSeatRoles({ write: ['codex'], review: [], draft: [] }, 20);
  for (const id of ['first', 'second']) f.store.enqueueAgentRequest({ requestId: id, logical: 'main',
    destination: 'owner', replyTo: id, content: `正文 ${id}` }, 30);
  const notice = '[heya 设置] 老板改了派单顺序：写代码 codex；评审 不用；起草 不用。以后按这个顺序点名座位。';
  assert.equal(f.store.attachSeatRolesNotice('first', f.session, notice), true);
  const marker = `[heya-delivery:v1:${'a'.repeat(32)}]`;
  f.store.beginAgentDelivery(['first', 'second'], { marker, protocol: 1, logical: 'main', batchId: 'notice-batch',
    sessionRow: f.session.id, startGen: f.session.startGen }, 40);
  f.event('UserPromptSubmit', { prompt: `${notice}\n\n正文 first\n\n正文 second\n\n${marker}`, prompt_id: 'notice-turn' });
  f.run();
  assert.deepEqual(f.statuses(['first', 'second']), ['sent', 'sent']);
  assert.equal(f.store.agentRequest('first')!.promptId, 'notice-turn');
  assert.equal(f.store.agentRequest('second')!.promptId, 'notice-turn');
  // How long the owner waited, from the oldest of the batch queued to the agent taking it.
  const sent = f.logs.map(line => JSON.parse(line)).find(line => line.result === 'sent');
  assert.equal(sent.waitedMs, 0, 'the hook fired at 20, before the requests were made at 30: never negative');
});

test('ingest: a batch typed after the prompt ■ put back in the input is claimed by its marker', t => {
  const f = fixture(t), marker = `[heya-delivery:v1:${'c'.repeat(32)}]`;
  f.batch(['old'], 'sent', ['[老板直接发来]\n先查 A\n\n两行']);
  f.store.db.prepare("UPDATE agent_requests SET promptId='old-turn' WHERE requestId='old'").run();
  f.store.markAgentRequestsUncertain(['old'], 'agent-notice:stopped-by-owner:batch-old', undefined, 80, 'stopped');
  f.deliver(['new'], marker, ['[老板直接发来]\n继续']);
  f.event('UserPromptSubmit', { prompt: `\n\n<pasted_content id="a1">\n[老板直接发来]\n先查 A\n\n两行\n</pasted_content id="a1">\n\n[老板直接发来]\n继续\n\n${marker}`,
    prompt_id: 'new-turn' });
  f.run();
  assert.equal(f.store.agentRequest('new')!.status, 'sent');
  assert.equal(f.store.agentRequest('new')!.promptId, 'new-turn');
  // The stopped batch has no marker of its own: a submission never revives it.
  assert.equal(f.store.agentRequest('old')!.status, 'uncertain');
});

test('ingest: a task on another Mac is claimed by its marker, whatever paths its words name there', t => {
  const f = fixture(t);
  const id = '43635488a0dd06c5e811df8363b20386', here = `/Users/me/.heya/agent/inbox/${id}`, there = `/Users/bob/.heya-remote/inbox/${id}`;
  const marker = `[heya-delivery:v1:${'a'.repeat(32)}]`;
  const sent = `[老板直接发来]\n看图\n[老板发来的图片] ${here}`, typed = sent.replace(here, there);
  f.deliver(['plain'], marker, [sent]);
  // Pasted as one block, with the marker inside Claude Code's wrapper.
  f.event('UserPromptSubmit', { prompt: `\n\n<pasted_content id="e9">\n${typed}\n\n${marker}\n</pasted_content id="e9">\n`, prompt_id: 'p1' });
  f.run();
  assert.equal(f.store.agentRequest('plain')!.status, 'sent');
  assert.equal(f.store.agentRequest('plain')!.promptId, 'p1');
  // The marker is the whole evidence: the words themselves are never compared.
  const g = fixture(t), other = `[heya-delivery:v1:${'b'.repeat(32)}]`;
  g.deliver(['rebriefed'], marker, [sent]);
  g.event('UserPromptSubmit', { prompt: `[heya 换了会话] 交接\n\n${typed}\n\n${marker}`, prompt_id: 'p2' });
  g.run();
  assert.equal(g.store.agentRequest('rebriefed')!.status, 'sent');
  // A marker of another batch does not claim this one.
  const h = fixture(t);
  h.deliver(['literal'], marker, [`[老板直接发来]\n看 ${there}`]);
  h.event('UserPromptSubmit', { prompt: `[老板直接发来]\n看 ${there}\n\n${other}`, prompt_id: 'p3' });
  h.run();
  assert.equal(h.store.agentRequest('literal')!.status, 'sending');
  assert.equal(JSON.parse(h.logs.at(-1)!).result, 'prompt-unmatched');
});

test('ingest: replay preserves both replies and never changes any batch', t => {
  const f = fixture(t);
  f.hookBatch(['discord:old']);
  const path = f.event('Stop', { prompt_id: 'prompt-1', last_assistant_message: SECRET_BODY });
  const saved = readFileSync(path);
  f.run();
  assert.equal(existsSync(path), false);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-1');
  // Restore committed bytes before the next Stop, reproducing commit-before-unlink crash recovery.
  writeFileSync(path, saved);
  const second = ['discord:new-first', 'discord:new-last'];
  f.hookBatch(second);
  const before = f.store.db.prepare('SELECT * FROM agent_requests ORDER BY rowid').all();
  const originalEnqueue = f.store.enqueueAgentReply;
  const enqueue = t.mock.method(f.store, 'enqueueAgentReply', (...args: Parameters<typeof f.store.enqueueAgentReply>) => {
    // The old Stop sorts first and must leave the second batch intact before Stop#2 is enqueued.
    assert.deepEqual(f.store.db.prepare('SELECT * FROM agent_requests ORDER BY rowid').all(), before);
    assert.equal(args[0], sourceId('session-1', 'second reply', 'prompt-2'));
    assert.deepEqual(args[2], second);
    return originalEnqueue.apply(f.store, args);
  });
  f.event('Stop', { prompt_id: 'prompt-2', last_assistant_message: 'second reply' });
  f.run();
  assert.equal(enqueue.mock.callCount(), 1);
  enqueue.mock.restore();
  assert.deepEqual(f.statuses(['discord:old', ...second]), ['answered', 'answered', 'answered']);
  assert.deepEqual(f.rows().map(row => [row.sourceReplyId, row.content, row.toUser, row.replyTo]), [
    [sourceId('session-1', SECRET_BODY, 'prompt-1'), SECRET_BODY, 'channel-0', 'old'],
    [sourceId('session-1', 'second reply', 'prompt-2'), 'second reply', 'channel-1', 'new-last'],
  ]);
  // A later replay also leaves every completed and in-flight batch unchanged.
  f.batch(['discord:third']);
  const requests = f.store.db.prepare('SELECT * FROM agent_requests ORDER BY rowid').all();
  const rows = f.rows(), session = f.store.currentAgentSession('main');
  writeFileSync(path, saved);
  f.run();
  assert.deepEqual(f.rows(), rows);
  assert.deepEqual(f.store.db.prepare('SELECT * FROM agent_requests ORDER BY rowid').all(), requests);
  assert.deepEqual(f.store.currentAgentSession('main'), session);
  assert.deepEqual(f.destinations, []);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'duplicate');
});

for (const field of ['prompt_id', 'turn_id'] as const) {
  test(`ingest: ${field} and body determine deduplication within a session`, t => {
    const f = fixture(t, field === 'turn_id' ? 'codex' : 'claude');
    for (let i = 0; i < 2; i++) f.event('Stop', { [field]: 'turn-a', last_assistant_message: SECRET_BODY });
    f.run();
    assert.deepEqual(f.rows().map(row => row.sourceReplyId), [sourceId('session-1', SECRET_BODY, 'turn-a')]);
    f.event('Stop', { [field]: 'turn-b', last_assistant_message: SECRET_BODY });
    f.event('Stop', { [field]: 'turn-a', last_assistant_message: 'changed body' });
    f.run();
    assert.deepEqual(f.rows().map(row => row.sourceReplyId), [
      sourceId('session-1', SECRET_BODY, 'turn-a'), sourceId('session-1', SECRET_BODY, 'turn-b'),
      sourceId('session-1', 'changed body', 'turn-a'),
    ]);
    f.event('Stop', { session_id: 'session-2', [field]: 'turn-a', last_assistant_message: SECRET_BODY });
    f.store.updateAgentSessionIds(f.session.id, { sessionId: 'session-2' });
    f.run();
    assert.equal(f.rows().at(-1)?.sourceReplyId, sourceId('session-2', SECRET_BODY, 'turn-a'));
    assert.equal(f.rows().length, 4);
  });
}

test('ingest: missing IDs deduplicate by session and body', t => {
  const f = fixture(t);
  f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.run();
  f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.event('Stop', { last_assistant_message: 'different body' });
  f.run();
  assert.deepEqual(f.rows().map(row => row.sourceReplyId), [
    sourceId('session-1', SECRET_BODY), sourceId('session-1', 'different body'),
  ]);
});

for (const invalidId of ['', null, 123, false, {}, []]) {
  test(`ingest: ignores non-string or empty IDs (${JSON.stringify(invalidId)})`, t => {
    const f = fixture(t);
    f.event('Stop', { prompt_id: invalidId, turn_id: 'valid-turn', last_assistant_message: SECRET_BODY });
    f.run();
    assert.equal(f.rows()[0].sourceReplyId, sourceId('session-1', SECRET_BODY, 'valid-turn'));
    f.event('Stop', { prompt_id: invalidId, turn_id: invalidId, last_assistant_message: SECRET_BODY });
    f.run();
    assert.equal(f.rows()[1].sourceReplyId, sourceId('session-1', SECRET_BODY));
  });
}

test('ingest: nonempty prompt_id takes precedence over turn_id', t => {
  const f = fixture(t);
  f.event('Stop', { prompt_id: 'prompt', turn_id: 'turn', last_assistant_message: SECRET_BODY });
  f.run();
  assert.equal(f.rows()[0].sourceReplyId, sourceId('session-1', SECRET_BODY, 'prompt'));
});

test('ingest: ignores transcript metadata and never opens a transcript', t => {
  const f = fixture(t), transcript = join(f.home, 'transcript.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'unrelated', turn_id: 'unrelated' }));
  const open = fs.openSync;
  const mocked = t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    assert.notEqual(args[0], transcript, 'ingest must only read spool records');
    return open(...args);
  });
  syncBuiltinESMExports();
  try {
    f.event('Stop', { transcript_path: transcript, last_assistant_message: SECRET_BODY });
    f.run();
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'new-turn', turn_id: 'new-turn' }));
    f.event('Stop', { transcript_path: transcript, last_assistant_message: SECRET_BODY });
    f.run();
  } finally { mocked.mock.restore(); syncBuiltinESMExports(); }
  assert.deepEqual(f.rows().map(row => row.sourceReplyId), [sourceId('session-1', SECRET_BODY)]);
});

test('ingest: tombstones prevent enqueue and all changes to the current batch/session', t => {
  const f = fixture(t);
  f.batch(['discord:current']);
  const source = sourceId('session-1', SECRET_BODY);
  f.store.db.prepare('INSERT INTO reply_tombstones VALUES (?)').run(source);
  const before = f.store.agentRequest('discord:current');
  const sessionBefore = f.store.currentAgentSession('main');
  f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.run();
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.store.agentRequest('discord:current'), before);
  assert.deepEqual(f.store.currentAgentSession('main'), sessionBefore);
  assert.deepEqual(f.destinations, []);
});

for (const state of ['sending', 'sent', 'mixed'] as const) {
  test(`ingest: Stop only answers an entirely sent batch (${state})`, t => {
    const f = fixture(t), ids = ['discord:z', 'discord:a'];
    if (state === 'sent') f.hookBatch(ids); else f.batch(ids);
    if (state === 'mixed') f.store.transitionAgentRequests([ids[0]], 'sent');
    const before = ids.map(id => f.store.agentRequest(id));
    f.event('Stop', { last_assistant_message: SECRET_BODY });
    f.run();
    if (state === 'sent') assert.deepEqual(f.statuses(ids), ['answered', 'answered']);
    else assert.deepEqual(ids.map(id => f.store.agentRequest(id)), before);
    assert.equal(f.rows().length, 1);
    assert.deepEqual({ ...f.rows()[0] }, { sourceReplyId: sourceId('session-1', SECRET_BODY),
      toUser: state === 'sent' ? 'channel-1' : 'default-channel', content: SECRET_BODY,
      replyTo: state === 'sent' ? 'a' : sourceId('session-1', SECRET_BODY), chunk: 0, chunks: 1, createdAt: 1234 });
    assert.deepEqual(f.destinations, state === 'sent' ? [] : ['main']);
  });
}

test('ingest: a sent batch from before #1014 is answered by the Stop naming the same turn', t => {
  const f = fixture(t), ids = ['discord:old', 'discord:older'];
  f.batch(ids, 'sent');
  const batchId = f.store.agentRequest(ids[0])!.batchId!;
  f.store.db.prepare('UPDATE agent_requests SET promptId=? WHERE batchId=?').run('turn-upgrade', batchId);
  f.event('Stop', { prompt_id: 'turn-upgrade', last_assistant_message: SECRET_BODY });
  f.run();
  // Both IDs name the turn: the batch ends answered at its own outlet, not the default.
  assert.deepEqual(f.statuses(ids), ['answered', 'answered']);
  assert.deepEqual({ ...f.rows()[0] }, { sourceReplyId: sourceId('session-1', SECRET_BODY, 'turn-upgrade'),
    toUser: 'channel-1', content: SECRET_BODY, replyTo: 'older', chunk: 0, chunks: 1, createdAt: 1234 });
  assert.deepEqual(f.destinations, []);
});

for (const [label, promptId, stopPayload] of [
  ['the batch has no ID', null, { prompt_id: 'some-turn' }],
  ['the Stop has no ID', 'turn-upgrade', {}],
] as const) {
  test(`ingest: a sent batch from before #1014 is not claimed when ${label}`, t => {
    const f = fixture(t), ids = ['discord:old'];
    f.batch(ids, 'sent');
    if (promptId !== null) f.store.db.prepare('UPDATE agent_requests SET promptId=? WHERE batchId=?')
      .run(promptId, f.store.agentRequest(ids[0])!.batchId!);
    f.event('Stop', { ...stopPayload, last_assistant_message: SECRET_BODY });
    f.run();
    // No turn names the batch: the reply goes to the default outlet, the batch is left for the watch.
    assert.deepEqual(f.statuses(ids), ['sent']);
    assert.equal(f.rows()[0].toUser, 'default-channel');
  });
}

test('ingest: a hook-delivered batch with an ID is only ended by that very turn', t => {
  const f = fixture(t), ids = ['discord:hook'];
  f.store.enqueueAgentRequest({ requestId: ids[0], logical: 'main', destination: 'hook-exit', replyTo: 'hook', content: 'hook' }, 50);
  f.store.deliverAgentRequests(f.session, 'Stop', 'hook-turn', 8000, 60);
  f.event('Stop', { prompt_id: 'other-turn', last_assistant_message: SECRET_BODY });
  f.run();
  assert.deepEqual(f.statuses(ids), ['sent']);
  assert.equal(f.rows()[0].toUser, 'default-channel');
  f.event('Stop', { prompt_id: 'hook-turn', last_assistant_message: 'hook reply' });
  f.run();
  assert.deepEqual(f.statuses(ids), ['answered']);
  assert.equal(f.rows()[1].toUser, 'hook-exit');
});

test('ingest: a hook-delivered batch without an ID does not close while a newer batch is in flight', t => {
  const f = fixture(t), ids = ['discord:hook'];
  f.store.enqueueAgentRequest({ requestId: ids[0], logical: 'main', destination: 'hook-exit', replyTo: 'hook', content: 'hook' }, 50);
  f.store.deliverAgentRequests(f.session, 'PostToolUse', null, 8000, 60);
  // A recovered late batch may stand beside this one; only the newest may be closed by an ID-less Stop.
  f.store.enqueueAgentRequest({ requestId: 'discord:newer', logical: 'main', destination: 'newer-exit', replyTo: 'newer', content: 'newer' }, 55);
  f.store.db.prepare("UPDATE agent_requests SET status='sending',batchId='batch-newer',sessionRow=?,promptId=NULL WHERE requestId='discord:newer'").run(f.session.id);
  f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.run();
  assert.deepEqual(f.statuses(ids), ['sent']);
  assert.equal(f.store.agentRequest('discord:newer')!.status, 'sending');
  assert.equal(f.rows()[0].toUser, 'default-channel');
});

test('ingest: no in-flight batch uses default destination and source ID replyTo; queued requests wait', t => {
  const f = fixture(t);
  f.store.enqueueAgentRequest({ requestId: 'discord:queued', logical: 'main', destination: 'queued-exit', replyTo: 'queued', content: 'queued' });
  f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.run();
  assert.equal(f.rows()[0].toUser, 'default-channel');
  assert.equal(f.rows()[0].replyTo, sourceId('session-1', SECRET_BODY));
  assert.deepEqual(f.destinations, ['main']);
  assert.equal(f.store.agentRequest('discord:queued')?.status, 'queued');
});

test('ingest: non-Discord request IDs are preserved as replyTo', t => {
  const f = fixture(t);
  f.hookBatch(['cron:memory:2026-10-20']);
  f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.run();
  assert.equal(f.rows()[0].replyTo, 'cron:memory:2026-10-20');
});

test('ingest: SessionStart activates and replaces sessionId after clear, rejecting old session events', t => {
  const f = fixture(t);
  f.event('SessionStart');
  f.run();
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-1');
  assert.equal(f.store.currentAgentSession('main')?.status, 'active');
  f.event('SessionStart', { session_id: 'session-2', source: 'clear' });
  f.run();
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-2');
  const stale = f.event('Stop', { last_assistant_message: SECRET_BODY });
  f.run();
  assert.equal(f.badCount(), 1);
  assert.equal(existsSync(stale), false);
  assert.deepEqual(f.rows(), []);
  f.event('Stop', { session_id: 'session-2', last_assistant_message: SECRET_BODY });
  f.run();
  assert.equal(f.rows().length, 1);
});

for (const eventName of ['Notification', 'SessionEnd', 'UserPromptSubmit']) {
  test(`ingest: ${eventName} backfills an unknown sessionId`, t => {
    const f = fixture(t);
    f.event(eventName, { prompt: 'manual prompt' });
    f.run();
    assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-1');
    assert.deepEqual(f.rows(), []);
    assert.equal(f.badCount(), 0);
  });
}

test('ingest: invalid records are quarantined, metadata logs never contain untrusted input', t => {
  const f = fixture(t);
  const base = { v: 1, event: 'Stop', token: SECRET_TOKEN, receivedAt: 20,
    payload: { session_id: 'session-1', last_assistant_message: SECRET_BODY } };
  const cases: unknown[] = [null, [], { ...base, v: 2 }, { ...base, event: SECRET_BODY }, { ...base, token: '' },
    { ...base, receivedAt: 'bad' }, { ...base, token: 'unknown-SECRET-token' }, { ...base, invalid: true, payload: undefined },
    { ...base, invalid: true }, { ...base, payload: null }, { ...base, payload: {} },
    { ...base, payload: { session_id: 123 } }, { ...base, payload: { session_id: 'session-1', last_assistant_message: 123 } },
    { ...base, event: 'UserPromptSubmit', payload: { session_id: 'session-1', prompt: 123 } },
    { ...base, oversized: true }, { ...base, oversized: false, payload: undefined }];
  for (const record of cases) f.file(record);
  const malformed = f.file({});
  writeFileSync(malformed, `{invalid ${SECRET_TOKEN} ${SECRET_BODY}`);
  const unreadable = join(f.spool, 'unreadable-private.json');
  symlinkSync(join(f.home, 'missing'), unreadable);
  f.run();
  assert.equal(f.badCount(), cases.length + 2);
  assert.deepEqual(f.rows(), []);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, null);
  assert.equal(statSync(join(f.spool, 'bad')).mode & 0o777, 0o700);
  assert.ok(!f.logs.join('').includes('unknown-SECRET-token'));
  assert.ok(!f.logs.join('').includes(basename(unreadable)));
});

test('ingest: processes filenames in order and ignores temporary files', t => {
  const f = fixture(t);
  f.event('Stop', { session_id: 'new-session', last_assistant_message: SECRET_BODY }, {}, '020-private-stop.json');
  f.event('SessionStart', { session_id: 'new-session' }, {}, '010-private-start.json');
  const ignored = f.event('Stop', {}, {}, '.tmp-private.json');
  const other = f.file({}, 'unrelated.txt');
  f.run();
  assert.deepEqual(f.logs.map(line => JSON.parse(line).event), ['SessionStart', 'Stop']);
  assert.equal(f.rows().length, 1);
  assert.equal(existsSync(ignored), true);
  assert.equal(existsSync(other), true);
});

test('ingest: a prompt without a marker names no batch', t => {
  const f = fixture(t), ids = ['discord:1', 'discord:2'];
  const marker = f.typed(ids);
  const before = ids.map(id => f.store.agentRequest(id));
  f.event('UserPromptSubmit', { prompt: buildBatchPrompt(f.store.inFlightAgentRequests('main')) });
  f.run();
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)), before);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'prompt-unmatched');
  f.event('UserPromptSubmit', { prompt: `words and the marker mid-line ${marker}`, prompt_id: 'p1' });
  f.run();
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)), before);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'prompt-unmatched');
  assert.equal(buildBatchPrompt([]), '');
});

for (const stopIds of [{ prompt_id: 'p1' }, { turn_id: 'p1' }]) {
  test(`ingest: mismatched Stop preserves a sent batch until its reply arrives ${JSON.stringify(stopIds)}`, t => {
    const f = fixture(t), ids = ['discord:first', 'discord:last'];
    const marker = f.typed(ids);
    f.event('UserPromptSubmit', { prompt: `${buildBatchPrompt(f.store.inFlightAgentRequests('main'))}\n\n${marker}`, prompt_id: 'p1' });
    f.run();
    const before = ids.map(id => f.store.agentRequest(id));
    const enqueue = f.store.enqueueAgentReply;
    const calls = t.mock.method(f.store, 'enqueueAgentReply', (...args: Parameters<typeof enqueue>) => enqueue.apply(f.store, args));
    f.event('Stop', { prompt_id: 'p2', last_assistant_message: SECRET_BODY });
    f.run();
    assert.deepEqual(calls.mock.calls[0].arguments[2], []);
    assert.deepEqual(ids.map(id => f.store.agentRequest(id)), before);
    assert.equal(f.rows()[0].toUser, 'default-channel');
    assert.equal(f.rows()[0].replyTo, sourceId('session-1', SECRET_BODY, 'p2'));
    f.event('Stop', { ...stopIds, last_assistant_message: SECRET_BODY });
    f.run();
    assert.deepEqual(calls.mock.calls[1].arguments[2], ids);
    assert.deepEqual(f.statuses(ids), ['answered', 'answered']);
    assert.equal(f.rows().length, 2);
    assert.equal(f.rows()[1].toUser, 'channel-1');
    assert.equal(f.rows()[1].replyTo, 'last');
    assert.deepEqual(f.destinations, ['main']);
  });
}

for (const oversized of [false, true]) {
  test(`ingest: ${oversized ? 'oversized' : 'empty'} reply emits the fixed text and finishes the batch`, t => {
    const f = fixture(t);
    f.store.updateAgentSessionIds(f.session.id, { sessionId: 'session-1' });
    f.hookBatch(['discord:request']);
    if (oversized) f.file({ v: 1, event: 'Stop', token: SECRET_TOKEN, receivedAt: 20, oversized: true });
    else f.event('Stop', { last_assistant_message: '' });
    f.run();
    assert.equal(f.rows()[0].content, oversized ? oversizedReply : emptyReply);
    assert.deepEqual(f.statuses(['discord:request']), ['answered']);
    assert.equal(f.rows()[0].replyTo, 'request');
  });
}

test('ingest: oversized replay uses the unchanged filename and leaves newer batches intact', t => {
  const f = fixture(t);
  f.hookBatch(['discord:first']);
  const path = f.file({ v: 1, event: 'Stop', token: SECRET_TOKEN, receivedAt: 20, oversized: true });
  const saved = readFileSync(path);
  f.run();
  assert.equal(existsSync(path), false);
  assert.equal(f.rows()[0].sourceReplyId, `agent:oversized:${basename(path, '.json')}`);
  assert.equal(f.rows()[0].content, oversizedReply);
  assert.deepEqual(f.statuses(['discord:first']), ['answered']);
  // Session metadata can change between scans; oversized identity remains the filename.
  f.store.updateAgentSessionIds(f.session.id, { sessionId: 'session-2' });
  f.hookBatch(['discord:new']);
  const before = f.store.agentRequest('discord:new');
  writeFileSync(path, saved);
  f.run();
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.store.agentRequest('discord:new'), before);
  assert.equal(existsSync(path), false);
  // Separate oversized records have separate identities despite identical fixed text.
  f.file({ v: 1, event: 'Stop', token: SECRET_TOKEN, receivedAt: 20, oversized: true });
  f.run();
  assert.deepEqual(f.rows().map(row => row.content), [oversizedReply, oversizedReply]);
  assert.deepEqual(f.statuses(['discord:new']), ['answered']);
});

test('ingest: seven storage failures retain spool, back off to 60 seconds and recover exactly once', t => {
  const f = fixture(t), ids = ['discord:request'];
  f.hookBatch(ids);
  const path = f.event('Stop', { last_assistant_message: SECRET_BODY }), saved = readFileSync(path);
  const times: number[] = [], enqueue = f.store.enqueueAgentReply;
  t.mock.method(f.store, 'enqueueAgentReply', (...args: Parameters<typeof enqueue>) => {
    times.push(f.deps.now());
    if (times.length <= 7) throw new Error(`${SECRET_TOKEN} ${SECRET_BODY} ${basename(path)}`);
    return enqueue.apply(f.store, args);
  });
  const delays = [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000];
  for (const [index, delay] of delays.entries()) {
    f.run();
    assert.equal(times.length, index + 1);
    assert.deepEqual(readFileSync(path), saved);
    assert.equal(f.badCount(), 0);
    assert.deepEqual(f.rows(), []);
    assert.deepEqual(f.statuses(ids), ['sent']);
    assert.equal(f.store.currentAgentSession('main')?.sessionId, null);
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'retry');
    f.run(0);
    f.advance(delay - 1);
    f.run(0);
    assert.equal(times.length, index + 1);
    f.advance(1);
  }
  f.run();
  assert.deepEqual(times, [1234, 2234, 4234, 8234, 16_234, 32_234, 64_234, 124_234]);
  assert.equal(existsSync(path), false);
  assert.equal(f.badCount(), 0);
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.statuses(ids), ['answered']);
  f.run();
  assert.equal(f.rows().length, 1);
});

test('ingest: deletion errors retain committed files and continue scanning without backoff', t => {
  const f = fixture(t), path = f.event('Stop', { last_assistant_message: SECRET_BODY });
  const later = f.event('Stop', { last_assistant_message: 'later reply' });
  const unlink = fs.unlinkSync;
  const deletion = t.mock.method(fs, 'unlinkSync', (...args: Parameters<typeof fs.unlinkSync>) => {
    if (args[0] === path) throw new Error(SECRET_TOKEN);
    return unlink(...args);
  });
  syncBuiltinESMExports();
  try {
    f.run();
    assert.equal(existsSync(path), true);
    assert.equal(existsSync(later), false);
    assert.deepEqual(f.rows().map(row => row.content), [SECRET_BODY, 'later reply']);
    f.run();
    assert.equal(deletion.mock.callCount(), 3);
  } finally { deletion.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(existsSync(path), true);
  assert.equal(f.rows().length, 2);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'duplicate:delete-failed');
  assert.equal(f.badCount(), 0);
  f.run();
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(later), false);
  assert.deepEqual(f.rows().map(row => row.content), [SECRET_BODY, 'later reply']);
  assert.deepEqual(f.logs.map(line => JSON.parse(line).result), ['enqueued:delete-failed', 'enqueued', 'duplicate:delete-failed', 'duplicate']);
});

test('ingest: unwritable spool still commits prompt and Stop and replays without backoff', t => {
  const f = fixture(t), ids = ['discord:one'];
  const marker = f.typed(ids);
  const prompt = f.event('UserPromptSubmit', {
    prompt: `${buildBatchPrompt(f.store.inFlightAgentRequests('main'))}\n\n${marker}`, prompt_id: 'p1',
  });
  const stop = f.event('Stop', { prompt_id: 'p1', last_assistant_message: SECRET_BODY });
  try {
    chmodSync(f.spool, 0o500);
    f.run();
    assert.deepEqual(f.statuses(ids), ['answered']);
    assert.equal(f.store.agentRequest(ids[0])?.promptId, 'p1');
    assert.equal(f.rows().length, 1);
    assert.equal(existsSync(prompt), true);
    assert.equal(existsSync(stop), true);
    assert.deepEqual(f.logs.map(line => JSON.parse(line).result), ['sent:delete-failed', 'enqueued:delete-failed']);
  } finally { chmodSync(f.spool, 0o700); }
  // Retry at the same time: neither committed record may be held by backoff.
  f.run();
  assert.equal(existsSync(prompt), false);
  assert.equal(existsSync(stop), false);
  assert.deepEqual(readdirSync(f.spool), []);
  assert.deepEqual(f.statuses(ids), ['answered']);
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.logs.map(line => JSON.parse(line).result), [
    'sent:delete-failed', 'enqueued:delete-failed', 'prompt-unmatched', 'duplicate',
  ]);
});

test('ingest: read errors retain files and block later records without quarantining', t => {
  const f = fixture(t), path = f.event('Stop', { last_assistant_message: SECRET_BODY });
  const later = f.event('Stop', { last_assistant_message: 'later reply' });
  const read = fs.readFileSync;
  const failing = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof fs.readFileSync>) => {
    if (typeof args[0] === 'number') throw Object.assign(new Error(SECRET_TOKEN), { code: 'EIO' });
    return read(...args);
  });
  syncBuiltinESMExports();
  try {
    f.run(1);
    f.advance(999);
    f.run(0);
    assert.equal(failing.mock.callCount(), 1);
  } finally { failing.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(later), true);
  assert.equal(f.badCount(), 0);
  assert.deepEqual(f.rows(), []);
  f.advance(1);
  f.run();
  assert.deepEqual(f.rows().map(row => row.content), [SECRET_BODY, 'later reply']);
});

test('ingest: outbox shards, batch updates and session backfill roll back together and retry', t => {
  const f = fixture(t), ids = ['discord:one', 'discord:two'];
  f.hookBatch(ids);
  const body = 'long reply '.repeat(500);
  const path = f.event('Stop', { last_assistant_message: body });
  // Fail only after outbox insertion and the first request update have succeeded.
  f.store.db.exec(`CREATE TRIGGER reject_second BEFORE UPDATE ON agent_requests
    WHEN NEW.requestId='discord:two' AND NEW.status='answered'
    BEGIN SELECT RAISE(ABORT, 'fake storage error'); END`);
  f.run();
  assert.equal(existsSync(path), true);
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.statuses(ids), ['sent', 'sent']);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, null);
  f.store.db.exec('DROP TRIGGER reject_second');
  const rejectBackfill = t.mock.method(f.store, 'updateAgentSessionIds', () => { throw new Error(SECRET_TOKEN); });
  f.advance(1000);
  f.run();
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.statuses(ids), ['sent', 'sent']);
  rejectBackfill.mock.restore();
  f.advance(2000);
  f.run();
  assert.ok(f.rows().length > 1);
  assert.ok(f.rows().every(row => row.toUser === 'channel-1' && row.replyTo === 'two' && row.createdAt === 4234));
  assert.equal(f.rows().map(row => row.content).join(''), body);
  assert.deepEqual(f.statuses(ids), ['answered', 'answered']);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-1');
  assert.equal(existsSync(path), false);
});

test('ingest: UserPromptSubmit batch, promptId and session backfill roll back together', t => {
  const f = fixture(t), ids = ['discord:one', 'discord:two'];
  const marker = f.typed(ids);
  const path = f.event('UserPromptSubmit', { prompt: `${buildBatchPrompt(f.store.inFlightAgentRequests('main'))}\n\n${marker}`, prompt_id: 'p1' });
  f.store.db.exec(`CREATE TRIGGER reject_prompt BEFORE UPDATE ON agent_requests
    WHEN NEW.requestId='discord:two' AND NEW.status='sent'
    BEGIN SELECT RAISE(ABORT, 'fake storage error'); END`);
  f.run();
  assert.equal(existsSync(path), true);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, null);
  assert.deepEqual(f.statuses(ids), ['sending', 'sending']);
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)?.promptId), [null, null]);
  f.store.db.exec('DROP TRIGGER reject_prompt');
  f.advance(1000);
  f.run();
  assert.equal(existsSync(path), false);
  assert.deepEqual(f.statuses(ids), ['sent', 'sent']);
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)?.promptId), ['p1', 'p1']);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-1');
});

test('ingest: a failed UserPromptSubmit blocks the following Stop until confirmation commits', t => {
  const f = fixture(t), ids = ['discord:one', 'discord:two'];
  const marker = f.typed(ids);
  const path = f.event('UserPromptSubmit', { prompt: `${buildBatchPrompt(f.store.inFlightAgentRequests('main'))}\n\n${marker}`, prompt_id: 'p1' });
  const stop = f.event('Stop', { prompt_id: 'p1', last_assistant_message: SECRET_BODY });
  f.store.db.exec(`CREATE TRIGGER reject_prompt BEFORE UPDATE ON agent_requests
    WHEN NEW.requestId='discord:two' AND NEW.status='sent'
    BEGIN SELECT RAISE(ABORT, 'fake storage error'); END`);
  f.run(1);
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(stop), true);
  assert.deepEqual(f.rows(), []);
  assert.equal(f.store.currentAgentSession('main')?.sessionId, null);
  assert.deepEqual(f.statuses(ids), ['sending', 'sending']);
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)?.promptId), [null, null]);
  f.store.db.exec('DROP TRIGGER reject_prompt');
  f.advance(999);
  f.run(0);
  assert.deepEqual(f.rows(), []);
  f.advance(1);
  f.run();
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(stop), false);
  assert.deepEqual(f.statuses(ids), ['answered', 'answered']);
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)?.promptId), ['p1', 'p1']);
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].toUser, 'channel-1');
  assert.equal(f.rows()[0].replyTo, 'two');
  assert.deepEqual(f.logs.map(line => JSON.parse(line).result), ['retry', 'sent', 'enqueued']);
});

test('ingest: failure to quarantine an invalid record backs off and stops the scan', t => {
  const f = fixture(t), path = f.file({ invalid: SECRET_BODY });
  const later = f.event('Stop', { last_assistant_message: SECRET_BODY });
  const rename = fs.renameSync;
  const failing = t.mock.method(fs, 'renameSync', (...args: Parameters<typeof fs.renameSync>) => {
    if (args[0] === path) throw new Error(SECRET_TOKEN);
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    f.run(1);
    f.advance(999);
    f.run(0);
    assert.equal(failing.mock.callCount(), 1);
  } finally { failing.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(later), true);
  assert.equal(f.badCount(), 0);
  assert.deepEqual(f.rows(), []);
  assert.equal(JSON.parse(f.logs[0]).result, 'retry');
  f.advance(1);
  f.run();
  assert.equal(existsSync(path), false);
  assert.equal(f.badCount(), 1);
  assert.equal(f.rows().length, 1);
});

test('Store: enqueueAgentReply owns an atomic transaction and duplicate calls leave new batches intact', t => {
  const f = fixture(t), ids = ['discord:request'];
  f.batch(ids);
  const message = { to: 'channel', content: SECRET_BODY, replyTo: 'request', chunk: 0, chunks: 1 };
  assert.throws(() => f.store.enqueueAgentReply('agent:standalone', message, [ids[0], 'missing'], 100));
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.statuses(ids), ['sending']);
  assert.equal(f.store.enqueueAgentReply('agent:standalone', message, ids, 100), true);
  f.batch(['discord:new']);
  const before = f.store.agentRequest('discord:new');
  assert.equal(f.store.enqueueAgentReply('agent:standalone', message, ['discord:new'], 200), false);
  assert.deepEqual(f.store.agentRequest('discord:new'), before);
  assert.equal(f.rows().length, 1);
});

test('ingest: absent spool is a no-op and logger failures cannot undo commits', t => {
  const f = fixture(t);
  rmSync(f.spool, { recursive: true });
  ingestSpool(f.home, f.store, f.deps);
  assert.deepEqual(f.logs, []);
  mkdirSync(f.spool, { recursive: true, mode: 0o700 });
  const path = f.event('Stop', { last_assistant_message: SECRET_BODY });
  ingestSpool(f.home, f.store, { ...f.deps, log: () => { throw new Error(SECRET_TOKEN); } });
  assert.equal(f.rows().length, 1);
  assert.equal(existsSync(path), false);
});

test('ingest Store: old schema migrates promptId without losing requests and reopens idempotently', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-agent-migration-')), path = join(home, 'heya.db');
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const old = new DatabaseSync(path);
  try {
    old.exec(`CREATE TABLE agent_requests (
      requestId TEXT PRIMARY KEY, logical TEXT NOT NULL, destination TEXT NOT NULL, replyTo TEXT NOT NULL,
      content TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','answered','uncertain')),
      batchId TEXT, sessionRow INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
      INSERT INTO agent_requests VALUES ('discord:old','main','old-exit','old','old prompt','queued',NULL,NULL,10,10);`);
    assert.ok(!old.prepare('PRAGMA table_info(agent_requests)').all().some(row => row.name === 'promptId'));
  } finally { old.close(); }
  const store = new Store(path);
  try {
    const column = store.db.prepare('PRAGMA table_info(agent_requests)').all().find(row => row.name === 'promptId');
    assert.equal(column?.type, 'TEXT');
    assert.equal(column?.notnull, 0);
    assert.deepEqual({ ...store.agentRequest('discord:old') }, { requestId: 'discord:old', logical: 'main', destination: 'old-exit',
      replyTo: 'old', content: 'old prompt', status: 'queued', batchId: null, sessionRow: null, createdAt: 10, updatedAt: 10, promptId: null,
      uncertainReason: null, uncertainSource: null, autoRetryAt: null, origin: 'heya', originalText: null, provenance: null, turnSeat: null });
    const row = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main', cwd: home,
      tokenHash: hashAgentToken(SECRET_TOKEN) });
    store.enqueueAgentRequest({ requestId: 'discord:new', logical: 'main', destination: 'new-exit', replyTo: 'new', content: 'new prompt' }, 20);
    assert.equal(store.agentRequest('discord:new')?.promptId, null);
    store.transitionAgentRequests(['discord:old', 'discord:new'], 'sending', { batchId: 'batch', sessionRow: row.id }, 30);
    store.db.prepare("UPDATE agent_requests SET status='sent',promptId='p1'").run();
    assert.deepEqual(store.inFlightAgentRequests('main').map(row => row.promptId), ['p1', 'p1']);
  } finally { store.close(); }
  const reopened = new Store(path);
  try {
    assert.equal(reopened.db.prepare('PRAGMA table_info(agent_requests)').all().filter(row => row.name === 'promptId').length, 1);
    assert.deepEqual(reopened.inFlightAgentRequests('main').map(row => row.promptId), ['p1', 'p1']);
    assert.equal(reopened.enqueueAgentReply('agent:migrated', { to: 'new-exit', content: 'reply', replyTo: 'new', chunk: 0, chunks: 1 }, ['discord:old', 'discord:new']), true);
    assert.equal(reopened.agentRequest('discord:old')?.status, 'answered');
    assert.equal(reopened.list().length, 1);
  } finally { reopened.close(); }
});

const failedNotice = 'Heya 这一轮因为 API 出错中断';
const stoppedNotice = 'Heya 这一轮停下了，但没收到它的回复，结果未知，没有自动重做；需要的话请重发。';
const confirm = (f: ReturnType<typeof fixture>, promptId: string) => {
  f.event('UserPromptSubmit', { prompt: `${buildBatchPrompt(f.store.inFlightAgentRequests('main'))}\n\n${f.lastMarker}`, prompt_id: promptId });
  f.run();
};

test('ingest: StopFailure closes its confirmed batch once and a replay leaves the next batch running', t => {
  const f = fixture(t), ids = ['discord:first', 'discord:last'];
  f.typed(ids);
  confirm(f, 'p1');
  const path = f.event('StopFailure', { prompt_id: 'p1', error: 'rate_limit', last_assistant_message: `  ${SECRET_BODY}  ` });
  const saved = readFileSync(path);
  f.run();
  assert.equal(existsSync(path), false);
  assert.deepEqual(f.statuses(ids), ['uncertain', 'uncertain']);
  assert.deepEqual(f.store.inFlightAgentRequests('main'), []);
  assert.deepEqual(f.rows().map(row => [row.sourceReplyId, row.toUser, row.content, row.replyTo]), [[
    `agent-failure:${basename(path, '.json')}`, 'channel-1',
    `${failedNotice}（请求太多，被限流了），结果未知，没有自动重试；需要的话请重发。\n${SECRET_BODY}`, 'last',
  ]]);
  assert.deepEqual(JSON.parse(f.logs.at(-1)!), { event: 'StopFailure', logical: 'main', length: SECRET_BODY.length + 4, result: 'failed' });
  // Commit-before-unlink replay must not close the batch that was sent afterwards.
  f.typed(['discord:next']);
  confirm(f, 'p2');
  writeFileSync(path, saved);
  f.run();
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'duplicate');
  assert.deepEqual(f.statuses(['discord:next']), ['sent']);
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.destinations, []);
});

for (const setup of ['other prompt', 'sending', 'no batch'] as const) {
  test(`ingest: StopFailure outside a confirmed batch notifies the default exit (${setup})`, t => {
    const f = fixture(t), ids = ['discord:request'];
    if (setup === 'other prompt') f.typed(ids); else if (setup !== 'no batch') f.batch(ids);
    if (setup === 'other prompt') confirm(f, 'p1');
    const before = ids.map(id => f.store.agentRequest(id));
    const path = f.event('StopFailure', { prompt_id: 'p2', error: 'server_error' });
    f.run();
    assert.deepEqual(ids.map(id => f.store.agentRequest(id)), before);
    const source = `agent-failure:${basename(path, '.json')}`;
    assert.deepEqual(f.rows().map(row => [row.sourceReplyId, row.toUser, row.content, row.replyTo]),
      [[source, 'default-channel', 'Heya 有一轮因为 API 出错中断（模型服务出错）。', source]]);
    assert.deepEqual(f.destinations, ['main']);
    assert.equal(f.store.currentAgentSession('main')?.sessionId, 'session-1');
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'enqueued');
  });
}

test('ingest: StopFailure keeps only a safe error type and a bounded detail, without quarantining', t => {
  const f = fixture(t);
  f.store.updateAgentSessionIds(f.session.id, { sessionId: 'session-1' });
  const tail = '），结果未知，没有自动重试；需要的话请重发。';
  const cases: [Record<string, unknown> | undefined, string][] = [
    [{ error: 'Rate Limit!', last_assistant_message: 'x'.repeat(600) }, `（原因不明${tail}\n${'x'.repeat(500)}`],
    [{ error: 42, last_assistant_message: { text: SECRET_BODY } }, `（原因不明${tail}`],
    [{ error: 'authentication_failed', last_assistant_message: '  \n ' }, `（登录或密钥失效${tail}`],
    [undefined, `（原因不明${tail}`],
  ];
  for (const [i, [payload, suffix]] of cases.entries()) {
    f.hookBatch([`discord:case-${i}`]);
    if (payload) f.event('StopFailure', payload);
    else f.file({ v: 1, event: 'StopFailure', token: SECRET_TOKEN, receivedAt: 20, oversized: true });
    f.run();
    assert.deepEqual(f.statuses([`discord:case-${i}`]), ['uncertain']);
    assert.equal(f.rows()[i].content, `${failedNotice}${suffix}`);
    assert.equal(f.rows()[i].toUser, 'channel-0');
  }
  assert.equal(f.rows().length, cases.length);
  assert.equal(f.badCount(), 0);
});

test('ingest: a failed StopFailure commit keeps the batch sent and retries', t => {
  const f = fixture(t), ids = ['discord:one', 'discord:two'];
  f.typed(ids);
  confirm(f, 'p1');
  const path = f.event('StopFailure', { prompt_id: 'p1', error: 'overloaded' });
  f.store.db.exec(`CREATE TRIGGER reject_second BEFORE UPDATE ON agent_requests
    WHEN NEW.requestId='discord:two' AND NEW.status='uncertain'
    BEGIN SELECT RAISE(ABORT, 'fake storage error'); END`);
  f.run();
  assert.equal(existsSync(path), true);
  assert.deepEqual(f.rows(), []);
  assert.deepEqual(f.statuses(ids), ['sent', 'sent']);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'retry');
  f.store.db.exec('DROP TRIGGER reject_second');
  f.advance(1000);
  f.run();
  assert.equal(existsSync(path), false);
  assert.deepEqual(f.statuses(ids), ['uncertain', 'uncertain']);
  assert.equal(f.rows().length, 1);
});

test('ingest: idle_prompt for the confirmed prompt closes a batch that never got Stop', t => {
  const f = fixture(t), ids = ['discord:first', 'discord:last'];
  f.typed(ids);
  confirm(f, 'p1');
  const path = f.event('Notification', { prompt_id: 'p1', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  const saved = readFileSync(path);
  f.run();
  assert.deepEqual(f.statuses(ids), ['uncertain', 'uncertain']);
  assert.deepEqual(f.rows().map(row => [row.sourceReplyId, row.toUser, row.content, row.replyTo]),
    [['agent-notice:stopped:batch-discord:first', 'channel-1', stoppedNotice, 'last']]);
  assert.deepEqual(JSON.parse(f.logs.at(-1)!), { event: 'Notification', logical: 'main', length: 0, result: 'stopped' });
  // A replayed notification for the old prompt leaves the next batch running.
  f.typed(['discord:next']);
  confirm(f, 'p2');
  writeFileSync(path, saved);
  f.run();
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'ignored');
  assert.deepEqual(f.statuses(['discord:next']), ['sent']);
  assert.equal(f.rows().length, 1);
  assert.deepEqual(f.destinations, []);
});

for (const [label, setup, payload] of [
  ['sending batch', 'sending', { prompt_id: 'p1', notification_type: 'idle_prompt' }],
  ['batch confirmed without prompt_id', 'sent-without-id', { prompt_id: 'p1', notification_type: 'idle_prompt' }],
  ['notification without prompt_id', 'sent', { notification_type: 'idle_prompt' }],
  ['notification for an older prompt', 'sent', { prompt_id: 'p0', notification_type: 'idle_prompt' }],
  ['other notification type', 'sent', { prompt_id: 'p1', notification_type: 'permission_prompt' }],
  ['oversized notification', 'sent', undefined],
] as const) {
  test(`ingest: idle_prompt never releases a batch it cannot match (${label})`, t => {
    const f = fixture(t), ids = ['discord:request'];
    if (setup === 'sent') f.typed(ids); else f.batch(ids, setup === 'sent-without-id' ? 'sent' : 'sending');
    if (setup === 'sent') confirm(f, 'p1');
    const before = ids.map(id => f.store.agentRequest(id));
    if (payload) f.event('Notification', payload);
    else f.file({ v: 1, event: 'Notification', token: SECRET_TOKEN, receivedAt: 20, oversized: true });
    f.run();
    assert.deepEqual(ids.map(id => f.store.agentRequest(id)), before);
    assert.deepEqual(f.rows(), []);
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'ignored');
  });
}

test('ingest: Stop before idle_prompt answers once and the later notification is ignored', t => {
  const f = fixture(t), ids = ['discord:request'];
  const marker = f.typed(ids);
  f.event('UserPromptSubmit', { prompt: `${buildBatchPrompt(f.store.inFlightAgentRequests('main'))}\n\n${marker}`, prompt_id: 'p1' });
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: SECRET_BODY });
  f.event('Notification', { prompt_id: 'p1', notification_type: 'idle_prompt' });
  f.run();
  assert.deepEqual(f.statuses(ids), ['answered']);
  assert.deepEqual(f.rows().map(row => row.content), [SECRET_BODY]);
  assert.deepEqual(f.logs.map(line => JSON.parse(line).result), ['sent', 'enqueued', 'ignored']);
});

// #366 started another Claude from inside its session (same token, same settings
// and generation); its SessionStart took the binding and the real Stop was dropped.
for (const source of ['startup', undefined]) {
  test(`ingest: a second process's SessionStart (${source ?? 'no source'}) never takes an active session's binding`, t => {
    const f = fixture(t);
    f.event('SessionStart', { source: 'startup', transcript_path: '/transcripts/real.jsonl' });
    f.run();
    const marker = f.typed(['task-turn']);
    f.event('UserPromptSubmit', { prompt: `prompt task-turn\n\n${marker}`, prompt_id: 'prompt-real' });
    f.run();
    assert.deepEqual(f.statuses(['task-turn']), ['sent']);
    f.store.setAgentBackground(f.session.id, '[{"id":"bg"}]');
    f.event('SessionStart', { session_id: 'stray', ...(source ? { source } : {}), transcript_path: '/transcripts/stray.jsonl' });
    f.run();
    let current = f.store.currentAgentSession('main')!;
    assert.equal(current.sessionId, 'session-1');
    assert.equal(current.transcriptPath, '/transcripts/real.jsonl');
    assert.equal(current.background, '[{"id":"bg"}]');
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'foreign-start');
    assert.equal(f.badCount(), 0);
    // The stray process's own turn end is not the task's reply.
    f.event('Stop', { session_id: 'stray', prompt_id: 'prompt-stray', last_assistant_message: 'stray reply' });
    f.run();
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'session-mismatch:turn-end-dropped');
    assert.deepEqual(f.rows(), []);
    f.event('Stop', { prompt_id: 'prompt-real', last_assistant_message: SECRET_BODY });
    f.run();
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'enqueued');
    assert.equal(f.rows().length, 1);
    assert.deepEqual(f.statuses(['task-turn']), ['answered']);
    current = f.store.currentAgentSession('main')!;
    assert.equal(current.sessionId, 'session-1');
  });
}

test('ingest: the Stop of the turn heya waits for is taken under another session ID and binds the session back', t => {
  const f = fixture(t);
  f.event('SessionStart', { source: 'startup' });
  f.run();
  const marker = f.typed(['task-turn']);
  f.event('UserPromptSubmit', { prompt: `prompt task-turn\n\n${marker}`, prompt_id: 'prompt-real' });
  f.run();
  // The binding was taken before this fix (or by a stray `claude --resume`).
  f.store.updateAgentSessionIds(f.session.id, { sessionId: 'stray' });
  f.event('Notification', { notification_type: 'permission_prompt', prompt_id: 'prompt-real' });
  f.event('Stop', { prompt_id: 'other-prompt', last_assistant_message: 'not this turn' });
  f.run();
  assert.deepEqual(f.logs.slice(-2).map(line => JSON.parse(line).result), ['session-mismatch', 'session-mismatch:turn-end-dropped']);
  assert.equal(f.badCount(), 2);
  f.event('Stop', { prompt_id: 'prompt-real', last_assistant_message: SECRET_BODY, transcript_path: '/transcripts/real.jsonl' });
  f.run();
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'enqueued:rebound');
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].sourceReplyId, sourceId('session-1', SECRET_BODY, 'prompt-real'));
  assert.deepEqual(f.statuses(['task-turn']), ['answered']);
  const current = f.store.currentAgentSession('main')!;
  assert.equal(current.sessionId, 'session-1');
  assert.equal(current.transcriptPath, '/transcripts/real.jsonl');
});

test('ingest: in-session /resume and compact, and heya\'s own restarts, still rebind', t => {
  const f = fixture(t);
  f.event('SessionStart', { source: 'startup' });
  f.run();
  // /resume inside the running session switches conversations.
  f.event('SessionStart', { session_id: 'resumed', source: 'resume' });
  f.run();
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'resumed');
  // compact goes on in the same process and the same conversation; background stays.
  f.store.setAgentBackground(f.session.id, '[{"id":"bg"}]');
  f.event('SessionStart', { session_id: 'resumed', source: 'compact' });
  f.run();
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'active');
  assert.equal(f.store.currentAgentSession('main')?.background, '[{"id":"bg"}]');
  // heya restarts the session (new generation): a new process's startup counts.
  const gen = f.store.beginAgentStart(f.session.id, 30);
  assert.equal(f.store.currentAgentSession('main')?.status, 'starting');
  f.event('SessionStart', { session_id: 'restarted', source: 'startup' }, { gen });
  f.run();
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'restarted');
  assert.equal(f.store.currentAgentSession('main')?.status, 'active');
  // A resume start heya makes (--resume) counts the same way.
  const next = f.store.beginAgentStart(f.session.id, 40);
  f.event('SessionStart', { session_id: 'restarted', source: 'resume' }, { gen: next });
  f.run();
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'restarted');
  assert.equal(f.store.currentAgentSession('main')?.status, 'active');
  // A replay of an earlier generation is still stale.
  f.event('SessionStart', { session_id: 'old', source: 'startup' }, { gen });
  f.run();
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'stale-start');
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'restarted');
});

test('ingest: a codex session, active before its SessionStart, still takes its thread ID', t => {
  const f = fixture(t, 'codex');
  f.store.updateAgentSessionIds(f.session.id, { sessionId: 'old-thread' });
  f.store.setAgentSessionStatus(f.session.id, 'active', 30);
  f.event('SessionStart', { session_id: 'new-thread', source: 'startup' });
  f.run();
  assert.equal(f.store.currentAgentSession('main')?.sessionId, 'new-thread');
});

// review: a stray `claude --resume` (source resume, so allowed) takes the binding
// while the session is idle or while heya is typing; the next turn still goes through.
for (const when of ['idle', 'sending'] as const) {
  test(`ingest: after a stray resume took the binding (${when}), the batch heya types binds the session back`, t => {
    const f = fixture(t), marker = `[heya-delivery:v1:${'f'.repeat(32)}]`;
    f.event('SessionStart', { source: 'startup', transcript_path: '/transcripts/real.jsonl' });
    f.run();
    if (when === 'sending') f.deliver(['next-turn'], marker);
    f.event('SessionStart', { session_id: 'stray', source: 'resume', transcript_path: '/transcripts/stray.jsonl' });
    f.run();
    assert.equal(f.store.currentAgentSession('main')?.sessionId, 'stray');
    if (when === 'idle') f.deliver(['next-turn'], marker);
    // The stray process submitting something else never binds anything.
    f.event('UserPromptSubmit', { session_id: 'stray', prompt: 'something else', prompt_id: 'prompt-stray' });
    // A mismatched prompt that is not the batch is still dropped.
    f.event('UserPromptSubmit', { prompt: 'not the batch', prompt_id: 'prompt-other' });
    f.run();
    assert.deepEqual(f.logs.slice(-2).map(line => JSON.parse(line).result), ['prompt-unmatched', 'session-mismatch']);
    assert.deepEqual(f.statuses(['next-turn']), ['sending']);
    // through #1014: the submission names the batch's marker, so it is heya's
    // own turn whatever the stray process did to the binding.
    f.event('UserPromptSubmit', { prompt: `prompt next-turn\n\n${marker}`, prompt_id: 'prompt-real', transcript_path: '/transcripts/real.jsonl' });
    f.run();
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'sent:rebound');
    assert.deepEqual(f.statuses(['next-turn']), ['sent']);
    const current = f.store.currentAgentSession('main')!;
    assert.equal(current.sessionId, 'session-1');
    assert.equal(current.transcriptPath, '/transcripts/real.jsonl');
    f.event('Stop', { prompt_id: 'prompt-real', last_assistant_message: SECRET_BODY });
    f.run();
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'enqueued');
    assert.equal(f.rows().length, 1);
    assert.deepEqual(f.statuses(['next-turn']), ['answered']);
  });
}

test('ingest: several markers in one submission are one turn and end together', t => {
  // The first message of a new session stayed in the input; the next one was typed
  // after it and both went in together. Each carries the marker heya typed into it.
  const left = '[老板直接发来]\n切换的时候还报错了\n\n[老板发来的图片] /Users/me/.heya/agent/inbox/eb46';
  const next = '[老板直接发来]\n什么情况';
  const rebrief = '[heya 换了会话] 老板给任务 #984 换了模型或工作目录，这是新开的会话\n\n=== 任务开头的说明 ===\n\n说明\n\n=== 之前做到哪里 ===\n\n做到这里\n\n=== 新消息 ===';
  for (const [name, gap] of [['no blank line', '\n\n'], ['blank line', '\n\n\n']] as const) {
    const m1 = `[heya-delivery:v1:${'d'.repeat(32)}]`, m2 = `[heya-delivery:v1:${'e'.repeat(32)}]`;
    const joined = `${left}\n\n${m1}${gap}${next}\n\n${m2}`;
    const f = fixture(t);
    f.deliver(['lost'], m1, [left]);
    f.uncertain(['lost']);
    f.deliver(['again'], m2, [next]);
    f.event('UserPromptSubmit', { prompt: `${rebrief}\n\n${joined}`, prompt_id: 'p9' });
    f.run();
    assert.equal(f.store.agentRequest('lost')!.status, 'sent', `${name}: the stranded batch went in too`);
    assert.equal(f.store.agentRequest('again')!.status, 'sent', name);
    assert.equal(f.store.agentRequest('lost')!.promptId, 'p9', name);
    assert.equal(f.store.agentRequest('again')!.promptId, 'p9', name);
    assert.equal(f.store.agentRequest('lost')!.batchId, f.store.agentRequest('again')!.batchId, `${name}: one batch`);
    // One turn carried both, so its end answers both.
    f.event('Stop', { prompt_id: 'p9', last_assistant_message: '好了' });
    f.run();
    assert.deepEqual(f.statuses(['lost', 'again']), ['answered', 'answered'], name);
  }
});

test('ingest: only a marker on its own line claims, not the words or a quoted marker', t => {
  const left = '[老板直接发来]\n切换的时候还报错了', next = '[老板直接发来]\n什么情况';
  const m1 = `[heya-delivery:v1:${'1'.repeat(32)}]`, m2 = `[heya-delivery:v1:${'3'.repeat(32)}]`;
  // The text is there, another batch's marker is there, but not this batch's.
  const f = fixture(t);
  f.deliver(['again'], m2, [next]);
  f.event('UserPromptSubmit', { prompt: `${left}\n\n${m1}`, prompt_id: 'p9' });
  f.run();
  assert.equal(f.store.agentRequest('again')!.status, 'sending');
  // A marker quoted mid-line is not the independent line heya typed.
  const g = fixture(t);
  g.deliver(['again'], m2, [next]);
  g.event('UserPromptSubmit', { prompt: `请看 ${m2} 这句`, prompt_id: 'p9' });
  g.run();
  assert.equal(g.store.agentRequest('again')!.status, 'sending');
  // The model repeating the marker in its words never claims anything.
  const h = fixture(t);
  h.deliver(['again'], m2, [next]);
  h.event('Stop', { prompt_id: 'p9', last_assistant_message: `已收到 ${m2}` });
  h.run();
  assert.equal(h.store.agentRequest('again')!.status, 'sending');
});

test('ingest: a record that fails ten times is set aside, the owner told, later records go on', t => {
  const f = fixture(t), ids = ['discord:one', 'discord:two'];
  f.typed(ids);
  confirm(f, 'p1');
  const path = f.event('StopFailure', { prompt_id: 'p1', error: 'overloaded' });
  const later = f.event('SessionEnd');
  f.store.db.exec(`CREATE TRIGGER reject_second BEFORE UPDATE ON agent_requests
    WHEN NEW.requestId='discord:two' AND NEW.status='uncertain'
    BEGIN SELECT RAISE(ABORT, 'fake storage error'); END`);
  for (let count = 1; count < SPOOL_TRIES; count++) {
    f.run(1);
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'retry');
    assert.equal(f.badCount(), 0);
    f.advance(Math.min(1000 * 2 ** (count - 1), 60_000));
  }
  assert.equal(existsSync(later), true, 'held back until then');
  f.run(2);
  assert.deepEqual(f.logs.slice(-2).map(line => JSON.parse(line).result), ['gave-up', 'ignored']);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(later), false);
  assert.equal(f.badCount(), 1);
  assert.deepEqual(f.statuses(ids), ['sent', 'sent']);
  const rows = f.rows();
  assert.equal(rows.length, 1);
  assert.match(String(rows[0].sourceReplyId), /^agent-notice:spool-gave-up:/);
  assert.equal(rows[0].toUser, 'default-channel');
  assert.match(String(rows[0].content), /处理了 10 次都出错/);
});

test('ingest: while the notice cannot be written nothing is set aside', t => {
  const f = fixture(t), ids = ['discord:one'];
  f.hookBatch(ids);
  const path = f.event('Stop', { last_assistant_message: 'reply' });
  t.mock.method(f.store, 'enqueueAgentReply', () => { throw new Error('fake storage error'); });
  t.mock.method(f.store, 'enqueueNotice', () => { throw new Error('fake storage error'); });
  for (let count = 1; count <= SPOOL_TRIES + 2; count++) {
    f.run(1);
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'retry');
    f.advance(60_000);
  }
  assert.equal(existsSync(path), true);
  assert.equal(f.badCount(), 0);
});

test('ingest: a SessionStart for a session heya ended leaves it ended', t => {
  const f = fixture(t);
  const gen = f.store.beginAgentStart(f.session.id, 30);
  f.event('SessionStart', { session_id: 'first', source: 'startup' }, { gen });
  f.run();
  assert.equal(f.store.agentSession(f.session.id)?.status, 'active');
  f.store.setAgentSessionStatus(f.session.id, 'ended', 40);
  f.event('SessionStart', { session_id: 'late', source: 'resume', transcript_path: '/tmp/late.jsonl' }, { gen });
  f.run();
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'ended-start');
  const row = f.store.agentSession(f.session.id)!;
  assert.deepEqual([row.status, row.sessionId, row.endedAt, row.transcriptPath], ['ended', 'first', 40, null]);
  assert.equal(f.badCount(), 0);
});

test('ingest: a record that cannot be read yet is never set aside, however long', t => {
  const f = fixture(t), ids = ['discord:one'];
  f.hookBatch(ids);
  const path = f.event('Stop', { last_assistant_message: 'reply' });
  const open = fs.openSync;
  const failing = t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    if (args[0] === path) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return open(...args);
  });
  syncBuiltinESMExports();
  try {
    for (let count = 1; count <= SPOOL_TRIES + 3; count++) {
      f.run(1);
      assert.equal(JSON.parse(f.logs.at(-1)!).result, 'retry');
      f.advance(60_000);
    }
  } finally { failing.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(f.badCount(), 0);
  assert.deepEqual(f.rows(), []);
  f.run();
  assert.deepEqual(f.statuses(ids), ['answered'], 'readable again: taken as ever');
});

test('ingest: giving up on a Stop closes its turn as unknown, so the next words are not queued behind it', t => {
  const f = fixture(t), ids = ['discord:one', 'discord:two'];
  f.typed(ids);
  confirm(f, 'p1');
  const path = f.event('Stop', { last_assistant_message: 'reply', prompt_id: 'p1' });
  // Handling the Stop itself fails every time; closing the turn as unknown still works.
  t.mock.method(f.store, 'recordAgentTurn', () => { throw new Error('fake storage error'); });
  for (let count = 1; count < SPOOL_TRIES; count++) { f.run(1); f.advance(60_000); }
  assert.deepEqual(f.statuses(ids), ['sent', 'sent']);
  f.run(1);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'gave-up');
  assert.equal(existsSync(path), false);
  assert.equal(f.badCount(), 1);
  assert.deepEqual(f.statuses(ids), ['uncertain', 'uncertain']);
  assert.deepEqual(ids.map(id => f.store.agentRequest(id)!.uncertainReason), ['other', 'other'], 'a turn given up on is not a delivery uncertainty');
  assert.equal(f.store.inFlightAgentRequests('main').length, 0);
  const rows = f.rows();
  assert.equal(rows.length, 1, 'one message, not a notice besides');
  assert.match(String(rows[0].content), /结束事件处理了 10 次都出错[\s\S]*结果未知/);
  assert.equal(rows[0].toUser, 'channel-1');
});

test('ingest: giving up on a Stop without a prompt ID closes no turn; failures to read do not count towards the ten', t => {
  const f = fixture(t), ids = ['discord:one'];
  f.typed(ids);
  confirm(f, 'p1');
  const path = f.event('Stop', { last_assistant_message: 'reply' });
  t.mock.method(f.store, 'recordAgentTurn', () => { throw new Error('fake storage error'); });
  const open = fs.openSync;
  const failing = t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    if (args[0] === path) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    return open(...args);
  });
  syncBuiltinESMExports();
  try { for (let count = 1; count < SPOOL_TRIES; count++) { f.run(1); f.advance(60_000); } }
  finally { failing.mock.restore(); syncBuiltinESMExports(); }
  // Readable now, its handling fails: nine more waits before it is given up, not at once.
  for (let count = 1; count < SPOOL_TRIES; count++) {
    f.run(1);
    assert.equal(JSON.parse(f.logs.at(-1)!).result, 'retry', `handling failure ${count}`);
    f.advance(60_000);
  }
  f.run(1);
  assert.equal(JSON.parse(f.logs.at(-1)!).result, 'gave-up');
  assert.equal(f.badCount(), 1);
  assert.deepEqual(f.statuses(ids), ['sent'], 'a record that names no turn closes none');
  assert.deepEqual(f.rows().map(row => [row.toUser, /已经挪到一边，后面的照常收/.test(String(row.content))]), [['default-channel', true]]);
});

function submitContinuation(f: ReturnType<typeof fixture>, attempt: number) {
  const marker = `[heya-delivery:v1:${String(attempt + 900).padStart(32, '0')}]`;
  f.store.beginAgentDelivery(['discord:retry'], { marker, protocol: 1, logical: 'main', batchId: `retry-${attempt}`, sessionRow: f.session.id, startGen: f.session.startGen }, 1234 + attempt * 60_000);
  f.event('UserPromptSubmit', { prompt: `${CONTINUE_PROMPT}\n${marker}`, prompt_id: `continued-${attempt}` });
  f.run();
}

test('review M1: stopping a waiting continuation returns its handoff result exactly once', t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '交接', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', 20);
  f.typed(['discord:retry']); confirm(f, 'p1');
  f.store.addHandoff('discord:retry', task.id, '交接命令', 100);
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  f.store.holdAgentQueue('main'); f.store.holdAgentQueue('main');
  assert.equal(f.store.prepare('SELECT count(*) AS n FROM task_handoff_results WHERE requestId=?').get('discord:retry')?.n, 1);
  assert.equal(f.store.queuedAgentRequests(`task:${task.id}`).filter(r => /主聊天已停下/.test(r.content)).length, 1);
});

for (const ending of ['answered', 'uncertain', 'interrupted', 'withdrawn']) test(`review S1: ${ending} removes continuation membership before requeue`, t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  f.store.prepare('UPDATE agent_requests SET status=? WHERE requestId=?').run(ending, 'discord:retry');
  f.store.prepare("UPDATE agent_requests SET status='queued' WHERE requestId=?").run('discord:retry');
  assert.equal(continuation(f.store, f.store.queuedAgentRequests('main')), undefined);
});

test('review S2: stopping a waiting continuation truthfully reports cancellation', async t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  const router = new AgentRouter({ store: f.store, now: () => 1234, herdr: {} } as AgentRouterDeps);
  const replies: string[] = [];
  // Exercise the stop action without dispatching unrelated fixture work.
  await (router as unknown as { stopTurn(logical: string, reply: (s: string) => void, hold: boolean): Promise<void> }).stopTurn('main', s => replies.push(s), true);
  assert.match(replies.join('\n'), /已取消自动接着做/);
  assert.equal(f.store.agentRequest('discord:retry')?.status, 'interrupted');
});

test('review S3: a different error after continuation reports the actual count', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  f.advance(30_000); submitContinuation(f, 1);
  f.event('StopFailure', { prompt_id: 'continued-1', error: 'invalid_request' }); f.run();
  assert.match(String(f.rows()[0]?.content), /已自动接过 1 次/);
  assert.doesNotMatch(String(f.rows()[0]?.content), /没有自动重试/);
});

test('ingest: auto continuation sends only system text, waits 30s/60s, survives restart and stops after two', t => {
  const f = fixture(t);
  f.typed(['discord:retry'], ['老板原话：只做一次操作']); confirm(f, 'p1');
  const path = f.event('StopFailure', { prompt_id: 'p1', error: 'server_error', last_assistant_message: 'Connection lost mid-response' });
  const record = readFileSync(path);
  f.run();
  assert.deepEqual(f.statuses(['discord:retry']), ['queued']);
  assert.equal(f.rows().length, 0, 'no error report / Needs you');
  const requests = f.store.queuedAgentRequests('main');
  assert.equal(continuation(f.store, requests)?.attempts, 1);
  const deps = { store: f.store, now: () => 1234, home: f.home } as AgentRouterDeps;
  const waits: number[] = [];
  assert.equal(continueBatch(deps, 'main', requests, ms => waits.push(ms)), undefined);
  assert.deepEqual(waits, [30_000]);
  let clock = 31_234;
  const composed = () => composeBatch({ store: f.store, now: () => clock, disabledSeats: () => new Set(), notices: () => { throw new Error('must not append notices or owner text'); }, rebrief: () => undefined }, 'main', requests, '原话也不能藏在 note', f.store.agentSession(f.session.id)!, undefined);
  const sent = composed(); assert.equal(sent.ok, true);
  if (sent.ok) { assert.equal(sent.composed.prompt, CONTINUE_PROMPT); assert.doesNotMatch(sent.composed.prompt, /老板原话/); }
  clock = 31_233; assert.equal(composed().ok, false);
  writeFileSync(path, record); f.run();
  assert.equal(continuation(f.store, requests)?.attempts, 1, 'same spool record is idempotent');
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: '迟到的旧收尾' }); f.run();
  assert.equal(f.rows().length, 0);
  f.advance(30_000); submitContinuation(f, 1);
  // A new Store models daemon replacement; all retry state must come from SQLite.
  const reopened = new Store(join(f.home, 'heya.db'));
  try {
    assert.equal(continuation(reopened, reopened.inFlightAgentRequests('main'))?.attempts, 1);
    f.event('StopFailure', { prompt_id: 'continued-1', error: 'server_error', last_assistant_message: 'The response stopped arriving' });
    ingestSpool(f.home, reopened, f.deps);
    const retry = continuation(reopened, reopened.queuedAgentRequests('main'))!;
    assert.equal(retry.attempts, 2); assert.equal(retry.dueAt, 91_234);
  } finally { reopened.close(); }
  f.advance(60_000); submitContinuation(f, 2);
  f.event('StopFailure', { prompt_id: 'continued-2', error: 'server_error' }); f.run();
  assert.deepEqual(f.statuses(['discord:retry']), ['uncertain']);
  assert.equal(f.rows().length, 1); assert.match(String(f.rows()[0]!.content), /自动接了 2 次仍断/);
});

for (const kind of ['authentication_failed', 'rate_limit', 'billing_error', 'invalid_request', 'model_not_found']) {
  test(`ingest: auto continuation excludes ${kind}`, t => {
    const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
    f.event('StopFailure', { prompt_id: 'p1', error: kind }); f.run();
    assert.deepEqual(f.statuses(['discord:retry']), ['uncertain']);
    assert.equal(continuation(f.store, [f.store.agentRequest('discord:retry')!]), undefined);
  });
}
for (const kind of ['codex', 'pi']) test(`ingest: auto continuation never affects ${kind}`, t => {
  const f = fixture(t, kind); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  assert.deepEqual(f.statuses(['discord:retry']), ['uncertain']);
});

test('ingest: auto continuation excludes interrupted turns', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.store.interruptAgentTurn({ requestId: 'app:new', logical: 'main', destination: 'app', replyTo: 'main', content: '停止' }, 'batch-discord:retry', 1000);
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  assert.deepEqual(f.statuses(['discord:retry']), ['interrupted']);
  assert.equal(continuation(f.store, [f.store.agentRequest('discord:retry')!]), undefined);
});

test('ingest: auto continuation cannot be delivered by hooks and stopping cancels its queue', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  assert.deepEqual(f.store.deliverAgentRequests(f.session, 'PostToolUse', 'p1', 8000, 100_000), []);
  f.store.holdAgentQueue('main'); f.store.releaseAgentQueue('main');
  assert.deepEqual(f.statuses(['discord:retry']), ['interrupted']);
  assert.deepEqual(f.store.dispatchableAgentRequests('main'), []);
});

test('ingest: auto continuation yields to a newer owner message', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  f.store.enqueueAgentRequest({ requestId: 'app:new', logical: 'main', destination: 'app', replyTo: 'main', content: '换个任务', origin: 'owner' }, 2000);
  const deps = { store: f.store, now: () => 31_234, home: f.home } as AgentRouterDeps;
  assert.equal(continueBatch(deps, 'main', f.store.queuedAgentRequests('main'), () => {}), undefined);
  assert.deepEqual(f.statuses(['discord:retry']), ['interrupted']);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(r => r.requestId), ['app:new']);
});

for (const locked of [false, true]) test(`ingest: auto continuation task timeline and lock (${locked})`, t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '断线测试', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app', ...(locked ? { lock: { makers: ['claude'] } } : {}) }, () => '任务', 20);
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  f.typed(['discord:retry']); confirm(f, 'p1');
  f.store.prepare('UPDATE agent_sessions SET logical=? WHERE id=?').run(`task:${task.id}`, f.session.id);
  f.store.prepare('UPDATE agent_requests SET logical=? WHERE requestId=?').run(`task:${task.id}`, 'discord:retry');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  assert.deepEqual(f.statuses(['discord:retry']), [locked ? 'uncertain' : 'queued']);
  assert.equal(taskTimeline(f.store, task.id).filter(r => r.text === '网络断了一下，已自动接着做').length, 0, 'not shown before delivery');
  if (!locked) {
    const marker = '[heya-delivery:v1:abcdefabcdefabcdefabcdefabcdefab]';
    f.store.beginAgentDelivery(['discord:retry'], { marker, protocol: 1, logical: `task:${task.id}`, batchId: 'task-continued', sessionRow: f.session.id, startGen: f.session.startGen }, 31_234);
    f.event('UserPromptSubmit', { prompt: `${CONTINUE_PROMPT}\n${marker}`, prompt_id: 'task-continued' }); f.run();
  }
  const lines = taskTimeline(f.store, task.id).filter(r => r.text === '网络断了一下，已自动接着做');
  assert.equal(lines.length, locked ? 0 : 1);
});

test('ingest: auto continuation excludes handoff turns', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.store.prepare('UPDATE agent_requests SET destination=? WHERE requestId=?').run(HANDOFF_OUTLET, 'discord:retry');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  assert.equal(continuation(f.store, [f.store.agentRequest('discord:retry')!]), undefined);
  assert.equal(f.rows().length, 0);
});


test('ingest: auto continuation preserves nontransient fallback after a transient failure', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  f.advance(30_000); submitContinuation(f, 1);
  f.event('StopFailure', { prompt_id: 'continued-1', error: 'authentication_failed' });
  ingestSpool(f.home, f.store, { ...f.deps, claude: { account: () => true, fallback: () => ({ seat: 'codex', kind: 'codex', model: null, effort: null, label: '备用', metered: false }) } });
  // A message continued after an error may have acted in the turns before: the backup takes
  // the session but does not answer it again; the owner is asked (main-takeover.ts).
  assert.deepEqual(f.statuses(['discord:retry']), ['uncertain']);
  assert.equal(continuation(f.store, [f.store.agentRequest('discord:retry')!]), undefined, 'existing fallback must get its normal task prompt');
  assert.equal(f.store.agentSession(f.session.id)?.pendingAction, 'fallback');
});

test('ingest: auto continuation refuses a changed conversation on the same session row', t => {
  const f = fixture(t); f.typed(['discord:retry']); confirm(f, 'p1');
  f.event('StopFailure', { prompt_id: 'p1', error: 'server_error' }); f.run();
  f.store.updateAgentSessionIds(f.session.id, { sessionId: 'different-context' });
  const batch = f.store.queuedAgentRequests('main');
  const deps = { store: f.store, now: () => 31_234, home: f.home } as AgentRouterDeps;
  assert.equal(continueBatch(deps, 'main', batch, () => {}), undefined);
  assert.deepEqual(f.statuses(['discord:retry']), ['uncertain']);
  assert.equal(f.rows().length, 1);
});

test('v3: task stop leaves a visible cancellation in its timeline', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '续接', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '做事', 100);
  const id = `task:${task.id}:1`;
  const session = f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'task', cwd: f.home, tokenHash: 'b'.repeat(64) });
  f.store.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(id);
  f.store.reportAgentTask('previous-report', [], task.id, '之前的正式回报', 'answered', 90, 'report');
  queueContinuation(f.store, session, [f.store.agentRequest(id)!], 'p1', 'failure', 100, 'task-session');
  const mainBefore = f.store.prepare("SELECT * FROM agent_requests WHERE logical='main'").all();
  const reportBefore = f.store.latestAppTaskReport(task.id);
  const router = new AgentRouter({ store: f.store, now: () => 1234, herdr: {} } as AgentRouterDeps);
  await (router as unknown as { stopTurn(logical: string, reply: (s: string) => void, hold: boolean): Promise<void> }).stopTurn(`task:${task.id}`, () => {}, true);
  assert.deepEqual(f.store.prepare("SELECT * FROM agent_requests WHERE logical='main'").all(), mainBefore, 'stop queues no main request');
  assert.deepEqual(f.store.latestAppTaskReport(task.id), reportBefore, 'stop preserves latest report');
  assert.equal(f.store.agentRequest(id)!.status, 'interrupted');
  assert.equal(taskTimeline(f.store, task.id).filter(r => /已取消自动接着做/.test(String(r.text))).length, 1);
  await (router as unknown as { stopTurn(logical: string, reply: (s: string) => void, hold: boolean): Promise<void> }).stopTurn(`task:${task.id}`, () => {}, true);
  assert.equal(taskTimeline(f.store, task.id).filter(r => /已取消自动接着做/.test(String(r.text))).length, 1, 'repeat stop adds no duplicate');
  assert.deepEqual(f.store.prepare("SELECT * FROM agent_requests WHERE logical='main'").all(), mainBefore);
  assert.equal(f.store.latestAppTaskReport(task.id), reportBefore);
});

// review: only a turn truly answered ends its seat's 「上次使用时发现」: an interrupted one, or the late reply to one,
// does not (the context-use bookkeeping of every Stop is apart from it).
test('ingest: an interrupted turn leaves the seat\'s last fault; an answered one ends it', t => {
  const f = fixture(t);
  f.store.db.prepare("UPDATE agent_sessions SET seat='sub' WHERE id=?").run(f.session.id);
  f.store.metadata('seat-fault:sub', { kind: 'auth', at: 100 });
  f.typed(['discord:one']); confirm(f, 'p1');
  f.store.interruptAgentTurn({ requestId: 'app:new', logical: 'main', destination: 'app', replyTo: 'main', content: '停止' }, 'batch-discord:one', 1000);
  f.event('Stop', { prompt_id: 'p1', last_assistant_message: 'cut short' }); f.run();
  assert.equal(f.store.agentRequest('discord:one')?.status, 'interrupted');
  assert.deepEqual([...seatFaults(f.store, 2000)], [['sub', { kind: 'auth', at: 100 }]], 'interrupted: kept');
  assert.equal(seatAnswers(f.store, 2000).size, 0);
  f.typed(['discord:two']); confirm(f, 'p2');
  f.event('Stop', { prompt_id: 'p2', last_assistant_message: 'done' }); f.run();
  assert.equal(f.store.agentRequest('discord:two')?.status, 'answered');
  assert.equal(seatFaults(f.store, 2000).size, 0, 'answered: over');
  assert.deepEqual([...seatAnswers(f.store, 2000)], [['sub', 1234]]);
});

const FLAGGED_MESSAGE = "Claude Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations.";

for (const scenario of ['fallback', 'failure', 'recovered-failure', 'uncategorized-synthetic-error', 'uncategorized-cyber-error'] as const) {
  test(`Claude safeguard refusal stops the Heya task and queues one App alert (${scenario})`, async t => {
    const f = fixture(t);
    f.store.setEventOutlets({ ownerUserId: 'owner', alertOutlet: 'app' });
    const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', 20);
    const logical = `task:${task.id}`, requestId = 'app:cyber-turn';
    f.store.abandonAgentRequests(logical, 21);
    f.typed([requestId]); confirm(f, 'cyber-turn');
    f.store.prepare('UPDATE agent_sessions SET logical=? WHERE id=?').run(logical, f.session.id);
    f.store.prepare('UPDATE agent_requests SET logical=? WHERE requestId=?').run(logical, requestId);
    assert.equal(f.store.sendAgentTask(task.id, '排队中的旧补话', 999), true);
    const path = join(f.home, 'claude.jsonl');
    const secret = 'fake-cyber-explanation-secret-2a39e';
    rememberSecret(secret);
    const explanation = `说明 ${secret} ${'长'.repeat(550)}`;
    // Allowlisted fields from a real Claude Code fallback record. Text and model names are replaced.
    const switched = { type: 'system', subtype: 'model_refusal_fallback', scope: 'session',
      originalModel: 'claude-original', fallbackModel: 'claude-fallback',
      apiRefusalCategory: 'cyber', apiRefusalExplanation: explanation };
    const direct = { type: 'assistant', isApiErrorMessage: true, apiRefusalCategory: 'cyber', timestamp: new Date(30).toISOString(),
      message: { model: '<synthetic>', stop_reason: null, content: [{ type: 'text', text: 'Cyber safeguards flagged' }] } };
    const uncategorized = scenario === 'uncategorized-synthetic-error';
    const syntheticText = uncategorized ? FLAGGED_MESSAGE : 'Cyber safeguards flagged';
    const synthetic = { type: 'assistant', timestamp: new Date(30).toISOString(),
      message: { model: '<synthetic>', stop_reason: null, content: [{ type: 'text', text: syntheticText }] } };
    const end = { type: 'assistant', timestamp: new Date(30).toISOString(),
      message: { model: 'claude-fallback', stop_reason: 'end_turn', content: [{ type: 'text', text: '备用模型已回复' }] } };
    writeFileSync(path, [{ type: 'user', promptId: 'cyber-turn', message: { content: '开始' } },
      ...(scenario === 'fallback' ? [switched, end] : [(uncategorized || scenario === 'uncategorized-cyber-error') ? synthetic : direct])].map(row => JSON.stringify(row)).join('\n') + '\n');
    assert.equal(taskSafeguard(f.store.db, task.id), undefined, 'a fallback can finish this turn, with no follow-on turn');
    if (scenario === 'fallback') f.event('Stop', { prompt_id: 'cyber-turn', transcript_path: path, last_assistant_message: '备用模型已回复' });
    else if (scenario === 'failure') f.event('StopFailure', { prompt_id: 'cyber-turn', error: 'server_error',
      last_assistant_message: 'Cyber safeguards flagged', apiRefusalCategory: 'cyber', apiRefusalExplanation: explanation });
    else f.event('Notification', { prompt_id: 'cyber-turn', notification_type: 'idle_prompt', transcript_path: path });
    f.run();
    const saved = taskSafeguard(f.store.db, task.id);
    assert.ok(saved);
    if (uncategorized || scenario === 'uncategorized-cyber-error') assert.equal(saved.explanation, syntheticText);
    else if (scenario !== 'recovered-failure') {
      assert.match(saved.explanation, /^说明 /);
      assert.equal(Array.from(saved.explanation).length, 500);
    }
    assert.ok(!saved.explanation.includes(secret));
    const persisted = new DatabaseSync(join(f.home, 'heya.db'), { readOnly: true });
    try { assert.deepEqual(taskSafeguard(persisted, task.id), saved); } finally { persisted.close(); }
    assert.equal(f.store.agentTask(task.id)?.status, 'idle');
    assert.equal(f.store.currentAgentSession(logical)?.pendingAction, 'new');
    assert.equal(f.store.agentRequest(requestId)?.status, 'uncertain');
    assert.deepEqual(f.store.queuedAgentRequests(logical), []);
    const ref = f.store.latestAppTaskReport(task.id)!;
    const report = f.store.agentRequest(ref)!.content;
    assert.match(report, new RegExp(`任务 #${task.id} .*已停住`));
    assert.match(report, uncategorized ? /被 Anthropic 安全机制拦下/ : /被 Anthropic 网络安全机制拦下/);
    assert.match(report, /换模型或另派座位/);
    assert.ok(!report.includes(secret));
    const alertKey = `local-alert:task-safeguard-${task.id}:%`;
    const alerts = () => f.store.prepare('SELECT toUser,content FROM outbox WHERE sourceReplyId LIKE ?').all(alertKey);
    assert.equal(alerts().length, 1, 'local stop queues one alert');
    assert.equal(alerts()[0]?.toUser, 'app');
    assert.ok(f.store.prepare('SELECT 1 FROM conversation_events WHERE key LIKE ? AND outlet=?').get(`out:${alertKey}`, 'app'));
    const alert = String(alerts()[0]?.content);
    assert.match(alert, new RegExp(`任务 #${task.id}`));
    assert.match(alert, /「任务」/);
    assert.match(alert, /做的事可能有问题/);
    assert.ok(alert.includes(saved.explanation));
    assert.doesNotMatch(alert, /换个说法|申请放行/);
    assert.ok(!alert.includes(secret));
    assert.equal(stopForSafeguard(f.store, logical, 'test:duplicate-local-refusal', [], saved, 1300), false);
    assert.equal(alerts().length, 1);
    const visible = taskTimeline(f.store, task.id).find(row => row.id === `report:${ref}` || String(row.text).includes('已停住'));
    assert.match(String(visible?.text), /已停住/);
    assert.doesNotMatch(String(visible?.text), /换个说法/);
    assert.match(String(visible?.text), /Anthropic 拦截说明/);
    const current = f.store.agentTask(task.id)!;
    const shown = taskPresentation(f.store, current, 1234);
    assert.match(shown.destinationItem ?? '', /做的事可能有问题/);
    assert.equal(columnOf(f.store, current, shown, false, new Set(), 1234).column, 'you');
    resetLangForTest('en');
    try {
      const translated = taskPresentation(f.store, current, 1234);
      assert.match(translated.stuck ?? '', uncategorized ? /Anthropic’s safeguards/ : /Anthropic’s cybersecurity safeguards/);
      assert.match(translated.destinationItem ?? '', /What the task is doing may be a problem/);
    } finally { resetLangForTest(); }

    const sender = generateAgentToken();
    f.store.createAgentSession({ logical: 'main', kind: 'claude', cwd: f.home, agentName: 'main', tokenHash: hashAgentToken(sender) });
    const hook = new AgentHookServer({ store: f.store, seatRoles: { write: [], review: [], draft: [] }, ownerUserId: 'owner', guard: buildGuard({}, [], 1000),
      now: () => 1300, log() {}, destination: () => 'app', tasks: { defaultCwd: f.home, kinds: ['claude'], poke() {} } });
    const reply = await hook.handle({ v: 1, op: 'task', token: sender, payload: { action: 'send', id: task.id, text: '继续' } }, new AbortController().signal);
    assert.equal(reply.error, 'task-safeguarded');
    assert.match(String(reply.note), /交用户决定/);
    assert.equal(taskSend(f.store, task.id + 1, { id: task.id }, undefined, 1300, () => assert.fail('relay called')).error, 'task-safeguarded');
    assert.equal(f.store.sendAgentTask(task.id, '自动重试', 1300), false);
    const request = f.store.agentRequest(requestId)!;
    assert.equal(queueContinuation(f.store, f.store.currentAgentSession(logical)!, [request], 'cyber-turn', 'retry', 1300, 'session-1'), false);
    const deps = { store: f.store, now: () => 1300, home: f.home } as AgentRouterDeps;
    assert.equal(continueBatch(deps, logical, [request], () => assert.fail('retry scheduled')), undefined);
    const rejected = await reopenTask(f.store, f.home, task.id, undefined, new Set(), 1301);
    assert.ok('error' in rejected && rejected.error === 'task-state');
    const owner = { taskId: task.id, deviceId: 'owner', requestId: 'app:resume', text: '我看过了，请继续' };
    assert.deepEqual(acceptOwnerTaskMessage(f.store, { ...owner, source: 'action' }, 1302), { error: 'task-safeguarded' });
    if (scenario === 'fallback') {
      const ended: number[] = [];
      const router = new AgentRouter({ ...deps, sessions: { async end(session: typeof f.session) {
        ended.push(session.id);
        f.store.setAgentSessionStatus(session.id, 'ended', 1302);
      } } } as AgentRouterDeps);
      await (router as unknown as { dispatchTask(id: number): Promise<void> }).dispatchTask(task.id);
      assert.deepEqual(ended, [f.session.id], 'the switched session is ended before another turn');
      assert.deepEqual(await reopenTask(f.store, f.home, task.id, undefined, new Set(), 1303, true), { status: 'idle' });
      assert.equal(f.store.sendAgentTask(task.id, '确认后再补话', 1304), true);
    } else {
      assert.equal('error' in acceptOwnerTaskMessage(f.store, { ...owner, source: 'composer' }, 1303), false);
      assert.equal(f.store.agentRequest(owner.requestId)?.status, 'queued');
    }
    assert.equal(taskSafeguard(f.store.db, task.id), undefined);
    assert.equal(f.store.dispatchableAgentRequests(logical).length, 1);
    assert.notEqual(taskPresentation(f.store, f.store.agentTask(task.id)!, 1305).displayState, 'error');
    f.event('SessionStart', { source: 'resume', session_id: 'session-1' });
    f.run();
    assert.equal(f.store.agentSession(f.session.id)?.sessionId, null);
    f.store.setAgentSessionStatus(f.session.id, 'ended', 1306);
    f.store.setAgentTaskStatus(task.id, 'closed', 1307);
    const again = await reopenTask(f.store, f.home, task.id, undefined, new Set(), 1308, true);
    assert.ok('resumed' in again && again.resumed === false);
    assert.equal(f.store.currentAgentSession(logical), undefined);

  });
}

for (const scenario of ['quoted-stop', 'quoted-failure', 'unstored', 'unstored-failure'] as const) {
  test(`normal turn settlement after ${scenario}`, t => {
    const f = fixture(t);
    const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', 20);
    const logical = `task:${task.id}`, requestId = 'app:turn';
    f.store.abandonAgentRequests(logical, 21);
    f.typed([requestId]); confirm(f, 'turn');
    f.store.prepare('UPDATE agent_sessions SET logical=? WHERE id=?').run(logical, f.session.id);
    f.store.prepare('UPDATE agent_requests SET logical=? WHERE requestId=?').run(logical, requestId);
    const original = f.store.reportAgentTask.bind(f.store);
    let rejected = 0;
    const unstored = scenario.startsWith('unstored');
    f.store.reportAgentTask = (...args) => {
      if (unstored && taskSafeguard(f.store.db, task.id)) { rejected++; return false; }
      return original(...args);
    };
    const failure = scenario.endsWith('failure');
    f.event(failure ? 'StopFailure' : 'Stop', { prompt_id: 'turn', last_assistant_message: 'Cyber safeguards flagged 是报错用语。',
      ...(failure ? { error: unstored ? 'server_error' : 'rate_limit' } : {}),
      ...(unstored ? { apiRefusalCategory: 'cyber', apiRefusalExplanation: '说明' } : {}) });
    f.run();
    assert.equal(rejected, unstored ? 1 : 0);
    assert.equal(taskSafeguard(f.store.db, task.id), undefined);
    assert.notEqual(f.store.agentRequest(requestId)?.status, 'sent');
    assert.doesNotMatch(f.logs.at(-1)!, /safeguard-stopped|auto-continue|fallback/);
    if (failure) {
      const shown = taskPresentation(f.store, f.store.agentTask(task.id)!, 1305);
      assert.doesNotMatch(shown.stuck ?? '', /已停住|网络安全/);
    }
  });
}

test('英文提醒使用配置称呼，告警限流仍会停住另一项任务', t => {
  const f = fixture(t);
  f.store.setEventOutlets({ ownerUserId: 'owner', alertOutlet: 'app' });
  configurePersonal({ callName: 'Captain' }, f.home);
  resetLangForTest('en');
  t.after(() => { configurePersonal(); resetLangForTest(); });
  const args = { title: 'Check the task', cwd: f.home, kind: 'claude' as const, model: null, effort: null, outlet: 'app' };
  const first = f.store.createAgentTask(args, () => 'Start', 20);
  assert.equal(stopForSafeguard(f.store, `task:${first.id}`, 'test:first-refusal', [], { explanation: 'Example refusal' }, 21), true);
  const alert = f.store.prepare('SELECT content FROM outbox WHERE sourceReplyId LIKE ?').get(`local-alert:task-safeguard-${first.id}:%`);
  assert.match(String(alert?.content), /Captain,[\s\S]*What the task is doing may be a problem[\s\S]*Example refusal/);
  assert.doesNotMatch(String(alert?.content), /rephras|request approval/i);
  for (let i = 1; i < HOURLY_MAX; i++) {
    assert.equal(enqueueLocalAlert(f.store, { key: `test-alert-${i}`, title: 'Title', body: 'Body', outlet: 'app' }, 22).status, 'queued');
  }
  const log = t.mock.method(console, 'error', () => {});
  const next = f.store.createAgentTask(args, () => 'Start', 23);
  assert.equal(stopForSafeguard(f.store, `task:${next.id}`, 'test:next-refusal', [], { explanation: 'Example refusal' }, 24), true);
  assert.equal(taskSafeguard(f.store.db, next.id)?.source, 'test:next-refusal');
  assert.equal(f.store.agentTask(next.id)?.status, 'idle');
  assert.equal(f.store.prepare('SELECT 1 FROM outbox WHERE sourceReplyId LIKE ?').get(`local-alert:task-safeguard-${next.id}:%`), undefined);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [[`agent: task-safeguard-${next.id} alert rate-limited`]]);
});

test('子任务的拦截通知要求父任务交用户决定，称呼取配置', t => {
  const f = fixture(t);
  configurePersonal({ callName: '队长' }, f.home);
  t.after(() => configurePersonal());
  const args = { title: '任务', cwd: f.home, kind: 'claude' as const, model: null, effort: null, outlet: 'app' };
  const parent = f.store.createAgentTask(args, () => '父任务', 20);
  const child = f.store.createAgentTask({ ...args, parent: parent.id }, () => '子任务', 21);
  assert.equal(stopForSafeguard(f.store, `task:${child.id}`, 'test:child-refusal', [], { explanation: '说明' }, 22), true);
  const notice = f.store.queuedAgentRequests(`task:${parent.id}`).at(-1)!.content;
  assert.match(notice, /交队长决定/);
  assert.match(notice, /不要补话、接手执行、换模型或另派座位/);
  assert.match(notice, /在你自己的回报里请队长决定下一步/);
  assert.doesNotMatch(notice, /heya task send/);
  assert.doesNotMatch(JSON.stringify(taskTimeline(f.store, child.id)), /交队长决定/);
});

for (const source of ['assistant reply', 'tool result'] as const) {
  test(`safeguards flagged in ${source} leaves the task unsafeguarded`, t => {
    const f = fixture(t);
    const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', 20);
    const logical = `task:${task.id}`, requestId = 'app:quoted-refusal';
    f.store.abandonAgentRequests(logical, 21);
    f.typed([requestId]); confirm(f, 'quoted-refusal');
    f.store.prepare('UPDATE agent_sessions SET logical=? WHERE id=?').run(logical, f.session.id);
    f.store.prepare('UPDATE agent_requests SET logical=? WHERE requestId=?').run(logical, requestId);
    const path = join(f.home, 'claude.jsonl');
    const toolUse = { type: 'assistant', message: { model: 'claude', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/fixture.txt' } }] } };
    const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: FLAGGED_MESSAGE }] } };
    const reply = source === 'assistant reply' ? FLAGGED_MESSAGE : '处理完成';
    writeFileSync(path, [
      { type: 'user', promptId: 'quoted-refusal', message: { content: '开始' } },
      ...(source === 'tool result' ? [toolUse, toolResult] : []),
      { type: 'assistant', message: { model: 'claude', stop_reason: 'end_turn', content: [{ type: 'text', text: reply }] } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    f.event('Stop', { prompt_id: 'quoted-refusal', transcript_path: path, last_assistant_message: reply });
    f.run();
    assert.equal(taskSafeguard(f.store.db, task.id), undefined);
    assert.equal(f.store.agentRequest(requestId)?.status, 'answered');
    assert.equal(f.store.sendAgentTask(task.id, '后续消息', 1300), true);
  });
}
