import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimitError, DiscordAPIError } from '@discordjs/rest';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiscordChannel, DISCORD_RECONNECT_DEADLINE_MS, INBOUND_QUEUE_LIMIT, REJECTION_LOG_LIMIT, discordOptions, classifyDiscordSendError, type ApprovalButtons, type DiscordInteraction, type DiscordClient, type DiscordEvents } from '../src/channels/discord/index.ts';
import { ChannelFatalError, PermanentSendError, TransientSendError, UnknownSendError } from '../src/channels/types.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import { readConfig, type DiscordConfig } from '../src/config/index.ts';
import { resolveDiscordToken } from '../src/config/key.ts';
import { daemon } from '../src/daemon/index.ts';
import { Store, counts } from '../src/store/index.ts';
import { deliver } from '../src/outbox/index.ts';

const secret = 'fake-discord-token-581ad';
const config: DiscordConfig = { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_UNIT_DISCORD_TOKEN' };
const message = { to: '111', content: 'reply', replyTo: 'm1', chunk: 0, chunks: 1 };
class FakeClient implements DiscordClient {
  userId = 'bot'; destroyed = false; error: unknown; loginError: unknown;
  sends: { userId: string; content: string; components?: ApprovalButtons }[] = [];
  listeners = new Map<keyof DiscordEvents, ((...args: never[]) => void)[]>();
  on<K extends keyof DiscordEvents>(event: K, listener: (...args: DiscordEvents[K]) => void) {
    this.listeners.set(event, [...this.listeners.get(event) ?? [], listener as (...args: never[]) => void]);
  }
  emit<K extends keyof DiscordEvents>(event: K, ...args: DiscordEvents[K]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args as never[]);
  }
  async login(_token: string) { if (this.loginError) throw this.loginError; this.emit('ready'); }
  async sendDM(userId: string, content: string, components?: ApprovalButtons) {
    this.sends.push({ userId, content, ...(components ? { components } : {}) });
    if (this.error) throw this.error;
    return { id: `dm-${this.sends.length}` };
  }
  async sendChannel(channelId: string, content: string, components?: ApprovalButtons) {
    this.sends.push({ userId: `channel:${channelId}`, content, ...(components ? { components } : {}) });
    return { id: `ch-${this.sends.length}` };
  }
  async react(_channelId: string, _messageId: string, _emoji: string) {}
  destroy() { this.destroyed = true; }
}
function fixture(t: TestContext, now?: () => number) {
  const home = mkdtempSync(join(tmpdir(), 'heya-discord-'));
  const store = new Store(join(home, 'heya.db'));
  const client = new FakeClient(), logs: string[] = [];
  const channel = new DiscordChannel(config, client, line => logs.push(line), store, now);
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store, client, channel, logs };
}

