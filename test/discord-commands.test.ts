import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_SLASH_COMMANDS, DiscordChannel, type DiscordCommand, type SlashCommand } from '../src/channels/discord/index.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

const OWNER = '111', HOME = '999';
class CommandDiscord extends FakeDiscord {
  set: SlashCommand[][] = [];
  failSet = false;
  async setCommands(commands: SlashCommand[]) { if (this.failSet) throw new Error('no'); this.set.push(commands); }
}
const command = (extra: Partial<DiscordCommand> = {}) => {
  const replies: string[] = [];
  return { replies, value: { id: '777', userId: OWNER, dm: false, channelId: HOME, name: 'model', argument: 'opus',
    reply: async (content: string) => { replies.push(content); }, ...extra } satisfies DiscordCommand };
};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('slash commands: the bot list is replaced once on ready; a failed update retries on the next ready', async () => {
  const client = new CommandDiscord();
  client.failSet = true;
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: OWNER, allowedChannelIds: [HOME], homeChannelId: HOME }, client, () => {},
    undefined, undefined, AGENT_SLASH_COMMANDS);
  client.emit('ready'); await flush();
  assert.deepEqual(client.set, []);
  client.failSet = false;
  client.emit('ready'); await flush();
  client.emit('ready'); await flush();
  assert.deepEqual(client.set, [AGENT_SLASH_COMMANDS], 'set once after it succeeded');
  assert.deepEqual(AGENT_SLASH_COMMANDS.map(item => item.name).sort(), ['effort', 'model', 'new', 'seat', 'status', 'stop', 'tasks']);
  for (const item of AGENT_SLASH_COMMANDS) assert.ok(item.description.length <= 100 && /^[a-z]+$/.test(item.name));
  const untouched = new CommandDiscord();
  new DiscordChannel({ transport: 'discord', ownerUserId: OWNER, allowedChannelIds: [] }, untouched, () => {});
  untouched.emit('ready'); await flush();
  assert.deepEqual(untouched.set, [], 'no list given: the bot commands are left alone');
  await channel.close();
});

test('slash commands: the owner in an allowed place becomes the typed command; others are refused privately', async () => {
  const client = new CommandDiscord();
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: OWNER, allowedChannelIds: [HOME], homeChannelId: HOME }, client, () => {},
    undefined, undefined, AGENT_SLASH_COMMANDS);
  const ok = command();
  client.emit('command', ok.value); await flush();
  assert.deepEqual(ok.replies, ['收到 /model opus']);
  assert.deepEqual(channel.queue.map(m => ({ requestId: m.requestId, content: m.content, channelId: m.channelId, dm: m.dm })),
    [{ requestId: 'discord:777', content: '/model opus', channelId: HOME, dm: false }]);
  const dm = command({ id: '778', dm: true, channelId: undefined, name: 'status', argument: undefined });
  client.emit('command', dm.value); await flush();
  assert.equal(channel.queue.at(-1)!.content, '/status');
  for (const extra of [{ userId: '222' }, { channelId: 'not-allowed' }]) {
    const refused = command({ id: '779', ...extra });
    client.emit('command', refused.value); await flush();
    assert.deepEqual(refused.replies, ['无权操作']);
  }
  const seat = command({ id: '780', name: 'seat', argument: 'codex' });
  client.emit('command', seat.value); await flush();
  assert.deepEqual(seat.replies, ['收到 /seat codex']);
  assert.equal(channel.queue.at(-1)!.content, '/seat codex');
  assert.equal(channel.queue.length, 3);
  await channel.close();
});
