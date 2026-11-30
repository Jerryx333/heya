import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, utimesSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CircleInboxState } from '../src/channels/app/circle-state.ts';
import { startCircleInbox } from '../src/channels/app/circle-throw.ts';
import { CircleClient, type Thrown, type Sent } from '../src/cloud/circle.ts';
import { newKeys, writeCloudIdentity } from '../src/cloud/identity.ts';
import type { SseConnection, SseFrame } from '../src/channels/app/sse.ts';
const flush = () => new Promise(r => setImmediate(r));

test('v2 replays only to new capable streams; playback and receipts persist and retry', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const home = mkdtempSync(join(tmpdir(), 'circle-v2-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = 1_800_000_000_000;
  let state = new CircleInboxState(home, () => now), fail = true, calls = 0;
  const frames: SseFrame[] = [], broadcasts: Thrown[][] = [], receipts: Sent[][] = [];
  const stream = (): SseConnection => ({ deviceId: 'new', closed: false, writable: true,
    send: f => { frames.push(f); return true; }, close() {}, end() {} });
  let connections = [stream()];
  const item: Thrown = { id: 'a'.repeat(16), from: { key: 'peer', name: 'A' }, item: 'coffee', n: 3, at: now };
  const sent: Sent = { id: 'b'.repeat(16), to: item.from, item: 'egg', n: 10, at: now, seen: now };
  const circle = { inbox: async () => ({ items: [item], sent: [sent] }), seen: async (app: string, ids: string[]) => {
    assert.equal(app, 'english'); assert.deepEqual(ids, [item.id]); calls++; if (fail) throw Error('offline');
  } };
  const deps = () => ({ home, circle, apps: () => ['english'], clients: () => 2, state, now: () => now,
    connections: () => connections, broadcast: (_: string, items: Thrown[]) => broadcasts.push(items),
    receipts: (_: string, items: Sent[]) => receipts.push(items) });
  let stop = startCircleInbox(deps()); t.after(() => stop()); await flush();
  assert.equal(broadcasts.length, 1); assert.equal(receipts.length, 1); assert.equal(calls, 0);
  t.mock.timers.tick(3000); await flush(); assert.equal(frames.length, 0);
  connections.push(stream()); t.mock.timers.tick(3000); await flush();
  assert.equal(frames.length, 1); assert.equal((frames[0]!.data as any).late, true);
  assert.equal(broadcasts.length, 1, 'old stream did not receive replay');
  stop(); state = new CircleInboxState(home, () => now); connections = [stream()];
  stop = startCircleInbox(deps()); await flush(); assert.equal(frames.length, 2);
  state.ack('english', [item.id, 'unknown']); await state.flush('english', ids => circle.seen('english', ids));
  assert.equal(calls, 1); assert.equal(state.log('english').filter(r => r.dir === 'in').length, 1);
  assert.equal(state.log('english').filter(r => r.dir === 'out').length, 1);
  stop(); state = new CircleInboxState(home, () => now); connections = [stream()]; fail = false;
  stop = startCircleInbox(deps()); await flush();
  assert.equal(calls, 2); assert.equal(frames.length, 2); assert.equal(receipts.length, 1);
  t.mock.timers.tick(3000); await flush(); assert.equal(calls, 2);
});

test('cloud adapter accepts legacy inbox, filters unknown items, preserves counts/gifts/seen', async t => {
  const home = mkdtempSync(join(tmpdir(), 'circle-client-v2-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const keys = newKeys();
  writeCloudIdentity(join(home, 'cloud.json'), { ...keys, account: 'u_' + 'a'.repeat(22), device: 'd_' + 'b'.repeat(22),
    nodes: [{ id: 'fake', api: 'https://fake.invalid', ws: 'wss://fake.invalid' }] });
  const bodies: unknown[] = [];
  const old = { id: 'a'.repeat(16), from: { key: 'peer', name: 'A' }, item: 'egg', at: 123 };
  const client = new CircleClient(home, async (url, init) => {
    if (init?.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return new Response(null, { status: 204 }); }
    if (String(url).includes('/inbox')) return Response.json({ items: [old, { ...old, id: 'new', item: 'coffee', n: 7 }, { ...old, n: 11 }, { ...old, n: 1.5 }, { ...old, item: 'unknown' }],
      sent: [{ id: 'out', to: old.from, item: 'flower', n: 10, at: 123, seen: 456 }] });
    return Response.json({ me: { gifts: { coffee: 3 } }, peers: [{ gifts: { flower: 10 } }] });
  });
  t.after(() => client.stop());
  const box = await client.inbox('english'); assert.equal(box.items.length, 2); assert.equal(box.items[0]?.n, 1);
  assert.equal(box.items[1]?.n, 7); assert.equal(box.sent[0]?.seen, 456);
  assert.deepEqual((await client.view('english', true)).me?.gifts, { coffee: 3 });
  await client.throw('english', 'peer', 'egg', old.id); await client.throw('english', 'peer', 'coffee', 'new', 3);
  await client.seen('english', [old.id]);
  assert.deepEqual(bodies, [{ app: 'english', to: 'peer', item: 'egg', id: old.id, n: 1 },
    { app: 'english', to: 'peer', item: 'coffee', id: 'new', n: 3 }, { app: 'english', ids: [old.id] }]);
  assert.ok(!JSON.stringify(bodies).includes(keys.deviceKey));
});

test('legacy wire without n or seen remains one throw and is never replayed', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const home = mkdtempSync(join(tmpdir(), 'circle-legacy-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const keys = newKeys();
  writeCloudIdentity(join(home, 'cloud.json'), { ...keys, account: 'u_' + 'a'.repeat(22), device: 'd_' + 'b'.repeat(22),
    nodes: [{ id: 'fake', api: 'https://fake.invalid', ws: 'wss://fake.invalid' }] });
  // Contract fixture for the cloud maintained in the other repository: old
  // heya's unchanged POST has no n, and old Heya never calls seen.
  const oldRequest = { app: 'english', to: '0123456789ab', item: 'egg', id: 'a'.repeat(16) };
  const wire: string[] = [];
  const cloud: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname; wire.push(path);
    if (path === '/v1/circle/throw') {
      const body = JSON.parse(String(init?.body)); assert.ok(!('n' in body));
      assert.deepEqual(body, oldRequest); return new Response(null, { status: 204 });
    }
    if (path === '/v1/circle/seen') return new Response(null, { status: 204 });
    assert.equal(path, '/v1/circle/inbox');
    return Response.json({ items: [{ id: oldRequest.id, from: { key: 'peer', name: 'A' }, item: 'egg', at: Date.now(), n: 1 }], sent: [] });
  };
  assert.equal((await cloud('https://fake.invalid/v1/circle/throw', { method: 'POST', body: JSON.stringify(oldRequest) })).status, 204);
  const client = new CircleClient(home, cloud); t.after(() => client.stop());
  let delivered = 0;
  const deps = { home, circle: client, apps: () => ['english'], clients: () => 1,
    broadcast: (_: string, items: Thrown[]) => { delivered++; assert.equal(items[0]?.n, 1); } };
  let stop = startCircleInbox(deps); t.after(() => stop()); await flush();
  stop(); stop = startCircleInbox(deps); await flush();t.mock.timers.tick(3000);await flush();
  assert.equal(delivered, 1);assert.equal(wire.filter(p => p === '/v1/circle/seen').length, 1);
});

test('identical inbox ticks do not rewrite persisted receipts', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const home = mkdtempSync(join(tmpdir(), 'circle-807-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sent: Sent = { id: 'b'.repeat(16), to: { key: 'peer', name: 'A' }, item: 'egg', n: 1, at: Date.now(), seen: Date.now() };
  const stop = startCircleInbox({ home, circle: { inbox: async () => ({ items: [], sent: [sent] }) },
    apps: () => ['english'], clients: () => 1, broadcast() {} });
  t.after(stop); await flush();
  const path = join(home, 'circle-inbox.json');
  utimesSync(path, 1000, 1000);
  const before = statSync(path).mtimeMs;
  t.mock.timers.tick(3000); await flush();
  assert.equal(statSync(path).mtimeMs, before);
});

test('design records the accepted restart-before-seen replay window', () => {
  const design = readFileSync(new URL('../docs/design/english-throw-v2.md', import.meta.url), 'utf8');
  assert.match(design, /## 已知限制/);
  assert.match(design, /播完、seen 还没发出去时退出 Heya，下次启动会再播一遍/);
  assert.match(design, /窗口不到 1 秒，接受/);
});
