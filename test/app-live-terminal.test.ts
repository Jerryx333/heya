import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, type Socket } from 'node:net';
import type { ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { FRAME, HcAttach, frame, localStream } from '../src/agent/hc-attach.ts';
import { LiveTerminal, liveRoute, type LiveProvider } from '../src/channels/app/live-terminal.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { endTakeover, startTakeover, takeoverText, taskTakeovers } from '../src/store/task-takeovers.ts';
import { parseFrames, until } from './app-helpers.ts';

// A fake herdr-core socket speaking the framed protocol (herdr-core schema/README.md).
type Seen = { attach?: Record<string, unknown>; data: Buffer[]; credit: number; resize: [number, number][]; closed: boolean };
function fakeCore(t: { after(fn: () => void): void }, options: { refuse?: string; early?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-live-'));
  const path = join(dir, 'hc.sock');
  const seen: Seen = { data: [], credit: 0, resize: [], closed: false };
  let peer: Socket | undefined;
  const server = createServer(socket => {
    peer = socket;
    let buffer = Buffer.alloc(0), framed = false;
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!framed) {
        const end = buffer.indexOf(10); if (end < 0) return;
        const hello = JSON.parse(buffer.subarray(0, end).toString()) as { params: { framed: boolean } };
        assert.equal(hello.params.framed, true);
        buffer = buffer.subarray(end + 1); framed = true;
        socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { framed: true, generation: 1 } }) + '\n');
      }
      while (buffer.length >= 9) {
        const channel = buffer.readUInt32LE(0), kind = buffer.readUInt8(4), length = buffer.readUInt32LE(5);
        if (buffer.length < 9 + length) break;
        const payload = buffer.subarray(9, 9 + length); buffer = buffer.subarray(9 + length);
        if (channel === 0) {
          const message = JSON.parse(payload.toString()) as { id: number; params: Record<string, unknown> };
          seen.attach = message.params;
          if (options.refuse) { socket.write(frame(0, 0, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'secret-name t9', data: { kind: options.refuse } } })))); continue; }
          const reply = frame(0, 0, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { channel: 7, terminal: { cols: 100, rows: 30 } } })));
          const paint = frame(7, FRAME.data, Buffer.from('\x1b[2Jfirst paint'));
          // early: the paint comes first, in the same write as half the reply.
          if (options.early) { const both = Buffer.concat([paint, reply]); socket.write(both.subarray(0, paint.length + 5)); setTimeout(() => socket.write(both.subarray(paint.length + 5)), 10); }
          else { socket.write(reply); socket.write(paint); }
        } else if (kind === FRAME.data) seen.data.push(Buffer.from(payload));
        else if (kind === FRAME.credit) seen.credit += payload.readUInt32LE(0);
        else if (kind === FRAME.resize) seen.resize.push([payload.readUInt16LE(0), payload.readUInt16LE(2)]);
        else if (kind === FRAME.close) { seen.closed = true; socket.write(frame(7, FRAME.close)); }
      }
    });
  });
  server.listen(path);
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  return { path, seen, send: (kind: number, payload: Buffer) => peer?.write(frame(7, kind, payload)) };
}

test('hc attach: framed hello, observe attach, live bytes, credit, resize, close', async t => {
  const core = fakeCore(t);
  await until(() => true);
  const got: Buffer[] = [], sizes: [number, number][] = [], closes: string[] = [];
  const { attach, info } = await HcAttach.open(localStream(core.path), { terminal: 'heya-task-1-ab', cols: 60, rows: 20, observe: true },
    { data: bytes => got.push(bytes), resize: (c, r) => sizes.push([c, r]), closed: reason => closes.push(reason) });
  assert.deepEqual(info, { cols: 100, rows: 30 });
  assert.equal(core.seen.attach?.observe, true); assert.equal(core.seen.attach?.resize_notifications, true);
  await until(() => got.length === 1);
  assert.equal(got[0]!.toString(), '\x1b[2Jfirst paint');
  const size = Buffer.alloc(4); size.writeUInt16LE(80, 0); size.writeUInt16LE(24, 2);
  core.send(FRAME.resize, size); core.send(FRAME.data, Buffer.from('more'));
  await until(() => got.length === 2);
  assert.deepEqual(sizes, [[80, 24]]);
  attach.credit(5); attach.write(Buffer.from('x')); attach.resize(90, 25);
  await until(() => core.seen.credit === 5 && core.seen.data.length === 1 && core.seen.resize.length === 1);
  core.send(FRAME.close, Buffer.from(JSON.stringify({ reason: 'exited' })));
  await until(() => closes.length === 1);
  assert.deepEqual(closes, ['exited']); assert.ok(attach.closed);
});

