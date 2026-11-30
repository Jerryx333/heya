// an outage kept from before a restart is not told before the first polls ran,
// and a task idle on the silent computer is not marked an error until words go to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { Store } = await import("../src/store/index.ts");
const { Mover, LOST_MS, STARTUP_GRACE_MS } = await import("../src/computers/move.ts");
const { buildGuard } = await import("../src/agent/guard.ts");

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-lost-startup-'));
  const a = new Store(join(dir, 'heya.db'));
  a.setEventOutlets({ ownerUserId: 'owner' });
  // Made by Handoff in the daemon.
  a.db.exec('CREATE TABLE IF NOT EXISTS computer_away (task INTEGER PRIMARY KEY, peer TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, remote INTEGER, refused TEXT, at INTEGER NOT NULL, stateSeq INTEGER NOT NULL DEFAULT 0, since INTEGER)');
  t.after(() => { a.close(); rmSync(dir, { recursive: true, force: true }); });
  const clock = { now: 10_000_000 };
  const rows = [{ id: 'B', name: 'mac-b', mode: 'peer', error: 'unreachable' }];
  const make = () => new Mover({ policy: () => buildGuard({}, [], 60_000), store: a, now: () => clock.now, log: () => {}, kinds: ['claude'], kick: () => {}, poke: () => {},
    dirty: () => false, self: () => ({}) as any, computers: () => rows as any, stop: async () => false });
  const told = (task: number) => (a.db.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE content LIKE '%连不上了%' AND json_extract(provenance,'$.task')=?").get(task) as { n: number }).n;
  return { a, clock, make, told };
}

test('a restart does not tell an outage kept from before it until its first polls had time', t => {
  const { a, clock, make, told } = setup(t);
  const task = a.createAgentTask({ title: 'x', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', clock.now);
  assert.equal(a.agentTask(task.id)!.status, 'running');
  // The old daemon saw B go quiet, then both Macs updated and restarted 5 min later.
  const before = make(); before.watch();
  clock.now += 5 * 60_000;
  const after = make();
  clock.now += 6_000; after.watch(); // 6 s in: the outage is over 5 min old, nothing asked yet
  assert.equal(told(task.id), 0, 'not before the first polls');
  clock.now += STARTUP_GRACE_MS; after.watch();
  assert.equal(told(task.id), 1, 'still quiet a minute in: told');
});

test('a task idle on a silent computer is not marked an error; words sent to it are', t => {
  const { a, clock, make, told } = setup(t);
  const task = a.createAgentTask({ title: 'idle', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', clock.now);
  a.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  a.db.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  const mover = make(); mover.watch();
  clock.now += LOST_MS + STARTUP_GRACE_MS; mover.watch();
  assert.equal(told(task.id), 0, 'nothing of it is waiting on B');
  a.sendAgentTask(task.id, '查看进度', clock.now);
  mover.watch();
  assert.equal(told(task.id), 1, 'once words wait on B, it is told');
});

test('an idle task sent to a computer that has not taken it yet is told when that computer goes quiet', t => {
  const { a, clock, make, told } = setup(t);
  const task = a.createAgentTask({ title: 'idle move', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', clock.now);
  a.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  a.db.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  a.db.prepare('INSERT INTO computer_away(task,peer,epoch,remote,refused,at) VALUES (?,?,1,NULL,NULL,?)').run(task.id, 'B', clock.now);
  const mover = make(); mover.watch();
  clock.now += LOST_MS + STARTUP_GRACE_MS; mover.watch(); mover.watch();
  assert.equal(told(task.id), 1, 'its start waits on B');
  a.db.prepare('UPDATE computer_away SET remote=7 WHERE task=?').run(task.id);
  const other = a.createAgentTask({ title: 'idle taken', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', clock.now);
  a.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${other.id}`);
  a.db.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(other.id);
  a.db.prepare('INSERT INTO computer_away(task,peer,epoch,remote,refused,at) VALUES (?,?,1,8,NULL,?)').run(other.id, 'B', clock.now);
  mover.watch();
  assert.equal(told(other.id), 0, 'taken there and idle: not an error');
});
