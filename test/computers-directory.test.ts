import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rawPublic } from '../src/channels/app/relay.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { codeRepos, Directory, readSettings, rosterComputers } from '../src/computers/directory.ts';
import { ComputerRoutes } from '../src/computers/routes.ts';
import { signedHeaders, type Socket } from '../src/computers/peer.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import { QUIET_MS, taskWhere } from '../src/computers/where.ts';
import { device, fakeRelay, type Head } from './computers-fixtures.ts';

const A = 'd_' + 'A'.repeat(22), B = 'd_' + 'B'.repeat(22), C = 'd_' + 'C'.repeat(22);
function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-computers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const status = (computer: string): ComputerStatus => ({ computer, name: 'mac-b', boot: 'b', protocol: 1, cores: 10, cpuIdle: 0.9, memTotalMiB: 1, memFreeMiB: 1,
  memPressure: 1, userActive: false, onBattery: false, capacity: 2, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [], owns: [], repos: [] });

function roster(dir: string, self: string, devices: { id: string; kind: 'host' | 'client'; name: string; key: string; revoked: boolean }[], at = 1) {
  writeFileSync(join(dir, 'cloud-roster.json'), JSON.stringify({ v: 1, device: self, nodes: { cn: { seq: 1, at, devices } } }));
}

// Each target computer gets its own relay, chosen from the hello's target device.
function routedRelay(byHost: Map<string, ReturnType<typeof fakeRelay>>) {
  return (url: string): Socket => {
    let inner: Socket | undefined;
    const outer: Socket = { binaryType: '', readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null,
      close() { inner?.close(); },
      send(data) {
        if (typeof data === 'string') {
          const hello = JSON.parse(data) as { t?: string; host?: string };
          if (hello.t === 'hello') {
            inner = byHost.get(hello.host!)!.dial(url);
            inner.onmessage = ev => outer.onmessage?.(ev);
            inner.onclose = () => outer.onclose?.({});
            inner.onerror = () => outer.onerror?.({});
            inner.send(data);
            return;
          }
        }
        inner!.send(data);
      } };
    queueMicrotask(() => outer.onmessage?.({ data: JSON.stringify({ t: 'challenge', n: 'nonce-1', node: 'cn' }) }));
    return outer;
  };
}

