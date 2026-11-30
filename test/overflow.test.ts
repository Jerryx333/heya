import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DiscordChannel } from '../src/channels/discord/index.ts';
import { Store } from '../src/store/index.ts';
import { FakeDiscord, homeWithConfig } from './prelaunch-helpers.ts';
test('queue drops oldest and logs at most once per 60 seconds without notifications', async t => {
  const home = homeWithConfig(), store = new Store(join(home, 'heya.db'));
  const client = new FakeDiscord(), logs: string[] = [];
  let now = 0, id = 0;
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: '111', tokenEnv: 'TEST_TOKEN' }, client, line => logs.push(line), store, () => now);
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const emit = (count: number) => { for (let i = 0; i < count; i++) client.emit('message', { id: String(id++), authorId: '111', dm: true, content: 'hi' }); };
  // A new store keeps its one-off migration markers; receiving must add nothing.
  const metadata = () => store.db.prepare('SELECT count(*) AS n FROM metadata').get()!.n;
  const before = metadata();
  emit(107);
  assert.equal(channel.queue.length, 100);
  assert.equal(channel.queue[0].id, '7');
  assert.deepEqual(logs, ['1970-01-01T00:00:00.000Z Discord inbound queue full; oldest message dropped']);
  now = 59_999; emit(3); assert.equal(logs.length, 1);
  now = 60_000; emit(2); assert.equal(logs.length, 2);
  assert.equal(channel.queue[0].id, '12');
  const accepted: string[] = [];
  await channel.receive(async message => { accepted.push(message.id); });
  assert.deepEqual(accepted, Array.from({ length: 100 }, (_, i) => String(i + 12)));
  assert.deepEqual(client.sends, []);
  assert.deepEqual(store.list(), []);
  assert.equal(metadata(), before);
});

test('J2 overflow during awaited accept excludes the in-flight message', async t => {
  const home = homeWithConfig(), store = new Store(join(home, 'heya.db')), client = new FakeDiscord();
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: '111', tokenEnv: 'TEST_TOKEN' }, client, () => {}, store);
  t.after(async () => { await channel.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  for (let i = 0; i < 100; i++) client.emit('message', { id: String(i), authorId: '111', dm: true, content: 'hi' });
  let release!: () => void; const gate = new Promise<void>(r => { release = r; }); const accepted: string[] = [];
  const receive = channel.receive(async m => { if (m.id === '0') await gate; accepted.push(m.id); });
  for (let i = 100; i < 102; i++) client.emit('message', { id: String(i), authorId: '111', dm: true, content: 'hi' });
  assert.equal(channel.queue[0].id, '2'); release(); await receive;
  assert.ok(accepted.includes('0')); assert.ok(!accepted.includes('1'));
  assert.deepEqual(store.list(), []);
});
