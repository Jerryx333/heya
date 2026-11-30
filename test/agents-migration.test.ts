import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from '../src/agents/legacy.ts';
import { resolveName } from '../src/agents/aliases.ts';
import { parsePickKey, pickKey } from '../src/agents/catalog.ts';
import { agentsPage } from '../src/agents/page.ts';
import { fixture, snapshot, FAKE_SECRET } from './agents-fixture.ts';
import { Store } from '../src/store/index.ts';
import { parseConfig } from '../src/config/index.ts';
import { starterConfig } from '../src/setup/init.ts';

test('single native tool without an explicit model preserves the tool default without borrowing dispatch model', () => {
  for (const kind of ['codex', 'claude'] as const) {
    const store = new Store(':memory:');
    try {
      const config = parseConfig(starterConfig({ agent: kind, home: '/example' }));
      const report = migrate(store, { config, aiw: { seats: {} } }, { dryRun: true });
      assert.equal(report.team.main.model, '@default');
      assert.equal(Object.keys(report.catalog).length, 1);
      assert.ok(Object.values(report.team.hand).every(lane => lane.primary.kind === 'self' && lane.backups.length === 0));
      assert.equal(report.catalog[report.team.main.agent].accounts.main.models[0].label, '工具默认');
      const withDispatch = migrate(store, { config, aiw: { seats: { main: { adapter: kind, bin: kind, model: 'example-explicit', argv_ro: ['example-ro'] } } } }, { dryRun: true });
      assert.equal(withDispatch.team.main.model, '@default');
      assert.equal(parsePickKey(withDispatch.aliases.find(a => a.name === 'main' && a.use === 'change')!.pickKey)!.model, 'example-explicit');
      assert.equal(config.agent!.model, undefined);
    } finally { store.close(); }
  }
});

test('merged models retain every observed effort so existing picks remain selectable', t => {
  const f = fixture(t), report = migrate(f.store, f.inputs, { dryRun: true });
  const model = report.catalog.codex.accounts['example-chatgpt'].models.find(m => m.id === 'gpt-example-sol')!;
  assert.ok(model.efforts?.includes('medium'));
  assert.ok(model.efforts?.includes('low'));
});

test('merged model retains an observed unspecified effort alongside explicit efforts', t => {
  const f = fixture(t);
  delete f.aiw.seats['example-sol'].effort;
  const report = migrate(f.store, f.inputs, { dryRun: true });
  const model = report.catalog.codex.accounts['example-chatgpt'].models.find(m => m.id === 'gpt-example-sol')!;
  assert.equal((model as unknown as { allowDefaultEffort: boolean }).allowDefaultEffort, true);
  assert.ok(model.efforts?.includes('medium'));
});

