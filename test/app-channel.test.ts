import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync, mkdirSync, symlinkSync, statSync, readdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentRouter } from '../src/agent/router.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { appCodeHash, Store } from '../src/store/index.ts';
import { call, deviceKey, issued, signedHeaders, stream, until, type DeviceKey, type Reply, type Stream, type StreamOptions } from './app-helpers.ts';

// Snowflake-like, so a leak would be easy to spot.
const OWNER = '480012345678901234', HOME = '480098765432109876';
// Attachments are checked against the real clock when a message is taken, so stay near it.
const T0 = Math.floor(Date.now() / 1000) * 1000;
type Device = { id: string; key: DeviceKey };
type Json = Record<string, unknown>;
type Page = { events: Json[]; oldest: number; watermark: number };

// An App channel on port 0 over a fresh store, its clock injected and the
// startup guard long past; `admit()` runs the daemon's receive loop.
async function setup(t: TestContext, options: Partial<AppChannelOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-channel-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
  });
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  const clock = { now: T0 };
  const logs: string[] = [], outputs: string[] = [], streams: Stream[] = [];
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => clock.now, log: line => logs.push(line),
    startedAt: T0 - 120_000, heartbeatMs: 60_000, pushMs: 20, statusMs: 50, ...options });
  const port = await channel.start();
  const router = new AgentRouter({ home, store, herdr: { prompt: async () => {}, getAgent: async () => undefined },
    sessions: { ensure: async () => ({ state: 'offline' }) } as never, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock.now, log: () => {} });
  const core = { async submit() { throw new Error('App messages belong to the agent main session'); } };
  let admitting = false, loop: Promise<void> | undefined;
  t.after(async () => {
    admitting = false;
    await loop;
    for (const open of streams) open.close();
    await channel.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const f = {
    home, store, clock, logs, channel, port,
    // The daemon's part: hand each waiting message to acceptMessage, again and again.
    admit(accept = (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [], HOME, router)) {
      admitting = true;
      loop = (async () => {
        while (admitting) {
          try { await channel.receive(accept); } catch { /* A failed admission is the test's to see. */ }
          await delay(5);
        }
      })();
    },
    // A device as `heya app pair` leaves it, without the HTTP round trip.
    device(status: 'pending' | 'active' = 'active'): Device {
      const key = deviceKey(), id = randomBytes(16).toString('base64url'), code = randomBytes(24).toString('base64url');
      store.createAppPairing(appCodeHash(code), clock.now + 300_000, clock.now);
      store.claimAppPairing(appCodeHash(code), { id, name: 'Test iPhone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, clock.now);
      if (status === 'active') store.setAppDeviceStatus(id, 'active');
      return { id, key };
    },
    async request(device: Device, method: string, path: string, body?: string, extra: { key?: DeviceKey; timestamp?: number; nonce?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
      const headers = { ...signedHeaders(extra.key ?? device.key, method, path, { device: device.id, timestamp: extra.timestamp ?? clock.now, nonce: extra.nonce, body }), ...extra.headers };
      const reply = await call(port, method, path, headers, body);
      outputs.push(reply.text, JSON.stringify(reply.headers));
      return reply;
    },
    // POST /api/pair, signed with signer (the key in the body by default).
    async pair(key: DeviceKey, body: string, signer = key): Promise<Reply> {
      const reply = await call(port, 'POST', '/api/pair', signedHeaders(signer, 'POST', '/api/pair', { timestamp: clock.now, body }), body);
      outputs.push(reply.text, JSON.stringify(reply.headers));
      return reply;
    },
    async events(device: Device, lastEventId?: number | string, reading: StreamOptions = {}): Promise<Stream> {
      const headers = { ...signedHeaders(device.key, 'GET', '/api/events', { device: device.id, timestamp: clock.now }),
        ...(lastEventId === undefined ? {} : { 'last-event-id': String(lastEventId) }) };
      const open = await stream(port, '/api/events', headers, reading);
      streams.push(open);
      return open;
    },
    async page(device: Device, query = ''): Promise<Page> { return (await f.request(device, 'GET', `/api/history${query}`)).json as Page; },
    // A notice from heya on an outlet: an out event.
    note(to: string, content: string) { store.enqueue(`agent-notice:${randomUUID()}`, { to, content, replyTo: 'x', chunk: 0, chunks: 1 }); },
    // An owner message (or a scheduled job) entering the main session: an in event.
    inbound(requestId: string, destination: string, content: string) {
      store.enqueueAgentRequest({ requestId, logical: 'main', destination, replyTo: requestId, content }, clock.now);
    },
    // Logs, responses and streams carry none of these, nor any nonce or signature this file made.
    assertNoSecrets(...secrets: string[]) {
      const text = [...logs, ...outputs, ...streams.map(open => open.text)].join('\n');
      for (const secret of [...issued, ...secrets]) assert.equal(text.includes(secret), false, 'a secret reached a log or a response');
    },
  };
  return f;
}
const json = (reply: Reply) => reply.json as Json;
const result = (reply: Reply) => [reply.status, reply.json];
const ids = (events: Json[]) => events.map(event => event.id);

// Every write to an event stream, per response: the most it held unsent right
// after a write (its socket's buffer included), its largest write, and how
// often and when last a write found the buffer full.
type Watch = { writes: number; most: number; largest: number; full: number; fullAt: number; highWaterMark: number };
function watchStreams(t: TestContext): Map<ServerResponse, Watch> {
  const original = ServerResponse.prototype.write as (this: ServerResponse, ...args: unknown[]) => boolean;
  const watched = new Map<ServerResponse, Watch>();
  t.mock.method(ServerResponse.prototype, 'write', function (this: ServerResponse, ...args: unknown[]) {
    const ok = original.apply(this, args);
    if (this.req?.url === '/api/events') {
      const watch = watched.get(this) ?? { writes: 0, most: 0, largest: 0, full: 0, fullAt: 0, highWaterMark: this.writableHighWaterMark };
      watch.writes++;
      watch.most = Math.max(watch.most, this.writableLength);
      watch.largest = Math.max(watch.largest, Buffer.byteLength(String(args[0])));
      if (!ok) { watch.full++; watch.fullAt = performance.now(); }
      watched.set(this, watch);
    }
    return ok;
  });
  return watched;
}
// A connection holds at most its socket's buffer and the one frame that filled
// it; chunked encoding adds a length line and a CRLF to every write.
function assertBounded(watch: Watch) {
  assert.ok(watch.most <= watch.highWaterMark + watch.largest + 16, `held ${watch.most} bytes`);
}
// One about 8 KB event after another, numbered from 1 on.
const big = (i: number) => `${i} ${'x'.repeat(8_000)}`;

test('Windows candidate returns retryable starting until the Host commits', async t => {
  let starting = true;
  const f = await setup(t, { starting: () => starting });
  const device = f.device();
  const reply = await f.request(device, 'GET', '/api/me');
  assert.equal(reply.status, 503);
  assert.deepEqual(reply.json, { error: 'starting' });
  assert.equal(reply.headers['retry-after'], '1');
  starting = false;
  assert.equal((await f.request(device, 'GET', '/api/me')).status, 200);
});

test('app channel: pairing makes a pending device that only GET /api/me serves until the owner confirms', async t => {
  const f = await setup(t);
  const key = deviceKey(), code = randomBytes(24).toString('base64url');
  f.store.createAppPairing(appCodeHash(code), T0 + 300_000, T0);
  const paired = await f.pair(key, JSON.stringify({ code, name: '  Alice 的 iPhone  ', publicKey: key.publicKey }));
  assert.equal(paired.status, 200);
  const deviceId = String(json(paired).deviceId);
  assert.match(deviceId, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(paired.json, { deviceId, fingerprint: fingerprint(key.publicKey), status: 'pending' });
  const stored = f.store.appDevice(deviceId)!;
  assert.deepEqual([stored.name, stored.publicKey, stored.fingerprint, stored.status], ['Alice 的 iPhone', key.publicKey, fingerprint(key.publicKey), 'pending']);
  const device = { id: deviceId, key };
  assert.deepEqual(result(await f.request(device, 'GET', '/api/me')),
    [200, { deviceId, name: 'Alice 的 iPhone', fingerprint: fingerprint(key.publicKey), status: 'pending', probes: [] }]);
  for (const [method, path, body] of [['GET', '/api/history'], ['GET', '/api/events'],
    ['POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'hi' })],
    ['POST', `/api/approvals/${'a'.repeat(32)}`, '{"decision":"approve"}'],
    ['POST', `/api/questions/${'b'.repeat(32)}`, '{"index":0,"text":"yes"}'],
    ['GET', '/api/pending'], ['GET', '/api/status'], ['GET', '/api/tasks']] as const)
    assert.deepEqual(result(await f.request(device, method, path, body)), [403, { error: 'pending' }], path);
  // The owner typed y in the terminal.
  assert.equal(f.store.setAppDeviceStatus(deviceId, 'active'), true);
  assert.equal(json(await f.request(device, 'GET', '/api/me')).status, 'active');
  assert.equal((await f.request(device, 'GET', '/api/history')).status, 200);
  // The code is used up; an expired one fails the same way.
  const other = deviceKey(), late = randomBytes(24).toString('base64url');
  assert.deepEqual(result(await f.pair(other, JSON.stringify({ code, name: 'other', publicKey: other.publicKey }))), [410, { error: 'pairing-invalid' }]);
  f.store.createAppPairing(appCodeHash(late), T0 + 1000, T0);
  f.clock.now = T0 + 1000;
  assert.deepEqual(result(await f.pair(other, JSON.stringify({ code: late, name: 'other', publicKey: other.publicKey }))), [410, { error: 'pairing-invalid' }]);
  assert.deepEqual(f.store.appDevices().map(item => item.id), [deviceId]);
  assert.ok(f.logs.includes(`app: device ${deviceId} paired, waiting for the owner to confirm`));
  f.assertNoSecrets(code, late, key.publicKey, other.publicKey, ...key.secrets, ...other.secrets);
});

test('app channel: pairing refuses bad requests; five failed codes in a minute stop pairing for a while', async t => {
  const f = await setup(t);
  const key = deviceKey(), code = randomBytes(24).toString('base64url');
  f.store.createAppPairing(appCodeHash(code), T0 + 600_000, T0);
  const body = (fields: Json = {}) => JSON.stringify({ code, name: 'phone', publicKey: key.publicKey, ...fields });
  for (const text of [body({ name: ' \n　' }), body({ name: 'x'.repeat(41) }), body({ name: 7 }), body({ name: '\ud800' }), body({ code: 12 }),
    body({ extra: true }), body({ publicKey: 'not-a-key' }), JSON.stringify({ code, name: 'phone' }), 'not json', '[]'])
    assert.deepEqual(result(await f.pair(key, text)), [400, { error: 'invalid' }], text);
  // Signed by another key than the one in the body.
  assert.deepEqual(result(await f.pair(key, body(), deviceKey())), [401, { error: 'unauthorized' }]);
  for (let i = 0; i < 5; i++) assert.equal((await f.pair(key, body({ code: `wrong-${i}` }))).status, 410);
  // Refused before anything else is looked at, the right code too.
  assert.deepEqual(result(await f.pair(key, body())), [429, { error: 'rate-limited' }]);
  f.clock.now += 60_001;
  // Forty code points is the longest name.
  const name = `${'名'.repeat(39)}😀`;
  const paired = await f.pair(key, body({ name }));
  assert.equal(paired.status, 200);
  assert.equal(f.store.appDevice(String(json(paired).deviceId))!.name, name);
  f.assertNoSecrets(code, key.publicKey, ...key.secrets);
});

test('app channel: a bad signature, a stale timestamp, a replayed nonce, an unknown or revoked device are refused', async t => {
  const f = await setup(t);
  const device = f.device();
  assert.equal((await f.request(device, 'GET', '/api/me')).status, 200);
  const unauthorized = [401, { error: 'unauthorized' }];
  // Signed for another path; signed by another key; outside the time window.
  assert.deepEqual(result(await call(f.port, 'GET', '/api/me', signedHeaders(device.key, 'GET', '/api/history', { device: device.id, timestamp: T0 }))), unauthorized);
  assert.deepEqual(result(await f.request(device, 'GET', '/api/me', undefined, { key: deviceKey() })), unauthorized);
  assert.deepEqual(result(await f.request(device, 'GET', '/api/me', undefined, { timestamp: T0 - 60_001 })), unauthorized);
  assert.deepEqual(result(await f.request(device, 'GET', '/api/me', undefined, { timestamp: T0 + 60_001 })), unauthorized);
  const nonce = randomBytes(16).toString('base64url');
  assert.equal((await f.request(device, 'GET', '/api/me', undefined, { nonce })).status, 200);
  assert.deepEqual(result(await f.request(device, 'GET', '/api/me', undefined, { nonce })), unauthorized);
  assert.deepEqual(result(await f.request({ id: randomBytes(16).toString('base64url'), key: device.key }, 'GET', '/api/me')), unauthorized);
  assert.deepEqual(result(await call(f.port, 'GET', '/api/me')), unauthorized);
  f.store.setAppDeviceStatus(device.id, 'revoked');
  for (const [method, path, body] of [['GET', '/api/me'], ['GET', '/api/history'], ['GET', '/api/events'],
    ['POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'hi' })],
    ['POST', `/api/approvals/${'a'.repeat(32)}`, '{"decision":"approve"}'],
    ['POST', `/api/questions/${'b'.repeat(32)}`, '{"index":0,"text":"yes"}'],
    ['GET', '/api/pending'], ['GET', '/api/status'], ['GET', '/api/tasks']] as const)
    assert.deepEqual(result(await f.request(device, method, path, body)), [403, { error: 'revoked' }], path);
  f.assertNoSecrets(...device.key.secrets, device.key.publicKey);
});

test('app channel: for a minute after it starts every signed request gets 503 starting with Retry-After', async t => {
  const f = await setup(t, { startedAt: T0 });
  const device = f.device(), key = deviceKey();
  const starting = await f.request(device, 'GET', '/api/me');
  assert.deepEqual([...result(starting), starting.headers['retry-after']], [503, { error: 'starting' }, '61']);
  // A client clock a minute ahead does not get in early.
  f.clock.now = T0 + 1_000;
  const ahead = await f.request(device, 'GET', '/api/me', undefined, { timestamp: T0 + 61_000 });
  assert.deepEqual([...result(ahead), ahead.headers['retry-after']], [503, { error: 'starting' }, '59']);
  assert.deepEqual(result(await f.pair(key, JSON.stringify({ code: 'x', name: 'n', publicKey: key.publicKey }))), [503, { error: 'starting' }]);
  f.clock.now = T0 + 60_001;
  assert.equal((await f.request(device, 'GET', '/api/me')).status, 200);
});

test('app channel: a clean stop saves the nonces it accepted, 0600, and the next start takes them back without a startup wait', async t => {
  const f = await setup(t);
  const noncesPath = join(f.home, 'app-nonces.json'), device = f.device();
  const first = new AppChannel({ store: f.store, config: { port: 0 }, now: () => f.clock.now, log: () => {}, startedAt: T0 - 120_000, noncesPath });
  const port = await first.start();
  const headers = signedHeaders(device.key, 'GET', '/api/me', { device: device.id, timestamp: f.clock.now });
  assert.equal((await call(port, 'GET', '/api/me', headers)).status, 200);
  await first.close();
  assert.equal(statSync(noncesPath).mode & 0o777, 0o600);
  assert.ok(!readFileSync(noncesPath, 'utf8').includes(device.key.publicKey));
  // Started again at once: no 503 starting, the old request refused, the file taken.
  f.clock.now += 1_000;
  const second = new AppChannel({ store: f.store, config: { port: 0 }, now: () => f.clock.now, log: () => {}, startedAt: f.clock.now, noncesPath });
  const again = await second.start();
  t.after(() => second.close());
  assert.equal(existsSync(noncesPath), false);
  assert.equal((await call(again, 'GET', '/api/me', headers)).status, 401);
  assert.equal((await call(again, 'GET', '/api/me', signedHeaders(device.key, 'GET', '/api/me', { device: device.id, timestamp: f.clock.now }))).status, 200);
  // A crash leaves no file: the start after it waits as before.
  const third = new AppChannel({ store: f.store, config: { port: 0 }, now: () => f.clock.now, log: () => {}, startedAt: f.clock.now, noncesPath });
  const crashed = await third.start();
  t.after(() => third.close());
  assert.equal((await call(crashed, 'GET', '/api/me', signedHeaders(device.key, 'GET', '/api/me', { device: device.id, timestamp: f.clock.now }))).status, 503);
});

test('app channel: the phone\'s network is recorded with the device, for ten minutes', async t => {
  const f = await setup(t, { config: { port: 0, places: [{ name: '公司', cidr: '10.1.1.0/24' }, { name: '家', cidr: '192.168.1.0/24', probe: 'home-mac.local:22' }] } });
  f.admit();
  const device = f.device();
  const send = async (network?: string) => {
    const clientId = randomUUID();
    await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, text: 'hi' }), network === undefined ? {} : { headers: { 'x-heya-network': network } });
    assert.equal(f.store.agentRequest(`app:${clientId}`)!.content, 'hi');
    const p = f.store.ownerPresence()!;
    return p.place ? `${p.name}（${p.place}）` : p.name;
  };
  assert.equal(await send('wifi 10.1.1.57/24'), 'Test iPhone（在公司）');
  assert.deepEqual(json(await f.request(device, 'GET', '/api/me')).probes, ['home-mac.local:22'], 'an active device learns the probes');
  assert.equal(await send('wifi 192.168.1.20/24 near home-mac.local:22'), 'Test iPhone（在家）');
  assert.equal(await send('wifi 192.168.1.20/24'), 'Test iPhone（可能在家，网段对得上但没连到那里的电脑）');
  assert.equal(await send('wifi 192.168.8.20/24'), 'Test iPhone（连着别的 Wi-Fi，多半在外面）');
  assert.equal(await send('cellular'), 'Test iPhone（用流量，多半在外面）');
  // A malformed value or none leaves the last place; after ten minutes it is no longer told.
  assert.equal(await send('wifi 999.1.1.1/24'), 'Test iPhone（用流量，多半在外面）');
  f.clock.now += 10 * 60_000 + 1;
  assert.equal(await send(), 'Test iPhone');
});

test('app channel: the phone says when it crosses its home or office circle; heya where tells it', async t => {
  const f = await setup(t);
  f.admit();
  const device = f.device();
  const post = async (body: unknown) => (await f.request(device, 'POST', '/api/presence', JSON.stringify(body))).status;
  assert.equal(await post({ kind: 'home', event: 'enter', at: T0 - 60_000 }), 200);
  assert.equal(await post({ kind: 'office', event: 'exit', at: T0 - 3_600_000 }), 200);
  // An older crossing of the same circle does not undo a newer one, also when the phone's clock runs ahead.
  assert.equal(await post({ kind: 'home', event: 'exit', at: T0 - 120_000 }), 200);
  assert.equal(await post({ kind: 'office', event: 'enter', at: T0 + 30_000 }), 200);
  assert.equal(await post({ kind: 'office', event: 'exit', at: T0 + 10_000 }), 200);
  for (const bad of [{ kind: 'gym', event: 'enter', at: T0 }, { kind: 'home', event: 'stay', at: T0 }, { kind: 'home', event: 'enter', at: T0 + 120_000 },
    { kind: 'home', event: 'enter', at: T0 - 86_400_001 }, { kind: 'home', event: 'enter', at: T0, lat: 1 }, ['home']])
    assert.equal(await post(bad), 400, JSON.stringify(bad));
  assert.deepEqual(f.store.phoneFences().map(fence => [fence.kind, fence.event, fence.at, fence.name]),
    [['office', 'enter', T0 + 30_000, 'Test iPhone'], ['home', 'enter', T0 - 60_000, 'Test iPhone']]);
  const { presenceText } = await import('../src/store/owner-presence.ts');
  assert.match(presenceText(undefined, 'mac', undefined, T0, f.store.phoneFences()), /「Test iPhone」的定位：1 分钟前进了家附近/);
  const pending = f.device('pending');
  assert.equal((await f.request(pending, 'POST', '/api/presence', JSON.stringify({ kind: 'home', event: 'enter', at: T0 }))).status, 403);
});

test('app channel: a message enters the main session for the App once per client ID; its in event carries the client ID', async t => {
  const f = await setup(t);
  f.admit();
  const device = f.device(), clientId = randomUUID(), text = 'fake-private-text 帮我看看今天的日程';
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, text }))), [200, { requestId: `app:${clientId}` }]);
  // A retry with the same client ID changes nothing; the first one stands.
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, text: 'changed' }))), [200, { requestId: `app:${clientId}` }]);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => [request.requestId, request.logical, request.destination, request.replyTo, request.content]),
    [[`app:${clientId}`, 'main', 'app', `app:${clientId}`, text]]);
  assert.equal(f.store.hasRequest(`app:${clientId}`), true);
  // Recorded as it entered the main session, by the router's clock.
  assert.deepEqual((await f.page(device)).events, [{ id: 1, kind: 'in', outlet: 'app', text, createdAt: T0, via: 'app', clientId }]);
  assert.deepEqual(f.logs.filter(line => line.startsWith('app: message')),
    [`app: message from device ${device.id} accepted`, `app: message from device ${device.id} already taken`]);
  // The text comes back in history and events, never in a log line.
  assert.equal(f.logs.join('\n').includes('fake-private-text'), false, 'message text reached a log');
  f.assertNoSecrets(...device.key.secrets);
});

