import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { Store, counts } from '../src/store/index.ts';
import { deliver, retryDelay } from '../src/outbox/index.ts';
import { status } from '../src/daemon/status.ts';
import { TransientSendError, UnknownSendError, type Channel, type OutboundMessage } from '../src/channels/types.ts';
import { rememberSecret } from '../src/security/redact.ts';

const message = { to: '111', content: 'reply', replyTo: 'm1', chunk: 0, chunks: 1 };
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-outbox-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store };
}
const channel = (send: (message: OutboundMessage) => Promise<void>): Channel => ({ send, async receive() {}, stop() {} });

test('outbox: exponential backoff has bounded deterministic jitter', () => {
  for (let attempt = 1; attempt <= 8; attempt++) {
    const base = 100 * 2 ** (attempt - 1);
    assert.equal(retryDelay(100, attempt, () => 0), base);
    assert.equal(retryDelay(100, attempt, () => 0.5), Math.ceil(base * 1.05));
    assert.equal(retryDelay(100, attempt, () => 1), Math.ceil(base * 1.1));
  }
});

test('outbox: chunk writes are atomic, idempotent and persisted before sending', t => {
  const { store } = fixture(t);
  store.enqueue('first', { ...message, content: 'x'.repeat(4500) });
  store.enqueue('first', { ...message, content: 'x'.repeat(4500) });
  const rows = store.db.prepare('SELECT content,chunk,chunks FROM outbox ORDER BY id').all();
  assert.deepEqual(rows.map(row => [String(row.content).length, row.chunk, row.chunks]), [[2000, 0, 3], [2000, 1, 3], [500, 2, 3]]);
  store.enqueue('hard-cut', { ...message, content: 'a' + '\u0301'.repeat(2000) });
  store.db.exec("CREATE TRIGGER reject_chunk BEFORE INSERT ON outbox WHEN NEW.sourceReplyId='rollback' AND NEW.chunk=1 BEGIN SELECT RAISE(ABORT, 'fake write failure'); END");
  assert.throws(() => store.enqueue('rollback', { ...message, content: 'x'.repeat(4001) }), /fake write failure/);
  assert.equal(counts(store.db).pending, 5);
  assert.equal(counts(store.db).failed, 0);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM outbox WHERE sourceReplyId='rollback'").get()!.n, 0);
});

test('outbox: an App row keeps a long text whole in one chunk; Discord rows still split at 2000', t => {
  const { store } = fixture(t);
  const text = 'x'.repeat(4500);
  store.enqueue('app', { ...message, to: 'app', content: text, actions: [{ id: 'a1', label: 'OK', style: 'primary' }] });
  store.enqueue('owner', { ...message, content: text });
  store.enqueue('channel', { ...message, to: 'channel:123', content: text });
  const rows = (source: string) => store.db.prepare('SELECT content,chunk,chunks,actions FROM outbox WHERE sourceReplyId=? ORDER BY chunk').all(source)
    .map(row => [String(row.content).length, row.chunk, row.chunks, row.actions !== null]);
  assert.deepEqual(rows('app'), [[4500, 0, 1, true]]);
  assert.equal(store.due(0).find(row => row.to === 'app')!.content, text);
  for (const source of ['owner', 'channel']) assert.deepEqual(rows(source), [[2000, 0, 3, false], [2000, 1, 3, false], [500, 2, 3, false]]);
});

test('outbox: delivery takes only its channel\'s rows and leaves the others untouched', async t => {
  const { store } = fixture(t);
  store.enqueue('app', { ...message, to: 'app', replyTo: 'a1' });
  store.enqueue('owner', message);
  store.enqueue('channel', { ...message, to: 'channel:123', replyTo: 'm2' });
  const sent: string[] = [];
  const fake = channel(async msg => { sent.push(`${msg.to}:${msg.replyTo}`); });
  assert.deepEqual([...await deliver(store, fake, 100, 0)], ['app']);
  assert.deepEqual(sent, ['111:m1', 'channel:123:m2']);
  const app = () => store.db.prepare("SELECT status,attempts,nextRetry,lastError FROM outbox WHERE sourceReplyId='app'").get();
  assert.deepEqual({ ...app() }, { status: 'pending', attempts: 0, nextRetry: 0, lastError: null });
  assert.deepEqual([...await deliver(store, fake, 100, 0, () => 0, () => false, 'app')], []);
  assert.deepEqual(sent, ['111:m1', 'channel:123:m2', 'app:a1']);
  assert.deepEqual({ ...app() }, { status: 'sent', attempts: 1, nextRetry: 0, lastError: null });
});