test('hc attach: a refusal is a stable code without hc\'s message', async t => {
  const core = fakeCore(t, { refuse: 'not_found' });
  await assert.rejects(HcAttach.open(localStream(core.path), { terminal: 'x', cols: 60, rows: 20, observe: true },
    { data() {}, resize() {}, closed() {} }), (error: Error & { code?: string }) => error.code === 'agent_not_found' && !error.message.includes('secret-name'));
});

class Response extends EventEmitter {
  destroyed = false; writableEnded = false; status = 0; text = ''; body: unknown; blocked = false;
  writeHead(status: number) { this.status = status; return this; }
  flushHeaders() {}
  write(text: string) { this.text += text; return !this.blocked; }
  end(text = '') { this.text += text; this.writableEnded = true; this.emit('close'); }
  destroy() { this.destroyed = true; this.emit('close'); }
  frames() { return parseFrames(this.text); }
  app(): AppResponse {
    return { raw: this as unknown as ServerResponse, json: (status, body) => { this.status = status; this.body = body; this.writableEnded = true; },
      error: (status, code) => { this.status = status; this.body = { error: code }; this.writableEnded = true; } };
  }
}
const req = (method: string, path: string, body?: unknown): AppRequest => {
  const url = new URL(path, 'http://x');
  return { via: 'proxy', method, path, pathname: url.pathname, query: url.searchParams, headers: {}, body: Buffer.from(body === undefined ? '' : JSON.stringify(body)) };
};

type FakeAttach = { writes: Buffer[]; credits: number; sizes: [number, number][]; closed: boolean; events: Parameters<LiveProvider['attach']>[2]; options: Parameters<LiveProvider['attach']>[1] };
function fakeProvider(overrides: Partial<LiveProvider> = {}) {
  const attaches: FakeAttach[] = [], keys: string[][] = [], takeovers: { task: number; device: string; ended: boolean }[] = [];
  let live = true;
  const provider: LiveProvider = {
    resolve: async task => live && task === 5 ? 'heya-task-5-ab' : undefined,
    info: async () => live ? { cols: 110, rows: 33, status: 'working' } : undefined,
    opener: () => () => { throw new Error('unused'); },
    attach: async (_opener, options, events) => {
      const fake: FakeAttach = { writes: [], credits: 0, sizes: [], closed: false, events, options };
      attaches.push(fake);
      const attach = { write: (b: Buffer) => fake.writes.push(b), credit: (n: number) => { fake.credits += n; }, resize: (c: number, r: number) => fake.sizes.push([c, r]),
        close: () => { fake.closed = true; }, closed: false };
      queueMicrotask(() => events.data(Buffer.from('paint')));
      return { attach: attach as unknown as HcAttach, info: { cols: options.cols, rows: options.rows } };
    },
    keys: async (_agent, k) => { keys.push(k); },
    takeover: { start: (task, device) => { takeovers.push({ task, device, ended: false }); return takeovers.length - 1; }, end: id => { takeovers[id]!.ended = true; } },
    ...overrides,
  };
  return { provider, attaches, keys, takeovers, gone: () => { live = false; } };
}
async function open(live: LiveTerminal, path: string, device = 'phone') {
  const res = new Response();
  await live.handle('live', 5, req('GET', path), res.app(), device, new AbortController().signal);
  return res;
}
const post = async (live: LiveTerminal, route: Parameters<LiveTerminal['handle']>[0], body: unknown, device = 'phone') => {
  const res = new Response();
  await live.handle(route, 5, req('POST', '/api/tasks/5/x', body), res.app(), device, new AbortController().signal);
  return res;
};
const hello = (res: Response) => res.frames().find(f => f.event === 'hello')?.data as { stream: string; mode: string; cols: number; rows: number; status: string };
const ended = (res: Response) => res.frames().filter(f => f.event === 'ended').map(f => f.data);

