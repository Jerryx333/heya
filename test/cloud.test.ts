import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, randomBytes, verify } from 'node:crypto';
import fs, { mkdtempSync, rmSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { applyRoster, joinedCloudDevices } from '../src/cloud/roster.ts';
import { devicePublic, hostPublic, joinCode, newKeys, readCloudIdentity, signWith, writeCloudIdentity, type CloudIdentity } from '../src/cloud/identity.ts';
import { CloudConnector } from '../src/cloud/connector.ts';
import { RosterInbox } from '../src/cloud/roster-inbox.ts';
import { writeRoster } from '../src/relay/roster-file.ts';
import { cloudPendingRequest } from '../src/cloud/routes.ts';
import { RelayConnector, type RosterEntry } from '../src/channels/app/relay.ts';
import { claimAppPairing, createAppPairing, appCodeHash } from '../src/store/app.ts';
import { fingerprint, RequestVerifier, signingString } from '../src/channels/app/auth.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-cloud-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  return { dir, store };
}

const clientKey = () => devicePublic(newKeys().deviceKey);
const cloudId = (n: number) => `d_${String(n).padStart(22, 'A')}`;
const entry = (id: string, key: string, revoked = false, kind: 'client' | 'host' = 'client'): RosterEntry => ({ id, kind, name: `dev ${id.slice(-3)}`, key, revoked });

test('a new cloud device is allowed at once ; the same roster again changes nothing', (t: TestContext) => {
  const { store } = fixture(t);
  const phone = clientKey(), mac = clientKey();
  const r = applyRoster(store, [entry(cloudId(1), phone), entry(cloudId(2), mac)], { device: cloudId(9), trusted: mac });
  assert.deepEqual(r.added, [cloudId(1), cloudId(2)]);
  assert.equal(store.appDevice(cloudId(1))?.status, 'active');
  assert.equal(store.appDevice(cloudId(2))?.status, 'active');
  // the same roster again changes nothing
  assert.deepEqual(applyRoster(store, [entry(cloudId(1), phone), entry(cloudId(2), mac)], { device: cloudId(9), trusted: mac }).added, []);
});

test('only an explicit revoke revokes, and a stale roster never brings a device back', (t: TestContext) => {
  const { store } = fixture(t);
  const phone = clientKey();
  applyRoster(store, [entry(cloudId(1), phone)], { device: cloudId(9) });
  store.setAppDeviceStatus(cloudId(1), 'active');
  // a roster without the phone (another node, behind) does not touch it
  applyRoster(store, [], { device: cloudId(9) });
  assert.equal(store.appDevice(cloudId(1))?.status, 'active');
  // one node says revoked
  const r = applyRoster(store, [entry(cloudId(1), phone, true)], { device: cloudId(9) });
  assert.deepEqual(r.revoked, [cloudId(1)]);
  assert.equal(store.appDevice(cloudId(1))?.status, 'revoked');
  // the other node, behind, still lists it live: stays revoked
  applyRoster(store, [entry(cloudId(1), phone)], { device: cloudId(9) });
  assert.equal(store.appDevice(cloudId(1))?.status, 'revoked');
  // a tombstone that arrives before the device ever did also sticks
  const late = clientKey();
  applyRoster(store, [entry(cloudId(3), late, true)], { device: cloudId(9) });
  applyRoster(store, [entry(cloudId(3), late)], { device: cloudId(9) });
  assert.equal(store.appDevice(cloudId(3)), undefined);
});

test('a phone paired the old way that signs in with its key is the same device, and the cloud can kick it', (t: TestContext) => {
  const { store } = fixture(t);
  const key = clientKey();
  createAppPairing(store, appCodeHash('code'), Date.now() + 60_000);
  claimAppPairing(store, appCodeHash('code'), { id: 'P'.repeat(22), name: 'old phone', publicKey: key, fingerprint: fingerprint(key) });
  store.setAppDeviceStatus('P'.repeat(22), 'active');
  assert.deepEqual(applyRoster(store, [entry(cloudId(1), key)], { device: cloudId(9) }).added, []);
  assert.equal(store.appDevices().length, 1);
  assert.equal(store.appDevice('P'.repeat(22))?.status, 'active');
  applyRoster(store, [entry(cloudId(1), key, true)], { device: cloudId(9) });
  assert.equal(store.appDevice('P'.repeat(22))?.status, 'revoked');
  // a paired phone that never signed in is untouched by any roster
  const other = clientKey();
  createAppPairing(store, appCodeHash('code2'), Date.now() + 60_000);
  claimAppPairing(store, appCodeHash('code2'), { id: 'Q'.repeat(22), name: 'other', publicKey: other, fingerprint: fingerprint(other) });
  store.setAppDeviceStatus('Q'.repeat(22), 'active');
  applyRoster(store, [], { device: cloudId(9) });
  assert.equal(store.appDevice('Q'.repeat(22))?.status, 'active');
});

