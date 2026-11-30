import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppDigest, digestBoundary } from '../src/channels/app/digest.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { OwnerSessions } from '../src/channels/app/owner-sessions.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { readConfig } from '../src/config/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { until, deviceKey, stream, signedHeaders } from './app-helpers.ts';
import { fingerprint } from '../src/channels/app/auth.ts';

const SECRET = 'fake-digest-secret-a7b9';
const time = (at: string) => Date.parse(`2026-10-28T${at}+07:00`);
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-digest-')), root = join(home, '.heya', 'owner-sessions');
  mkdirSync(root, { recursive: true });
  const store = new Store(join(home, 'heya.db')), logs: string[] = [];
  store.setEventOutlets({ ownerUserId: 'owner' });
  let now = time('12:30:00'), connected = false, stopped = false, reads = 0;
  const config = { url: 'http://127.0.0.1/api/events', source: 'heya' as const, recipients: ['fake-recipient'], digest: ['18:30', '12:30'] };
  const reader = new OwnerSessions({ home, now: () => now, alive: () => true, remotes: ['mac-b'], exec: (_file, _args, callback) => {
    reads++; queueMicrotask(() => callback(new Error(SECRET), '')); return { kill() {} };
  } });
  const options = { store, config, timezone: 'Asia/Jakarta', now: () => now, reader, connected: () => connected, stopped: () => stopped, log: (line: string) => logs.push(line) };
  const make = () => new AppDigest(options);
  const requests: any[] = [];
  rememberSecret(SECRET);
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => { requests.push(JSON.parse(String(init.body))); return new Response(null, { status: 202 }); });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); assert.ok(!JSON.stringify([requests, logs]).includes(SECRET)); });
  const write = (sid: string, state: string) => { mkdirSync(join(root, sid), { recursive: true }); writeFileSync(join(root, sid, 'state'), `${state}\n${now}\nclaude\n42\nstart\n/private/heya\nBash\n${SECRET}\n`); };
  const task = store.createAgentTask({ title: `title ${SECRET}`, cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'work', time('00:00:00'));
  return { home, root, store, options, config, requests, logs, write, task, make, fetchMock, setNow: (at: string) => { now = time(at); }, connect: (value: boolean) => { connected = value; }, stop: () => { stopped = true; }, reads: () => reads };
}

test('digest: config optional, strict 1–4 unique 24-hour times with fixed errors', t => {
  const f = fixture(t);
  const load = (digest?: unknown) => {
    writeFileSync(join(f.home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] }, agent: { kind: 'claude', runtime: 'hc' },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' }, app: { port: 8787, notify: { ...f.config, digest } } }));
    return readConfig(f.home).app?.notify;
  };
  assert.equal(load()?.digest, undefined);
  for (const value of [['00:00'], ['23:59', '12:30'], ['00:00', '06:00', '12:00', '18:00']]) assert.deepEqual(load(value)?.digest, value);
  for (const value of [[], null, SECRET, ['24:00'], ['9:30'], ['12:60'], ['12:30', '12:30'], ['00:00', '01:00', '02:00', '03:00', '04:00'], [1], ['12:30\n']])
    assert.throws(() => load(value), (error: Error) => /^Invalid config: app.notify.digest /.test(error.message) && !error.message.includes(SECRET));
});

test('digest: slot intervals, report titles and counts, Mac deduplication, pending counts and durable once', async t => {
  const f = fixture(t), digest = f.make();
  f.store.reportAgentTask('midnight', [], f.task.id, 'done', 'answered', time('00:00:00'));
  for (let i = 0; i < 4; i++) f.store.reportAgentTask(`morning${i}`, [], f.task.id, 'done', 'answered', time('01:00:00') + i);
  f.store.reportAgentTask('error', [], f.task.id, 'failed', 'uncertain', time('01:01:00'), 'error');
  f.store.createApproval('call', 'Bash', {}, 'app', 60_000, time('12:30:00'));
  const question = f.store.createAgentQuestion({ callId: 'ask', logical: 'main', destination: 'owner', kind: 'ask', questions: [0, 1].map(() => ({ question: 'q', options: [], multiSelect: false })) }, 60_000, time('12:30:00'));
  f.store.answerAppQuestion(question.id, 0, { text: 'a' }, time('12:30:00'));
  f.write('waiting', 'waiting'); f.write('working', 'working');
  writeFileSync(join(f.root, 'done.log'), `${time('01:00:00')}\ta\tclaude\t${SECRET}\n${time('02:00:00')}\ta\tclaude\theya\n${time('03:00:00')}\tb\tcodex\ttiller\n`);
  f.setNow('12:29:59'); await digest.check(); assert.equal(f.requests.length, 0);
  f.setNow('12:30:00'); await Promise.all([digest.check(), digest.check()]); await digest.check(); await f.make().check(true);
  const reopened = new Store(join(f.home, 'heya.db'));
  try { await new AppDigest({ ...f.options, store: reopened }).check(true); } finally { reopened.close(); }
  assert.equal(f.requests.length, 1); const event = f.requests[0];
  assert.equal(event.event_type, 'heya.digest'); assert.equal(event.event_key, 'heya:digest:2026-10-28:12:30');
  assert.equal(event.message.headline, 'heya 摘要'); assert.equal(event.message.action.required, false); assert.equal(event.message.action.url, 'heya://highlights');
  assert.match(event.message.summary, /上午 heya 任务回报 4 件（title \*\*\*、title \*\*\*、title \*\*\*…）/);
  assert.match(event.message.summary, /Mac 会话做完 2 件（heya、tiller）/); assert.match(event.message.summary, /3 件等你，mac-b 没读到/);
  f.store.reportAgentTask('boundary', [], f.task.id, 'done', 'answered', time('12:30:00'));
  f.store.reportAgentTask('afternoon', [], f.task.id, 'done', 'answered', time('13:00:00'));
  f.setNow('18:30:00'); await digest.check();
  assert.equal(f.requests.length, 2); assert.match(f.requests[1].message.summary, /下午 heya 任务回报 1 件/);
  assert.doesNotMatch(f.requests[1].message.summary, /Mac 会话做完/);
});

