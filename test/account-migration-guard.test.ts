import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertAccountMigrationComplete } from '../src/agents/account-migration-guard.ts';
import { activeAgentConfig } from '../src/agents/config.ts';

// A separate process takes the exclusive lock so the check really has to wait on SQLite. It reports
// `held` only after the lock is in hand, then waits for the parent's release file. The parent writes
// that file immediately before starting the check (a synchronous write followed by a synchronous
// call), and the holder waits a settle delay before committing, so the check is blocked when it runs.
const HOLDER = `const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const [file, release, delay] = process.argv.slice(1);
try {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; INSERT OR REPLACE INTO migration_state VALUES ('held','1');");
  process.stdout.write('held\\n');
  const deadline = Date.now() + 30000;
  const poll = () => {
    if (fs.existsSync(release)) {
      setTimeout(() => { db.exec('COMMIT'); db.close(); process.exit(0); }, Number(delay) || 0);
    } else if (Date.now() > deadline) process.exit(3);
    else setTimeout(poll, 10);
  };
  poll();
} catch (error) {
  process.stderr.write(String(error && error.stack || error));
  process.exit(2);
}`;

const RAW = {
  agentCatalogVersion: 1,
  agents: { tool: { label: 'Tool', runner: 'codex', accounts: {
    account: { label: 'Account', cost: 'free', private: true, models: [{ id: 'model', label: 'Model' }] },
  } } },
  accounts: {},
  agent: {},
};

type Holder = { release: () => void; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>; stderr: () => string };

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${what}`)), ms);
    timer.unref();
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function waitForHeld(child: ReturnType<typeof spawn>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = '';
    const finish = (error?: Error) => {
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(new Error('holder did not report an exclusive lock in time')), ms);
    child.stdout!.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('held')) finish();
    });
    child.once('error', error => finish(error));
    child.once('exit', (code, signal) => finish(new Error(`holder exited before taking the lock (code ${code}, signal ${signal})`)));
  });
}

async function holdDatabase(t: TestContext, home: string, releaseDelayMs: number): Promise<Holder> {
  const file = join(home, 'heya.db'), releaseFile = join(home, 'release-lock');
  const child = spawn(process.execPath, ['-e', HOLDER, file, releaseFile, String(releaseDelayMs)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  await withTimeout(waitForHeld(child, 5000), 5000, 'the lock holder');
  return { release: () => writeFileSync(releaseFile, ''), exited, stderr: () => stderr };
}

function stubHome(t: TestContext, catalog: boolean): string {
  const home = mkdtempSync(join(tmpdir(), 'heya-migration-guard-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const db = new DatabaseSync(join(home, 'heya.db'));
  try {
    db.exec(`CREATE TABLE migration_state(key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO migration_state VALUES ('account-identity-v1','done');
      INSERT INTO migration_state VALUES ('agent-catalog-cutover-v1','done');`);
    if (catalog) db.exec(`CREATE TABLE agent_choice(key TEXT PRIMARY KEY, value TEXT, rev INTEGER);
      INSERT INTO agent_choice VALUES ('main','tool/account:model',0);
      CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT);`);
  } finally { db.close(); }
  return home;
}

async function expectHolderExit(holder: Holder): Promise<void> {
  const { code, signal } = await withTimeout(holder.exited, 10000, 'the lock holder to exit');
  assert.equal(signal, null, `holder was killed: ${holder.stderr()}`);
  assert.equal(code, 0, `holder failed: ${holder.stderr()}`);
}

// the daemon runs this check before its store is open. With no busy wait, a database another
// connection held for a moment (a restart right after kill -9, a CLI writing) failed it at once with
// 「database is locked」 and the daemon exited. It now waits as the store does.
test('the migration check waits for a database held for a moment instead of failing the start', { timeout: 30000 }, async t => {
  const home = stubHome(t, false);
  const holder = await holdDatabase(t, home, 750);
  holder.release();
  const started = Date.now();
  assert.doesNotThrow(() => assertAccountMigrationComplete(home));
  const waited = Date.now() - started;
  assert.ok(waited >= 500, `the check returned after ${waited}ms instead of waiting for the lock`);
  await expectHolderExit(holder);
});

test('reading the active agent choice waits for a database held for a moment', { timeout: 30000 }, async t => {
  const home = stubHome(t, true);
  const holder = await holdDatabase(t, home, 750);
  holder.release();
  const started = Date.now();
  let config: ReturnType<typeof activeAgentConfig> | undefined;
  assert.doesNotThrow(() => { config = activeAgentConfig(RAW, home); });
  const waited = Date.now() - started;
  assert.ok(waited >= 500, `the read returned after ${waited}ms instead of waiting for the lock`);
  assert.equal((config!.agent as Record<string, unknown>).kind, 'codex');
  assert.equal((config!.agent as Record<string, unknown>).model, 'model');
  await expectHolderExit(holder);
});

for (const [name, check] of [
  ['the migration check', (home: string) => assertAccountMigrationComplete(home)],
  ['reading the active agent choice', (home: string) => activeAgentConfig(RAW, home)],
] as const) test(`${name} reports busy after a database stays locked past the five second wait`, { timeout: 30000 }, async t => {
  const home = stubHome(t, name !== 'the migration check');
  const holder = await holdDatabase(t, home, 0);
  const started = Date.now();
  assert.throws(() => check(home), /database is locked|SQLITE_BUSY|busy/i);
  const waited = Date.now() - started;
  assert.ok(waited >= 4000, `the check gave up after ${waited}ms instead of waiting about five seconds`);
  holder.release();
  await expectHolderExit(holder);
});