test('migration preview groups tools, preserves accounts/aliases/ceiling/order/overrides and reports differences', t => {
  const f = fixture(t), before = snapshot(f.store), configBefore = readFileSync(f.inputs.configPath, 'utf8');
  const r = migrate(f.store, f.inputs, { dryRun: true });
  assert.equal(snapshot(f.store), before); assert.equal(readFileSync(f.inputs.configPath, 'utf8'), configBefore);
  assert.deepEqual(Object.keys(r.catalog).sort(), ['claude-code', 'codex', 'doubao-app', 'pi', 'qianwen-app', 'qoder', 'workbuddy']);
  assert.equal(Object.keys(r.catalog['claude-code'].accounts).length, 4);
  assert.equal(Object.keys(r.catalog.pi.accounts).length, 3);
  assert.equal(Object.keys(r.catalog.workbuddy.accounts).length, 2);
  assert.equal(Object.keys(r.catalog.qoder.accounts).length, 2);
  assert.equal(Object.keys(r.catalog.codex.accounts).length, 1);
  assert.equal(r.catalog.pi.accounts['example-pi-two'].endpoint?.sshHost, 'example-pool');
  assert.equal(r.catalog['claude-code'].accounts['example-credits'].cost, 'credits');
  assert.notEqual(r.catalog['claude-code'].accounts['example-credits'], r.catalog['claude-code'].accounts['example-key']);
  assert.deepEqual([...new Set(r.aliases.map(a => a.name))].sort(), Object.keys(f.aiw.seats).sort());
  for (const a of r.aliases) {
    const p = parsePickKey(a.pickKey)!; assert.ok(p); assert.ok(r.catalog[p.agent].accounts[p.account].models.some(m => m.id === p.model));
    assert.equal(a.ceiling, ['example-sol', 'example-aiw-only'].includes(a.name) ? 'ro' : a.name === 'example-doubao' ? 'text' : undefined);
  }
  assert.equal(r.team.main.model, 'gpt-example-overridden'); assert.equal(r.team.main.effort, 'ultra');
  for (const [old, lane] of [['write', 'change'], ['review', 'check'], ['draft', 'research']] as const) {
    const plan = r.team.hand[lane]; assert.equal(plan.primary.kind, 'pick');
    const picks = [...(plan.primary.kind === 'pick' ? [plan.primary.pick] : []), ...plan.backups].map(pickKey);
    const expected = f.config.seatRoles![old].filter(n => n !== 'example-missing').map(n => (r.aliases.find(a => a.name === n && a.use === lane) ?? r.aliases.find(a => a.name === n && a.use === '*'))!.pickKey);
    assert.deepEqual(picks, expected);
  }
  assert.deepEqual(r.differences.map(d => d.name), ['example-codex']);
  assert.deepEqual(r.unresolved, ['example-history-missing', 'example-missing']);
  assert.equal(r.pauses.length, 3); assert.ok(r.pauses.every(p => p.target.startsWith('model:')));
  assert.equal(r.pauses.find(p => p.from === 'seat:example-sol')!.since, 42);
  assert.ok(!r.pauses.some(p => p.target.startsWith('agent:codex')));
  assert.deepEqual(r.prefs.filter(p => p.trusted).map(p => p.source), ['claude-code/example-key']);
  assert.equal(r.prefs.filter(p => p.source.startsWith('pi/')).length, 3);
  assert.ok(!JSON.stringify(r).includes(FAKE_SECRET));
  const page = agentsPage(f.store, r.catalog, [], r);
  assert.equal(page.agents.length, 7); assert.equal(new Set(page.agents.map(a => a.id)).size, 7);
  assert.equal(snapshot(f.store), before);
});

test('migration writes once; db-done crash reruns same report without changing old tables or config fields', t => {
  const f = fixture(t), before = migrate(f.store, f.inputs, { dryRun: true });
  const configBefore = readFileSync(f.inputs.configPath, 'utf8');
  assert.throws(() => migrate(f.store, f.inputs, { dryRun: false, afterDb: () => { throw new Error('simulated interruption'); } }), /simulated/);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), configBefore);
  assert.equal(f.store.db.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-v1'").get()!.value, 'db-done');
  const dbDone = snapshot(f.store);
  assert.throws(() => migrate(f.store, f.inputs, { dryRun: false, afterDb: () => { throw new Error('simulated interruption'); } }), /simulated/);
  assert.equal(snapshot(f.store), dbDone);
  const first = migrate(f.store, f.inputs, { dryRun: false });
  assert.equal(JSON.stringify(first), JSON.stringify(before));
  assert.deepEqual(JSON.parse(readFileSync(f.inputs.configPath, 'utf8')).seats, JSON.parse(configBefore).seats);
  assert.equal(readFileSync(join(f.home, 'backup/config.pre-agents.json'), 'utf8'), configBefore);
  const after = snapshot(f.store), configAfter = readFileSync(f.inputs.configPath, 'utf8');
  const second = migrate(f.store, f.inputs, { dryRun: false });
  assert.deepEqual(first, second); assert.equal(snapshot(f.store), after); assert.equal(readFileSync(f.inputs.configPath, 'utf8'), configAfter);
  for (const a of first.aliases) for (const use of a.use === '*' ? ['main', 'change', 'check', 'research'] as const : [a.use]) {
    assert.deepEqual(resolveName(f.store, a.name, use), { pick: parsePickKey(a.pickKey), ...(a.ceiling ? { ceiling: a.ceiling } : {}) });
  }
  assert.equal(resolveName(f.store, 'example-missing', 'check'), null);
  const direct = first.aliases[0].pickKey; assert.deepEqual(resolveName(f.store, direct, 'change'), { pick: parsePickKey(direct) });
  // Exact-use rows beat wildcard rows even if wildcard was inserted first.
  f.store.db.prepare('INSERT INTO seat_alias VALUES(?,?,?,?)').run('example-shadow', '*', direct, 'ro');
  f.store.db.prepare('INSERT INTO seat_alias VALUES(?,?,?,?)').run('example-shadow', 'main', pickKey(first.team.main), null);
  assert.deepEqual(resolveName(f.store, 'example-shadow', 'main'), { pick: first.team.main });
  assert.equal(resolveName(f.store, 'example-shadow', 'research')!.ceiling, 'ro');
});