test('outbox: existing T1–T3 database migrates without losing pending deliveries', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-outbox-migration-'));
  const path = join(home, 'heya.db');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE outbox (
    id INTEGER PRIMARY KEY, sourceReplyId TEXT NOT NULL, toUser TEXT NOT NULL, content TEXT NOT NULL,
    replyTo TEXT NOT NULL, chunk INTEGER NOT NULL, chunks INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    nextRetry INTEGER NOT NULL DEFAULT 0, UNIQUE(sourceReplyId,chunk));
    INSERT INTO outbox(sourceReplyId,toUser,content,replyTo,chunk,chunks) VALUES ('old','111','reply','m1',0,1)`);
  db.close();
  const store = new Store(path);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  assert.equal(store.due(0)[0].content, 'reply');
  assert.equal(store.due(0)[0].lastError, null);
  store.update(store.due(0)[0].id, 'unknown', 1, 0, 'Outbox delivery uncertain; automatic retry disabled');
  assert.deepEqual(counts(store.db), { pending: 0, sent: 0, unknown: 1, failed: 0 });
});

test('outbox: retrying head blocks later chunks and replies but other destinations progress', async t => {
  const { store } = fixture(t);
  store.enqueue('first', { ...message, content: 'x'.repeat(2001) });
  store.enqueue('second', { ...message, replyTo: 'm2' });
  store.enqueue('other', { ...message, to: '222' });
  const sent: string[] = [];
  let fail = true;
  const fake = channel(async msg => {
    if (msg.to === '111' && fail) { fail = false; throw new TransientSendError(); }
    sent.push(`${msg.to}:${msg.replyTo}:${msg.chunk}`);
  });
  await deliver(store, fake, 100, 0, () => 0);
  assert.deepEqual(sent, ['222:m1:0']);
  await deliver(store, fake, 100, 99, () => 0);
  assert.deepEqual(sent, ['222:m1:0']);
  await deliver(store, fake, 100, 100, () => 0);
  await deliver(store, fake, 100, 100, () => 0);
  await deliver(store, fake, 100, 100, () => 0);
  assert.deepEqual(sent, ['222:m1:0', '111:m1:0', '111:m1:1', '111:m2:0']);
  assert.deepEqual(counts(store.db), { pending: 0, sent: 4, unknown: 0, failed: 0 });
});

test('outbox: eighth failure is terminal, isolates replies and stores sanitized recent error', async t => {
  const { store, home } = fixture(t);
  const secret = 'fake-outbox-secret-ae42';
  store.enqueue('first', message);
  store.enqueue('second', { ...message, replyTo: 'm2' });
  let calls = 0, now = 0;
  const fake = channel(async msg => { if (msg.replyTo === 'm1') { calls++; throw new TransientSendError(secret); } });
  for (let attempt = 1; attempt <= 8; attempt++) {
    await deliver(store, fake, 100, now, () => 0);
    now += retryDelay(100, attempt, () => 0);
  }
  await deliver(store, fake, 100, now + 1e9);
  assert.equal(calls, 8);
  assert.deepEqual(status(home).outbox, { pending: 0, sent: 1, unknown: 0, failed: 1 });
  const row = store.db.prepare('SELECT * FROM outbox ORDER BY id').get()!;
  assert.equal(row.attempts, 8);
  assert.match(String(row.lastError), /8 attempts/);
  assert.match(String(status(home).lastError), /8 attempts/);
  assert.ok(!JSON.stringify([row, status(home)]).includes(secret));
});

test('outbox: uncertain send remains unknown across reopen and never retries', async t => {
  const { store, home } = fixture(t);
  const secret = 'fake-timeout-secret-c4a1';
  store.enqueue('first', message);
  store.enqueue('second', { ...message, replyTo: 'm2' });
  let calls = 0;
  const fake = channel(async msg => { if (msg.replyTo === 'm1') { calls++; throw new UnknownSendError(secret); } });
  await deliver(store, fake, 100, 0);
  for (const now of [100, 10000, 1e9]) await deliver(store, fake, 100, now);
  const reopened = new Store(join(home, 'heya.db'));
  try { await deliver(reopened, fake, 100, 1e12); }
  finally { reopened.close(); }
  assert.equal(calls, 1);
  assert.deepEqual(status(home).outbox, { pending: 0, sent: 1, unknown: 1, failed: 0 });
  assert.match(String(status(home).lastError), /uncertain/);
  assert.ok(!JSON.stringify(status(home)).includes(secret));
});

test('outbox: sending is committed before transport, management connections do not recover it', async t => {
  const { store, home } = fixture(t);
  store.enqueue('first', message);
  const observer = new Store(join(home, 'heya.db'));
  try {
    await deliver(store, channel(async () => {
      const row = observer.list()[0];
      assert.equal(row.status, 'sending');
      assert.equal(row.attempts, 1);
      assert.equal(status(home).outbox.pending, 1);
    }), 100, 0);
    assert.equal(observer.list()[0].status, 'sent');
    assert.equal(status(home).outbox.pending, 0);
  } finally { observer.close(); }
});

test('outbox: startup recovery changes persisted sending to unknown without retry', async t => {
  const { store, home } = fixture(t);
  store.enqueue('first', { ...message, content: 'x'.repeat(2001) });
  store.enqueue('second', { ...message, replyTo: 'm2' });
  const id = store.due(0)[0].id;
  assert.equal(store.beginSend(id), true);
  const reopened = new Store(join(home, 'heya.db'));
  try {
    assert.equal(reopened.list()[0].status, 'sending');
    reopened.recoverSending();
    reopened.recoverSending();
    const sent: string[] = [];
    await deliver(reopened, channel(async msg => { sent.push(msg.replyTo); }), 100, 0);
    assert.deepEqual(sent, ['m2']);
    assert.deepEqual(counts(store.db), { pending: 1, sent: 1, unknown: 1, failed: 0 });
    assert.equal(reopened.list()[0].attempts, 1);
    assert.match(reopened.list()[0].lastError!, /restart/);
  } finally { reopened.close(); }
});

for (const blockedStatus of ['unknown', 'failed']) {
  for (const action of ['retry', 'sent', 'drop']) {
    test(`outbox: ${blockedStatus} isolates remaining chunks; resolve ${action} releases them across connections`, async t => {
      const { store, home } = fixture(t);
      store.enqueue('first', { ...message, content: 'x'.repeat(4001) });
      store.enqueue('second', { ...message, replyTo: 'm2' });
      store.enqueue('third', { ...message, replyTo: 'm3' });
      const id = store.due(0)[0].id;
      store.update(id, blockedStatus, 8, 10000, 'Delivery blocked');
      const sent: string[] = [];
      const fake = channel(async msg => { sent.push(`${msg.replyTo}:${msg.chunk}`); });
      await deliver(store, fake, 100, 0);
      await deliver(store, fake, 100, 0);
      assert.deepEqual(sent, ['m2:0', 'm3:0']);
      assert.equal(counts(store.db).pending, 2);
      const manager = new Store(join(home, 'heya.db'));
      try { manager.resolve(id, action); } finally { manager.close(); }
      const resolved = store.list()[0];
      assert.equal(resolved.lastError, null);
      assert.equal(resolved.nextRetry, 0);
      if (action === 'retry') assert.equal(resolved.attempts, 0);
      for (let loop = 0; loop < 3; loop++) await deliver(store, fake, 100, 0);
      assert.deepEqual(sent.slice(2), action === 'retry' ? ['m1:0', 'm1:1', 'm1:2'] : ['m1:1', 'm1:2']);
      assert.equal(store.list()[0].status, action === 'drop' ? 'dropped' : 'sent');
      assert.deepEqual(counts(store.db), { pending: 0, sent: action === 'drop' ? 4 : 5, unknown: 0, failed: 0 });
      assert.throws(() => store.resolve(999999, 'retry'), /not found/);
      assert.throws(() => store.resolve(id, 'invalid'), /Invalid outbox action/);
    });
  }
}

test('outbox: migration preserves original CHECK schema records and supports new states', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-outbox-check-migration-'));
  const path = join(home, 'heya.db');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE outbox (
    id INTEGER PRIMARY KEY, sourceReplyId TEXT NOT NULL, toUser TEXT NOT NULL, content TEXT NOT NULL,
    replyTo TEXT NOT NULL, chunk INTEGER NOT NULL, chunks INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','unknown','failed')),
    attempts INTEGER NOT NULL DEFAULT 0, nextRetry INTEGER NOT NULL DEFAULT 0, lastError TEXT,
    UNIQUE(sourceReplyId,chunk));
    INSERT INTO outbox VALUES (7,'old','111','reply','m1',0,1,'failed',8,123,'old error')`);
  db.close();
  const store = new Store(path);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  assert.deepEqual(store.list()[0], { id: 7, to: '111', content: 'reply', replyTo: 'm1', chunk: 0, chunks: 1,
    status: 'failed', attempts: 8, nextRetry: 123, lastError: 'old error' });
  store.resolve(7, 'retry');
  assert.equal(store.beginSend(7), true);
  store.recoverSending();
  store.resolve(7, 'drop');
  assert.equal(store.list()[0].status, 'dropped');
});