test('live: routes match only the task paths and methods', () => {
  assert.deepEqual(liveRoute('GET', '/api/tasks/12/live'), { route: 'live', task: 12 });
  assert.deepEqual(liveRoute('POST', '/api/tasks/12/live/input'), { route: 'live-input', task: 12 });
  assert.deepEqual(liveRoute('POST', '/api/tasks/12/keys'), { route: 'live-keys', task: 12 });
  for (const [method, path] of [['POST', '/api/tasks/12/live'], ['GET', '/api/tasks/12/keys'], ['GET', '/api/tasks/0/live'], ['POST', '/api/tasks/1/live/other'], ['DELETE', '/api/tasks/1/live/input']])
    assert.equal(liveRoute(method!, path!), undefined);
});

test('live: watch attaches as an observer at the terminal\'s grid, streams base64 and returns credit', async t => {
  const fake = fakeProvider(), logs: string[] = [];
  const live = new LiveTerminal({ provider: fake.provider, log: line => logs.push(line) });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  assert.equal(res.status, 200);
  assert.equal(fake.attaches[0]!.options.observe, true);
  assert.deepEqual([fake.attaches[0]!.options.cols, fake.attaches[0]!.options.rows], [110, 33]);
  const h = hello(res); assert.equal(h.mode, 'watch'); assert.equal(h.cols, 110); assert.equal(h.status, 'working');
  await until(() => res.frames().some(f => f.event === 'data'));
  const data = res.frames().filter(f => f.event === 'data').map(f => Buffer.from((f.data as { b64: string }).b64, 'base64').toString()).join('');
  assert.equal(data, 'paint'); assert.equal(fake.attaches[0]!.credits, 5);
  // A watcher cannot type raw keys or resize.
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 1, b64: 'eA==' })).status, 409);
  assert.equal((await post(live, 'live-resize', { stream: h.stream, cols: 50, rows: 20 })).status, 409);
  assert.equal(fake.attaches[0]!.writes.length, 0);
  // Named keys work while a stream is open; anything else is refused.
  assert.equal((await post(live, 'live-keys', { keys: ['esc', '2', 'enter'] })).status, 204);
  assert.deepEqual(fake.keys, [['esc', '2', 'enter']]);
  for (const body of [{ keys: ['rm -rf'] }, { keys: [] }, { keys: ['esc'], extra: 1 }, { keys: 'esc' }])
    assert.equal((await post(live, 'live-keys', body)).status, 400);
  assert.equal((await post(live, 'live-keys', { keys: ['esc'] }, 'other-device')).status, 409);
  // A pasted line: a short attach at the terminal's own size, inside bracketed paste, no Enter.
  assert.equal((await post(live, 'live-paste', { stream: h.stream, text: '用第二个 sk-fake-live-secret' })).status, 204);
  const paste = fake.attaches[1]!;
  assert.equal(paste.options.observe, false); assert.deepEqual([paste.options.cols, paste.options.rows], [110, 33]);
  assert.equal(Buffer.concat(paste.writes).toString(), '\x1b[200~用第二个 sk-fake-live-secret\x1b[201~'); assert.ok(paste.closed);
  for (const text of ['a\x1b[201~b', '', 'x\r', 'a'.repeat(4001)])
    assert.equal((await post(live, 'live-paste', { stream: h.stream, text })).status, 400);
  assert.ok(!logs.join('\n').includes('sk-fake-live-secret'));
});

test('live: control takes the phone\'s size, raw keys in order, rate limit, idle end and takeover record', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const fake = fakeProvider(), logs: string[] = [];
  const live = new LiveTerminal({ provider: fake.provider, idleMs: 1000, log: line => logs.push(line) });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control');
  const attach = fake.attaches[0]!, h = hello(res);
  assert.equal(attach.options.observe, false); assert.deepEqual([attach.options.cols, attach.options.rows], [40, 20]);
  assert.equal(h.mode, 'control'); assert.deepEqual(fake.takeovers, [{ task: 5, device: 'phone', ended: false }]);
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 1, b64: Buffer.from('sk-fake-typed').toString('base64') })).status, 204);
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 1, b64: 'eA==' })).status, 409);
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 2, b64: 'not base64!' })).status, 400);
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 2, b64: Buffer.alloc(4097).toString('base64') })).status, 400);
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 3, b64: 'eA==' }, 'other')).status, 409);
  assert.equal((await post(live, 'live-resize', { stream: h.stream, cols: 50, rows: 21 })).status, 204);
  assert.deepEqual(attach.sizes, [[50, 21]]);
  let last = 204;
  for (let seq = 10; seq < 70 && last === 204; seq++) last = (await post(live, 'live-input', { stream: h.stream, seq, b64: 'eA==' })).status;
  assert.equal(last, 429);
  assert.equal(attach.writes[0]!.toString(), 'sk-fake-typed');
  t.mock.timers.tick(999); assert.equal(ended(res).length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(ended(res), [{ reason: 'idle' }]); assert.ok(attach.closed);
  assert.equal(fake.takeovers[0]!.ended, true);
  assert.equal((await post(live, 'live-input', { stream: h.stream, seq: 100, b64: 'eA==' })).status, 409);
  assert.ok(!logs.join('\n').includes('sk-fake-typed'));
});

