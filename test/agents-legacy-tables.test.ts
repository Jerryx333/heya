import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store/index.ts';

function temp(t: import('node:test').TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-legacy-tables-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'heya.db');
}
const tables = (store: Store) => new Set(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)));
const columns = (store: Store) => new Set(store.db.prepare('PRAGMA table_info(team_policy)').all().map(row => String(row.name)));
// Put a pre-cutover shape back into the database the way an old install has it.
function oldTables(path: string, cutover: boolean): void {
  const store = new Store(path, { owner: true });
  store.db.exec(`CREATE TABLE seat_roles (id INTEGER PRIMARY KEY CHECK(id=1), roles TEXT NOT NULL, updatedAt INTEGER NOT NULL, notifiedSession INTEGER);
    CREATE TABLE seat_models (name TEXT PRIMARY KEY, model TEXT NOT NULL, effort TEXT, label TEXT, updatedAt INTEGER NOT NULL);
    ALTER TABLE team_policy ADD COLUMN fallback TEXT NOT NULL DEFAULT '{"write":[],"review":[],"draft":[]}';
    ALTER TABLE team_policy ADD COLUMN fallbackOwned TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE team_policy ADD COLUMN migrated INTEGER NOT NULL DEFAULT 0;`);
  store.db.prepare('INSERT INTO seat_roles(id,roles,updatedAt) VALUES(1,?,1)').run(JSON.stringify({ write: ['old'], review: [], draft: [] }));
  store.db.prepare('INSERT INTO seat_models(name,model,updatedAt) VALUES(?,?,1)').run('old', 'model');
  if (cutover) store.db.prepare("INSERT INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  store.close();
}

test('a fresh database creates no old agent tables or columns', t => {
  const store = new Store(temp(t));
  t.after(() => store.close());
  const names = tables(store);
  assert.equal(names.has('seat_roles'), false);
  assert.equal(names.has('seat_models'), false);
  assert.deepEqual([...columns(store)].filter(column => ['fallback', 'fallbackOwned', 'migrated'].includes(column)), []);
});

test('a database that is not cut over keeps its old tables for the upgrade chain', t => {
  const path = temp(t);
  oldTables(path, false);
  const store = new Store(path, { owner: true });
  t.after(() => store.close());
  const names = tables(store);
  assert.equal(names.has('seat_roles'), true);
  assert.equal(names.has('seat_models'), true);
  assert.ok(['fallback', 'fallbackOwned', 'migrated'].every(column => columns(store).has(column)));
  assert.equal(store.prepare('SELECT model FROM seat_models WHERE name=?').get('old')?.model, 'model');
});

// A column an index still uses cannot be dropped. That fails the cleanup halfway, and the
// whole thing must roll back so the next start sees the same old shape and retries.
test('the legacy cleanup is one transaction: a failed drop column leaves every old table', t => {
  const path = temp(t);
  const store = new Store(path, { owner: true }); store.close();
  const raw = new DatabaseSync(path);
  raw.exec(`CREATE TABLE seat_roles (id INTEGER PRIMARY KEY CHECK(id=1), roles TEXT NOT NULL, updatedAt INTEGER NOT NULL, notifiedSession INTEGER);
    CREATE TABLE seat_models (name TEXT PRIMARY KEY, model TEXT NOT NULL, effort TEXT, label TEXT, updatedAt INTEGER NOT NULL);
    ALTER TABLE team_policy ADD COLUMN fallback TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE team_policy ADD COLUMN fallbackOwned TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE team_policy ADD COLUMN migrated INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX team_policy_fallback ON team_policy(fallback);
    INSERT INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done');`);
  raw.close();
  assert.throws(() => new Store(path, { owner: true }));
  const check = new DatabaseSync(path);
  try {
    const names = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)));
    assert.equal(names.has('seat_roles'), true, 'tables dropped before the failure are rolled back');
    assert.equal(names.has('seat_models'), true);
    const columns = new Set(check.prepare('PRAGMA table_info(team_policy)').all().map(row => String(row.name)));
    assert.equal(columns.has('fallback'), true);
    // Removing the blocker lets the same database finish the cleanup on the next open.
    check.exec('DROP INDEX team_policy_fallback');
  } finally { check.close(); }
  const retried = new Store(path, { owner: true });
  try {
    const names = new Set(retried.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)));
    assert.equal(names.has('seat_roles'), false); assert.equal(names.has('seat_models'), false);
  } finally { retried.close(); }
});