test('Discord subscribes only to DM intent and Channel partial, with REST retries disabled', () => {
  // Numeric values are Discord gateway protocol constants; no SDK import outside the adapter.
  assert.deepEqual(discordOptions.intents, [4096]);
  assert.deepEqual(discordOptions.partials, [1]);
  assert.equal(discordOptions.rest.retries, 0);
  assert.equal(discordOptions.rest.rejectOnRateLimit(), true);
});
test('Discord connection deadline rejects receive at five minutes and logs fatal once', async t => {
  let now = 0;
  const { client, channel, logs } = fixture(t, () => now);
  client.emit('ready');
  client.emit('error', new Error(secret));
  now = 299_000;
  client.emit('error', new Error(secret)); // Repeated errors must not reset the deadline.
  await channel.receive(async () => {});
  now = DISCORD_RECONNECT_DEADLINE_MS;
  const fatal = (error: unknown) => error instanceof ChannelFatalError && error.message === 'Discord connection lost; restarting';
  await assert.rejects(channel.receive(async () => {}), fatal);
  await assert.rejects(channel.receive(async () => {}), fatal);
  assert.deepEqual(logs.filter(line => line.includes('Discord connection lost')), ['1970-01-01T00:05:00.000Z Discord connection lost; restarting']);
  assert.ok(!logs.join('').includes(secret));
});
test('Discord connected event clears the reconnect deadline', async t => {
  let now = 0;
  const { client, channel } = fixture(t, () => now);
  client.emit('ready');
  client.emit('error', new Error(secret));
  now = 240_000;
  client.emit('connected');
  now += 600_000;
  await channel.receive(async () => {});
  client.emit('disconnect', 1006);
  now += DISCORD_RECONNECT_DEADLINE_MS;
  await assert.rejects(channel.receive(async () => {}), ChannelFatalError);
});
test('Discord construction starts no deadline; first error starts it and ready clears it', async t => {
  let now = 0;
  const { client, channel } = fixture(t, () => now);
  now += 600_000;
  await channel.receive(async () => {});
  client.emit('error', new Error(secret));
  now += 299_000;
  await channel.receive(async () => {});
  client.emit('ready');
  now += 600_000;
  await channel.receive(async () => {});
});
test('Discord connection errors log safe categories once per minute with suppressed count and ISO timestamp', t => {
  let now = 0;
  const { client, logs } = fixture(t, () => now);
  const error = Object.assign(new Error(secret), { code: 'ECONNRESET' });
  for (let i = 0; i < 1000; i++) client.emit('error', error);
  assert.deepEqual(logs, ['1970-01-01T00:00:00.000Z Discord connection error (ECONNRESET)']);
  now = 59_999;
  assert.equal(logs.length, 1);
  now = 60_000;
  client.emit('error', error);
  assert.equal(logs[1], '1970-01-01T00:01:00.000Z Discord connection error (ECONNRESET) (+999 suppressed)');
  for (const [value, category] of [[{ code: 1006 }, '1006'], [{ name: 'AbortError' }, 'AbortError'], [{ code: 'bad code', name: 'bad name' }, 'unknown'], [{ name: 'x'.repeat(41) }, 'unknown'], [{ message: secret }, 'unknown']] as const) {
    now += 60_000;
    client.emit('error', value);
    assert.equal(logs.at(-1), `${new Date(now).toISOString()} Discord connection error (${category})`);
  }
  assert.ok(!logs.join('').includes(secret));
});
test('Discord metadata records connection transitions only with ISO since', t => {
  let now = 0;
  const { client, store } = fixture(t, () => now);
  const changes = () => store.db.prepare('SELECT total_changes() AS n').get()!.n;
  assert.equal(store.readMetadata('discord'), undefined);
  client.emit('ready');
  assert.deepEqual(store.readMetadata('discord'), { connected: true, since: '1970-01-01T00:00:00.000Z' });
  const before = changes();
  now = 1000;
  client.emit('connected');
  assert.equal(changes(), before);
  client.emit('error', new Error(secret));
  assert.deepEqual(store.readMetadata('discord'), { connected: false, since: '1970-01-01T00:00:01.000Z' });
  const disconnected = changes();
  now = 2000;
  client.emit('error', new Error(secret));
  client.emit('disconnect', 1006);
  assert.equal(changes(), disconnected);
  assert.deepEqual(store.readMetadata('discord'), { connected: false, since: '1970-01-01T00:00:01.000Z' });
  client.emit('connected');
  assert.deepEqual(store.readMetadata('discord'), { connected: true, since: '1970-01-01T00:00:02.000Z' });
});
test('Discord metadata failure stays inside gateway callback and logs one safe line', async t => {
  let now = 0;
  const { client, channel, store, logs } = fixture(t, () => now);
  t.mock.method(store, 'metadata', () => { throw new Error(secret); });
  assert.doesNotThrow(() => client.emit('connected'));
  assert.deepEqual(logs, ['1970-01-01T00:00:00.000Z Discord connection metadata write failed']);
  client.emit('connected');
  assert.equal(logs.length, 1);
  assert.doesNotThrow(() => client.emit('disconnect', 1006));
  now = DISCORD_RECONNECT_DEADLINE_MS;
  await assert.rejects(channel.receive(async () => {}), ChannelFatalError);
  assert.ok(!logs.join('').includes(secret));
});
test('Discord gateway feeds stable IDs into owner guard and durable dedup; no history fetch', async t => {
  const { client, channel, store, logs } = fixture(t);
  await channel.start(secret);
  const input = { id: 'm1', authorId: '111', dm: true, content: 'hi' };
  client.emit('message', { ...input, id: 'guild', dm: false });
  client.emit('message', { ...input, id: 'self', authorId: 'bot' });
  client.emit('message', { ...input, id: 'other', authorId: '222' });
  client.emit('message', input);
  client.emit('message', input);
  const accepted: unknown[] = [];
  await channel.receive(async (m, offset) => {
    assert.equal(offset, 0);
    await acceptMessage(m, '111', store, { async submit(msg) { accepted.push(msg); } }, line => logs.push(line));
  });
  assert.deepEqual(accepted, [{ ...input, requestId: 'discord:m1' }]);
  assert.equal(store.hasRequest('discord:other'), false);
  // New adapter receives only live events; an empty fake is never asked for history.
  const restarted = new DiscordChannel(config, new FakeClient(), line => logs.push(line));
  await restarted.receive(async () => { assert.fail('unexpected history'); });
  await restarted.close();
  await channel.close(); await channel.close();
  client.emit('message', { ...input, id: 'after-stop' });
  await channel.receive(async () => { assert.fail('message after stop'); });
  assert.equal(client.destroyed, true);
  assert.ok(!logs.join('').includes(secret));
});
test('Discord outbox sends every persisted chunk in order to owner DM', async t => {
  const { store, channel, client } = fixture(t);
  store.enqueue('reply', { ...message, content: 'x'.repeat(4500) });
  for (let i = 0; i < 3; i++) await deliver(store, channel, 100, 0);
  assert.deepEqual(client.sends.map(m => [m.userId, m.content.length]), [['111', 2000], ['111', 2000], ['111', 500]]);
  assert.equal(counts(store.db).sent, 3);
  await assert.rejects(channel.send({ ...message, to: '222' }), PermanentSendError);
  assert.equal(client.sends.length, 3);
});
test('Discord API 429 returns retry_after to outbox without immediate retries', async t => {
  const { store, channel, client, home } = fixture(t);
  client.error = new DiscordAPIError({ message: secret, code: 0, retry_after: 2.5 } as never, 0, 429, 'POST', 'https://discord.invalid', {});
  store.enqueue('reply', message);
  await deliver(store, channel, 100, 0, () => 0);
  assert.equal(store.due(2499).length, 0);
  assert.equal(store.due(2500).length, 1);
  await deliver(store, channel, 100, 2499);
  assert.equal(client.sends.length, 1);
  client.error = undefined;
  await deliver(store, channel, 100, 2500);
  assert.equal(client.sends.length, 2);
  assert.equal(counts(store.db).sent, 1);
  const sdkError = classifyDiscordSendError(rateLimit(3210));
  assert.ok(sdkError instanceof TransientSendError);
  assert.equal(sdkError.retryAfterMs, 3210);
  assert.ok(!readFileSync(join(home, 'heya.db')).includes(Buffer.from(secret)));
});
test('Discord timeouts and disconnected sends become unknown and are never resent', async t => {
  for (const error of [{ name: 'AbortError' }, { code: 'ETIMEDOUT' }, { code: 'ECONNRESET' }, { code: 'UND_ERR_SOCKET' }, { status: 503 }]) {
    assert.ok(classifyDiscordSendError(error) instanceof UnknownSendError);
  }
  const { store, channel, client, home } = fixture(t);
  client.error = Object.assign(new Error(secret), { code: 'ETIMEDOUT' });
  store.enqueue('reply', message);
  await deliver(store, channel, 100, 0);
  await deliver(store, channel, 100, 1e12);
  const reopened = new Store(join(home, 'heya.db'));
  try { await deliver(reopened, channel, 100, 1e12); } finally { reopened.close(); }
  assert.equal(client.sends.length, 1);
  assert.equal(counts(store.db).unknown, 1);
  assert.ok(!readFileSync(join(home, 'heya.db')).includes(Buffer.from(secret)));
});
test('Discord permanent 4xx fails immediately and blocks later FIFO chunks', async t => {
  const { store, channel, client } = fixture(t);
  client.error = new DiscordAPIError({ message: secret, code: 50013 }, 50013, 403, 'POST', 'https://discord.invalid', {});
  store.enqueue('reply', { ...message, content: 'x'.repeat(2001) });
  await deliver(store, channel, 100, 0);
  await deliver(store, channel, 100, 1e12);
  assert.equal(client.sends.length, 1);
  assert.deepEqual(counts(store.db), { pending: 1, sent: 0, unknown: 0, failed: 1 });
  for (const status of [400, 401, 403, 404]) assert.ok(classifyDiscordSendError({ status }) instanceof PermanentSendError);
});
test('Discord logs ready/disconnect safely; invalid authentication terminates receive with check-token hint', async t => {
  const { client, channel, logs } = fixture(t);
  await channel.start(secret);
  client.emit('error', new Error(secret));
  client.emit('disconnect', 1006);
  await channel.receive(async () => {});
  client.emit('disconnect', 4004);
  await assert.rejects(channel.receive(async () => {}), (error: unknown) =>
    error instanceof ChannelFatalError && error.message === 'Discord authentication failed: please check token');
  assert.ok(logs.some(line => /^\S+Z Discord ready$/.test(line)));
  assert.ok(logs.some(line => /^\S+Z Discord disconnect$/.test(line)));
  assert.ok(!logs.join('').includes(secret));
  const invalid = new FakeClient(); invalid.loginError = Object.assign(new Error(secret), { code: 'TokenInvalid' });
  const other = new DiscordChannel(config, invalid, line => logs.push(line));
  await assert.rejects(other.start(secret), (error: Error) => {
    assert.ok(error instanceof ChannelFatalError);
    assert.match(error.message, /please check token/); assert.ok(!error.message.includes(secret)); return true;
  });
  other.stop();
  assert.ok(!logs.join('').includes(secret));
});
test('Discord token configuration and shared resolver validate sources and suppress command output', async t => {
  const { home } = fixture(t);
  const write = (discord: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] }, discord }));
  for (const source of [{ tokenEnv: 'HEYA_UNIT_DISCORD_TOKEN' }, { tokenCommand: ['security', 'find-generic-password', '-s', 'heya-discord', '-w'] }]) {
    write({ transport: 'discord', ownerUserId: '111', ...source });
    assert.equal(readConfig(home).discord.transport, 'discord');
  }
  for (const source of [{}, { tokenEnv: 'ENV', tokenCommand: ['node'] }, { tokenEnv: secret }, { tokenCommand: [] }, { tokenCommand: [secret, 1] }]) {
    write({ transport: 'discord', ownerUserId: '111', ...source });
    assert.throws(() => readConfig(home), (error: Error) => { assert.ok(!error.message.includes(secret)); return true; });
  }
  const previous = process.env.HEYA_UNIT_DISCORD_TOKEN;
  try {
    delete process.env.HEYA_UNIT_DISCORD_TOKEN;
    await assert.rejects(resolveDiscordToken(config), /HEYA_UNIT_DISCORD_TOKEN/);
    process.env.HEYA_UNIT_DISCORD_TOKEN = ' ';
    await assert.rejects(resolveDiscordToken(config), /HEYA_UNIT_DISCORD_TOKEN/);
    process.env.HEYA_UNIT_DISCORD_TOKEN = ` ${secret}\n`;
    assert.equal(await resolveDiscordToken(config), secret);
  } finally { if (previous === undefined) delete process.env.HEYA_UNIT_DISCORD_TOKEN; else process.env.HEYA_UNIT_DISCORD_TOKEN = previous; }
  const command = (code: string): DiscordConfig => ({ transport: 'discord', ownerUserId: '111', tokenCommand: [process.execPath, '-e', code, secret] });
  assert.equal(await resolveDiscordToken(command('process.stdout.write(process.argv[1])')), secret);
  for (const code of ['console.log(process.argv[1]); console.error(process.argv[1]); process.exit(1)', 'process.exit(0)']) {
    await assert.rejects(resolveDiscordToken(command(code)), (error: Error) => {
      assert.match(error.message, /Discord token unavailable: command node/); assert.ok(!error.message.includes(secret)); return true;
    });
  }
});
test('Discord daemon missing token retries before locking or installing signal handlers, offline', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-discord-retry-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const source of [{ tokenEnv: 'HEYA_UNIT_MISSING_DISCORD' }, { tokenCommand: [process.execPath, '-e', 'console.error(process.argv[1]); process.exit(1)', secret] }]) {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] }, discord: { transport: 'discord', ownerUserId: '111', ...source } }));
    const previous = process.env.HEYA_UNIT_MISSING_DISCORD;
    delete process.env.HEYA_UNIT_MISSING_DISCORD;
    const signals = ['SIGTERM', 'SIGINT'] as const;
    const handlers = signals.map(signal => process.listeners(signal));
    const logs: string[] = [], stop = new Error('stop injected retry');
    try {
      await assert.rejects(daemon(home, { tokenRetry: {
        now: () => Date.parse('2026-10-19T00:00:00Z'), log: line => logs.push(line),
        sleep: async ms => {
          assert.equal(ms, 10_000);
          assert.ok(!existsSync(join(home, 'daemon.lock')));
          assert.ok(!existsSync(join(home, 'heya.db')));
          signals.forEach((signal, i) => assert.deepEqual(process.listeners(signal), handlers[i]));
          throw stop;
        },
      } }), error => error === stop);
    } finally {
      if (previous === undefined) delete process.env.HEYA_UNIT_MISSING_DISCORD;
      else process.env.HEYA_UNIT_MISSING_DISCORD = previous;
    }
    assert.deepEqual(logs, [`[2026-10-19T00:00:00.000Z] Discord token unavailable: ${source.tokenEnv ? 'environment HEYA_UNIT_MISSING_DISCORD' : 'command node'}`]);
    assert.ok(!logs.join('').includes(secret));
  }
});

