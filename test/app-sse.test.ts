import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { formatFrame, SseHub, type SseConnection } from '../src/channels/app/sse.ts';

async function until(check: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('condition not met in time');
    await delay(5);
  }
}

// A plain node:http server whose every request becomes an SSE connection for
// the device named in ?device=. drained(i) resolves at connection i's next
// drain after a pause.
async function serve(t: TestContext, hub: SseHub) {
  const opened: SseConnection[] = [], responses: ServerResponse[] = [], waiting: ((() => void) | undefined)[] = [];
  const server = createServer((req, res) => {
    const index = opened.length;
    responses.push(res);
    opened.push(hub.open(new URL(req.url!, 'http://localhost').searchParams.get('device') ?? 'none', res, () => {
      const wake = waiting[index];
      waiting[index] = undefined;
      wake?.();
    }));
  });
  const drained = (index: number) => new Promise<void>(resolve => { waiting[index] = resolve; });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { hub.closeAll(); server.closeAllConnections(); server.close(); });
  const port = (server.address() as AddressInfo).port;
  type Client = { res: IncomingMessage; text: string; closed: boolean; done: Promise<void> };
  const open = (device: string) => new Promise<Client>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: `/events?device=${device}`, agent: false }, res => {
      const client: Client = { res, text: '', closed: false, done: new Promise(done => res.once('close', () => { client.closed = true; done(); })) };
      res.setEncoding('utf8');
      res.on('data', chunk => { client.text += chunk; });
      res.on('error', () => {});
      resolve(client);
    });
    req.on('error', reject);
    req.end();
  });
  return { port, opened, responses, drained, open };
}

class FakeResponse extends EventEmitter {
  status = 0;
  headers: Record<string, string> = {};
  writes: string[] = [];
  destroyed = false;
  writableEnded = false;
  writeResult = true;
  writableLength = 0;
  writeHead(status: number, headers: Record<string, string>) { this.status = status; this.headers = headers; return this; }
  flushHeaders() {}
  write(text: string) { this.writes.push(text); return this.writeResult; }
  destroy() {
    if (!this.destroyed) { this.destroyed = true; this.emit('close'); }
    return this;
  }
}
const asResponse = (fake: FakeResponse) => fake as unknown as ServerResponse;

test('app sse: frame format', () => {
  assert.equal(formatFrame({ id: 12, event: 'event', data: { id: 12, kind: 'in', text: 'two\nlines\r\n' } }),
    'id: 12\nevent: event\ndata: {"id":12,"kind":"in","text":"two\\nlines\\r\\n"}\n\n');
  assert.equal(formatFrame({ event: 'hello', data: { watermark: 3, oldest: 0, serverTime: 1792690000000 } }),
    'event: hello\ndata: {"watermark":3,"oldest":0,"serverTime":1792690000000}\n\n');
  assert.equal(formatFrame({ event: 'reset', data: {} }), 'event: reset\ndata: {}\n\n');
  assert.equal(formatFrame({ comment: 'ping' }), ': ping\n\n');
  assert.equal(formatFrame({ id: 0 }), 'id: 0\n\n');
  // A newline in a comment cannot start a field of its own.
  assert.equal(formatFrame({ comment: 'a\nevent: x\r\ndata: y\r\n' }), ': a\n: event: x\n: data: y\n:\n\n');
  for (const frame of [{ event: 'a\nb' }, { event: '' }, { id: 1.5 }, { id: -1 }, { id: Number.NaN }, { data: () => 1 }, { data: undefined, id: 2 ** 53 }]) {
    assert.throws(() => formatFrame(frame), TypeError, JSON.stringify(frame));
  }
});

test('app sse: stream headers and heartbeat pings', async t => {
  const hub = new SseHub({ heartbeatMs: 10 });
  const { open } = await serve(t, hub);
  const client = await open('dev-a');
  assert.equal(client.res.statusCode, 200);
  assert.equal(client.res.headers['content-type'], 'text/event-stream');
  assert.equal(client.res.headers['cache-control'], 'no-cache');
  assert.equal(client.res.headers['x-accel-buffering'], 'no');
  await until(() => client.text.split(': ping\n\n').length > 3);
  // Only complete frames: a read can end inside the next ping.
  assert.deepEqual(new Set(client.text.split('\n\n').slice(0, -1)), new Set([': ping']));
  assert.equal(hub.size(), 1);
  assert.deepEqual(hub.devices(), ['dev-a']);
});