test('this Mac revoked in the roster is reported; other hosts are ignored', (t: TestContext) => {
  const { store } = fixture(t);
  const r = applyRoster(store, [entry(cloudId(5), clientKey(), true, 'host'), entry(cloudId(9), clientKey(), true, 'host')], { device: cloudId(9) });
  assert.equal(r.selfRevoked, true);
  assert.equal(store.appDevices().length, 0);
});

test('a device that joined the account is active at once; the owner is told once, and can remove it', (t: TestContext) => {
  const { dir, store } = fixture(t);
  const keys = newKeys();
  const path = join(dir, 'cloud.json');
  writeCloudIdentity(path, { account: `u_${'A'.repeat(22)}`, device: cloudId(9), ...keys, nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }] });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const phone = clientKey(), stranger = clientKey(), mac = clientKey();
  applyRoster(store, [entry(cloudId(1), phone), entry(cloudId(2), stranger), entry(cloudId(3), mac)], { device: cloudId(9), trusted: mac });
  assert.equal(store.appDevice(cloudId(1))?.status, 'active', 'signing in to the account is enough');
  assert.equal(store.appDevice(cloudId(2))?.status, 'active');
  assert.deepEqual(joinedCloudDevices(store).map(d => d.id), [cloudId(1), cloudId(2)], 'the Heya Mac that brought heya in is not news');
  const out: { status?: number; body?: unknown } = {};
  const response = { json: (status: number, body: unknown) => { out.status = status; out.body = body; }, error: (status: number, error: string) => { out.status = status; out.body = { error }; } };
  cloudPendingRequest(store, path, { method: 'GET', body: Buffer.alloc(0) } as never, response as never, Date.now());
  const devices = (out.body as { devices: { device: string; joined: boolean; code: string }[] }).devices;
  assert.deepEqual(devices.map(d => [d.device, d.joined]), [[cloudId(1), true], [cloudId(2), true]]);
  assert.deepEqual(devices.map(d => (d as unknown as { cloud: string }).cloud), [cloudId(1), cloudId(2)]);
  assert.equal(devices[0]!.code, joinCode(phone, hostPublic(keys.hostKey)), 'a Heya from before #625 still gets its digits');
  cloudPendingRequest(store, path, { method: 'POST', body: Buffer.from(JSON.stringify({ device: cloudId(1), accept: true })) } as never, response as never, Date.now());
  assert.equal(store.appDevice(cloudId(1))?.status, 'active');
  cloudPendingRequest(store, path, { method: 'POST', body: Buffer.from(JSON.stringify({ device: cloudId(2), accept: false })) } as never, response as never, Date.now());
  assert.equal(store.appDevice(cloudId(2))?.status, 'revoked', 'not mine: removed from this Mac');
  assert.deepEqual(joinedCloudDevices(store), [], 'each is told once');
  cloudPendingRequest(store, path, { method: 'POST', body: Buffer.from(JSON.stringify({ device: cloudId(1), accept: false })) } as never, response as never, Date.now());
  assert.equal(out.status, 404, 'once told, it is not answered again here');
});

// codex-sol 第二轮 #1: an old-paired phone linked by its key is told under its cloud ID too (the Mac removes it
// from the account with that), and the Heya Mac that brought heya in is not news even when it was paired before.
test('a linked old-paired device is told with its cloud ID; the trusted Mac is never news', (t: TestContext) => {
  const { store } = fixture(t);
  const key = clientKey(), mac = clientKey();
  for (const [id, k, code] of [['P'.repeat(22), key, 'c1'], ['M'.repeat(22), mac, 'c2']] as const) {
    createAppPairing(store, appCodeHash(code), Date.now() + 60_000);
    claimAppPairing(store, appCodeHash(code), { id, name: id[0]!, publicKey: k, fingerprint: fingerprint(k) });
    store.setAppDeviceStatus(id, 'active');
  }
  applyRoster(store, [entry(cloudId(1), key), entry(cloudId(2), mac)], { device: cloudId(9), trusted: mac });
  assert.deepEqual(joinedCloudDevices(store).map(d => [d.id, d.cloud]), [['P'.repeat(22), cloudId(1)]]);
});