test('outbox: CLI lists sanitized fields and rejects missing IDs and illegal actions', t => {
  const { store, home } = fixture(t);
  const secret = 'fake-outbox-cli-secret-d4f2';
  rememberSecret(secret);
  store.enqueue('first', message);
  const id = store.due(0)[0].id;
  store.update(id, 'unknown', 1, 0, `Authorization: ${secret}`);
  const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', ...args], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, HEYA_HOME: home }, encoding: 'utf8', timeout: 10000,
  });
  const result = cli('outbox', 'list', '--json');
  assert.equal(result.status, 0, result.stderr);
  const row = JSON.parse(result.stdout)[0];
  assert.deepEqual([row.id, row.status, row.replyTo, row.chunk, row.chunks, row.attempts], [id, 'unknown', 'm1', 0, 1, 1]);
  assert.ok(![result.stdout, result.stderr].join('').includes(secret));
  assert.match(row.lastError, /\*\*\*/);
  for (const [target, action] of [['999999', 'retry'], [String(id), 'invalid'], ['NaN', 'drop']]) {
    assert.notEqual(cli('outbox', 'resolve', target, action).status, 0);
  }
  assert.equal(cli('outbox', 'resolve', String(id), 'sent').status, 0);
  assert.equal(store.list()[0].status, 'sent');
});

