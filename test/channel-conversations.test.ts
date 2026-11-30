import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Core, context } from '../src/core/index.ts';
import { Store } from '../src/store/index.ts';
import { readConfig } from '../src/config/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import { DiscordChannel, optionsForChannels } from '../src/channels/discord/index.ts';
import { PermanentSendError } from '../src/channels/types.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

const a = '1559242788158181437', b = '1559242788158181438';
const inbound = (id: string, channelId?: string) => ({ id, authorId: '111', dm: !channelId, channelId,
  content: `input-${id}`, requestId: `discord:${id}` });

test('guild admission is explicit, owner-only, nonempty and ignores automation; sends fail closed', async () => {
  assert.deepEqual(optionsForChannels().intents, [4096]);
  assert.deepEqual(optionsForChannels([a]).intents, [4096, 1, 512, 32768]);
  const client = new FakeDiscord();
  const sends: string[] = [];
  client.sendDM = async (_owner, content) => { sends.push(`dm:${content}`); };
  client.sendChannel = async (id, content) => { sends.push(`${id}:${content}`); };
  const config = { transport: 'discord' as const, ownerUserId: '111', tokenEnv: 'FAKE_TOKEN', allowedChannelIds: [a] };
  const channel = new DiscordChannel(config, client, () => {});
  const accepted: string[] = [], seen = new Set<string>();
  const store = { recordDestination() {}, hasRequest: (id: string) => seen.has(id), recordRequest: (id: string) => { seen.add(id); } };
  const core = { async submit(m: { id: string }) { accepted.push(m.id); } };
  for (const m of [inbound('dm'), inbound('guild', a), inbound('guild', a), inbound('other-channel', b),
    { ...inbound('other-owner', a), authorId: '222' }, { ...inbound('bot', a), bot: true },
    { ...inbound('webhook', a), webhook: true }, { ...inbound('system', a), system: true },
    { ...inbound('empty', a), content: ' ' }]) client.emit('message', m);
  await channel.receive(m => acceptMessage(m, '111', store, core, () => {}, [a]));
  assert.deepEqual(accepted, ['dm', 'guild']);
  await acceptMessage(inbound('bypass', b), '111', store, core, () => {}, [a]);
  assert.deepEqual(accepted, ['dm', 'guild']);
  const outgoing = { to: `channel:${a}`, content: 'reply', replyTo: 'guild', chunk: 0, chunks: 1 };
  await channel.send(outgoing);
  await channel.send({ ...outgoing, to: '111', approvalId: 'approval' });
  assert.deepEqual(sends, [`${a}:reply`, 'dm:reply']);
  await assert.rejects(channel.send({ ...outgoing, approvalId: 'approval' }), PermanentSendError);
  await assert.rejects(channel.send({ ...outgoing, to: `channel:${b}` }), PermanentSendError);
  config.allowedChannelIds = [];
  await assert.rejects(channel.send(outgoing), PermanentSendError);
  await channel.close();
});