// codex-sol 第二轮 #3: a cloud phone still pending from before #625 is usable once this heya is upgraded.
test('cloud phones left pending before #625 become usable on upgrade', (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-cloud-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(join(dir, 'heya.db'));
  applyRoster(store, [entry(cloudId(1), clientKey())], { device: cloudId(9) });
  store.db.prepare("UPDATE app_devices SET status='pending' WHERE id=?").run(cloudId(1)); // as a heya from before #625 left it
  store.db.exec('ALTER TABLE app_cloud_devices DROP COLUMN noticedAt'); // as a heya from before #625 left it
  store.close();
  const again = new Store(join(dir, 'heya.db'));
  t.after(() => again.close());
  assert.equal(again.appDevice(cloudId(1))?.status, 'active');
  assert.deepEqual(joinedCloudDevices(again).map(d => d.id), [cloudId(1)], 'and the owner is still told of it');
});

test('the six digits depend on both keys (a swapped host key or device key shows other digits)', () => {
  const phone = clientKey(), other = clientKey();
  const host = hostPublic(newKeys().hostKey), fake = hostPublic(newKeys().hostKey);
  assert.match(joinCode(phone, host), /^\d{6}$/);
  assert.equal(joinCode(phone, host), joinCode(phone, host));
  assert.notEqual(joinCode(phone, host), joinCode(phone, fake));
  assert.notEqual(joinCode(phone, host), joinCode(other, host));
  // fixed vector for the Swift and Go sides (docs: heya-relay cloud-account.md §2.3)
  const key = Buffer.concat([Buffer.of(4), Buffer.alloc(64, 1)]).toString('base64');
  const digest = createHash('sha256').update('heya-join-v1').update(Buffer.from(key, 'base64')).update(Buffer.alloc(32, 2)).digest();
  assert.equal(joinCode(key, Buffer.alloc(32, 2)), String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0'));
});

class FakeSocket {
  readyState = 0; bufferedAmount = 0; binaryType = 'blob';
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null; onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; }
  send(data: string | Uint8Array) { if (typeof data === 'string') this.sent.push(data); }
  close() { this.readyState = 3; queueMicrotask(() => this.onclose?.({})); }
  open() { this.readyState = 1; this.onopen?.({}); }
  text(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}

test('heya dials every node with v2, signs the challenge, and takes each roster; a kick stops it for good', (t: TestContext) => {
  const { dir, store } = fixture(t);
  const keys = newKeys();
  const path = join(dir, 'cloud.json');
  const identity: CloudIdentity = { account: `u_${'A'.repeat(22)}`, device: cloudId(9), ...keys,
    nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }, { id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  writeCloudIdentity(path, identity);
  const sockets: FakeSocket[] = [];
  // The relay service writes each roster to cloud-roster.json; the daemon's inbox puts it into the table.
  const inbox = new RosterInbox({ home: dir, store, log: () => {} });
  const connector = CloudConnector.open({ path, port: 1, log: () => {},
    onRoster: (node, device, devices) => { writeRoster(dir, device, node, devices, Date.now()); inbox.check(); },
    connector: o => new RelayConnector({ ...o, webSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; } }) })!;
  connector.start();
  t.after(() => connector.stop());
  assert.deepEqual(sockets.map(s => s.url), ['wss://cn.example/v2/host', 'wss://intl.example/v2/host']);
  const [cn, intl] = sockets as [FakeSocket, FakeSocket];
  cn.open();
  assert.deepEqual(cn.sent, [], 'v2 waits for the challenge');
  cn.text({ t: 'challenge', n: 'abc', node: 'cn' });
  const hello = JSON.parse(cn.sent[0]!);
  assert.equal(hello.device, cloudId(9));
  const pub = createPublicKey(createPrivateKey({ key: Buffer.from(keys.deviceKey, 'base64'), format: 'der', type: 'pkcs8' }));
  assert.ok(verify('sha256', Buffer.from('heya-relay-v2\ncn\nabc\nhost'), pub, Buffer.from(hello.sig, 'base64')));
  assert.ok(signWith(keys.deviceKey)(Buffer.from('x')).length > 8);
  const phone = clientKey();
  cn.text({ t: 'ready' });
  cn.text({ t: 'devices', devices: [entry(cloudId(1), phone), entry(cloudId(9), devicePublic(keys.deviceKey), false, 'host')] });
  assert.equal(store.appDevice(cloudId(1))?.status, 'active');
  intl.open();
  intl.text({ t: 'challenge', n: 'xyz', node: 'intl' });
  intl.text({ t: 'devices', devices: [entry(cloudId(1), phone, true)] });
  assert.equal(store.appDevice(cloudId(1))?.status, 'revoked', 'one node saying revoked is enough');
  // this Mac kicked: stops, and cloud.json remembers
  cn.text({ t: 'error', code: 'revoked' });
  assert.equal(readCloudIdentity(path)?.revoked, true);
  assert.equal(CloudConnector.open({ path, port: 1, log: () => {} }), undefined);
});

test('a cloud relay close with code 4003 and reason revoked revokes the Mac and stops every link', async (t: TestContext) => {
  const { dir } = fixture(t);
  const path = join(dir, 'cloud.json');
  writeCloudIdentity(path, { account: `u_${'A'.repeat(22)}`, device: cloudId(9), ...newKeys(),
    nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }, { id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] });
  const sockets: FakeSocket[] = [];
  const connector = CloudConnector.open({ path, port: 1, log: () => {},
    connector: o => new RelayConnector({ ...o, backoffMs: { min: 1, max: 1 },
      webSocket: url => { const socket = new FakeSocket(url); sockets.push(socket); return socket; } }) })!;
  t.after(() => connector.stop());
  connector.start();
  assert.equal(sockets.length, 2);
  sockets[0]!.onclose?.({ code: 4003, reason: 'revoked' });
  assert.deepEqual(connector.states(), ['down', 'down']);
  assert.equal(sockets[1]!.readyState, 3);
  assert.equal(readCloudIdentity(path)?.revoked, true);
  assert.equal(CloudConnector.open({ path, port: 1, log: () => {} }), undefined);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sockets.length, 2);
});

