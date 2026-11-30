// The daemon liveness watchdog: a stuck main thread is killed from the
// worker thread, the marker it leaves becomes one Heya alert on the next start,
// a healthy daemon and a sleeping Mac are not killed.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store/index.ts';
import { DEFAULT_WATCHDOG_TIMEOUT_MS, WATCHDOG_MARKER, armWatchdogAfterStart, readWatchdogMarker, startWatchdog, watchdogPath, watchdogSettings } from '../src/daemon/watchdog.ts';
import { homeWithConfig, start, waitFor } from './prelaunch-helpers.ts';

const WATCHDOG = join(process.cwd(), 'src/daemon/watchdog.ts');

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-watchdog-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

// A real child process running only the watchdog and the named behaviour.
function child(t: TestContext, home: string, body: string, armed = true) {
  const driver = join(home, 'driver.ts');
  writeFileSync(driver, `import { startWatchdog } from ${JSON.stringify(WATCHDOG)};
const w = startWatchdog(process.env.HEYA_HOME!, { timeoutMs: 400, checkMs: 100, enabled: true, armed: ${armed} });
${body}
`);
  const running = start(home, driver);
  t.after(async () => { running.child.kill('SIGKILL'); await running.exited; });
  return running;
}

async function exitWithin(running: ReturnType<typeof start>, ms: number) {
  return Promise.race([running.exited, delay(ms).then(() => undefined)]);
}

test('the marker names the stall and turns into one Heya alert, then goes', t => {
  const home = fixture(t), marker = watchdogPath(home), now = 1_791_000_000_000;
  writeFileSync(marker, JSON.stringify({ at: now - 5_000, stalledMs: 130_000, pid: 42 }));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  store.setEventOutlets({ ownerUserId: '111' });

  assert.deepEqual(readWatchdogMarker(home), { at: now - 5_000, stalledMs: 130_000, pid: 42 });
  const result = armWatchdogAfterStart(store, home, 'app', now);
  assert.equal(result?.status, 'queued');
  assert.equal(existsSync(marker), false, 'the marker is cleared after the alert');
  const rows = store.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.to, 'app');
  assert.match(rows[0]!.content, /Heya 后台卡住.*130 秒.*已自动重启/s);
  assert.doesNotMatch(rows[0]!.content, /\bheya\b|daemon/);
  // The same start does not tell twice.
  assert.equal(armWatchdogAfterStart(store, home, 'app', now + 1), undefined);
  assert.equal(store.list().length, 1);
});

test('an alert held back by the hourly limit keeps the marker for the next start', t => {
  const home = fixture(t), now = 1_791_000_000_000;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  store.setEventOutlets({ ownerUserId: '111' });
  let last: ReturnType<typeof armWatchdogAfterStart>;
  for (let i = 0; i < 30 && last?.status !== 'rate-limited'; i++) {
    writeFileSync(watchdogPath(home), JSON.stringify({ at: now + i * 1_000, stalledMs: 130_000, pid: 42 }));
    last = armWatchdogAfterStart(store, home, 'app', now + i);
  }
  assert.equal(last?.status, 'rate-limited');
  assert.equal(existsSync(watchdogPath(home)), true);
});

test('a half-written marker is ignored and removed; off and the timeout are configurable', t => {
  const home = fixture(t);
  writeFileSync(watchdogPath(home), '{"at":');
  assert.equal(readWatchdogMarker(home), undefined);
  assert.equal(existsSync(watchdogPath(home)), false);
  assert.deepEqual(watchdogSettings({}), { enabled: true, timeoutMs: DEFAULT_WATCHDOG_TIMEOUT_MS });
  assert.deepEqual(watchdogSettings({ HEYA_WATCHDOG: 'off' }), { enabled: false, timeoutMs: DEFAULT_WATCHDOG_TIMEOUT_MS });
  assert.deepEqual(watchdogSettings({ HEYA_WATCHDOG: '0', HEYA_WATCHDOG_TIMEOUT_MS: '45000' }), { enabled: false, timeoutMs: 45_000 });
  assert.deepEqual(watchdogSettings({ HEYA_WATCHDOG_TIMEOUT_MS: '250' }), { enabled: true, timeoutMs: DEFAULT_WATCHDOG_TIMEOUT_MS });
  const off = startWatchdog(home, { enabled: false });
  off.beat(); off.stop();
  assert.equal(existsSync(watchdogPath(home)), false);
});