async function until(check: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

// The other heya's routes behind the fake relay: the request goes through its real ComputerRoutes.
function serve(routes: ComputerRoutes) {
  return async (head: Head, body: Buffer) => {
    const headers = Object.fromEntries(head.headers.map(([k, v]) => [k.toLowerCase(), v]));
    const [pathname] = head.path.split('?');
    let out = { status: 0, body: Buffer.alloc(0) };
    const response = { json: (s: number, b: unknown) => { out = { status: s, body: Buffer.from(JSON.stringify(b)) }; },
      error: (s: number, e: string) => { out = { status: s, body: Buffer.from(JSON.stringify({ error: e })) }; } } as unknown as AppResponse;
    const request = { method: head.method, path: head.path, pathname: pathname!, query: new URLSearchParams(), headers, body } as unknown as AppRequest;
    await routes.handle(request, response, new AbortController().signal);
    return out;
  };
}

test('the roster gives the account\'s other hosts, not this one, clients or the revoked', t => {
  const dir = home(t);
  roster(dir, A, [{ id: A, kind: 'host', name: 'me', key: 'k', revoked: false }, { id: B, kind: 'host', name: 'mac-b', key: 'kb', revoked: false },
    { id: C, kind: 'host', name: 'gone', key: 'kc', revoked: true }, { id: 'd_phone', kind: 'client', name: 'phone', key: 'kp', revoked: false }]);
  assert.deepEqual(rosterComputers(dir, A), [{ id: B, name: 'mac-b', key: 'kb' }]);
  // A roster written for another device of this Mac (joined again) says nothing.
  assert.deepEqual(rosterComputers(dir, 'd_other'), []);
  mkdirSync(join(dir, 'computers'));
  writeFileSync(join(dir, 'computers', 'settings.json'), JSON.stringify({ enabled: true, capacity: 99, mode: { 'mac-b': 'ssh', x: 'bad' } }));
  assert.deepEqual(readSettings(dir), { enabled: true, mode: { 'mac-b': 'ssh' } });
});

test('the repos under ~/code are found with their commit, one or two levels down', t => {
  const dir = home(t);
  const repo = (path: string, head: string, ref?: [string, string]) => {
    mkdirSync(join(dir, path, '.git', 'refs', 'heads'), { recursive: true });
    writeFileSync(join(dir, path, '.git', 'HEAD'), head);
    if (ref) writeFileSync(join(dir, path, '.git', ref[0]), ref[1]);
  };
  repo('ai/heya', 'ref: refs/heads/main\n', ['refs/heads/main', 'a'.repeat(40) + '\n']);
  repo('solo', 'b'.repeat(40) + '\n');
  mkdirSync(join(dir, 'packed', '.git'), { recursive: true });
  writeFileSync(join(dir, 'packed', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dir, 'packed', '.git', 'packed-refs'), `# pack-refs\n${'c'.repeat(40)} refs/heads/main\n`);
  mkdirSync(join(dir, 'notes'));
  assert.deepEqual(codeRepos(dir).sort((x, y) => x.name.localeCompare(y.name)),
    [{ name: 'ai/heya', head: 'a'.repeat(40) }, { name: 'packed', head: 'c'.repeat(40) }, { name: 'solo', head: 'b'.repeat(40) }]);
});

test('the directory polls the other computer over the relay, pins its key, and keeps errors as errors', async t => {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  // Mac B's routes know Mac A by its roster key.
  const routesB = new ComputerRoutes({ status: () => status(B), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  const relay = fakeRelay(hostKey, serve(routesB));
  let now = 1000;
  const directory = new Directory({ home: dir, now: () => now, dial: relay.dial, identity: () => identity });
  await directory.refresh();
  const [row] = directory.list();
  assert.equal(row!.id, B);
  assert.equal(row!.mode, 'peer');
  assert.equal(row!.error, undefined);
  assert.equal(row!.reading!.status.cores, 10);
  assert.equal(row!.reading!.receivedAt, 1000);
  assert.equal(directory.readings().length, 1);
  // The key the relay listed is pinned.
  assert.equal(JSON.parse(readFileSync(join(dir, 'computers', 'known.json'), 'utf8'))[B], rawPublic(hostKey).toString('base64'));
  // Mac B stops answering status (an old heya without the routes): an error, no reading.
  const old = fakeRelay(hostKey, () => ({ status: 404, body: Buffer.from('{}') }));
  const directory2 = new Directory({ home: dir, now: () => now, dial: old.dial, identity: () => identity });
  await directory2.refresh();
  assert.equal(directory2.list()[0]!.error, 'no-support');
  assert.equal(directory2.readings().length, 0);
  // Set to ssh: not polled.
  writeFileSync(join(dir, 'computers', 'settings.json'), JSON.stringify({ mode: { 'mac-b': 'ssh' } }));
  now = 2000;
  await directory.refresh();
  assert.equal(directory.list()[0]!.mode, 'ssh');
  assert.equal(directory.readings().length, 0);
  // Turned off: no computers at all.
  writeFileSync(join(dir, 'computers', 'settings.json'), JSON.stringify({ enabled: false }));
  await directory.refresh();
  assert.deepEqual(directory.list(), []);
  directory.stop();
});

test('/api/computer/* answers only signed requests from the account\'s hosts, and only fixed messages', async () => {
  const me = device(A);
  const routes = new ComputerRoutes({ status: () => status(B), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  const call = serve(routes);
  const signed = (method: string, path: string, body = Buffer.alloc(0), signer = me.signer) =>
    ({ method, path, headers: signedHeaders(signer, method, path, body, Date.now()) });
  const ok = await call(signed('GET', '/api/computer/status'), Buffer.alloc(0));
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body.toString()).computer, B);
  assert.equal((await call({ method: 'GET', path: '/api/computer/status', headers: [] }, Buffer.alloc(0))).status, 401);
  assert.equal((await call(signed('GET', '/api/computer/status', Buffer.alloc(0), device('d_' + 'Z'.repeat(22)).signer), Buffer.alloc(0))).status, 401);
  assert.equal((await call(signed('POST', '/api/computer/shell'), Buffer.alloc(0))).status, 404);
});

// the daemon stopped but did not exit; a session to the other computer left open after
// stop() keeps the process alive (a real WebSocket to the relay holds the event loop).
function peerSetup(t: TestContext) {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const relay = fakeRelay(hostKey);
  const sockets: { closed: boolean }[] = [];
  const dial = (url: string) => {
    const ws = relay.dial(url), close = ws.close.bind(ws), seen = { closed: false };
    ws.close = () => { seen.closed = true; close(); };
    sockets.push(seen);
    return ws;
  };
  return { directory: new Directory({ home: dir, now: () => 1000, dial, identity: () => identity }), sockets };
}

test('a session still opening when the directory stops is closed, and none opens after', async t => {
  const { directory, sockets } = peerSetup(t);
  const opening = directory.session(B);
  directory.stop();
  await assert.rejects(opening, { code: 'stopped' });
  assert.deepEqual(sockets, [{ closed: true }]);
  await assert.rejects(directory.session(B), { code: 'stopped' });
  assert.equal(sockets.length, 1);
});

test('two callers asking at once share one session, so stop closes every socket', async t => {
  const { directory, sockets } = peerSetup(t);
  const [first, second] = await Promise.all([directory.session(B), directory.session(B)]);
  assert.equal(first, second);
  assert.equal(sockets.length, 1);
  directory.stop();
  assert.ok(sockets.every(socket => socket.closed));
});

test('a session still opening to a computer that left the roster is closed once open', async t => {
  const { directory, sockets } = peerSetup(t);
  await directory.refresh();
  assert.deepEqual(sockets, [{ closed: false }]);
  directory.stop(); // that socket closed; a fresh directory with B opening, then B leaves
  const { directory: d2, sockets: s2 } = peerSetup(t);
  const opening = d2.session(B);
  (d2 as unknown as { rows: Map<string, unknown> }).rows.set(B, { id: B, name: 'mac-b', mode: 'peer' });
  (d2 as unknown as { identity: () => unknown }).identity = () => undefined; // signed out: the roster gives nobody
  await d2.refresh();
  await opening;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(s2, [{ closed: true }]);
  d2.stop();
});

// both relay nodes are timed and the quicker carries the traffic, whichever is listed first;
// a pull lost keeps the last reading while it is fresh.
// a node whose handshake never answers. It is kept so a test can release it.
function hangingSocket(kept: Socket[]): Socket {
  const ws: Socket = { binaryType: '', readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null,
    close() { ws.onclose?.({}); }, send() { /* the handshake never answers */ } };
  kept.push(ws);
  return ws;
}

function twoNodeSetup(t: TestContext, options: { retryMs?: number } = {}) {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }, { id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const routesB = new ComputerRoutes({ status: () => status(B), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  const hanging: Socket[] = [];
  const lines: string[] = [];
  let now = 1000, fail = false;
  const answer = async (head: Head, body: Buffer) => fail && head.path === '/api/computer/status'
    ? { status: 500, body: Buffer.from('{}') } : serve(routesB)(head, body);
  const directory = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line),
    retryMs: options.retryMs ?? 60_000,
    dial: url => url.startsWith('wss://cn.') ? hangingSocket(hanging) : fakeRelay(hostKey, answer).dial(url) });
  t.after(() => directory.stop());
  const quiet = () => taskWhere({ machine: `peer:${B}` }, directory.list(), now)!.quiet;
  return { directory, lines, quiet, bump: (ms: number) => { now += ms; }, now: () => now, setFail: (value: boolean) => { fail = value; } };
}

// 复现 #1001 的推断：open() 以前等所有中转节点，慢的那个握手挂住就把工作节点一起拖住；一次重连
// 就能把 45 秒的读数熬过期。现在工作节点通了就用，挂住的节点在后台收尾，quiet 不该出现。
test('a hanging relay node does not hold the working one, and a reconnect stays quiet', async t => {
  const f = twoNodeSetup(t);
  const started = Date.now();
  await f.directory.refresh();
  assert.ok(Date.now() - started < 2_000, 'a hanging node must not hold the first pull');
  assert.ok(f.directory.list()[0]!.reading);
  assert.equal(f.quiet(), false);

  // The tunnel drops once. While it comes back, pulls fail; the working node must still answer
  // quickly, the last reading must stay good, and the task must not look lost.
  (await f.directory.session(B)).close();
  f.setFail(true);
  f.bump(10_000);
  const reconnecting = f.directory.refresh().then(() => true);
  assert.equal(await Promise.race([reconnecting, new Promise(resolve => setTimeout(() => resolve(false), 1_000))]), true,
    'a hanging node must not hold the reconnect');
  assert.equal(f.quiet(), false, 'a failed pull inside the reading window is not quiet');

  // It answers again: the reading is refreshed.
  f.setFail(false);
  f.bump(1_000);
  await f.directory.refresh();
  assert.equal(f.quiet(), false);

  // The computer really stops: quiet is reached once the reading is stale, and the row says it.
  f.setFail(true);
  f.bump(QUIET_MS + 1);
  await f.directory.refresh();
  assert.equal(f.directory.list()[0]!.reading, undefined);
  assert.equal(f.quiet(), true, 'a computer that stopped answering becomes quiet');
  assert.ok(f.lines.some(line => JSON.parse(line).event === 'computer-quiet' && JSON.parse(line).quiet === true));

  // It comes back: quiet is left, once, and the reading is back.
  f.setFail(false);
  f.bump(1_000);
  await f.directory.refresh();
  assert.equal(f.quiet(), false);
  const quietLines = f.lines.map(line => JSON.parse(line)).filter(event => event.event === 'computer-quiet');
  assert.deepEqual(quietLines.map(event => event.quiet), [true, false], 'quiet enters and leaves once');
  assert.ok(f.lines.some(line => JSON.parse(line).event === 'computer-pull-failed'));
  assert.ok(f.lines.some(line => JSON.parse(line).event === 'computer-pull-ok'));
});

test('a failed pull is retried before the next 15 s tick', async t => {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const routesB = new ComputerRoutes({ status: () => status(B), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  let calls = 0;
  const directory = new Directory({ home: dir, now: () => 1000, identity: () => identity, retryMs: 100,
    dial: url => fakeRelay(hostKey, async (head, body) => { calls++; return { status: 500, body: Buffer.from('{}') }; }).dial(url) });
  t.after(() => directory.stop());
  await directory.refresh();
  const after = calls;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.ok(calls > after, 'the next pull comes from the early retry, not the 15 s timer');
});

// 已验签的入站请求（state、report、ledger 等都走 /api/computer/*）也是那台活着的证据。
// It updates lastHeard, never lastOk: the readings stay as old as the last successful pull.
test('a verified request from another computer keeps it out of quiet', async t => {
  const f = twoNodeSetup(t);
  await f.directory.refresh();
  f.setFail(true);
  f.bump(QUIET_MS + 61_000);
  await f.directory.refresh();
  assert.equal(f.quiet(), true);

  const peerB = device(B);
  const routesA = new ComputerRoutes({ status: () => status(A), peerKey: id => id === B ? { key: peerB.x963, revoked: false } : undefined,
    seen: id => f.directory.heard(id), handlers: { 'POST /api/computer/inbox': () => ({ status: 200, body: { stored: [] } }) } });
  const call = serve(routesA);
  const body = Buffer.from(JSON.stringify({ envelopes: [] }));
  assert.equal((await call({ method: 'POST', path: '/api/computer/inbox', headers: [] }, body)).status, 401);
  assert.equal(f.quiet(), true, 'unsigned traffic is not evidence');

  const signed = (path: string) => ({ method: 'POST', path, headers: signedHeaders(peerB.signer, 'POST', path, body, Date.now()) });
  assert.equal((await call(signed('/api/computer/inbox'), body)).status, 200);
  assert.equal(f.quiet(), false, 'a verified request keeps it out of quiet');
  assert.equal(f.directory.list()[0]!.lastOk, 1000, 'lastOk still means a successful pull, not a request');
  assert.equal(f.directory.list()[0]!.lastHeard, f.now(), 'the request refreshed lastHeard');

  // Any verified route, even one this heya does not serve, says the same.
  f.bump(QUIET_MS + 1);
  assert.equal(f.quiet(), true);
  assert.equal((await call(signed('/api/computer/nope'), body)).status, 404);
  assert.equal(f.quiet(), false);
});

test('the quicker relay node is used, and one lost pull keeps the last reading', async t => {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }, { id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const routesB = new ComputerRoutes({ status: () => status(B), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  const seen: string[] = [];
  let fail = false;
  const via = (node: string, ms: number) => fakeRelay(hostKey, async (head, body) => {
    seen.push(node);
    await new Promise(r => setTimeout(r, ms));
    if (fail) return { status: 500, body: Buffer.from('{}') };
    return serve(routesB)(head, body);
  });
  const cn = via('cn', 300), intl = via('intl', 5);
  const lines: string[] = [];
  let now = 1000;
  const directory = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line),
    dial: url => (url.startsWith('wss://cn.') ? cn : intl).dial(url) });
  t.after(() => directory.stop());
  await directory.refresh();
  assert.ok(directory.list()[0]!.reading);
  const chose = lines.map(line => JSON.parse(line)).find(e => e.event === 'computer-relay');
  assert.equal(chose.node, 'intl');
  seen.length = 0;
  now = 2000;
  await directory.refresh();
  assert.deepEqual(seen, ['intl'], 'pulls go the quick way');
  // One pull lost: the reading of 2000 still stands, with the error shown.
  fail = true;
  now = 20_000;
  await directory.refresh();
  assert.equal(directory.list()[0]!.error, 'http-500');
  assert.equal(directory.list()[0]!.reading!.receivedAt, 2000);
  // Lost for longer than a reading is good for: gone.
  now = 60_000;
  await directory.refresh();
  assert.equal(directory.list()[0]!.reading, undefined);
});

test('signed offers are fetched only when offerRev changes and never carry account ids', async t => {
  const dir = home(t), me = device(A), hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'home', key: device(B).x963, revoked: false }]);
  let rev = 'one', fetched = 0;
  const offer = { selection: { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }, label: 'Opus 5.5', maker: 'anthropic', billing: 'subscription', private: true, local: false };
  const routes = new ComputerRoutes({ status: () => ({ ...status(B), offerRev: rev, features: ['exact-model-v1'] }), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined,
    handlers: { 'GET /api/computer/offers': () => { fetched++; return { status: 200, body: { offerRev: rev, offers: [offer] } }; } } });
  const relay = fakeRelay(hostKey, serve(routes));
  const directory = new Directory({ home: dir, now: () => 1000, dial: relay.dial, identity: () => identity });
  t.after(() => directory.stop());
  await directory.refresh(); assert.equal(fetched, 1); assert.deepEqual(directory.list()[0]!.offers, [offer]);
  await directory.refresh(); assert.equal(fetched, 1);
  rev = 'two'; await directory.refresh(); assert.equal(fetched, 2);
  assert.equal(directory.list()[0]!.offerRev, 'two');
  assert.ok(!JSON.stringify(directory.list()[0]!.offers).includes('account'));
});