for (const reason of ['unauthorized', 'limit', 'invalid', 'host-offline', '']) {
  test(`cloud relay close 4003 (${reason || 'no reason'}) backs off and reconnects`, async (t: TestContext) => {
    const { dir } = fixture(t);
    const path = join(dir, 'cloud.json');
    writeCloudIdentity(path, { account: `u_${'A'.repeat(22)}`, device: cloudId(9), ...newKeys(),
      nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }] });
    let first: FakeSocket | undefined;
    const connector = CloudConnector.open({ path, port: 1, log: () => {},
      connector: o => new RelayConnector({ ...o, backoffMs: { min: 1, max: 1 },
        webSocket: url => {
          const socket = new FakeSocket(url);
          first ??= socket;
          return socket;
        } }) })!;
    t.after(() => connector.stop());
    connector.start();
    if (reason) first!.text({ t: 'error', code: reason });
    first!.onclose?.({ code: 4003, reason });
    assert.deepEqual(connector.states(), ['down']);
    assert.notEqual(readCloudIdentity(path)?.revoked, true);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(connector.states(), ['connecting']);
  });
}

test('heya app cloud join signs the claim the way the node checks it, writes cloud.json, and leave kicks itself', async (t: TestContext) => {
  const { dir } = fixture(t);
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/v1/hosts/claim')) return new Response(JSON.stringify({ account: `u_${'B'.repeat(22)}`, device: cloudId(7) }), { status: 200 });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const trust = clientKey();
  const { cloudCommand } = await import('../src/cloud/cli.ts');
  const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
  assert.equal(await cloudCommand(dir, ['join', 'ABCDEFGHJKMNPQRS', '--trust', trust, '--api', 'https://relay.example.com?node=intl'], fetcher), 0);
  const body = JSON.parse(String(calls[0]!.init.body));
  const msg = Buffer.from(`heya-cloud-v1 claim\nABCDEFGHJKMNPQRS\n${body.device.key}\n${body.device.hostKey}`);
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), Buffer.from(body.device.key, 'base64')]), format: 'der', type: 'spki' });
  assert.ok(verify('sha256', msg, key, Buffer.from(body.sig, 'base64')));
  const id = readCloudIdentity(join(dir, 'cloud.json'))!;
  assert.equal(id.device, cloudId(7));
  assert.equal(id.trusted, trust);
  assert.equal(hostPublic(id.hostKey).toString('base64'), body.device.hostKey);
  // a second join is refused while in an account
  const err = console.error; console.error = () => {}; t.after(() => { console.error = err; });
  assert.equal(await cloudCommand(dir, ['join', 'X', '--trust', trust], fetcher), 1);
  assert.equal(await cloudCommand(dir, ['leave'], fetcher), 0);
  const del = calls.at(-1)!;
  assert.equal(del.url, `https://relay.example.com/v1/devices/${cloudId(7)}`);
  const h = del.init.headers as Record<string, string>;
  const text = `heya-cloud-v1\nintl\nDELETE\n/v1/devices/${cloudId(7)}\n${h['X-Heya-Timestamp']}\n${h['X-Heya-Nonce']}\n${createHash('sha256').update('').digest('hex')}`;
  assert.ok(verify('sha256', Buffer.from(text), key, Buffer.from(h['X-Heya-Signature']!, 'base64')));
  assert.equal(readCloudIdentity(join(dir, 'cloud.json')), undefined);
});

