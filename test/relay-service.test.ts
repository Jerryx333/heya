// The relay service (docs/design/relay-service.md, #736): the links to the Heya relay
// outlive the daemon, requests wait for heya's listener, rosters go to the daemon
// through cloud-roster.json, and whoever holds relay.lock dials.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureRelayIdentity, FRAME, frame, rawPublic, relayClientInfo, RelayConnector, type RosterEntry } from '../src/channels/app/relay.ts';
import { lockHeld } from '../src/daemon/lock.ts';
import { CloudConnector } from '../src/cloud/connector.ts';
import { devicePublic, newKeys, readCloudIdentity, writeCloudIdentity, type CloudIdentity } from '../src/cloud/identity.ts';
import { RosterInbox } from '../src/cloud/roster-inbox.ts';
import { startDaemonRelay } from '../src/daemon/relay-fallback.ts';
import { ensureRelayService, RELAY_LABEL, relayServiceRunning, type Launchd } from '../src/relay/install.ts';
import { readServiceState, relayClosure, relayCode, takeRelay } from '../src/relay/owner.ts';
import { readRosterFile, writeRoster } from '../src/relay/roster-file.ts';
import { runRelayService } from '../src/relay/service.ts';
import { Store } from '../src/store/index.ts';
import { until } from './app-helpers.ts';

class FakeSocket {
  readyState = 0; bufferedAmount = 0; binaryType = 'blob';
  sent: (string | Buffer)[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null; onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; }
  send(data: string | Uint8Array) { this.sent.push(typeof data === 'string' ? data : Buffer.from(data)); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; queueMicrotask(() => this.onclose?.({})); }
  open() { this.readyState = 1; this.onopen?.({}); }
  text(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  binary(sid: number, payload: Buffer) {
    const b = Buffer.alloc(4 + payload.length); b.writeUInt32BE(sid, 0); payload.copy(b, 4);
    this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
  }
  framesFor(sid: number) { return this.sent.filter((s): s is Buffer => Buffer.isBuffer(s) && s.readUInt32BE(0) === sid).map(b => b.subarray(4)); }
}

// The phone's half of the handshake (heya-relay docs/protocol.md), as in app-relay.test.ts.
function phone(hostPub: Buffer) {
  const e = generateKeyPairSync('x25519');
  const ePub = rawPublic(e.privateKey);
  return {
    hello: Buffer.concat([Buffer.of(1), ePub]),
    finish(reply: Buffer) {
      const fPub = reply.subarray(1, 33);
      const pub = (raw: Buffer) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
      const dh1 = diffieHellman({ privateKey: e.privateKey, publicKey: pub(hostPub) }), dh2 = diffieHellman({ privateKey: e.privateKey, publicKey: pub(fPub) });
      const th = createHash('sha256').update('heya-relay-v1').update(hostPub).update(ePub).update(fPub).digest();
      const okm = Buffer.from(hkdfSync('sha256', Buffer.concat([dh1, dh2]), th, 'heya-relay-v1 keys', 64));
      const c2h = okm.subarray(0, 32), h2c = okm.subarray(32);
      let sendN = 0n, recvN = 0n;
      const nonce = (n: bigint) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; };
      const open = (payload: Buffer) => {
        const d = createDecipheriv('aes-256-gcm', h2c, nonce(recvN++));
        d.setAuthTag(payload.subarray(-16));
        return Buffer.concat([d.update(payload.subarray(1, -16)), d.final()]);
      };
      open(reply.subarray(32));
      return { seal(plain: Buffer) { const c = createCipheriv('aes-256-gcm', c2h, nonce(sendN++)); return Buffer.concat([Buffer.of(3), c.update(plain), c.final(), c.getAuthTag()]); }, open };
    },
  };
}