test('live: a new control replaces the old, the task going away ends streams, revoked devices drop', async t => {
  const fake = fakeProvider();
  const live = new LiveTerminal({ provider: fake.provider, statusMs: 5 });
  t.after(() => live.close());
  const first = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control');
  const watcher = await open(live, '/api/tasks/5/live?cols=40&rows=20', 'tablet');
  const second = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control', 'tablet');
  assert.deepEqual(ended(first), [{ reason: 'replaced' }]);
  assert.equal(ended(watcher).length, 0);
  live.checkDevice(id => id !== 'tablet');
  assert.ok(watcher.destroyed && second.destroyed);
  const third = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  fake.gone();
  await until(() => ended(third).length === 1);
  assert.deepEqual(ended(third), [{ reason: 'gone' }]);
  assert.equal((await open(live, '/api/tasks/5/live?cols=40&rows=20')).status, 404);
  for (const query of ['', 'cols=40', 'cols=10&rows=20', 'cols=40&rows=20&mode=type', 'cols=40&rows=20&cols=41', 'cols=40&rows=20&x=1'])
    assert.equal((await open(live, `/api/tasks/5/live?${query}`)).status, 400);
});

test('live: a failed attach is busy with a fixed log, never hc\'s words', async t => {
  const logs: string[] = [];
  const fake = fakeProvider({ attach: async () => { throw new Error('sk-fake-attach-detail'); } });
  const live = new LiveTerminal({ provider: fake.provider, log: line => logs.push(line) });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  assert.equal(res.status, 503); assert.deepEqual(logs, ['app live: attach failed']);
});

test('takeovers: recorded per task, timeline text says how long', async () => {
  const db = new DatabaseSync(':memory:');
  const id = startTakeover(db, 5, 'phone', 1000);
  assert.equal(takeoverText(taskTakeovers(db, 5)[0]!), '用户在 Heya 上接管了这个任务的终端（没记到结束时间）');
  endTakeover(db, id, 81_000);
  assert.equal(takeoverText(taskTakeovers(db, 5)[0]!), '用户在 Heya 上接管了这个任务的终端 1 分 20 秒');
  assert.equal(takeoverText({ startedAt: 0, endedAt: 7000 }), '用户在 Heya 上接管了这个任务的终端 7 秒');
  assert.deepEqual(taskTakeovers(db, 6), []);
  await delay(0);
});

test('hc attach: stream frames before the attach reply are kept and replayed in order', async t => {
  const core = fakeCore(t, { early: true });
  const got: string[] = [];
  const { attach } = await HcAttach.open(localStream(core.path), { terminal: 'x', cols: 60, rows: 20, observe: true },
    { data: bytes => got.push(bytes.toString()), resize() {}, closed() {} });
  await until(() => got.length === 1);
  assert.deepEqual(got, ['\x1b[2Jfirst paint']);
  attach.close();
});

test('live: a size change waits behind the output before it while the phone is slow', async t => {
  const fake = fakeProvider();
  const live = new LiveTerminal({ provider: fake.provider });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  await until(() => res.frames().some(f => f.event === 'data'));
  res.blocked = true;
  const events = fake.attaches[0]!.events;
  events.data(Buffer.from('old grid'));
  await delay(30);
  events.resize(90, 25); events.data(Buffer.from('new grid'));
  res.blocked = false; res.emit('drain');
  await until(() => res.frames().filter(f => f.event === 'data').length >= 2 && res.frames().some(f => f.event === 'size'));
  await delay(30);
  const order = res.frames().filter(f => f.event === 'data' || f.event === 'size').map(f => f.event === 'size' ? 'size' : Buffer.from((f.data as { b64: string }).b64, 'base64').toString());
  assert.deepEqual(order.slice(1), ['old grid', 'size', 'new grid']);
});

