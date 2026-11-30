import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store/index.ts';
import { Core, context } from '../src/core/index.ts';
import { readConfig } from '../src/config/index.ts';
import { dailyBackup } from '../src/backup/index.ts';
import { homeWithConfig, start, waitFor, lines } from './prelaunch-helpers.ts';

const day = 86_400_000;
const now = new Date('2026-10-12T00:30:00+07:00');

function fixture(t: { after(fn: () => void): void }) {
  const home = homeWithConfig();
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store };
}

test('cleanup deletes only complete old reply groups and preserves retention boundaries', t => {
  const { store } = fixture(t);
  const insert = store.db.prepare(`INSERT INTO outbox
    (sourceReplyId,toUser,content,replyTo,chunk,chunks,status,createdAt) VALUES (?,'111','body','reply',?,2,?,?)`);
  const add = (source: string, chunk: number, status: string, age: number) =>
    insert.run(source, chunk, status, now.getTime() - age * day);
  for (const status of ['pending', 'sending', 'unknown', 'failed']) {
    add(status, 0, 'sent', 91); add(status, 1, status, 91);
  }
  add('old', 0, 'sent', 91); add('old', 1, 'dropped', 91);
  add('young', 0, 'sent', 91); add('young', 1, 'sent', 89);
  add('boundary', 0, 'sent', 90); add('boundary', 1, 'dropped', 90);
  for (const status of ['pending', 'approved', 'rejected', 'expired', 'used']) {
    for (const age of [89, 90, 91]) {
      const id = `${status}-${age}`;
      store.db.prepare('INSERT INTO approvals VALUES (?,?,?,?,?,?,?,?,NULL,NULL)')
        .run(id, id, 'tool', 'digest', 'preview', status, now.getTime() - age * day, 0);
    }
  }
  // Local 2026-10-12 minus 90 days is 2026-07-14 (UTC date is still Oct 11).
  for (const date of ['2026-07-13', '2026-07-14', '2026-07-15']) store.claimSchedule('job', date);
  store.recordRequest('forever');
  store.cleanup(now.getTime(), '2026-10-12');
  assert.deepEqual(store.db.prepare('SELECT DISTINCT sourceReplyId FROM outbox ORDER BY sourceReplyId').all()
    .map(row => row.sourceReplyId), ['boundary', 'failed', 'pending', 'sending', 'unknown', 'young']);
  assert.equal(store.list().length, 12, 'retained groups keep all their fragments');
  assert.deepEqual(store.db.prepare('SELECT sourceReplyId FROM reply_tombstones').all().map(row => row.sourceReplyId), ['old']);
  for (const status of ['pending', 'approved', 'rejected', 'expired', 'used']) for (const age of [89, 90, 91]) {
    assert.equal(!!store.approval(`${status}-${age}`), status === 'pending' || age <= 90);
  }
  assert.deepEqual(store.scheduleRuns().map(row => ({ ...row })), [{ jobId: 'job', date: '2026-07-14' }, { jobId: 'job', date: '2026-07-15' }]);
  assert.ok(store.hasRequest('forever'));
});