test('app channel: a message that breaks the rules gets 400, an oversized body 413, and nothing is taken', async t => {
  const f = await setup(t);
  f.admit();
  const device = f.device(), valid = { clientId: randomUUID(), text: 'hi' };
  const bodies = [{ ...valid, text: 'x'.repeat(10_001) }, { ...valid, text: '😀'.repeat(10_001) }, { ...valid, text: ' \n\t　' }, { ...valid, text: '' },
    { ...valid, text: 5 }, { ...valid, text: 'a\0b' }, { ...valid, text: '\udc00' }, { ...valid, clientId: valid.clientId.toUpperCase() },
    { ...valid, clientId: '6f1c0a8e-1d2b-1c3d-8e4f-0123456789ab' }, { ...valid, clientId: 'abc' }, { text: 'hi' }, { ...valid, extra: 1 }]
    .map(body => JSON.stringify(body));
  for (const body of [...bodies, 'not json', '[]', 'null'])
    assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', body)), [400, { error: 'invalid' }], body.slice(0, 60));
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ ...valid, text: 'x'.repeat(70_000) }))), [413, { error: 'too-large' }]);
  assert.equal(f.store.queuedAgentRequests('main').length, 0);
  assert.deepEqual(f.store.eventBounds(), { oldest: 0, watermark: 0 });
  // The longest message: 10000 code points of four UTF-8 bytes each.
  assert.equal((await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: '😀'.repeat(10_000) }))).status, 200);
});

test('app channel: /status sent from the App is answered in the App; the command comes before the answer', async t => {
  const f = await setup(t);
  f.admit();
  const device = f.device(), clientId = randomUUID();
  const live = await f.events(device);
  await until(() => live.frames().length === 6, 'hello');
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, text: '/status' }))), [200, { requestId: `app:${clientId}` }]);
  assert.equal(f.store.agentRequest(`app:${clientId}`), undefined, 'a command never enters the main session');
  assert.equal(f.store.hasRequest(`app:${clientId}`), true);
  // History is newest first.
  const { events } = await f.page(device);
  assert.deepEqual(events.map(event => [event.id, event.kind]), [[2, 'out'], [1, 'in']]);
  const [answer, asked] = events;
  assert.deepEqual(asked, { id: 1, kind: 'in', outlet: 'app', text: '/status', createdAt: asked.createdAt, via: 'app', clientId, handled: 'command' });
  assert.deepEqual([answer.outlet, answer.type], ['app', 'notice']);
  assert.match(String(answer.text), /^\*\*heya 状态\*\*/);
  await until(() => live.events().length === 2, 'both events');
  assert.deepEqual(live.events().map(event => event.kind), ['in', 'out']);
});

test('app channel: a message not taken in time gets 503 busy, stays queued and is taken once when retried', async t => {
  // Long enough for the retries below to outwait the held admission even on a busy machine.
  const f = await setup(t, { acceptTimeoutMs: 1000 });
  const device = f.device(), clientId = randomUUID(), body = JSON.stringify({ clientId, text: 'later' });
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', body)), [503, { error: 'busy' }]);
  // It stays queued: retries wait for it, and it is taken once.
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const retries = [f.request(device, 'POST', '/api/messages', body), f.request(device, 'POST', '/api/messages', body)];
  f.admit(async message => { await gate; await acceptMessage(message, OWNER, f.store, { async submit() {} }, () => {}, [], HOME,
    { rootBound: () => true, admit: m => f.store.enqueueAgentRequest({ requestId: m.requestId, logical: 'main', destination: 'app', replyTo: m.id, content: m.content }) }); });
  await delay(100);
  open();
  for (const retry of await Promise.all(retries)) assert.deepEqual(result(retry), [200, { requestId: `app:${clientId}` }]);
  assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.requestId), [`app:${clientId}`]);
  assert.deepEqual(f.store.eventsAfter(0, 10).map(event => event.requestId), [`app:${clientId}`]);
});

test('app channel: admission that turns a message away gives 400, one that fails gives 503', async t => {
  const f = await setup(t);
  let fail = false;
  // Nothing recorded: as acceptMessage does when its guard says no.
  f.admit(async () => { if (fail) throw new Error('admission failed'); });
  const device = f.device();
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'no' }))), [400, { error: 'invalid' }]);
  fail = true;
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'no' }))), [503, { error: 'busy' }]);
});

test('app channel: the event stream starts with hello, then pushes every new event once, in ID order', async t => {
  const f = await setup(t);
  const device = f.device();
  f.note(OWNER, 'before');
  const first = await f.events(device);
  assert.equal(first.status, 200);
  assert.deepEqual([first.headers['content-type'], first.headers['cache-control'], first.headers['x-accel-buffering']], ['text/event-stream', 'no-cache', 'no']);
  await until(() => first.frames().length === 6, 'hello');
  assert.deepEqual(first.frames(), [{ event: 'hello', data: { watermark: 1, oldest: 1, serverTime: T0 } },
    { event: 'progress', data: {} }, { event: 'pending', data: { count: 0 } }, { event: 'session', data: { state: 'ready' } }, { event: 'tasks', data: { tasks: [] } }, { event: 'queue', data: { main: { paused: false, waiting: 'waking', items: [] }, tasks: {} } }]);
  const second = await f.events(device);
  await until(() => second.frames().length === 6, 'hello');
  f.note('app', 'one');
  f.note(`channel:${HOME}`, 'two');
  f.inbound('discord:3', OWNER, 'three');
  await until(() => first.events().length === 3 && second.events().length === 3, 'three events');
  for (const open of [first, second]) {
    assert.deepEqual(open.events().map(event => [event.id, event.text]), [[2, 'one'], [3, 'two'], [4, 'three']]);
    // The owner's 'three' waits in the main queue: a queue frame says so.
    assert.deepEqual(open.frames().slice(6).filter(frame => frame.event !== 'queue').map(frame => [frame.id, frame.event]), [[2, 'event'], [3, 'event'], [4, 'event']]);
  }
  // Many pushes later, still each event once.
  for (const text of ['four', 'five']) {
    f.note('app', text);
    await until(() => first.events().at(-1)?.text === text && second.events().at(-1)?.text === text, text);
  }
  assert.deepEqual(ids(first.events()), [2, 3, 4, 5, 6]);
  assert.deepEqual(ids(second.events()), [2, 3, 4, 5, 6]);
});

test('app channel: Last-Event-ID resumes the stream with nothing lost and nothing repeated', async t => {
  const f = await setup(t);
  const device = f.device();
  for (const text of ['1', '2', '3']) f.note('app', text);
  const first = await f.events(device, 1);
  await until(() => first.events().length === 2, 'the backlog');
  assert.deepEqual(first.frames().map(frame => [frame.event, frame.id]), [['hello', undefined], ['progress', undefined], ['pending', undefined], ['session', undefined], ['tasks', undefined], ['queue', undefined], ['event', 2], ['event', 3]]);
  first.close();
  await first.done;
  f.note('app', '4');
  f.note('app', '5');
  const resumed = await f.events(device, 3);
  await until(() => resumed.events().length === 2, 'the backlog');
  f.note('app', '6');
  await until(() => resumed.events().length === 3, 'the new event');
  assert.deepEqual(ids(resumed.events()), [4, 5, 6]);
  // At the watermark: only what comes next.
  const current = await f.events(device, 6);
  await until(() => current.frames().length === 6, 'hello');
  f.note('app', '7');
  await until(() => current.events().length === 1 && resumed.events().length === 4, 'the new event');
  assert.deepEqual(ids(current.events()), [7]);
  assert.deepEqual(ids(resumed.events()), [4, 5, 6, 7]);
  assert.equal([first, resumed, current].some(open => open.frames().some(frame => frame.event === 'reset')), false);
});

