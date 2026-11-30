import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Terminal, terminalText, terminalSession, type TerminalProvider } from '../src/channels/app/terminal.ts';
import { taskData } from '../src/agent/tasks.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import { SseHub } from '../src/channels/app/sse.ts';
import type { AppHandler, AppRequest } from '../src/channels/app/http.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders, parseFrames, until } from './app-helpers.ts';

class Response extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  status = 0;
  text = '';
  blocked = false;
  writeHead(status: number, _headers: unknown) { this.status = status; return this; }
  flushHeaders() {}
  write(text: string) { this.text += text; return !this.blocked; }
  end(text = '') { this.text += text; this.writableEnded = true; this.emit('close'); }
  destroy() { this.destroyed = true; this.emit('close'); }
  raw() { return this as unknown as ServerResponse; }
  frames() { return parseFrames(this.text); }
}
const screens = (res: Response) => res.frames().filter(f => f.event === 'screen');
const ended = (res: Response) => res.frames().filter(f => f.event === 'ended').map(f => f.data);
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

test('terminal: initial frame, change detection, redaction, size and query limits', async t => {
  let raw = '老板 /Users/owner/project\nsk-fake-terminal-key';
  const terminal = new Terminal({ provider: { resolve: async () => 'agent', read: async () => raw }, intervalMs: 5 });
  t.after(() => terminal.close());
  const res = new Response(); terminal.open('main', 'agent', 'phone', res.raw());
  await until(() => screens(res).length === 1);
  await delay(25); assert.equal(screens(res).length, 1);
  assert.ok(res.text.includes('老板 /Users/owner/project'));
  assert.ok(!res.text.includes('sk-fake-terminal-key'));
  assert.equal(res.frames()[0]!.id, undefined);
  raw = 'changed'; await until(() => screens(res).length === 2);
  const lines = terminalText(Array.from({ length: 150 }, (_, i) => String(i)).join('\n'));
  assert.equal(lines.split('\n').length, 120); assert.ok(lines.startsWith('30\n'));
  const large = terminalText('old' + '字'.repeat(30_000) + 'end');
  assert.ok(Buffer.byteLength(large) <= 65536); assert.ok(large.endsWith('end')); assert.ok(!large.includes('\ufffd'));
  for (const query of ['', 'session=task:0', 'session=task:-1', 'session=task:01', 'session=task:9007199254740992', 'session=main&session=main', 'session=main&extra=1'])
    assert.equal(terminalSession(new URLSearchParams(query)), undefined);
  assert.equal(terminalSession(new URLSearchParams('session=task:12')), 'task:12');
});

test('terminal: defaults wait two seconds after completion and never overlap reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let calls = 0, release!: (text: string) => void;
  const terminal = new Terminal({ provider: { resolve: async () => 'a', read: () => { calls++; return new Promise(resolve => { release = resolve; }); } } });
  t.after(() => terminal.close());
  terminal.open('main', 'a', 'phone', new Response().raw()); await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(1000); await flush(); assert.equal(calls, 1);
  release('frame'); await flush();
  t.mock.timers.tick(1999); await flush(); assert.equal(calls, 1);
  t.mock.timers.tick(1); await flush(); assert.equal(calls, 2);
});

test('terminal: replacement, disconnect, gone and shutdown end reading', async t => {
  let agent: string | undefined = 'a', calls = 0;
  const terminal = new Terminal({ intervalMs: 5, provider: { resolve: async () => agent, read: async () => { calls++; return 'frame'; } } });
  t.after(() => terminal.close());
  const first = new Response(); terminal.open('main', 'a', 'one', first.raw());
  await until(() => screens(first).length);
  const second = new Response(); terminal.open('task:1', 'a', 'two', second.raw());
  assert.deepEqual(ended(first), [{ reason: 'replaced' }]); assert.ok(first.writableEnded);
  await until(() => screens(second).length);
  second.destroy(); const before = calls; await delay(25); assert.equal(calls, before);
  const third = new Response(); terminal.open('main', 'a', 'one', third.raw());
  await until(() => screens(third).length);
  agent = 'different'; await until(() => third.writableEnded);
  assert.deepEqual(ended(third), [{ reason: 'gone' }]);
  agent = 'a'; const fourth = new Response(); terminal.open('main', 'a', 'one', fourth.raw());
  await until(() => screens(fourth).length);
  terminal.close(); assert.deepEqual(ended(fourth), [{ reason: 'closed' }]);
  const final = calls; await delay(25); assert.equal(calls, final);
});