test('config-already-has-agents / DB empty uses backup and INSERT OR IGNORE preserves choices', t => {
  const f = fixture(t), first = migrate(f.store, f.inputs, { dryRun: false });
  f.store.db.exec('DELETE FROM migration_state; DELETE FROM seat_alias; DELETE FROM agent_choice');
  const config = JSON.parse(readFileSync(f.inputs.configPath, 'utf8')); delete config.seats;
  const r = migrate(f.store, { ...f.inputs, config }, { dryRun: false });
  assert.equal(JSON.stringify(r), JSON.stringify(first));
  assert.ok(f.store.db.prepare('SELECT count(*) AS n FROM seat_alias').get()!.n);
});

test('migration transaction rolls back all inserts on interruption inside DB writes', t => {
  const f = fixture(t), before = snapshot(f.store);
  f.store.db.exec("CREATE TRIGGER example_crash BEFORE INSERT ON seat_alias BEGIN SELECT RAISE(ABORT,'example-crash'); END");
  assert.throws(() => migrate(f.store, f.inputs, { dryRun: false }), /example-crash/);
  f.store.db.exec('DROP TRIGGER example_crash'); assert.equal(snapshot(f.store), before);
  const r = migrate(f.store, f.inputs, { dryRun: false }); assert.equal(r.aliases.length, 18);
});

test('live legacy rule tables stay unchanged while converted snapshots retain order and unresolved names', t => {
  const f = fixture(t);
  f.store.db.prepare('INSERT INTO team_rules(kind,lane,seats,origin,updatedAt) VALUES(?,?,?,?,?)').run('example-kind', 'review', JSON.stringify(['example-sol', 'example-missing']), 'typed', 1);
  const before = f.store.db.prepare('SELECT * FROM team_rules').all();
  const r = migrate(f.store, f.inputs, { dryRun: false });
  assert.deepEqual(f.store.db.prepare('SELECT * FROM team_rules').all(), before);
  const row = f.store.db.prepare("SELECT value FROM agent_choice WHERE key LIKE 'legacy:team_rules:%'").get()!;
  const converted = JSON.parse(String(row.value));
  assert.equal(converted.lane, 'check'); assert.equal(converted.seats[1], 'example-missing');
  assert.equal(converted.seats[0], r.aliases.find(a => a.name === 'example-sol')!.pickKey);
});

test('agent-use accounts retain provider and workspace execution identity', t => {
  const f = fixture(t);
  f.aiw.seats['example-wb-cn'] = { kind: 'agent_use', provider: 'workbuddy-cn', model: 'model-cn', workspace: true };
  const r = migrate(f.store, f.inputs, { dryRun: true });
  const alias = r.aliases.find(a => a.name === 'example-wb-cn')!;
  const p = parsePickKey(alias.pickKey)!;
  const run = r.catalog[p.agent].accounts[p.account].run as unknown as Record<string, unknown>;
  assert.equal(run?.provider, 'workbuddy-cn');
  assert.equal(run?.workspace, true);
});

test('mixed native and agent-use connections retain their own templates', t => {
  const f = fixture(t);
  f.aiw.seats['example-wb-cn'] = { kind: 'agent_use', provider: 'workbuddy-cn', model: 'model-cn', workspace: true };
  const r = migrate(f.store, f.inputs, { dryRun: true });
  assert.equal(r.catalog.workbuddy.template, 'agent-use');
  const global = parsePickKey(r.aliases.find(a => a.name === 'example-wb-global')!.pickKey)!;
  assert.equal(f.aiw.seats['example-wb-global'].kind, 'cli');
  assert.equal(r.catalog.workbuddy.accounts[global.account].run?.provider, 'workbuddy');
  assert.equal(r.catalog.workbuddy.accounts[global.account].run?.template, 'workbuddy');
  const cn = parsePickKey(r.aliases.find(a => a.name === 'example-wb-cn')!.pickKey)!;
  assert.equal(r.catalog.workbuddy.accounts[cn.account].run?.template, 'agent-use');
});