test('app channel: a cursor behind cleaned events, past the watermark or over 500 behind gets reset, then only new events', async t => {
  const f = await setup(t);
  const device = f.device();
  for (let i = 1; i <= 501; i++) f.note('app', `n${i}`);
  const reset = (open: Stream) => open.frames().slice(6, 7);
  const behind = await f.events(device, 0);
  await until(() => behind.frames().length === 7, 'reset');
  assert.deepEqual(reset(behind), [{ event: 'reset', data: {} }]);
  // Exactly 500 behind: replayed.
  const replayed = await f.events(device, 1);
  await until(() => replayed.events().length === 500, 'the backlog');
  assert.deepEqual([replayed.events()[0].id, replayed.events().at(-1)!.id], [2, 501]);
  f.note('app', 'new');
  await until(() => behind.events().length === 1 && replayed.events().length === 501, 'the new event');
  assert.deepEqual(ids(behind.events()), [502]);
  // As the 90-day cleanup does: events 1–100 are gone.
  f.store.db.prepare('DELETE FROM conversation_events WHERE id<=100').run();
  for (const [cursor, expect] of [[99, 'reset'], [100, 'event'], [503, 'reset']] as const) {
    const open = await f.events(device, cursor);
    await until(() => open.frames().length >= 7, `cursor ${cursor}`);
    assert.equal(open.frames()[6].event, expect, `cursor ${cursor}`);
    if (expect === 'event') assert.equal(open.frames()[6].id, 101);
    open.close();
  }
  // Every event gone: a cursor below the watermark missed some.
  f.store.db.prepare('DELETE FROM conversation_events').run();
  const empty = await f.events(device, 501);
  await until(() => empty.frames().length === 7, 'reset');
  assert.deepEqual(reset(empty), [{ event: 'reset', data: {} }]);
  assert.deepEqual(empty.frames()[0].data, { watermark: 502, oldest: 0, serverTime: T0 });
  const caughtUp = await f.events(device, 502);
  await until(() => caughtUp.frames().length === 6, 'hello');
  f.note('app', 'newest');
  await until(() => caughtUp.events().length === 1 && empty.events().length === 1, 'the new event');
  assert.deepEqual(caughtUp.frames().slice(6).map(frame => frame.id), [503]);
  for (const bad of ['abc', '-1', '1.5', '01', '1 2', '99999999999999999']) {
    const reply = await call(f.port, 'GET', '/api/events', { ...signedHeaders(device.key, 'GET', '/api/events', { device: device.id, timestamp: T0 }), 'last-event-id': bad });
    assert.deepEqual(result(reply), [400, { error: 'invalid' }], bad);
  }
});

test('app channel: an idle stream gets a ping comment every heartbeat', async t => {
  const f = await setup(t, { heartbeatMs: 30 });
  const open = await f.events(f.device());
  await until(() => open.frames().filter(frame => frame.comment === 'ping').length >= 3, 'pings');
  assert.equal(open.frames()[0].event, 'hello');
  assert.equal(open.closed, false);
});

test('app channel: a slow reader gets a long backlog whole and in order, never more than a frame past the socket buffer', { timeout: 60_000 }, async t => {
  const f = await setup(t, { heartbeatMs: 5_000 });
  const watched = watchStreams(t);
  const device = f.device();
  // About 4 MB, and exactly 500 behind: replayed, not reset.
  for (let i = 1; i <= 500; i++) f.note('app', big(i));
  const slow = await f.events(device, 0, { slowMs: 1 });
  await until(() => slow.events().at(-1)?.id === 500, 'the whole backlog', 30_000);
  const frames = slow.frames();
  assert.deepEqual(frames[0], { event: 'hello', data: { watermark: 500, oldest: 1, serverTime: T0 } });
  assert.equal(frames.some(frame => frame.event === 'reset'), false);
  assert.deepEqual(slow.events().map(event => event.text), Array.from({ length: 500 }, (_, i) => big(i + 1)));
  assert.equal(slow.closed, false);
  const [watch] = [...watched.values()];
  assert.equal(watched.size, 1);
  assert.ok(watch.full > 0, 'the socket buffer filled and the stream waited for it');
  assertBounded(watch);
  // Still open: the next event follows.
  f.note('app', 'after');
  await until(() => slow.events().at(-1)?.text === 'after', 'the new event');
  assert.deepEqual(ids(slow.events()), Array.from({ length: 501 }, (_, i) => i + 1));
  assert.equal(f.logs.some(line => line.includes('dropped')), false);
});

test('app channel: a client that reads nothing is dropped a heartbeat after its stream fills', { timeout: 60_000 }, async t => {
  const f = await setup(t, { heartbeatMs: 300 });
  const watched = watchStreams(t);
  const device = f.device();
  const stuck = await f.events(device, undefined, { paused: true });
  const line = `app sse: dropped slow connection of device ${device.id}`;
  // New events until the buffers between the two ends are full and it is dropped.
  const deadline = Date.now() + 20_000;
  for (let i = 1; !f.logs.includes(line); i++) {
    assert.ok(Date.now() < deadline, 'dropped in time');
    f.note('app', `${i} ${'z'.repeat(64_000)}`);
    await delay(10);
  }
  const droppedAt = performance.now();
  const [watch] = [...watched.values()];
  assert.ok(watch.full > 0);
  // Less a little: the timer counts from the event loop's time, taken a moment before the write.
  assert.ok(droppedAt - watch.fullAt >= 250, `dropped ${droppedAt - watch.fullAt} ms after it filled`);
  assertBounded(watch);
  // Nothing more is written to it, and once the client reads on it finds the stream closed.
  const writes = watch.writes;
  f.note('app', 'later');
  await delay(100);
  assert.equal(watch.writes, writes);
  stuck.resume();
  await stuck.done;
  assert.deepEqual(f.logs.filter(entry => entry.includes('dropped')), [line]);
});

test('app channel: a stalled stream does not hold back another stream of the same device', { timeout: 60_000 }, async t => {
  const f = await setup(t, { heartbeatMs: 10_000 });
  const watched = watchStreams(t);
  const device = f.device();
  const stalled = await f.events(device, undefined, { paused: true });
  const fast = await f.events(device);
  await until(() => fast.frames().length === 6, 'hello');
  for (let i = 1; i <= 500; i++) f.note('app', big(i));
  await until(() => fast.text.includes('id: 500\n'), 'every event on the fast stream', 30_000);
  f.note('app', 'one more');
  await until(() => fast.events().at(-1)?.text === 'one more', 'the next event on the fast stream');
  assert.deepEqual(ids(fast.events()), Array.from({ length: 501 }, (_, i) => i + 1));
  // The stalled one is still open, behind, and the server stopped writing to
  // it (hello and 501 events would be 502 writes).
  assert.equal(stalled.closed, false);
  assert.ok(stalled.events().length < 501);
  assert.equal(watched.size, 2);
  const [behind] = [...watched.values()];
  assert.ok(behind.writes < 502, `${behind.writes} writes to the stalled stream`);
  for (const watch of watched.values()) assertBounded(watch);
  // Reading again, it gets the rest in order.
  f.channel.publishSession({ state: 'rotating', reason: 'context' });
  f.channel.publishSession({ state: 'ready' });
  stalled.resume();
  await until(() => stalled.events().at(-1)?.text === 'one more', 'the stalled stream catching up', 30_000);
  assert.deepEqual(ids(stalled.events()), Array.from({ length: 501 }, (_, i) => i + 1));
  assert.equal(stalled.events()[0].text, big(1));
  assert.deepEqual(stalled.frames().filter(frame => frame.event === 'session').at(-1)!.data, { state: 'ready' });
  for (const watch of watched.values()) assertBounded(watch);
  assert.equal(f.logs.some(line => line.includes('dropped')), false);
});

test('app channel: revoking a device closes its streams within a second; other devices keep theirs', async t => {
  const f = await setup(t, { statusMs: 100 });
  const phone = f.device(), pad = f.device();
  const streams = [await f.events(phone), await f.events(phone), await f.events(pad)];
  await until(() => streams.every(open => open.frames().length === 6), 'hello');
  const revokedAt = performance.now();
  f.store.setAppDeviceStatus(phone.id, 'revoked');
  await Promise.all([streams[0].done, streams[1].done]);
  assert.ok(performance.now() - revokedAt < 1000, 'closed within a second');
  assert.equal(streams[2].closed, false);
  f.note('app', 'still open');
  await until(() => streams[2].events().length === 1, 'the event');
  assert.deepEqual(result(await f.request(phone, 'GET', '/api/me')), [403, { error: 'revoked' }]);
  assert.ok(f.logs.includes(`app: device ${phone.id} is no longer active; closed its event streams`));
});

test('app channel: history pages back by ID, newest first, with oldest and watermark; bad parameters get 400', async t => {
  const f = await setup(t);
  const device = f.device();
  assert.deepEqual(await f.page(device), { events: [], oldest: 0, watermark: 0 });
  for (let i = 1; i <= 60; i++) f.note('app', `m${i}`);
  const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
  const first = await f.page(device);
  assert.deepEqual([ids(first.events), first.oldest, first.watermark], [range(60, 11), 1, 60]);
  assert.deepEqual(ids((await f.page(device, '?before=11')).events), range(10, 1));
  assert.deepEqual(ids((await f.page(device, '?limit=2')).events), [60, 59]);
  assert.deepEqual(ids((await f.page(device, '?before=4&limit=2')).events), [3, 2]);
  assert.deepEqual(ids((await f.page(device, '?limit=100')).events), range(60, 1));
  assert.deepEqual(ids((await f.page(device, '?before=1')).events), []);
  f.store.db.prepare('DELETE FROM conversation_events WHERE id<=10').run();
  const cleaned = await f.page(device, '?before=12');
  assert.deepEqual([ids(cleaned.events), cleaned.oldest, cleaned.watermark], [[11], 11, 60]);
  for (const query of ['?limit=0', '?limit=101', '?limit=abc', '?limit=05', '?limit=', '?limit=1e2', '?before=0', '?before=-1', '?before=1.5',
    '?before=99999999999999999', '?before=1&before=2', '?after=3', '?before'])
    assert.deepEqual(result(await f.request(device, 'GET', `/api/history${query}`)), [400, { error: 'invalid' }], query);
});

test('app channel: events read app, discord-dm or discord-home with only the contract\'s fields; Discord IDs never leave', async t => {
  const f = await setup(t);
  const device = f.device(), clientId = randomUUID();
  const live = await f.events(device);
  await until(() => live.frames().length === 6, 'hello');
  const dmMessage = 'discord:1300000000000000001', homeMessage = 'discord:1300000000000000002';
  f.inbound(dmMessage, OWNER, 'dm in');
  f.note(OWNER, 'dm out');
  f.inbound(homeMessage, `channel:${HOME}`, 'home in');
  f.inbound('cron:daily:2026-10-23', `channel:${HOME}`, '[定时任务 daily] 看日程');
  f.inbound(`app:${clientId}`, 'app', 'app in');
  const approval = f.store.createApproval('agent:1:s:u1', 'Bash', { command: 'git push' }, 'app', 60_000, T0, () => '批准吗？');
  f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-test', cwd: f.home, tokenHash: 'a'.repeat(64) }, T0);
  // Written while other owner IDs were configured: still shown, still without them.
  const OLD_OWNER = '470000000000000001', OLD_HOME = '470000000000000002';
  f.store.setEventOutlets({ ownerUserId: OLD_OWNER, homeChannelId: OLD_HOME });
  f.note(OLD_OWNER, 'old dm');
  f.note(`channel:${OLD_HOME}`, 'old home');
  f.store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  const { events } = await f.page(device);
  const shapes = events.reverse().map(({ createdAt, ...event }) => { assert.equal(typeof createdAt, 'number'); return event; });
  assert.deepEqual(shapes, [
    { id: 1, kind: 'in', outlet: 'discord-dm', text: 'dm in', via: 'discord' },
    { id: 2, kind: 'out', outlet: 'discord-dm', text: 'dm out', type: 'notice', category: 'chatter' },
    { id: 3, kind: 'in', outlet: 'discord-home', text: 'home in', via: 'discord' },
    { id: 4, kind: 'in', outlet: 'discord-home', text: '[定时任务 daily] 看日程', via: 'schedule' },
    { id: 5, kind: 'in', outlet: 'app', text: 'app in', via: 'app', clientId },
    { id: 6, kind: 'out', outlet: 'app', text: '批准吗？', type: 'approval', category: 'approval',
      approval: { id: approval.id, tool: 'Bash', preview: '{"command":"git push"}', command: 'git push', expiresAt: T0 + 60_000, full: { fields: [{ name: 'command', value: 'git push' }] } } },
    // id 7 is the session started above: heya's own, not in the chat.
    { id: 8, kind: 'out', outlet: 'discord-dm', text: 'old dm', type: 'notice', category: 'chatter' },
    { id: 9, kind: 'out', outlet: 'discord-home', text: 'old home', type: 'notice', category: 'chatter' },
  ]);
  // The stream sends the very same JSON.
  await until(() => live.events().length === 8, 'every event');
  assert.deepEqual(live.events(), events);
  f.assertNoSecrets(OWNER, HOME, OLD_OWNER, OLD_HOME, '1300000000000000001', '1300000000000000002');
});