test('join goes on to the other node when the first is down', async (t: TestContext) => {
  const { dir } = fixture(t);
  const seen: string[] = [];
  const fetcher = (async (url: string) => {
    seen.push(url);
    if (url.startsWith('https://relay.example.com')) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ account: `u_${'B'.repeat(22)}`, device: cloudId(7) }), { status: 200 });
  }) as unknown as typeof fetch;
  const { cloudCommand } = await import('../src/cloud/cli.ts');
  const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
  assert.equal(await cloudCommand(dir, ['join', 'ABCDEFGHJKMNPQRS', '--trust', clientKey(), '--api', 'https://relay.example.com?node=intl', '--api', 'https://cloud.example.com?node=cn'], fetcher), 0);
  assert.deepEqual(seen, ['https://relay.example.com/v1/hosts/claim', 'https://cloud.example.com/v1/hosts/claim']);
  assert.deepEqual(readCloudIdentity(join(dir, 'cloud.json'))!.nodes.map(n => n.id), ['intl', 'cn']);
});

test('heya app cloud join takes the nodes Heya passes, in order, and status --json says whether it joined', async (t: TestContext) => {
  const { dir } = fixture(t);
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify({ account: `u_${'B'.repeat(22)}`, device: cloudId(8) }), { status: 200 });
  }) as unknown as typeof fetch;
  const { cloudCommand } = await import('../src/cloud/cli.ts');
  const out: string[] = [];
  const log = console.log; console.log = (s: string) => { out.push(s); }; t.after(() => { console.log = log; });
  assert.equal(await cloudCommand(dir, ['status', '--json'], fetcher), 0);
  assert.deepEqual(JSON.parse(out.at(-1)!), { joined: false });
  assert.equal(await cloudCommand(dir, ['join', 'ABCDEFGHJKMNPQRS', '--trust', clientKey(), '--api', 'http://127.0.0.1:18801?node=cn', '--api', 'http://127.0.0.1:18802?node=intl'], fetcher), 0);
  assert.equal(calls[0], 'http://127.0.0.1:18801/v1/hosts/claim');
  assert.deepEqual(readCloudIdentity(join(dir, 'cloud.json'))!.nodes, [
    { id: 'cn', api: 'http://127.0.0.1:18801', ws: 'ws://127.0.0.1:18801' },
    { id: 'intl', api: 'http://127.0.0.1:18802', ws: 'ws://127.0.0.1:18802' },
  ]);
  assert.equal(await cloudCommand(dir, ['status', '--json'], fetcher), 0);
  assert.deepEqual(JSON.parse(out.at(-1)!), { joined: true, account: `u_${'B'.repeat(22)}`, device: cloudId(8), revoked: false, nodes: ['cn', 'intl'] });
});

