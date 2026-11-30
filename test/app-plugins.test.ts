// Feature modules (docs/design/app.md「功能模块」, #332): GET /api/plugins lists the names in config.app.plugins and
// /api/plugins/<name>/… passes a signed request on to that service on this Mac, without the device's signature,
// the Access token or cookies, and with only a few headers of the answer.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { readConfig } from '../src/config/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-11-04T15:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv';
const ACCESS_SECRET = 'fake-access-secret-5f2c';

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string };

// A feature's service: echoes what it got; /big answers past the limit, /cookie sets one.
async function service(t: TestContext) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url === '/big') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(Buffer.alloc(8 * 1024 * 1024 + 1)); return; }
      res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'session=plugin-cookie', 'x-internal': 'mac-only', 'x-heya-signal': 'active=1;day=20261111;today=13;streak=5', 'cache-control': 'max-age=5' });
      res.end(JSON.stringify({ ok: true, url: req.url }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { seen, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

function setup(t: TestContext, plugins?: { name: string; url: string }[], onSignal?: (name: string, signal: unknown) => void) {
  const home = mkdtempSync(join(tmpdir(), 'heya-plugins-'));
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.setEventOutlets({ ownerUserId: '111' });
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'iPhone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const logs: string[] = [];
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', log: line => logs.push(line), ...(plugins ? { plugins } : {}) });
  if (onSignal) Object.defineProperty(channel, 'circle', { value: { report: onSignal, stop() {} } });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  async function call(method: string, path: string, body?: string, extra: { unsigned?: boolean; headers?: Record<string, string> } = {}) {
    let status = 0, data: any, headers: Record<string, string | number> = {}, raw: Buffer = Buffer.alloc(0);
    const response = {
      json(code: number, value: unknown) { status = code; data = value; },
      error(code: number, error: string) { status = code; data = { error }; },
      raw: { writeHead(code: number, h: Record<string, string>) { status = code; headers = h; }, end(chunk: Buffer) { raw = chunk; } },
    } as unknown as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method, path, pathname: url.pathname, query: url.searchParams, via: 'proxy', remoteAddress: '192.168.1.2',
      headers: { ...(extra.unsigned ? {} : signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: body ?? '' })),
        'cf-access-client-secret': ACCESS_SECRET, cookie: 'owner=1', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra.headers },
      body: Buffer.from(body ?? '') }, response, new AbortController().signal);
    if (raw.length) data = raw.toString('utf8').startsWith('{') ? JSON.parse(raw.toString('utf8')) : raw;
    return { status, data, headers };
  }
  return { call, logs };
}

test('the list has the names only, not where the services listen', async t => {
  const { url } = await service(t);
  const { call } = setup(t, [{ name: 'english', url }, { name: 'notes-2', url: 'http://127.0.0.1:9' }]);
  assert.deepEqual(await call('GET', '/api/plugins'), { status: 200, data: { plugins: [{ name: 'english' }, { name: 'notes-2' }] }, headers: {} });
  assert.deepEqual((await call('GET', '/api/plugins?x=1')).data, { error: 'invalid' });
  // Without any, an empty list: Heya then shows no Apps group.
  assert.deepEqual((await setup(t).call('GET', '/api/plugins')).data, { plugins: [] });
});

test('a signed request reaches the service without the signature, the Access token or cookies', async t => {
  const { url, seen } = await service(t);
  const { call, logs } = setup(t, [{ name: 'english', url }]);
  const got = await call('GET', '/api/plugins/english/api/practice?limit=10&lang=en');
  assert.equal(got.status, 200);
  assert.deepEqual(got.data, { ok: true, url: '/api/practice?limit=10&lang=en' });
  // Only these come back: no cookie the service set, nothing else it sent.
  assert.deepEqual(Object.keys(got.headers).sort(), ['cache-control', 'content-length', 'content-type', 'x-content-type-options']);
  assert.equal(got.headers['cache-control'], 'max-age=5');
  const [first] = seen;
  assert.equal(first.method, 'GET');
  assert.deepEqual(Object.keys(first.headers).filter(name => !['host', 'connection'].includes(name)).sort(), ['accept', 'content-length']);
  assert.ok(!JSON.stringify(first.headers).includes(ACCESS_SECRET));
  // The root, and a POST with its body and type.
  assert.equal((await call('GET', '/api/plugins/english')).data.url, '/');
  const posted = await call('POST', '/api/plugins/english/api/typing', '{"id":"x","seconds":12}');
  assert.equal(posted.status, 200);
  assert.deepEqual([seen[2].method, seen[2].url, seen[2].body, seen[2].headers['content-type']], ['POST', '/api/typing', '{"id":"x","seconds":12}', 'application/json']);
  // The service's status comes through as it is.
  assert.equal((await call('GET', '/api/plugins/english/missing')).status, 404);
  // The log has the route, never the path inside the service or its query.
  assert.ok(!logs.join('\n').includes('practice'));
});