function dir(t: TestContext): string {
  const d = mkdtempSync(join(tmpdir(), 'heya-relay-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>(resolve => s.close(() => resolve()));
  return port;
}

// A ready v1 connector with one phone session open; `get` sends a GET and resolves to the frames back.
function session(t: TestContext, port: number, localWaitMs?: number, headMs?: number) {
  const { identity } = ensureRelayIdentity(join(dir(t), 'relay.json'));
  const sockets: FakeSocket[] = [];
  const connector = new RelayConnector({ url: 'wss://relay.example', identity, port, log: () => {}, ...(localWaitMs === undefined ? {} : { localWaitMs }), ...(headMs === undefined ? {} : { headMs }),
    webSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; } });
  t.after(() => connector.stop());
  connector.start();
  const ws = sockets[0]!;
  ws.open(); ws.text({ t: 'ready' }); ws.text({ t: 'open', sid: 1 });
  const client = phone(Buffer.from(relayClientInfo(identity, 'wss://relay.example').key, 'base64'));
  ws.binary(1, client.hello);
  const tunnel = client.finish(ws.framesFor(1)[0]!);
  let read = 1;
  const got: Buffer[] = [];
  return {
    get(id: number, path: string) {
      ws.binary(1, tunnel.seal(frame(FRAME.reqHead, id, Buffer.from(JSON.stringify({ method: 'GET', path, headers: [] })))));
      ws.binary(1, tunnel.seal(frame(FRAME.reqEnd, id)));
    },
    frames() { for (const p of ws.framesFor(1).slice(read)) { got.push(tunnel.open(p)); read++; } return got; },
    async until(kind: number) {
      await until(() => { for (const p of ws.framesFor(1).slice(read)) { got.push(tunnel.open(p)); read++; } return got.some(f => f[0] === kind); }, `frame ${kind}`);
      return got;
    },
  };
}

test('a request that comes before heya listens waits for it and is answered once', async (t: TestContext) => {
  const port = await freePort();
  const s = session(t, port);
  s.get(1, '/api/tasks/7');
  let hits = 0;
  await new Promise(resolve => setTimeout(resolve, 300));
  const server: Server = createServer((req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(`{"path":"${req.url}"}`); });
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const got = await s.until(FRAME.resEnd);
  assert.equal(got[0]![0], FRAME.resHead);
  assert.equal(JSON.parse(got[0]!.subarray(5).toString()).status, 200);
  assert.equal(JSON.parse(got[1]!.subarray(5).toString()).path, '/api/tasks/7');
  assert.equal(hits, 1);
});

test('heya never coming up ends the request with upstream after the wait', async (t: TestContext) => {
  const s = session(t, await freePort(), 300);
  const began = Date.now();
  s.get(1, '/api/tasks');
  const got = await s.until(FRAME.resError);
  assert.ok(Date.now() - began >= 250, 'it waited');
  assert.deepEqual(JSON.parse(got.at(-1)!.subarray(5).toString()), { error: 'upstream' });
});

const cloudId = (n: number) => `d_${String(n).padStart(22, 'A')}`;

function home(t: TestContext, port: number) {
  const h = dir(t);
  writeFileSync(join(h, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hi'] }, app: { port, relay: { url: 'wss://relay.example', name: 'test-mac' } },
    seats: { cc: { adapter: 'claude', label: 'cc', private: true, cost: 'paid' } }, seatRoles: { write: [], review: [], draft: [] }, agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' } }));
  ensureRelayIdentity(join(h, 'relay.json'));
  const keys = newKeys();
  const identity: CloudIdentity = { account: `u_${'A'.repeat(22)}`, device: cloudId(9), ...keys, nodes: [{ id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  writeCloudIdentity(join(h, 'cloud.json'), identity);
  return { h, keys };
}

test('connected to heya but no answer: the request fails after headMs, not never', async (t: TestContext) => {
  const port = await freePort();
  const server: Server = createServer(() => { /* never answers */ });
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const s = session(t, port, undefined, 200);
  s.get(1, '/api/tasks');
  const got = await s.until(FRAME.resError);
  assert.deepEqual(JSON.parse(got.at(-1)!.subarray(5).toString()), { error: 'upstream' });
});

test('the daemon restarts under one session: the request in the gap waits and is answered by the new heya', async (t: TestContext) => {
  const port = await freePort();
  const serve = (name: string) => createServer((req, res) => { res.writeHead(200); res.end(`${name} ${req.url}`); });
  let server = serve('old');
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  const s = session(t, port);
  s.get(1, '/api/tasks/1');
  let got = await s.until(FRAME.resEnd);
  assert.equal(got[1]!.subarray(5).toString(), 'old /api/tasks/1');
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  s.get(3, '/api/tasks/2');
  await new Promise(resolve => setTimeout(resolve, 250));
  server = serve('new');
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await until(() => s.frames().filter(f => f[0] === FRAME.resEnd).length === 2, 'second answer');
  got = s.frames();
  assert.ok(got.some(f => f[0] === FRAME.resData && f.subarray(5).toString() === 'new /api/tasks/2'), 'same session, the new heya answered');
});

test('heya going away mid-stream ends the tunnelled stream, so the phone opens /api/events again (codex-sol #736)', async (t: TestContext) => {
  const port = await freePort();
  const server: Server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: hi\n\n'); });
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const s = session(t, port);
  s.get(1, '/api/events');
  await s.until(FRAME.resData);
  server.closeAllConnections();
  const got = await s.until(FRAME.resEnd);
  assert.ok(!got.some(f => f[0] === FRAME.resError), 'an event stream ends, no error for the phone to show');
});

test('heya going away in the middle of an ordinary answer is an error, not a whole answer', async (t: TestContext) => {
  const port = await freePort();
  const server: Server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' }); res.write('{"half":'); });
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const s = session(t, port);
  s.get(1, '/api/tasks');
  await s.until(FRAME.resData);
  server.closeAllConnections();
  const got = await s.until(FRAME.resError);
  assert.ok(!got.some(f => f[0] === FRAME.resEnd));
});

test('replaced: the link tells, and dials again no sooner than the hold however small the backoff', async (t: TestContext) => {
  const { identity } = ensureRelayIdentity(join(dir(t), 'relay.json'));
  const sockets: FakeSocket[] = [];
  let replaced = 0;
  const connector = new RelayConnector({ url: 'wss://relay.example', identity, port: 1, log: () => {}, backoffMs: { min: 10, max: 20 },
    onReplaced: () => { replaced++; }, webSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; } });
  t.after(() => connector.stop());
  connector.start();
  sockets[0]!.open(); sockets[0]!.text({ t: 'ready' });
  connector.holdOff(400);
  assert.equal(sockets[0]!.closed, true, 'holdOff closes the link now');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(sockets.length, 1, 'no dial during the hold');
  await until(() => sockets.length === 2, 'dials after the hold');
  sockets[1]!.open(); sockets[1]!.text({ t: 'error', code: 'replaced' });
  sockets[1]!.close();
  assert.equal(replaced, 1);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sockets.length, 2, 'replaced holds 60 s, not the 20 ms cap');
});

test('the daemon dials itself only when no relay service does, and only one holder of relay.lock dials', (t: TestContext) => {
  const { h } = home(t, 18999);
  const sockets: FakeSocket[] = [];
  const fake = (url: string) => { const s = new FakeSocket(url); sockets.push(s); return s; };
  assert.equal(startDaemonRelay(h, { log: () => {}, webSocket: fake, managed: () => true }), undefined, 'the service dials');
  assert.equal(sockets.length, 0);
  const relay = startDaemonRelay(h, { log: () => {}, webSocket: fake, managed: () => false })!;
  t.after(() => relay.stop());
  assert.ok(lockHeld(join(h, 'relay.lock')));
  assert.deepEqual(sockets.map(s => s.url), ['wss://relay.example/v1/host', 'wss://intl.example/v2/host']);
  const began = performance.now();
  assert.equal(startDaemonRelay(h, { log: () => {}, webSocket: fake, managed: () => false }), undefined, 'relay.lock is held');
  assert.ok(performance.now() - began < 300, 'without the one-second admission wait of acquireLock');
  relay.stop();
  assert.ok(sockets.every(s => s.closed));
  assert.equal(lockHeld(join(h, 'relay.lock')), false);
  writeFileSync(join(h, 'config.json'), '{');
  assert.equal(startDaemonRelay(h, { log: () => {}, webSocket: fake, managed: () => false }), undefined, 'a config that does not parse dials nothing');
  assert.equal(lockHeld(join(h, 'relay.lock')), false, 'and lets relay.lock go');
});

test('the relay service waits for relay.lock, takes over, writes rosters for the daemon, and stops clean', async (t: TestContext) => {
  const { h, keys } = home(t, 18997);
  const sockets: FakeSocket[] = [];
  const fake = (url: string) => { const s = new FakeSocket(url); sockets.push(s); return s; };
  const daemonSide = startDaemonRelay(h, { log: () => {}, webSocket: fake, managed: () => false })!;
  const stop = new AbortController();
  const lines: string[] = [];
  const running = runRelayService(h, { log: line => lines.push(line), webSocket: fake, signal: stop.signal, noStartCheck: true, everyMs: 50 });
  t.after(async () => { stop.abort(); daemonSide.stop(); await running; });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(sockets.length, 2, 'the daemon still holds relay.lock: the service waits');
  assert.equal(readServiceState(h)?.holding, false);
  daemonSide.stop();
  await until(() => sockets.length === 4, 'the service dials once the daemon lets go');
  assert.equal(readServiceState(h)?.holding, true);
  assert.equal(readServiceState(h)?.code, relayCode());
  const ws = sockets[3]!;
  ws.open(); ws.text({ t: 'challenge', n: 'abc', node: 'intl' }); ws.text({ t: 'ready' });
  const entry: RosterEntry = { id: cloudId(1), kind: 'client', name: 'phone', key: devicePublic(newKeys().deviceKey), revoked: false };
  ws.text({ t: 'devices', devices: [entry, { id: cloudId(9), kind: 'host', name: 'mac', key: devicePublic(keys.deviceKey), revoked: false }] });
  assert.equal(readRosterFile(h)?.nodes.intl?.devices[0]?.id, cloudId(1));
  const store = new Store(join(h, 'heya.db'));
  t.after(() => store.close());
  const inbox = new RosterInbox({ home: h, store, log: () => {} });
  inbox.check();
  assert.equal(store.appDevice(cloudId(1))?.status, 'active', 'the daemon puts it in the table');
  stop.abort();
  assert.equal(await running, 'stopped');
  assert.ok(sockets.slice(2).every(s => s.closed));
  assert.equal(lockHeld(join(h, 'relay.lock')), false);
  assert.ok(!lines.some(line => line.includes(keys.deviceKey) || line.includes(keys.hostKey)), 'no key in the log');
});

test('replaced while the standby holds the marker: the relay service steps aside (exit 0)', async (t: TestContext) => {
  const { h } = home(t, 18996);
  const sockets: FakeSocket[] = [];
  const asked: string[][] = [];
  const stopped = new AbortController();
  const ssh = ((_c: string, args: string[]) => { asked.push(args); const child = new EventEmitter(); setImmediate(() => child.emit('exit', 0)); return child; }) as never;
  const running = runRelayService(h, { log: () => {}, webSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; }, noStartCheck: true, ssh, everyMs: 50, signal: stopped.signal });
  t.after(async () => { stopped.abort(); await running; });
  await until(() => sockets.length === 2, 'dialled');
  writeFileSync(join(h, 'standby.json'), '{"host":"mac-b","marker":".heya-standby/ACTIVE"}');
  sockets[1]!.open(); sockets[1]!.text({ t: 'challenge', n: 'abc', node: 'intl' }); sockets[1]!.text({ t: 'error', code: 'replaced' });
  assert.equal(await running, 'yielded');
  assert.deepEqual(asked[0]!.slice(-2), ['mac-b', 'test -e .heya-standby/ACTIVE']);
  assert.ok(sockets.every(s => s.closed), 'every link stopped, the v1 one too');
  assert.equal(lockHeld(join(h, 'relay.lock')), false);
});

test('the daemon takes only the rosters of this cloud device, each new one once', (t: TestContext) => {
  const { h } = home(t, 18995);
  const store = new Store(join(h, 'heya.db'));
  t.after(() => store.close());
  const inbox = new RosterInbox({ home: h, store, log: () => {} });
  const phone1: RosterEntry = { id: cloudId(1), kind: 'client', name: 'phone', key: devicePublic(newKeys().deviceKey), revoked: false };
  writeRoster(h, cloudId(8), 'intl', [phone1], 1);
  inbox.check();
  assert.equal(store.appDevice(cloudId(1)), undefined, 'a roster of another cloud.json');
  writeRoster(h, cloudId(9), 'intl', [phone1], 2);
  inbox.check();
  assert.equal(store.appDevice(cloudId(1))?.status, 'active');
  writeRoster(h, cloudId(9), 'intl', [{ ...phone1, revoked: true }], 3);
  inbox.check();
  assert.equal(store.appDevice(cloudId(1))?.status, 'revoked');
  assert.equal(readRosterFile(h)?.nodes.intl?.seq, 2, 'a new device started the file over');
});

test('kicked from the account: cloud.json is marked only if it is still this device', (t: TestContext) => {
  const { h, keys } = home(t, 18994);
  const path = join(h, 'cloud.json');
  const sockets: FakeSocket[] = [];
  const cloud = CloudConnector.open({ path, port: 1, log: () => {}, connector: o => new RelayConnector({ ...o, webSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; } }) })!;
  t.after(() => cloud.stop());
  cloud.start();
  // Joined again meanwhile (another device ID): the old link's kick must not mark the new one.
  writeCloudIdentity(path, { account: `u_${'A'.repeat(22)}`, device: cloudId(7), ...newKeys(), nodes: [{ id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] });
  sockets[0]!.open(); sockets[0]!.text({ t: 'challenge', n: 'abc', node: 'intl' });
  sockets[0]!.text({ t: 'devices', devices: [{ id: cloudId(9), kind: 'host', name: 'mac', key: devicePublic(keys.deviceKey), revoked: true }] });
  assert.equal(readCloudIdentity(path)?.revoked, undefined);
  assert.equal(readCloudIdentity(path)?.device, cloudId(7));
});

test('the daemon installs the relay service, starts it when it is not up, restarts it only when its code changed', (t: TestContext) => {
  const h = dir(t);
  const plist = join(h, 'LaunchAgents', `${RELAY_LABEL}.plist`);
  const calls: string[] = [];
  let loaded = false, works = true;
  const launchd: Launchd = {
    loaded: () => loaded,
    bootstrap: () => { calls.push('bootstrap'); loaded = works; return works; },
    bootout: () => { calls.push('bootout'); loaded = false; return true; },
    kickstart: (_label, kill) => { calls.push(kill ? 'kickstart -k' : 'kickstart'); return works; },
  };
  const env = { XPC_SERVICE_NAME: 'ai.heya.daemon' };
  let code = 'aaaa';
  // The test runner stands in for `heya relay`; any other pid with the state file left behind is not it.
  const isRelay = (pid: number) => pid === process.pid;
  const ensure = (render = 'plist v1', e: NodeJS.ProcessEnv = env) => ensureRelayService({ home: h, plist, launchd, render: () => render, code: () => code, env: e, isRelay });
  assert.equal(ensure('plist v1', {}), 'skipped', 'not the launchd daemon (manual, tests, the standby)');
  assert.equal(existsSync(plist), false);
  works = false;
  assert.equal(ensure(), 'failed', 'launchctl would not load it: the daemon keeps dialling');
  works = true;
  assert.equal(ensure(), 'installed');
  assert.equal(readFileSync(plist, 'utf8'), 'plist v1');
  assert.equal(ensure(), 'started', 'loaded but not running (stepped aside, exit 0): started');
  assert.equal(relayServiceRunning(h, isRelay), false);
  writeFileSync(join(h, 'relay-service.json'), JSON.stringify({ pid: process.pid, startedAt: 0, code: 'aaaa', holding: true, links: [] }));
  assert.equal(relayServiceRunning(h, isRelay), true);
  assert.equal(relayServiceRunning(h), false, 'a live pid that is not `heya relay` (a reused pid) does not count');
  assert.equal(ensure(), 'ok', 'the same code: left alone, sessions and all');
  code = 'bbbb';
  assert.equal(ensure(), 'restarted');
  assert.equal(ensure('plist v2'), 'installed', 'another node or checkout: rewritten and reloaded');
  assert.deepEqual(calls, ['bootstrap', 'bootstrap', 'kickstart', 'kickstart -k', 'bootout', 'bootstrap']);
});

test('a roster written twice with the same mtime and size is still read (codex-sol #736)', async (t: TestContext) => {
  const { h } = home(t, 18993);
  const store = new Store(join(h, 'heya.db'));
  t.after(() => store.close());
  const inbox = new RosterInbox({ home: h, store, log: () => {} });
  const phone1: RosterEntry = { id: cloudId(1), kind: 'client', name: 'phone', key: devicePublic(newKeys().deviceKey), revoked: false };
  writeRoster(h, cloudId(9), 'intl', [phone1], 1000);
  inbox.check();
  const { utimesSync, statSync } = await import('node:fs');
  const before = statSync(join(h, 'cloud-roster.json'));
  writeRoster(h, cloudId(9), 'intl', [{ ...phone1, revoked: true }], 1000);
  utimesSync(join(h, 'cloud-roster.json'), before.atime, before.mtime);
  inbox.check();
  assert.equal(store.appDevice(cloudId(1))?.status, 'revoked');
});

test('the code of the relay service is its own closure, or what the friend engine was built with', (t: TestContext) => {
  const { files } = relayClosure();
  assert.ok(files.includes('src/relay/service.ts') && files.includes('src/channels/app/relay.ts'));
  assert.ok(!files.some(file => /^src\/(store\/index|config\/index|core\/|agent\/)/.test(file)), files.join(' '));
  const root = dir(t);
  writeFileSync(join(root, 'relay-code.json'), '{"code":"built1234"}');
  assert.equal(relayCode(root), 'built1234');
  assert.ok(takeRelay(root), 'takeRelay works in a fresh home');
});