test('app sse: broadcast reaches every connection and a closed client unregisters', async t => {
  const hub = new SseHub({ heartbeatMs: 60_000 });
  const { open, opened } = await serve(t, hub);
  const a = await open('dev-a'), b = await open('dev-b');
  hub.broadcast({ id: 7, event: 'event', data: { id: 7, text: 'hi' } });
  assert.equal(opened[0]!.send({ event: 'hello', data: { watermark: 7 } }), true);
  await until(() => a.text.includes('event: hello') && b.text.includes('id: 7\n'));
  assert.equal(a.text, 'id: 7\nevent: event\ndata: {"id":7,"text":"hi"}\n\nevent: hello\ndata: {"watermark":7}\n\n');
  b.res.destroy();
  await until(() => hub.size() === 1);
  assert.equal(opened[1]!.closed, true);
  assert.equal(opened[1]!.send({ comment: 'late' }), false);
  assert.deepEqual(hub.devices(), ['dev-a']);
});

test('app sse: a third connection from one device closes the oldest', async t => {
  const logs: string[] = [];
  const hub = new SseHub({ heartbeatMs: 60_000, log: line => logs.push(line) });
  const { open, opened } = await serve(t, hub);
  const first = await open('dev-a'), second = await open('dev-a'), other = await open('dev-b');
  assert.equal(hub.size(), 3);
  const third = await open('dev-a');
  await first.done;
  assert.equal(opened[0]!.closed, true);
  assert.equal(hub.size(), 3);
  assert.deepEqual(hub.devices().sort(), ['dev-a', 'dev-b']);
  hub.broadcast({ id: 1, event: 'event', data: {} });
  await until(() => [second, third, other].every(client => client.text.includes('id: 1\n')));
  assert.equal(first.text, '');
  assert.deepEqual(logs, ['app sse: closed oldest connection of device dev-a']);
});

test('app sse: closeDevice and closeAll', async t => {
  const hub = new SseHub({ heartbeatMs: 60_000 });
  const { open } = await serve(t, hub);
  const a1 = await open('dev-a'), a2 = await open('dev-a'), b = await open('dev-b');
  hub.closeDevice('dev-a');
  assert.equal(hub.size(), 1);
  assert.deepEqual(hub.devices(), ['dev-b']);
  await Promise.all([a1.done, a2.done]);
  hub.closeDevice('unknown');
  hub.broadcast({ id: 2, event: 'event', data: {} });
  await until(() => b.text.includes('id: 2\n'));
  assert.equal(b.closed, false);
  hub.closeAll();
  assert.equal(hub.size(), 0);
  assert.deepEqual(hub.devices(), []);
  await b.done;
});

test('app sse: a client that stops reading pauses its connection, which takes no more and is dropped a heartbeat later', async t => {
  const logs: string[] = [];
  const hub = new SseHub({ heartbeatMs: 300, log: line => logs.push(line) });
  const { port, opened, responses } = await serve(t, hub);
  const socket = connect(port, '127.0.0.1', () => socket.write('GET /events?device=slow HTTP/1.1\r\nHost: localhost\r\n\r\n'));
  socket.pause();
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  await until(() => opened.length === 1);
  const connection = opened[0]!, res = responses[0]!;
  const frame = { event: 'event', data: 'x'.repeat(1024 * 1024) };
  // Chunked encoding adds a length line and a CRLF to every write.
  const limit = res.writableHighWaterMark + Buffer.byteLength(formatFrame(frame)) + 16;
  // The kernel takes some frames; once it is full, nothing drains.
  let pausedAt = 0;
  const deadline = Date.now() + 10_000;
  while (!connection.closed && Date.now() < deadline) {
    if (connection.writable) {
      assert.equal(connection.send(frame), true);
      if (!connection.writable) pausedAt = performance.now();
    } else assert.equal(connection.send(frame), false, 'nothing is written while paused');
    assert.ok(res.writableLength <= limit, 'at most the socket buffer and the frame that filled it');
    await delay(5);
  }
  assert.equal(connection.closed, true);
  // Less a little: the timer counts from the event loop's time, taken a moment before the pause.
  assert.ok(performance.now() - pausedAt >= 250, 'dropped a heartbeat after the pause');
  assert.equal(hub.size(), 0);
  assert.deepEqual(logs, ['app sse: dropped slow connection of device slow']);
  assert.equal(logs.some(line => line.includes('xxxx')), false);
});

