import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildGuard, DEFAULT_RULES, matchGuard, readGuard, writeGuard, type GuardRule } from '../src/agent/guard.ts';
import { readConfig } from '../src/config/index.ts';

const examples = [
  ['mail-send', 'mail-use-bw email reply', 'mail-use email list'],
  ['message-send', 'message-use send --yes', 'message-use send'],
  ['discord-send', 'discord-use webhook-send', 'discord-use history'],
  ['wechat-send', 'wechat-use send', 'wechat-use history'],
  ['feishu-send', 'lark-cli im +messages-send', 'lark-cli api GET /open-apis/im/v1/messages'],
  ['feishu-chat-admin', 'lark-cli im chat.members delete', 'lark-cli im chat.members list'],
  ['bitwarden-read', 'memory-use secret get example', 'bw list items'],
  ['onepassword-read', 'op item get example', 'op item list'],
  ['profile-reveal', 'profile_use show --reveal', 'profile-use show'],
] as const;

test('default guard pack is written as nine portable rules and matches the expected Bash calls', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-guard-pack-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeGuard(home, buildGuard({}, [], 1000));
  const guard = readGuard(home);
  assert.ok(guard);
  const ids = examples.map(([id]) => id);
  assert.deepEqual(guard.rules.filter(rule => ids.some(id => id === rule.id)).map(rule => rule.id), ids);
  for (const [id, blocked, allowed] of examples) {
    const rule: GuardRule | undefined = guard.rules.find(candidate => candidate.id === id);
    assert.ok(rule?.label && rule.why);
    assert.equal(rule.builtin, undefined);
    assert.equal(matchGuard(guard, 'Bash', { command: blocked })?.id, id);
    assert.equal(matchGuard(guard, 'Bash', { command: allowed }), undefined);
    assert.equal(matchGuard(guard, 'Read', { command: blocked }), undefined);
  }
  assert.equal(matchGuard(guard, 'Bash', { command: 'lark-cli api DELETE /open-apis/im/v1/messages/example' })?.id, 'feishu-send');
  assert.equal(matchGuard(guard, 'Bash', { command: 'profile-use values' })?.id, 'profile-reveal');
});

test('guard pack config disables defaults and accepts replacements from inline rules and shared files', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-guard-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const rulesFile = join(home, 'rules.json');
  const shared = { id: 'wechat-send', label: 'Shared rule', tool: '^Bash$', command: '^shared-send$' };
  const local = { id: 'mail-send', label: 'Local rule', tool: '^Bash$', command: '^local-send$' };
  writeFileSync(rulesFile, JSON.stringify([shared]), { mode: 0o600 });
  const config = (guard: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: [] },
      discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
      agent: { kind: 'claude', runtime: 'hc', guard },
    }));
    return readConfig(home).agent!.guard;
  };
  const load = (guard: unknown) => {
    const options = config(guard);
    writeGuard(home, buildGuard({}, options.rules, 1000, options));
    const loaded = readGuard(home);
    assert.ok(loaded);
    return loaded;
  };
  for (const [id] of examples) {
    const guard = load({ disabled: [id] });
    assert.equal(guard.rules.some(rule => rule.id === id), false);
    for (const [otherId] of examples) {
      if (otherId !== id) assert.ok(guard.rules.some(rule => rule.id === otherId));
    }
  }
  const off = load({ pack: false });
  for (const [id] of examples) assert.equal(off.rules.some(rule => rule.id === id), false);
  for (const { id } of DEFAULT_RULES) assert.ok(off.rules.some(rule => rule.id === id));
  const replaced = load({ rules: [local], rulesFile });
  for (const rule of [local, shared]) {
    assert.deepEqual(replaced.rules.filter(item => item.id === rule.id), [rule]);
  }
  assert.equal(matchGuard(replaced, 'Bash', { command: 'mail-use email send' }), undefined);
  assert.equal(matchGuard(replaced, 'Bash', { command: 'wechat-use send' }), undefined);
  for (const disabled of [['fake-private-value'], ['sudo'], [false], 'mail-send', null]) {
    assert.throws(() => config({ pack: false, disabled }),
      { message: 'Invalid config: agent.guard.disabled must be an array of default guard pack IDs' });
  }
  for (const pack of ['false', 0, null]) {
    assert.throws(() => config({ pack }), { message: 'Invalid config: agent.guard.pack must be a boolean' });
  }
});
