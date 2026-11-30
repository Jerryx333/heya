import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from '../src/daemon/lock.ts';
import { busy, restartIfIdle } from '../src/daemon/restart.ts';
import { Store } from '../src/store/index.ts';

const NOW = 1_792_713_600_000, PID = 4242;
function fixture(t: TestContext, running = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-daemon-restart-'));
  const store = new Store(join(home, 'heya.db'));
  const meta = store.db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)');
  meta.run('startedAt', JSON.stringify('old'));
  meta.run('pid', JSON.stringify(PID));
  // Only the columns the counts read; the real tables carry much more.
  store.db.exec(`PRAGMA foreign_keys=OFF; DROP TABLE agent_requests; DROP TABLE approvals; DROP TABLE agent_questions;
    CREATE TABLE agent_requests (status TEXT); CREATE TABLE approvals (status TEXT, tool TEXT, expiresAt INTEGER);
    CREATE TABLE agent_questions (status TEXT, expiresAt INTEGER);`);
  const release = running ? acquireLock(join(home, 'daemon.lock')) : () => {};
  t.after(() => { release(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const lines: string[] = [];
  let kicked = 0, launchdPid: number | null = PID, reports = true;
  const deps = { now: () => NOW, out: (line: string) => lines.push(line), err: (line: string) => lines.push(line), waitMs: 5, pollMs: 1,
    launchdPid: () => launchdPid,
    kickstart: () => { kicked++; if (reports) meta.run('startedAt', JSON.stringify('new')); } };
  const request = (status: string) => store.db.prepare('INSERT INTO agent_requests(status) VALUES (?)').run(status);
  const waiting = (table: 'approvals' | 'agent_questions', status: string, expiresAt: number, tool = 'Bash') =>
    table === 'approvals'
      ? store.db.prepare('INSERT INTO approvals(status,tool,expiresAt) VALUES (?,?,?)').run(status, tool, expiresAt)
      : store.db.prepare('INSERT INTO agent_questions(status,expiresAt) VALUES (?,?)').run(status, expiresAt);
  return { home, deps, lines, request, waiting, db: store.db, kicked: () => kicked,
    setLaunchdPid: (pid: number | null) => { launchdPid = pid; }, neverReports: () => { reports = false; } };
}
type Fixture = ReturnType<typeof fixture>;

test('restarts an idle daemon and reports the new startedAt', async t => {
  const f = fixture(t);
  assert.equal(await restartIfIdle(f.home, f.deps), 0);
  assert.equal(f.kicked(), 1);
  assert.deepEqual(f.lines, ['daemon restart: 已重启，startedAt new']);
});

test('each kind of waiting work alone keeps the daemon running', async t => {
  for (const [name, add, said] of [
    ['sending', (f: Fixture) => f.request('sending'), '1 条消息在发送'],
    ['approval', (f: Fixture) => f.waiting('approvals', 'pending', NOW + 60_000), '1 个审批等用户批'],
    ['question', (f: Fixture) => f.waiting('agent_questions', 'pending', NOW + 1), '1 个提问等用户答'],
  ] as const) {
    await t.test(name, async t => {
      const f = fixture(t);
      add(f);
      assert.equal(await restartIfIdle(f.home, f.deps), 1);
      assert.equal(f.kicked(), 0);
      assert.deepEqual(f.lines, [`daemon restart: 不空闲，没有重启：${said}`]);
    });
  }
});

test('finished, expired and just-expired work does not block', async t => {
  const f = fixture(t);
  f.request('sent');
  f.waiting('approvals', 'pending', NOW);
  f.waiting('approvals', 'approved', NOW + 60_000);
  f.waiting('agent_questions', 'pending', NOW - 1);
  f.waiting('agent_questions', 'answered', NOW + 60_000);
  assert.equal(await restartIfIdle(f.home, f.deps), 0);
  assert.equal(f.kicked(), 1);
});

test('refuses when launchd runs a different daemon than this HEYA_HOME', async t => {
  for (const pid of [PID + 1, null]) {
    await t.test(String(pid), async t => {
      const f = fixture(t);
      f.setLaunchdPid(pid);
      assert.equal(await restartIfIdle(f.home, f.deps), 1);
      assert.equal(f.kicked(), 0);
      assert.match(f.lines.join('\n'), /不是 launchd 的 ai\.heya\.daemon/);
    });
  }
});

test('gives up, without looping forever, when the new daemon never reports', async t => {
  const f = fixture(t);
  f.neverReports();
  assert.equal(await restartIfIdle(f.home, f.deps), 1);
  assert.equal(f.kicked(), 1);
  assert.match(f.lines.join('\n'), /还没报到/);
});

// A pending free-source consent card is stored like an approval but survives restarts
// (voidAgentApprovals only expires callId 'agent:%'), so it must not hold the restart back.
test('a pending free-source consent card does not block the restart', async t => {
  const f = fixture(t);
  f.waiting('approvals', 'pending', NOW + 7 * 86400_000, 'privacy-free');
  assert.equal(busy(f.db, NOW).approvals, 0);
  assert.equal(await restartIfIdle(f.home, f.deps), 0);
  assert.equal(f.kicked(), 1);
});

test('other pending approvals still count as work in the way', async t => {
  const f = fixture(t);
  f.waiting('approvals', 'pending', NOW + 60_000, 'privacy-free');
  f.waiting('approvals', 'pending', NOW + 60_000);
  assert.equal(busy(f.db, NOW).approvals, 1);
  assert.equal(await restartIfIdle(f.home, f.deps), 1);
  assert.equal(f.kicked(), 0);
  assert.deepEqual(f.lines, ['daemon restart: 不空闲，没有重启：1 个审批等用户批']);
});

test('does not start a daemon that is not running', async t => {
  const f = fixture(t, false);
  assert.equal(await restartIfIdle(f.home, f.deps), 1);
  assert.equal(f.kicked(), 0);
});