test('live: a device revoked while its stream opens never gets it; closing aborts openings', async t => {
  let active = true, release!: () => void;
  const fake = fakeProvider();
  const slow = { ...fake.provider, info: async () => { await new Promise<void>(resolve => { release = resolve; }); return { cols: 80, rows: 24, status: 'idle' }; } };
  const live = new LiveTerminal({ provider: slow, deviceActive: () => active });
  t.after(() => live.close());
  const res = new Response();
  const opening = live.handle('live', 5, req('GET', '/api/tasks/5/live?cols=40&rows=20&mode=control'), res.app(), 'phone', new AbortController().signal);
  await until(() => release !== undefined);
  active = false; live.checkDevice(() => false); release();
  await opening;
  assert.equal(fake.attaches.length, 0); assert.notEqual(res.status, 200);
  active = true;
  assert.equal((await open(new LiveTerminal({ provider: fake.provider, deviceActive: () => false }), '/api/tasks/5/live?cols=40&rows=20')).status, 403);
});

test('live: when the task moves to another session the old stream ends and cannot be typed into', async t => {
  let agent = 'heya-task-5-ab';
  const fake = fakeProvider({ resolve: async () => agent });
  const live = new LiveTerminal({ provider: fake.provider, statusMs: 5 });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  agent = 'heya-task-5-new';
  assert.equal((await post(live, 'live-keys', { keys: ['esc'] })).status, 409);
  assert.deepEqual(fake.keys, []);
  await until(() => ended(res).length === 1);
  assert.deepEqual(ended(res), [{ reason: 'gone' }]);
});

test('live: raw input and resize on a stream whose task moved to another session are refused', async t => {
  let agent = 'heya-task-5-ab';
  const fake = fakeProvider({ resolve: async () => agent });
  const live = new LiveTerminal({ provider: fake.provider, statusMs: 60_000 });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control');
  const stream = (res.frames().find(f => f.event === 'hello')!.data as { stream: string }).stream;
  agent = 'heya-task-5-new';
  assert.equal((await post(live, 'live-input', { stream, seq: 1, b64: Buffer.from('rm').toString('base64') })).status, 409);
  assert.equal((await post(live, 'live-resize', { stream, cols: 50, rows: 20 })).status, 409);
  assert.deepEqual(fake.attaches[0]!.writes, []); assert.deepEqual(fake.attaches[0]!.sizes, []);
});

test('live: a paste waiting on hc when the device is revoked writes nothing', async t => {
  let active = true, release!: () => void, calls = 0;
  const fake = fakeProvider();
  const info = fake.provider.info;
  const slow = { ...fake.provider, info: async (a: string, s: AbortSignal) => { if (++calls > 1) await new Promise<void>(r => { release = r; }); return info(a, s); } };
  const live = new LiveTerminal({ provider: slow, statusMs: 60_000, deviceActive: () => active });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  const stream = (res.frames().find(f => f.event === 'hello')!.data as { stream: string }).stream;
  const pasting = post(live, 'live-paste', { stream, text: 'yes' });
  await until(() => release !== undefined);
  active = false; live.checkDevice(() => false); release();
  assert.notEqual((await pasting).status, 204);
  assert.ok(fake.attaches.slice(1).every(a => a.writes.length === 0));
});

test('live: every raw write asks whether the task still has this session, also right after a good one', async t => {
  let agent = 'heya-task-5-ab';
  const fake = fakeProvider({ resolve: async () => 'heya-task-5-ab', bound: (_task, a) => a === agent });
  const live = new LiveTerminal({ provider: fake.provider, statusMs: 60_000 });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control');
  const stream = hello(res).stream;
  assert.equal((await post(live, 'live-input', { stream, seq: 1, b64: Buffer.from('ls').toString('base64') })).status, 204);
  agent = 'heya-task-5-new';
  assert.equal((await post(live, 'live-input', { stream, seq: 2, b64: Buffer.from('\r').toString('base64') })).status, 409);
  assert.deepEqual(fake.attaches[0]!.writes.map(String), ['ls']);
  assert.deepEqual(ended(res), [{ reason: 'gone' }]);
});

