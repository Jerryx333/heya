import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createPairInvite } from '../src/app/pairing.ts';
import { AiOnceRoute } from '../src/channels/app/ai-once-routes.ts';
import { listenUnix } from '../src/channels/app/relay-listener.ts';
import { createAppServer } from '../src/channels/app/http.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { legacyLocalPolicy } from '../src/channels/app/legacy-local.ts';
import { localSocketPath, relaySocketPath } from '../src/channels/app/origin.ts';
import { appLocalChecks } from '../src/setup/app-local.ts';
import { localInstance, noteAppLocal } from '../src/store/app-local.ts';
import { appCodeHash, Store } from '../src/store/index.ts';
import { call, callHeaderlessTcp, callLocalSocket, deviceKey, issued, signedHeaders } from './app-helpers.ts';

const day = 86_400_000;
const time = Date.parse('2026-12-20');
const unix = { skip: process.platform === 'win32' };
const localOnly = { error: 'local-only' };

function fixture(t: TestContext) {
  const home = mkdtempSync('/tmp/heya-local-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = new Store(join(home, 'heya.db'));
  let now = time;
  const socket = localSocketPath(home)!, relay = relaySocketPath(home)!;
  const logs: string[] = [];
  return {
    home, store, socket, relay, logs, now: () => now, advance: (ms: number) => { now += ms; },
    async start(setting?: string, aiOnce?: AiOnceRoute) {
      const app = new AppChannel({ store, localSocket: socket, relaySocket: relay,
        config: { port: 0, legacyLocalTcp: setting }, aiOnce, now: () => now, startedAt: time - 120_000, log: line => logs.push(line) });
      t.after(async () => { await app.close(); store.close(); });
      return app.start();
    },
    add(id: string, active = true) {
      id = id.padEnd(22, '_');
      const key = deviceKey(), hash = appCodeHash(id);
      store.createAppPairing(hash, now + day, now);
      store.claimAppPairing(hash, { id, name: id, publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
      if (active) store.setAppDeviceStatus(id, 'active');
      return (method: string, path: string) => signedHeaders(key, method, path, { device: id, timestamp: now });
    },
  };
}

test('deadline, date cap, off and persistent per-device early closure', unix, async t => {
  const f = fixture(t);
  t.after(() => f.store.close());
  const check = legacyLocalPolicy(undefined, () => {});
  assert.equal(check.enabled(f.store.db, Date.parse('2026-12-31T23:59:59.999Z')), true);
  assert.equal(check.enabled(f.store.db, Date.parse('2027-01-01')), false);
  f.add('A'); f.add('B');
  noteAppLocal(f.store, 'B'.padEnd(22, '_'), 'tcp', time);
  noteAppLocal(f.store, 'A'.padEnd(22, '_'), 'socket', time + 1);
  assert.equal(check.enabled(f.store.db, time + 2), true);
  await t.test('B has aged out', () => assert.equal(check.enabled(f.store.db, time + 7 * day), false));
  noteAppLocal(f.store, 'B'.padEnd(22, '_'), 'socket', time + 3);
  assert.equal(check.enabled(f.store.db, time + 4, true), false);
  noteAppLocal(f.store, 'B'.padEnd(22, '_'), 'tcp', time + 5);
  assert.equal(check.enabled(f.store.db, time + 6), false);
  assert.equal(legacyLocalPolicy('off', () => {}).enabled(f.store.db, time), false);
  assert.equal(legacyLocalPolicy('2027-01-05', () => {}).enabled(f.store.db, Date.parse('2027-01-05')), true);
  const capped = legacyLocalPolicy('2027-03-01', line => f.logs.push(line));
  assert.equal(capped.date, '2027-01-30');
  assert.equal(capped.enabled(f.store.db, Date.parse('2027-01-31')), false);
  assert.equal(f.logs.length, 1);
});

test('identity and transition writes require the right listener and an active signed device', unix, async t => {
  const f = fixture(t);
  const token = 'fixture-plugin-token';
  const port = await f.start(undefined, new AiOnceRoute({
    authenticate: value => value === token ? 'fixture' : undefined, run: async () => 'fixture',
  }));
  const plugin = (target: number | string, headers: Record<string, string>) =>
    call(target, 'POST', '/internal/ai/once', headers, '{"prompt":"fixture"}');
  const tokenHeader = { 'x-heya-plugin-token': token };
  assert.equal((await plugin(port, tokenHeader)).status, 200);
  const instance = localInstance(f.store);
  const me = '/api/me', projects = '/api/projects', identify = '/api/local/instance';
  const a = f.add('A'), b = f.add('B'), pending = f.add('P', false);
  assert.deepEqual((await callLocalSocket(f.socket, 'GET', identify)).json, { instance });
  for (const target of [port, f.relay]) assert.equal((await call(target, 'GET', identify)).status, 404);
  assert.equal((await callLocalSocket(f.socket, 'GET', me)).status, 401);
  assert.equal((await callLocalSocket(f.socket, 'GET', me, pending('GET', me))).status, 200);
  assert.equal((await callHeaderlessTcp(port, 'GET', projects)).status, 401);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM app_local_devices').get()?.n, 0);
  assert.equal((await callHeaderlessTcp(port, 'GET', projects, b('GET', projects))).status, 200);
  for (const [target, headers, expected] of [[port, {}, instance], [port, { forwarded: '' }, undefined],
    [f.relay, {}, undefined], [f.socket, {}, instance]] as const) {
    const result = await call(target, 'GET', me, { ...a('GET', me), ...headers });
    const body = result.json as { localSocket?: string; localInstance?: string };
    assert.equal(body.localInstance, expected);
    assert.equal(body.localSocket, expected ? f.socket : undefined);
  }
  assert.equal((await callHeaderlessTcp(port, 'GET', projects, b('GET', projects))).status, 200);
  assert.ok(appLocalChecks(f.home, { port }, f.now()).some(check => check.name.includes('最近 7 天经主口按本机访问的设备："B')));
  f.advance(1);
  assert.equal((await callLocalSocket(f.socket, 'GET', me, b('GET', me))).status, 200);
  assert.deepEqual((await callHeaderlessTcp(port, 'GET', projects, b('GET', projects))).json, localOnly);
  assert.equal((await plugin(port, tokenHeader)).status, 200);
  for (const [target, headers] of [[port, {}], [port, { 'x-heya-plugin-token': 'wrong' }],
    [port, { ...tokenHeader, 'cf-ray': '' }], [f.relay, tokenHeader]] as const) {
    assert.deepEqual((await plugin(target, headers)).json, { error: 'ai-unavailable' });
  }
  assert.ok(appLocalChecks(f.home, { port }, f.now()).some(check => check.name.includes('过渡期：关闭')));
  assert.ok(f.logs.every(line => !line.includes(token)));
  assert.equal(f.logs.filter(line => line.startsWith('app http: legacy local tcp ')).length, 1);
  for (const secret of issued) assert.ok(f.logs.every(line => !line.includes(secret)));
  const reopened = new Store(join(f.home, 'heya.db'));
  try { assert.equal(localInstance(reopened), instance); } finally { reopened.close(); }
});

test('pairing rejects remote sources ahead of signature, code and limiter', unix, async t => {
  const f = fixture(t), port = await f.start('off');
  const key = deviceKey(), route = '/api/pair', method = 'POST';
  const invite = createPairInvite(f.store, { url: `http://127.0.0.1:${port}`, socket: f.socket }, f.now());
  const payload = JSON.parse(Buffer.from(invite.pairing.split(':')[2]!, 'base64url').toString()) as { code: string; socket: string; instance: string };
  assert.equal(payload.socket, f.socket);
  assert.equal(payload.instance, localInstance(f.store));
  const body = JSON.stringify({ code: payload.code, name: 'fixture', publicKey: key.publicKey });
  const sign = (body: string) => signedHeaders(key, method, route, { timestamp: f.now(), body });
  for (const [target, proxy] of [[f.relay, {}], [port, { forwarded: '' }], [port, {}]] as const) {
    assert.deepEqual((await call(target, method, route, { ...sign(body), ...proxy }, body)).json, localOnly);
    for (let i = 0; i < 6; i++) assert.deepEqual((await call(target, method, route, { ...sign(body), ...proxy }, body)).json, localOnly);
  }
  assert.equal((await callLocalSocket(f.socket, method, route, sign(body), body)).status, 200);
  const invalid = JSON.stringify({ code: 'A'.repeat(32), name: 'fixture', publicKey: key.publicKey });
  for (let i = 0; i < 5; i++) assert.equal((await callLocalSocket(f.socket, method, route, sign(invalid), invalid)).status, 410);
  assert.equal((await callLocalSocket(f.socket, method, route, sign(invalid), invalid)).status, 429);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM app_local_devices').get()?.n, 0);
  for (const secret of [invite.pairing, payload.code, ...key.secrets]) assert.ok(f.logs.every(line => !line.includes(secret)));
});

test('macOS removes inherited access entries before publishing either socket', { skip: process.platform !== 'darwin' }, async t => {
  const f = fixture(t), run = join(f.home, 'run');
  mkdirSync(run);
  execFileSync('/bin/chmod', ['+a', 'everyone allow list,search', run]);
  await f.start();
  assert.doesNotMatch(execFileSync('/bin/ls', ['-lde', run, f.socket, f.relay], { encoding: 'utf8' }), /^\s*\d+:/m);
});

test('cloud and relay connectors select only the relay path', () => {
  for (const path of ['src/cloud/connector.ts', 'src/relay/links.ts']) {
    const code = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    assert.match(code, /socketPath: relaySocketPath\(/);
    assert.doesNotMatch(code, /app-local\.sock|localSocketPath/);
  }
});

test('ACL cleanup errors leave the local socket unpublished', unix, async t => {
  const f = fixture(t);
  t.after(() => f.store.close());
  const listener = createServer();
  await assert.rejects(listenUnix(listener, f.socket, () => {}, 'local', path => {
    if (path.endsWith('/s')) throw new Error('acl');
  }), /acl/);
  assert.equal(listener.listening, false);
  assert.equal(existsSync(f.socket), false);
});

test('a legacy pairing string still works on headerless TCP during the transition', unix, async t => {
  const f = fixture(t), port = await f.start();
  const invite = createPairInvite(f.store, { url: `http://127.0.0.1:${port}` }, f.now());
  const payload = JSON.parse(Buffer.from(invite.pairing.split(':')[2]!, 'base64url').toString());
  assert.equal(payload.socket, undefined);
  const key = deviceKey(), path = '/api/pair';
  const body = JSON.stringify({ code: payload.code, name: 'legacy', publicKey: key.publicKey });
  const reply = await callHeaderlessTcp(port, 'POST', path, signedHeaders(key, 'POST', path, { timestamp: f.now(), body }), body);
  assert.equal(reply.status, 200);
  assert.equal((reply.json as { status: string }).status, 'pending');
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM app_local_devices').get()?.n, 0);
  for (const secret of [invite.pairing, payload.code, ...key.secrets]) assert.ok(f.logs.every(line => !line.includes(secret)));
});

test('Windows legacy TCP stays enabled beyond the deadline unless explicitly off', async t => {
  const now = Date.parse('2027-02-01');
  const log = () => {};
  assert.equal(legacyLocalPolicy(undefined, log, true).enabled(undefined, now), true);
  assert.equal(legacyLocalPolicy('2026-12-31', log, true).enabled(undefined, now), true);
  const off = legacyLocalPolicy('off', log, true);
  assert.equal(off.enabled(undefined, now), false);
  const app = createAppServer({ port: 0, legacyLocal: () => off.enabled(undefined, now),
    handler: async (req, res) => res.json(200, req.via) });
  t.after(() => app.close());
  assert.equal((await callHeaderlessTcp(await app.listen(), 'GET', '/')).json, 'proxy');
});