test('outbox: database write failure rolls back and permits the original reply to be enqueued later', async t => {
  const { store, home } = fixture(t);
  const secret = 'fake-prepare-secret-92ae';
  rememberSecret(secret);
  store.db.exec("CREATE TRIGGER reject_reply BEFORE INSERT ON outbox WHEN NEW.sourceReplyId='bad' BEGIN SELECT RAISE(ABORT, 'fake write failure'); END");
  assert.throws(() => store.enqueue('bad', { ...message, content: `reply ${secret}` }), /fake write failure/);
  assert.deepEqual(store.list(), []);
  store.db.exec('DROP TRIGGER reject_reply');
  store.enqueue('bad', { ...message, content: `reply ${secret}` });
  await deliver(store, channel(async msg => { assert.equal(msg.content, 'reply ***'); }), 100, 0);
  assert.equal(store.list()[0].status, 'sent');
  assert.ok(!JSON.stringify([store.list(), status(home)]).includes(secret));
});

for (const rejectUnknown of [false, true]) {
  test(`G1 successful send with rejected sent accounting never retries (unknown rejected: ${rejectUnknown})`, async t => {
    const { store, home } = fixture(t);
    store.enqueue('first', message);
    store.db.exec(`CREATE TRIGGER reject_accounting BEFORE UPDATE ON outbox
      WHEN NEW.status='sent' ${rejectUnknown ? "OR NEW.status='unknown'" : ''}
      BEGIN SELECT RAISE(ABORT, 'fake accounting failure'); END`);
    let sends = 0;
    const fake = channel(async () => { sends++; });
    await deliver(store, fake, 100, 0);
    assert.equal(store.list()[0].status, rejectUnknown ? 'sending' : 'unknown');
    await deliver(store, fake, 100, 1e12);
    store.db.exec('DROP TRIGGER reject_accounting');
    const reopened = new Store(join(home, 'heya.db'));
    try {
      reopened.recoverSending();
      await deliver(reopened, fake, 100, 1e12);
      assert.equal(reopened.list()[0].status, 'unknown');
    } finally { reopened.close(); }
    assert.equal(sends, 1);
  });
}

