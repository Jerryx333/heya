import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { connect, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createAppServer, type AppHandler, type AppRequest, type AppServerOptions } from '../src/channels/app/http.ts';
import { SseHub } from '../src/channels/app/sse.ts';
import { readConfig } from '../src/config/index.ts';
import { join } from 'node:path';

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail('condition not met in time');
    await delay(5);
  }
}

// The routes these tests log by name.
const ROUTES = ['POST /json', 'GET /other', 'POST /upload', 'POST /slow', 'POST /api/messages', 'GET /silent', 'GET /wait', 'GET /refused', 'GET /odd'];
async function start(t: TestContext, handler: AppHandler, options: Partial<AppServerOptions> = {}) {
  const logs: string[] = [];
  const server = createAppServer({ port: 0, handler, log: line => logs.push(line), routes: ROUTES, ...options });
  const port = await server.listen();
  t.after(() => server.close());
  return { server, port, logs };
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };
function send(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer | Buffer[] } = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path ?? '/', headers: options.headers, agent: false }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    // Several parts go out with chunked transfer encoding.
    if (Array.isArray(options.body)) { for (const part of options.body) req.write(part); req.end(); }
    else req.end(options.body);
  });
}

// A raw connection that collects everything the server sends.
function raw(port: number, text?: string) {
  const socket: Socket = connect(port, '127.0.0.1', () => { if (text !== undefined) socket.write(text); });
  const state = { socket, received: '', closed: once(socket, 'close') };
  socket.setEncoding('utf8');
  socket.on('data', chunk => { state.received += chunk; });
  socket.on('error', () => {});
  return state;
}

test('app http: the handler gets method, path, query, headers and body; json and error replies', async t => {
  const seen: AppRequest[] = [];
  const { port, logs } = await start(t, async (request, response) => {
    seen.push(request);
    if (request.pathname === '/json') response.json(201, { ok: true, text: '中文' });
    else response.error(503, 'starting', 7);
  });
  const reply = await send(port, { method: 'POST', path: '/json?before=12&limit=5', headers: { 'content-type': 'application/json', 'x-heya-nonce': 'nonce-for-the-log-check' }, body: '{"a":1}' });
  assert.equal(reply.status, 201);
  assert.equal(reply.headers['content-type'], 'application/json');
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(reply.body), { ok: true, text: '中文' });
  const request = seen[0]!;
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/json?before=12&limit=5');
  assert.equal(request.pathname, '/json');
  assert.equal(request.query.get('before'), '12');
  assert.equal(request.query.get('limit'), '5');
  assert.equal(request.headers['x-heya-nonce'], 'nonce-for-the-log-check');
  assert.equal(request.body.toString('utf8'), '{"a":1}');
  const error = await send(port, { path: '/other' });
  assert.equal(error.status, 503);
  assert.equal(error.headers['retry-after'], '7');
  assert.equal(error.body, '{"error":"starting"}');
  assert.equal(seen[1]!.body.length, 0);
  assert.equal(seen[1]!.query.size, 0);
  await until(() => logs.length === 2);
  assert.deepEqual(logs, ['app http: POST /json 201', 'app http: GET /other 503']);
});

test('app http: bodies over the limit get 413 without reaching the handler', async t => {
  let calls = 0;
  const { port, logs } = await start(t, async (request, response) => { calls++; response.json(200, { size: request.body.length }); }, { bodyLimit: 1024 });
  const exact = await send(port, { method: 'POST', body: Buffer.alloc(1024, 97) });
  assert.equal(exact.status, 200);
  assert.deepEqual(JSON.parse(exact.body), { size: 1024 });
  for (const body of [Buffer.alloc(1025, 97), [Buffer.alloc(1000, 97), Buffer.alloc(1000, 98)], Buffer.alloc(300 * 1024, 99)]) {
    const reply = await send(port, { method: 'POST', path: '/upload', body });
    assert.equal(reply.status, 413);
    assert.equal(reply.body, '{"error":"too-large"}');
  }
  // A declared length far over the limit is refused before any body arrives.
  const declared = raw(port, 'POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: 104857600\r\n\r\n');
  await declared.closed;
  assert.match(declared.received, /^HTTP\/1\.1 413 /);
  assert.ok(declared.received.endsWith('{"error":"too-large"}'));
  assert.equal(calls, 1);
  await until(() => logs.length === 5);
  assert.deepEqual(logs.slice(1), Array(4).fill('app http: POST /upload 413'));
});

