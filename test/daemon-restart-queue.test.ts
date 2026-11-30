import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { hashAgentToken } from '../src/agent/token.ts';
import { acquireLock } from '../src/daemon/lock.ts';
import { RESTART_DUE, RESTART_GAP_MS, RestartQueue, requestRestart, restartDueAt, restartStatus } from '../src/daemon/restart-queue.ts';
import { status } from '../src/daemon/status.ts';
import { addRestartRequest, openRestartRequests } from '../src/store/restart-requests.ts';
import { Store } from '../src/store/index.ts';
import { homeWithConfig, start, waitFor } from './prelaunch-helpers.ts';

// Batched restarts: requests are recorded; the daemon restarts once for all of them,
// RESTART_GAP_MS after it started and only idle.

const T0 = 1_792_713_600_000, MIN = 60_000, PID = 4242;

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-restart-queue-'));
  const store = new Store(join(home, 'heya.db'));
  const meta = store.db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)');
  meta.run('startedAt', JSON.stringify(new Date(T0).toISOString()));
  meta.run('pid', JSON.stringify(PID));
  const release = acquireLock(join(home, 'daemon.lock'));
  t.after(() => { release(); store.close(); rmSync(home, { recursive: true, force: true }); });
  let clock = T0;
  const log: string[] = [], said: string[] = [];
  let restarts = 0;
  const queue = () => new RestartQueue({ db: store.db, now: () => clock, startedAt: T0, log: line => log.push(line), restart: () => { restarts++; } });
  const deps = { now: () => clock, launchdPid: () => PID, clock: (ms: number) => new Date(ms).toISOString().slice(11, 16),
    out: (line: string) => said.push(line), err: (line: string) => said.push(line), waitMs: 50, pollMs: 5 };
  return { home, store, log, said, deps, queue, restarts: () => restarts, at: (ms: number) => { clock = ms; } };
}

test('five requests in two minutes make one restart, 15 minutes after the start', async t => {
  const f = fixture(t), q = f.queue();
  for (let i = 0; i < 5; i++) {
    f.at(T0 + 3 * MIN + i * 30_000);
    assert.equal(await requestRestart(f.home, f.deps, false), 0);
  }
  assert.equal(openRestartRequests(f.store.db).length, 5);
  assert.match(f.said[0]!, /^daemon restart: 已记下，统一重启时生效：最早 00:15。/);
  // Every 30 seconds for 20 minutes, as the daemon looks.
  const fired: number[] = [];
  for (let at = T0; at <= T0 + 20 * MIN; at += 30_000) { f.at(at); if (q.check() && !fired.length) fired.push(at); }
  assert.equal(f.restarts(), 1);
  assert.deepEqual(fired, [T0 + RESTART_GAP_MS]);
  assert.deepEqual(f.log, [`${new Date(T0 + RESTART_GAP_MS).toISOString()} restart: restarting for 5 request(s) from 终端`]);
});

test('nothing asked, no restart', t => {
  const f = fixture(t), q = f.queue();
  f.at(T0 + 60 * MIN);
  assert.equal(q.check(), false);
  assert.equal(f.restarts(), 0);
});

test('a request long after the start restarts at the next look', async t => {
  const f = fixture(t), q = f.queue();
  f.at(T0 + 40 * MIN);
  await requestRestart(f.home, f.deps, false);
  assert.equal(q.check(), true);
  assert.equal(f.restarts(), 1);
  assert.equal(restartDueAt(T0, openRestartRequests(f.store.db)), T0 + 40 * MIN);
});

test('busy keeps the request until idle, and says why once', async t => {
  const f = fixture(t), q = f.queue();
  f.store.db.prepare(`INSERT INTO approvals(id,callId,tool,argsDigest,preview,status,createdAt,expiresAt)
    VALUES ('a1','c1','Bash','d','p','pending',?,?)`).run(T0, T0 + 120 * MIN);
  f.at(T0 + MIN);
  await requestRestart(f.home, f.deps, false);
  assert.match(f.said[0]!, /现在不空闲（1 个审批等用户批），空闲了才重启/);
  for (const m of [16, 17, 18]) { f.at(T0 + m * MIN); assert.equal(q.check(), false); }
  assert.equal(f.restarts(), 0);
  assert.equal(f.log.length, 1);
  assert.match(f.log[0]!, /restart: 1 request\(s\) due, waiting: 1 个审批等用户批$/);
  f.store.db.prepare(`UPDATE approvals SET status='approved'`).run();
  f.at(T0 + 19 * MIN);
  assert.equal(q.check(), true);
  assert.equal(f.restarts(), 1);
});

test('deploy --now defers to an ordinary restart when the owner is busy', async t => {
  const f = fixture(t);
  f.store.db.prepare(`INSERT INTO approvals(id,callId,tool,argsDigest,preview,status,createdAt,expiresAt)
    VALUES ('a1','c1','Bash','d','p','pending',?,?)`).run(T0, T0 + 120 * MIN);
  let deferred = 0;
  const immediate = { ...f.deps, immediate: true };
  assert.equal(await requestRestart(f.home, immediate, false), 1);
  assert.equal(openRestartRequests(f.store.db).length, 0);
  assert.equal(await requestRestart(f.home, { ...immediate, deferImmediate: () => { deferred++; } }, false), 0);
  assert.equal(deferred, 1);
  assert.equal(openRestartRequests(f.store.db).length, 1);
  const q = f.queue();
  f.store.db.exec("UPDATE approvals SET status='approved'");
  f.at(T0 + 5 * MIN);
  assert.equal(q.check(), false);
  f.at(T0 + RESTART_GAP_MS);
  assert.equal(q.check(), true);
});

