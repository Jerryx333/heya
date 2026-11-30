import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AgentEndpointManager, type EndpointDeps } from '../src/agent/endpoint.ts';
import type { Seat } from '../src/config/index.ts';

const seat: Seat = { adapter: 'claude', label: '本地', model: 'local-model', private: true, cost: 'paid', canMain: true, canLead: true,
  endpoint: { sshHost: 'host', remotePort: 11434, localPort: 11435 } };
function fixture(overrides: Partial<EndpointDeps> = {}) {
  let now = 0, killed = 0;
  const active = new Set<number>();
  const children: EventEmitter[] = [], calls: { url: string; body: unknown }[] = [], spawns: unknown[] = [], logs: string[] = [];
  const timers: (() => void)[] = [];
  const manager = new AgentEndpointManager({
    spawn(command, args) { spawns.push([command, args]); const port = Number(args[args.indexOf('-L') + 1]!.split(':')[0]); active.add(port); const child = Object.assign(new EventEmitter(), { kill() { killed++; child.emit('exit'); } }); child.once('exit', () => active.delete(port)); children.push(child); return child; },
    async probe(port) { return active.has(port); }, async sleep(ms) { now += ms; }, now: () => now,
    timer(callback) { timers.push(callback); return () => {}; },
    async fetch(url, options) { calls.push({ url, body: JSON.parse(String(options.body)) }); return { ok: true }; },
    log: line => logs.push(line), ...overrides,
  });
  return { manager, calls, spawns, logs, children, timers, killed: () => killed };
}
test('endpoint prepare SSH args, load, reuse, release and shutdown', async () => {
  const f = fixture(); assert.deepEqual(await f.manager.prepare(seat), { ok: true });
  assert.deepEqual(f.spawns, [['ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-L', '11435:127.0.0.1:11434', 'host']]]);
  assert.deepEqual(f.calls, [{ url: 'http://127.0.0.1:11435/api/generate', body: { model: 'local-model', keep_alive: '30m' } }]);
  await f.manager.prepare(seat); assert.equal(f.spawns.length, 1);
  await f.manager.release(seat); assert.deepEqual(f.calls[1]?.body, { model: 'local-model', keep_alive: 0 }); assert.equal(f.killed(), 1);
  await f.manager.prepare(seat); await f.manager.close(); assert.equal(f.killed(), 2);
});
test('endpoint unreachable TCP times out and kills SSH', async () => {
  const f = fixture({ async probe() { return false; } });
  assert.deepEqual(await f.manager.prepare(seat), { ok: false, reason: '本地模型端口连接超时' }); assert.equal(f.killed(), 1); assert.deepEqual(f.calls, []);
});
for (const mode of ['http', 'throw'] as const) test(`endpoint load failure ${mode} hides details and kills SSH`, async () => {
  const f = fixture({ async fetch() { if (mode === 'throw') throw new Error('fake-secret'); return { ok: false }; } });
  const result = await f.manager.prepare(seat); assert.equal(result.ok, false); assert.equal(f.killed(), 1);
  assert.doesNotMatch(JSON.stringify([result, f.logs]), /fake-secret/);
});
test('endpoint overall deadline bounds a hung load', async () => {
  const f = fixture({ fetch: () => new Promise(() => {}) }); const result = f.manager.prepare(seat);
  await new Promise(resolve => setImmediate(resolve)); f.timers[0]!();
  assert.deepEqual(await result, { ok: false, reason: '本地模型加载超时' }); assert.equal(f.killed(), 1);
});
test('endpoint serial preparation preserves other seats; unexpected exit reopens', async () => {
  const f = fixture(); const other = { ...seat, model: 'other', endpoint: { ...seat.endpoint!, localPort: 11436 } };
  await Promise.all([f.manager.prepare(seat), f.manager.prepare(other)]);
  assert.deepEqual(f.calls.map(call => call.body), [{ model: 'local-model', keep_alive: '30m' }, { model: 'other', keep_alive: '30m' }]);
  assert.equal(f.killed(), 0); f.children[1]!.emit('exit'); assert.deepEqual(f.logs, ['本地模型隧道意外退出']);
  await f.manager.prepare(other); assert.equal(f.spawns.length, 3); await f.manager.close();
});
test('endpoint unload failure logs only a short message and still kills', async () => {
  let failed = false;
  const f = fixture({ async fetch() { if (failed) throw new Error('fake-secret'); return { ok: true }; } });
  await f.manager.prepare(seat); failed = true; await f.manager.release(seat);
  assert.equal(f.killed(), 1); assert.deepEqual(f.logs, ['本地模型卸载失败']);
});