test('app http: connections that do not finish their headers in time are closed', { timeout: 20_000 }, async t => {
  let calls = 0;
  const { port, logs } = await start(t, async (_, response) => { calls++; response.json(200, {}); }, { headersTimeoutMs: 200, maxConnections: 2 });
  const started = Date.now();
  // One sends half a request, one never sends a byte; together they take every slot.
  const partial = raw(port, 'GET / HTTP/1.1\r\nHost: localhost\r\n');
  const silent = raw(port);
  await Promise.all([partial.closed, silent.closed]);
  assert.ok(Date.now() - started >= 150);
  // Node answers 408 and closes.
  assert.equal(partial.received, 'HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n');
  assert.equal(silent.received, partial.received);
  assert.equal(calls, 0);
  assert.deepEqual(logs, []);
  // Their slots are released.
  await until(async () => (await send(port)).status === 200);
});

test('app http: a body that does not arrive in time closes the connection', { timeout: 20_000 }, async t => {
  let calls = 0;
  const { port, logs } = await start(t, async (_, response) => { calls++; response.json(200, {}); }, { bodyTimeoutMs: 200 });
  const slow = raw(port, 'POST /slow?token=abc HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\nonly-part');
  await slow.closed;
  assert.equal(slow.received, '');
  assert.equal(calls, 0);
  await until(() => logs.length === 1);
  assert.deepEqual(logs, ['app http: POST /slow timeout']);
});

test('app http: when all connections are taken a new one gets 503 busy', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started = 0;
  const { port, logs } = await start(t, async (request, response) => {
    started++;
    if (request.pathname === '/hold') await gate;
    response.json(200, { path: request.pathname });
  }, { maxConnections: 2 });
  const held = [send(port, { path: '/hold' }), send(port, { path: '/hold' })];
  await until(() => started === 2);
  for (let i = 0; i < 3; i++) {
    const busy = await send(port, { path: '/extra' });
    assert.equal(busy.status, 503);
    assert.equal(busy.body, '{"error":"busy"}');
    assert.equal(busy.headers['content-type'], 'application/json');
  }
  // A connection that never sends a request is turned away as well.
  const idle = raw(port);
  await idle.closed;
  assert.match(idle.received, /^HTTP\/1\.1 503 [^]*\r\n\r\n\{"error":"busy"\}$/);
  assert.equal(started, 2);
  release();
  for (const reply of await Promise.all(held)) assert.equal(reply.status, 200);
  // The slots come back once those connections have closed.
  await until(async () => (await send(port, { path: '/after' })).status === 200);
  // Throttled to one line a second.
  const busyLines = logs.filter(line => line.startsWith('app http: connection limit reached, 503'));
  assert.ok(busyLines.length >= 1 && busyLines.length <= 4);
  assert.equal(busyLines[0], 'app http: connection limit reached, 503');
});

test('app http: a throwing handler yields 500 internal and a log line without details', async t => {
  const secret = 'fake-secret-5f0c9a';
  const handler: AppHandler = async request => {
    if (request.pathname === '/silent') return;
    throw new Error(`database exploded near ${secret}`);
  };
  const consoleCalls = ['log', 'error', 'warn', 'info'].map(name => t.mock.method(console, name as 'log'));
  const { port, logs } = await start(t, handler);
  const headers = { 'x-heya-signature': 'MEUCIQDsignature-value', 'x-heya-nonce': 'nonce-value-0123456789', 'x-heya-device': 'device-id-value-012345' };
  const reply = await send(port, { method: 'POST', path: '/api/messages?token=query-secret', headers, body: `{"text":"${secret}"}` });
  assert.equal(reply.status, 500);
  assert.equal(reply.body, '{"error":"internal"}');
  // A handler that returns without answering is a bug too.
  const silent = await send(port, { path: '/silent' });
  assert.equal(silent.status, 500);
  assert.equal(silent.body, '{"error":"internal"}');
  await until(() => logs.length === 3);
  assert.deepEqual(logs, ['app http: POST /api/messages 500 cause=Error', 'app http: POST /api/messages 500', 'app http: GET /silent 500']);
  const output = [...logs, reply.body, JSON.stringify(reply.headers)].join('\n');
  for (const value of [secret, 'database', 'query-secret', 'token', ...Object.values(headers)]) assert.equal(output.includes(value), false, value);
  for (const spy of consoleCalls) assert.equal(spy.mock.callCount(), 0);
});