test('a new start takes in the requests made before it, not those after', t => {
  const f = fixture(t);
  addRestartRequest(f.store.db, T0 - 2 * MIN, 'task:1');
  addRestartRequest(f.store.db, T0 - MIN, 'task:2');
  addRestartRequest(f.store.db, T0 + 1, 'task:3');
  f.queue();
  assert.deepEqual(openRestartRequests(f.store.db).map(r => r.who), ['task:3']);
  assert.match(f.log[0]!, /restart: this start took in 2 restart request\(s\) from task:1, task:2$/);
  assert.deepEqual(restartStatus(f.store.db, new Date(T0).toISOString()), { waiting: 1, dueAt: new Date(T0 + RESTART_GAP_MS).toISOString() });
});

test('the request names the task whose token asked', async t => {
  const f = fixture(t);
  f.store.db.exec('PRAGMA foreign_keys=OFF; DROP TABLE agent_sessions; CREATE TABLE agent_sessions (logical TEXT, tokenHash TEXT)');
  f.store.db.prepare('INSERT INTO agent_sessions VALUES (?,?)').run('task:769', hashAgentToken('secret-token-xyz'));
  await requestRestart(f.home, { ...f.deps, token: 'secret-token-xyz' }, false);
  assert.deepEqual(openRestartRequests(f.store.db).map(r => r.who), ['task:769']);
  assert.doesNotMatch(f.said.join('\n'), /secret-token-xyz/);
});

test('refuses a daemon that is not running or not launchd\'s, recording nothing', async t => {
  const f = fixture(t);
  assert.equal(await requestRestart(f.home, { ...f.deps, launchdPid: () => PID + 1 }, false), 1);
  assert.match(f.said.join('\n'), /不是 launchd 的 ai\.heya\.daemon/);
  const other = mkdtempSync(join(tmpdir(), 'heya-restart-queue-none-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  assert.equal(await requestRestart(other, f.deps, false), 1);
  assert.match(f.said.at(-1)!, /没在运行/);
  assert.equal(openRestartRequests(f.store.db).length, 0);
});

test('--wait returns once a new start took the request in, and gives up after its time', async t => {
  const f = fixture(t);
  const waiting = requestRestart(f.home, { ...f.deps, waitMs: 5_000 }, true);
  await delay(30);
  f.store.db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)').run('startedAt', JSON.stringify('new-start'));
  new RestartQueue({ db: f.store.db, now: () => Date.now(), startedAt: Date.now() + 1, log: () => {}, restart: () => {} });
  assert.equal(await waiting, 0);
  assert.equal(f.said.at(-1), 'daemon restart: 已重启，startedAt new-start');
  assert.equal(await requestRestart(f.home, f.deps, true), 1);
  assert.match(f.said.at(-1)!, /还没重启.*下次统一重启时生效/);
});

// The acceptance test: a real daemon, five requests, one restart by its log.
test('daemon: five requests, one restart, and the next start takes all five in', { timeout: 60_000 }, async t => {
  const home = homeWithConfig();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const offset = join(home, 'offset');
  writeFileSync(offset, '0');
  const driver = join(home, 'driver.ts');
  writeFileSync(driver, `import { readFileSync } from 'node:fs';
import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
await daemon(process.env.HEYA_HOME!, { restartCheckMs: 50, now: () => new Date(Date.now() + Number(readFileSync(${JSON.stringify(offset)}, 'utf8'))) });
`);
  const run = async () => {
    const child = start(home, driver);
    t.after(() => { if (child.child.exitCode === null && child.child.signalCode === null) child.child.kill('SIGKILL'); });
    await waitFor(() => { try { return status(home).running && status(home).pid === child.child.pid; } catch { return false; } });
    return child;
  };
  const first = await run();
  assert.ok(Object.hasOwn(status(home), 'commit'));
  const pid = first.child.pid!, said: string[] = [];
  const deps = { now: () => Date.now(), launchdPid: () => pid, clock: () => 'hh:mm', out: (l: string) => said.push(l), err: (l: string) => said.push(l) };
  for (let i = 0; i < 5; i++) { assert.equal(await requestRestart(home, deps, false), 0, said.join('\n')); await delay(40); }
  assert.equal(status(home).restart.waiting, 5);
  await delay(300);
  assert.equal(first.child.exitCode, null, `restarted before 15 minutes: ${first.stderr()}`);
  writeFileSync(offset, String(RESTART_GAP_MS + MIN));
  assert.deepEqual(await first.exited, { code: RESTART_DUE, signal: null });
  assert.equal(first.stderr().match(/restart: restarting for 5 request\(s\)/g)?.length, 1, first.stderr());

  writeFileSync(offset, '0');
  const second = await run();
  await waitFor(() => /this start took in 5 restart request\(s\)/.test(second.stderr()));
  assert.equal(status(home).restart.waiting, 0);
  writeFileSync(offset, String(RESTART_GAP_MS + MIN));
  await delay(300);
  assert.equal(second.child.exitCode, null, `restarted again with nothing asked: ${second.stderr()}`);
  second.child.kill('SIGTERM');
  assert.equal((await second.exited).code, 0);
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
  try { assert.equal(Number((db.prepare('SELECT count(*) AS n FROM restart_requests WHERE doneAt IS NOT NULL').get() as { n: number }).n), 5); } finally { db.close(); }
});
