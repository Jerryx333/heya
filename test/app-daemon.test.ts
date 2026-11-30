import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Server, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replyingHerdr } from './replying-herdr.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import { FileChannel } from '../src/channels/file/index.ts';
import type { Channel, InboundMessage, OutboundMessage } from '../src/channels/types.ts';
import { daemon } from '../src/daemon/index.ts';
import { status } from '../src/daemon/status.ts';
import { appCodeHash, Store } from '../src/store/index.ts';
import { call, deviceKey, issued, signedHeaders, stream, type DeviceKey, type Stream } from './app-helpers.ts';
import { waitFor } from './prelaunch-helpers.ts';

// Snowflake-like, so a leak would be easy to spot.
const OWNER = '480012345678901234';
const ownerDm = (id: string, content: string): InboundMessage => ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content });

// The real daemon in this process in agent mode, the Discord side a fake that
// records sends and hands over what a test pushes (with `file`, the file
// transport itself). With `app`, the config has an app section, built by the
// daemon (through `appChannel` when given); start() returns once it listens or
// the daemon has given up on it.
async function start(t: TestContext, options: { app?: { port: number }; appChannel?: (options: AppChannelOptions) => AppChannel; file?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-daemon-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['done'], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    agent: { kind: 'claude', runtime: 'hc' }, ...(options.app ? { app: options.app } : {}) }));
  const logs: string[] = [], failures: unknown[] = [], sent: OutboundMessage[] = [], inbox: InboundMessage[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args.join(' ')); });
  // The shutdown deadline must fail the test, not end this process.
  t.mock.method(process, 'exit', () => { throw new Error('Daemon shutdown deadline exceeded in test'); });
  const discord: Channel = {
    async receive(accept) { for (let message = inbox.shift(); message; message = inbox.shift()) await accept(message, 0); },
    async send(message) { sent.push(message); return { messageId: `discord-${sent.length}` }; },
    stop() {},
  };
  const before = new Set(process.listeners('SIGTERM'));
  let store: Store | undefined, app: AppChannel | undefined, ended = false;
  const running = daemon(home, { herdr: replyingHerdr(failures),
    channel: (config, daemonStore) => {
      store = daemonStore;
      if (!options.file) return discord;
      if (config.transport !== 'file') throw new Error('file transport expected');
      return new FileChannel(config, daemonStore);
    },
    appChannel: appOptions => (app = options.appChannel?.(appOptions) ?? new AppChannel(appOptions)) });
  void running.then(() => { ended = true; }, () => { ended = true; });
  const appSettled = () => !options.app || app?.port !== undefined || logs.some(line => line.startsWith('App channel could not listen'));
  await waitFor(() => (store && appSettled()) || ended);
  const stop = process.listeners('SIGTERM').find(listener => !before.has(listener)) as (() => void) | undefined;
  t.after(async () => {
    if (!ended) stop?.();
    await running.catch(() => {});
    rmSync(home, { recursive: true, force: true });
  });
  return { home, store: store!, app, logs, failures, sent, inbox, running, stop: stop!, ended: () => ended };
}