test('terminal: timeout/error fixed logs, retry, cancellation and paused snapshot recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let calls = 0, cancelled = false, raw = 'first'; const logs: string[] = [];
  const terminal = new Terminal({ log: line => logs.push(line), provider: {
    resolve: async () => 'a',
    read: async (_agent, signal) => {
      calls++;
      if (calls === 1) return new Promise<string>((_, reject) => signal.addEventListener('abort', () => { cancelled = true; reject(new Error('sk-fake-error-key')); }, { once: true }));
      if (calls === 2) throw new Error('sk-fake-error-key');
      return raw;
    },
  } });
  t.after(() => terminal.close());
  const res = new Response(); terminal.open('main', 'a', 'phone', res.raw()); await flush();
  t.mock.timers.tick(4999); await flush(); assert.equal(cancelled, false);
  t.mock.timers.tick(1); await flush(); assert.equal(cancelled, true);
  assert.deepEqual(logs, ['app terminal: read failed']);
  t.mock.timers.tick(2000); await flush(); assert.equal(calls, 2);
  assert.deepEqual(logs, ['app terminal: read failed', 'app terminal: read failed']);
  res.blocked = true;
  t.mock.timers.tick(2000); await flush(); assert.equal(screens(res).length, 1);
  raw = 'latest'; t.mock.timers.tick(2000); await flush(); assert.equal(screens(res).length, 1);
  res.blocked = false; res.emit('drain'); assert.equal(screens(res).length, 2);
  assert.equal((screens(res)[1]!.data as { text: string }).text, 'latest');
  assert.ok(!logs.join().includes('sk-fake-error-key'));
});

test('terminal route: signed active devices, 400/404, separate SSE slots and revocation', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-terminal-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')); store.setEventOutlets({ ownerUserId: 'owner' });
  const key = deviceKey(), id = 'f'.repeat(22), now = Date.now();
  store.createAppPairing(appCodeHash('fake-pair-code'), now + 60000, now);
  store.claimAppPairing(appCodeHash('fake-pair-code'), { id, name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  let agent: string | undefined = 'a';
  const provider: TerminalProvider = { resolve: async () => agent, read: async () => 'sk-fake-route-secret' };
  const channel = new AppChannel({ store, config: { port: 0, notify: { url: 'http://127.0.0.1:8610/api/events', recipients: ['fake-recipient'], source: 'knowledge' } }, terminal: provider, taskData: () => taskData(store.agentTasksListed(0)) });
  // Exercise the same handler without a listening socket.
  const internals = channel as unknown as { verifier: RequestVerifier; hub: SseHub; handle: AppHandler; checkDevices(): void };
  internals.verifier = new RequestVerifier({ startedAt: now - 120000, now: Date.now }); internals.hub = new SseHub();
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (path: string, signed = true) => {
    const res = new Response(), mark = path.indexOf('?');
    const request: AppRequest = { via: 'proxy', method: 'GET', path, pathname: mark < 0 ? path : path.slice(0, mark), query: new URLSearchParams(mark < 0 ? '' : path.slice(mark + 1)),
      headers: signed ? signedHeaders(key, 'GET', path, { device: id, timestamp: Date.now() }) : {}, body: Buffer.alloc(0) };
    await internals.handle(request, { raw: res.raw(), json: (status, body) => { res.status = status; res.end(JSON.stringify(body)); }, error: (status, error) => { res.status = status; res.end(JSON.stringify({ error })); } }, new AbortController().signal);
    return res;
  };
  assert.equal((await call('/api/terminal?session=main', false)).status, 401);
  assert.equal((await call('/api/terminal?session=main')).status, 403); store.setAppDeviceStatus(id, 'active');
  for (const path of ['/api/terminal', '/api/terminal?session=bad', '/api/terminal?session=main&session=task:1']) assert.equal((await call(path)).status, 400);
  agent = undefined; assert.equal((await call('/api/terminal?session=main')).status, 404); agent = 'a';
  const terminal = await call('/api/terminal?session=main'); await until(() => screens(terminal).length);
  assert.equal(terminal.status, 200); assert.equal(internals.hub.size(), 0); assert.ok(!terminal.text.includes('sk-fake-route-secret'));
  const chat1 = await call('/api/events'), chat2 = await call('/api/events');
  assert.equal(internals.hub.size(), 2); assert.equal(chat1.destroyed, false); assert.equal(chat2.destroyed, false); assert.equal(terminal.writableEnded, false);
  const replacement = await call('/api/terminal?session=task:1');
  assert.deepEqual(ended(terminal), [{ reason: 'replaced' }]); assert.equal(internals.hub.size(), 2);
  store.setAppDeviceStatus(id, 'revoked'); internals.checkDevices(); assert.equal(replacement.destroyed, true); assert.equal(internals.hub.size(), 0);
});

test('terminal: replacement waits for cancelled read to exit; disconnect aborts it', async t => {
  let calls = 0, aborted = false, release!: (text: string) => void;
  const terminal = new Terminal({ provider: { resolve: async () => 'a', read: async (_agent, signal) => {
    calls++;
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    if (calls === 1) return new Promise<string>(resolve => { release = resolve; });
    return new Promise<string>(resolve => { release = resolve; });
  } } });
  t.after(() => terminal.close());
  const first = new Response(); terminal.open('main', 'a', 'one', first.raw()); await flush();
  const second = new Response(); terminal.open('main', 'a', 'two', second.raw()); await flush();
  assert.equal(aborted, true); assert.equal(calls, 1);
  release('stale'); await flush();
  assert.equal(calls, 2); assert.equal(screens(first).length, 0);
  aborted = false; second.destroy(); await flush();
  assert.equal(aborted, true); release('late'); await flush();
  assert.equal(screens(second).length, 0);
});

test('terminal: same heartbeat and stalled connection deadline as chat SSE', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let calls = 0;
  const terminal = new Terminal({ provider: { resolve: async () => 'a', read: async () => { calls++; return 'screen'; } } });
  t.after(() => terminal.close());
  const res = new Response(); terminal.open('main', 'a', 'phone', res.raw()); await flush();
  t.mock.timers.tick(25000); await flush(); assert.ok(res.text.includes(': ping\n\n'));
  res.blocked = true; t.mock.timers.tick(25000); await flush();
  assert.equal(res.destroyed, false);
  t.mock.timers.tick(25000); await flush(); assert.equal(res.destroyed, true);
  const before = calls; t.mock.timers.tick(10000); await flush(); assert.equal(calls, before);
});