test('nothing reaches a service unsigned, unknown or by another method', async t => {
  const { url, seen } = await service(t);
  const { call } = setup(t, [{ name: 'english', url }]);
  assert.equal((await call('GET', '/api/plugins/english/api/state', undefined, { unsigned: true })).status, 401);
  assert.deepEqual((await call('GET', '/api/plugins/research/x')).data, { error: 'not-found' });
  assert.equal((await call('PUT', '/api/plugins/english/x', '{}')).status, 404);
  assert.equal((await call('DELETE', '/api/plugins/english/x')).status, 404);
  assert.equal((await call('GET', '/api/plugins/English/x')).status, 404);
  assert.equal(seen.length, 0);
  assert.deepEqual((await setup(t).call('GET', '/api/plugins/english/x')).data, { error: 'not-found' });
});

test('a service that is down or answers too much is a plain error', async t => {
  const { url } = await service(t);
  const { call } = setup(t, [{ name: 'english', url }, { name: 'gone', url: 'http://127.0.0.1:9' }]);
  assert.deepEqual(await call('GET', '/api/plugins/gone/api/state'), { status: 502, data: { error: 'plugin-down' }, headers: {} });
  assert.deepEqual((await call('GET', '/api/plugins/english/big')).data, { error: 'plugin-too-large' });
});

test('config.app.plugins takes names and addresses on this Mac only', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-plugins-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = { model: { provider: 'faux', responses: [] }, discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } };
  const read = (plugins: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, agent: { kind: 'claude', runtime: 'hc' }, app: { port: 4317, plugins } }));
    return readConfig(home).app?.plugins;
  };
  assert.deepEqual(read([{ name: 'english', url: 'http://127.0.0.1:8771' }, { name: 'id-2', url: 'http://localhost:80' }]),
    [{ name: 'english', url: 'http://127.0.0.1:8771' }, { name: 'id-2', url: 'http://localhost:80' }]);
  assert.deepEqual(read([{ name: 'notes', url: 'http://127.0.0.1:9', title: '写笔记' }]), [{ name: 'notes', url: 'http://127.0.0.1:9', title: '写笔记' }]);
  for (const title of ['', 1, 'bad\nname']) assert.throws(() => read([{ name: 'notes', url: 'http://127.0.0.1:9', title }]), /app\.plugins/);
  for (const bad of [{}, [{ name: 'english' }], [{ name: 'English', url: 'http://127.0.0.1:1' }], [{ name: 'x', url: 'http://example.com:80' }],
    [{ name: 'x', url: 'https://127.0.0.1:1' }], [{ name: 'x', url: 'http://127.0.0.1' }], [{ name: 'x', url: 'http://127.0.0.1:1/api' }],
    [{ name: 'x', url: 'http://127.0.0.1:1/' }], [{ name: 'x', url: 'http://127.0.0.1:0' }], [{ name: 'x', url: 'http://127.0.0.1:65536' }], [{ name: 'x', url: 'http://127.0.0.1:1?a' }], [{ name: 'x', url: 'http://u:p@127.0.0.1:1' }], [{ name: 'x', url: 'http://127.0.0.1:1', extra: 1 }],
    [{ name: 'x', url: 'http://127.0.0.1:1' }, { name: 'x', url: 'http://127.0.0.1:2' }]])
    assert.throws(() => read(bad), /app\.plugins/);
});

test('plugin signal invokes injected report and never returns the signal header', async t => {
  const { url } = await service(t);
  const seen: unknown[] = [];
  const { call } = setup(t, [{ name: 'notes', url }], (name, signal) => seen.push({ name, signal }));
  const got = await call('GET', '/api/plugins/notes/x');
  assert.equal(got.status, 200); assert.equal(got.headers['x-heya-signal'], undefined);
  assert.deepEqual(seen, [{ name: 'notes', signal: { active: 1, day: 20261111, today: 13, streak: 5 } }]);
});
