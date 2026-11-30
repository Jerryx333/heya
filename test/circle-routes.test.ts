import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-11-04T15:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv';
const ACCESS_SECRET = 'fake-access-secret-5f2c';

import { EventEmitter } from 'node:events';
import { SseHub, type SseFrame } from '../src/channels/app/sse.ts';
import { startCircleInbox } from '../src/channels/app/circle-throw.ts';
import { CircleError } from '../src/cloud/circle.ts';
function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-plugins-'));
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.setEventOutlets({ ownerUserId: '111' });
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'iPhone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const logs: string[] = [];
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', log: line => logs.push(line), cloudPath: join(home, 'cloud.json'), plugins: [{ name: 'notes', url: 'http://127.0.0.1:9' }] });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  async function call(method: string, path: string, body?: string, extra: { unsigned?: boolean; headers?: Record<string, string> } = {}) {
    let status = 0, data: any, headers: Record<string, string | number> = {}, raw: Buffer = Buffer.alloc(0);
    const response = {
      json(code: number, value: unknown) { status = code; data = value; },
      error(code: number, error: string) { status = code; data = { error }; },
      raw: Object.assign(new EventEmitter(), { flushHeaders() {}, write() { return true; }, destroy() {}, writeHead(code: number, h: Record<string, string>) { status = code; headers = h; }, end(chunk: Buffer) { raw = chunk; } }),
    } as unknown as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method, path, pathname: url.pathname, query: url.searchParams, via: 'proxy', remoteAddress: '192.168.1.2',
      headers: { ...(extra.unsigned ? {} : signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: body ?? '' })),
        'cf-access-client-secret': ACCESS_SECRET, cookie: 'owner=1', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra.headers },
      body: Buffer.from(body ?? '') }, response, new AbortController().signal);
    if (raw.length) data = raw.toString('utf8').startsWith('{') ? JSON.parse(raw.toString('utf8')) : raw;
    return { status, data, headers };
  }
  return { call, logs, channel, home };
}


test('all circle routes require device signatures, unknown apps are 404, reads mark here', async t => {
  const { call, channel } = setup(t);
  let views = 0;
  t.mock.method(channel.circle!, 'view', async (app: string, here: boolean) => {
    assert.equal(app, 'notes'); assert.equal(here, true); views++; return { me: null, peers: [] };
  });
  for (const [method, path, body] of [['GET', '/api/circle?app=notes', undefined], ['POST', '/api/circle/profile', '{}'], ['POST', '/api/circle/prefs', '{"notifyStarts":false}']]) {
    assert.equal((await call(method!, path!, body, { unsigned: true })).status, 401);
  }
  assert.equal(views, 0);
  assert.equal((await call('GET', '/api/circle?app=missing')).status, 404);
  assert.equal((await call('GET', '/api/circle')).status, 404);
  assert.deepEqual((await call('GET', '/api/circle?app=notes')).data, { me: null, peers: [], prefs: { notifyStarts: true, onlineToast: 5 }, ammo: 0, log: [] });
  assert.equal((await call('GET', '/api/circle?app=notes&app=notes')).status, 400);
  assert.equal((await call('GET', '/api/circle?app=notes&here=1')).status, 400);
  assert.deepEqual((await call('POST', '/api/circle/prefs', '{"notifyStarts":false}')).data, { notifyStarts: false, onlineToast: 5 });
  assert.deepEqual((await call('POST', '/api/circle/prefs', '{"onlineToast":10}')).data, { notifyStarts: false, onlineToast: 10 });
  for (const bad of ['{"onlineToast":61}', '{"onlineToast":2.5}', '{"onlineToast":-1}', '{}', '{"notifyStarts":true,"x":1}']) assert.equal((await call('POST', '/api/circle/prefs', bad)).status, 400, bad);
  assert.equal((await call('GET', '/api/circle?app=notes')).data.prefs.notifyStarts, false);
  assert.equal((await call('POST', '/api/circle/prefs', '{"notifyStarts":1}')).status, 400);
  assert.equal((await call('POST', '/api/circle/prefs', '{}')).status, 400);
  assert.equal((await call('POST', '/api/circle/profile', '{"hidden":"yes"}')).status, 400);
  assert.equal((await call('POST', '/api/circle/profile', '{"text":"private"}')).status, 400);
  t.mock.method(channel.circle!, 'setProfile', async (p: unknown) => { assert.deepEqual(p, { name: '小王', hidden: true }); });
  assert.equal((await call('POST', '/api/circle/profile', '{"name":"小王","hidden":true}')).status, 200);
  t.mock.method(channel.circle!, 'setProfile', async () => { throw new CircleError(422, { error: 'bad-name' }); });
  assert.deepEqual((await call('POST', '/api/circle/profile', '{}')).data, { error: 'bad-name' });
  assert.equal((await call('POST', '/api/circle/profile', '{}')).status, 422);
  t.mock.method(channel.circle!, 'setProfile', async () => { throw new Error('private upstream error'); });
  assert.deepEqual((await call('POST', '/api/circle/profile', '{}')).data, { error: 'unavailable' });
  assert.equal((await call('POST', '/api/circle/profile', '{}')).status, 502);
});