test('config accepts exact channel IDs and rejects duplicates, owner ID and malformed values', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-channel-config-'));
  try {
    const config = { model: { provider: 'faux', responses: [] }, discord: { transport: 'discord', ownerUserId: a, tokenEnv: 'FAKE_TOKEN', allowedChannelIds: [] as unknown } };
    for (const bad of [[a], [b, b], [''], ['channel:' + b], [123], b, ['0'.repeat(18)]]) {
      config.discord.allowedChannelIds = bad;
      writeFileSync(join(home, 'config.json'), JSON.stringify(config));
      assert.throws(() => readConfig(home), /allowedChannelIds/);
    }
    config.discord.allowedChannelIds = [b];
    writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    const loaded = readConfig(home).discord;
    assert.equal(loaded.transport, 'discord');
    if (loaded.transport === 'discord') assert.deepEqual(loaded.allowedChannelIds, [b]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('channel histories, faux baselines and durable destinations stay separate across restart/removal/re-add', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-channel-core-'));
  const store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  const open = async (ids: string[]) => {
    core = await Core.open(join(home, 'state.db'), { provider: 'faux', responses: ['first', 'second', 'third'], tokensPerSecond: 0 },
      undefined, store, {}, undefined, 'Test instructions', ids);
    core.resume();
  };
  const close = async () => { await core?.close(); core = undefined; };
  const waitReply = async (id: string) => {
    for (let n = 0; n < 250; n++) {
      await core!.reconcile(store, '111');
      const row = store.list().find(row => row.replyTo === id);
      if (row) return row;
      await delay(20);
    }
    assert.fail(`No reply for ${id}`);
  };
  try {
    await open([a, b]);
    await core!.submit(inbound('dm1'));
    assert.equal((await waitReply('dm1')).content, 'first');
    await Promise.all([core!.submit(inbound('a1', a)), core!.submit(inbound('b1', b))]);
    for (const [id, destination] of [['a1', a], ['b1', b]]) {
      const row = await waitReply(id);
      assert.equal(row.content, 'first');
      assert.equal(row.to, `channel:${destination}`);
    }
    const mappings = store.readMetadata('discord-conversations') as Record<string, Core['root']['id']>;
    assert.notEqual(mappings[a], core!.root.id);
    assert.notEqual(mappings[a], mappings[b]);
    const shared = await core!.harness.conversation(mappings[a], context);
    assert.ok(shared);
    assert.match((await shared.agent(context)).instructions!, /共享频道/);
    const transcript = await shared.context(context);
    const users = transcript.messages.filter(m => m.role === 'user');
    assert.equal(users.length, 1);
    assert.ok(JSON.stringify(users).includes('input-a1'));
    assert.ok(!JSON.stringify(users).includes('input-dm1'));
    // Reconcile a settled reply only after removing its channel: still targets that channel, never DM.
    await shared.submit({ type: 'input', content: 'late', requestId: 'discord:late' }, context);
    await shared.waitForIdle(context);
    await close();
    await open([b]);
    await assert.rejects(core!.submit(inbound('denied', a)), /not allowed/);
    assert.equal((await waitReply('late')).to, `channel:${a}`);
    assert.equal((await waitReply('late')).content, 'second');
    await close();
    await open([a, b]);
    assert.deepEqual(store.readMetadata('discord-conversations'), mappings);
    await core!.submit(inbound('a3', a));
    assert.equal((await waitReply('a3')).content, 'third');
    await core!.submit(inbound('dm2'));
    assert.equal((await waitReply('dm2')).content, 'second');
    assert.equal((await waitReply('dm2')).to, '111');
    assert.equal(store.list().filter(row => row.replyTo === 'a1').length, 1);
  } finally { await close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});


test('corrupt persistent channel routes fail startup instead of falling back to private history', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-channel-corrupt-'));
  const store = new Store(join(home, 'heya.db'));
  const open = () => Core.open(join(home, 'state.db'), { provider: 'faux', responses: [], tokensPerSecond: 0 },
    undefined, store, {}, undefined, undefined, [a, b]);
  try {
    const core = await open();
    const root = core.root.id;
    const mappings = store.readMetadata('discord-conversations') as Record<string, number>;
    await core.close();
    for (const broken of [{ [a]: root }, { [a]: mappings[a], [b]: mappings[a] }, { [a]: 999999999 },
      { invalid: mappings[a] }, { [a]: '1' }, []]) {
      store.metadata('discord-conversations', broken);
      await assert.rejects(open(), /Discord conversation/);
    }
    store.metadata('discord-conversations', mappings);
    await (await open()).close();
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('channel danger tool asks owner DM for approval and answers the originating channel', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-channel-approval-'));
  const store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  try {
    core = await Core.open(join(home, 'state.db'), { provider: 'faux', tokensPerSecond: 0,
      responses: [{ toolCall: { name: 'local_write', arguments: {} } }, 'completed'] }, undefined, store, {
        local_write: { description: 'offline harmless command', argv: [process.execPath, '-e', "console.log('ok')"],
          parameters: {}, required: [], level: 'danger', timeoutMs: 5000, maxOutputChars: 100 },
      }, { owner: '111', ttlMs: 60000 }, undefined, [a]);
    core.resume();
    await core.submit(inbound('danger', a));
    let approvalId: string | undefined;
    for (let n = 0; n < 250 && !approvalId; n++) {
      const request = store.list().find(row => row.approvalId);
      if (request) { assert.equal(request.to, '111'); approvalId = request.approvalId!; }
      else await delay(20);
    }
    assert.ok(approvalId);
    assert.equal(store.decideApproval(approvalId, 'approve', '111', '111'), true);
    for (let n = 0; n < 250; n++) {
      await core.reconcile(store, '111');
      const reply = store.list().find(row => row.replyTo === 'danger');
      if (reply) {
        assert.equal(reply.to, `channel:${a}`);
        assert.equal(reply.content, 'completed');
        assert.equal(store.approval(approvalId)!.status, 'used');
        return;
      }
      await delay(20);
    }
    assert.fail('Channel tool reply timed out');
  } finally { await core?.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});