function rateLimit(retryAfter: number) {
  return new RateLimitError({ timeToReset: retryAfter, limit: 1, method: 'POST', hash: 'bucket',
    url: 'https://discord.invalid/channels/111/messages', route: '/channels/:id/messages',
    majorParameter: '111', global: false, retryAfter, sublimitTimeout: 0, scope: 'user' });
}
test('real REST RateLimitError has a route name and retries using milliseconds', async t => {
  const { store, channel, client } = fixture(t);
  client.error = rateLimit(3210);
  assert.equal((client.error as Error).name, 'RateLimitError[/channels/:id/messages]');
  assert.equal('status' in (client.error as object), false);
  store.enqueue('reply', message);
  await deliver(store, channel, 100, 0, () => 0);
  assert.equal(store.due(3209).length, 0);
  assert.equal(store.due(3210).length, 1);
  const classified = classifyDiscordSendError(client.error);
  assert.ok(!classified.message.includes(secret));
});
test('gateway rejects before queueing and logs at most ten rejections per minute', t => {
  const { client, channel, logs } = fixture(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (let i = 0; i < 1000; i++) client.emit('message', { id: secret, authorId: secret, dm: true, content: secret });
  client.emit('message', { id: 'guild', authorId: '111', dm: false, content: secret });
  assert.equal(channel.queue.length, 0);
  assert.equal(channel.rejectedMessages, 1001);
  assert.equal(logs.length, REJECTION_LOG_LIMIT);
  assert.ok(!logs.join('').includes(secret));
  t.mock.method(Date, 'now', () => now + 60_000);
  client.emit('message', { id: 'later', authorId: 'other', dm: true, content: secret });
  assert.equal(logs.length, REJECTION_LOG_LIMIT + 1);
});
test('gateway caps queue, drops oldest, and preserves messages arriving during admission', async t => {
  const { client, channel, logs } = fixture(t);
  const emit = (id: number) => client.emit('message', { id: String(id), authorId: '111', dm: true, content: secret });
  await channel.start(secret);
  for (let i = 0; i < INBOUND_QUEUE_LIMIT + 2; i++) emit(i);
  assert.equal(channel.queue.length, INBOUND_QUEUE_LIMIT);
  assert.equal(channel.queue[0].id, '2');
  assert.equal(logs.filter(l => l.includes('oldest message dropped')).length, 1);
  const accepted: string[] = [];
  await channel.receive(async m => {
    accepted.push(m.id);
    if (m.id === '2') emit(INBOUND_QUEUE_LIMIT + 2);
  });
  assert.deepEqual(accepted, Array.from({ length: INBOUND_QUEUE_LIMIT }, (_, i) => String(i + 2)));
  assert.equal(channel.queue.length, 1);
  assert.equal(channel.queue[0].id, String(INBOUND_QUEUE_LIMIT + 2));
  assert.ok(!logs.join('').includes(secret));
});
test('close waits for destroy exactly once and handles rejected destruction privately', async t => {
  const { client, channel, logs } = fixture(t);
  let resolve!: () => void;
  let calls = 0;
  t.mock.method(client, 'destroy', () => { calls++; return new Promise<void>(r => { resolve = r; }); });
  let done = false;
  const first = channel.close();
  const second = channel.close();
  assert.equal(first, second);
  void first.then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(channel.stopped, true);
  assert.equal(calls, 1);
  resolve();
  await first;
  const failing = new FakeClient();
  t.mock.method(failing, 'destroy', async () => { throw new Error(secret); });
  const failedChannel = new DiscordChannel(config, failing, line => logs.push(line));
  await failedChannel.close();
  assert.ok(logs.some(line => /^\S+Z Discord close failed$/.test(line)));
  assert.ok(!logs.join('').includes(secret));
});

function interaction(customId: string, owner = '111') {
  const replies: unknown[] = [], updates: unknown[] = [];
  let confirmed = 0;
  const value: DiscordInteraction = {
    customId, user: { id: owner }, isButton: () => true,
    async deferUpdate() { confirmed = Date.now(); },
    async reply(payload) { confirmed = Date.now(); replies.push(payload); },
    async editReply(payload) { confirmed = Date.now(); updates.push(payload); },
  };
  return { value, replies, updates, confirmed: () => confirmed };
}
test('H5 persisted approval outbox attaches approve and reject buttons', async t => {
  const { store, channel, client } = fixture(t);
  const row = store.createApproval('buttons', 'send', {}, '111', 60_000);
  await deliver(store, channel, 100);
  assert.deepEqual(client.sends[0].components, [{ type: 1, components: [
    { type: 2, style: 3, custom_id: `heya:approve:${row.id}`, label: '批准' },
    { type: 2, style: 4, custom_id: `heya:reject:${row.id}`, label: '拒绝' },
  ] }]);
});
for (const decision of ['approve', 'reject']) test(`H5 owner ${decision} confirms gateway interaction and removes buttons`, async t => {
  const { store, client, channel, logs } = fixture(t);
  const row = store.createApproval(decision, 'send', {}, '111', 60_000);
  const i = interaction(`heya:${decision}:${row.id}`), start = Date.now();
  client.emit('interaction', i.value);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(i.confirmed() - start < 3000);
  assert.equal(store.approval(row.id)!.status, decision === 'approve' ? 'approved' : 'rejected');
  assert.deepEqual(i.updates, [{ content: `${store.approvalMessage(row.id)}\n\n${decision === 'approve' ? '✅ 已批准' : '❌ 已拒绝'}`, components: [] }]);
  // The log names the button Discord reported, for checking a disputed decision later.
  assert.deepEqual(logs.filter(line => line.includes('approval button')).map(line => line.replace(/^\S+ /, '')),
    [`Discord approval button ${decision} ${row.id.slice(0, 8)}: decided`]);
  await channel.receive(async () => assert.fail('approval entered conversation'));
});
test('H5 non-owner gets ephemeral rejection without changing records or leaking secrets', async t => {
  const { store, channel, logs } = fixture(t);
  const row = store.createApproval('unauthorized', 'send', {}, '111', 60_000);
  const before = store.db.prepare('SELECT total_changes() AS n').get()!.n;
  const i = interaction(`heya:approve:${row.id}`, secret);
  await channel.handleInteraction(i.value, store);
  assert.deepEqual(i.replies, [{ content: '无权操作', flags: 64 }]);
  assert.equal(store.db.prepare('SELECT total_changes() AS n').get()!.n, before);
  assert.equal(store.approval(row.id)!.status, 'pending');
  assert.ok(!JSON.stringify([i.replies, logs]).includes(secret));
});
test('H5 unknown, expired, processed and invalid IDs confirm without approval', async t => {
  const { store, channel } = fixture(t);
  const expired = store.createApproval('expired', 'send', {}, '111', 1, 0);
  const used = store.createApproval('processed', 'send', {}, '111', 60_000);
  store.decideApproval(used.id, 'reject', '111', '111');
  // Decided before decisions were kept (phase 2a): nothing says how it ended.
  const old = store.createApproval('old', 'send', {}, '111', 60_000);
  store.decideApproval(old.id, 'approve', '111', '111');
  store.db.prepare('DELETE FROM outbox_edits WHERE targetId=(SELECT id FROM outbox WHERE approvalId=?)').run(old.id);
  // A late press shows what was decided, as the message's edit does (the press
  // itself may find the approval expired); only an old message gets the plain line.
  const results = new Map([[expired.id, '⌛ 过期没批，这条命令没有执行'], [used.id, '❌ 已拒绝'], [old.id, '已过期或已处理']]);
  for (const id of ['0'.repeat(32), expired.id, used.id, old.id, 'invalid']) {
    const i = interaction(`heya:approve:${id}`);
    await channel.handleInteraction(i.value, store);
    const original = store.approvalMessage(id);
    assert.equal(Boolean(original), results.has(id));
    assert.deepEqual(i.updates, [{ content: original ? `${original}\n\n${results.get(id)}` : '已过期或已处理', components: [] }]);
  }
  assert.equal(store.approval(expired.id)!.status, 'expired');
  assert.equal(store.approval(used.id)!.status, 'rejected');
  assert.equal(store.approval(old.id)!.status, 'approved');
});
test('H5 other prefixes and non-button interactions are ignored', async t => {
  const { channel, store } = fixture(t);
  for (const i of [interaction('other:approve:abc'), interaction('heya:approve:abc')]) {
    if (i.value.customId.startsWith('heya:')) i.value.isButton = () => false;
    await channel.handleInteraction(i.value, store);
    assert.deepEqual([i.replies, i.updates], [[], []]);
  }
});

test('agent questions: buttons in owner DM or home channel, owner presses edit the message, platform IDs recorded', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-discord-'));
  const store = new Store(join(home, 'heya.db'));
  const client = new FakeClient();
  const channel = new DiscordChannel({ ...config, allowedChannelIds: ['12345678901234567'] }, client, () => {}, store);
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const question = store.createAgentQuestion({ callId: 'agent:1:s:q', logical: 'main', destination: 'channel:12345678901234567', kind: 'ask',
    questions: [{ question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true }] }, 60_000);
  const plan = store.createAgentQuestion({ callId: 'agent:1:s:p', logical: 'main', destination: '111', kind: 'plan',
    questions: [{ question: '计划', options: [], multiSelect: false }] }, 60_000);
  await deliver(store, channel, 100);
  assert.deepEqual(client.sends.map(send => send.userId), ['channel:12345678901234567', '111']);
  assert.deepEqual(client.sends[0].components, [{ type: 1, components: [
    { type: 2, style: 2, custom_id: `heya:act:q:${question.id}:0:0`, label: 'A' },
    { type: 2, style: 2, custom_id: `heya:act:q:${question.id}:0:1`, label: 'B' },
    { type: 2, style: 3, custom_id: `heya:act:q:${question.id}:0:done`, label: '完成' },
  ] }]);
  assert.deepEqual(client.sends[1].components![0].components.map(button => [button.style, button.label]), [[3, '批准'], [2, '继续规划']]);
  assert.deepEqual(store.db.prepare('SELECT platformId FROM outbox ORDER BY id').all().map(row => row.platformId), ['ch-1', 'dm-2']);

  const stranger = interaction(`heya:act:q:${question.id}:0:0`, secret);
  await channel.handleInteraction(stranger.value, store);
  assert.deepEqual(stranger.replies, [{ content: '无权操作', flags: 64 }]);
  const toggle = interaction(`heya:act:q:${question.id}:0:1`);
  await channel.handleInteraction(toggle.value, store);
  const [edited] = toggle.updates as { content: string; components: ApprovalButtons }[];
  assert.match(edited.content, /当前已选：B$/);
  assert.equal(edited.components[0].components[1].label, '✓ B');
  assert.equal(edited.components[0].components[1].style, 1);
  const done = interaction(`heya:act:q:${question.id}:0:done`);
  await channel.handleInteraction(done.value, store);
  assert.deepEqual((done.updates[0] as { components: unknown }).components, []);
  assert.equal(store.agentQuestion(question.id)!.status, 'answered');
  // Late: an unknown question gets the plain line; the answered one shows its answer, as its edit does.
  for (const [id, shown] of [[`q:${'0'.repeat(32)}:0:approve`, { content: '已过期或已处理', components: [] }],
    ['q:bad', { content: '已过期或已处理', components: [] }], [`q:${question.id}:0:0`, done.updates[0]]] as const) {
    const late = interaction(`heya:act:${id}`);
    await channel.handleInteraction(late.value, store);
    assert.deepEqual(late.updates, [shown]);
  }
  assert.match((done.updates[0] as { content: string }).content, /\n\n✅ 已回答：B$/);
  assert.equal(store.agentQuestion(plan.id)!.status, 'pending');
});

