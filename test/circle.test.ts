import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSignal } from '../src/channels/app/signal.ts';
import { CircleClient, CircleError, type CircleView } from '../src/cloud/circle.ts';
import { newKeys, writeCloudIdentity } from '../src/cloud/identity.ts';
import { CirclePrefs } from '../src/channels/app/circle-routes.ts';
import { startCircleWatch } from '../src/channels/app/circle-watch.ts';

function home(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'heya-circle-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
const signal = { active: 0 as 0 | 1, day: 20261111, today: 13, streak: 5 };
const empty = { me: null, peers: [] };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function identity(path: string, revoked = false) {
  const keys = newKeys();
  writeCloudIdentity(join(path, 'cloud.json'), { ...keys, account: 'u_' + 'a'.repeat(22), device: 'd_' + 'b'.repeat(22), revoked,
    nodes: [{ id: 'first', api: 'https://first.invalid', ws: 'wss://first.invalid' }, { id: 'second', api: 'https://second.invalid', ws: 'wss://second.invalid' }] });
  return keys;
}
test('signal accepts exactly the four bounded integers and real calendar dates', () => {
  assert.deepEqual(parseSignal('active=0; day=20261111; today=13; streak=5'), signal);
  assert.equal(parseSignal('streak=0;today=100000;day=20240229;active=1')?.day, 20240229);
  for (const bad of [undefined, '', 'active=1', 'active=1;day=20261111;today=0;streak=0;foo=1',
    'active=1;day=20261111;today=0;streak=0;active=1', 'active=2;day=20261111;today=0;streak=0',
    ...['-1', '1.2', 'NaN', 'Infinity', '1e2', '100001', '9007199254740993'].map(v => `active=1;day=20261111;today=${v};streak=0`),
    'active=1;day=20261111;today=0;streak=100001', 'active=1;day=20261111;today=0;streak=-1',
    ...['20260229', '20261301', '20260431', '20260001', '20261100', '2026111', '0', '100000000'].map(v => `active=1;day=${v};today=0;streak=0`),
    'active=1;day=20261111;today=0;streak=0;', 'Active=1;day=20261111;today=0;streak=0']) assert.equal(parseSignal(bad), null, String(bad));
});

test('activity coalesces latest values, starts immediately, retries and persists increasing seq', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-11-11T00:00:00Z') });
  const path = home(t), keys = identity(path), bodies: any[] = [];
  let fail = false;
  const fetcher: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init!.body)));
    return new Response(null, { status: fail ? 503 : 204 });
  };
  const client = new CircleClient(path, fetcher); t.after(() => client.stop());
  client.report('notes', { ...signal, content: 'private course' } as typeof signal); await flush();
  assert.equal(bodies.length, 1); assert.equal(bodies[0].active, false); // the cloud wants a boolean
  client.report('notes', { ...signal, today: 14 }); client.report('notes', { ...signal, today: 15 }); await flush();
  assert.equal(bodies.length, 1);
  t.mock.timers.tick(19999); await flush(); assert.equal(bodies.length, 1);
  t.mock.timers.tick(1); await flush(); assert.equal(bodies.at(-1).today, 15);
  client.report('notes', { ...signal, active: 1 }); await flush(); assert.equal(bodies.length, 3); assert.equal(bodies[2].active, true);
  fail = true;
  client.report('notes', { ...signal, active: 1, today: 16 });
  t.mock.timers.tick(20000); await flush();
  const failedSeq = bodies.at(-1).seq;
  client.report('notes', { ...signal, active: 1, today: 17 }); fail = false;
  t.mock.timers.tick(20000); await flush();
  assert.equal(bodies.at(-1).today, 17); assert.ok(bodies.at(-1).seq > failedSeq);
  client.stop();
  const restarted = new CircleClient(path, fetcher); t.after(() => restarted.stop());
  const last = bodies.at(-1).seq;
  restarted.report('notes', signal); await flush(); assert.equal(bodies.at(-1).seq, last + 1);
  assert.equal(JSON.parse(readFileSync(join(path, 'circle.json'), 'utf8')).seq, last + 1);
  for (const body of bodies) assert.deepEqual(Object.keys(body).sort(), ['active', 'app', 'day', 'seq', 'streak', 'today']);
  const output = JSON.stringify(bodies);
  for (const secret of [keys.deviceKey, keys.hostKey, 'private course']) assert.ok(!output.includes(secret));
});

