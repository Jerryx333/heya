import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRuntimeTable, transportName, writeRuntimeTable, checkRuntimeTable } from '../src/agents/aiw-table.ts';
import { fixture } from './agents-fixture.ts';
import { migrate } from '../src/agents/legacy.ts';
import { loadCatalog, pickKey, validPick } from '../src/agents/catalog.ts';
import { readAiwInput } from '../src/agents/aiw-input.ts';
import { planRun } from '../src/agents/mode.ts';

test('generated recipes distinguish effort and use, preserve legacy ceiling and omit tool default model', t => {
  const f = fixture(t), report = migrate(f.store, f.inputs, { dryRun: true });
  const tools = { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: { kind: 'cli', adapter: 'codex', bin: 'example', argv_rw: ['write'], argv_ro: ['read'] } } };
  const catalog = { codex: report.catalog.codex };
  const aliases = report.aliases.filter(a => a.pickKey.startsWith('codex/'));
  const table = buildRuntimeTable(catalog, aliases, tools, f.config.accounts);
  const p = report.team.main;
  assert.notEqual(transportName(p, 'rw'), transportName({ ...p, effort: 'low' }, 'rw'));
  assert.notEqual(transportName(p, 'rw'), transportName(p, 'ro'));
  const alias = aliases.find(a => a.name === 'example-sol')!;
  assert.equal(table.seats['example-sol'].force_mode, 'ro');
  assert.equal(table.seats['example-sol'].agent_pick, alias.pickKey);
  assert.equal(table.seats[transportName(p, 'rw')].agent_pick, pickKey(p));
  const account = catalog.codex.accounts[p.account]; account.models.push({ id: '@default', label: 'Default' });
  const next = buildRuntimeTable(catalog, aliases, tools, f.config.accounts);
  assert.equal(next.seats[transportName({ ...p, model: '@default', effort: undefined }, 'rw')].model, '');
  assert.equal(JSON.stringify(next).includes('example-secret-never-in-report'), false);
  assert.notEqual(next.version, table.version);
  const execution = { breaker: { quota_minutes: 7 }, forward: { command: ['example-forward'] }, findings: { collect: true }, roles: { default: { write: ['example-codex'] } } };
  const configured = buildRuntimeTable(catalog, aliases, tools, f.config.accounts, new Set(), execution);
  assert.deepEqual((configured as unknown as Record<string, unknown>).forward, execution.forward);
  assert.deepEqual((configured as unknown as Record<string, unknown>).breaker, execution.breaker);
  // aiw refuses a whole table for one name that is no seat: names of accounts no longer in the catalog leave its settings.
  const kept = 'example-sol', stale = { roles: { default: { write: ['gone', kept], draft: ['gone'] }, pi: { review: ['gone-too'] } },
    panel_default: ['gone', kept], panel_free: ['gone'], substitute_limit: { gone: 1, [kept]: 2 }, map_default: 'gone', main_exclude: { claude: ['gone'] }, forward: { command: ['gone'] } };
  const cleaned = buildRuntimeTable(catalog, aliases, tools, f.config.accounts, new Set(), stale) as unknown as Record<string, unknown>;
  assert.deepEqual(cleaned.roles, { default: { write: [kept], draft: [] }, pi: { review: [] } });
  assert.deepEqual([cleaned.panel_default, cleaned.panel_free, cleaned.substitute_limit], [[kept], [], { [kept]: 2 }]);
  assert.equal('map_default' in cleaned, false);
  assert.deepEqual([cleaned.main_exclude, cleaned.forward], [stale.main_exclude, stale.forward], 'what aiw does not check against seats stays as written');
  assert.equal(stale.roles.default.write.length, 2, 'the settings handed in are not changed');
  assert.equal((buildRuntimeTable(catalog, aliases, tools, f.config.accounts, new Set(), { map_default: 'draft' }) as unknown as Record<string, unknown>).map_default, 'draft', 'a role name is no seat name');
  const paused = buildRuntimeTable(catalog, aliases, tools, f.config.accounts, new Set([`model:${alias.pickKey}`]));
  assert.equal(paused.seats['example-sol'].disabled, true);
  assert.ok(Object.values(paused.seats).filter(row => row.agent_pick === alias.pickKey).every(row => row.disabled === true));
  const path = join(f.home, 'runtime.json'); writeRuntimeTable(path, table);
  assert.equal(checkRuntimeTable(path, table.version), true);
  assert.equal(checkRuntimeTable(path, next.version), false);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).version, table.version);
  const damaged = JSON.parse(readFileSync(path, 'utf8')); damaged.seats['example-sol'].force_mode = 'rw';
  writeFileSync(path, JSON.stringify(damaged)); assert.equal(checkRuntimeTable(path, table.version), false);
  const collision = { ...aliases[0], name: transportName(p, 'rw'), use: '*' as const };
  assert.throws(() => buildRuntimeTable(catalog, [...aliases, collision], tools, f.config.accounts), /collision/);
});

test('runtime generation rejects unsupported tools and prevents alias collisions', t => {
  const f = fixture(t), report = migrate(f.store, f.inputs, { dryRun: true });
  assert.throws(() => buildRuntimeTable(report.catalog, report.aliases, { version: 0, tools: {} }, f.config.accounts), /capability/);
  assert.throws(() => buildRuntimeTable(report.catalog, report.aliases, { version: 1, capabilities: ['tool-templates-v1'], tools: {} }, f.config.accounts), /template/);
  const tools = { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: { kind: 'agent_use', provider: 'example' } } };
  assert.throws(() => buildRuntimeTable({ codex: report.catalog.codex }, [], tools, f.config.accounts), /credential|runner/);
});

