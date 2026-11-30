import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { createPairInvite } from '../src/app/pairing.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { cloudLock, cloudSeenPath, noteCloudContact, OFFLINE_LIMIT_MS, type CloudLock } from '../src/cloud/lock.ts';
import { newKeys, writeCloudIdentity } from '../src/cloud/identity.ts';
import { deviceKey, signedHeaders, call, stream, until } from './app-helpers.ts';

function home(t: import('node:test').TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function join_(dir: string, at: number, revoked = false): void {
  const path = join(dir, 'cloud.json');
  writeCloudIdentity(path, { account: 'u_aaaaaaaaaaaaaaaaaaaaaa', device: 'd_aaaaaaaaaaaaaaaaaaaaaa', ...newKeys(),
    nodes: [{ id: 'intl', api: 'https://example.com', ws: 'wss://example.com' }], ...(revoked ? { revoked } : {}) });
  utimesSync(path, at / 1000, at / 1000);
}

test('cloud lock: never in a checkout; never joined, removed, signed out and three days offline lock', t => {
  const dir = home(t), now = Date.now();
  assert.equal(cloudLock(dir, now, false), undefined, 'a checkout');
  assert.equal(cloudLock(dir, now, true), 'unjoined', 'never joined: no account, no work (Heya has it join)');
  join_(dir, now - 1000);
  assert.equal(cloudLock(dir, now, true), undefined, 'just joined');
  assert.equal(cloudLock(dir, now + OFFLINE_LIMIT_MS + 1000, true), 'offline', 'no node for three days');
  noteCloudContact(dir, now + OFFLINE_LIMIT_MS);
  assert.equal(cloudLock(dir, now + OFFLINE_LIMIT_MS + 1000, true), undefined, 'a roster came');
  assert.equal(cloudLock(dir, now + OFFLINE_LIMIT_MS + 1000, false), undefined, 'a checkout is never locked');
  join_(dir, now, true);
  assert.equal(cloudLock(dir, now, true), 'removed', 'kicked');
  rmSync(join(dir, 'cloud.json'));
  assert.equal(cloudLock(dir, now, true), 'removed', 'signed out after joining');
  writeFileSync(join(dir, 'cloud.json'), '{');
  assert.equal(cloudLock(dir, now, true), 'removed', 'a broken cloud.json');
  writeFileSync(cloudSeenPath(dir), 'garbage');
  join_(dir, now - OFFLINE_LIMIT_MS - 1000);
  assert.equal(cloudLock(dir, now, true), 'offline', 'an unreadable cloud-seen.json counts as never heard');
});

test('a locked heya answers only /api/me (with why) and closes event streams', async t => {
  const dir = home(t), store = new Store(join(dir, 'heya.db')), now = Date.now();
  t.after(() => store.close());
  let lock: CloudLock | undefined;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, log: () => {}, cloudLock: () => lock, statusMs: 50 });
  const port = await channel.start();
  t.after(() => channel.close());
  const key = deviceKey(), seed = createPairInvite(store, { url: 'http://127.0.0.1:8790' }, now);
  const code = JSON.parse(Buffer.from(seed.pairing.slice(9), 'base64url').toString()).code;
  const id = 'aaaaaaaaaaaaaaaaaaaaaa';
  store.claimAppPairing(appCodeHash(code), { id, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(id, 'active');
  const get = (path: string) => call(port, 'GET', path, signedHeaders(key, 'GET', path, { device: id, timestamp: now }));
  assert.equal((await get('/api/pending')).status, 200);
  assert.equal((await get('/api/me') as { json: { locked?: string } }).json.locked, undefined);
  const events = await stream(port, '/api/events', signedHeaders(key, 'GET', '/api/events', { device: id, timestamp: now }));
  assert.equal(events.status, 200);
  lock = 'removed';
  await until(() => events.closed, 'the event stream closes once locked', 3000);
  const refused = await get('/api/pending');
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.json, { error: 'account-removed' });
  const me = await get('/api/me');
  assert.equal(me.status, 200);
  assert.equal((me.json as { locked?: string }).locked, 'removed');
  lock = 'offline';
  assert.deepEqual((await get('/api/pending')).json, { error: 'account-offline' });
  lock = undefined;
  assert.equal((await get('/api/pending')).status, 200, 'back once the lock lifts');
  // The account's roster revoked Heya's own pairing with the Mac: while locked, Heya is told
  // why (the sign-in way back), not to re-pair.
  store.setAppDeviceStatus(id, 'revoked');
  assert.deepEqual((await get('/api/me')).json, { error: 'revoked' });
  lock = 'removed';
  assert.deepEqual((await get('/api/me')).json, { error: 'account-removed' });
});

// A healthy link with no roster for three days (rosters come only on connect and on
// changes) is not offline (codex-sol #3): a ready link counts as contact.
test('a ready cloud link counts as contact, not only a roster', async t => {
  const dir = home(t), t0 = Date.now() - OFFLINE_LIMIT_MS - 60_000;
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  join_(dir, t0);
  const { CloudConnector } = await import('../src/cloud/connector.ts');
  const connector = CloudConnector.open({ path: join(dir, 'cloud.json'), port: 1, log: () => {},
    connector: () => ({ start() {}, stop() {}, state: 'ready' as const }) })!;
  connector.start();
  t.after(() => connector.stop());
  connector.heard(Date.now());
  assert.equal(cloudLock(dir, Date.now(), true), undefined, 'connected all along, yet offline');
});

// Locked, the terminal streams stop too, not only the event streams (codex-sol #4).
test('a lock closes terminal streams as well', async t => {
  const dir = home(t), store = new Store(join(dir, 'heya.db')), now = Date.now();
  t.after(() => store.close());
  let lock: CloudLock | undefined;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, log: () => {}, cloudLock: () => lock, statusMs: 3_600_000 });
  await channel.start();
  t.after(() => channel.close());
  const allowed: boolean[] = [];
  const terminal = { checkDevice: (active: (id: string) => boolean) => { allowed.push(active('aaaaaaaaaaaaaaaaaaaaaa')); }, close() {} };
  store.claimAppPairing(appCodeHash(JSON.parse(Buffer.from(createPairInvite(store, { url: 'http://127.0.0.1:8790' }, now).pairing.slice(9), 'base64url').toString()).code),
    { id: 'aaaaaaaaaaaaaaaaaaaaaa', name: 'Mac', publicKey: deviceKey().publicKey, fingerprint: 'x' }, now);
  store.setAppDeviceStatus('aaaaaaaaaaaaaaaaaaaaaa', 'active');
  const inner = channel as unknown as { terminal: unknown; liveTerminal: unknown; checkDevices(): void };
  inner.terminal = terminal; inner.liveTerminal = terminal;
  lock = 'offline';
  inner.checkDevices();
  assert.deepEqual(allowed, [false, false]);
});