test('app channel: decision events and the approval and question cards reach history and the stream with only the contract\'s fields; Discord IDs never leave', async t => {
  const f = await setup(t);
  const device = f.device(), secret = 'sk-abcdef1234567890';
  const live = await f.events(device);
  await until(() => live.frames().length === 6, 'hello');
  const main = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-test', cwd: f.home, tokenHash: 'a'.repeat(64) }, T0);
  const task = f.store.createAgentSession({ logical: 'task:7', kind: 'claude', agentName: 'heya-task-7', cwd: f.home, tokenHash: 'b'.repeat(64) }, T0);
  // Sent to Discord: their rows carry Discord message IDs, which never leave either.
  const sent = (source: string, platformId: string) => f.store.db.prepare("UPDATE outbox SET status='sent', platformId=? WHERE sourceReplyId=?").run(platformId, source);
  const content = (source: string) => String(f.store.db.prepare('SELECT content FROM outbox WHERE sourceReplyId=?').get(source)!.content);
  const pushed = f.store.createApproval(`agent:${task.id}:s:t1`, 'Bash', { command: 'git push', token: secret }, `channel:${HOME}`, 60_000, T0,
    () => '任务 #7 要执行 git push');
  sent(`approval:${pushed.id}`, '1300000000000000011');
  const removed = f.store.createApproval(`agent:${main.id}:s:m1`, 'Bash', { command: 'rm -rf build' }, 'app', 60_000, T0, () => '批准吗？');
  const question = f.store.createAgentQuestion({ callId: `agent:${main.id}:s:q1`, logical: 'main', destination: OWNER, kind: 'ask', questions: [
    { question: '先修哪个？', header: '优先', options: [{ label: '登录', description: '用户在催' }, { label: '支付' }], multiSelect: true },
    { question: `还有什么？${secret}`, options: [], multiSelect: false }] }, 60_000, T0);
  sent(`question:${question.id}:0`, '1300000000000000012');
  sent(`question:${question.id}:1`, '1300000000000000013');
  const plan = f.store.createAgentQuestion({ callId: `agent:${main.id}:s:p1`, logical: 'main', destination: 'app', kind: 'plan',
    questions: [{ question: '1. 改 A', options: [], multiSelect: false }] }, 60_000, T0);
  // A button approves in the home channel and the approval is never used; the App
  // rejects with a reason; two options and 完成 in the DM, then the rest of that
  // question runs out; the plan's hook goes away.
  assert.ok(f.store.decideApproval(pushed.id, 'approve', OWNER, OWNER, T0 + 1000));
  assert.ok(f.store.decideApproval(removed.id, 'reject', OWNER, OWNER, T0 + 2000, `先备份 ${secret}`, 'app'));
  for (const choice of ['0', '1', 'done']) f.store.questionAction(`q:${question.id}:0:${choice}`, OWNER, OWNER, T0 + 3000);
  f.store.expireAgentQuestion(question.id, T0 + 60_000);
  f.store.expireApprovals(T0 + 60_000);
  f.store.voidAgentQuestion(plan.id, T0 + 61_000);
  const { events } = await f.page(device);
  const shapes = events.reverse().map(({ createdAt, ...event }) => { assert.equal(typeof createdAt, 'number'); return event; });
  const expiresAt = T0 + 60_000;
  assert.deepEqual(shapes, [
    // id 1 is the session started above: heya's own, not in the chat.
    { id: 2, kind: 'out', outlet: 'discord-home', text: '任务 #7 要执行 git push', type: 'approval', category: 'chatter',
      approval: { id: pushed.id, tool: 'Bash', preview: '{"command":"git push","token":"***"}', command: 'git push', detail: 'token：***', expiresAt, task: 7,
        full: { fields: [{ name: 'command', value: 'git push' }, { name: 'token', value: '***' }] } } },
    { id: 3, kind: 'out', outlet: 'app', text: '批准吗？', type: 'approval', category: 'approval', approval: { id: removed.id, tool: 'Bash', preview: '{"command":"rm -rf build"}', command: 'rm -rf build', expiresAt,
      full: { fields: [{ name: 'command', value: 'rm -rf build' }] } } },
    { id: 4, kind: 'out', outlet: 'discord-dm', text: content(`question:${question.id}:0`), type: 'question', category: 'question', question: { id: question.id, index: 0, kind: 'ask', expiresAt,
      item: { question: '先修哪个？', header: '优先', options: [{ label: '登录', description: '用户在催' }, { label: '支付' }], multiSelect: true } } },
    { id: 5, kind: 'out', outlet: 'discord-dm', text: content(`question:${question.id}:1`), type: 'question', category: 'question', question: { id: question.id, index: 1, kind: 'ask', expiresAt,
      item: { question: '还有什么？***', options: [], multiSelect: false } } },
    { id: 6, kind: 'out', outlet: 'app', text: content(`question:${plan.id}:0`), type: 'question', category: 'question', question: { id: plan.id, index: 0, kind: 'plan', expiresAt,
      item: { question: '1. 改 A', options: [], multiSelect: false } } },
    { id: 7, kind: 'decision', outlet: 'discord-home', target: 'approval', targetId: pushed.id, status: 'approved', via: 'discord', text: '✅ 已批准' },
    { id: 8, kind: 'decision', outlet: 'app', target: 'approval', targetId: removed.id, status: 'rejected', via: 'app', text: '❌ 已拒绝：先备份 ***' },
    { id: 9, kind: 'decision', outlet: 'discord-dm', target: 'question', targetId: question.id, index: 0, status: 'answered', via: 'discord',
      text: '✅ 已回答：登录、支付', answer: '登录、支付' },
    { id: 10, kind: 'decision', outlet: 'discord-dm', target: 'question', targetId: question.id, status: 'expired', via: 'timeout', text: '⌛ 过期没答' },
    { id: 11, kind: 'decision', outlet: 'discord-home', target: 'approval', targetId: pushed.id, status: 'voided', via: 'timeout',
      text: '批准了，但 heya 那边已经不等了，没有执行' },
    { id: 12, kind: 'decision', outlet: 'app', target: 'question', targetId: plan.id, status: 'voided', via: 'system', text: '这轮已经结束，没有回答' },
  ]);
  // The stream sends the very same JSON.
  await until(() => live.events().length === 11, 'every event');
  assert.deepEqual(live.events(), events);
  f.assertNoSecrets(OWNER, HOME, '1300000000000000011', '1300000000000000012', '1300000000000000013', secret);
});

test('app channel: a device\'s last use is written at most once a minute, and only for a verified request', async t => {
  const f = await setup(t);
  const device = f.device();
  const lastUsed = () => f.store.appDevice(device.id)!.lastUsedAt;
  assert.equal(lastUsed(), null);
  await f.request(device, 'GET', '/api/me');
  assert.equal(lastUsed(), T0);
  f.clock.now = T0 + 59_999;
  await f.request(device, 'GET', '/api/history');
  assert.equal(lastUsed(), T0);
  f.clock.now = T0 + 60_000;
  await f.request(device, 'GET', '/api/me');
  assert.equal(lastUsed(), T0 + 60_000);
  f.clock.now = T0 + 200_000;
  assert.equal((await f.request(device, 'GET', '/api/me', undefined, { key: deviceKey() })).status, 401);
  assert.equal(lastUsed(), T0 + 60_000);
});

test('app channel: send() pushes at once and names an App message; stop() ends streams and waiting senders; close() stops listening', async t => {
  const f = await setup(t, { pushMs: 60_000 });
  const device = f.device();
  const open = await f.events(device);
  await until(() => open.frames().length === 6, 'hello');
  f.note('app', 'a reply');
  const sent = await f.channel.send({ to: 'app', content: 'a reply', replyTo: 'x', chunk: 0, chunks: 1 });
  assert.match(String(sent.messageId), /^app:[A-Za-z0-9_-]{16}$/);
  await until(() => open.events().length === 1, 'the pushed event');
  // Nobody takes this message; stop() answers it.
  const waiting = f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'never taken' }));
  await delay(100);
  f.channel.stop();
  assert.deepEqual(result(await waiting), [503, { error: 'busy' }]);
  await open.done;
  assert.deepEqual(result(await f.request(device, 'GET', '/api/me')), [503, { error: 'busy' }]);
  let handed = 0;
  await f.channel.receive(async () => { handed++; });
  assert.equal(handed, 0);
  await f.channel.close();
  await assert.rejects(call(f.port, 'GET', '/api/me'), { code: 'ECONNREFUSED' });
});

test('app channel: unknown paths and methods get 404; only history takes a query string', async t => {
  const f = await setup(t);
  const device = f.device();
  for (const [method, path] of [['GET', '/'], ['GET', '/api/pair'], ['POST', '/api/me'], ['GET', '/api/me/'], ['DELETE', '/api/messages'], ['GET', '/api/unknown']])
    assert.deepEqual(result(await f.request(device, method, path)), [404, { error: 'not-found' }], `${method} ${path}`);
  for (const path of ['/api/me?x=1', '/api/events?since=3'])
    assert.deepEqual(result(await f.request(device, 'GET', path)), [400, { error: 'invalid' }], path);
});

test('app channel: request log lines name only the routes it serves; a made-up path never reaches the log', async t => {
  const f = await setup(t);
  const device = f.device();
  const secret = 'sk-FAKE-app-path-secret-91d2';
  assert.deepEqual(result(await call(f.port, 'GET', `/api/${secret}`)), [404, { error: 'not-found' }]);
  assert.deepEqual(result(await call(f.port, 'POST', `/api/messages/${secret}`)), [404, { error: 'not-found' }]);
  assert.deepEqual(result(await f.request(device, 'GET', `/api/me?token=${secret}`)), [400, { error: 'invalid' }]);
  const requests = () => f.logs.filter(line => line.startsWith('app http: '));
  await until(() => requests().length === 3, 'three request lines');
  assert.deepEqual(requests(), ['app http: unknown route 404', 'app http: unknown route 404', 'app http: GET /api/me 400 invalid']);
  f.assertNoSecrets(secret);
});

test('app channel: session request logs name their routes, not unknown route', async t => {
  const f = await setup(t), id = 'a'.repeat(16);
  const routes = ['GET /api/sessions/:id', 'GET /api/sessions/:id/messages', 'GET /api/sessions/:id/images/:ref/:n', 'POST /api/sessions/:id/seen'];
  for (const route of routes) {
    const [method, path] = route.split(' ');
    assert.equal((await call(f.port, method, path!.replace(':id', id).replace(':ref', '0a3c2952-2e98-4349-937d-97ea54663558').replace(':n', '1'))).status, 401);
  }
  const requests = () => f.logs.filter(line => line.startsWith('app http: '));
  await until(() => requests().length === routes.length, 'session route request lines');
  assert.deepEqual(requests(), routes.map(route => `app http: ${route} 401`));
});

test('app channel: task and memory request logs register every fixed route', async t => {
  const f = await setup(t);
  const routes = ['GET /api/tasks/:id', 'POST /api/tasks/:id/messages', 'POST /api/tasks/:id/stop', 'POST /api/tasks/:id/close',
    'PATCH /api/memory/:id', 'DELETE /api/memory/:id', 'POST /api/memory/:id/restore', 'GET /api/memory', 'GET /api/terminal'];
  const id = '712345', secret = 'fake-route-query-secret-91d2';
  const expected: string[] = [];
  for (const route of routes) {
    const [method, path] = route.split(' ');
    // Authentication fails after route lookup, without invoking task actions.
    const reply = await call(f.port, method, `${path.replace(':id', id)}?token=${secret}`);
    assert.equal(reply.status, 401);
    expected.push(`app http: ${route} 401`);
  }
  assert.equal((await call(f.port, 'GET', `/api/tasks/01?token=${secret}`)).status, 404);
  // Only a prefix the routes themselves have is named, never the ID or query.
  expected.push('app http: unknown route 404 GET /api/tasks/*');
  const requests = () => f.logs.filter(line => line.startsWith('app http: '));
  await until(() => requests().length === expected.length, 'fixed route request lines');
  assert.deepEqual(requests(), expected);
  assert.equal(requests().some(line => line.includes(id)), false);
  f.assertNoSecrets(secret);
});