test('task terminal route: one read per request with place, none without a live terminal, 400/404/503', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-terminal-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')); store.setEventOutlets({ ownerUserId: 'owner' });
  const key = deviceKey(), id = 'f'.repeat(22), now = Date.now();
  store.createAppPairing(appCodeHash('fake-pair-code'), now + 60000, now);
  store.claimAppPairing(appCodeHash('fake-pair-code'), { id, name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  const task = store.createAgentTask({ title: '终端任务', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'task prompt');
  let agent: string | undefined = 'heya-task-1-abc', fail = false;
  const reads: { agent: string; lines: number | undefined }[] = [], resolved: string[] = [];
  const provider: TerminalProvider = {
    resolve: async session => { resolved.push(session); return agent; },
    read: async (name, _signal, lines) => { reads.push({ agent: name, lines }); if (fail) throw new Error('sk-fake-read-error'); return Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n') + '\nsk-fake-task-terminal'; },
    place: () => ({ hcSession: 'heya', bin: '/Users/owner/.local/bin/herdr-core', machine: null, ssh: null }),
  };
  const logs: string[] = [];
  const channel = new AppChannel({ store, config: { port: 0 }, terminal: provider, log: line => logs.push(line) });
  const internals = channel as unknown as { verifier: RequestVerifier; hub: SseHub; handle: AppHandler };
  internals.verifier = new RequestVerifier({ startedAt: now - 120000, now: Date.now }); internals.hub = new SseHub();
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (path: string, signed = true, method = 'GET') => {
    const res = new Response(), mark = path.indexOf('?');
    const request: AppRequest = { via: 'proxy', method, path, pathname: mark < 0 ? path : path.slice(0, mark), query: new URLSearchParams(mark < 0 ? '' : path.slice(mark + 1)),
      headers: signed ? signedHeaders(key, method, path, { device: id, timestamp: Date.now() }) : {}, body: Buffer.alloc(0) };
    await internals.handle(request, { raw: res.raw(), json: (status, body) => { res.status = status; res.end(JSON.stringify(body)); }, error: (status, error) => { res.status = status; res.end(JSON.stringify({ error })); } }, new AbortController().signal);
    return { status: res.status, body: res.text ? JSON.parse(res.text) as Record<string, unknown> : undefined };
  };
  const path = `/api/tasks/${task.id}/terminal`;
  assert.equal((await call(path, false)).status, 401);
  store.setAppDeviceStatus(id, 'active');
  // Nothing is read until asked.
  assert.equal(reads.length, 0);
  const live = await call(path);
  assert.equal(live.status, 200);
  assert.deepEqual(resolved, [`task:${task.id}`]);
  assert.deepEqual(reads, [{ agent: 'heya-task-1-abc', lines: 120 }]);
  assert.equal(live.body!.state, 'live'); assert.equal(live.body!.terminal, 'heya-task-1-abc');
  assert.equal(live.body!.machine, null); assert.deepEqual(live.body!.attach, { session: 'heya', bin: '/Users/owner/.local/bin/herdr-core', ssh: null });
  assert.equal(typeof live.body!.host, 'string'); assert.equal(typeof live.body!.at, 'number');
  const text = live.body!.text as string;
  assert.equal(text.split('\n').length, 120); assert.ok(text.startsWith('line 181\n')); assert.ok(!text.includes('sk-fake-task-terminal'));
  const more = await call(`${path}?lines=500`);
  assert.equal(reads.at(-1)!.lines, 500); assert.equal((more.body!.text as string).split('\n').length, 301);
  for (const bad of ['?lines=0', '?lines=2001', '?lines=01', '?lines=x', '?lines=5&lines=6', '?other=1']) assert.equal((await call(path + bad)).status, 400, bad);
  assert.equal((await call(path, true, 'POST')).status, 404);
  assert.equal((await call('/api/tasks/999/terminal')).status, 404);
  agent = undefined;
  assert.deepEqual((await call(path)).body, { state: 'none', status: 'running' });
  agent = 'heya-task-1-abc'; fail = true;
  assert.deepEqual(await call(path), { status: 503, body: { error: 'busy' } });
  assert.ok(logs.includes('app terminal: read failed')); assert.ok(!logs.join().includes('sk-fake-read-error'));
  // No viewer is kept: requests stop, reads stop.
  const count = reads.length; await delay(30); assert.equal(reads.length, count);
});
