import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ACCOUNTS_REMOTE, ACCOUNT_ACTIONS, accountsLocalOnly } from '../src/channels/app/accounts.ts';
import { AiOnceRoute } from '../src/channels/app/ai-once-routes.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { coursesRoute } from '../src/channels/app/courses-routes.ts';
import { createAppServer } from '../src/channels/app/http.ts';
import { AppChannel, APP_ROUTE_NAMES, LOCAL_ROUTES } from '../src/channels/app/index.ts';
import { localSocketPath, PLUGIN_LOCAL_ROUTES, relaySocketPath } from '../src/channels/app/origin.ts';
import { skillsLocalOnly } from '../src/channels/app/skill-routes.ts';
import { newKeys, writeCloudIdentity } from '../src/cloud/identity.ts';
import { appCodeHash, Store } from '../src/store/index.ts';
import { deviceKey, issued, signedHeaders, stream } from './app-helpers.ts';

const unix = { skip: process.platform === 'win32', timeout: 15_000 };
function temporaryHome(t: TestContext) {
  // A short parent is needed when the test runner sets a deeply nested TMPDIR.
  const home = mkdtempSync('/tmp/heya-origin-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function call(target: number | string, method = 'GET', path = '/', headers: Record<string, string | string[]> = {}, body?: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request(typeof target === 'number' ? { host: '127.0.0.1', port: target, method, path, headers, agent: false }
      : { socketPath: target, method, path, headers, agent: false }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const proxyNames = ['X-Forwarded-For', 'Forwarded', 'X-Real-IP', 'CF-Connecting-IP', 'CF-Ray'];
const transport = (port: number, socket: string): { name: string; target: number | string; via: string; headers: Record<string, string | string[]> }[] => [
  { name: '主口', target: port, via: 'local', headers: {} },
  ...proxyNames.map(name => ({ name, target: port, via: 'proxy', headers: { [name]: ['', '127.0.0.1'] } })),
  { name: '专口', target: socket, via: 'relay', headers: { 'x-heya-via': 'local' } },
  { name: '专口+XFF', target: socket, via: 'relay', headers: { 'X-Forwarded-For': '127.0.0.1' } },
];

test('两个 Unix 套接字路径都解析为绝对路径', unix, () => {
  for (const home of ['relative/heya-home', resolve('absolute/heya-home')]) {
    assert.equal(localSocketPath(home), resolve(home, 'run', 'app-local.sock'));
    assert.equal(relaySocketPath(home), resolve(home, 'run', 'app-relay.sock'));
  }
});

test('accounts 远程白名单与路由清单对表', () => {
  const routes = ['GET /api/accounts', 'DELETE /api/accounts/:name', 'POST /api/accounts/:name/rename'];
  assert.deepEqual(ACCOUNTS_REMOTE, {
    routes, localKinds: ['claude', 'chatgpt'], localKeys: ['kind', 'local', 'label'],
    apiKeys: ['kind', 'agent', 'baseUrl', 'smallModel', 'webSearch', 'key', 'label'],
  });
  const check = (method: string, pathname: string, body: object = {}) =>
    accountsLocalOnly({ method, pathname, body: Buffer.from(JSON.stringify(body)) });
  for (const route of routes) {
    const [method, path] = route.split(' ');
    assert.equal(check(method!, path!.replace(':name', 'fixture')), false);
  }
  for (const body of [{ kind: 'claude', local: true }, { kind: 'chatgpt', local: true }, { kind: 'api' }]) {
    assert.equal(check('POST', '/api/accounts', body), false);
    assert.equal(check('POST', '/api/accounts', { ...body, extra: true }), true);
  }
});

test('真实监听按入口填 via，代理头空值和重复值均降级', unix, async t => {
  const socket = relaySocketPath(temporaryHome(t))!;
  const app = createAppServer({ port: 0, relaySocket: socket, handler: async (req, res) => res.json(200, req.via) });
  t.after(() => app.close());
  const port = await app.listen();
  for (const { target, via, headers } of transport(port, socket)) assert.deepEqual(await call(target, 'GET', '/', headers), { status: 200, body: via });
  for (const name of proxyNames) assert.equal((await call(port, 'GET', '/', { [name]: '' })).body, 'proxy');
});

test('两个入口共用连接额度，关停保留已替换的路径', unix, async t => {
  const socket = relaySocketPath(temporaryHome(t))!;
  let opened!: () => void;
  const started = new Promise<void>(resolve => { opened = resolve; });
  const app = createAppServer({ port: 0, relaySocket: socket, maxConnections: 1, handler: async (_req, res, signal) => {
    res.raw.writeHead(200);
    res.raw.write('held');
    opened();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  } });
  t.after(() => app.close());
  const port = await app.listen();
  const held = request({ socketPath: socket, agent: false }, res => { res.on('error', () => {}); res.resume(); });
  held.on('error', () => {});
  held.end();
  await started;
  assert.deepEqual(await call(port), { status: 503, body: { error: 'busy' } });
  assert.equal(lstatSync(socket).mode & 0o777, 0o600);
  unlinkSync(socket);
  writeFileSync(socket, 'replacement');
  await app.close();
  assert.equal(readFileSync(socket, 'utf8'), 'replacement');
});

test('残留 socket 和暂存目录可恢复、自己的过宽目录收紧为 0700，普通文件和超长路径只关闭专用口', unix, async t => {
  for (const scenario of ['stale', 'file', 'mode', 'long', 'staging']) {
    const home = temporaryHome(t);
    const path = relaySocketPath(scenario === 'long' ? join(home, 'x'.repeat(120)) : home)!;
    if (scenario !== 'long') mkdirSync(join(home, 'run'), { mode: 0o700 });
    if (scenario === 'file') writeFileSync(path, 'owned by someone else');
    if (scenario === 'mode') chmodSync(join(home, 'run'), 0o755);
    if (scenario === 'staging') { mkdirSync(join(home, 'run', '.rKILLED')); writeFileSync(join(home, 'run', '.rKILLED', 's'), ''); }
    // Link the listening inode to imitate a crash leaving its published path behind.
    if (scenario === 'stale') {
      const original = join(home, 'stale');
      const server = createServer();
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(original, resolve); });
      linkSync(original, path);
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    const logs: string[] = [];
    const app = createAppServer({ port: 0, relaySocket: path, log: line => logs.push(line), handler: async (req, res) => res.json(200, req.via) });
    try {
      assert.equal((await call(await app.listen())).body, 'local');
      if (['stale', 'mode', 'staging'].includes(scenario)) assert.equal((await call(path)).body, 'relay');
      else assert.ok(logs.some(line => line.includes('relay socket unavailable')));
      if (scenario === 'file') assert.equal(readFileSync(path, 'utf8'), 'owned by someone else');
      if (scenario === 'mode') assert.equal(lstatSync(join(home, 'run')).mode & 0o777, 0o700);
      if (scenario === 'staging') assert.equal(existsSync(join(home, 'run', '.rKILLED')), false);
      if (scenario === 'long') assert.equal(existsSync(path), false);
    } finally { await app.close(); }
    if (scenario === 'stale') assert.equal(existsSync(path), false);
  }
});

test('过渡期后只限本机接口和插件令牌的入口矩阵，中转 SSE 随设备撤销关闭', unix, async t => {
  const home = temporaryHome(t), socket = relaySocketPath(home)!, local = localSocketPath(home)!;
  const store = new Store(join(home, 'heya.db'));
  const now = Date.parse('2027-01-01'), key = deviceKey(), device = randomBytes(16).toString('base64url');
  const pluginToken = randomBytes(24).toString('base64url');
  const authenticate = (token: unknown) => token === pluginToken ? 'fixture' : undefined;
  const cloudPath = join(home, 'cloud.json');
  writeCloudIdentity(cloudPath, { account: 'u_' + 'a'.repeat(22), device: 'd_' + 'b'.repeat(22), ...newKeys(),
    nodes: [{ id: 'cn', api: 'https://fixture.invalid', ws: 'wss://fixture.invalid' }] });
  const folder = join(home, 'sample-skill');
  mkdirSync(folder);
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: sample-skill\ndescription: Local fixture\n---\nTest fixture.\n');
  const logs: string[] = [];
  const app = new AppChannel({ store, localSocket: local, relaySocket: socket, config: { port: 0 }, now: () => now, startedAt: now - 120_000,
    statusData: () => ({}), statusMs: 25, reviewDir: home, reviewInfo: { machines: [], at: '04:30' }, log: line => logs.push(line),
    skills: { home: { home, managed: true, now: () => now, fetch: async () => { throw new Error('unexpected fetch'); } }, whitelist: () => new Map() },
    aiOnce: new AiOnceRoute({ authenticate, run: async () => 'fixture' }),
    courses: coursesRoute({ cloudPath, authenticate, fetcher: async () => Response.json({ courses: [] }) }) });
  t.after(async () => { await app.close(); store.close(); });
  const pair = appCodeHash('fixture');
  store.createAppPairing(pair, now + 1000, now);
  store.claimAppPairing(pair, { id: device, name: 'fixture', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const port = await app.start();
  const headersFor = (method: string, path: string, body?: string) => signedHeaders(key, method, path, { device, timestamp: now, body });
  const routes: [string, string, number, string?, string?, string?][] = [
    ['GET', '/api/cloud/users', 404, undefined, undefined, 'cloud-users'],
    ['GET', '/api/outputs', 200, undefined, undefined, 'outputs'],
    ['GET', '/api/outputs/file', 400, undefined, undefined, 'output-file'],
    ['GET', '/api/review', 200, undefined, undefined, 'review'],
    ['GET', '/api/review/search?q=fixture', 404, undefined, undefined, 'review-search'],
    ['GET', '/api/review/recent', 404, undefined, undefined, 'review-recent'],
    ['GET', '/api/projects', 200, undefined, undefined, 'projects'],
    ['POST', '/api/projects/describe', 400, '{}', undefined, 'project-describe'],
    ['GET', '/api/sessions/1111111111111111/messages', 404, undefined, undefined, 'session-messages'],
    ['GET', '/api/sessions/1111111111111111/images/11111111-1111-1111-1111-111111111111/0', 404, undefined, undefined, 'session-image'],
    ['GET', '/api/ai/providers', 404, undefined, undefined, 'providers'],
    ['PUT', '/api/projects', 400, '{}', undefined, 'projects'],
    ['DELETE', '/api/projects?path=fixture', 404, undefined, undefined, 'projects'],
    ['GET', '/api/ai/presets', 404],
    ['POST', '/api/ai/providers', 404, '{}'],
    ['POST', '/api/ai/providers/migrate', 404, '{}'],
    ...['key', 'models', 'agents', 'disable', 'enable', 'sync-retry'].map(action => ['POST', `/api/ai/providers/fixture/${action}`, 404, '{}'] as [string, string, number, string]),
    ['DELETE', '/api/ai/providers/fixture', 404],
    ['POST', '/api/accounts', 404, '{}'],
    ['POST', '/api/accounts/fixture/disable', 404, '{}'],
    ['POST', '/api/accounts/fixture/enable', 404, '{}'],
    ['POST', '/api/pair', 401, '{}', undefined, 'pair'],
    ['POST', '/api/accounts/fixture/login', 404, '{}'],
    ['POST', '/api/accounts/fixture/logout', 404, '{}'],
    ['GET', '/api/accounts/fixture/callback', 404],
    ['POST', '/api/accounts/fixture', 404, '{}'],
    ['PUT', '/api/accounts', 404, '{}'],
    ['POST', '/api/dispatch/install', 404, '{}'],
    ['POST', '/api/skills/plan', 200, JSON.stringify({ from: { path: folder } })],
    ...[null, 42, {}, false].map(path => ['POST', '/api/skills/plan', 400, JSON.stringify({ from: { path } })] as [string, string, number, string]),
    ['POST', '/api/skills/plan', 400, '{"from":{"path":null,"store":42}}', undefined, 'ordinary'],
    ['POST', '/api/skills/plan', 400, '{"update":"fixture","from":{"path":null}}', undefined, 'ordinary'],
    ['POST', '/internal/ai/once', 200, '{"prompt":"fixture"}', 'ai-unavailable'],
    ['GET', '/internal/courses/index.json', 200, undefined, 'courses-unavailable'],
    ['GET', '/internal/courses/sample/lesson.json', 200, undefined, 'courses-unavailable'],
    ['GET', '/api/status', 200, undefined, undefined, 'ordinary'],
  ];
  assert.deepEqual(new Set(routes.flatMap(row => row[5] && row[5] !== 'ordinary' ? [row[5]] : [])), LOCAL_ROUTES);
  const restrictedActions = routes.flatMap(([, path]) => {
    const action = /^\/api\/accounts\/fixture\/(login|disable|enable)$/.exec(path);
    return action ? [action[1]] : [];
  });
  const remoteActions = ACCOUNTS_REMOTE.routes.flatMap(route => route.startsWith('POST /api/accounts/:name/')
    ? [route.split('/').at(-1)] : []);
  assert.deepEqual(new Set([...restrictedActions, ...remoteActions]), new Set(ACCOUNT_ACTIONS));
  const accountRoute = / \/api\/(accounts(?:\/|$)|dispatch\/install$)/;
  const accountPaths = routes.map(([method, path]) =>
    `${method} ${path.replace(/^\/api\/accounts\/fixture\/(login|disable|enable)$/, '/api/accounts/:name/:action')}`);
  const registeredAccounts = new Set(APP_ROUTE_NAMES.filter(route => accountRoute.test(route)));
  assert.deepEqual(new Set([...accountPaths.filter(route => registeredAccounts.has(route)),
    ...ACCOUNTS_REMOTE.routes.filter(route => !route.endsWith('/rename'))]), registeredAccounts);
  assert.deepEqual(new Set(routes.flatMap(([method, path, , , error]) => error
    ? [`${method} ${path.startsWith('/internal/courses/') ? '/internal/courses/*' : path}`] : [])),
  new Set(Object.values(PLUGIN_LOCAL_ROUTES)));
  const matrix: Record<string, string | number>[] = [];
  for (const [method, path, localStatus, body, pluginError, group] of routes) {
    if (path === '/api/skills/plan') {
      assert.equal(skillsLocalOnly({ method, pathname: path, body: Buffer.from(body!) }), group !== 'ordinary');
    }
    const row: Record<string, string | number> = { 路由: `${method} ${path}` };
    for (const entry of [{ name: '本机专口', target: local, via: 'local', headers: {} }, ...transport(port, socket)]) {
      if (pluginError) {
        assert.deepEqual(await call(entry.target, method, path, entry.headers, body), { status: 403, body: { error: pluginError } }, `${entry.name} ${path} without token`);
      }
      const headers = { ...(path === '/api/pair' ? {} : headersFor(method, path, body)), ...entry.headers, ...(pluginError ? { 'x-heya-plugin-token': pluginToken } : {}) };
      const result = await call(entry.target, method, path, headers, body);
      assert.equal(JSON.stringify(result.body).includes(pluginToken), false);
      if (entry.target === local || (entry.target === port && entry.via === 'local' && pluginError) || group === 'ordinary') assert.equal(result.status, localStatus, `${entry.name} ${path}`);
      else assert.deepEqual(result, { status: 403, body: { error: pluginError ?? 'local-only' } }, `${entry.name} ${path}`);
      // Every entrance, the relay's included, says which API generation it speaks.
      if (path === '/api/status') assert.equal((result.body as { apiMajor?: unknown }).apiMajor, 1, `${entry.name} apiMajor`);
      row[entry.name] = result.status;
    }
    matrix.push(row);
  }
  assert.deepEqual(await call(socket, 'GET', '/api/review'), { status: 403, body: { error: 'local-only' } });
  assert.equal((await call(socket, 'POST', '/api/skills/plan', {}, '{}')).status, 401);
  console.table(matrix);
  const events = await stream(socket, '/api/events', headersFor('GET', '/api/events'));
  assert.equal(events.status, 200);
  store.setAppDeviceStatus(device, 'revoked');
  await events.done;
  assert.deepEqual(await call(socket, 'GET', '/api/status', headersFor('GET', '/api/status')), { status: 403, body: { error: 'revoked' } });
  for (const secret of [...issued, ...key.secrets, pluginToken]) assert.ok(![...logs, events.text].some(line => line.includes(secret)));
});

test('主口绑定失败不会打开专口，启动中关停不会泄漏监听', unix, async t => {
  const relaySocket = relaySocketPath(temporaryHome(t))!;
  const handler = async () => {};
  const occupying = createAppServer({ port: 0, handler });
  t.after(() => occupying.close());
  const port = await occupying.listen();
  const rejected = createAppServer({ port, relaySocket, handler });
  await assert.rejects(rejected.listen(), { code: 'EADDRINUSE' });
  await rejected.close();
  assert.equal(existsSync(relaySocket), false);

  const starting = createAppServer({ port: 0, relaySocket, handler });
  const started = starting.listen();
  await starting.close();
  assert.equal(existsSync(relaySocket), false);
  await assert.rejects(call(await started), { code: 'ECONNREFUSED' });
});