test('app cards: approvals return 200/409/404, reject invalid input, and edit the Discord message', async t => {
  const f = await setup(t), device = f.device();
  const { deliver } = await import('../src/outbox/index.ts');
  const sent: string[] = [], edits: string[] = [];
  const discord = { receive: async () => {}, stop() {}, send: async (message: { content: string }) => {
    sent.push(message.content); return { messageId: `discord-${sent.length}` };
  }, edit: async (to: string, id: string, content: string) => { assert.equal(to, OWNER); assert.equal(id, 'discord-1'); edits.push(content); } };
  const approval = f.store.createApproval('agent:1:app-test', 'Bash', {}, OWNER, 10000, T0);
  await deliver(f.store, discord, 1000, undefined, Math.random, () => false, 'discord');
  const path = `/api/approvals/${approval.id}`;
  for (const body of [{}, { decision: 'yes' }, { decision: ['approve'] }, { decision: 'reject', reason: '' }, { decision: 'reject', reason: 'x'.repeat(501) },
    { decision: 'approve', reason: 'why' }, { decision: 'reject', reason: 1 }, { decision: 'reject', extra: 1 }])
    assert.equal((await f.request(device, 'POST', path, JSON.stringify(body))).status, 400);
  const secret = 'sk-ant-' + 'a'.repeat(40);
  assert.deepEqual(result(await f.request(device, 'POST', path, JSON.stringify({ decision: 'reject', reason: secret }))), [200, { status: 'rejected' }]);
  assert.deepEqual(result(await f.request(device, 'POST', path, '{"decision":"reject"}')), [200, { status: 'rejected' }]);
  assert.deepEqual(result(await f.request(device, 'POST', path, '{"decision":"approve"}')), [409, { error: 'decided', status: 'rejected', text: '❌ 已拒绝：***' }]);
  await deliver(f.store, discord, 1000, undefined, Math.random, () => false, 'discord');
  assert.equal(edits.length, 1); assert.ok(edits[0].includes(sent[0])); assert.match(edits[0], /拒绝/);
  assert.ok(!f.store.approvalReason(approval.id)!.includes(secret));
  const foreign = f.store.createApproval('agent:1:foreign', 'Bash', {}, 'channel:foreign', 10000, T0);
  for (const id of [foreign.id, '0'.repeat(32)]) assert.equal((await f.request(device, 'POST', `/api/approvals/${id}`, '{"decision":"approve"}')).status, 404);
  const expired = f.store.createApproval('agent:1:expired', 'Bash', {}, 'app', 1, T0 - 10);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/approvals/${expired.id}`, '{"decision":"approve"}')), [409, { error: 'decided', status: 'expired', text: '⌛ 过期没批，这条命令没有执行' }]);
  assert.equal(f.store.eventsBefore(undefined, 100).find(e => e.kind === 'decision' && e.data?.targetId === approval.id)!.data!.via, 'app');
  f.assertNoSecrets(secret);
});

test('app cards: structured questions validate choices, text and plans; pending keeps answered items and sorts tasks last', async t => {
  const f = await setup(t), device = f.device();
  const task = f.store.createApproval('agent:1:task', 'Bash', {}, OWNER, 10000, T0 - 100);
  // A real task session identifies task-owned approvals.
  const taskSession = f.store.createAgentSession({ logical: 'task:1', kind: 'claude', agentName: 'task-demo', cwd: f.home, tokenHash: '0'.repeat(64) }, T0);
  f.store.db.prepare('UPDATE approvals SET callId=? WHERE id=?').run(`agent:${taskSession.id}:task`, task.id);
  const question = f.store.createAgentQuestion({ callId: 'q1', logical: 'main', destination: OWNER, kind: 'ask', questions: [
    { question: 'one?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false },
    { question: 'many?', options: [{ label: 'C' }, { label: 'D' }], multiSelect: true }] }, 10000, T0);
  const post = (body: unknown, id = question.id) => f.request(device, 'POST', `/api/questions/${id}`, JSON.stringify(body));
  for (const body of [{ index: -1, selected: [0] }, { index: 2, text: 'ok' }, { index: 0, selected: [] }, { index: 0, selected: [0, 1] },
    { index: 1, selected: [] }, { index: 1, selected: [0, 0] }, { index: 1, selected: [2] }, { index: 1, selected: [0.5] }, { index: 0, text: '' },
    { index: 0, text: 'x'.repeat(2001) }, { index: 0, selected: [0], text: 'A' }, { index: 0, approve: true }, { index: 0, attachments: [] }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal((await post({ index: 0, selected: [0] }, '0'.repeat(32))).status, 404);
  let pending = json(await f.request(device, 'GET', '/api/pending')).items as Json[];
  assert.deepEqual(pending.map(i => [i.target, i.index]), [['question', 0], ['question', 1], ['approval', undefined]]);
  assert.ok(pending.every(i => Number.isSafeInteger(i.eventId)));
  assert.deepEqual(result(await post({ index: 0, selected: [1] })), [200, { status: 'answered' }]);
  assert.deepEqual(result(await post({ index: 0, text: 'again' })), [409, { error: 'decided', status: 'answered', text: '✅ 已回答：B' }]);
  pending = json(await f.request(device, 'GET', '/api/pending')).items as Json[];
  assert.deepEqual(pending.slice(0, 2).map(i => i.answered), [true, false]);
  assert.deepEqual(result(await post({ index: 1, selected: [1, 0] })), [200, { status: 'answered' }]);
  assert.equal(f.store.agentQuestion(question.id)!.status, 'answered');
  assert.equal((json(await f.request(device, 'GET', '/api/pending')).items as Json[]).length, 1);
  const plan = f.store.createAgentQuestion({ callId: 'p1', logical: 'main', destination: 'app', kind: 'plan', questions: [
    { question: 'plan', options: [], multiSelect: false }] }, 10000, T0);
  for (const body of [{ index: 0 }, { index: 0, approve: false }, { index: 0, selected: [0] }, { index: 0, approve: true, text: 'extra' }])
    assert.equal((await post(body, plan.id)).status, 400);
  assert.deepEqual(result(await post({ index: 0, approve: false, text: '先备份' }, plan.id)), [200, { status: 'answered' }]);
  assert.deepEqual(f.store.agentQuestion(plan.id)!.answers[0], { selected: [], done: true, decision: 'revise', text: '先备份' });
  const expired = f.store.createAgentQuestion({ callId: 'expired-q', logical: 'main', destination: 'app', kind: 'ask', questions: question.questions }, 1, T0 - 10);
  assert.deepEqual(result(await post({ index: 0, text: 'late' }, expired.id)), [409, { error: 'decided', status: 'expired', text: '⌛ 过期没答' }]);
  const voided = f.store.createAgentQuestion({ callId: 'void-q', logical: 'main', destination: 'app', kind: 'ask', questions: question.questions }, 10000, T0);
  f.store.voidAgentQuestion(voided.id, T0);
  assert.deepEqual(result(await post({ index: 0, text: 'late' }, voided.id)), [409, { error: 'decided', status: 'voided', text: '这轮已经结束，没有回答' }]);
});

test('app cards : an answer in words carries the device\'s pictures as path lines; choices take none; another device\'s or a used one is refused', async t => {
  const f = await setup(t), device = f.device(), other = f.device();
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const mine = f.store.uploadAppAttachment(device.id, png, 'image/png', T0), theirs = f.store.uploadAppAttachment(other.id, png, 'image/png', T0);
  const ask = () => f.store.createAgentQuestion({ callId: `q-${Math.random()}`, logical: 'main', destination: OWNER, kind: 'ask', questions: [
    { question: 'one?', options: [{ label: 'A' }], multiSelect: false }] }, 10000, T0);
  const question = ask();
  const post = (body: unknown, id = question.id) => f.request(device, 'POST', `/api/questions/${id}`, JSON.stringify(body));
  for (const body of [{ index: 0, selected: [0], attachments: [mine.id] }, { index: 0, approve: true, attachments: [mine.id] }, { index: 0, text: '', attachments: [] },
    { index: 0, text: 'x', attachments: ['nope'] }, { index: 0, text: 'x', attachments: [mine.id, mine.id] }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.deepEqual(result(await post({ index: 0, text: 'x', attachments: [theirs.id] })), [409, { error: 'attachment' }]);
  assert.equal(f.store.agentQuestion(question.id)!.answers[0]!.done, false, 'a refused picture answers nothing');
  assert.deepEqual(result(await post({ index: 0, attachments: [mine.id] })), [200, { status: 'answered' }], 'pictures alone');
  assert.equal(f.store.agentQuestion(question.id)!.answers[0]!.text, `（见附图）\n\n[用户发来的图片] ${mine.path}`);
  assert.equal(f.store.appAttachment(mine.id)!.usedBy, `question:${question.id}:0`);
  // What Heya shows of the answer keeps the words, not where the picture lies on the Mac.
  const decided = f.store.db.prepare("SELECT text,data FROM conversation_events WHERE kind='decision' ORDER BY id DESC LIMIT 1").get() as { text: string; data: string };
  assert.doesNotMatch(decided.text + decided.data, /inbox|老板发来的/);
  assert.deepEqual(result(await post({ index: 0, text: '又一张', attachments: [mine.id] }, ask().id)), [409, { error: 'attachment' }]);
  const plan = f.store.createAgentQuestion({ callId: 'p-pic', logical: 'main', destination: 'app', kind: 'plan', questions: [{ question: 'plan', options: [], multiSelect: false }] }, 10000, T0);
  const second = f.store.uploadAppAttachment(device.id, png, 'image/png', T0);
  assert.deepEqual(result(await post({ index: 0, approve: false, text: '照这个改', attachments: [second.id] }, plan.id)), [200, { status: 'answered' }]);
  assert.deepEqual(f.store.agentQuestion(plan.id)!.answers[0], { selected: [], done: true, decision: 'revise', text: `照这个改\n\n[用户发来的图片] ${second.path}` });
});

test('app data: status/tasks providers, handled whitelist and rollback, quote validation and persistence', async t => {
  const f = await setup(t, { statusData: () => ({ session: null, turn: { queued: 2 } }), taskData: () => [{ id: 1, title: 'test' }] });
  const device = f.device(); f.admit();
  assert.deepEqual(json(await f.request(device, 'GET', '/api/status')), { session: null, turn: { queued: 2 }, apiMajor: 1 });
  assert.deepEqual(json(await f.request(device, 'GET', '/api/tasks')), { tasks: [{ id: 1, title: 'test', latestReport: null, reportedAt: null, closedAt: null, unseen: false, pinned: false, later: false }] });
  for (const handled of ['command', 'approval', 'question', ['command'], 'unknown', undefined]) {
    const requestId = `discord:${randomUUID()}`;
    f.store.transaction(() => {
      f.store.recordInEvent(requestId, OWNER, 'handled', T0);
      f.store.db.prepare("UPDATE conversation_events SET data=? WHERE requestId=?").run(JSON.stringify({ via: 'discord', handled }), requestId);
    });
  }
  assert.throws(() => f.store.transaction(() => {
    f.store.recordInEvent('discord:rollback-handled', OWNER, 'rollback', T0);
    f.store.db.prepare("UPDATE conversation_events SET data=? WHERE requestId=?").run(JSON.stringify({ via: 'discord', handled: 'command' }), 'discord:rollback-handled');
    throw new Error('rollback');
  }));
  const page = await f.page(device);
  assert.deepEqual(page.events.map(e => e.handled), [undefined, undefined, undefined, 'question', 'approval', 'command']);
  const quote = { target: 'question', id: 'a'.repeat(32), index: 0 };
  for (const bad of [null, {}, { ...quote, target: 'approval' }, { ...quote, index: -1 }, { ...quote, id: '' }, { ...quote, extra: 1 }])
    assert.equal((await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'answer', quote: bad }))).status, 400);
  const clientId = randomUUID();
  assert.equal((await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, text: '原问题\n回答', quote }))).status, 200);
  assert.deepEqual((await f.page(device)).events[0].quote, quote);
});

test('app live: snapshots before backlog, subscribed progress including terminal then empty, pending and session changes', async t => {
  let listener: ((state: import('../src/agent/progress.ts').ProgressState) => void) | undefined;
  const f = await setup(t, { pushMs: 100, progress: { current: () => undefined, subscribe: fn => { listener = fn; return () => { listener = undefined; }; } } });
  const device = f.device(); f.note('app', 'backlog');
  const open = await f.events(device, 0);
  await until(() => open.events().length === 1);
  assert.deepEqual(open.frames().slice(0, 7).map(frame => frame.event), ['hello', 'progress', 'pending', 'session', 'tasks', 'queue', 'event']);
  const state = { batchId: 'hidden', outlet: `channel:${HOME}`, startedAt: T0, phase: 'working' as const, relays: { first: [], total: 0 } };
  listener!(state);
  await until(() => open.frames().some(frame => (frame.data as Json)?.phase === 'working'));
  listener!({ ...state, phase: 'done', endedAt: T0 + 1, ...{ interrupted: true } });
  await until(() => open.frames().filter(frame => frame.event === 'progress').length >= 4);
  const progress = open.frames().filter(frame => frame.event === 'progress');
  assert.deepEqual(progress.at(-1)!.data, {});
  assert.deepEqual(progress.at(-2)!.data, { outlet: 'discord-home', startedAt: T0, phase: 'done', endedAt: T0 + 1, interrupted: true, relays: { first: [], total: 0 } });
  const approval = f.store.createApproval('live-approval', 'Bash', {}, 'app', 10000, T0);
  await until(() => open.frames().some(frame => frame.event === 'pending' && (frame.data as Json).count === 1));
  await f.request(device, 'POST', `/api/approvals/${approval.id}`, '{"decision":"approve"}');
  await until(() => open.frames().filter(frame => frame.event === 'pending').length === 3);
  f.channel.publishSession({ state: 'rotating', reason: 'idle' });
  f.channel.publishSession({ state: 'ready' });
  await until(() => open.frames().filter(frame => frame.event === 'session').length === 3);
  for (const frame of open.frames().filter(frame => ['progress', 'pending', 'session', 'tasks', 'queue'].includes(frame.event ?? ''))) assert.equal(frame.id, undefined);
});

test('app live: sessions and seat-status frames after hello for a device that read them, on their interval; a 304 for an unchanged conversation', async t => {
  const owner = mkdtempSync(join(tmpdir(), 'heya-app-owner-'));
  t.after(() => rmSync(owner, { recursive: true, force: true }));
  const write = (sid: string, status: string) => {
    mkdirSync(join(owner, '.heya', 'owner-sessions', sid), { recursive: true });
    writeFileSync(join(owner, '.heya', 'owner-sessions', sid, 'state'), `${status}\n${T0}\nclaude\n42\nWed Oct 28 12:00:00 2026\n/repo/heya\n\n摘要\n`);
  };
  write('one', 'working');
  const f = await setup(t, { sessionsMs: 50, ownerSessions: { home: owner, host: 'mac', alive: () => true } });
  const mac = f.device(), phone = f.device();
  // The Mac reads the list once (before its stream opens it reads nothing).
  assert.deepEqual(json(await f.request(mac, 'GET', '/api/sessions')), { sessions: [], unreachable: [] });
  assert.equal(json(await f.request(mac, 'GET', '/api/seats/status')).dispatch !== undefined, true);
  const open = await f.events(mac), other = await f.events(phone);
  await until(() => open.frames().some(frame => frame.event === 'sessions'), 'sessions snapshot');
  const names = open.frames().map(frame => frame.event);
  // seat-status is in the snapshot right after hello; the list follows its first read.
  assert.deepEqual(names.slice(0, 7), ['hello', 'progress', 'pending', 'session', 'tasks', 'queue', 'seat-status']);
  const first = open.frames().find(frame => frame.event === 'sessions')!;
  assert.equal(first.id, undefined);
  assert.deepEqual(first.data, json(await f.request(mac, 'GET', '/api/sessions')));
  assert.deepEqual((first.data as any).sessions.map((row: any) => row.state), ['working']);
  // The session finishes: the next read sends it, unasked.
  write('one', 'done');
  await until(() => open.frames().filter(frame => frame.event === 'sessions').length >= 2, 'sessions change');
  assert.deepEqual((open.frames().filter(frame => frame.event === 'sessions').at(-1)!.data as any).sessions.map((row: any) => [row.state, row.seen]), [['done', false]]);
  await delay(200);
  // Unchanged reads send nothing; the iPhone, which never read them, gets neither frame.
  assert.equal(open.frames().filter(frame => frame.event === 'sessions').length, 2);
  assert.ok(!other.frames().some(frame => frame.event === 'sessions' || frame.event === 'seat-status'));
  // An unchanged conversation over real HTTP: 304 with the same signature scheme, If-None-Match unsigned.
  const id = (first.data as any).sessions[0].id, path = `/api/sessions/${id}/messages`;
  const get = (etag?: string) => call(f.port, 'GET', path, { ...signedHeaders(mac.key, 'GET', path, { device: mac.id, timestamp: f.clock.now }), ...(etag ? { 'if-none-match': etag } : {}) });
  const full = await get();
  assert.equal(full.status, 200); assert.deepEqual(full.json, { messages: [], unavailable: 'no-transcript' });
  const etag = full.headers.etag as string;
  const again = await get(etag);
  assert.equal(again.status, 304); assert.equal(again.text, ''); assert.equal(again.headers.etag, etag);
  assert.ok(f.logs.includes('app http: GET /api/sessions/:id/messages 304'));
  f.assertNoSecrets();
});

test('app development demonstrations use real cards, progress and reason-bearing sessions', async t => {
  const { appDemo, DEMO_COMMANDS } = await import('../scripts/app-dev-demo.ts');
  const f = await setup(t);
  const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'dev', cwd: f.home, tokenHash: '0'.repeat(64) }, T0);
  const progress: string[] = [], sessions: unknown[] = [], waits: number[] = [];
  for (const command of DEMO_COMMANDS) assert.equal(await appDemo(command, { store: f.store, sessionRow: session.id, home: f.home, now: () => T0,
    wait: async ms => { waits.push(ms); }, app: { publishProgress: state => { progress.push(state.phase); }, publishSession: state => { sessions.push(state); } } }), true);
  assert.deepEqual(progress, ['working', 'waiting', 'done']);
  assert.deepEqual(waits, [3000, 3000, 3000]);
  assert.deepEqual(sessions, [{ state: 'rotating', reason: 'new' }, { state: 'ready' }]);
  const pending = f.store.appPending(T0);
  assert.deepEqual(pending.map(i => i.target), ['approval', 'question', 'question', 'question']);
  assert.equal(f.store.agentQuestion(pending[2].id)!.questions[1].multiSelect, true);
  const events = (await f.page(f.device())).events.filter(e => e.kind === 'session');
  assert.deepEqual(events.map(e => e.reason), ['new'], 'the session started at setup is not in the chat');
});

test('app sessions: each rotation reason persists once; startup and a resumed session do not invent a reason', async t => {
  const f = await setup(t);
  const create = (name: string) => f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: name, cwd: f.home,
    tokenHash: randomBytes(32).toString('hex') }, T0);
  let old = create('initial');
  for (const reason of ['new', 'context', 'idle'] as const) {
    f.store.beginAppRotation(old.id, reason); f.store.setAgentSessionStatus(old.id, 'ended', T0);
    f.store.recordRotation(old.id, reason, T0);
    old = create(`after-${reason}`);
    const event = f.store.eventsBefore(undefined, 1)[0];
    assert.equal(event.kind, 'session'); assert.equal(event.data?.reason, reason);
  }
  const count = f.store.eventBounds().watermark;
  f.store.setAgentSessionStatus(old.id, 'active', T0);
  assert.equal(f.store.eventBounds().watermark, count);
  f.store.setAgentSessionStatus(old.id, 'ended', T0);
  create('restart');
  const latest = f.store.eventsBefore(undefined, 1)[0];
  assert.equal(latest.kind, 'session'); assert.equal(latest.data?.reason, undefined);
});

// A new session heya starts
// on its own was two lines each time the context filled.
test('app chat: a new session heya starts on its own, and the old notice of a full context, stay out of history and the stream; /new stays', async t => {
  const f = await setup(t), device = f.device();
  const live = await f.events(device);
  await until(() => live.frames().length === 6, 'hello');
  const create = (name: string) => f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: name, cwd: f.home,
    tokenHash: randomBytes(32).toString('hex') }, T0);
  let old = create('initial');
  for (const reason of ['context', 'idle', 'new'] as const) {
    f.store.beginAppRotation(old.id, reason); f.store.setAgentSessionStatus(old.id, 'ended', T0);
    f.store.recordRotation(old.id, reason, T0);
    old = create(`after-${reason}`);
  }
  f.store.enqueueNotice(`agent-notice:${randomUUID()}`, { to: OWNER, content: 'heya 的上下文快满了，已换新会话，带上了上一会话的交接摘要。', replyTo: 'x', chunk: 0, chunks: 1 }, T0);
  f.note(OWNER, '好的');
  const shown = (events: Record<string, unknown>[]) => events.map(e => e.kind === 'session' ? `session:${e.reason}` : `${e.kind}:${e.text}`);
  const { events } = await f.page(device);
  assert.deepEqual(shown(events), ['out:好的', 'session:new']);
  assert.deepEqual(events[1], { id: 4, kind: 'session', text: '', createdAt: T0, reason: 'new' });
  await until(() => live.events().length === 2, 'what the chat shows');
  assert.deepEqual(shown(live.events()), ['session:new', 'out:好的']);
  assert.equal(f.store.eventBounds().watermark, 6, 'the store keeps every event');
});

test('app cards: text answers redact; plan approval; foreign questions stay hidden; used approvals remain approved', async t => {
  const f = await setup(t), device = f.device();
  const ask = (callId: string, destination: string, kind: 'ask' | 'plan') => f.store.createAgentQuestion({ callId, logical: 'main', destination, kind,
    questions: [{ question: 'question', options: kind === 'plan' ? [] : [{ label: 'A' }], multiSelect: false }] }, 10000, T0);
  const secret = 'sk-ant-' + 'z'.repeat(40);
  const question = ask('text', 'app', 'ask');
  assert.deepEqual(result(await f.request(device, 'POST', `/api/questions/${question.id}`, JSON.stringify({ index: 0, text: secret }))), [200, { status: 'answered' }]);
  assert.ok(!JSON.stringify(f.store.agentQuestion(question.id)).includes(secret));
  const plan = ask('approve-plan', 'app', 'plan');
  assert.deepEqual(result(await f.request(device, 'POST', `/api/questions/${plan.id}`, '{"index":0,"approve":true}')), [200, { status: 'answered' }]);
  const foreign = ask('foreign', 'channel:foreign', 'ask');
  assert.equal((await f.request(device, 'POST', `/api/questions/${foreign.id}`, '{"index":0,"text":"answer"}')).status, 404);
  const approval = f.store.createApproval('voided', 'Bash', {}, 'app', 10000, T0);
  f.store.voidApproval(approval.id, T0);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/approvals/${approval.id}`, '{"decision":"approve"}')), [409, { error: 'decided', status: 'voided', text: '没回答，这条命令没有执行' }]);
  const used = f.store.createApproval('used', 'Bash', {}, 'app', 10000, T0);
  await f.request(device, 'POST', `/api/approvals/${used.id}`, '{"decision":"approve"}');
  f.store.useApproval('used', 'Bash', {}, T0);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/approvals/${used.id}`, '{"decision":"approve"}')), [200, { status: 'approved' }]);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/approvals/${used.id}`, '{"decision":"reject"}')), [409, { error: 'decided', status: 'approved', text: '✅ 已批准' }]);
  f.assertNoSecrets(secret);
});