test('Windows replaces the old host only after the new account claims it', async t => {
  const { dir, store } = fixture(t);
  const oldAccount = `u_${'A'.repeat(22)}`, nextAccount = `u_${'B'.repeat(22)}`;
  const path = join(dir, 'cloud.json');
  const old = { account: oldAccount, device: cloudId(1), ...newKeys(), nodes: [{ id: 'cn', api: 'http://127.0.0.1:18801', ws: 'ws://127.0.0.1:18801' }] };
  writeCloudIdentity(path, old);

  const revoked = clientKey(), fresh = clientKey(), oldPhone = newKeys();
  const now = Date.now();
  const verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  const verifyOldPhone = () => {
    const nonce = randomBytes(18).toString('base64url'), timestamp = String(now), path = '/api/me';
    const signature = signWith(oldPhone.deviceKey)(Buffer.from(signingString('GET', path, timestamp, nonce, createHash('sha256').digest('hex'))));
    return verifier.verify({ method: 'GET', path, body: Buffer.alloc(0), headers: {
      'x-heya-device': cloudId(7), 'x-heya-timestamp': timestamp, 'x-heya-nonce': nonce, 'x-heya-signature': signature.toString('base64')
    } }, id => store.appDevice(id));
  };
  applyRoster(store, [entry(cloudId(2), revoked), entry(cloudId(2), revoked, true)], old);
  applyRoster(store, [entry(cloudId(7), devicePublic(oldPhone.deviceKey))], old);
  assert.equal(verifyOldPhone().ok, true);
  const pairing = createAppPairing(store, appCodeHash('test-code'), Date.now() + 60_000);
  const localId = 'paired-desktop';
  assert.equal(claimAppPairing(store, appCodeHash('test-code'), { id: localId, name: 'Desktop', publicKey: revoked, fingerprint: fingerprint(revoked) }), undefined);
  assert.equal(claimAppPairing(store, appCodeHash('test-code'), { id: localId, name: 'Desktop', publicKey: fresh, fingerprint: fingerprint(fresh) })?.status, 'pending');
  assert.equal(store.appPairingDevice(pairing)?.fingerprint, fingerprint(fresh));
  assert.equal(store.setAppDeviceStatus(localId, 'active'), true);

  let reply = 410;
  let retired = false;
  let claims = 0;
  const fetcher: typeof fetch = async (input, init) => {
    if (init?.method === 'DELETE') {
      assert.equal(String(input), old.nodes[0]!.api + '/v1/devices/' + old.device);
      assert.equal(readCloudIdentity(path)?.account, nextAccount);
      retired = true;
      return new Response(null, { status: 204 });
    }
    claims++;
    assert.equal(readCloudIdentity(path)?.device, old.device);
    return new Response(JSON.stringify({ account: nextAccount, device: cloudId(3) }), { status: reply });
  };
  const log = console.log, error = console.error;
  console.log = console.error = () => {};
  t.after(() => { console.log = log; console.error = error; });

  const { cloudCommand } = await import('../src/cloud/cli.ts');
  const args = ['join', 'TEST-ENROLL', '--trust', fresh, '--api', old.nodes[0]!.api, '--expect-account', nextAccount];
  assert.equal(await cloudCommand(dir, [...args, '--replace-device', cloudId(4)], fetcher, true), 1);
  assert.equal(await cloudCommand(dir, [...args, '--replace-device', old.device], fetcher, false), 1);
  assert.equal(claims, 0);
  const replace = [...args, '--replace-device', old.device];
  assert.equal(await cloudCommand(dir, replace, fetcher, true), 1);
  assert.deepEqual(readCloudIdentity(path), old);
  assert.equal(retired, false);
  reply = 200;
  assert.equal(await cloudCommand(dir, replace, fetcher, true), 0);
  assert.equal(retired, true);
  assert.equal(readCloudIdentity(path)?.trusted, fresh);
  assert.equal(CloudConnector.open({ path, port: 1, log: () => {} })?.device, cloudId(3));
  applyRoster(store, [entry(cloudId(5), fresh), entry(cloudId(6), clientKey())], { device: cloudId(3), trusted: fresh });
  assert.equal(store.appDevice(localId)?.status, 'active');
  assert.equal(store.appDevice(cloudId(6))?.status, 'active');
  assert.deepEqual(verifyOldPhone(), { ok: false, status: 403, error: 'revoked' });
  assert.equal(store.appDevice(cloudId(7))?.status, 'revoked', 'the previous account lost access');
  assert.ok(!joinedCloudDevices(store).some(d => d.id === cloudId(7)));
  assert.equal(store.appDevice(cloudId(2))?.status, 'revoked');
});