// the status pull and the offers pull have failures of their own. A 500 on offers must not
// keep lastOk back, use the status retries, or report a recovery the status pull never had.
test('a failed offers pull is kept apart from the status pull', async t => {
  const dir = home(t), me = device(A), hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'home', key: device(B).x963, revoked: false }]);
  const offer = { selection: { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }, label: 'Opus 5.5', maker: 'anthropic', billing: 'subscription', private: true, local: false };
  let rev = 'one', failOffers = false, fetched = 0, calls = 0;
  const routes = new ComputerRoutes({ status: () => ({ ...status(B), offerRev: rev, features: ['exact-model-v1'] }), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined,
    handlers: { 'GET /api/computer/offers': () => { fetched++; return failOffers ? { status: 500, body: {} } : { status: 200, body: { offerRev: rev, offers: [offer] } }; } } });
  const relay = fakeRelay(hostKey, async (head, body) => { calls++; return serve(routes)(head, body); });
  let now = 1000;
  const lines: string[] = [];
  const directory = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line), retryMs: 60_000, dial: relay.dial });
  t.after(() => directory.stop());
  const events = (name: string) => lines.map(line => JSON.parse(line)).filter(event => event.event === name);
  await directory.refresh();
  assert.equal(fetched, 1);
  assert.deepEqual(directory.list()[0]!.offers, [offer]);

  // The status answers but offers does not: the reading and lastOk are fresh, the last offers hold.
  failOffers = true; rev = 'two'; now = 16_000;
  await directory.refresh();
  const row = directory.list()[0]!;
  assert.equal(row.error, undefined, 'a failed offers pull is not a failed status pull');
  assert.equal(row.reading!.receivedAt, 16_000);
  assert.equal(row.lastOk, 16_000, 'lastOk is the successful status pull');
  assert.equal(row.offerRev, 'one');
  assert.deepEqual(row.offers, [offer], 'the last offers stay');
  assert.equal((directory as unknown as { retries: Map<string, number> }).retries.get(B), undefined, 'the status retries are not used');
  assert.deepEqual(events('computer-offers-failed').map(event => event.error), ['offers']);
  assert.deepEqual(events('computer-pull-ok'), [], 'no recovery was reported for the status pull');
  assert.deepEqual(events('computer-pull-failed'), [], 'offers failing is not a failed status pull');

  // An early round has nothing to pull: no status quick retry was earned by the offers failure.
  const before = calls;
  now = 18_000;
  await directory.refresh(true);
  assert.equal(calls, before, 'offers failure does not feed the status quick retry');

  // Still the same failure: said once, not on every tick. The next tick does try offers again.
  now = 31_000;
  await directory.refresh();
  assert.equal(fetched, 3, 'the next 15 s tick tries offers again');
  assert.equal(events('computer-offers-failed').length, 1, 'the same offers error is said once');

  // Offers answer again: the new revision is taken and the recovery is said once.
  failOffers = false; now = 46_000;
  await directory.refresh();
  const back = directory.list()[0]!;
  assert.equal(back.offerRev, 'two');
  assert.deepEqual(back.offers, [offer]);
  assert.equal(events('computer-offers-ok').length, 1);
  assert.equal(events('computer-offers-failed').length, 1, 'no repeat on recovery');
});