test('no identity or revoked identity skips activity and views; profiles reject; view cache and node failover', async t => {
  const path = home(t), urls: string[] = [];
  let at = 0, profileError = false;
  const fetcher: typeof fetch = async (url, init) => {
    urls.push(String(url));
    if (String(url).startsWith('https://first')) throw new Error('offline');
    if (init?.method === 'POST') return Response.json({ error: 'bad-name' }, { status: profileError ? 422 : 200 });
    return Response.json(empty);
  };
  const client = new CircleClient(path, fetcher, () => at); t.after(() => client.stop());
  client.report('notes', signal); assert.deepEqual(await client.view('notes', true), empty);
  assert.equal(existsSync(join(path, 'circle.json')), false); assert.equal(urls.length, 0);
  await assert.rejects(client.setProfile({ name: 'A' }), (e: unknown) => e instanceof CircleError && e.status === 409);
  identity(path, true); client.report('notes', signal); assert.deepEqual(await client.view('notes', false), empty); assert.equal(urls.length, 0);
  identity(path);
  await client.view('notes', false); assert.equal(urls.length, 2); assert.match(urls[1], /here=0$/);
  at = 29999; await client.view('notes', false); assert.equal(urls.length, 2);
  await client.view('notes', true); await client.view('notes', true); assert.equal(urls.length, 6); assert.match(urls.at(-1)!, /here=1$/);
  at = 30000; await client.view('notes', false); assert.equal(urls.length, 8);
  profileError = true;
  await assert.rejects(client.setProfile({ name: 'A' }), (e: unknown) => e instanceof CircleError && e.status === 422 && (e.body as any).error === 'bad-name');
});

test('watch baselines on every start, persists once per local day, and ignores disabled transitions', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const path = home(t), notices: string[] = [], prefs = new CirclePrefs(path);
  let active = true, date = new Date(2026, 10, 11, 23, 59);
  const deps = { home: path, apps: () => ['notes'], appTitle: () => '写笔记', prefs: () => prefs.get(), now: () => date,
    circle: { view: async (_app: string, here: boolean): Promise<CircleView> => { assert.equal(here, false); return { me: null, peers: [{ key: 'peer', name: '小王', online: true, active, today: 2, streak: 1 }] }; } },
    notify: async (title: string, body: string) => {
      assert.equal(title, '写笔记'); assert.ok(readFileSync(join(path, 'circle-notified.json'), 'utf8').includes('notes/peer'));
      notices.push(body);
    } };
  let stop = startCircleWatch(deps); t.after(() => stop()); await flush(); assert.equal(notices.length, 0);
  const tick = async (value: boolean) => { active = value; t.mock.timers.tick(60000); await flush(); };
  await tick(false); await tick(true); assert.deepEqual(notices, ['小王 开始写笔记了']);
  await tick(false); await tick(true); assert.equal(notices.length, 1);
  stop(); stop = startCircleWatch(deps); await flush(); assert.equal(notices.length, 1);
  await tick(false); await tick(true); assert.equal(notices.length, 1);
  date = new Date(2026, 10, 12, 0, 1); await tick(false); await tick(true); assert.equal(notices.length, 2);
  prefs.set(false); assert.deepEqual(new CirclePrefs(path).get(), { notifyStarts: false, onlineToast: 5 });
  date = new Date(2026, 10, 13); await tick(false); await tick(true); assert.equal(notices.length, 2);
  assert.ok(!readFileSync(join(path, 'circle-notified.json'), 'utf8').includes('2026-11-13'));
  prefs.set(true); await tick(true); assert.equal(notices.length, 2);
  await tick(false); await tick(true); assert.equal(notices.length, 3);
  stop(); date = new Date(2026, 10, 14); stop = startCircleWatch(deps); await flush(); assert.equal(notices.length, 3);
});

