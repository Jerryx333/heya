import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Store, type AgentRequestStatus } from '../src/store/index.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { rememberSecret } from '../src/security/redact.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-agent-store-'));
  const path = join(home, 'heya.db');
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  let store = new Store(path);
  t.after(() => {
    store.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return { home, path, get store() { return store; },
    reopen(options?: { owner?: boolean }) { store.close(); store = new Store(path, options); return store; } };
}
function session(store: Store, logical = 'main', agentName = 'heya-main') {
  return store.createAgentSession({ logical, kind: 'claude', model: 'opus', agentName, cwd: '/tmp/agent',
    tokenHash: hashAgentToken(generateAgentToken()) }, 10);
}
const request = (id: string, logical = 'main') => ({ requestId: `discord:${id}`, logical, destination: 'channel:123', replyTo: id, content: `original ${id}\n` });
const notice = { to: 'channel:123', content: 'uncertain notice', replyTo: 'agent-notice:uncertain:batch', chunk: 0, chunks: 1 };

test('markAgentRequestsUncertain: sending and sent change together with one persisted notice', t => {
  const f = fixture(t), store = f.store, row = session(store);
  for (const id of ['one', 'two']) store.enqueueAgentRequest(request(id), 10);
  const ids = ['discord:one', 'discord:two'];
  store.transitionAgentRequests(ids, 'sending', { batchId: 'batch', sessionRow: row.id }, 20);
  store.transitionAgentRequests(['discord:two'], 'sent', undefined, 30);
  const before = ids.map(id => store.agentRequest(id)!);
  const source = 'agent-notice:uncertain:batch';
  store.markAgentRequestsUncertain(ids, source, notice, 40);
  assert.deepEqual(ids.map(id => ({ ...store.agentRequest(id) })),
    before.map(row => ({ ...row, status: 'uncertain', uncertainReason: 'other', uncertainSource: source, updatedAt: 40 })));
  const replies = store.db.prepare('SELECT sourceReplyId,toUser,content,replyTo,createdAt FROM outbox').all();
  assert.deepEqual(replies.map(row => ({ ...row })), [{ sourceReplyId: source, toUser: notice.to,
    content: notice.content, replyTo: notice.replyTo, createdAt: 40 }]);
  const reopened = f.reopen();
  assert.ok(ids.every(id => reopened.agentRequest(id)?.status === 'uncertain'));
  assert.equal(reopened.hasReply(source), true);
});

for (const invalid of ['queued', 'answered', 'uncertain', 'missing', 'duplicate'] as const) {
  test(`markAgentRequestsUncertain: ${invalid} rejects the whole batch even for an existing source`, t => {
    const { store } = fixture(t), row = session(store);
    for (const id of ['one', 'two']) store.enqueueAgentRequest(request(id), 10);
    store.transitionAgentRequests(['discord:one', 'discord:two'], 'sending', { batchId: 'batch', sessionRow: row.id }, 20);
    if (!['missing', 'duplicate'].includes(invalid))
      store.db.prepare('UPDATE agent_requests SET status=? WHERE requestId=?').run(invalid, 'discord:two');
    const before = ['discord:one', 'discord:two'].map(id => store.agentRequest(id));
    const ids = ['discord:one', invalid === 'missing' ? 'missing' : invalid === 'duplicate' ? 'discord:one' : 'discord:two'];
    for (const existing of [false, true]) {
      if (existing) store.enqueue(notice.replyTo, notice);
      assert.throws(() => store.markAgentRequestsUncertain(ids, notice.replyTo, notice, 40),
        invalid === 'duplicate' ? /Duplicate agent request IDs/ : /Invalid agent request status transition/);
      assert.deepEqual(['discord:one', 'discord:two'].map(id => store.agentRequest(id)), before);
      assert.equal(store.list().length, existing ? 1 : 0);
    }
  });
}

for (const existing of ['outbox', 'tombstone', 'companion'] as const) {
  test(`markAgentRequestsUncertain: deduplicates a source already in ${existing} while updating all requests`, t => {
    const { store } = fixture(t), row = session(store);
    for (const id of ['one', 'two']) store.enqueueAgentRequest(request(id), 10);
    store.transitionAgentRequests(['discord:one', 'discord:two'], 'sending', { batchId: 'batch', sessionRow: row.id }, 20);
    const source = notice.replyTo;
    if (existing === 'outbox') store.enqueue(source, { ...notice, content: 'existing content' });
    else if (existing === 'tombstone') store.db.prepare('INSERT INTO reply_tombstones VALUES (?)').run(source);
    else store.db.prepare("INSERT INTO companion_requests(id,digest,content,createdAt,source) VALUES ('existing','','',0,?)").run(source);
    const before = store.list();
    // Deduplication must skip the writer, rather than rely on INSERT OR IGNORE.
    store.db.exec("CREATE TRIGGER reject_duplicate BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'unexpected write'); END");
    store.markAgentRequestsUncertain(['discord:one'], source, notice, 40);
    store.markAgentRequestsUncertain(['discord:two'], source, notice, 50);
    assert.equal(store.agentRequest('discord:one')?.status, 'uncertain');
    assert.equal(store.agentRequest('discord:two')?.status, 'uncertain');
    assert.equal(store.agentRequest('discord:two')?.updatedAt, 50);
    assert.deepEqual(store.list(), before);
  });
}

test('markAgentRequestsUncertain: a later outbox chunk failure rolls back statuses and earlier chunks', t => {
  const { store } = fixture(t), row = session(store);
  for (const id of ['one', 'two']) store.enqueueAgentRequest(request(id), 10);
  const ids = ['discord:one', 'discord:two'];
  store.transitionAgentRequests(ids, 'sending', { batchId: 'batch', sessionRow: row.id }, 20);
  store.transitionAgentRequests(['discord:two'], 'sent', undefined, 30);
  const before = ids.map(id => store.agentRequest(id));
  const longNotice = { ...notice, content: 'x'.repeat(2500) };
  store.db.exec("CREATE TRIGGER reject_chunk BEFORE INSERT ON outbox WHEN NEW.chunk=1 BEGIN SELECT RAISE(ABORT, 'chunk storage failure'); END");
  assert.throws(() => store.markAgentRequestsUncertain(ids, notice.replyTo, longNotice, 40), /chunk storage failure/);
  assert.deepEqual(ids.map(id => store.agentRequest(id)), before);
  assert.deepEqual(store.list(), []);
  assert.equal(store.hasReply(notice.replyTo), false);
  store.db.exec('DROP TRIGGER reject_chunk');
  store.markAgentRequestsUncertain(ids, notice.replyTo, longNotice, 50);
  assert.ok(ids.every(id => store.agentRequest(id)?.status === 'uncertain'));
  assert.equal(store.list().length, 2);
  assert.equal(store.db.prepare('SELECT count(DISTINCT sourceReplyId) AS n FROM outbox').get()!.n, 1);
});

test('markAgentRequestsUncertain: a request update failure rolls back earlier updates without a notice', t => {
  const { store } = fixture(t), row = session(store);
  for (const id of ['one', 'two']) store.enqueueAgentRequest(request(id), 10);
  const ids = ['discord:one', 'discord:two'];
  store.transitionAgentRequests(ids, 'sending', { batchId: 'batch', sessionRow: row.id }, 20);
  const before = ids.map(id => store.agentRequest(id));
  store.db.exec("CREATE TRIGGER reject_request BEFORE UPDATE ON agent_requests WHEN NEW.requestId='discord:two' BEGIN SELECT RAISE(ABORT, 'request storage failure'); END");
  assert.throws(() => store.markAgentRequestsUncertain(ids, notice.replyTo, notice, 40), /request storage failure/);
  assert.deepEqual(ids.map(id => store.agentRequest(id)), before);
  assert.deepEqual(store.list(), []);
});

test('agent sessions: token hashing, uniqueness, IDs, lifecycle and persistence', t => {
  const f = fixture(t), store = f.store;
  const token = generateAgentToken(), tokenHash = hashAgentToken(token);
  assert.equal(Buffer.from(token, 'hex').length, 32);
  assert.ok(token !== generateAgentToken());
  assert.equal(tokenHash, createHash('sha256').update(token).digest('hex'));
  assert.ok(tokenHash !== token);
  assert.match(tokenHash, /^[0-9a-f]{64}$/);
  const input = { logical: 'main', kind: 'claude', agentName: 'heya-main', cwd: f.home, tokenHash };
  const row = store.createAgentSession(input, 100);
  assert.equal(row.status, 'starting');
  assert.equal(row.createdAt, 100);
  assert.equal(row.endedAt, null);
  assert.equal(row.model, null);
  assert.equal(row.paneId, null);
  assert.equal(row.workspaceId, null);
  assert.equal(row.terminalId, null);
  assert.equal(row.sessionId, null);
  assert.equal(store.currentAgentSession('main')?.id, row.id);
  assert.equal(store.agentSessionByTokenHash(tokenHash)?.id, row.id);
  assert.equal(store.agentSessionByTokenHash('missing'), undefined);
  assert.equal(store.currentAgentSession('missing'), undefined);
  assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM agent_sessions').all()).includes(token));
  assert.throws(() => session(store, 'main', 'another'), /UNIQUE constraint/);
  store.updateAgentSessionIds(row.id, { paneId: '%1', workspaceId: 'w1', terminalId: 't1' });
  store.updateAgentSessionIds(row.id, { sessionId: 'claude-session' });
  store.setAgentSessionStatus(row.id, 'active', 110);
  assert.equal(store.currentAgentSession('main')?.paneId, '%1');
  assert.equal(store.currentAgentSession('main')?.workspaceId, 'w1');
  assert.equal(store.currentAgentSession('main')?.terminalId, 't1');
  store.updateAgentSessionIds(row.id, { workspaceId: 'w2' });
  store.updateAgentSessionIds(row.id, { terminalId: 't2' });
  assert.equal(store.currentAgentSession('main')?.workspaceId, 'w2');
  assert.equal(store.currentAgentSession('main')?.terminalId, 't2');
  assert.equal(store.currentAgentSession('main')?.paneId, '%1');
  assert.equal(store.currentAgentSession('main')?.sessionId, 'claude-session');
  assert.equal(store.currentAgentSession('main')?.status, 'active');
  assert.throws(() => session(store, 'main', 'another'), /UNIQUE constraint/);
  assert.throws(() => store.createAgentSession({ ...input, logical: 'other' }), /UNIQUE constraint/);
  assert.throws(() => store.createAgentSession({ ...input, logical: 'other', agentName: 'different' }), /UNIQUE constraint/);
  for (const agentName of ['', 'A', '1a', 'a/b', 'a'.repeat(33)]) {
    assert.throws(() => store.createAgentSession({ ...input, agentName }), /Invalid agent name/);
  }
  assert.throws(() => store.createAgentSession({ ...input, tokenHash: `plaintext:${token}` }), (error: Error) => {
    assert.ok(!String(error).includes(token));
    return error.message === 'Invalid agent token hash';
  });
  assert.throws(() => store.updateAgentSessionIds(999, { paneId: '%2' }), /not found/);
  assert.throws(() => store.setAgentSessionStatus(999, 'active'), /not found/);
  store.setAgentSessionStatus(row.id, 'ended', 120);
  store.setAgentSessionStatus(row.id, 'ended', 121);
  assert.equal(store.currentAgentSession('main'), undefined);
  assert.equal(store.agentSessionByTokenHash(tokenHash)?.endedAt, 120);
  const next = session(store, 'main', 'heya-next');
  const reopened = f.reopen();
  assert.equal(reopened.currentAgentSession('main')?.id, next.id);
  assert.equal(reopened.agentSessionByTokenHash(tokenHash)?.sessionId, 'claude-session');
  assert.equal(reopened.agentSessionByTokenHash(tokenHash)?.workspaceId, 'w2');
  assert.equal(reopened.agentSessionByTokenHash(tokenHash)?.terminalId, 't2');
  assert.equal(reopened.agentSessionByTokenHash(tokenHash)?.status, 'ended');
  assert.ok(!readFileSync(f.path).includes(Buffer.from(token)));
  assert.ok(!readFileSync(`${f.path}-wal`).includes(Buffer.from(token)));
});

test('agent requests: raw content, idempotent admission, queue order and in-flight batch survive reopen', t => {
  const f = fixture(t), store = f.store;
  const row = session(store);
  const SECRET = 'fake-agent-request-secret-89ac';
  rememberSecret(SECRET);
  store.enqueueAgentRequest({ ...request('z'), content: `  ${SECRET}\n原文\t` }, 20);
  const original = store.agentRequest('discord:z');
  assert.equal(original?.promptId, null);
  store.enqueueAgentRequest({ ...request('z', 'other'), content: 'duplicate', destination: 'different' }, 30);
  assert.deepEqual(store.agentRequest('discord:z'), original);
  assert.ok(store.agentRequest('discord:z')?.content === `  ${SECRET}\n原文\t`);
  store.enqueueAgentRequest(request('a'), 20);
  store.enqueueAgentRequest(request('b'), 10);
  store.enqueueAgentRequest(request('other', 'other'), 1);
  assert.deepEqual(store.queuedAgentRequests('main').map(r => r.requestId), ['discord:z', 'discord:a', 'discord:b']);
  assert.deepEqual(store.inFlightAgentRequests('main'), []);
  store.transitionAgentRequests(['discord:z', 'discord:a'], 'sending', { batchId: 'batch1', sessionRow: row.id }, 40);
  store.transitionAgentRequests(['discord:z'], 'sent', undefined, 50);
  store.db.prepare('UPDATE agent_requests SET promptId=? WHERE requestId=?').run('p1', 'discord:z');
  const batch = store.inFlightAgentRequests('main');
  assert.deepEqual(batch.map(r => [r.requestId, r.status, r.batchId, r.sessionRow]),
    [['discord:z', 'sent', 'batch1', row.id], ['discord:a', 'sending', 'batch1', row.id]]);
  assert.equal(batch[0].createdAt, 20);
  assert.equal(batch[0].updatedAt, 50);
  assert.throws(() => store.transitionAgentRequests(['discord:b'], 'sending', { batchId: 'batch2', sessionRow: row.id }), /in-flight batch/);
  assert.equal(store.agentRequest('discord:b')?.status, 'queued');
  store.enqueueAgentRequest({ ...request('z'), content: 'duplicate after send' }, 60);
  assert.equal(store.agentRequest('discord:z')?.status, 'sent');
  const reopened = f.reopen();
  assert.equal(reopened.agentRequest('discord:z')?.promptId, 'p1');
  assert.deepEqual(reopened.inFlightAgentRequests('main'), batch);
  assert.deepEqual(reopened.queuedAgentRequests('main').map(r => r.requestId), ['discord:b']);
  assert.ok(reopened.agentRequest('discord:z')?.content === `  ${SECRET}\n原文\t`);
});

test('agent requests: only the specified transitions are allowed; every failed batch rolls back', t => {
  const { store } = fixture(t);
  const row = session(store);
  const statuses: AgentRequestStatus[] = ['queued', 'sending', 'sent', 'answered', 'uncertain'];
  const allowed = new Set(['sending:queued', 'queued:sending', 'sending:sent', 'sending:uncertain', 'sent:answered', 'sent:uncertain']);
  let n = 0;
  for (const from of statuses) for (const to of statuses) {
    const id = `discord:${n++}`;
    store.enqueueAgentRequest({ ...request(id), requestId: id }, 10);
    store.db.prepare('UPDATE agent_requests SET status=?,batchId=?,sessionRow=? WHERE requestId=?').run(from, 'batch', row.id, id);
    const before = store.agentRequest(id);
    const transition = () => store.transitionAgentRequests([id], to, to === 'sending' ? { batchId: 'batch', sessionRow: row.id } : undefined, 20);
    if (allowed.has(`${from}:${to}`)) {
      transition();
      assert.equal(store.agentRequest(id)?.status, to);
      assert.equal(store.agentRequest(id)?.updatedAt, 20);
      assert.equal(store.agentRequest(id)?.batchId, to === 'queued' ? null : 'batch');
      assert.equal(store.agentRequest(id)?.sessionRow, to === 'queued' ? null : row.id);
    } else {
      assert.throws(transition, /Invalid agent request status transition/);
      assert.deepEqual(store.agentRequest(id), before);
    }
    store.db.prepare('DELETE FROM agent_requests WHERE requestId=?').run(id);
  }
  store.enqueueAgentRequest(request('first'), 10);
  store.enqueueAgentRequest(request('second'), 10);
  store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId='discord:second'").run();
  const before = store.agentRequest('discord:first');
  assert.throws(() => store.transitionAgentRequests(['discord:first', 'discord:second'], 'sending', { batchId: 'rollback', sessionRow: row.id }), /Invalid agent request/);
  assert.deepEqual(store.agentRequest('discord:first'), before);
  assert.throws(() => store.transitionAgentRequests(['discord:first', 'missing'], 'sending', { batchId: 'rollback', sessionRow: row.id }), /Invalid agent request/);
  assert.deepEqual(store.agentRequest('discord:first'), before);
  assert.throws(() => store.transitionAgentRequests(['discord:first'], 'sending'), /requires a batch/);
  const other = session(store, 'other', 'heya-other');
  assert.throws(() => store.transitionAgentRequests(['discord:first'], 'sending', { batchId: 'wrong', sessionRow: other.id }), /mismatch/);
  assert.deepEqual(store.agentRequest('discord:first'), before);
  store.db.prepare("UPDATE agent_requests SET status='sending' WHERE requestId IN ('discord:first','discord:second')").run();
  const sending = store.agentRequest('discord:first');
  store.db.exec("CREATE TRIGGER reject_second BEFORE UPDATE ON agent_requests WHEN NEW.requestId='discord:second' BEGIN SELECT RAISE(ABORT, 'storage failure'); END");
  assert.throws(() => store.transitionAgentRequests(['discord:first', 'discord:second'], 'sent'), /storage failure/);
  assert.deepEqual(store.agentRequest('discord:first'), sending);
});

test('agent tables: opening an old database adds tables without changing existing data', t => {
  const f = fixture(t);
  f.store.enqueue('old-reply', { to: '111', content: 'old content', replyTo: 'm', chunk: 0, chunks: 1 });
  f.store.recordDestination('discord:old', '111');
  f.store.db.exec('DROP TABLE agent_requests; DROP TABLE agent_prompt_enters; DROP TABLE agent_sessions; DROP TABLE agent_questions; DROP TABLE agent_handoffs; DROP TABLE agent_tasks; DROP TABLE agent_task_snapshots; DROP TABLE agent_interrupts; DROP TABLE agent_schedules; DROP TABLE agent_schedule_runs; DROP TABLE agent_transcript_archives; DROP TABLE agent_queue_holds; DROP TABLE agent_hook_deliveries; DROP TABLE agent_alerts; DROP TABLE agent_fallbacks; DROP TABLE agent_choice; DROP TABLE agent_delivery_receipts; DROP TABLE agent_delivery_requests; DROP TABLE agent_continues; DROP TABLE agent_continue_members; DROP TABLE agent_continue_ends; DROP TABLE agent_continue_sent; DROP TABLE agent_continue_cancelled; DROP TABLE agent_task_changes;');
  const old = new DatabaseSync(f.path);
  try { assert.equal(old.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'agent_%'").get()!.n, 0); }
  finally { old.close(); }
  const store = f.reopen();
  assert.equal(store.agentTaskSnapshot(1), undefined);
  assert.deepEqual(store.agentSchedules(), []);
  assert.deepEqual(store.agentScheduleRuns(), []);
  store.saveAgentTaskSnapshot({ taskId: 1, root: null, baseTree: null, failure: 'not-git', createdAt: 123 });
  assert.deepEqual({ ...store.agentTaskSnapshot(1) }, { taskId: 1, root: null, baseTree: null, failure: 'not-git', createdAt: 123 });
  assert.equal(store.list()[0].content, 'old content');
  assert.equal(store.destination('discord:old'), '111');
  const row = session(store);
  store.enqueueAgentRequest(request('new'));
  assert.equal(row.status, 'starting');
  assert.equal(store.queuedAgentRequests('main').length, 1);
  f.reopen();
  assert.equal(f.store.currentAgentSession('main')?.id, row.id);
});

test('opening a database drops the two tables nothing uses, once and safely', t => {
  const f = fixture(t);
  f.store.db.exec(`CREATE TABLE agent_resends (requestId TEXT PRIMARY KEY, sentAt INTEGER NOT NULL);
    INSERT INTO agent_resends VALUES ('old', 10);
    CREATE TABLE app_task_reviews (taskId INTEGER PRIMARY KEY, reviewedAt INTEGER NOT NULL);
    INSERT INTO app_task_reviews VALUES (1, 20);
    INSERT INTO metadata(key,value) VALUES ('kept','yes');`);
  const tables = (): number => Number(f.store.db.prepare(
    "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('agent_resends','app_task_reviews')").get()!.n);
  assert.equal(tables(), 2);
  // Since 4d2cbb3d (2026-11-17) only the daemon's own open (owner) retires tables: a CLI opening the
  // database must not drop what a still-running older daemon may read.
  f.reopen();
  assert.equal(tables(), 2, 'a non-owner open leaves them alone');
  f.reopen({ owner: true });
  assert.equal(tables(), 0, 'both unused tables are gone');
  assert.equal(f.store.db.prepare("SELECT value FROM metadata WHERE key='kept'").get()!.value, 'yes', 'nothing else changes');
  f.reopen({ owner: true });
  assert.equal(tables(), 0, 'opening again is harmless');
});

test('old agent_sessions gains nullable workspace/terminal columns without changing persisted rows', t => {
  const f = fixture(t);
  f.store.db.exec(`DROP TABLE agent_sessions;
    CREATE TABLE agent_sessions (
      id INTEGER PRIMARY KEY, logical TEXT NOT NULL, kind TEXT NOT NULL, model TEXT,
      agentName TEXT NOT NULL UNIQUE CHECK(length(agentName) BETWEEN 1 AND 32
        AND agentName GLOB '[a-z]*' AND agentName NOT GLOB '*[^a-z0-9_-]*'),
      paneId TEXT, sessionId TEXT, cwd TEXT NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE CHECK(length(tokenHash)=64 AND tokenHash NOT GLOB '*[^0-9a-f]*'),
      status TEXT NOT NULL CHECK(status IN ('starting','active','ended')),
      createdAt INTEGER NOT NULL, endedAt INTEGER);
    CREATE UNIQUE INDEX agent_sessions_current ON agent_sessions(logical) WHERE status!='ended';`);
  // A row as old code wrote it, before any of the newer columns existed.
  f.store.db.prepare(`INSERT INTO agent_sessions(logical,kind,model,agentName,paneId,sessionId,cwd,tokenHash,status,createdAt)
    VALUES ('main','claude',NULL,'heya-main-old','old-pane','old-session','/tmp',?,'starting',1000)`).run('a'.repeat(64));
  const before = f.store.currentAgentSession('main')!;
  const old = f.store.currentAgentSession('main')!;
  assert.ok(!f.store.db.prepare('PRAGMA table_info(agent_sessions)').all().some(row => ['workspaceId', 'terminalId', 'startGen'].includes(String(row.name))));
  const store = f.reopen();
  assert.deepEqual({ ...store.currentAgentSession('main') }, { ...old, seat: null, pendingSeat: null, workspaceId: null, terminalId: null, startGen: 0, effort: null, pendingAction: null, contextTokens: null, lastTurnAt: null, transcriptPath: null, background: null, promptAt: null, activePromptId: null, taskNotificationEndedAt: null, launchFingerprint: null });
  for (const name of ['workspaceId', 'terminalId']) {
    const column = store.db.prepare('PRAGMA table_info(agent_sessions)').all().find(row => row.name === name)!;
    assert.equal(column.type, 'TEXT');
    assert.equal(column.notnull, 0);
  }
  store.updateAgentSessionIds(before.id, { workspaceId: 'w1', terminalId: 't1' });
  assert.deepEqual({ ...f.reopen().currentAgentSession('main') }, { ...old, seat: null, pendingSeat: null, workspaceId: 'w1', terminalId: 't1', startGen: 0, effort: null, pendingAction: null, contextTokens: null, lastTurnAt: null, transcriptPath: null, background: null, promptAt: null, activePromptId: null, taskNotificationEndedAt: null, launchFingerprint: null });
});

test('rotating session tokens validates hashes, preserves identity and persists only hashes', t => {
  const f = fixture(t), store = f.store;
  const row = session(store), token = generateAgentToken(), tokenHash = hashAgentToken(token);
  for (const invalid of [token + 'x', '', 'A'.repeat(64), 'g'.repeat(64)]) {
    assert.throws(() => store.rotateAgentSessionToken(row.id, invalid), /Invalid agent token hash/);
    assert.deepEqual(store.currentAgentSession('main'), row);
  }
  assert.throws(() => store.rotateAgentSessionToken(999, tokenHash), /not found/);
  const other = session(store, 'other', 'heya-other');
  assert.throws(() => store.rotateAgentSessionToken(row.id, other.tokenHash), /UNIQUE constraint/);
  store.rotateAgentSessionToken(row.id, tokenHash);
  assert.equal(store.agentSessionByTokenHash(row.tokenHash), undefined);
  assert.deepEqual({ ...store.agentSessionByTokenHash(tokenHash) }, { ...row, tokenHash });
  assert.equal(f.reopen().currentAgentSession('main')?.tokenHash, tokenHash);
  for (const path of [f.path, `${f.path}-wal`]) assert.ok(!readFileSync(path).includes(Buffer.from(token)));
});

test('sending can return to the FIFO queue only with cleared batch/session metadata', t => {
  const { store } = fixture(t), row = session(store);
  for (const id of ['first', 'second']) store.enqueueAgentRequest(request(id), 10);
  store.transitionAgentRequests(['discord:first', 'discord:second'], 'sending', { batchId: 'attempt1', sessionRow: row.id }, 20);
  const before = store.agentRequest('discord:first');
  assert.throws(() => store.transitionAgentRequests(['discord:first'], 'queued', { batchId: 'invalid', sessionRow: row.id }), /only be assigned/);
  assert.deepEqual(store.agentRequest('discord:first'), before);
  store.transitionAgentRequests(['discord:first', 'discord:second'], 'queued', undefined, 30);
  assert.deepEqual(store.inFlightAgentRequests('main'), []);
  assert.deepEqual(store.queuedAgentRequests('main').map(r => [r.requestId, r.batchId, r.sessionRow, r.createdAt, r.updatedAt]),
    [['discord:first', null, null, 10, 30], ['discord:second', null, null, 10, 30]]);
  store.transitionAgentRequests(['discord:first', 'discord:second'], 'sending', { batchId: 'attempt2', sessionRow: row.id }, 40);
  store.transitionAgentRequests(['discord:second'], 'sent');
  const sending = store.agentRequest('discord:first');
  assert.throws(() => store.transitionAgentRequests(['discord:first', 'discord:second'], 'queued'), /Invalid agent request/);
  assert.deepEqual(store.agentRequest('discord:first'), sending);
});