// the early retries used to be one counter for the whole round, cleared only when nothing
// failed: one computer off for days meant another, healthy one never got a quick retry again.
test('early retries are counted per computer: the one that used its three stops, the other retries', async t => {
  const dir = home(t);
  const me = device(A), C = 'd_' + 'C'.repeat(22);
  const keyB = generateKeyPairSync('x25519').privateKey, keyC = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(keyB).toString('base64'),
    nodes: [{ id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false },
    { id: C, kind: 'host', name: 'mac-c', key: device(C).x963, revoked: false }]);
  const routesC = new ComputerRoutes({ status: () => status(C), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  let bPulls = 0, cPulls = 0, cFail = false;
  const relays = new Map<string, ReturnType<typeof fakeRelay>>([
    [B, fakeRelay(keyB, () => { bPulls++; return { status: 500, body: Buffer.from('{}') }; })],
    [C, fakeRelay(keyC, (head, body) => { cPulls++; return cFail ? { status: 500, body: Buffer.from('{}') } : serve(routesC)(head, body); })],
  ]);
  let now = 1000;
  const directory = new Directory({ home: dir, now: () => now, identity: () => identity, retryMs: 10, dial: routedRelay(relays) });
  t.after(() => directory.stop());
  await directory.refresh();
  // Opening a session probes each computer once; later pulls reuse the session.
  const b0 = bPulls, c0 = cPulls;
  assert.ok(b0 >= 1 && c0 >= 1);
  // B is off: it uses its three quick retries, and C is not polled off schedule meanwhile.
  await until(() => bPulls === b0 + 3);
  assert.equal(cPulls, c0, 'a healthy computer is not re-pulled for another one\'s retries');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(bPulls, b0 + 3, 'three quick retries, then it waits for the next tick');

  // C now fails once. B has used its retries and must not be asked again; C gets its own.
  cFail = true;
  now += 15_000;
  await directory.refresh();
  assert.equal(bPulls, b0 + 4);
  assert.equal(cPulls, c0 + 1);
  await until(() => cPulls === c0 + 4);
  assert.equal(bPulls, b0 + 4, 'the computer that used its three is not quick-retried again');
});

// a real reconnect: the session is gone, the working node dials again while the other one's
// handshake never answers. Not quiet at any point.
test('a dropped session redials through the working node while another hangs', async t => {
  const f = twoNodeSetup(t);
  await f.directory.refresh();
  assert.equal(f.quiet(), false);
  (await f.directory.session(B)).close();
  f.bump(10_000);
  await f.directory.refresh();
  assert.equal(f.directory.list()[0]!.error, undefined);
  assert.equal(f.directory.list()[0]!.reading!.receivedAt, f.now(), 'the working node redialed and answered');
  assert.equal(f.quiet(), false);
  await f.directory.refresh();
  assert.equal(f.quiet(), false);
});

// a node whose handshake is through but whose status probe does not answer is still taken
// after the grace, so the computer is usable without waiting for the probe's full timeout.
test('an opened node whose probe is late is chosen after the grace', async t => {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const lines: string[] = [];
  const directory = new Directory({ home: dir, now: () => 1000, identity: () => identity, log: line => lines.push(line), probeMs: 3_000,
    // The status probe answers late, after the grace has already taken the handshaken session.
    dial: fakeRelay(hostKey, async () => { await new Promise(resolve => setTimeout(resolve, 500)); return { status: 500, body: Buffer.from('{}') }; }).dial });
  t.after(() => directory.stop());
  const started = Date.now();
  const session = await directory.session(B);
  const elapsed = Date.now() - started;
  // The probe times out at 3 s; a handshake that is through must be taken after the 250 ms grace instead.
  assert.ok(elapsed < 1_500, `the session must be taken by the grace, not by the probe timeout (${elapsed} ms)`);
  assert.ok(elapsed >= 150, 'the session is not taken before the grace ends');
  assert.ok(!session.closed);
  assert.ok(lines.some(line => JSON.parse(line).event === 'computer-relay'));
  // The probe that was still out on the chosen session answers late: it must not close that session.
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.ok(!session.closed, 'a late probe answer does not close the chosen session');
  assert.equal(await directory.session(B), session);
});

// a handshaken connection still probing is not in `sessions` yet; stop() must close it at once.
test('stop() closes a handshaken connection whose probe is still out', async t => {
  const dir = home(t);
  const me = device(A);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const relay = fakeRelay(hostKey, () => new Promise(() => { /* the probe never answers */ }));
  let closed = false;
  const dial = (url: string) => {
    const ws = relay.dial(url), close = ws.close.bind(ws);
    ws.close = () => { closed = true; close(); };
    return ws;
  };
  const directory = new Directory({ home: dir, now: () => 1000, identity: () => identity, probeMs: 5_000, dial });
  const opening = directory.session(B);
  await until(() => (directory as unknown as { probing: Set<unknown> }).probing.size === 1);
  directory.stop();
  assert.equal(closed, true, 'closed at stop, not when the probe ends');
  await assert.rejects(opening, { code: 'stopped' });
  assert.equal((directory as unknown as { sessions: Map<string, unknown> }).sessions.size, 0);
});

// a node reporting a changed key does not stop another node from carrying the traffic, but
// the change is logged by node and code; when every node fails, key-changed is the error reported.
test('a key-changed node is logged when another is chosen, and reported first when all fail', async t => {
  const dir = home(t);
  const me = device(A);
  const pinnedKey = generateKeyPairSync('x25519').privateKey, otherKey = generateKeyPairSync('x25519').privateKey;
  const pinned = rawPublic(pinnedKey).toString('base64');
  mkdirSync(join(dir, 'computers'));
  writeFileSync(join(dir, 'computers', 'known.json'), JSON.stringify({ [B]: pinned }));
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: pinned,
    nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }, { id: 'intl', api: 'https://intl.example', ws: 'wss://intl.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const routes = new ComputerRoutes({ status: () => status(B), peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined });
  const lines: string[] = [];
  // cn lists a different key: key-changed. intl lists the pinned one and works.
  const directory = new Directory({ home: dir, now: () => 1000, identity: () => identity, log: line => lines.push(line),
    dial: url => (url.startsWith('wss://cn.')
      ? fakeRelay(otherKey, serve(routes), rawPublic(otherKey))
      : fakeRelay(pinnedKey, serve(routes), Buffer.from(pinned, 'base64'))).dial(url) });
  t.after(() => directory.stop());
  await directory.refresh();
  assert.ok(directory.list()[0]!.reading, 'the working node carries it');
  const changed = lines.map(line => JSON.parse(line)).find(event => event.event === 'computer-key-changed');
  assert.deepEqual([changed.node, changed.error], ['cn', 'key-changed']);
  assert.ok(!('hostKey' in changed) && !('key' in changed), 'never the key itself');

  // All nodes fail: the changed key is reported over an unreachable node.
  const unreachable = (): Socket => {
    const ws: Socket = { binaryType: '', readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null,
      close() { ws.onclose?.({}); }, send() {} };
    queueMicrotask(() => ws.onerror?.({}));
    return ws;
  };
  const changedNode = (): Socket => {
    const ws: Socket = { binaryType: '', readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null,
      close() { ws.onclose?.({}); }, send(data) {
        if (typeof data === 'string' && (JSON.parse(data) as { t?: string }).t === 'hello')
          queueMicrotask(() => ws.onmessage?.({ data: JSON.stringify({ t: 'ready', hosts: [{ id: B, hostKey: rawPublic(otherKey).toString('base64') }] }) }));
      } };
    queueMicrotask(() => ws.onmessage?.({ data: JSON.stringify({ t: 'challenge', n: 'nonce-1', node: 'cn' }) }));
    return ws;
  };
  const dir2 = home(t);
  mkdirSync(join(dir2, 'computers'));
  writeFileSync(join(dir2, 'computers', 'known.json'), JSON.stringify({ [B]: pinned }));
  roster(dir2, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const failed = new Directory({ home: dir2, now: () => 1000, identity: () => identity,
    dial: url => url.startsWith('wss://cn.') ? changedNode() : unreachable() });
  t.after(() => failed.stop());
  await failed.refresh();
  assert.equal(failed.list()[0]!.error, 'key-changed');
});

// stop() while open() is in flight must close the connection and keep no session.
test('stop() during open() closes the connection and leaves no session', async t => {
  const { directory, sockets } = peerSetup(t);
  const opening = directory.session(B);
  directory.stop();
  await assert.rejects(opening, { code: 'stopped' });
  assert.equal(sockets.length, 1);
  assert.deepEqual(sockets, [{ closed: true }]);
  assert.equal((directory as unknown as { sessions: Map<string, unknown> }).sessions.size, 0);
  await assert.rejects(directory.session(B), { code: 'stopped' });
});

// a verified request is not permission to build back a row the owner turned off or set to ssh,
// and a stopped directory neither records nor logs it.
test('heard() keeps no row when off, set to ssh, or stopped', t => {
  const dir = home(t);
  const me = device(A);
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: 'k', nodes: [] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const settings = (value: unknown) => { mkdirSync(join(dir, 'computers'), { recursive: true }); writeFileSync(join(dir, 'computers', 'settings.json'), JSON.stringify(value)); };
  let now = 1000;
  const lines: string[] = [];
  settings({ enabled: false });
  const off = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line) });
  off.heard(B);
  assert.deepEqual(off.list(), [], 'turned off: no row comes back');
  off.stop();

  settings({ mode: { 'mac-b': 'ssh' } });
  const ssh = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line) });
  ssh.heard(B);
  assert.deepEqual(ssh.list(), [], 'ssh: not a peer row');
  ssh.stop();

  settings({});
  const peer = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line) });
  peer.heard(B);
  const row = peer.list()[0]!;
  assert.equal(row.lastHeard, 1000);
  assert.equal(row.lastOk, undefined, 'a request is not a successful status pull');
  const before = lines.length;
  peer.stop();
  now += QUIET_MS + 1;
  peer.heard(B);
  assert.equal(peer.list()[0]!.lastHeard, 1000, 'no refresh after stop');
  assert.equal(lines.length, before, 'no log after stop');
  const stopped = new Directory({ home: dir, now: () => now, identity: () => identity, log: line => lines.push(line) });
  stopped.stop();
  stopped.heard(B);
  assert.deepEqual(stopped.list(), [], 'stopped: no new row');
});