test('a healthy daemon keeps running and leaves no marker', { timeout: 15_000 }, async t => {
  const home = fixture(t);
  const running = child(t, home, 'setTimeout(() => { w.stop(); process.exit(0); }, 1200);');
  const result = await exitWithin(running, 6_000);
  assert.deepEqual(result, { code: 0, signal: null });
  assert.equal(existsSync(watchdogPath(home)), false);
  assert.doesNotMatch(running.stderr(), /watchdog: main thread stuck/);
});

test('a main thread blocked past the limit is killed and leaves a marker', { timeout: 15_000 }, async t => {
  const home = fixture(t);
  // The timer starts the block; no heartbeat can run while it spins.
  const running = child(t, home, 'setTimeout(() => { const end = Date.now() + 2500; while (Date.now() < end) {} }, 100);');
  const result = await exitWithin(running, 6_000);
  assert.ok(result !== undefined, 'the stuck process exits');
  assert.ok(result.signal === 'SIGKILL' || result.code !== 0, `not a successful exit: ${JSON.stringify(result)}`);
  assert.match(running.stderr(), /daemon: watchdog: main thread stuck for \d+\.\d s without a heartbeat/);
  assert.match(running.stderr(), /killing the process so it is restarted/);
  const marker = JSON.parse(readFileSync(watchdogPath(home), 'utf8')) as { at: number; stalledMs: number; pid: number };
  assert.ok(marker.stalledMs >= 400, `the marker says how long: ${marker.stalledMs}`);
  assert.equal(marker.pid, running.child.pid);
});

test('startup is not watched: a long block before arm() survives, one after it is killed', { timeout: 15_000 }, async t => {
  const home = fixture(t);
  // The daemon arms once its store is open; a migration before that may take long.
  const running = child(t, home, `const block = (ms: number) => { const end = Date.now() + ms; while (Date.now() < end) {} };
setTimeout(() => { block(1500); console.error('survived startup'); w.arm(); setTimeout(() => block(2500), 100); }, 100);`, false);
  const result = await exitWithin(running, 8_000);
  assert.ok(result !== undefined && (result.signal === 'SIGKILL' || result.code !== 0), `killed after arming: ${JSON.stringify(result)}`);
  assert.match(running.stderr(), /survived startup[\s\S]*watchdog: main thread stuck/);
});

test('a sleeping Mac does not count, and a later real stall still kills', { timeout: 20_000 }, async t => {
  const home = fixture(t);
  // After the sleep the main thread blocks once more, so this also proves the
  // sleep interval is not carried into later stall measurements.
  const running = child(t, home, `setTimeout(() => { const end = Date.now() + 800; while (Date.now() < end) {} }, 2500);
setTimeout(() => { w.stop(); process.exit(0); }, 6000);`);
  await delay(300);
  // SIGSTOP stops every thread, as a machine sleep does: the worker's timer
  // stops too, and that interval must not count against the main thread.
  process.kill(running.child.pid!, 'SIGSTOP');
  await delay(1_600);
  const resumed = Date.now();
  process.kill(running.child.pid!, 'SIGCONT');
  const result = await exitWithin(running, 5_000);
  assert.ok(result !== undefined, 'the later 800 ms block is detected');
  assert.ok(result.signal === 'SIGKILL' || result.code !== 0, `not a successful exit: ${JSON.stringify(result)}`);
  assert.ok(Date.now() - resumed >= 500, 'the 1.6 s sleep did not count as a stall');
  assert.match(running.stderr(), /watchdog: main thread stuck/);
  assert.equal(existsSync(watchdogPath(home)), true);
});

test('the next real daemon start turns the marker into one alert and removes it', { timeout: 40_000 }, async t => {
  const home = homeWithConfig();
  writeFileSync(join(home, WATCHDOG_MARKER), JSON.stringify({ at: Date.now() - 5_000, stalledMs: 130_000, pid: 1 }));
  const running = start(home);
  t.after(async () => { running.child.kill('SIGKILL'); await running.exited; rmSync(home, { recursive: true, force: true }); });
  await waitFor(() => {
    try {
      const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
      // The alert goes in first and the marker after it (armWatchdogAfterStart), so seeing the alert alone
      // could be a moment early.
      try { return Number((db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n) > 0 && !existsSync(join(home, WATCHDOG_MARKER)); } finally { db.close(); }
    } catch { return false; }
  }, 25_000);
  assert.equal(existsSync(join(home, WATCHDOG_MARKER)), false);
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
  try {
    const row = db.prepare('SELECT content FROM outbox').get() as { content: string };
    assert.match(row.content, /Heya 后台卡住了 130 秒，已自动重启。/);
    assert.doesNotMatch(row.content, /\bheya\b|daemon/);
  } finally { db.close(); }
});