test('agent questions: presses on one message apply and edit in order even when an edit is slow', async t => {
  const { store, channel } = fixture(t);
  const question = store.createAgentQuestion({ callId: 'agent:1:s:o', logical: 'main', destination: '111', kind: 'ask',
    questions: [{ question: '选哪些？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true }] }, 60_000);
  const order: string[] = [];
  let release!: () => void;
  const slow = interaction(`heya:act:q:${question.id}:0:0`);
  slow.value.editReply = async payload => { order.push('slow:start'); await new Promise<void>(resolve => { release = resolve; }); order.push(`slow:${payload.content.split('\n').at(-1)}`); };
  const fast = interaction(`heya:act:q:${question.id}:0:done`);
  fast.value.editReply = async payload => { order.push(`fast:${payload.content.split('\n').at(-1)}`); };
  const first = channel.handleInteraction(slow.value, store);
  await new Promise(resolve => setImmediate(resolve));
  const second = channel.handleInteraction(fast.value, store);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(order, ['slow:start'], 'the later press waits for the earlier edit');
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['slow:start', 'slow:当前已选：A', 'fast:✅ 已回答：A']);
  assert.equal(store.agentQuestion(question.id)!.status, 'answered');
});

test('Discord progress display: edit and typing reach only allowed destinations, failures are classified', async t => {
  const { client, channel } = fixture(t);
  const edits: unknown[] = [], typing: unknown[] = [];
  let failure: unknown;
  Object.assign(client, {
    editMessage: async (target: unknown, id: string, content: string) => { if (failure) throw failure; edits.push([target, id, content]); },
    typing: async (target: unknown) => { typing.push(target); },
  });
  await channel.edit('111', 'm1', '⏳ 还在做');
  await channel.typing('111');
  assert.deepEqual(edits, [[{ userId: '111' }, 'm1', '⏳ 还在做']]);
  assert.deepEqual(typing, [{ userId: '111' }]);
  await assert.rejects(channel.edit('channel:555', 'm1', 'x'), PermanentSendError);
  await assert.rejects(channel.typing('222'), PermanentSendError);
  failure = Object.assign(new Error('rate'), { status: 429, retry_after: 1 });
  await assert.rejects(channel.edit('111', 'm1', 'x'), TransientSendError);
});