test('a 4xx from the cloud is not retried; stopping goes out at once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-11-11T00:00:00Z') });
  const path = home(t); identity(path); const bodies: any[] = [];
  let status = 400;
  const client = new CircleClient(path, async (_url, init) => { bodies.push(JSON.parse(String(init!.body))); return new Response(status === 204 ? null : '{"error":"invalid"}', { status }); });
  t.after(() => client.stop());
  client.report('notes', { ...signal, active: 1 }); await flush(); assert.equal(bodies.length, 1);
  t.mock.timers.tick(60000); await flush(); assert.equal(bodies.length, 1);
  status = 204;
  client.report('notes', { ...signal, active: 0 }); await flush(); assert.equal(bodies.length, 2); assert.equal(bodies[1].active, false);
});

test('a damaged notice record starts over instead of switching notices off', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const path = home(t), notices: string[] = [];
  writeFileSync(join(path, 'circle-notified.json'), '{broken');
  let active = false;
  const stop = startCircleWatch({ home: path, apps: () => ['notes'], appTitle: () => '写笔记', prefs: () => ({ notifyStarts: true }), now: () => new Date(2026, 10, 11),
    circle: { view: async (): Promise<CircleView> => ({ me: null, peers: [{ key: 'peer', name: '小王', online: true, active, today: 1, streak: 1 }] }) },
    notify: async (_title: string, body: string) => { notices.push(body); } });
  t.after(() => stop()); await flush();
  active = true; t.mock.timers.tick(60000); await flush();
  assert.deepEqual(notices, ['小王 开始写笔记了']);
});

test('a companion coming online is told for the passing banner, not on the first look, and not when switched off', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const path = home(t), shown: string[] = [];
  let online = true, toast = 5, clock = new Date(2026, 10, 12), peers = () => [{ key: 'peer', name: '小王', online, active: false, today: 0, streak: 0 }];
  const stop = startCircleWatch({ home: path, apps: () => ['notes'], appTitle: () => '写笔记', prefs: () => ({ notifyStarts: true, onlineToast: toast }), now: () => clock,
    circle: { view: async (): Promise<CircleView> => ({ me: null, peers: peers() }) },
    notify: async () => {}, online: (name, title, seconds) => { shown.push(`${name}/${title}/${seconds}`); } });
  t.after(() => stop()); await flush();
  const tick = async () => { clock = new Date(clock.getTime() + 60000); t.mock.timers.tick(60000); await flush(); };
  assert.deepEqual(shown, []);
  await tick(); assert.deepEqual(shown, []);
  online = false; await tick(); online = true; await tick(); assert.deepEqual(shown, ['小王/写笔记/5']);
  online = false; await tick(); online = true; await tick(); assert.equal(shown.length, 1, 'back within 10 minutes is not told again');
  clock = new Date(clock.getTime() + 600000); online = false; await tick(); online = true; await tick(); assert.equal(shown.length, 2);
  clock = new Date(clock.getTime() + 600000); toast = 0; online = false; await tick(); online = true; await tick(); assert.equal(shown.length, 2);
  toast = 3; const before = peers; peers = () => [...before(), { key: 'new', name: '小李', online: true, active: false, today: 0, streak: 0 }];
  await tick(); assert.deepEqual(shown.slice(2), ['小李/写笔记/3']);
});

// a foreground view with away=true reports here=2 to the cloud; the
// default and the background poll stay here=1 / here=0.
test('view maps away to here=2 on the wire', async t => {
  const path = home(t), urls: string[] = [];
  const fetcher: typeof fetch = async (url) => { urls.push(String(url)); return Response.json(empty); };
  const client = new CircleClient(path, fetcher); t.after(() => client.stop());
  identity(path);
  await client.view('notes', true);
  await client.view('notes', true, true);
  await client.view('notes', false);
  assert.match(urls[0], /here=1$/);
  assert.match(urls[1], /here=2$/);
  assert.match(urls[2], /here=0$/);
  // idle rides along with a foreground poll only, and only when it is sane.
  await client.view('notes', true, true, 300);
  await client.view('notes', true, false, 12);
  await client.view('notes', true, false, -1);
  assert.match(urls[3], /here=2&idle=300$/);
  assert.match(urls[4], /here=1&idle=12$/);
  assert.match(urls[5], /here=1$/);
});
