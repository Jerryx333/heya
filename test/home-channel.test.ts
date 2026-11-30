import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Core, Harness, context, getCurrentSystemPrompt } from '../src/core/index.ts';
import { Store } from '../src/store/index.ts';
import { readConfig, type ScheduleConfig } from '../src/config/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import { submitSchedule } from '../src/schedule/index.ts';
import { DiscordChannel } from '../src/channels/discord/index.ts';
import { PermanentSendError } from '../src/channels/types.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

const homeId = '1561571263837765673', sharedId = '1559242788158181437', owner = '111';
const input = (id: string, channelId?: string) => ({ id, requestId: `discord:${id}`, authorId: owner,
  dm: !channelId, channelId, content: `input-${id}` });
const job: ScheduleConfig = { id: 'digest', at: '22:30', days: 'daily', prompt: 'digest' };
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-home-channel-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}
async function reply(core: Core, store: Store, id: string) {
  for (let n = 0; n < 250; n++) {
    await core.reconcile(store, owner);
    const row = store.list().find(row => row.replyTo === id);
    if (row) return row;
    await delay(20);
  }
  assert.fail(`Missing reply ${id}`);
}

test('home config validates without echoing values; file ignores it; deployment includes it', t => {
  const home = fixture(t);
  const discord = { transport: 'discord', ownerUserId: owner, tokenEnv: 'FAKE_TOKEN', allowedChannelIds: [homeId] };
  const load = (d: object) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] }, discord: d }));
    return readConfig(home).discord;
  };
  assert.equal((load({ ...discord, homeChannelId: homeId }) as { homeChannelId?: string }).homeChannelId, homeId);
  for (const bad of [sharedId, '0'.repeat(18), '123', 1561571263837765673, null, 'fake-home-secret']) {
    assert.throws(() => load({ ...discord, homeChannelId: bad }), (e: Error) => {
      assert.equal(e.message, 'Invalid config: discord.homeChannelId must be one of discord.allowedChannelIds');
      assert.ok(!e.message.includes(String(bad)));
      return true;
    });
  }
  for (const ignored of [homeId, null, {}]) {
    assert.equal(Object.hasOwn(load({ transport: 'file', ownerUserId: owner, inbox: join(home, 'in'),
      outbox: join(home, 'out'), homeChannelId: ignored }), 'homeChannelId'), false);
  }
});

test('destinations persist before admission, replace independently, survive cleanup and reopen', async t => {
  const home = fixture(t);
  let store = new Store(join(home, 'heya.db'));
  try {
    for (const channelId of [undefined, homeId]) {
      const m = input(channelId ? 'home' : 'dm', channelId);
      const to = channelId ? `channel:${homeId}` : owner;
      await assert.rejects(acceptMessage(m, owner, store, { async submit() {
        assert.equal(store.destination(m.requestId), to);
        throw new Error('offline admission failure');
      } }, () => {}, [homeId, sharedId], homeId), /offline admission failure/);
      assert.equal(store.hasRequest(m.requestId), false);
    }
    await acceptMessage(input('shared', sharedId), owner, store, { async submit() {} }, () => {}, [sharedId], homeId);
    assert.equal(store.destination('discord:shared'), undefined);
    assert.equal(store.hasRequest('discord:shared'), true);
    await assert.rejects(submitSchedule(job, '2026-10-19', owner, { async submit(m) {
      assert.equal(store.destination(m.requestId), `channel:${homeId}`);
      throw new Error('cron admission failure');
    } }, store, homeId), /cron admission failure/);
    assert.deepEqual(store.scheduleRuns(), []);
    store.recordDestination('discord:home', owner);
    store.cleanup(Date.now() + 100 * 86_400_000, '2027-01-27');
    store.close(); store = new Store(join(home, 'heya.db'));
    assert.equal(store.destination('discord:home'), owner);
    assert.equal(store.hasRequest('discord:home'), false);
  } finally { store.close(); }
});

