import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COURSE_BYTES_MAX, coursesRoute } from '../src/channels/app/courses-routes.ts';
import { newKeys, writeCloudIdentity } from '../src/cloud/identity.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';

// json/error record parsed bodies; raw (the 2xx byte path) records the exact bytes too.
function fakeResponse(done: (status: number, body: unknown, bytes?: Buffer, headers?: Record<string, unknown>) => void): AppResponse {
  let status = 0, headers: Record<string, unknown> = {};
  const raw = { headersSent: false, writableEnded: false, destroyed: false,
    writeHead(s: number, h: Record<string, unknown>) { status = s; headers = h; },
    end(b: Buffer) { done(status, JSON.parse(b.toString('utf8')), b, headers); } };
  return { raw, json: (s: number, b: unknown, h?: Record<string, string>) => done(s, b, undefined, h), error: (s: number, e: string) => done(s, { error: e }) } as unknown as AppResponse;
}

test('courses token, identity, strict paths and ordered signed failover without sockets', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-courses-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const cloudPath = join(home, 'cloud.json'), secret = 'fake-plugin-course-secret';
  let calls: string[] = [], mode = 503;
  const route = coursesRoute({ cloudPath, authenticate: token => token === secret ? 'english' : undefined,
    fetcher: async (url, init) => {
      calls.push(String(url)); assert.ok(new Headers(init?.headers).get('x-heya-signature'));
      assert.equal(new Headers(init?.headers).get('x-heya-plugin-token'), null);
      if (String(url).startsWith('https://first')) {
        if (!mode) throw new Error('offline');
        return Response.json({ error: 'fixed' }, { status: mode });
      }
      return Response.json({ version: 1, courses: [] }, { status: 200 });
    } });
  async function run(token: string = secret, path = 'index.json', extra = {}) {
    let status = 0, body: unknown;
    const request = { method: 'GET', pathname: '/internal/courses/' + path, path: '/internal/courses/' + path, query: new URLSearchParams(), body: Buffer.alloc(0), via: 'local', remoteAddress: '127.0.0.1', headers: { 'x-heya-plugin-token': token }, ...extra } as AppRequest;
    await route(request, fakeResponse((s, b) => { status = s; body = b; }), new AbortController().signal);
    assert.ok(!JSON.stringify(body).includes(secret)); return { status, body };
  }
  assert.equal((await run('wrong')).status, 403); assert.equal((await run()).status, 401); assert.deepEqual(calls, []);
  const identity = { account: 'u_' + 'a'.repeat(22), device: 'd_' + 'b'.repeat(22), ...newKeys(), nodes: [
    { id: 'cn', api: 'https://first.invalid', ws: 'wss://first.invalid' }, { id: 'intl', api: 'https://second.invalid', ws: 'wss://second.invalid' }] };
  writeCloudIdentity(cloudPath, identity);
  for (const failure of [503, 0]) {
    mode = failure; calls = []; assert.equal((await run()).status, 200); assert.equal(calls.length, 2);
  }
  for (const failure of [400, 401, 403, 404, 429]) {
    mode = failure; calls = []; assert.deepEqual(await run(), { status: failure, body: { error: 'fixed' } }); assert.equal(calls.length, 1);
  }
  for (const path of ['../index.json', '%2e%2e/index.json', 'ab/%2f.json', 'ab/a.json', 'index.json?x']) assert.equal((await run(secret, path)).status, 400);
  assert.equal((await run(secret, 'index.json', { via: 'relay' })).status, 403);
  assert.equal((await run(secret, 'index.json', { via: 'proxy', headers: { 'x-heya-plugin-token': secret, forwarded: '' } })).status, 403);
  writeCloudIdentity(cloudPath, { ...identity, revoked: true }); assert.equal((await run()).status, 401);
});

function setup(t: { after: (f: () => void) => void }, fetcher: typeof fetch, nodeMs?: number) {
  const home = mkdtempSync(join(tmpdir(), 'heya-courses-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const cloudPath = join(home, 'cloud.json'), secret = 'fake-plugin-course-secret';
  writeCloudIdentity(cloudPath, { account: 'u_' + 'a'.repeat(22), device: 'd_' + 'b'.repeat(22), ...newKeys(), nodes: [
    { id: 'cn', api: 'https://first.invalid', ws: 'wss://first.invalid' }, { id: 'intl', api: 'https://second.invalid', ws: 'wss://second.invalid' }] });
  const route = coursesRoute({ cloudPath, authenticate: token => token === secret ? 'english' : undefined, fetcher, nodeMs });
  return (path = 'xingrong/xingrong-01.json') => new Promise<{ status: number; body: unknown; bytes?: Buffer; headers?: Record<string, unknown> }>(resolve => {
    const request = { method: 'GET', pathname: '/internal/courses/' + path, path: '/internal/courses/' + path, query: new URLSearchParams(), body: Buffer.alloc(0), via: 'local', remoteAddress: '127.0.0.1', headers: { 'x-heya-plugin-token': secret } } as AppRequest;
    void route(request, fakeResponse((status, body, bytes, headers) => resolve({ status, body, bytes, headers })), new AbortController().signal);
  });
}

test('course files pass through byte for byte, so size and sha256 still match index.json', async t => {
  const served = Buffer.from('{\n  "format": "course-pack/1",\n  "title": "第1课",\n  "n": 1\n}\n', 'utf8');
  const run = setup(t, async () => new Response(served, { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const got = await run();
  assert.equal(got.status, 200);
  assert.ok(got.bytes && got.bytes.equals(served));
  assert.equal(got.headers?.['Content-Length'], served.length);
});

test('a stuck first node gives way to the second within the plugin\'s 8 s wait', async t => {
  const calls: string[] = [];
  const run = setup(t, async (url, init) => {
    calls.push(String(url).startsWith('https://first') ? 'first' : 'second');
    if (String(url).startsWith('https://first')) return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return Response.json({ version: 1, courses: [] });
  }, 50);
  const got = await run('index.json');
  assert.equal(got.status, 200); assert.deepEqual(calls, ['first', 'second']);
});

test('an oversized answer is refused, and a 429 keeps its Retry-After', async t => {
  const big = setup(t, async () => new Response(Buffer.alloc(COURSE_BYTES_MAX + 1, 32), { status: 200 }));
  assert.deepEqual((await big()).body, { error: 'courses-unavailable' });
  const limited = setup(t, async () => Response.json({ error: 'rate-limited' }, { status: 429, headers: { 'Retry-After': '120' } }));
  const got = await limited();
  assert.equal(got.status, 429); assert.deepEqual(got.body, { error: 'rate-limited' }); assert.equal(got.headers?.['Retry-After'], '120');
});