test('Windows retries a claimed host after identity write failure without another cloud device', async t => {
  const { dir } = fixture(t);
  const old = { account: `u_${'A'.repeat(22)}`, device: cloudId(1), ...newKeys(),
    nodes: [{ id: 'cn', api: 'http://127.0.0.1:18801', ws: 'ws://127.0.0.1:18801' }] };
  const path = join(dir, 'cloud.json'), account = `u_${'B'.repeat(22)}`;
  writeCloudIdentity(path, old);
  const { cloudCommand } = await import('../src/cloud/cli.ts');
  const seen = new Set<string>();
  const fetcher: typeof fetch = async (_url, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    const { device: { key } } = JSON.parse(String(init?.body));
    seen.add(key);
    return Response.json({ account, device: cloudId(2) });
  };
  const args = ['join', 'TEST-ENROLL', '--trust', clientKey(), '--api', old.nodes[0]!.api,
    '--replace-device', old.device, '--expect-account', account];
  let failWrite = true;
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (source: fs.PathLike, destination: fs.PathLike) => {
    if (failWrite && destination === path) throw new Error('injected identity write failure');
    rename(source, destination);
  });
  syncBuiltinESMExports();
  try {
    for (let i = 0; i < 2; i++) {
      await assert.rejects(cloudCommand(dir, args, fetcher, true), /injected identity write failure/);
      assert.equal(readCloudIdentity(path)?.device, old.device);
    }
  } finally {
    failWrite = false;
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await cloudCommand(dir, args, fetcher, true), 0);
  assert.equal(seen.size, 1);
  assert.equal(readCloudIdentity(path)?.device, cloudId(2));
});

test('Windows quiet first roster establishes a baseline and later devices still notify', t => {
  const { store } = fixture(t);
  const host = { device: cloudId(1), quietFirstRoster: true };
  const phone = entry(cloudId(2), clientKey()), other = entry(cloudId(3), clientKey());
  const revoked = entry(cloudId(4), clientKey(), true);
  applyRoster(store, [phone, other, revoked], host);
  assert.equal(store.appDevice(phone.id)?.status, 'active');
  assert.deepEqual(joinedCloudDevices(store), []);
  const newcomer = entry(cloudId(5), clientKey());
  applyRoster(store, [phone, { ...other, revoked: true }, { ...revoked, revoked: false }, newcomer], host);
  assert.equal(store.appDevice(other.id)?.status, 'revoked');
  assert.equal(store.appDevice(revoked.id), undefined);
  assert.deepEqual(joinedCloudDevices(store).map(d => d.id), [newcomer.id]);
});


test('Windows restores old-account revocation after a crash between file publication and database commit', t => {
  const { dir, store } = fixture(t);
  const oldPhone = entry(cloudId(2), clientKey());
  const bannedPhone = entry(cloudId(5), clientKey());
  applyRoster(store, [bannedPhone, { ...bannedPhone, revoked: true }], { device: cloudId(1) });
  applyRoster(store, [oldPhone], { device: cloudId(1) });
  const identity: CloudIdentity = { account: `u_${'B'.repeat(22)}`, device: cloudId(3), ...newKeys(),
    nodes: [{ id: 'cn', api: 'http://127.0.0.1:18801', ws: 'ws://127.0.0.1:18801' }],
    replaceRosterAccess: true, quietFirstRoster: true };
  writeCloudIdentity(join(dir, 'cloud.json'), identity);
  const inbox = new RosterInbox({ home: dir, store, log: () => {} });
  inbox.check();
  assert.equal(store.appDevice(oldPhone.id)?.status, 'revoked');
  const newPhone = entry(cloudId(4), clientKey());
  applyRoster(store, [newPhone], identity);
  new RosterInbox({ home: dir, store, log: () => {} }).check();
  assert.equal(store.appDevice(newPhone.id)?.status, 'active');
  // Signing back into the original account can restore its current members.
  const returned = { ...identity, account: `u_${'A'.repeat(22)}`, device: cloudId(6) };
  writeCloudIdentity(join(dir, 'cloud.json'), returned);
  inbox.check();
  applyRoster(store, [oldPhone, bannedPhone], returned);
  assert.equal(store.appDevice(oldPhone.id)?.status, 'active');
  assert.equal(store.appDevice(bannedPhone.id)?.status, 'revoked');
  assert.equal(store.appDevice(newPhone.id)?.status, 'revoked');
});