// The daemon and a CLI open the same database. A second connection that starts while the
// cleanup's write transaction is open must wait (busy_timeout) and then clean up, not fail
// its own construction with SQLITE_BUSY.
test('a second connection waits for the legacy cleanup instead of failing with SQLITE_BUSY', async t => {
  const path = temp(t);
  const store = new Store(path, { owner: true }); store.close();
  const raw = new DatabaseSync(path);
  raw.exec(`CREATE TABLE seat_roles (id INTEGER PRIMARY KEY CHECK(id=1), roles TEXT NOT NULL, updatedAt INTEGER NOT NULL, notifiedSession INTEGER);
    CREATE TABLE seat_models (name TEXT PRIMARY KEY, model TEXT NOT NULL, effort TEXT, label TEXT, updatedAt INTEGER NOT NULL);
    ALTER TABLE team_policy ADD COLUMN fallback TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE team_policy ADD COLUMN fallbackOwned TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE team_policy ADD COLUMN migrated INTEGER NOT NULL DEFAULT 0;
    INSERT INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done');`);
  assert.equal(Number(raw.prepare('PRAGMA busy_timeout').get()?.timeout), 0);
  raw.exec('BEGIN IMMEDIATE');
  raw.exec("UPDATE migration_state SET value='done' WHERE key='agent-catalog-cutover-v1'");
  const url = pathToFileURL(join(import.meta.dirname, '..', 'src', 'store', 'index.ts')).href;
  const child = spawn(process.execPath, ['-e', `(async () => {
    const { Store } = await import(${JSON.stringify(url)});
    const store = new Store(${JSON.stringify(path)}, { owner: true });
    const tables = new Set(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)));
    store.close();
    process.exit(tables.has('seat_roles') ? 3 : 0);
  })().catch(error => { console.error(error); process.exit(2); });`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  // The child is blocked inside its busy_timeout; releasing the lock here lets it finish.
  const released = new Promise<void>(resolve => setTimeout(() => { raw.exec('COMMIT'); raw.close(); resolve(); }, 500));
  const code = await new Promise<number | null>(resolve => child.on('exit', resolve));
  await released;
  assert.equal(code, 0, stderr || 'the second connection should open after waiting');
});

test('a cut-over database drops the old tables idempotently and keeps the live choices', t => {
  const path = temp(t);
  oldTables(path, true);
  let store = new Store(path, { owner: true });
  const names = tables(store);
  assert.equal(names.has('seat_roles'), false);
  assert.equal(names.has('seat_models'), false);
  assert.deepEqual([...columns(store)].filter(column => ['fallback', 'fallbackOwned', 'migrated'].includes(column)), []);
  store.close();
  // Reopening runs the same cleanup again: nothing is missing and nothing throws.
  store = new Store(path, { owner: true });
  try {
    assert.equal(tables(store).has('seat_roles'), false);
    assert.equal(columns(store).has('preference'), false);
    assert.ok(columns(store).has('guards') && columns(store).has('updatedAt'));
  } finally { store.close(); }
});

test('opening drops the retired source credits column, keeps trusted, and is idempotent', t => {
  const path = temp(t);
  const store = new Store(path, { owner: true }); store.close();
  const raw = new DatabaseSync(path);
  raw.exec(`ALTER TABLE source_prefs ADD COLUMN creditsMode TEXT;
    INSERT INTO source_prefs(source,trusted,creditsMode) VALUES('tool:x',1,'free-only');`);
  raw.close();
  for (let round = 0; round < 2; round++) {
    const opened = new Store(path, { owner: true });
    try {
      const columns = new Set(opened.db.prepare('PRAGMA table_info(source_prefs)').all().map(row => String(row.name)));
      assert.equal(columns.has('creditsMode'), false, `round ${round}`);
      assert.deepEqual({ ...opened.prepare("SELECT trusted FROM source_prefs WHERE source='tool:x'").get() as Record<string, unknown> }, { trusted: 1 });
    } finally { opened.close(); }
  }
});

test('opening drops the retired preference and strength columns, keeps the rest, and is idempotent', t => {
  const path = temp(t);
  const store = new Store(path, { owner: true }); store.close();
  const raw = new DatabaseSync(path);
  raw.exec(`ALTER TABLE team_policy ADD COLUMN preference TEXT NOT NULL DEFAULT 'balanced';
    INSERT INTO team_policy(id,preference,guards,updatedAt) VALUES(1,'quality','{"cross-vendor-review":true}',9);
    CREATE TABLE task_order_runs (id INTEGER PRIMARY KEY, orderId INTEGER NOT NULL, version INTEGER NOT NULL,
      acceptance TEXT NOT NULL, seat TEXT NOT NULL, maker TEXT, strength INTEGER NOT NULL, run TEXT NOT NULL, review INTEGER NOT NULL,
      at INTEGER NOT NULL, result TEXT, criterion TEXT, UNIQUE(orderId,run));
    INSERT INTO task_order_runs(orderId,version,acceptance,seat,maker,strength,run,review,at) VALUES(1,1,'排序边界','flash','deepseek',3,'run-1',0,5);`);
  raw.close();
  for (let round = 0; round < 2; round++) {
    const opened = new Store(path, { owner: true });
    try {
      const policyColumns = new Set(opened.db.prepare('PRAGMA table_info(team_policy)').all().map(row => String(row.name)));
      const runColumns = new Set(opened.db.prepare('PRAGMA table_info(task_order_runs)').all().map(row => String(row.name)));
      assert.equal(policyColumns.has('preference'), false, `round ${round}`);
      assert.equal(runColumns.has('strength'), false, `round ${round}`);
      assert.deepEqual({ ...opened.prepare('SELECT guards,updatedAt FROM team_policy WHERE id=1').get() as Record<string, unknown> },
        { guards: '{"cross-vendor-review":true}', updatedAt: 9 });
      assert.deepEqual({ ...opened.prepare('SELECT orderId,seat,maker,run,result FROM task_order_runs').get() as Record<string, unknown> },
        { orderId: 1, seat: 'flash', maker: 'deepseek', run: 'run-1', result: null });
    } finally { opened.close(); }
  }
});

test('non-owner preserves retired schema and can insert and update through current APIs', async t => {
  const { policy, writePolicy } = await import('../src/team/policy.ts');
  const { orderRuns, recordOrderRun } = await import('../src/store/task-order-runs.ts');
  const path = temp(t), raw = new DatabaseSync(path);
  // Exact historical constraints: fallback and strength had NO default.
  raw.exec(`CREATE TABLE team_policy (id INTEGER PRIMARY KEY CHECK(id=1),
    preference TEXT NOT NULL DEFAULT 'balanced', guards TEXT NOT NULL DEFAULT '{}', fallback TEXT NOT NULL,
    fallbackOwned TEXT NOT NULL DEFAULT '{}', migrated INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL);
    CREATE TABLE task_order_runs (id INTEGER PRIMARY KEY, orderId INTEGER NOT NULL, version INTEGER NOT NULL,
    acceptance TEXT NOT NULL, seat TEXT NOT NULL, maker TEXT, strength INTEGER NOT NULL, run TEXT NOT NULL,
    review INTEGER NOT NULL, at INTEGER NOT NULL, result TEXT, criterion TEXT, UNIQUE(orderId,run));
    INSERT INTO task_order_runs (orderId,version,acceptance,seat,strength,run,review,at,result) VALUES (1,1,'ok','old',0,'/tmp/old-run',1,0,'pass');
    CREATE TABLE agent_resends(id INTEGER PRIMARY KEY);
    CREATE TABLE app_task_reviews(id INTEGER PRIMARY KEY);
    CREATE TABLE seat_roles(id INTEGER PRIMARY KEY);
    CREATE TABLE seat_models(name TEXT PRIMARY KEY);
    CREATE TABLE source_prefs(source TEXT PRIMARY KEY, trusted INTEGER NOT NULL DEFAULT 0, creditsMode TEXT);
    CREATE TABLE migration_state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done');`);
  raw.close();
  let store = new Store(path);
  const check = (present: boolean) => {
    for (const table of ['agent_resends', 'app_task_reviews', 'seat_roles', 'seat_models']) assert.equal(tables(store).has(table), present, table);
    for (const [table, names] of [['team_policy', ['preference', 'fallback', 'fallbackOwned', 'migrated']], ['task_order_runs', ['strength']], ['source_prefs', ['creditsMode']]] as const) {
      const cols = store.db.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name);
      for (const name of names) assert.equal(cols.includes(name), present, name);
    }
  };
  const write = (at: number) => {
    const next = policy(store); next.guards['cross-vendor-review'] = true;
    writePolicy(store, next, at); assert.equal(policy(store).guards['cross-vendor-review'], true);
    recordOrderRun(store.db, { id: 1, version: 1, acceptance: 'ok' } as import('../src/store/task-orders.ts').TaskOrder,
      { seat: 'test', maker: null, run: `/tmp/run-${at}`, review: false }, at);
    store.db.prepare('INSERT INTO source_prefs(source,trusted) VALUES(?,1)').run(`source-${at}`);
  };
  try {
    check(true);
    assert.equal(orderRuns(store.db, 1)[0]?.artifactVersion, undefined);
    write(1);
    assert.equal(orderRuns(store.db, 1)[0]?.artifactVersion, null);
    assert.equal(orderRuns(store.db, 1)[1]?.artifactVersion, '无法绑定');
    store.db.exec(`UPDATE team_policy SET fallback='{"write":["old"]}'`);
    write(2); assert.equal(store.db.prepare('SELECT fallback FROM team_policy').get()?.fallback, '{"write":["old"]}');
    store.close(); store = new Store(path, { owner: true });
    check(false); write(3);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM task_order_runs').get()?.n, 4);
  } finally { store.close(); }
});