for (const [at, expected] of [['12:59:59', 1], ['13:00:00', 0], ['13:30:00', 0]] as const)
  test(`digest: startup grace ${at}`, async t => {
    const f = fixture(t); f.setNow(at); await f.make().check(true); assert.equal(f.requests.length, expected);
    await f.make().check(); assert.equal(f.requests.length, expected); assert.equal(f.store.claimAppDigest('2026-10-28', '12:30'), false);
  });

for (const mode of ['empty', 'connected', 'stopped', 'failed-send'] as const) test(`digest: ${mode}`, async t => {
  const f = fixture(t);
  if (mode === 'empty') f.options.reader = new OwnerSessions({ home: f.home, now: f.options.now });
  if (mode === 'connected') f.connect(true);
  if (mode === 'stopped') f.stop();
  if (mode === 'failed-send') f.fetchMock.mock.mockImplementation(async () => { throw new Error(SECRET); });
  await f.make().check();
  if (mode === 'failed-send') { await until(() => f.logs.length === 1); assert.deepEqual(f.logs, ['app: notify failed']); }
  else assert.equal(f.requests.length, 0);
  if (mode !== 'stopped') assert.equal(f.store.claimAppDigest('2026-10-28', '12:30'), false);
  if (mode === 'connected') assert.equal(f.reads(), 0);
});

test('digest: local calendar boundaries include timezone offset and DST', () => {
  assert.equal(digestBoundary('2026-10-28', '00:00', 'Asia/Jakarta'), time('00:00:00'));
  assert.equal(digestBoundary('2026-03-08', '00:00', 'America/New_York'), Date.parse('2026-03-08T05:00:00Z'));
  assert.equal(digestBoundary('2026-03-08', '12:30', 'America/New_York'), Date.parse('2026-03-08T16:30:00Z'));
});

test('digest: App starts its own timer and stops it; real loopback NotifyHub payload', async t => {
  const f = fixture(t); t.mock.restoreAll();
  const received: any[] = [];
  const server = createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; received.push(JSON.parse(body)); res.end(); });
  t.after(async () => { server.closeAllConnections(); if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const channel = new AppChannel({ store: f.store, config: { port: 0, notify: { ...f.config, url: `http://127.0.0.1:${address.port}/api/events` } },
    timezone: 'Asia/Jakarta', now: f.options.now, startedAt: time('00:00:00'), ownerSessions: { home: f.home, remotes: ['mac-b'], exec: (_file, _args, callback) => {
      queueMicrotask(() => callback(new Error(SECRET), '')); return { kill() {} };
    } } });
  t.after(() => channel.close());
  await channel.start(); await until(() => received.length === 1);
  assert.equal(received[0].message.action.url, 'heya://highlights'); assert.ok(!JSON.stringify(received).includes(SECRET));
  const key = deviceKey(), device = 'd'.repeat(22);
  f.store.createAppPairing(appCodeHash('digest-code'), time('19:00:00'), f.options.now());
  f.store.claimAppPairing(appCodeHash('digest-code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, f.options.now());
  f.store.setAppDeviceStatus(device, 'active');
  // Advance past the startup request guard before opening the real SSE stream.
  f.setNow('18:30:00');
  const open = await stream(channel.port!, '/api/events', signedHeaders(key, 'GET', '/api/events', { device, timestamp: f.options.now() }), { paused: true });
  t.after(() => open.close()); assert.equal(open.status, 200);
  const digest = (channel as unknown as { digest: AppDigest }).digest;
  await digest.check();
  assert.equal(received.length, 1);
  assert.equal(f.store.claimAppDigest('2026-10-28', '18:30'), false);
  channel.stop();
  assert.equal((channel as unknown as { timers: unknown[] }).timers.length, 0);
});
