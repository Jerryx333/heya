import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, counts, readPragmas } from '../src/store/index.ts';

const reply = { to: '111', content: 'reply', replyTo: 'm1', chunk: 0, chunks: 1 };

test('store: outbox transitions, retry timing and idempotent writes survive reopen', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-'));
  let store = new Store(join(home, 'heya.db'));
  try {
    assert.deepEqual(readPragmas(store.db), { synchronous: 'FULL', journalMode: 'wal' });
    store.enqueue('assistant:1', reply);
    store.enqueue('assistant:1', { ...reply, content: 'duplicate' });
    assert.deepEqual(counts(store.db), { pending: 1, sent: 0, unknown: 0, failed: 0 });
    const row = store.due(0)[0];
    assert.equal(row.content, 'reply');
    store.update(row.id, 'pending', 1, 100);
    assert.deepEqual(store.due(99), []);
    assert.equal(store.due(100)[0].attempts, 1);
    store.update(row.id, 'sent', 2);
    store.enqueue('assistant:2', { ...reply, replyTo: 'm2' });
    store.update(store.due(100)[0].id, 'unknown', 1);
    store.enqueue('assistant:3', { ...reply, to: '222', replyTo: 'm3' });
    store.update(store.due(100)[0].id, 'failed', 8);
    store.close();
    store = new Store(join(home, 'heya.db'));
    store.enqueue('assistant:1', reply);
    assert.deepEqual(counts(store.db), { pending: 0, sent: 1, unknown: 1, failed: 1 });
    assert.deepEqual(store.due(1000), []);
    assert.throws(() => store.update(row.id, 'invalid', 0), /CHECK constraint/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('store: accepted request IDs persist independently of inbox offsets', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-'));
  let store = new Store(join(home, 'heya.db'));
  try {
    assert.equal(store.hasRequest('discord:m1'), false);
    store.recordRequest('discord:m1');
    store.recordRequest('discord:m1');
    store.setOffset('inbox', 42);
    store.close();
    store = new Store(join(home, 'heya.db'));
    assert.equal(store.hasRequest('discord:m1'), true);
    assert.equal(store.hasRequest('discord:m2'), false);
    assert.equal(store.offset('inbox'), 42);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM accepted_requests').get()!.n, 1);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('G6 database insertion failure rolls back all chunks and retry preserves original content', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const content = 'original'.repeat(600);
  store.db.exec("CREATE TRIGGER reject_chunk BEFORE INSERT ON outbox WHEN NEW.chunk=1 BEGIN SELECT RAISE(ABORT, 'temporary storage failure'); END");
  assert.throws(() => store.enqueue('original', { ...reply, content }), /temporary storage failure/);
  assert.deepEqual(store.list(), []);
  assert.equal(store.readMetadata('lastError'), undefined);
  store.db.exec('DROP TRIGGER reject_chunk');
  store.enqueue('original', { ...reply, content });
  store.enqueue('original', { ...reply, content });
  assert.equal(store.list().map(row => row.content).join(''), content);
  assert.ok(store.list().every(row => row.status === 'pending'));
});

test('G6 content failure retains sanitized original and sends a separate durable notification once', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const { deliver } = await import('../src/outbox/index.ts');
  const { rememberSecret } = await import('../src/security/redact.ts');
  const secret = 'fake-content-secret-37ac';
  rememberSecret(secret);
  const bad = { ...reply, content: 'x'.repeat(2100) + secret };
  const mock = t.mock.method(Intl.Segmenter.prototype, 'segment', () => { throw new Error(`invalid content ${secret}`); });
  store.enqueue('bad', bad);
  mock.mock.restore();
  store.enqueue('bad', bad);
  store.enqueue('next', { ...reply, replyTo: 'm2' });
  const rows = store.list();
  assert.equal(rows.length, 3);
  assert.equal(rows[0].status, 'failed');
  assert.equal(rows[0].content, 'x'.repeat(2100) + '***');
  assert.match(rows[0].lastError!, /invalid content/);
  assert.equal(rows[1].status, 'pending');
  const reopened = new Store(join(home, 'heya.db'));
  const sent: string[] = [];
  try {
    const channel = { async send(msg: typeof reply) { sent.push(msg.content); }, async receive() {}, stop() {} };
    for (let i = 0; i < 3; i++) await deliver(reopened, channel, 100, 0);
    assert.deepEqual(sent, ['这条回复无法发送（内容格式异常），已记录', 'reply']);
    assert.equal(reopened.list()[0].status, 'failed');
    assert.ok(!JSON.stringify([reopened.list(), reopened.readMetadata('lastError'), sent]).includes(secret));
  } finally { reopened.close(); }
});

test('store: default statements reuse SQL, bound dynamic variants, and clear before close', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-cache-'));
  const store = new Store(join(home, 'heya.db'));
  // Inspect the internal cache without exposing statements as a Store API.
  const cache = store as unknown as {
    prepare(sql: string): import('node:sqlite').StatementSync;
    statements: Map<string, import('node:sqlite').StatementSync>;
  };
  let closed = false;
  t.after(() => { if (!closed) store.close(); rmSync(home, { recursive: true, force: true }); });
  const sql = 'SELECT offset FROM inbox_offsets WHERE path=?';
  store.setOffset('inbox', 42);
  const statement = cache.prepare(sql);
  assert.equal(cache.prepare(sql), statement);
  assert.equal(store.offset('inbox'), 42);
  assert.equal(cache.statements.get(sql), statement);
  // The production dynamic-IN pattern, with more shapes than the cache bound.
  for (let n = 1; n <= 600; n++) {
    const dynamic = `SELECT 1 WHERE 1 IN (${Array(n).fill('?').join(',')})`;
    assert.equal(cache.prepare(dynamic).get(...Array(n).fill(1))!['1'], 1);
    assert.ok(cache.statements.size <= 512);
  }
  assert.notEqual(cache.prepare(sql), statement, 'evicted statements compile afresh');
  const close = store.db.close.bind(store.db);
  t.mock.method(store.db, 'close', () => { assert.equal(cache.statements.size, 0); close(); });
  store.close(); closed = true;
  assert.throws(() => store.offset('inbox'), /closed|not open/i);
  assert.throws(() => statement.get('inbox'), /finalized|closed|not open/i);
  assert.equal(cache.statements.size, 0);
  const reopened = new Store(join(home, 'heya.db'));
  try { assert.equal(reopened.offset('inbox'), 42); } finally { reopened.close(); }
});

test('store: cached streaming statements reset after early return and nested task lookup', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-iterate-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = store.createAgentTask({ title: 'task', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'start', 1);
  store.enqueueAgentRequest({ requestId: 'report', logical: 'main', destination: 'app', replyTo: `task:${task.id}`, content: 'done', provenance: { kind: 'task', task: task.id, event: 'report' } }, 2);
  for (let i = 0; i < 3; i++) {
    assert.equal(store.latestAppTaskReport(task.id), 'report');
    assert.deepEqual(store.appDigestReports(0, 3), ['task']);
  }
});

test('store: an older database gains the agent_requests indexes the 500ms task push reads through', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-index-'));
  const path = join(home, 'heya.db');
  try {
    let store = new Store(path);
    store.db.exec('DROP INDEX agent_requests_reply; DROP INDEX agent_requests_status');
    store.close();
    store = new Store(path);
    try {
      const plan = (sql: string, ...args: string[]) => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(row => String(row.detail)).join('\n');
      assert.match(plan("SELECT * FROM agent_requests WHERE logical='main' AND replyTo=? ORDER BY createdAt DESC,rowid DESC", 'task:1'), /USING INDEX agent_requests_reply/);
      assert.match(plan("SELECT * FROM agent_requests WHERE logical=? AND status='queued' ORDER BY rowid", 'task:1'), /USING INDEX agent_requests_(status|reply)/);
    } finally { store.close(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('store: due outbox rows and edits are found through their pending-only indexes, not by walking every sent row', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-due-'));
  const path = join(home, 'heya.db');
  try {
    let store = new Store(path);
    store.db.exec('DROP INDEX outbox_due; DROP INDEX outbox_edits_due');
    store.close();
    store = new Store(path);
    try {
      const statements: string[] = [];
      const prepare = store.db.prepare.bind(store.db);
      store.db.prepare = ((sql: string) => { statements.push(sql); return prepare(sql); }) as typeof store.db.prepare;
      store.due(0); store.dueEdits(0);
      store.db.prepare = prepare;
      const plan = (sql: string) => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(0).map(row => String(row.detail)).join('\n');
      assert.match(plan(statements.find(sql => sql.includes('FROM outbox a'))!), /SEARCH a USING INDEX outbox_due/);
      assert.match(plan(statements.find(sql => sql.includes('FROM outbox_edits e'))!), /SEARCH e USING INDEX outbox_edits_due/);
    } finally { store.close(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('store: the change token moves with this connection\'s writes and another connection\'s commits only', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-store-token-'));
  const path = join(home, 'heya.db');
  const store = new Store(path), other = new Store(path);
  try {
    const first = store.changeToken();
    store.due(0); store.list();
    assert.equal(store.changeToken(), first);
    store.enqueue('assistant:1', reply);
    const written = store.changeToken();
    assert.notEqual(written, first);
    assert.equal(store.changeToken(), written);
    other.enqueue('assistant:2', { ...reply, replyTo: 'm2' });
    assert.notEqual(store.changeToken(), written);
  } finally { other.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});
