import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ammo, AMMO_MAX, startCircleInbox } from '../src/channels/app/circle-throw.ts';
import type { Thrown } from '../src/cloud/circle.ts';

const home = (t: TestContext) => { const dir = mkdtempSync(join(tmpdir(), 'heya-throw-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const flush = () => new Promise(r => setImmediate(r));

test('ammo: each screen typed right is one, capped, kept; an older file with day/today is read', t => {
  const dir = home(t);
  writeFileSync(join(dir, 'circle-ammo.json'), JSON.stringify({ english: { count: 2, day: 20261112, today: 5 } }));
  const a = new Ammo(dir);
  assert.equal(a.count('english'), 2);
  a.earn('english'); assert.equal(a.count('english'), 3);
  for (let i = 0; i < 20; i++) a.earn('english');
  assert.equal(new Ammo(dir).count('english'), AMMO_MAX);
  for (let i = 0; i < AMMO_MAX; i++) assert.equal(a.take('english'), true);
  assert.equal(a.take('english'), false); assert.equal(a.count('english'), 0);
  a.earn('english'); assert.equal(new Ammo(dir).count('english'), 1);
  assert.equal(a.take('notes'), false);
});

test('inbox: asks only while a Heya is connected, shows each throw once across restarts, a batch that waited is late', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = home(t), sent: { items: string[]; late: boolean }[] = [];
  let clients = 0, asks = 0, now = 1_800_000_100_000;
  const box: Thrown[] = [{ id: 'a1', from: { key: 'k', name: 'example-user' }, item: 'egg', n: 1, at: now - 120_000 }];
  const deps = { home: dir, apps: () => ['english'], clients: () => clients, now: () => now,
    circle: { inbox: async () => { asks++; return { items: box, sent: [] }; } }, broadcast: (_app: string, items: Thrown[], late: boolean) => { sent.push({ items: items.map(i => i.id), late }); } };
  let stop = startCircleInbox(deps); t.after(() => stop());
  await flush(); t.mock.timers.tick(3000); await flush();
  assert.equal(asks, 0, 'no Heya, no asking');
  clients = 1; t.mock.timers.tick(3000); await flush();
  assert.deepEqual(sent, [{ items: ['a1'], late: true }]);
  box.push({ id: 'a2', from: { key: 'k', name: 'example-user' }, item: 'leaf', n: 1, at: now - 1000 });
  t.mock.timers.tick(3000); await flush();
  assert.deepEqual(sent.at(-1), { items: ['a2'], late: false });
  stop(); stop = startCircleInbox(deps); await flush(); t.mock.timers.tick(3000); await flush();
  assert.equal(sent.length, 2, 'a restart does not show them again');
  now += 26 * 3600_000; box.splice(0); box.push({ id: 'a3', from: { key: 'k', name: 'example-user' }, item: 'flower', n: 1, at: now });
  t.mock.timers.tick(3000); await flush();
  assert.deepEqual(sent.at(-1), { items: ['a3'], late: false });
});

test('batch ammo is atomic and refunds the entire rejected batch', t => {
  const a = new Ammo(home(t));
  a.refund('english', 10);
  assert.equal(a.take('english', 3), true); assert.equal(a.count('english'), 7);
  assert.equal(a.take('english', 10), false); assert.equal(a.count('english'), 7);
  a.refund('english', 3); assert.equal(a.take('english', 10), true);
  assert.equal(a.count('english'), 0);
});