test('app sse: a sender that waits for drain gets a long burst to a reading client whole, one frame past the socket buffer at most', async t => {
  const logs: string[] = [];
  const hub = new SseHub({ heartbeatMs: 2_000, log: line => logs.push(line) });
  const { open, opened, responses, drained } = await serve(t, hub);
  const client = await open('fast');
  const connection = opened[0]!, res = responses[0]!;
  // About 2 MB, like a long backlog replay.
  const text = 'y'.repeat(1000);
  let pauses = 0, most = 0, frame = 0;
  for (let id = 1; id <= 2000;) {
    if (!connection.writable) {
      pauses++;
      await drained(0);
      continue;
    }
    const next = { id, event: 'event', data: { id, text } };
    frame = Math.max(frame, Buffer.byteLength(formatFrame(next)));
    assert.equal(connection.send(next), true);
    most = Math.max(most, res.writableLength);
    id++;
  }
  await until(() => client.text.includes('id: 2000\n'), 10_000);
  const ids = client.text.split('\n').filter(line => line.startsWith('id: ')).map(line => Number(line.slice(4)));
  assert.deepEqual(ids, Array.from({ length: 2000 }, (_, i) => i + 1));
  assert.ok(pauses > 0, 'the socket buffer filled');
  // Chunked encoding adds a length line and a CRLF to every write.
  assert.ok(most <= res.writableHighWaterMark + frame + 16, `held ${most} bytes`);
  assert.equal(connection.closed, false);
  assert.equal(hub.size(), 1);
  assert.deepEqual(logs, []);
});

test('app sse: backpressure rule on a fake response', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const logs: string[] = [];
  const hub = new SseHub({ heartbeatMs: 1_000, log: line => logs.push(line) });
  let drains = 0;
  const behind = new FakeResponse();
  const kept = hub.open('dev', asResponse(behind), () => { drains++; });
  t.mock.timers.tick(500);
  // A write the socket could not take whole: written, then paused.
  behind.writeResult = false;
  assert.equal(kept.send({ data: 1 }), true);
  assert.equal(kept.writable, false);
  // Nothing more while paused, and the heartbeat at 1 s writes no ping.
  assert.equal(kept.send({ data: 2 }), false);
  t.mock.timers.tick(600);
  assert.deepEqual(behind.writes, ['data: 1\n\n']);
  assert.equal(kept.closed, false);
  // Drained within a heartbeat of the pause: kept, and the sender is told.
  behind.writeResult = true;
  behind.emit('drain');
  assert.deepEqual([drains, kept.writable], [1, true]);
  t.mock.timers.tick(1_000);
  assert.equal(kept.closed, false);
  assert.deepEqual(behind.writes, ['data: 1\n\n', ': ping\n\n']);
  // A drain without a pause tells nobody.
  behind.emit('drain');
  assert.equal(drains, 1);
  // No drain within a heartbeat of the pause: dropped.
  const stuck = new FakeResponse();
  const dropped = hub.open('dev', asResponse(stuck), () => { drains++; });
  stuck.writeResult = false;
  assert.equal(dropped.send({ data: 3 }), true);
  t.mock.timers.tick(999);
  assert.equal(dropped.closed, false);
  t.mock.timers.tick(1);
  assert.equal(dropped.closed, true);
  assert.equal(stuck.destroyed, true);
  assert.deepEqual(stuck.writes, ['data: 3\n\n']);
  assert.equal(hub.size(), 1);
  assert.deepEqual(logs, ['app sse: dropped slow connection of device dev']);
  // A drain after the drop changes nothing.
  stuck.emit('drain');
  assert.equal(drains, 1);
  // A response that already went away is never registered.
  const gone = new FakeResponse();
  gone.destroyed = true;
  assert.equal(hub.open('dev', asResponse(gone)).closed, true);
  assert.equal(gone.status, 0);
  assert.equal(hub.size(), 1);
  hub.closeAll();
});

test('app sse: heartbeat and backpressure timers are cleared when a connection closes', t => {
  const intervals = t.mock.method(globalThis, 'setInterval');
  const clearedIntervals = t.mock.method(globalThis, 'clearInterval');
  const timeouts = t.mock.method(globalThis, 'setTimeout');
  const clearedTimeouts = t.mock.method(globalThis, 'clearTimeout');
  const hub = new SseHub({ heartbeatMs: 60_000 });
  const res = new FakeResponse();
  const connection = hub.open('dev', asResponse(res));
  assert.equal(res.status, 200);
  assert.deepEqual(res.headers, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  assert.equal(intervals.mock.callCount(), 1);
  const heartbeat = intervals.mock.calls[0]!.result;
  assert.equal(intervals.mock.calls[0]!.arguments[1], 60_000);
  res.writeResult = false;
  assert.equal(connection.send({ data: 1 }), true);
  // Paused: the second frame is not written and sets no second timer.
  assert.equal(connection.send({ data: 2 }), false);
  assert.equal(timeouts.mock.callCount(), 1);
  const stall = timeouts.mock.calls[0]!.result;
  // The client goes away.
  res.emit('close');
  assert.equal(connection.closed, true);
  assert.equal(hub.size(), 0);
  assert.ok(clearedIntervals.mock.calls.some(call => call.arguments[0] === heartbeat));
  assert.ok(clearedTimeouts.mock.calls.some(call => call.arguments[0] === stall));
  assert.deepEqual(res.writes, ['data: 1\n\n']);
  // Closing again is harmless.
  connection.close();
  assert.equal(intervals.mock.callCount(), 1);
});