test('live: a paste waiting on the short attach when the device is revoked writes nothing', async t => {
  let active = true, release!: () => void;
  const fake = fakeProvider();
  const attach = fake.provider.attach;
  const slow: LiveProvider = { ...fake.provider, attach: async (...args) => { if (fake.attaches.length >= 1) await new Promise<void>(r => { release = r; }); return attach(...args); } };
  const live = new LiveTerminal({ provider: slow, statusMs: 60_000, deviceActive: () => active });
  t.after(() => live.close());
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  const pasting = post(live, 'live-paste', { stream: hello(res).stream, text: 'yes' });
  await until(() => release !== undefined);
  active = false; live.checkDevice(() => false); release();
  assert.notEqual((await pasting).status, 204);
  assert.equal(fake.attaches.length, 2); assert.deepEqual(fake.attaches[1]!.writes, []); assert.equal(fake.attaches[1]!.closed, true);
});

test('live: keys naming a replaced stream are refused; a paste whose task changed session meanwhile writes nothing', async t => {
  let agent = 'heya-task-5-ab', release!: () => void, slowNext = false;
  const fake = fakeProvider({ bound: (_task, a) => a === agent });
  const attach = fake.provider.attach;
  const slow: LiveProvider = { ...fake.provider, attach: async (...args) => { if (slowNext) await new Promise<void>(r => { release = r; }); return attach(...args); } };
  const live = new LiveTerminal({ provider: slow, statusMs: 60_000 });
  t.after(() => live.close());
  const first = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control');
  const second = await open(live, '/api/tasks/5/live?cols=40&rows=20&mode=control');
  assert.deepEqual(ended(first), [{ reason: 'replaced' }]);
  assert.equal((await post(live, 'live-keys', { keys: ['enter'], stream: hello(first).stream })).status, 409);
  assert.equal((await post(live, 'live-keys', { keys: ['enter'], stream: hello(second).stream })).status, 204);
  assert.deepEqual(fake.keys, [['enter']]);
  const watching = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  slowNext = true;
  const pasting = post(live, 'live-paste', { stream: hello(watching).stream, text: 'yes' });
  await until(() => release !== undefined);
  agent = 'heya-task-5-new'; release();
  assert.notEqual((await pasting).status, 204);
  assert.deepEqual(fake.attaches.at(-1)!.writes, []);
});

test('live: a task that changes session while its stream opens gets no stream and no takeover', async t => {
  let agent = 'heya-task-5-ab', release!: () => void;
  const fake = fakeProvider({ bound: (_task, a) => a === agent });
  const attach = fake.provider.attach;
  const slow: LiveProvider = { ...fake.provider, attach: async (...args) => { await new Promise<void>(r => { release = r; }); return attach(...args); } };
  const live = new LiveTerminal({ provider: slow, statusMs: 60_000 });
  t.after(() => live.close());
  const res = new Response();
  const opening = live.handle('live', 5, req('GET', '/api/tasks/5/live?cols=40&rows=20&mode=control'), res.app(), 'phone', new AbortController().signal);
  await until(() => release !== undefined);
  agent = 'heya-task-5-new'; release();
  await opening;
  assert.equal(res.status, 404);
  assert.equal(fake.attaches[0]!.closed, true);
  assert.deepEqual(fake.takeovers, []);
  assert.equal(res.frames().length, 0);
});

test('live: the status poll ends a stream whose task changed session while hc answered, publishing nothing', async t => {
  let agent = 'heya-task-5-ab', polls = 0, release: (() => void) | undefined;
  const fake = fakeProvider({ bound: (_task, a) => a === agent });
  const info = fake.provider.info;
  const slow: LiveProvider = { ...fake.provider, info: async (a, s) => { if (++polls > 1) await new Promise<void>(r => { release = r; }); return { ...(await info(a, s))!, status: 'blocked' }; } };
  const live = new LiveTerminal({ provider: slow, statusMs: 5 });
  t.after(() => { release?.(); live.close(); });
  const res = await open(live, '/api/tasks/5/live?cols=40&rows=20');
  await until(() => release !== undefined);
  agent = 'heya-task-5-new'; release!();
  await until(() => ended(res).length === 1);
  assert.deepEqual(ended(res), [{ reason: 'gone' }]);
  assert.ok(!res.frames().some(f => f.event === 'status'));
});