// An active device, as `heya app pair` leaves one.
function pairedDevice(store: Store): { id: string; key: DeviceKey } {
  const key = deviceKey(), id = randomBytes(16).toString('base64url'), code = randomBytes(24).toString('base64url');
  store.createAppPairing(appCodeHash(code), Date.now() + 300_000);
  store.claimAppPairing(appCodeHash(code), { id, name: 'Test iPhone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) });
  store.setAppDeviceStatus(id, 'active');
  return { id, key };
}
const signed = (device: { id: string; key: DeviceKey }, method: string, path: string, body?: string) =>
  signedHeaders(device.key, method, path, { device: device.id, timestamp: Date.now(), body });
// On port 0, past the startup guard, with short intervals.
const testApp = (options: AppChannelOptions) => new AppChannel({ ...options, config: { port: 0 }, startedAt: Date.now() - 120_000, pushMs: 20, statusMs: 50 });

test('app daemon: without an app section nothing listens on a port, and the owner\'s conversation is still recorded', { timeout: 30_000 }, async t => {
  const listen = t.mock.method(Server.prototype, 'listen');
  let built = 0;
  const d = await start(t, { appChannel: options => { built++; return new AppChannel(options); } });
  d.inbox.push(ownerDm('1300000000000000001', 'hello from discord'));
  await waitFor(() => d.failures.length > 0 || d.sent.some(message => message.content === 'agent reply'));
  assert.deepEqual(d.failures, []);
  assert.deepEqual(d.store.eventsAfter(0, 10).map(event => [event.kind, event.outlet, event.text]),
    [['in', OWNER, 'hello from discord'], ['session', '', ''], ['out', OWNER, 'agent reply']]);
  assert.equal(built, 0);
  // Only the hook socket, a path.
  assert.ok(listen.mock.calls.length > 0);
  assert.ok(listen.mock.calls.every(call => typeof call.arguments[0] === 'string'), 'no TCP listen');
});

test('app daemon: with an app section the daemon listens; for a minute signed requests get 503 starting; stopping closes the port', { timeout: 30_000 }, async t => {
  const d = await start(t, { app: { port: 8790 }, appChannel: options => new AppChannel({ ...options, config: { port: 0 } }) });
  const port = d.app!.port!, device = pairedDevice(d.store);
  assert.deepEqual((await call(port, 'GET', '/api/me')).json, { error: 'unauthorized' });
  const starting = await call(port, 'GET', '/api/me', signed(device, 'GET', '/api/me'));
  assert.deepEqual([starting.status, starting.json], [503, { error: 'starting' }]);
  assert.match(String(starting.headers['retry-after']), /^(?:[1-9]|[1-5][0-9]|6[01])$/);
  assert.ok(d.logs.includes(`app: listening on 127.0.0.1:${port}`));
  d.stop();
  await d.running;
  await assert.rejects(call(port, 'GET', '/api/me'), { code: 'ECONNREFUSED' });
});

test('app daemon: App and Discord messages go through the main session; each reply goes to its own channel and both show in the App', { timeout: 60_000 }, async t => {
  const d = await start(t, { app: { port: 8790 }, appChannel: testApp });
  const port = d.app!.port!, device = pairedDevice(d.store);
  const appSends = t.mock.method(d.app!, 'send');
  const events: Stream = await stream(port, '/api/events', signed(device, 'GET', '/api/events'));
  t.after(() => events.close());
  // hello and the snapshots, alerts among them: nothing stops Claude. The start
  // refreshes the Agent catalog's models, a settings change the App hears of.
  await waitFor(() => events.frames().length === 8);
  assert.ok(events.frames().some(frame => frame.event === 'settings'));
  assert.deepEqual(events.frames().find(frame => frame.event === 'alerts')?.data, { alerts: [] });
  // From the App: answered in the App, over the event stream.
  const clientId = randomUUID(), body = JSON.stringify({ clientId, text: '帮我看看今天的日程' });
  const accepted = await call(port, 'POST', '/api/messages', signed(device, 'POST', '/api/messages', body), body);
  assert.deepEqual([accepted.status, accepted.json], [200, { requestId: `app:${clientId}` }]);
  // A reply says how long its turn took, a real time here.
  const shown = () => events.events().map(({ id: _, createdAt, took, ...event }) => {
    assert.equal(typeof createdAt, 'number');
    assert.equal(typeof took, event.type === 'reply' ? 'number' : 'undefined');
    return event;
  });
  // The event is pushed once the reply is written; the delivery follows on its own.
  await waitFor(() => d.failures.length > 0 || (shown().some(event => event.kind === 'out' && event.outlet === 'app') && appSends.mock.calls.length > 0));
  assert.deepEqual(d.failures, []);
  // The main session starts for the first message, without a divider in the chat.
  assert.deepEqual(shown(), [
    { kind: 'in', outlet: 'app', text: '帮我看看今天的日程', via: 'app', clientId },
    { kind: 'out', outlet: 'app', text: 'agent reply', type: 'reply', category: 'chatter' },
  ]);
  // From the Discord DM: answered in Discord, shown in the App, never sent through it.
  d.inbox.push(ownerDm('1300000000000000002', 'hello from discord'));
  await waitFor(() => d.failures.length > 0 || (shown().length === 4 && d.sent.length > 0));
  assert.deepEqual(d.failures, []);
  assert.deepEqual(shown().slice(2), [
    { kind: 'in', outlet: 'discord-dm', text: 'hello from discord', via: 'discord' },
    { kind: 'out', outlet: 'discord-dm', text: 'agent reply', type: 'reply', category: 'chatter' },
  ]);
  assert.deepEqual(d.sent.map(message => [message.to, message.content]), [[OWNER, 'agent reply']]);
  assert.deepEqual(appSends.mock.calls.map(call => [call.arguments[0].to, call.arguments[0].content]), [['app', 'agent reply']]);
  // History tells the same story, newest first.
  const state = await call(port, 'GET', '/api/status', signed(device, 'GET', '/api/status'));
  assert.equal(state.status, 200);
  assert.equal((state.json as { session: { status: string } }).session.status, 'active');
  const tasks = await call(port, 'GET', '/api/tasks', signed(device, 'GET', '/api/tasks'));
  assert.deepEqual([tasks.status, tasks.json], [200, { tasks: [] }]);
  const history = await call(port, 'GET', '/api/history', signed(device, 'GET', '/api/history'));
  assert.deepEqual((history.json as { events: unknown[] }).events, [...events.events()].reverse());
  // No Discord ID, key, nonce or signature in any response or log.
  const text = [events.text, history.text, accepted.text, ...d.logs].join('\n');
  for (const secret of [OWNER, '1300000000000000002', device.key.publicKey, ...device.key.secrets, ...issued])
    assert.equal(text.includes(secret), false, 'a secret reached a response or a log');
  d.stop();
  await d.running;
  await events.done;
});

test('app daemon: when the App port is taken the daemon runs on without the App; Discord works and lastError says why', { timeout: 30_000 }, async t => {
  const blocker = createServer();
  await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => blocker.close(() => resolve())));
  const { port } = blocker.address() as AddressInfo;
  const d = await start(t, { app: { port }, file: true });
  const hint = `App channel could not listen on port ${port}`;
  assert.equal(d.ended(), false);
  assert.equal(d.app?.port, undefined);
  // The file transport takes an owner DM in and sends the agent's reply out.
  writeFileSync(join(d.home, 'inbox'), `${JSON.stringify({ id: '1300000000000000005', authorId: OWNER, dm: true, content: 'hello' })}\n`);
  const replies = () => {
    let text = '';
    try { text = readFileSync(join(d.home, 'outbox'), 'utf8'); } catch { /* Nothing sent yet. */ }
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as OutboundMessage).filter(message => message.content === 'agent reply');
  };
  await waitFor(() => d.failures.length > 0 || replies().length > 0);
  assert.deepEqual(d.failures, []);
  assert.deepEqual(replies().map(message => message.to), [OWNER]);
  const now = status(d.home);
  assert.deepEqual([now.running, now.lastError], [true, hint]);
  assert.ok(d.logs.includes(`${hint}; running without the App`));
  assert.ok(!d.logs.some(line => line.includes('EADDRINUSE') || line.includes('app: listening')));
  d.stop();
  await d.running;
  assert.equal(status(d.home).running, false);
});