test('home and DM share root memory/context/tools; ordinary channels stay separate; cron and fallback route per request', async t => {
  const home = fixture(t), store = new Store(join(home, 'heya.db'));
  const prompts: string[] = [];
  const original = Harness.open;
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const provider = args[1].models.getProviders()[0], stream = provider.streamSimple.bind(provider);
    t.mock.method(provider, 'streamSimple', (...request: Parameters<typeof stream>) => {
      prompts.push(getCurrentSystemPrompt(request[1].messages));
      return stream(...request);
    });
    return original(...args);
  });
  let core: Core | undefined;
  try {
    store.addCard('fact', '老板', '测试记忆');
    core = await Core.open(join(home, 'state.db'), { provider: 'faux', tokensPerSecond: 0,
      responses: ['home', 'dm', 'cron-home', 'cron-owner', 'fallback'] }, undefined, store, {}, undefined,
      '基础提示', [homeId, sharedId], { digestChars: 4000, timezone: 'Asia/Jakarta' }, homeId);
    core.resume();
    await acceptMessage(input('home', homeId), owner, store, core, () => {}, [homeId, sharedId], homeId);
    assert.equal((await reply(core, store, 'home')).to, `channel:${homeId}`);
    assert.match(prompts.at(-1)!, /关于用户/); assert.doesNotMatch(prompts.at(-1)!, /共享频道/);
    await acceptMessage(input('dm'), owner, store, core, () => {}, [homeId], homeId);
    assert.equal((await reply(core, store, 'dm')).content, 'dm');
    assert.equal((await reply(core, store, 'dm')).to, owner);
    assert.equal((await core.root.context(context)).messages.filter(m => m.role === 'user').length, 2);
    await acceptMessage(input('shared', sharedId), owner, store, core, () => {}, [sharedId], homeId);
    assert.equal((await reply(core, store, 'shared')).to, `channel:${sharedId}`);
    assert.match(prompts.at(-1)!, /共享频道/); assert.doesNotMatch(prompts.at(-1)!, /关于用户/);
    const mappings = store.readMetadata('discord-conversations') as Record<string, number>;
    assert.equal(mappings[homeId], undefined); assert.ok(mappings[sharedId]);
    for (const [date, configured, to] of [['2026-10-19', homeId, `channel:${homeId}`], ['2026-10-20', undefined, owner]] as const) {
      await submitSchedule(job, date, owner, core, store, configured);
      assert.equal((await reply(core, store, `cron:digest:${date}`)).to, to);
    }
    await core.submit(input('legacy'));
    assert.equal((await reply(core, store, 'legacy')).to, owner);
  } finally { await core?.close(); store.close(); }
});

test('old home mapping survives startup but new inputs go to root; failure also uses stored destination', async t => {
  const home = fixture(t), store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  const open = (id?: string) => Core.open(join(home, 'state.db'), { provider: 'faux', responses: [], tokensPerSecond: 0 },
    undefined, store, {}, undefined, undefined, [homeId], undefined, id);
  try {
    core = await open();
    const mapping = store.readMetadata('discord-conversations') as Record<string, Parameters<Core['harness']['conversation']>[0]>;
    await core.close(); core = await open(homeId);
    assert.deepEqual(store.readMetadata('discord-conversations'), mapping);
    core.resume();
    await acceptMessage(input('failure', homeId), owner, store, core, () => {}, [homeId], homeId);
    assert.equal((await reply(core, store, 'failure')).to, `channel:${homeId}`);
    assert.equal((await core.root.context(context)).messages.filter(m => m.role === 'user').length, 1);
    const old = await core.harness.conversation(mapping[homeId], context);
    assert.ok(old); assert.equal((await old.context(context)).messages.filter(m => m.role === 'user').length, 0);
  } finally { await core?.close(); store.close(); }
});

test('lightweight home danger tool approval stays in DM; Discord takes approval buttons only in DM and the home channel', async t => {
  const home = fixture(t), store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  const client = new FakeDiscord(), sends: string[] = [];
  client.sendDM = async id => { sends.push(id); };
  client.sendChannel = async id => { sends.push(`channel:${id}`); };
  const otherId = '22222222222222222';
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: owner, allowedChannelIds: [homeId, otherId], homeChannelId: homeId }, client, () => {});
  try {
    core = await Core.open(join(home, 'state.db'), { provider: 'faux', tokensPerSecond: 0,
      responses: [{ toolCall: { name: 'danger', arguments: {} } }, 'done'] }, undefined, store,
      { danger: { description: 'offline harmless command', argv: [process.execPath, '-e', "console.log('ok')"],
        parameters: {}, required: [], level: 'danger', timeoutMs: 5000, maxOutputChars: 100 } },
      { owner, ttlMs: 60000 }, undefined, [homeId], undefined, homeId);
    core.resume();
    await acceptMessage(input('danger', homeId), owner, store, core, () => {}, [homeId], homeId);
    let approval = store.list().find(r => r.approvalId);
    for (let n = 0; n < 250 && !approval; n++) { await delay(20); approval = store.list().find(r => r.approvalId); }
    assert.ok(approval); assert.equal(approval.to, owner);
    await channel.send(approval);
    // Owner decision 2026-10-21: the private home channel takes approvals too.
    await channel.send({ ...approval, to: `channel:${homeId}` });
    await assert.rejects(channel.send({ ...approval, to: `channel:${otherId}` }), PermanentSendError);
    assert.deepEqual(sends, [owner, `channel:${homeId}`]);
    assert.equal(store.decideApproval(approval.approvalId!, 'approve', owner, owner), true);
    const answer = await reply(core, store, 'danger');
    assert.equal(answer.to, `channel:${homeId}`); assert.equal(answer.content, 'done');
    await channel.send(answer); assert.deepEqual(sends, [owner, `channel:${homeId}`, `channel:${homeId}`]);
  } finally { await core?.close(); await channel.close(); store.close(); }
});