// heard() reads the settings as they are now, not the mode cached on a row: setting the
// computer to ssh/off before the next refresh must stop it counting as heard.
test('heard() follows the latest settings for a row it already has', t => {
  const dir = home(t);
  const me = device(A);
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: 'k', nodes: [] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'mac-b', key: device(B).x963, revoked: false }]);
  const settings = (value: unknown) => { mkdirSync(join(dir, 'computers'), { recursive: true }); writeFileSync(join(dir, 'computers', 'settings.json'), JSON.stringify(value)); };
  let now = 1000;
  settings({});
  const directory = new Directory({ home: dir, now: () => now, identity: () => identity });
  t.after(() => directory.stop());
  directory.heard(B);
  assert.equal(directory.list()[0]!.lastHeard, 1000);
  assert.equal(directory.list()[0]!.mode, 'peer');

  // Off by the computer's name, then by its device id: neither updates lastHeard.
  settings({ mode: { 'mac-b': 'off' } });
  now = 5000;
  directory.heard(B);
  assert.equal(directory.list()[0]!.lastHeard, 1000, 'off by name: not heard');
  settings({ mode: { [B]: 'ssh' } });
  now = 6000;
  directory.heard(B);
  assert.equal(directory.list()[0]!.lastHeard, 1000, 'ssh by device id: not heard');

  // Set back to peer: the same row is heard again.
  settings({});
  now = 7000;
  directory.heard(B);
  assert.equal(directory.list()[0]!.lastHeard, 7000);
});

 test('L2：吊销与未知设备都没有peerKey，已签名与未签名请求均返回401', async t => {
  const dir = home(t), me = device(A), gone = device(B);
  const hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'), nodes: [] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'gone', key: gone.x963, revoked: true }]);
  const directory = new Directory({ home: dir, now: Date.now, identity: () => identity });
  assert.equal(directory.peerKey(B), undefined); assert.equal(directory.peerKey(C), undefined);
  const routes = new ComputerRoutes({ status: () => status(A), peerKey: id => directory.peerKey(id) });
  const path = '/api/computer/status';
  for (const headers of [[], signedHeaders(gone.signer, 'GET', path, Buffer.alloc(0), Date.now())]) {
    const response = await serve(routes)({ method: 'GET', path, headers } as Head, Buffer.alloc(0));
    assert.equal(response.status, 401);
  }
});