test('throw takes one ammo, gives it back when the cloud refuses, and needs a known app, key and item', async t => {
  const { call, channel } = setup(t);
  const sent: unknown[] = [];
  let refuse = false;
  t.mock.method(channel.circle!, 'throw', async (...args: unknown[]) => { if (refuse) throw new CircleError(403, { error: 'closed' }); sent.push(args.slice(0, 3)); });
  t.mock.method(channel.circle!, 'view', async () => ({ me: null, peers: [] }));
  const body = (o: object) => JSON.stringify({ app: 'notes', to: '0123456789ab', item: 'egg', ...o });
  assert.deepEqual((await call('POST', '/api/circle/throw', body({}))).data, { error: 'no-ammo', ammo: 0 });
  assert.deepEqual(await call('POST', '/api/circle/earn', '{"app":"notes"}').then(r => [r.status, r.data]), [200, { ammo: 1 }]);
  assert.deepEqual((await call('POST', '/api/circle/earn', '{"app":"notes"}')).data, { ammo: 2 });
  for (const bad of ['{"app":"other"}', '{"app":"notes","n":5}', '{}']) assert.equal((await call('POST', '/api/circle/earn', bad)).status, 400, bad);
  assert.equal((await call('GET', '/api/circle?app=notes')).data.ammo, 2);
  assert.deepEqual(await call('POST', '/api/circle/throw', body({})).then(r => [r.status, r.data]), [200, { ammo: 1 }]);
  assert.deepEqual(sent, [['notes', '0123456789ab', 'egg']]);
  assert.equal((await call('POST', '/api/circle/throw', body({}))).status, 200, 'consecutive throw to the same peer succeeds');
  assert.equal(channel.circleAmmo!.count('notes'), 0);
  channel.circleAmmo!.earn('notes');
  refuse = true;
  assert.deepEqual(await call('POST', '/api/circle/throw', body({ item: 'leaf', to: '0123456789ac' })).then(r => [r.status, r.data]), [403, { error: 'closed' }]);
  assert.equal(channel.circleAmmo!.count('notes'), 1, 'refused, given back');
  for (const bad of [body({ item: 'rock', to: '0123456789ad' }), body({ to: 'xyz' }), body({ app: 'other' }), body({ extra: 1 })]) assert.equal((await call('POST', '/api/circle/throw', bad)).status, 400, bad);
  const profiles: unknown[] = [];
  t.mock.method(channel.circle!, 'setProfile', async (p: unknown) => { profiles.push(p); });
  assert.equal((await call('POST', '/api/circle/profile', '{"throws":false}')).status, 200);
  assert.deepEqual(profiles, [{ throws: false }]);
});

test('v2 batch routes validate counts, refund n, record out and accept playback without cloud', async t => {
  const { call, channel } = setup(t);
  t.mock.method(channel.circle!, 'view', async () => ({ me: null, peers: [{ key: '0123456789ab', name: 'A' }] }));
  t.mock.method(channel.circle!, 'throw', async (_app: string, _to: string, _item: string, _id: string, n: number) => { assert.equal(n, 3); });
  for (let i = 0; i < 4; i++) channel.circleAmmo!.earn('notes');
  const body = (n: unknown, to = '0123456789ab') => JSON.stringify({ app: 'notes', to, item: 'coffee', n });
  for (const n of [0, 2.5, -1, 11, '3', null]) assert.equal((await call('POST', '/api/circle/throw', body(n))).status, 400);
  assert.deepEqual((await call('POST', '/api/circle/throw', body(10))).data, { error: 'no-ammo', ammo: 4 });
  assert.deepEqual((await call('POST', '/api/circle/throw', body(3))).data, { ammo: 1 });
  assert.equal(channel.circleState!.log('notes')[0]?.n, 3);
  channel.circleAmmo!.refund('notes', 3);
  t.mock.method(channel.circle!, 'throw', async () => { throw new CircleError(502, { error: 'unavailable' }); });
  assert.equal((await call('POST', '/api/circle/throw', body(3, '0123456789ac'))).status, 502);
  assert.equal(channel.circleAmmo!.count('notes'), 4);
  assert.equal((await call('GET', '/api/circle?app=notes&v=2')).status, 200);
  assert.ok(channel.circleVersions.get('notes')?.has(DEVICE));
  for (const q of ['v=3', 'v=2&v=2', 'v=2&unknown=1']) assert.equal((await call('GET', '/api/circle?app=notes&' + q)).status, 400);
  const id = 'a'.repeat(16);
  channel.circleState!.deliver('notes', [{ id, from: { key: 'peer', name: 'A' }, item: 'egg', n: 3, at: now }], false);
  t.mock.method(channel.circle!, 'seen', async () => { throw Error('offline'); });
  assert.equal((await call('POST', '/api/circle/seen', JSON.stringify({ app: 'notes', ids: [id] }))).status, 200);
  assert.ok(channel.circleState!.acked('notes', id));
  assert.equal((await call('POST', '/api/circle/seen', JSON.stringify({ app: 'notes', ids: Array(51).fill(id) }))).status, 400);
});