test('app approvals: approval retries before and after use, and an opposite decision made elsewhere', async t => {
  const f = await setup(t), device = f.device();
  const approval = f.store.createApproval('approve-retry', 'Bash', {}, OWNER, 10000, T0);
  const post = (id: string, decision: string) => f.request(device, 'POST', `/api/approvals/${id}`, JSON.stringify({ decision }));
  for (let i = 0; i < 2; i++) assert.deepEqual(result(await post(approval.id, 'approve')), [200, { status: 'approved' }]);
  assert.equal(f.store.useApproval('approve-retry', 'Bash', {}, T0), true);
  assert.deepEqual(result(await post(approval.id, 'approve')), [200, { status: 'approved' }]);
  assert.deepEqual(result(await post(approval.id, 'reject')), [409, { error: 'decided', status: 'approved', text: '✅ 已批准' }]);
  const elsewhere = f.store.createApproval('elsewhere', 'Bash', {}, OWNER, 10000, T0);
  f.store.decideApproval(elsewhere.id, 'reject', OWNER, OWNER, T0, '先备份', 'discord');
  assert.deepEqual(result(await post(elsewhere.id, 'approve')), [409, { error: 'decided', status: 'rejected', text: '❌ 已拒绝：先备份' }]);
});

test('app questions: answering on App edits the original Discord message with its final answer', async t => {
  const { deliver } = await import('../src/outbox/index.ts');
  const f = await setup(t), device = f.device();
  const question = f.store.createAgentQuestion({ callId: 'discord-question', logical: 'main', destination: OWNER, kind: 'ask',
    questions: [{ question: '选哪个？', options: [{ label: '登录' }, { label: '支付' }], multiSelect: true }] }, 10000, T0);
  const edits: unknown[][] = [], sent: string[] = [];
  const discord = { receive: async () => {}, stop() {}, send: async (message: { content: string }) => {
    sent.push(message.content); return { messageId: 'original-question-message' };
  }, edit: async (to: string, id: string, content: string) => { edits.push([to, id, content]); } };
  await deliver(f.store, discord, 1000, T0);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/questions/${question.id}`, '{"index":0,"selected":[1,0]}')), [200, { status: 'answered' }]);
  await deliver(f.store, discord, 1000, T0);
  assert.equal(edits.length, 1);
  assert.deepEqual(edits[0].slice(0, 2), [OWNER, 'original-question-message']);
  assert.ok(String(edits[0][2]).startsWith(sent[0]));
  assert.match(String(edits[0][2]), /已回答：登录、支付/);
});

test('app pending: exact event links and card content, expired items excluded and equal-time event order retained', async t => {
  const f = await setup(t), device = f.device();
  const approval = f.store.createApproval('pending-main', 'Bash', { command: 'echo ok' }, OWNER, 10000, T0);
  const question = f.store.createAgentQuestion({ callId: 'pending-q', logical: 'main', destination: 'app', kind: 'ask', questions: [
    { question: 'one', options: [{ label: 'A' }], multiSelect: false },
    { question: 'two', options: [{ label: 'B' }], multiSelect: false }] }, 10000, T0);
  f.store.createApproval('expired-pending', 'Bash', {}, 'app', 1, T0 - 1);
  f.store.createAgentQuestion({ callId: 'expired-pending-q', logical: 'main', destination: OWNER, kind: 'ask', questions: question.questions }, 1, T0 - 1);
  const items = json(await f.request(device, 'GET', '/api/pending')).items as Json[];
  const outs = (await f.page(device)).events.filter(e => e.kind === 'out');
  assert.deepEqual(items.map(i => [i.target, i.id, i.index, i.outlet, i.createdAt, i.expiresAt]), [
    ['approval', approval.id, undefined, 'discord-dm', T0, T0 + 10000],
    ['question', question.id, 0, 'app', T0, T0 + 10000], ['question', question.id, 1, 'app', T0, T0 + 10000]]);
  for (const item of items) {
    const out = outs.find(e => e.id === item.eventId)!;
    assert.ok(out);
    const card = (item.approval ?? item.question) as Json;
    assert.equal(card.expiresAt, T0 + 10000);
    assert.deepEqual(card, out.approval ?? out.question);
  }
  assert.deepEqual(items.map(i => i.eventId), [...items.map(i => i.eventId as number)].sort((a, b) => a - b));
});

test('app pending and history: cards without deadlines retain their content', async t => {
  const f = await setup(t), device = f.device();
  const session = f.store.createAgentSession({ logical: 'task:7', kind: 'claude', agentName: 'heya-task-7',
    cwd: f.home, tokenHash: 'b'.repeat(64) }, T0);
  const approval = f.store.createApproval(`agent:${session.id}:s:a1`, 'Bash', { command: 'echo ok' }, 'app', 10000, T0,
    undefined, { noDeadline: true });
  const item = { question: '继续吗？', options: [{ label: '继续' }], multiSelect: false };
  const question = f.store.createAgentQuestion({ callId: `agent:${session.id}:s:q1`, logical: 'task:7',
    destination: 'app', kind: 'ask', questions: [item] }, undefined, T0);
  const items = json(await f.request(device, 'GET', '/api/pending')).items as Json[];
  const { events } = await f.page(device);
  assert.equal(items.length, 2);
  for (const [target, id, card] of [
    ['approval', approval.id, { id: approval.id, tool: 'Bash', preview: '{"command":"echo ok"}', command: 'echo ok', task: 7,
      full: { fields: [{ name: 'command', value: 'echo ok' }] } }],
    ['question', question.id, { id: question.id, index: 0, kind: 'ask', item }],
  ] as const) {
    const pending = items.find(entry => entry.target === target && entry.id === id);
    assert.ok(pending);
    assert.equal(pending.task, 7);
    assert.equal(Object.hasOwn(pending, 'expiresAt'), false);
    assert.deepEqual(pending[target], card);
    assert.deepEqual(events.find(event => event.id === pending.eventId)?.[target], card);
  }
});

test('app SSE keeps complete no-deadline cards', async t => {
  const f = await setup(t), device = f.device();
  const live = await f.events(device);
  await until(() => live.frames().length === 6, 'hello');
  const details = { preview: 'echo ok', summary: 'Run a check', label: 'Command review', why: 'Writes a result',
    command: 'echo ok', detail: 'Result details' };
  const approval = f.store.createApproval('no-deadline-approval', 'Bash', {}, 'app', 10000, T0, undefined,
    { ...details, noDeadline: true });
  const item = { question: 'Continue?', options: [{ label: 'Yes' }], multiSelect: false };
  const question = f.store.createAgentQuestion({ callId: 'no-deadline-question', logical: 'main', destination: 'app',
    kind: 'ask', questions: [item] }, undefined, T0);
  await until(() => live.events().length === 2, 'approval and question');
  for (const [target, expected] of [
    ['approval', { id: approval.id, tool: 'Bash', ...details }],
    ['question', { id: question.id, index: 0, kind: 'ask', item }],
  ] as const) {
    assert.deepEqual(live.events().find(event => event.type === target)?.[target], expected);
  }
});

test('app data: statusData and taskData are returned with all fields intact', async t => {
  const { taskData } = await import('../src/agent/tasks.ts');
  let status: () => unknown = () => undefined, tasks: () => unknown[] = () => [];
  const f = await setup(t, { statusData: () => status(), taskData: () => tasks() });
  const router = new AgentRouter({ home: f.home, store: f.store, ownerUserId: OWNER, homeChannelId: HOME, now: () => T0, log: () => {},
    sessions: { ensure: async () => ({ state: 'offline' }) }, herdr: { prompt: async () => {}, getAgent: async () => undefined } });
  const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'status-main', cwd: f.home, tokenHash: '0'.repeat(64) }, T0);
  f.store.setAgentSessionStatus(session.id, 'active', T0);
  f.store.db.prepare("INSERT INTO agent_tasks(title,status,outlet,createdAt,updatedAt,cwd,kind) VALUES ('task','idle','app',?,?,?,'claude')").run(T0, T0, f.home);
  status = () => router.statusData(); tasks = () => taskData(f.store.agentTasksSince(T0 - 86400000));
  const device = f.device();
  assert.deepEqual(result(await f.request(device, 'GET', '/api/status')), [200, { ...router.statusData(), apiMajor: 1 }]);
  const expected = tasks() as Json[];
  assert.equal(expected.length, 1);
  assert.deepEqual(Object.keys(expected[0]).sort(), ['createdAt', 'dir', 'effort', 'endedAt', 'id', 'kind', 'model', 'seat', 'status', 'title']);
  // #951: the list also says which Heya group (column) the task is in and why.
  assert.deepEqual(result(await f.request(device, 'GET', '/api/tasks')), [200, { tasks: expected.map(task => ({ ...task, latestReport: null, reportedAt: null, closedAt: null, unseen: false, displayState: 'done', decide: false, pinned: false, later: false, background: [], column: 'done', columnReason: 'done', icon: 'check', badge: 'check' })) }]);
});

test('app live: hello and five snapshots precede reset; pending is sent only when its count changes', async t => {
  const f = await setup(t), device = f.device();
  f.note('app', 'old');
  const open = await f.events(device, 999);
  await until(() => open.frames().some(frame => frame.event === 'reset'));
  assert.deepEqual(open.frames().map(frame => frame.event), ['hello', 'progress', 'pending', 'session', 'tasks', 'queue', 'reset']);
  for (let i = 0; i < 4; i++) f.channel.publishSession({ state: 'ready' });
  f.note('app', 'new');
  await until(() => open.events().length === 1);
  assert.equal(open.frames().filter(frame => frame.event === 'pending').length, 1);
});

test('app live: one pending query per push is shared by two connections', async t => {
  const f = await setup(t, { pushMs: 60000 }), device = f.device();
  const first = await f.events(device), second = await f.events(device);
  await until(() => first.frames().length === 6 && second.frames().length === 6);
  const spy = t.mock.method(f.store, 'appPending');
  f.channel.publishSession({ state: 'rotating', reason: 'new' });
  await until(() => first.frames().length === 7 && second.frames().length === 7);
  assert.equal(spy.mock.callCount(), 1);
});

test('app live: backpressure discards intermediate snapshots and drain sends the latest before durable events', async t => {
  const original = ServerResponse.prototype.write;
  let blocked: ServerResponse | undefined, blockNext = false;
  t.mock.method(ServerResponse.prototype, 'write', function (this: ServerResponse, ...args: Parameters<typeof original>) {
    const result = original.apply(this, args);
    if (blockNext && this.req?.url === '/api/events') { blockNext = false; blocked = this; return false; }
    return result;
  });
  const f = await setup(t, { pushMs: 60000 }), device = f.device(), open = await f.events(device);
  await until(() => open.frames().length === 6);
  blockNext = true;
  f.channel.publishSession({ state: 'rotating', reason: 'new' });
  assert.ok(blocked);
  const base = { batchId: 'private', outlet: 'app', startedAt: T0, relays: { first: [], total: 0 } };
  f.channel.publishProgress({ ...base, phase: 'working', step: { summary: 'missed', at: T0 } });
  f.channel.publishProgress({ ...base, phase: 'waiting', waiting: { summary: 'latest' } });
  f.store.createApproval('backpressure', 'Bash', {}, 'app', 10000, T0);
  f.channel.publishSession({ state: 'ready' });
  blocked.emit('drain');
  await until(() => open.events().length === 1);
  const frames = open.frames().slice(7);
  // After the drain only what changed goes out again: tasks and queue are as the stream
  // already has them, so they are not repeated; the durable event still comes last.
  assert.deepEqual(frames.map(frame => frame.event), ['progress', 'pending', 'session', 'event']);
  assert.deepEqual(frames[0].data, { outlet: 'app', startedAt: T0, relays: { first: [], total: 0 }, phase: 'waiting', waiting: { summary: 'latest' } });
  assert.deepEqual(frames[1].data, { count: 1 });
  assert.deepEqual(frames[2].data, { state: 'ready' });
  assert.equal(open.text.includes('missed'), false);
});

for (const path of ['answered', 'uncertain', 'silent'] as const) test(`app rotation: ${path} ends before persisting the divider and ready, without waiting for another message`, async t => {
  const f = await setup(t), device = f.device();
  const create = (name: string) => f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: name, cwd: f.home, tokenHash: randomBytes(32).toString('hex') }, T0);
  const old = create('before-rotation');
  assert.deepEqual(f.store.eventsBefore(undefined, 1)[0].data, null, 'first session has no reason');
  if (path !== 'silent') f.store.updateAgentSessionIds(old.id, { sessionId: 'previous-session' });
  f.store.setAgentSessionStatus(old.id, 'active', T0);
  let ended = false;
  const states: unknown[] = [];
  const router = new AgentRouter({ home: f.home, store: f.store, ownerUserId: OWNER, now: () => T0, log() {},
    sessionState: state => {
      if (state.state === 'ready') {
        assert.equal(ended, true);
        assert.equal(f.store.agentSession(old.id)!.status, 'ended');
        const divider = f.store.eventsBefore(undefined, 1)[0];
        assert.equal(f.store.db.prepare('SELECT id FROM conversation_events WHERE key=?').get(`session:rotated:${old.id}`)?.id, divider.id);
        assert.deepEqual(divider.data, { reason: 'new' });
      }
      states.push(state); f.channel.publishSession(state);
    },
    herdr: { prompt: async () => {}, getAgent: async () => undefined },
    sessions: { ensure: async () => ({ state: 'offline' }), end: async session => {
      assert.equal(f.store.db.prepare('SELECT id FROM conversation_events WHERE key=?').get(`session:rotated:${session.id}`), undefined);
      f.store.setAgentSessionStatus(session.id, 'ended', T0); ended = true;
    } } });
  const open = await f.events(device);
  await until(() => open.frames().length === 6);
  assert.equal(router.answer({ id: 'new', requestId: 'app:new', authorId: device.id, dm: false, via: 'app', content: '/new' }), 'command');
  await router.pump();
  if (path !== 'silent') {
    const id = `handoff:${old.id}`;
    assert.equal(f.store.agentRequest(id)!.replyTo, 'new');
    f.store.transitionAgentRequests([id], 'sending', { batchId: 'handoff', sessionRow: old.id }, T0);
    f.store.transitionAgentRequests([id], 'sent', undefined, T0);
    f.store.transitionAgentRequests([id], path, undefined, T0);
    await router.pump();
  }
  assert.equal(f.store.currentAgentSession('main'), undefined);
  assert.deepEqual(states, [{ state: 'rotating', reason: 'new' }, { state: 'ready' }]);
  await until(() => open.frames().filter(frame => frame.event === 'session').length === 3);
  const dividerId = f.store.db.prepare('SELECT id FROM conversation_events WHERE key=?').get(`session:rotated:${old.id}`)!.id;
  const divider = f.store.eventsBefore(undefined, 100).find(event => event.id === dividerId)!;
  assert.equal(divider.kind, 'session');
  assert.equal(divider.createdAt, T0);
  assert.equal(open.events().filter(event => event.kind === 'session').length, 1);
  f.inbound('app:next', 'app', 'next message');
  const inbound = f.store.eventsBefore(undefined, 1)[0];
  assert.equal(inbound.kind, 'in'); assert.ok(inbound.id > divider.id);
  const count = f.store.eventsBefore(undefined, 100).filter(event => event.kind === 'session').length;
  create('after-rotation');
  assert.equal(f.store.eventsBefore(undefined, 100).filter(event => event.kind === 'session').length, count);
  f.store.recordRotation(old.id, 'new', T0);
  assert.equal(f.store.eventsBefore(undefined, 100).filter(event => event.kind === 'session').length, count, 'recording again is idempotent');
});

test('app rotation: persistent events require event outlets; recovery after an unrotated session has no reason', async t => {
  const f = await setup(t);
  const create = (name: string) => f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: name, cwd: f.home, tokenHash: randomBytes(32).toString('hex') }, T0);
  const old = create('crashed');
  f.store.setAgentSessionStatus(old.id, 'ended', T0);
  const recovered = create('recovery');
  assert.deepEqual(f.store.eventsBefore(undefined, 1)[0], { id: 2, kind: 'session', outlet: '', requestId: null, text: '', data: null, createdAt: T0 });
  const other = new Store(join(f.home, 'no-events.db'));
  try {
    other.recordRotation(1, 'new', T0);
    assert.deepEqual(other.eventsBefore(undefined, 100), []);
  } finally { other.close(); }
});

test('app quote: rejects invalid formats and only emits valid quotes in history and SSE', async t => {
  const f = await setup(t), device = f.device(); f.admit();
  const quote = { target: 'question', id: 'b'.repeat(32), index: 0 };
  for (const bad of [[], 'quote', { ...quote, id: 'B'.repeat(32) }, { ...quote, id: 'b'.repeat(31) },
    { ...quote, index: 0.5 }, { ...quote, index: Number.MAX_SAFE_INTEGER + 1 }, { ...quote, index: '0' }, { ...quote, attachments: [] }])
    assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), text: 'answer', quote: bad }))), [400, { error: 'invalid' }]);
  const open = await f.events(device);
  const clientId = randomUUID();
  assert.equal((await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, text: '原问题\n老板的回答', quote }))).status, 200);
  await until(() => open.events().length === 1);
  assert.deepEqual(open.events()[0].quote, quote);
  assert.deepEqual((await f.page(device)).events[0].quote, quote);
  f.store.recordInEvent('discord:invalid-quote', OWNER, 'bad', T0);
  f.store.db.prepare('UPDATE conversation_events SET data=? WHERE requestId=?').run(JSON.stringify({ via: 'discord', quote: { ...quote, index: -1 } }), 'discord:invalid-quote');
  assert.equal((await f.page(device)).events[0].quote, undefined);
});

test('app events: handled whitelist and transaction rollback apply equally to history and SSE; used is never exposed', async t => {
  const { eventJson } = await import('../src/channels/app/index.ts');
  const f = await setup(t), device = f.device(), open = await f.events(device);
  await until(() => open.frames().length === 6);
  for (const [i, handled] of ['command', 'approval', 'question', 'unknown', null, 1].entries()) {
    f.store.transaction(() => {
      f.store.recordInEvent(`discord:handled-${i}`, OWNER, 'handled', T0);
      f.store.db.prepare('UPDATE conversation_events SET data=? WHERE requestId=?').run(JSON.stringify({ via: 'discord', handled }), `discord:handled-${i}`);
    });
  }
  assert.throws(() => f.store.transaction(() => {
    f.store.recordInEvent('discord:rolled-back', OWNER, 'rollback', T0);
    f.store.db.prepare('UPDATE conversation_events SET data=? WHERE requestId=?').run(JSON.stringify({ via: 'discord', handled: 'command' }), 'discord:rolled-back');
    throw new Error('rollback');
  }));
  await until(() => open.events().length === 6);
  assert.deepEqual(open.events().map(event => event.handled), ['command', 'approval', 'question', undefined, undefined, undefined]);
  assert.deepEqual((await f.page(device)).events, open.events().toReversed());
  assert.equal(f.store.db.prepare('SELECT id FROM conversation_events WHERE requestId=?').get('discord:rolled-back'), undefined);
  assert.equal(eventJson({ id: 1, kind: 'decision', outlet: 'app', requestId: null, text: '', createdAt: T0,
    data: { target: 'approval', status: 'used' } }).status, 'approved');
});

test('app images HTTP: signed raw upload, limits, image-only message, conflicts, download and private logs', async t => {
  const f = await setup(t); f.admit();
  const device = f.device(), other = f.device();
  const pictures = [['image/png', Buffer.from('89504e470d0a1a0a', 'hex')], ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
    ['image/gif', Buffer.from('GIF87a')], ['image/webp', Buffer.from('RIFF0000WEBP')]] as const;
  const upload = (mime: string, bytes: Buffer) => call(f.port, 'POST', '/api/attachments', {
    ...signedHeaders(device.key, 'POST', '/api/attachments', { device: device.id, timestamp: T0, body: bytes }), 'content-type': mime }, bytes);
  const tampered = await call(f.port, 'POST', '/api/attachments', {
    ...signedHeaders(device.key, 'POST', '/api/attachments', {device: device.id, timestamp: T0, body: 'different bytes'}),
    'content-type': 'image/gif' }, pictures[2][1]);
  assert.equal(tampered.status, 401);
  const attachments: string[] = [];
  for (const [mime, bytes] of pictures) {
    const r = await upload(mime, bytes);
    assert.equal(r.status, 201); const a = r.json as {id: string; mime: string; size: number};
    assert.deepEqual(a, {id: a.id, mime, size: bytes.length}); attachments.push(a.id);
  }
  assert.equal((await upload('image/jpeg', pictures[0][1])).status, 201);
  assert.equal((await upload('text/plain', pictures[0][1])).status, 201);
  const large = Buffer.alloc(8388609); pictures[1][1].copy(large);
  const largeUpload = await upload('image/jpeg', large);
  assert.equal(largeUpload.status, 201);
  assert.equal((largeUpload.json as { kind: string }).kind, 'file');
  const clientId = randomUUID(), body = JSON.stringify({clientId, text: '', attachments});
  assert.equal((await f.request(other, 'POST', '/api/messages', body)).status, 409);
  assert.equal(f.store.agentRequest(`app:${clientId}`), undefined);
  assert.equal((await f.request(device, 'POST', '/api/messages', body)).status, 200);
  assert.equal((await f.request(device, 'POST', '/api/messages', body)).status, 200);
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({clientId: randomUUID(), text: '', attachments}))), [409, {error: 'attachment'}]);
  // Up to 20 per message pass the format check; 21 do not.
  const fake = (n: number) => Array.from({ length: n }, () => randomBytes(16).toString('hex'));
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({clientId: randomUUID(), text: '', attachments: fake(20)}))), [409, {error: 'attachment'}]);
  assert.equal((await f.request(device, 'POST', '/api/messages', JSON.stringify({clientId: randomUUID(), text: '', attachments: fake(21)}))).status, 400);
  const page = await f.page(device), event = page.events[0];
  assert.equal(event.text, ''); assert.equal((event.attachments as unknown[]).length, 4);
  assert.equal(JSON.stringify(page).includes(f.home), false);
  const download = await f.request(device, 'GET', `/api/attachments/${attachments[2]}`);
  assert.equal(download.status, 200); assert.equal(download.text, 'GIF87a');
  assert.equal(download.headers['content-type'], 'image/gif'); assert.equal(download.headers['cache-control'], 'private, max-age=86400');
  f.store.enqueueImage('http-outbound-image', 'app', f.store.appAttachment(attachments[2])!.path, 'outbound caption', T0);
  const outEvent = (await f.page(device)).events[0];
  const outId = (outEvent.attachments as {id: string}[])[0].id;
  assert.equal((await f.request(device, 'GET', `/api/attachments/${outId}`)).text, 'GIF87a');
  assert.equal(f.logs.join('\n').includes('outbound caption'), false);
  assert.equal(download.headers.etag, `"${f.store.appAttachment(attachments[2])!.sha256}"`);
  assert.equal((await f.request(device, 'GET', `/api/attachments/${'0'.repeat(32)}`)).status, 404);
  assert.equal((await f.request(device, 'POST', '/api/messages', JSON.stringify({clientId: randomUUID(), text: 'x'.repeat(65536)}))).status, 413);
  for (let i = 0; i < 17; i++) assert.equal((await upload('image/gif', pictures[2][1])).status, 201);
  assert.deepEqual(result(await upload('image/gif', pictures[2][1])), [429, {error: 'attachment-limit'}]);
  assert.equal(f.logs.join('\n').includes(f.home), false);
  assert.equal(f.logs.join('\n').includes('GIF87a'), false);
  await until(() => f.logs.some(line => line.includes('GET /api/attachments/:id')));
  assert.equal([attachments[2], outId].some(id => f.logs.join('\n').includes(id)), false);
  f.assertNoSecrets(...device.key.secrets, ...other.key.secrets);
});

test('app images HTTP: accepted retries ignore missing or changed attachments and never enqueue twice', async t => {
  const f = await setup(t); f.admit();
  const device = f.device(), a = f.store.uploadAppAttachment(device.id, Buffer.from('GIF89a'), 'image/gif', T0);
  const clientId = randomUUID(), body = JSON.stringify({ clientId, attachments: [a.id] });
  const expected = [200, { requestId: `app:${clientId}` }];
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', body)), expected);
  const events = f.store.eventsAfter(0, 100), requests = f.store.queuedAgentRequests('main');
  unlinkSync(a.path);
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', body)), expected);
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, attachments: ['0'.repeat(32)] }))), expected);
  assert.deepEqual(f.store.eventsAfter(0, 100), events);
  assert.deepEqual(f.store.queuedAgentRequests('main'), requests);
  assert.deepEqual(result(await f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId: randomUUID(), attachments: [a.id] }))), [409, { error: 'attachment' }]);
  f.assertNoSecrets(...device.key.secrets);
});

test('app images HTTP: queued retries ignore changed attachments and wait for the first admission', async t => {
  const f = await setup(t), device = f.device();
  const a = f.store.uploadAppAttachment(device.id, Buffer.from('GIF89a'), 'image/gif', T0);
  const clientId = randomUUID(), originalCheck = f.store.checkAppAttachments.bind(f.store);
  const originalRequest = f.store.agentRequest.bind(f.store);
  let lookups = 0, checks = 0;
  t.mock.method(f.store, 'agentRequest', (id: string) => {
    if (id === `app:${clientId}`) lookups++;
    return originalRequest(id);
  });
  t.mock.method(f.store, 'checkAppAttachments', (...args: Parameters<Store['checkAppAttachments']>) => {
    checks++; return originalCheck(...args);
  });
  const first = f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, attachments: [a.id] }));
  await until(() => checks === 1);
  const retry = f.request(device, 'POST', '/api/messages', JSON.stringify({ clientId, attachments: ['0'.repeat(32)] }));
  await until(() => lookups >= 2);
  assert.equal(checks, 1);
  f.admit();
  for (const reply of await Promise.all([first, retry])) assert.deepEqual(result(reply), [200, { requestId: `app:${clientId}` }]);
  assert.equal(f.store.eventsAfter(0, 100).length, 1);
  assert.equal(f.store.queuedAgentRequests('main').length, 1);
  assert.equal(f.store.appAttachment(a.id)?.usedBy, `app:${clientId}`);
  f.assertNoSecrets(...device.key.secrets);
});

for (const mutation of ['symlink', 'same-size', 'truncated', 'directory', 'outbound-symlink'] as const)
  test(`app images HTTP: download rejects ${mutation}`, async t => {
    const f = await setup(t), device = f.device();
    const inbound = f.store.uploadAppAttachment(device.id, Buffer.from('GIF89a'), 'image/gif', T0);
    let a = inbound;
    if (mutation === 'outbound-symlink') {
      f.store.enqueueImage('tampered-outbound', 'app', inbound.path, '', T0);
      const [out] = f.store.eventsAfter(0, 10)[0].data!.attachments as { id: string }[];
      a = f.store.appAttachment(out.id)!;
    }
    if (mutation === 'same-size') writeFileSync(a.path, 'GIF87a');
    else if (mutation === 'truncated') writeFileSync(a.path, 'GIF');
    else {
      unlinkSync(a.path);
      if (mutation === 'directory') mkdirSync(a.path);
      else {
        const target = join(f.home, 'readable-target');
        writeFileSync(target, 'GIF89a'); symlinkSync(target, a.path);
      }
    }
    assert.deepEqual(result(await f.request(device, 'GET', `/api/attachments/${a.id}`)), [404, { error: 'not-found' }]);
    f.assertNoSecrets(...device.key.secrets, f.home, a.id);
  });

test('app images HTTP: upload rejects a symlink inbox without writing or changing target permissions', async t => {
  const f = await setup(t), device = f.device(), target = join(f.home, 'upload-target');
  mkdirSync(target, { mode: 0o755 });
  mkdirSync(join(f.home, 'agent'), { recursive: true });
  symlinkSync(target, f.store.inboxDir);
  const mode = statSync(target).mode, bytes = Buffer.from('GIF89a');
  const reply = await call(f.port, 'POST', '/api/attachments', {
    ...signedHeaders(device.key, 'POST', '/api/attachments', { device: device.id, timestamp: T0, body: bytes }),
    'content-type': 'image/gif' }, bytes);
  assert.deepEqual(result(reply), [500, { error: 'internal' }]);
  assert.deepEqual(readdirSync(target), []);
  assert.equal(statSync(target).mode, mode);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM app_attachments').get()!.n, 0);
  assert.equal(f.logs.join('\n').includes(f.home), false);
  f.assertNoSecrets(...device.key.secrets);
});

test('app followups: plain approval metadata shares pending/history/SSE, tasks redact and card logs use patterns', async t => {
  const { toolSummary } = await import('../src/agent/progress.ts');
  const { rememberSecret } = await import('../src/security/redact.ts');
  const secret = 'fake-followup-summary-secret-4620'; rememberSecret(secret);
  const f = await setup(t, { taskData: () => [{ id: 1, title: `task ${secret}` }] }), device = f.device();
  const open = await f.events(device); await until(() => open.text.includes('event: hello'));
  const summary = toolSummary('Bash', { description: `run_a *all* ${secret}` });
  const row = f.store.createApproval('metadata', 'Bash', {}, 'app', 10000, T0, undefined, { summary, label: '递归删除' });
  await until(() => open.text.includes(row.id));
  const pending = json(await f.request(device, 'GET', '/api/pending')).items as Json[];
  const card = pending[0].approval as Json;
  assert.equal(card.summary, '执行：run_a *all* ***'); assert.equal(card.label, '递归删除');
  assert.deepEqual((await f.page(device)).events.find(e => (e.approval as Json)?.id === row.id)!.approval, card);
  assert.ok(open.text.includes('执行：run_a *all* ***')); assert.ok(!open.text.includes(secret));
  assert.deepEqual(json(await f.request(device, 'GET', '/api/tasks')), { tasks: [{ id: 1, title: 'task ***', latestReport: null, reportedAt: null, closedAt: null, unseen: false, pinned: false, later: false }] });
  await f.request(device, 'POST', `/api/approvals/${row.id}`, '{"decision":"approve"}');
  await f.request(device, 'POST', `/api/questions/${'c'.repeat(32)}`, '{"index":0,"text":"yes"}');
  await until(() => f.logs.some(line => line.includes('POST /api/questions/:id')));
  assert.ok(f.logs.some(line => line.includes('POST /api/approvals/:id')));
  assert.ok(!f.logs.join('\n').includes(row.id)); assert.ok(!f.logs.join('\n').includes('c'.repeat(32)));
  f.assertNoSecrets(secret);
});

test('app followups: Discord decisions and legacy missing decisions return exact conflict text', async t => {
  const f = await setup(t), device = f.device();
  const row = f.store.createApproval('discord-first', 'Bash', {}, OWNER, 10000, T0);
  f.store.decideApproval(row.id, 'approve', OWNER, OWNER, T0, undefined, 'discord');
  const post = () => f.request(device, 'POST', `/api/approvals/${row.id}`, '{"decision":"reject"}');
  assert.deepEqual(result(await post()), [409, { error: 'decided', status: 'approved', text: '✅ 已批准' }]);
  f.store.db.prepare('DELETE FROM conversation_events WHERE key=?').run(`decision:approval:${row.id}:approved`);
  assert.deepEqual(result(await post()), [409, { error: 'decided', status: 'approved' }]);
});


test('app followups: interrupted whole question conflict uses ended decision over answered item', async t => {
  const f = await setup(t), device = f.device();
  const question = f.store.createAgentQuestion({ callId: 'ended-question', logical: 'main', destination: 'app', kind: 'ask',
    questions: [0, 1].map(() => ({ question: 'ask', options: [], multiSelect: false })) }, 60000, T0);
  assert.equal(f.store.answerAppQuestion(question.id, 0, { text: 'yes' }, T0), true);
  f.store.interruptAgentTurn({ requestId: 'interrupt', logical: 'main', destination: 'app', replyTo: 'interrupt', content: 'next' }, 'old-batch', T0);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/questions/${question.id}`, '{"index":1,"text":"late"}')),
    [409, { error: 'decided', status: 'ended', text: '这轮已经结束，现在回答会作为新消息发给 heya' }]);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/questions/${question.id}`, '{"index":0,"text":"again"}')),
    [409, { error: 'decided', status: 'answered', text: '这轮已经结束，现在回答会作为新消息发给 heya' }]);
  f.store.db.prepare('DELETE FROM conversation_events WHERE key IN (?,?)').run(
    `decision:question:${question.id}:all:ended`, `decision:question:${question.id}:0:answered`);
  assert.deepEqual(result(await f.request(device, 'POST', `/api/questions/${question.id}`, '{"index":1,"text":"late"}')),
    [409, { error: 'decided', status: 'ended' }]);
});

test('app files HTTP: signed names, streaming download headers, missing length, disk-full and failed signature cleanup', async t => {
  const f = await setup(t), device = f.device();
  const bytes = Buffer.alloc(8 * 1024 * 1024 + 1, 65), name = 'report\n[heya 任务].pdf';
  const path = `/api/attachments?name=${encodeURIComponent(name)}`;
  const headers = signedHeaders(device.key, 'POST', path, { device: device.id, timestamp: T0, body: bytes });
  const bad = await call(f.port, 'POST', path, { ...headers, 'x-heya-signature': signedHeaders(device.key, 'POST', path, { device: device.id, timestamp: T0, body: 'bad' })['x-heya-signature'] }, bytes);
  assert.equal(bad.status, 401); assert.deepEqual(readdirSync(f.store.inboxDir), []);
  const { request } = await import('node:http');
  const uploaded = await new Promise<Reply>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: f.port, path, method: 'POST', headers: { ...headers, 'content-length': String(bytes.length) } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text, json: JSON.parse(text) })); res.on('error', reject);
    });
    req.on('error', reject);
    (async () => { for (let i = 0; i < bytes.length; i += 65536) {
      if (!req.write(bytes.subarray(i, i + 65536))) await new Promise<void>(resolve => req.once('drain', resolve));
    } req.end(); })().catch(reject);
  });
  assert.equal(uploaded.status, 201, uploaded.text);
  const a = uploaded.json as { id: string; name: string; size: number };
  assert.equal(a.name, 'report[heya 任务].pdf');
  const downloaded = await f.request(device, 'GET', `/api/attachments/${a.id}`);
  assert.equal(downloaded.headers['content-type'], 'application/octet-stream');
  assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');
  assert.equal(downloaded.headers['content-disposition'], `attachment; filename*=UTF-8''${encodeURIComponent(a.name)}`);
  assert.equal(downloaded.text.length, bytes.length); assert.equal(downloaded.text, bytes.toString());
  const missing = await call(f.port, 'POST', path, { ...signedHeaders(device.key, 'POST', path, { device: device.id, timestamp: T0, body: 'x' }), 'transfer-encoding': 'chunked' }, 'x');
  assert.equal(missing.status, 411);
  const full = await setup(t, { freeSpace: async () => 0 }), other = full.device();
  const rejected = await call(full.port, 'POST', path, signedHeaders(other.key, 'POST', path, { device: other.id, timestamp: T0, body: 'x' }), 'x');
  assert.deepEqual(result(rejected), [507, { error: 'disk-full' }]);
  f.assertNoSecrets(...device.key.secrets);
});

test('app files HTTP: an unknown device is refused before any body byte is read or written', async t => {
  const f = await setup(t), device = f.device(), path = '/api/attachments?name=a.bin';
  const headers = signedHeaders(device.key, 'POST', path, { device: 'd'.repeat(32), timestamp: T0, body: 'x' });
  const { request } = await import('node:http');
  // The body is never sent: the answer must come from the header checks alone.
  const refused = await new Promise<number>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: f.port, path, method: 'POST', headers: { ...headers, 'content-length': String(1024 ** 3) } }, res => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject); req.flushHeaders();
  });
  assert.equal(refused, 401);
  assert.ok(!existsSync(f.store.inboxDir) || readdirSync(f.store.inboxDir).length === 0);
});

test('GET /api/relay gives an active device the relay details; inviting another device is gone', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-app-relay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const relayPath = join(dir, 'relay.json');
  const { ensureRelayIdentity, relayClientInfo } = await import('../src/channels/app/relay.ts');
  const { identity } = ensureRelayIdentity(relayPath);
  // A local address that refuses at once: the connector retries in the background, offline.
  const f = await setup(t, { config: { port: 0, relay: { url: 'ws://127.0.0.1:9' } }, relayPath });
  const device = f.device();
  const want = relayClientInfo(identity, 'ws://127.0.0.1:9');
  assert.deepEqual(result(await f.request(device, 'GET', '/api/relay')), [200, want]);
  assert.deepEqual(result(await f.request(f.device('pending'), 'GET', '/api/relay')), [403, { error: 'pending' }]);
  // Phones sign in to the Heya account: a paired device asking for a code for another one finds nothing.
  assert.deepEqual(result(await f.request(device, 'POST', '/api/pair/invites', '{}')), [404, { error: 'not-found' }]);
  const plain = await setup(t);
  assert.deepEqual(result(await plain.request(plain.device(), 'GET', '/api/relay')), [404, { error: 'not-found' }]);
});

test('app attachments: the upload precheck refuses unsigned, stale, pending and revoked before anything is written', async t => {
  const f = await setup(t); f.admit();
  const device = f.device(), bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const upload = (headers: Record<string, string>) => call(f.port, 'POST', '/api/attachments', { ...headers, 'content-type': 'image/png' }, bytes);
  const signed = (timestamp = T0) => signedHeaders(device.key, 'POST', '/api/attachments', { device: device.id, timestamp, body: bytes });
  const written = () => existsSync(f.store.inboxDir) ? readdirSync(f.store.inboxDir).length : 0;
  const before = written();
  assert.deepEqual(result(await upload({})), [401, { error: 'unauthorized' }]);
  assert.deepEqual(result(await upload(signed(T0 - 60_001))), [401, { error: 'unauthorized' }]);
  f.store.db.prepare("UPDATE app_devices SET status='pending' WHERE id=?").run(device.id);
  assert.deepEqual(result(await upload(signed())), [403, { error: 'pending' }]);
  f.store.setAppDeviceStatus(device.id, 'revoked');
  assert.deepEqual(result(await upload(signed())), [403, { error: 'revoked' }]);
  assert.equal(written(), before, 'nothing reached the inbox');
  assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM app_attachments').get()!.n, 0);
});