test('版本读数区分不相容、非法、过期和恢复，主版本不相交时不拉 offers 或供应商', async t => {
  const dir = home(t), me = device(A), hostKey = generateKeyPairSync('x25519').privateKey;
  const identity = { account: 'u_' + 'x'.repeat(22), device: A, deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'),
    nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] };
  roster(dir, A, [{ id: B, kind: 'host', name: 'home', key: device(B).x963, revoked: false }]);
  let now = 1000, protocol = 2, offers = 0, providers = 0;
  const routes = new ComputerRoutes({ status: () => ({ ...status(B), protocol, offerRev: 'one', features: ['exact-model-v1'] }),
    peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined,
    handlers: { 'GET /api/computer/offers': () => { offers++; return { status: 200, body: { offerRev: 'one', offers: [] } }; } } });
  const relay = fakeRelay(hostKey, serve(routes));
  const directory = new Directory({ home: dir, now: () => now, dial: relay.dial, identity: () => identity,
    providers: async () => { providers++; return undefined; } });
  t.after(() => directory.stop());
  await directory.refresh();
  assert.equal(directory.list()[0]?.compatibility, 'local-too-old');
  await assert.rejects(directory.checkedSession(B), { code: 'computer-protocol' });
  assert.deepEqual([offers, providers], [0, 0]);
  protocol = 0;
  await directory.refresh();
  assert.equal(directory.list()[0]?.compatibility, 'invalid');
  now += 46_000;
  assert.equal(directory.list()[0]?.compatibility, 'unknown');
  protocol = 1;
  await directory.refresh();
  assert.equal(directory.list()[0]?.compatibility, 'compatible');
  assert.equal((await directory.checkedSession(B)).status.protocol, 1);
  assert.deepEqual([offers, providers], [1, 1]);
});

test('已验签入站只按缓存拒绝已确认不相容的业务，状态始终可读', async () => {
  const sender = device(A);
  let blocked = true, handled = 0;
  const routes = new ComputerRoutes({ status: () => status(B), peerKey: () => ({ key: sender.x963, revoked: false }),
    incompatible: () => blocked, handlers: {
      'POST /api/computer/inbox': () => { handled++; return { status: 200, body: {} }; },
      'POST /api/computer/borrow': () => { handled++; return { status: 200, body: {} }; },
    } });
  const send = serve(routes);
  const request = (method: string, path: string) => send({ method, path,
    headers: signedHeaders(sender.signer, method, path, Buffer.alloc(0), Date.now()) }, Buffer.alloc(0));
  assert.equal((await request('GET', '/api/computer/status')).status, 200);
  for (const path of ['/api/computer/inbox', '/api/computer/borrow']) assert.equal((await request('POST', path)).status, 409);
  assert.equal(handled, 0);
  blocked = false;
  for (const path of ['/api/computer/inbox', '/api/computer/borrow']) assert.equal((await request('POST', path)).status, 200);
  assert.equal(handled, 2);
});