test('runtime agent-use rows retain distinct providers and do not grant workspace implicitly', t => {
  const f = fixture(t);
  f.aiw.seats['example-wb-cn'] = { kind: 'agent_use', provider: 'workbuddy-cn', model: 'model-cn', workspace: true };
  const report = migrate(f.store, f.inputs, { dryRun: true });
  const catalog = { workbuddy: report.catalog.workbuddy };
  for (const account of Object.values(catalog.workbuddy.accounts)) account.freeOnly = true;
  const table = buildRuntimeTable(catalog, [], { version: 1, capabilities: ['tool-templates-v1'], tools: { 'agent-use': { kind: 'agent_use' }, workbuddy: { kind: 'cli', bin: 'example-cli', argv_ro: ['read'], argv_rw: ['write'] } } }, f.config.accounts);
  assert.ok(Object.values(table.seats).some(row => row.provider === 'workbuddy-cn' && row.workspace === true && row.kind === 'agent_use'));
  assert.ok(Object.values(table.seats).some(row => row.provider === 'workbuddy' && row.kind === 'cli' && row.bin === 'example-cli'));
  assert.ok(Object.values(table.seats).every(row => row.free_only === true));
});

test('reloading generated transports retains readonly evidence for the exact account and model', t => {
  const f = fixture(t), report = migrate(f.store, f.inputs, { dryRun: true });
  const tools = { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] } } };
  const catalog = { codex: report.catalog.codex }, table = buildRuntimeTable(catalog, [], tools, f.config.accounts);
  writeFileSync(join(f.home, 'tools.json'), JSON.stringify(tools));
  writeRuntimeTable(f.config.aiwConfig!, table);
  writeFileSync(join(f.home, 'seats.json'), JSON.stringify({ seats: { obsolete: { kind: 'cli', argv_rw: ['old-write'] } } }));
  assert.equal(readAiwInput(f.config).seats.obsolete, undefined);
  const loaded = loadCatalog({ ...f.config, agents: catalog })!;
  assert.equal(validPick(loaded, report.team.main, 'check'), null);
  writeFileSync(join(f.home, 'tools.json'), JSON.stringify({ ...tools, tools: { codex: { ...tools.tools.codex, workspace: true } } }));
  assert.deepEqual(readAiwInput(f.config).seats[transportName(report.team.main, 'rw')].argv_rw, ['write']);
  assert.equal(readAiwInput(f.config).seats[transportName(report.team.main, 'rw')].workspace, undefined);
  const runtime = { path: f.config.aiwConfig!, version: table.version };
  f.store.prepare('INSERT INTO seat_alias(name,use,pick,ceiling) VALUES(?,?,?,?)').run('aaa-readonly', '*', pickKey(report.team.main), 'ro');
  assert.equal(planRun(loaded, f.store, report.team.main, 'change', undefined, runtime).mode, 'rw');
  assert.equal(planRun(loaded, f.store, report.team.main, 'change', 'ro', runtime).mode, 'ro');
  assert.equal(planRun(loaded, f.store, report.team.main, 'check', undefined, runtime).transport, transportName(report.team.main, 'ro'));
  assert.throws(() => planRun(loaded, f.store, report.team.main, 'check', undefined, { ...runtime, version: 'stale' }), /version/);
  const damaged = structuredClone(table); damaged.seats[transportName(report.team.main, 'ro')].argv_ro = ['changed'];
  writeRuntimeTable(f.config.aiwConfig!, damaged);
  assert.throws(() => loadCatalog({ ...f.config, agents: catalog }), /runtime/);
  assert.throws(() => planRun(loaded, f.store, report.team.main, 'check', undefined, runtime), /version/);
});

test('Codex API webSearch policy reaches both dispatch recipes without changing aiw account schema', () => {
  const cat = { codex: { label: 'Codex', runner: 'codex' as const, accounts: { relay: { label: 'Relay', credential: 'relay', cost: 'metered' as const, private: true, models: [{ id: 'model', label: 'Model' }] } } } };
  const recipe = ['{bin}', 'exec', '--json', '{prompt}'];
  const tools = { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: { kind: 'cli', adapter: 'codex', argv_rw: recipe, argv_ro: recipe } } };
  for (const webSearch of [undefined, true, false]) {
    const accounts = { relay: { kind: 'api' as const, agent: 'codex' as const, label: 'Relay', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'], ...(webSearch === undefined ? {} : { webSearch }) } };
    const table = buildRuntimeTable(cat, [], tools, accounts);
    for (const row of Object.values(table.seats)) {
      for (const key of ['argv_rw', 'argv_ro']) assert.deepEqual(row[key], webSearch === false ? ['{bin}', 'exec', '-c', 'web_search="disabled"', '--json', '{prompt}'] : recipe);
      assert.deepEqual(row.account, { api: { base_url: accounts.relay.baseUrl, key_command: accounts.relay.apiKeyCommand } });
    }
  }
  assert.deepEqual(tools.tools.codex.argv_rw, recipe);
});