test('app http: a request outside the routes is logged as unknown route, never by its path', async t => {
  const secret = 'sk-FAKE-path-secret-7c41e0';
  const { port, logs } = await start(t, async (_, response) => { response.error(404, 'not-found'); });
  for (const [method, path] of [['GET', `/api/${secret}`], ['POST', `/${secret}?x=1`], ['GET', `/api/%0a${secret}`], ['POST', '/other'], ['GET', '/json']]) {
    assert.equal((await send(port, { method, path })).status, 404, `${method} ${path}`);
  }
  await until(() => logs.length === 5);
  assert.deepEqual(logs, Array(5).fill('app http: unknown route 404'));
  // Without routes nothing is logged by name.
  const bare = await start(t, async (_, response) => { response.json(200, {}); }, { routes: undefined });
  assert.equal((await send(bare.port, { method: 'POST', path: '/json' })).status, 200);
  await until(() => bare.logs.length === 1);
  assert.deepEqual(bare.logs, ['app http: unknown route 200']);
  assert.equal([...logs, ...bare.logs].some(line => line.includes(secret)), false);
});

test('app http: an unknown route names its first two segments only when a served route has that prefix', async t => {
  const routes = ['GET /api/computer/status', 'POST /api/computer/undo'];
  const { port, logs } = await start(t, async (_, response) => { response.error(404, 'not-found'); }, { routes });
  const secret = 'fake-lowercase-path-secret';
  for (const [method, path] of [['POST', '/api/computer/triage/mirror'], ['GET', `/api/computer/${secret}?q=${secret}`],
    ['PROPFIND', '/api/computer/x'], ['GET', `/api/${secret}/x`], ['GET', `/${secret}/computer/x`], ['GET', '/api/computer']]) {
    assert.equal((await send(port, { method, path })).status, 404, `${method} ${path}`);
  }
  await until(() => logs.length === 6);
  assert.deepEqual(logs, ['app http: unknown route 404 POST /api/computer/*', 'app http: unknown route 404 GET /api/computer/*',
    'app http: unknown route 404 * /api/computer/*', 'app http: unknown route 404', 'app http: unknown route 404', 'app http: unknown route 404']);
  assert.equal(logs.some(line => line.includes(secret) || line.includes('PROPFIND')), false);
});

test('app http: task and memory routes log fixed patterns without IDs or queries', async t => {
  const routes = ['GET /api/tasks/:id', 'POST /api/tasks/:id/messages', 'POST /api/tasks/:id/stop', 'POST /api/tasks/:id/close',
    'PATCH /api/memory/:id', 'DELETE /api/memory/:id', 'POST /api/memory/:id/restore', 'GET /api/memory', 'GET /api/terminal'];
  const { port, logs } = await start(t, async (_, response) => { response.json(200, {}); }, { routes });
  const id = '1234567890123456', secret = 'fake-query-secret-73cd';
  const expected: string[] = [];
  for (const route of routes) {
    const [method, pattern] = route.split(' ');
    assert.equal((await send(port, { method, path: `${pattern.replace(':id', id)}?token=${secret}` })).status, 200);
    expected.push(`app http: ${route} 200`);
  }
  for (const id of ['0', '01', '-1', 'abc', '12345678901234567']) {
    assert.equal((await send(port, { path: `/api/tasks/${id}?token=${secret}` })).status, 200);
    expected.push('app http: unknown route 200 GET /api/tasks/*');
  }
  // Memory uses the router's unbounded positive-integer regex.
  assert.equal((await send(port, { method: 'PATCH', path: '/api/memory/12345678901234567' })).status, 200);
  expected.push('app http: PATCH /api/memory/:id 200');
  assert.equal((await send(port, { method: 'DELETE', path: '/api/memory/01' })).status, 200);
  expected.push('app http: unknown route 200 DELETE /api/memory/*');
  await until(() => logs.length === expected.length);
  assert.deepEqual(logs, expected);
  for (const value of [id, secret, '?token=']) assert.equal(logs.some(line => line.includes(value)), false, value);
});