test('endpoint status: temporary tunnel only GETs ps, closes without loading; existing tunnel stays open', async () => {
  const requests: { url: string; method?: string }[] = [];
  let models = [{ name: 'local-model' }];
  const f = fixture({ async fetch(url, options) { requests.push({ url, method: options.method }); return { ok: true, models }; } });
  assert.deepEqual(await f.manager.status(seat), { state: 'loaded' });
  assert.deepEqual(requests, [{ url: 'http://127.0.0.1:11435/api/ps', method: 'GET' }]);
  assert.equal(f.killed(), 1); assert.equal(f.spawns.length, 1);
  models = [];
  assert.deepEqual(await f.manager.status(seat), { state: 'not-loaded' }); assert.equal(f.killed(), 2);
  await f.manager.prepare(seat);
  const spawns = f.spawns.length, killed = f.killed(); models = [{ name: 'local-model' }];
  assert.deepEqual(await f.manager.status(seat), { state: 'loaded' });
  assert.equal(f.spawns.length, spawns); assert.equal(f.killed(), killed);
  await f.manager.close();
});

test('endpoint status: failures hide transport details and temporary tunnel closes at deadline', async () => {
  for (const mode of ['throw', 'bad-http', 'malformed', 'timeout'] as const) {
    const f = fixture({ fetch: async () => {
      if (mode === 'timeout') return new Promise(() => {});
      if (mode === 'throw') throw new Error('host:11434 fake-status-secret');
      return { ok: mode === 'malformed' };
    } });
    const pending = f.manager.status(seat);
    if (mode === 'timeout') { await new Promise(resolve => setImmediate(resolve)); f.timers[0]!(); }
    const result = await pending;
    assert.deepEqual(result, { state: 'unreachable' }); assert.equal(f.killed(), 1);
    assert.doesNotMatch(JSON.stringify([result, f.logs]), /fake-status-secret|host|11434/);
  }
});


test('occupied local port rejects prepare and status without spawning or sending HTTP', async () => {
  const f = fixture({ async probe() { return true; } });
  assert.deepEqual(await f.manager.prepare(seat), { ok: false, reason: '本地端口 11435 被别的程序占着' });
  assert.deepEqual(await f.manager.status(seat), { state: 'unreachable' });
  assert.deepEqual(f.spawns, []); assert.deepEqual(f.calls, []);
});

test('SSH exit during successful probe prevents all HTTP requests', async () => {
  let probes = 0;
  const f = fixture({ async probe() { if (++probes === 1) return false; f.children[0]!.emit('exit'); return true; } });
  assert.equal((await f.manager.prepare(seat)).ok, false);
  assert.deepEqual(f.calls, []);
});

test('failed target preparation leaves original local model loaded', async () => {
  const f = fixture(); await f.manager.prepare(seat);
  const target = { ...seat, model: 'other' }; // same port is still owned by the original
  assert.deepEqual(await f.manager.prepare(target), { ok: false, reason: '本地端口 11435 被别的程序占着' });
  assert.equal(f.killed(), 0);
  assert.deepEqual(f.calls.map(call => call.body), [{ model: 'local-model', keep_alive: '30m' }]);
  assert.deepEqual(await f.manager.prepare(seat), { ok: true });
});

// a model on this computer: no tunnel, its own port; not running says so.
test('endpoint on this computer loads on its port without SSH, and says when the server is not running', async () => {
  const here: Seat = { ...seat, endpoint: { localPort: 11434 } };
  const up = fixture({ async probe(port) { return port === 11434; } });
  assert.deepEqual(await up.manager.prepare(here), { ok: true });
  assert.deepEqual(up.spawns, []);
  assert.deepEqual(up.calls, [{ url: 'http://127.0.0.1:11434/api/generate', body: { model: 'local-model', keep_alive: '30m' } }]);
  // Asked again each start: the server may have stopped or dropped the model meanwhile.
  await up.manager.prepare(here); assert.deepEqual(up.calls[1]?.body, { model: 'local-model', keep_alive: '30m' });
  await up.manager.release(here); assert.deepEqual(up.calls[2]?.body, { model: 'local-model', keep_alive: 0 });
  let running = true;
  const flaky = fixture({ async probe() { return running; } });
  assert.deepEqual(await flaky.manager.prepare(here), { ok: true });
  running = false;
  assert.deepEqual(await flaky.manager.prepare(here), { ok: false, reason: '本机的本地模型没在运行（端口 11434）' });
  const down = fixture({ async probe() { return false; } });
  assert.deepEqual(await down.manager.prepare(here), { ok: false, reason: '本机的本地模型没在运行（端口 11434）' });
  assert.deepEqual(down.spawns, []); assert.deepEqual(down.calls, []);
  assert.deepEqual(await down.manager.status(here), { state: 'unreachable' });
});
