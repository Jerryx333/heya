import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiscordChannel } from '../src/channels/discord/index.ts';
import { heyaHome } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-approval-shutdown-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const path = join(heyaHome(), 'heya.db');
  const store = new Store(path), client = new FakeDiscord();
  const logs: string[] = [];
  const channel = new DiscordChannel(
    { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_TEST_DISCORD_TOKEN' },
    client, line => logs.push(line), store,
  );
  let closed = false;
  const closeStore = () => { if (!closed) { store.close(); closed = true; } };
  t.after(async () => {
    await channel.close(); closeStore();
    if (previousHome === undefined) delete process.env.HEYA_HOME;
    else process.env.HEYA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });
  const approval = store.createApproval('shutdown', 'danger', {}, '111', 60_000);
  const button = client.interaction(`heya:approve:${approval.id}`);
  return { store, path, client, channel, logs, closeStore, approval, button };
}

test('shutdown during deferred acknowledgement preserves pending approval and buttons even with Store closed', async t => {
  const f = fixture(t);
  let release!: () => void;
  const acknowledge = f.button.value.deferUpdate;
  f.button.value.deferUpdate = async () => {
    await acknowledge();
    await new Promise<void>(resolve => { release = resolve; });
  };
  const interaction = f.channel.handleInteraction(f.button.value, f.store);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.button.acknowledged(), true);
  assert.equal(f.store.approval(f.approval.id)!.status, 'pending');
  await f.channel.close(); f.closeStore();
  release(); await interaction;
  assert.deepEqual(f.button.edits, []);
  assert.deepEqual(f.logs, []);
  const reopened = new Store(f.path);
  try {
    const approval = reopened.approval(f.approval.id)!;
    assert.equal(approval.status, 'pending');
    assert.equal(approval.decidedAt, null);
    assert.equal(approval.decidedBy, null);
  } finally { reopened.close(); }
});

// The decided message keeps what was asked (read before the decision).
const original = (f: { store: Store; approval: { id: string } }) => f.store.approvalMessage(f.approval.id)!;

test('acknowledged approval commits and clears buttons when not stopped', async t => {
  const f = fixture(t);
  await f.channel.handleInteraction(f.button.value, f.store);
  assert.equal(f.button.acknowledged(), true);
  assert.equal(f.store.approval(f.approval.id)!.status, 'approved');
  assert.equal(f.store.approval(f.approval.id)!.decidedBy, '111');
  assert.deepEqual(f.button.edits, [{ content: `${original(f)}\n\n✅ 已批准`, components: [] }]);
});

test('shutdown after committed decision still reports it without accessing closed Store', async t => {
  const f = fixture(t);
  const decide = f.store.decideApproval.bind(f.store);
  t.mock.method(f.store, 'decideApproval', (...args: Parameters<Store['decideApproval']>) => {
    const changed = decide(...args);
    f.channel.stop(); f.closeStore();
    return changed;
  });
  const asked = original(f);
  await f.channel.handleInteraction(f.button.value, f.store);
  assert.deepEqual(f.button.edits, [{ content: `${asked}\n\n✅ 已批准`, components: [] }]);
  const reopened = new Store(f.path);
  try { assert.equal(reopened.approval(f.approval.id)!.status, 'approved'); }
  finally { reopened.close(); }
});