test('app http: close() ends hanging requests and SSE streams', async t => {
  const hub = new SseHub({ heartbeatMs: 60_000 });
  let waiting = 0;
  const aborted: boolean[] = [];
  const server = createAppServer({
    port: 0,
    handler: async (request, response, signal) => {
      if (request.pathname === '/events') {
        hub.open('dev', response.raw);
        hub.broadcast({ event: 'hello', data: {} });
        return;
      }
      waiting++;
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      aborted.push(signal.aborted);
    },
  });
  const port = await server.listen();
  t.after(() => server.close());
  const stream = await new Promise<IncomingMessage>((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port, path: '/events', agent: false }, resolve).on('error', reject).end();
  });
  assert.equal(stream.headers['content-type'], 'text/event-stream');
  // The client sees the stream cut off: an 'aborted' error, then close.
  const streamClosed = new Promise<void>(resolve => stream.once('close', () => resolve()));
  stream.on('error', () => {});
  stream.resume();
  const hanging = raw(port, 'GET /wait HTTP/1.1\r\nHost: localhost\r\n\r\n');
  await until(() => waiting === 1 && hub.size() === 1);
  await server.close();
  await Promise.all([streamClosed, hanging.closed]);
  assert.equal(hub.size(), 0);
  assert.deepEqual(aborted, [true]);
  await assert.rejects(send(port), { code: 'ECONNREFUSED' });
});

test('app http: a client disconnect aborts the handler signal', async t => {
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  let aborted = false, finished = false;
  const { port, logs } = await start(t, async (_, response, signal) => {
    started();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    aborted = signal.aborted;
    // Answering a client that is gone is a no-op.
    response.json(200, {});
    finished = true;
  });
  const client = raw(port, 'GET /wait?x=1 HTTP/1.1\r\nHost: localhost\r\n\r\n');
  await running;
  client.socket.destroy();
  await until(() => finished);
  assert.equal(aborted, true);
  await until(() => logs.length === 1);
  assert.deepEqual(logs, ['app http: GET /wait closed']);
  // A request that was answered normally keeps its signal.
  let after: boolean | undefined;
  const normal = await start(t, async (_, response, signal) => {
    response.json(200, {});
    await delay(20);
    after = signal.aborted;
  });
  assert.equal((await send(normal.port)).status, 200);
  await until(() => after !== undefined);
  assert.equal(after, false);
});

test('app http: every request that ends is noted with its logged name, status and time; a watcher that throws changes nothing', async t => {
  const noted: [string, number, number][] = [];
  const { port } = await start(t, async (_request, response) => { response.json(200, {}); },
    { onRequest: (route, status, ms) => { noted.push([route, status, ms]); throw new Error('watcher'); } });
  assert.equal((await send(port, { path: '/other' })).status, 200);
  assert.equal((await send(port, { path: '/made-up?x=1' })).status, 200);
  await until(() => noted.length === 2);
  assert.deepEqual(noted.map(([route, status]) => [route, status]), [['GET /other', 200], [noted[1][0], 200]]);
  assert.doesNotMatch(noted[1][0], /made-up/);
  assert.ok(noted.every(([, , ms]) => ms >= 0 && ms < 5_000));
});