for (const v2 of [false, true]) test(`SSE ${v2 ? 'v2 waits for playback and replays on reconnect' : 'legacy broadcasts report seen once'}`, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { call, channel, home } = setup(t);
  const hub = new SseHub();
  Object.assign(channel, { hub });
  const item = { id: 'a'.repeat(16), from: { key: 'peer', name: 'A' }, item: 'egg' as const, n: 1, at: now };
  let seen = 0, broadcast = 0;
  t.mock.method(channel.circle!, 'inbox', async () => ({ items: [item], sent: [] }));
  t.mock.method(channel.circle!, 'seen', async () => { seen++; });
  const connect = () => call('GET', '/api/events', undefined, { headers: v2 ? { 'x-heya-circle-version': '2' } : {} });
  assert.equal((await connect()).status, 200);
  const stop = startCircleInbox({ home, circle: channel.circle!, state: channel.circleState!, apps: () => ['notes'],
    clients: () => hub.size(), connections: app => channel.circleV2(app), broadcast: () => { broadcast++; } });
  t.after(stop);
  const flush = () => new Promise(r => setImmediate(r));
  await flush();
  assert.equal(broadcast, 1);
  assert.equal(seen, v2 ? 0 : 1);
  hub.closeAll(); await connect();
  let replays = 0;
  t.mock.method(hub.streams()[0]!, 'send', (frame: SseFrame) => { if (frame.event === 'circle-throw') replays++; return true; });
  t.mock.timers.tick(3000); await flush();
  assert.equal(replays, v2 ? 1 : 0);
  assert.equal(seen, v2 ? 0 : 1);
  await call('POST', '/api/circle/seen', JSON.stringify({ app: 'notes', ids: [item.id] }));
  t.mock.timers.tick(3000); await flush();
  assert.equal(seen, 1);
  assert.equal(replays, v2 ? 1 : 0);
});

test('cloud rejection refunds ammo for immediate retry', async t => {
  const { call, channel } = setup(t);
  t.mock.method(channel.circle!, 'view', async () => ({ me: null, peers: [] }));
  let fail = true;
  t.mock.method(channel.circle!, 'throw', async () => { if (fail) throw new CircleError(502, { error: 'unavailable' }); });
  channel.circleAmmo!.earn('notes');
  const body = JSON.stringify({ app: 'notes', to: '0123456789ab', item: 'egg' });
  assert.equal((await call('POST', '/api/circle/throw', body)).status, 502);
  fail = false;
  assert.equal((await call('POST', '/api/circle/throw', body)).status, 200);
});

test('throw accepts seven, rejects invalid counts without consuming ammo', async t => {
  const { call, channel } = setup(t);
  const counts: number[] = [];
  t.mock.method(channel.circle!, 'throw', async (...args: unknown[]) => { counts.push(args[4] as number); });
  t.mock.method(channel.circle!, 'view', async () => ({ me: null, peers: [] }));
  channel.circleAmmo!.refund('notes', 10);
  for (const n of [11, 0, -1, 1.5, '7', null]) {
    assert.equal((await call('POST', '/api/circle/throw', JSON.stringify({ app: 'notes', to: '0123456789ab', item: 'egg', n }))).status, 400);
  }
  assert.equal(channel.circleAmmo!.count('notes'), 10);
  const result = await call('POST', '/api/circle/throw', JSON.stringify({ app: 'notes', to: '0123456789ab', item: 'egg', n: 7 }));
  assert.equal(result.status, 200); assert.deepEqual(result.data, { ammo: 3 }); assert.deepEqual(counts, [7]);
});

// away=1 on the page poll forwards to the cloud as view(_, true, true)
// (here=2 on the wire). Old clients omit it and keep here=1; bad values are 400.
test('GET circle away=1 forwards as away, old and invalid values handled', async t => {
  const { call, channel } = setup(t);
  const seen: unknown[][] = [];
  t.mock.method(channel.circle!, 'view', async (...args: unknown[]) => {
    seen.push(args); return { me: null, peers: [] };
  });
  assert.equal((await call('GET', '/api/circle?app=notes')).status, 200);
  assert.equal((await call('GET', '/api/circle?app=notes&away=1')).status, 200);
  assert.equal((await call('GET', '/api/circle?app=notes&v=2&away=1')).status, 200);
  assert.equal((await call('GET', '/api/circle?app=notes&away=0')).status, 200);
  assert.equal((await call('GET', '/api/circle?app=notes&v=2&away=1&idle=305')).status, 200);
  assert.equal((await call('GET', '/api/circle?app=notes&v=2&idle=0')).status, 200);
  assert.deepEqual(seen, [['notes', true, false, undefined], ['notes', true, true, undefined], ['notes', true, true, undefined], ['notes', true, false, undefined], ['notes', true, true, 305], ['notes', true, false, 0]]);
  for (const bad of ['away=2', 'away=true', 'away=1&away=1', 'away=', 'idle=-1', 'idle=1.5', 'idle=86401', 'idle=007', 'idle=', 'idle=1&idle=2']) {
    assert.equal((await call('GET', '/api/circle?app=notes&' + bad)).status, 400, bad);
  }
});
