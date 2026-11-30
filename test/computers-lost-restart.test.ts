// one continuous outage across daemon restarts is told once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { Store } = await import("../src/store/index.ts");
const { Mover, LOST_MS } = await import("../src/computers/move.ts");
const { buildGuard } = await import("../src/agent/guard.ts");

test('a lost computer is told once per outage, restarts or not', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-lost-'));
  const a = new Store(join(dir, 'heya.db'));
  a.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { a.close(); rmSync(dir, { recursive: true, force: true }); });
  let now = 10_000_000;
  const task = a.createAgentTask({ title: 'x', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', now);
  // Directory after a restart: the row is known, no reading, no lastOk (memory only).
  const rows = [{ id: 'B', name: 'mac-b', mode: 'peer', error: 'unreachable' }];
  const make = () => new Mover({ policy: () => buildGuard({}, [], 60_000), store: a, now: () => now, log: () => {}, kinds: ['claude'], kick: () => {}, poke: () => {},
    dirty: () => false, self: () => ({}) as any, computers: () => rows as any, stop: async () => false });
  const count = () => (a.db.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE content LIKE '%连不上了%'").get() as { n: number }).n;
  for (let restart = 0; restart < 3; restart++) {
    const mover = make();
    mover.watch(); now += LOST_MS + 1_000; mover.watch(); mover.watch();
    now += 60_000;
  }
  assert.equal(count(), 1, 'one outage should be told once');
  void task;
});