test('G1 file append failure is unknown and never automatically retried', async t => {
  const { store, home } = fixture(t);
  const { FileChannel } = await import('../src/channels/file/index.ts');
  const fake = new FileChannel({ transport: 'file', ownerUserId: '111', inbox: join(home, 'inbox'),
    outbox: home, failSends: 0, crashAfterSends: 0 }, store);
  await assert.rejects(fake.send(message), UnknownSendError);
  store.enqueue('first', message);
  await deliver(store, fake, 100, 0);
  const attempts = fake.attempts;
  await deliver(store, fake, 100, 1e12);
  assert.equal(store.list()[0].status, 'unknown');
  assert.equal(fake.attempts, attempts);
});

test('G2 sending rejects retry/sent/drop across connections and CLI without a duplicate send', async t => {
  const { store, home } = fixture(t);
  store.enqueue('first', message);
  const manager = new Store(join(home, 'heya.db'));
  let sends = 0;
  try {
    await deliver(store, channel(async () => {
      sends++;
      const id = manager.list()[0].id;
      for (const action of ['retry', 'sent', 'drop']) {
        assert.throws(() => manager.resolve(id, action), /resolve rejected.*sending/);
        const result = spawnSync(process.execPath, ['src/cli.ts', 'outbox', 'resolve', String(id), action], {
          env: { ...process.env, HEYA_HOME: home }, encoding: 'utf8', timeout: 10000,
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /resolve rejected.*sending/);
        assert.equal(manager.list()[0].status, 'sending');
      }
    }), 100, 0);
    await deliver(store, channel(async () => { sends++; }), 100, 1e12);
    assert.equal(sends, 1);
    assert.equal(manager.list()[0].status, 'sent');
  } finally { manager.close(); }
});

test('G2 resolve follows the full conversion table and distinguishes missing IDs', t => {
  const { store } = fixture(t);
  for (const state of ['pending', 'sending', 'unknown', 'failed', 'sent', 'dropped']) {
    for (const action of ['retry', 'sent', 'drop']) {
      store.enqueue(`${state}:${action}`, message);
      const id = store.list().at(-1)!.id;
      store.update(id, state, 3, 999, 'old error');
      const allowed = state === 'unknown' || state === 'failed' || (state === 'pending' && action === 'drop');
      if (allowed) {
        store.resolve(id, action);
        assert.equal(store.list().at(-1)!.status, action === 'retry' ? 'pending' : action === 'drop' ? 'dropped' : 'sent');
      } else {
        const before = store.list().at(-1);
        assert.throws(() => store.resolve(id, action), /resolve rejected/);
        assert.deepEqual(store.list().at(-1), before);
      }
    }
  }
  assert.throws(() => store.resolve(999999, 'retry'), /item not found/);
});

test('outbox: buttons ride on the last chunk only; returned platform IDs are recorded', async t => {
  const { store } = fixture(t);
  const actions = [{ id: 'q:x:0:0', label: 'A', style: 'primary' as const }];
  store.enqueue('long', { ...message, content: 'x'.repeat(4500), actions });
  const sent: OutboundMessage[] = [];
  let n = 0;
  const transport: Channel = { async send(item) { sent.push(item); n++; return n === 2 ? {} : { messageId: `p${n}` }; }, async receive() {}, stop() {} };
  await deliver(store, transport, 100);
  await deliver(store, transport, 100);
  await deliver(store, transport, 100);
  assert.deepEqual(sent.map(item => item.actions ?? null), [null, null, actions]);
  assert.deepEqual(store.db.prepare('SELECT platformId FROM outbox ORDER BY chunk').all().map(row => row.platformId), ['p1', null, 'p3']);
});