test('app http: a 503 from the handler, from an upload refused before its body, and at the connection limit are each noted once', async t => {
  const noted: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = 0;
  const { port } = await start(t, async (request, response) => {
    if (request.pathname === '/wait') { held++; await gate; response.json(200, {}); } else response.error(503, 'busy');
  }, { maxConnections: 2, onRequest: (route, status) => noted.push(`${route} ${status}`), routes: [...ROUTES, 'POST /api/attachments'],
    receiveUpload: async () => { throw new Error('not read'); }, precheckUpload: () => ({ status: 503, error: 'busy' }) });
  assert.equal((await send(port, { path: '/other' })).status, 503);
  assert.equal((await send(port, { method: 'POST', path: '/api/attachments', body: 'x' })).status, 503);
  await until(() => noted.length === 2);
  assert.deepEqual(noted, ['GET /other 503', 'POST /api/attachments 503']);
  const waiting = [send(port, { path: '/wait' }), send(port, { path: '/wait' })];
  await until(() => held === 2);
  assert.equal((await send(port, { path: '/other' })).status, 503);
  await until(() => noted.length === 3);
  assert.equal(noted[2], 'connection limit 503');
  release(); await Promise.all(waiting);
  await until(() => noted.length === 5);
  assert.deepEqual(noted.slice(3), ['GET /wait 200', 'GET /wait 200']);
});

test('500 logs SQLite cause only with errcode and never ordinary error secrets', async t => {
  const secret = 'fake-secret-do-not-log';
  for (const sqlite of [false, true]) {
    const { port, logs } = await start(t, async () => {
      throw sqlite ? Object.assign(new Error('missing column\n' + 'x'.repeat(140)), { errcode: 1 }) : new Error(secret);
    });
    const response = await send(port, { path: '/other' });
    assert.equal(response.status, 500);
    await until(() => logs.some(line => line.includes('cause=')));
    const cause = logs.find(line => line.includes('cause='));
    assert.equal(cause, sqlite ? `app http: GET /other 500 cause=Error errcode=1 ${('missing column\n' + 'x'.repeat(140)).slice(0, 120).replace(/\n/g, ' ')}` : 'app http: GET /other 500 cause=Error');
    assert.ok(!logs.join('\n').includes(secret));
  }
});


// a 500 names where in src/ it was thrown (file and line), still never the message,
// the arguments or a secret.
test('500 logs where in src/ the error was thrown, without its message, arguments or secrets', async t => {
  const secret = 'fake-secret-where-7c1e';
  const { port, logs } = await start(t, async () => { readConfig(join('/nonexistent', secret)); });
  assert.equal((await send(port, { path: '/other' })).status, 500);
  await until(() => logs.some(line => line.includes('cause=')));
  const line = logs.find(entry => entry.includes('cause='))!;
  assert.match(line, /^app http: GET \/other 500 cause=Error at src\/config\/index\.ts:\d+$/);
  const all = logs.join('\n');
  for (const value of [secret, 'nonexistent', 'Cannot read', 'config.json', process.env.HOME ?? '/Users/']) assert.equal(all.includes(value), false, value);
});

test('upload failures log SQLite cause and unknown routes never log the supplied path', async t => {
  const { port, logs } = await start(t, async () => { throw new TypeError('fake-private-message'); }, {
    routes: ['POST /api/attachments'],
    receiveUpload: async () => { throw Object.assign(new Error('no such table: attachments'), { errcode: 1 }); },
  });
  assert.equal((await send(port, { method: 'POST', path: '/api/attachments', body: 'fake-upload-secret' })).status, 500);
  assert.equal((await send(port, { path: '/fake-private-path?fake-query-secret' })).status, 500);
  await until(() => logs.filter(line => line.includes('cause=')).length === 2);
  assert.ok(logs.includes('app http: POST /api/attachments 500 cause=Error errcode=1 no such table: attachments'));
  assert.ok(logs.includes('app http: unknown route 500 cause=TypeError'));
  assert.ok(!logs.join('\n').includes('fake-'));
});

test('app http: a 400 logs the code that refused it, only when it is one of heya\'s fixed codes', async t => {
  const { port, logs } = await start(t, async (request, response) => {
    if (request.pathname === '/refused') response.error(400, 'seat-disabled');
    else response.error(400, 'Not a code: sk-FAKE-400');
  });
  assert.equal((await send(port, { path: '/refused' })).status, 400);
  assert.equal((await send(port, { path: '/odd' })).status, 400);
  await until(() => logs.length === 2);
  assert.deepEqual(logs, ['app http: GET /refused 400 seat-disabled', 'app http: GET /odd 400']);
});
