import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DiscordChannel, type DiscordMessage } from '../src/channels/discord/index.ts';
import type { DiscordConfig } from '../src/config/index.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

const config: DiscordConfig = {
  transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_UNIT_DISCORD_TOKEN',
  allowedChannelIds: ['shared', 'home'], homeChannelId: 'home',
};
const message: DiscordMessage = { id: 'm1', authorId: '111', dm: true, content: 'hi' };
function fixture(t: TestContext, now: () => number = () => 0) {
  const client = new FakeDiscord(), logs: string[] = [];
  const channel = new DiscordChannel(config, client, line => logs.push(line), undefined, now);
  t.after(() => channel.close());
  return { client, channel, logs };
}
async function receive(channel: DiscordChannel) {
  const messages: InboundMessage[] = [];
  await channel.receive(async (value, offset) => { assert.equal(offset, 0); messages.push(value); });
  return messages;
}

test('owner DM reacts once using raw channel ID without putting it in the queue', async t => {
  const { client, channel } = fixture(t);
  client.emit('message', message, 'dm-channel');
  assert.deepEqual(client.reactions, [{ channelId: 'dm-channel', messageId: 'm1', emoji: '👀' }]);
  assert.deepEqual(await receive(channel), [{ ...message, requestId: 'discord:m1' }]);
  await channel.send({ to: '111', content: 'reply', replyTo: 'm1', chunk: 0, chunks: 1 });
  assert.deepEqual(client.sends, ['reply']);
  assert.equal(client.reactions.length, 1);
});

test('rejected non-owner and bot messages never react or enter the queue', async t => {
  const { client, channel } = fixture(t);
  client.emit('message', { ...message, authorId: 'other' }, 'dm-channel');
  client.emit('message', { ...message, authorId: client.userId, bot: true }, 'dm-channel');
  client.emit('message', { ...message, bot: true }, 'dm-channel');
  assert.deepEqual(client.reactions, []);
  assert.deepEqual(await receive(channel), []);
});

test('shared and home channels fall back to message.channelId; raw ID takes precedence', async t => {
  const { client, channel } = fixture(t);
  for (const channelId of ['shared', 'home']) client.emit('message', { ...message, id: channelId, dm: false, channelId });
  client.emit('message', { ...message, id: 'raw', dm: false, channelId: 'shared' }, 'raw-channel');
  assert.deepEqual(client.reactions, [
    { channelId: 'shared', messageId: 'shared', emoji: '👀' },
    { channelId: 'home', messageId: 'home', emoji: '👀' },
    { channelId: 'raw-channel', messageId: 'raw', emoji: '👀' },
  ]);
  assert.equal((await receive(channel)).length, 3);
});

test('DM without either channel ID skips reaction silently and still queues', async t => {
  const { client, channel, logs } = fixture(t);
  client.emit('message', message);
  assert.deepEqual(await receive(channel), [{ ...message, requestId: 'discord:m1' }]);
  assert.deepEqual(client.reactions, []);
  assert.deepEqual(logs, []);
});

for (const status of [403, 429]) test(`reaction failure ${status} preserves admission and reply, limits safe logs, and never retries`, async t => {
  let now = 0;
  const { client, channel, logs } = fixture(t, () => now);
  const secret = 'fake-reaction-secret-581ad';
  client.reactionError = Object.assign(new Error(secret), { status });
  const fail = async (id: string) => {
    const input = { ...message, id };
    client.emit('message', input, 'dm-channel');
    assert.deepEqual(await receive(channel), [{ ...input, requestId: `discord:${id}` }]);
  };
  await fail('first');
  assert.deepEqual(logs, ['1970-01-01T00:00:00.000Z Discord reaction failed']);
  now = 59_999;
  await fail('second');
  await fail('third');
  assert.equal(logs.length, 1);
  now = 60_000;
  await fail('fourth');
  assert.equal(logs[1], '1970-01-01T00:01:00.000Z Discord reaction failed (+2 suppressed)');
  now = 120_000;
  await fail('fifth');
  assert.equal(logs[2], '1970-01-01T00:02:00.000Z Discord reaction failed');
  await channel.send({ to: '111', content: 'reply', replyTo: 'first', chunk: 0, chunks: 1 });
  assert.deepEqual(client.sends, ['reply']);
  assert.equal(client.reactions.length, 5);
  assert.ok(!logs.join('').includes(secret));
});

test('synchronous reaction throw is contained after queue push', async t => {
  const { client, channel, logs } = fixture(t);
  t.mock.method(client, 'react', () => { throw new Error('private error'); });
  assert.doesNotThrow(() => client.emit('message', message, 'dm-channel'));
  assert.equal((await receive(channel)).length, 1);
  assert.deepEqual(logs, ['1970-01-01T00:00:00.000Z Discord reaction failed']);
});

test('reaction that never resolves cannot block queue admission or receive', { timeout: 1000 }, async t => {
  const { client, channel, logs } = fixture(t);
  let attempts = 0;
  t.mock.method(client, 'react', () => {
    assert.equal(channel.queue.length, ++attempts);
    return new Promise<never>(() => {});
  });
  client.emit('message', message, 'dm-channel');
  client.emit('message', { ...message, id: 'm2' }, 'dm-channel');
  assert.deepEqual((await receive(channel)).map(value => value.id), ['m1', 'm2']);
  assert.equal(attempts, 2);
  assert.deepEqual(logs, []);
});
