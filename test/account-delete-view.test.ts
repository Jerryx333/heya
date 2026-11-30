import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { accountsView, addAccount, removeAccount } from '../src/setup/account.ts';

function setup(t: Parameters<typeof fixture>[0]) {
  const f = fixture(t), raw = starterConfig({ agent: 'claude', home: f.home });
  f.store.prepare('DELETE FROM agent_choice').run();
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  initializeAgentChoices(f.home, raw);
  addAccount(f.home, { name: 'wrong-pi', label: 'pi', kind: 'api', agent: 'codex', baseUrl: 'https://example.invalid', smallModel: 'gpt-test', key: 'fake-delete-view-secret' });
  f.store.prepare('INSERT OR REPLACE INTO pauses VALUES(?,?)').run('agent:codex', 1);
  return f;
}

test('paused tool membership is not account use; its last credential removes the tool', t => {
  const f = setup(t);
  const row = accountsView(f.home).accounts.find(a => a.name === 'wrong-pi')!;
  assert.equal(row.disabled, true);
  assert.deepEqual(row.seats, []);
  assert.equal(row.main, false);
  assert.ok(!JSON.stringify(row).includes('fake-delete-view-secret'));
  removeAccount(f.home, 'wrong-pi');
  const raw = JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8'));
  assert.equal(raw.agents.codex, undefined);
  assert.equal(raw.accounts['wrong-pi'], undefined);
});

test('paused accounts still report primary and backup lanes and cannot be removed', t => {
  const f = setup(t), pick = { agent: 'codex', account: 'wrong-pi', model: 'gpt-test' };
  for (const backup of [false, true]) {
    const lane = { primary: backup ? { kind: 'self' } : { kind: 'pick', pick }, backups: backup ? [pick] : [] };
    f.store.prepare('INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES(?,?,1)').run('lane:check', JSON.stringify(lane));
    assert.deepEqual(accountsView(f.home).accounts.find(a => a.name === 'wrong-pi')!.seats.map(s => s.name), ['lane:check']);
    assert.throws(() => removeAccount(f.home, 'wrong-pi'), { code: 'in-use' });
  }
});

test('account view reports the same main, alias and rule references as deletion', t => {
  const f = setup(t), key = 'codex/wrong-pi:gpt-test';
  f.store.prepare("INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES('main',?,1)").run(key);
  f.store.prepare("INSERT INTO seat_alias(name,use,pick) VALUES(?,'main',?)").run('legacy-check', key);
  f.store.prepare("INSERT INTO team_rules(kind,lane,seats,origin,updatedAt) VALUES('code','review',?,'typed',1)").run(JSON.stringify([key]));
  const row = accountsView(f.home).accounts.find(a => a.name === 'wrong-pi')!;
  assert.equal(row.main, true);
  assert.ok(row.seats.some(s => s.name === 'legacy-check'));
  assert.ok(row.seats.some(s => s.name.startsWith('rule:')));
  assert.throws(() => removeAccount(f.home, 'wrong-pi'), { code: 'in-use' });
});


test('task lead and task allow are visible deletion blockers even on a paused tool', t => {
  const f = setup(t), key = 'codex/wrong-pi:gpt-test';
  const task = f.store.createAgentTask({ title: 'Account reference', cwd: f.home, kind: 'codex', seat: key, model: null, effort: null, outlet: 'app' }, () => 'Example');
  for (const lead of [true, false]) {
    f.store.prepare('UPDATE agent_tasks SET lead=?,allow=? WHERE id=?').run(lead ? key : null, lead ? null : JSON.stringify({ review: [key] }), task.id);
    const row = accountsView(f.home).accounts.find(a => a.name === 'wrong-pi')!;
    assert.ok(row.seats.some(s => s.name === `task:${task.id}`));
    assert.throws(() => removeAccount(f.home, 'wrong-pi'), { code: 'in-use' });
  }
});