for (const legacy of [false, true]) test(`cleanup migrates old outbox timestamps (legacy statuses=${legacy})`, t => {
  const home = homeWithConfig(), path = join(home, 'heya.db');
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE outbox (
    id INTEGER PRIMARY KEY, sourceReplyId TEXT NOT NULL, toUser TEXT NOT NULL, content TEXT NOT NULL,
    replyTo TEXT NOT NULL, chunk INTEGER NOT NULL, chunks INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN (${legacy ? "'pending','sent','unknown','failed'" : "'pending','sending','sent','unknown','failed','dropped'"})),
    attempts INTEGER NOT NULL DEFAULT 0, nextRetry INTEGER NOT NULL DEFAULT 0, lastError TEXT,
    UNIQUE(sourceReplyId,chunk));
    INSERT INTO outbox(sourceReplyId,toUser,content,replyTo,chunk,chunks,status) VALUES ('old','111','body','reply',0,1,'sent');`);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='reply_tombstones'").get(), undefined);
  db.close();
  const before = Date.now(), store = new Store(path), after = Date.now();
  try {
    assert.deepEqual(store.db.prepare('SELECT * FROM reply_tombstones').all(), []);
    const createdAt = Number(store.db.prepare('SELECT createdAt FROM outbox').get()!.createdAt);
    assert.ok(createdAt >= before && createdAt <= after);
    store.cleanup(after, '2026-10-12');
    assert.equal(store.list().length, 1, 'migration grants existing rows a fresh retention period');
    store.enqueue('new', { to: '111', content: 'new', replyTo: 'reply', chunk: 0, chunks: 1 });
    const approval = store.createApproval('call', 'tool', {}, '111', day);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE createdAt IS NULL').get()!.n, 0);
    assert.equal(store.db.prepare('SELECT createdAt FROM outbox WHERE approvalId=?').get(approval.id)!.createdAt, approval.createdAt);
  } finally { store.close(); }
});

test('cleanup tombstones and fragment deletion roll back together', t => {
  const { store } = fixture(t);
  store.enqueue('old', { to: '111', content: 'x'.repeat(3000), replyTo: 'old', chunk: 0, chunks: 1 });
  store.db.prepare("UPDATE outbox SET status='sent',createdAt=?").run(now.getTime() - 91 * day);
  const before = store.list();
  assert.ok(before.length > 1);
  store.db.exec("CREATE TRIGGER reject_cleanup BEFORE DELETE ON outbox WHEN OLD.chunk=1 BEGIN SELECT RAISE(ABORT, 'cleanup failure'); END");
  assert.throws(() => store.cleanup(now.getTime(), '2026-10-12'), /cleanup failure/);
  assert.deepEqual(store.list(), before);
  assert.deepEqual(store.db.prepare('SELECT * FROM reply_tombstones').all(), []);
  store.db.exec('DROP TRIGGER reject_cleanup');
  store.cleanup(now.getTime(), '2026-10-12');
  assert.deepEqual(store.list(), []);
  store.cleanup(now.getTime() + 365 * day, '2027-10-12');
  store.enqueue('old', { to: '111', content: 'duplicate', replyTo: 'old', chunk: 0, chunks: 1 });
  assert.deepEqual(store.list(), []);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM reply_tombstones').get()!.n, 1);
});

test('cleaned sent and dropped faux replies stay deduplicated across reconcile, store reopen and daemon restarts', { timeout: 60_000 }, async () => {
  const home = homeWithConfig({ model: { provider: 'faux', responses: ['sent reply', 'dropped reply', 'recent reply', 'new reply'], tokensPerSecond: 0 } });
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  let store: Store | undefined, core: Core | undefined;
  let running: ReturnType<typeof start> | undefined;
  const config = readConfig(home);
  const open = async () => {
    store = new Store(join(home, 'heya.db'));
    core = await Core.open(join(home, 'state.db'), config.model, undefined, store);
  };
  const close = async () => {
    await core?.close(); core = undefined;
    store?.close(); store = undefined;
  };
  const round = async (id: string) => {
    const submission = await core!.root.submit({ type: 'input', content: 'hello', requestId: `discord:${id}` }, context);
    assert.equal((await submission.wait(context)).status, 'done');
    await core!.root.waitForIdle(context);
    await core!.reconcile(store!, '111');
  };
  try {
    await open();
    const rootId = core!.root.id;
    await round('sent'); await round('dropped');
    const [sent, dropped] = store!.list();
    assert.ok(store!.beginSend(sent.id));
    store!.finishSend(sent.id, 'sent', 1);
    store!.resolve(dropped.id, 'drop');
    const createdAt = Number(store!.db.prepare('SELECT MAX(createdAt) AS instant FROM outbox').get()!.instant);
    const future = createdAt + 91 * day;
    await round('recent');
    store!.db.prepare("UPDATE outbox SET createdAt=? WHERE replyTo='recent'").run(future);
    const recent = store!.list().find(row => row.replyTo === 'recent')!;
    assert.ok(store!.beginSend(recent.id));
    store!.finishSend(recent.id, 'sent', 1);
    const retained = store!.list().filter(row => row.replyTo === 'recent');
    store!.cleanup(future, new Date(future).toISOString().slice(0, 10));
    const tombstones = store!.db.prepare('SELECT sourceReplyId FROM reply_tombstones ORDER BY sourceReplyId').all();
    assert.equal(tombstones.length, 2);
    for (let i = 0; i < 2; i++) {
      await core!.reconcile(store!, '111');
      assert.deepEqual(store!.list(), retained);
    }
    await close(); await open();
    assert.equal(core!.root.id, rootId);
    await core!.reconcile(store!, '111');
    assert.deepEqual(store!.list(), retained);
    await round('new');
    const fresh = store!.list().find(row => row.replyTo === 'new')!;
    assert.equal(fresh.content, 'new reply');
    assert.equal(fresh.status, 'pending');
    assert.ok(store!.beginSend(fresh.id));
    store!.finishSend(fresh.id, 'sent', 1);
    const expected = store!.list();
    await core!.reconcile(store!, '111');
    assert.deepEqual(store!.list(), expected);
    await close();
    for (let i = 0; i < 2; i++) {
      running = start(home);
      await waitFor(() => {
        assert.equal(running!.child.exitCode, null, running!.stderr());
        const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
        try {
          db.exec('PRAGMA busy_timeout=5000');
          return !!db.prepare("SELECT value FROM metadata WHERE key='storage'").get()
            && db.prepare("SELECT value FROM metadata WHERE key='pid'").get()?.value === String(running!.child.pid);
        } finally { db.close(); }
      });
      running.child.kill('SIGTERM');
      assert.equal((await running.exited).code, 0, running.stderr());
      running = undefined;
      store = new Store(join(home, 'heya.db'));
      assert.deepEqual(store.list(), expected);
      assert.deepEqual(store.db.prepare('SELECT sourceReplyId FROM reply_tombstones ORDER BY sourceReplyId').all(), tombstones);
      // Require the next daemon to finish its own startup reconcile before stopping it.
      store.db.prepare("DELETE FROM metadata WHERE key='storage'").run();
      store.close(); store = undefined;
      assert.deepEqual(lines(join(home, 'outbox')), []);
    }
  } finally {
    if (running && running.child.exitCode === null) { running.child.kill('SIGKILL'); await running.exited; }
    await close();
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

for (const failBackup of [false, true]) test(`daily backup cleans afterward even on failure (${failBackup})`, async t => {
  const { home, store } = fixture(t), logs: string[] = [], events: string[] = [];
  const cleanup = store.cleanup.bind(store);
  store.cleanup = (instant, date) => { events.push(`cleanup:${date}`); cleanup(instant, date); };
  const core = { backup: async (path: string) => {
    events.push('backup');
    if (failBackup) throw new Error('fake-backup-secret');
    store.backup(path);
  } };
  const run = () => dailyBackup(home, { at: '00:00', keep: 14 }, 'Asia/Jakarta', now, core, store, line => logs.push(line));
  await run();
  assert.deepEqual(events, ['backup', 'cleanup:2026-10-12']);
  await run();
  assert.equal(events.filter(event => event.startsWith('cleanup:')).length, 1);
  assert.deepEqual(logs, failBackup ? ['Daily backup failed', 'Daily backup failed'] : []);
  assert.ok(!logs.join('').includes('fake-backup-secret'));
});

test('daily cleanup failure logs fixed text and permits retry without failing backup', async t => {
  const { home, store } = fixture(t), logs: string[] = [];
  const cleanup = store.cleanup.bind(store);
  store.cleanup = () => { throw new Error('fake-cleanup-secret'); };
  const run = () => dailyBackup(home, { at: '00:00', keep: 14 }, 'Asia/Jakarta', now,
    { backup: async path => { store.backup(path); } }, store, line => logs.push(line));
  await run();
  assert.deepEqual(logs, ['Daily cleanup failed']);
  assert.ok(!logs.join('').includes('fake-cleanup-secret'));
  assert.equal(store.readMetadata('cleanupDate'), undefined);
  store.cleanup = cleanup;
  await run();
  assert.equal(store.readMetadata('cleanupDate'), '2026-10-12');
});
