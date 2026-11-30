import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { localBindings, bindingOffers, resolveSelection } from '../src/models/bindings.ts';
import type { AccountDef, Catalog } from '../src/agents/types.ts';

const selection = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' as const };
const api = { baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/example/key-reference'] };
const models = [{ id: selection.model.id, label: 'Opus 5.5', maker: 'anthropic', efforts: ['medium' as const] }];
function duplicateKey(): Catalog {
  return { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    sub: { label: 'Claude subscription', cost: 'subscription', private: true, models },
    credits: { label: 'Credits', cost: 'credits', private: true, models,
      run: { account: { api: { base_url: api.baseUrl + '/', key_command: api.apiKeyCommand } } } },
    key: { label: 'API', credential: 'key', cost: 'metered', private: true, models },
  } } };
}
test('subscription unavailable: Auto cannot use a duplicated API key as credits without consent', () => {
  const catalog = duplicateKey(), accounts = { key: { kind: 'api' as const, agent: 'claude' as const, label: 'API', ...api } };
  const bindings = localBindings(catalog, { accounts, available: p => p.account !== 'sub' });
  assert.deepEqual(resolveSelection(bindings, selection), { refuse: 'metered-consent' });
  assert.ok(bindingOffers(bindings, catalog).every(o => o.billing === 'metered'));
  assert.ok('binding' in resolveSelection(bindings, selection, { meteredOk: true }));
});

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store/index.ts';
import { accountIdentity, resolveAccountPick } from '../src/agents/account-identity.ts';
import { dedupeAccounts } from '../src/agents/account-dedupe.ts';
import { planAccountMigration, applyAccountMigration } from '../src/agents/account-migration.ts';
import { reconcileAgentAccounts } from '../src/agents/accounts.ts';
import { parsePickKey, pickKey, catalogCapabilities } from '../src/agents/catalog.ts';
import { resolveName } from '../src/agents/aliases.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { projectTask } from '../src/agents/task-identity.ts';
import { aliasModeRefusal } from '../src/agents/alias-mode.ts';
import { planRun } from '../src/agents/mode.ts';
import { buildRuntimeTable } from '../src/agents/aiw-table.ts';
import { offeredSeats } from '../src/agents/offered.ts';
import type { Pick } from '../src/agents/types.ts';
import type { ToolFile } from '../src/agents/private-tools.ts';
import { spawnSync } from 'node:child_process';
import { taskOptions } from '../src/models/cells.ts';
import { Hc } from '../src/agent/hc.ts';

const credentials = {
  claude: { kind: 'claude' as const, label: 'Claude subscription' },
  chatgpt: { kind: 'chatgpt' as const, label: 'ChatGPT subscription' },
  'anthropic-api': { kind: 'api' as const, agent: 'claude' as const, label: 'Official API', ...api },
  direct: { kind: 'native-api' as const, protocol: 'anthropic-messages' as const, label: 'Official API', ...api },
};
function migrationFixture() {
  const catalog = duplicateKey();
  const def = catalog['claude-code']!;
  const sub = def.accounts.sub!; delete def.accounts.sub; delete def.accounts.key;
  sub.credential = 'claude'; sub.run = { template: 'claude-code' }; def.accounts['claude-93cd71a3'] = sub;
  def.accounts.claude = { ...sub, credential: undefined, run: { template: 'private-ro' } };
  def.accounts['claude-30c3d2e8'] = { ...sub, credential: undefined, models: [{ id: 'opus', label: 'opus', efforts: ['medium'] }] };
  def.accounts['anthropic-api'] = { label: 'Official API', credential: 'anthropic-api', cost: 'metered', private: true, models };
  def.accounts['claude-api'] = def.accounts.credits!; delete def.accounts.credits;
  catalog.codex = { runner: 'codex', label: 'Codex', accounts: {
    chatgpt: { label: 'ChatGPT', credential: 'chatgpt', private: true, cost: 'subscription', models: [{ id: 'gpt-6.1-sol', label: 'Sol', efforts: ['low'] }] },
    'chatgpt-e9bffd83': { label: 'ChatGPT duplicate', credential: 'chatgpt', private: true, cost: 'subscription', models: [{ id: 'gpt-6.1-sol', label: 'Sol', efforts: ['low'] }], run: { template: 'private-codex-ro' } },
    'chatgpt-bb0d6e1f': { label: 'ChatGPT astra', private: true, cost: 'subscription', models: [{ id: 'gpt-6-astra', label: 'Astra' }] },
  } };
  catalog['claude-api'] = { runner: 'native-api', label: 'Direct', accounts: { 'claude-direct': {
    label: 'Official API', credential: 'direct', private: true, cost: 'metered', models: [{ id: selection.model.id, label: 'Opus', maker: 'anthropic' }],
  } } };
  const tools: ToolFile = { version: 1, capabilities: ['tool-templates-v1'], tools: {
    'claude-code': { kind: 'cli', adapter: 'claude', bin: 'claude', argv_rw: ['--write'], argv_ro: ['--read'] },
    codex: { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['--write'], argv_ro: ['--read'] },
    'private-ro': { kind: 'cli', adapter: 'claude', bin: 'claude', argv_rw: ['--read'], argv_ro: ['--read'], ro_only: true },
    'private-codex-ro': { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['--read'], argv_ro: ['--read'], ro_only: true },
  } };
  return { catalog, tools };
}
test('Opus 5.5 默认强度走订阅、cell ready，Claude Code 不带 --effort', async t => {
  const f = baseFixture(t), { catalog } = migrationFixture();
  // Same account/model shape as the reported configuration; no live files or credentials are read.
  for (const account of Object.values(catalog['claude-code']!.accounts)) {
    account.models = account.models.map(model => ({ ...model, allowDefaultEffort: true }));
  }
  const cat = dedupeAccounts(catalog, credentials);
  const bindings = localBindings(cat, { accounts: credentials, available: () => true });
  const defaultSelection = { ...selection, effort: null };
  const result = resolveSelection(bindings, defaultSelection);
  assert.ok('binding' in result, JSON.stringify(result));
  assert.equal(result.binding.billing, 'subscription');
  assert.equal(result.binding.pick.agent, 'claude-code');
  assert.equal(result.binding.pick.account, 'claude');
  assert.equal(result.binding.pick.effort, undefined);
  assert.deepEqual(resolveSelection(bindings.filter(b => b.billing === 'metered'), defaultSelection), { refuse: 'metered-consent' });
  const unavailable = localBindings(cat, { accounts: credentials, available: p => p.account !== 'claude' });
  assert.deepEqual(resolveSelection(unavailable, defaultSelection), { refuse: 'metered-consent' });
  const offers = bindingOffers(bindings, cat);
  const options = taskOptions({ id: 'local', name: 'Example Mac', offers, reading: { receivedAt: 1000, status: {
    computer: 'local', name: 'Example Mac', boot: 'boot', protocol: 1, cores: 8, cpuIdle: .9,
    memTotalMiB: 32000, memFreeMiB: 20000, memPressure: 1, userActive: false, onBattery: false,
    capacity: 10, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [{ kind: 'claude', ready: true }], owns: [], repos: [],
  } } }, [], { privateWork: false }, 1000);
  assert.deepEqual(options.cells.find(c => c.choice === 'anthropic/claude-opus-5-5' && c.effort === null), {
    choice: 'anthropic/claude-opus-5-5', effort: null, computer: 'local', state: 'ready', billing: 'subscription',
  });
  const task = f.store.createAgentTask({ title: 'Example', cwd: f.home, kind: 'claude', seat: pickKey(result.binding.pick),
    model: result.binding.pick.model, effort: result.binding.selection.effort, selection: JSON.stringify(defaultSelection), outlet: 'app' }, () => 'Example');
  assert.equal(task.effort, null);
  const commands: string[] = [];
  const hc = new Hc({ socketPath: '/unused', shell: '/bin/zsh' }, async (method, params) => {
    if (method === 'terminal.run') commands.push((params.argv as string[])[4]!);
    return { result: method === 'terminal.get' ? { state: 'live', status: { state: 'idle' } } : {} };
  });
  const workspace = await hc.createWorkspace({ label: 'example', cwd: f.home, env: {} });
  await hc.startClaude({ name: 'example', paneId: workspace.paneId, settingsPath: join(f.home, 'settings.json'),
    model: task.model ?? undefined, effort: task.effort ?? undefined });
  assert.equal(commands.length, 1);
  assert.match(commands[0]!, /--model.*claude-opus-5-5/);
  assert.ok(!commands[0]!.includes('--effort'));
});
test('identity normalizes references and login paths, isolates unknown/free/local identities', () => {
  const { catalog } = migrationFixture(), def = catalog['claude-code']!;
  const identity = (id: string) => accountIdentity('claude-code', id, def, def.accounts[id]!, credentials);
  assert.equal(identity('claude-api'), identity('anthropic-api'));
  assert.equal(identity('claude'), identity('claude-93cd71a3'));
  const a = def.accounts.claude!;
  assert.notEqual(accountIdentity('claude-code', 'other', def, { ...a, endpoint: { localPort: 1 } }), identity('claude'));
  assert.notEqual(accountIdentity('claude-code', 'other', def, { ...a, freeOnly: false }), identity('claude'));
  const ownHome = { ...a, run: { env: { CLAUDE_CONFIG_DIR: '~/other/' } } };
  assert.notEqual(accountIdentity('claude-code', 'other', def, ownHome), identity('claude'));
  assert.equal(accountIdentity('claude-code', 'other', def, ownHome), accountIdentity('claude-code', 'x', def,
    { ...ownHome, run: { env: { CLAUDE_CONFIG_DIR: join(process.env.HOME!, 'other') } } }));
  assert.ok(!identity('claude-api').includes(api.apiKeyCommand[0]!));
});
test('migration rewrites live choices, keeps historical rows, supports old names and old account keys', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-identity-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const { catalog, tools } = migrationFixture();
  const oldKeys = ['claude-code/claude-30c3d2e8:opus@medium', 'claude-code/claude-93cd71a3:claude-opus-5-5@medium', 'codex/chatgpt-e9bffd83:gpt-6.1-sol@low'];
  const mapping = {
    claude: ['claude-code/claude:claude-opus-5-5@medium', 'ro'],
    'claude-api': ['claude-code/claude-api:claude-opus-5-5@medium', 'ro'],
    'claude-api-main': ['claude-code/anthropic-api:claude-opus-5-5@medium', null],
    'claude-opus': [oldKeys[1], null], 'claude-sonnet': [oldKeys[1], null], 'claude-write': [oldKeys[0], null],
    codex: ['codex/chatgpt:gpt-6.1-sol@low', null], 'codex-sol': [oldKeys[2], 'ro'],
    'codex-astra': ['codex/chatgpt-bb0d6e1f:gpt-6-astra', 'ro'],
  };
  const put = store.prepare('INSERT INTO seat_alias(name,use,pick,ceiling) VALUES(?,?,?,?)');
  for (const [name, [key, ceiling]] of Object.entries(mapping)) put.run(name, '*', key!, ceiling ?? null);
  store.prepare("INSERT INTO agent_choice VALUES('main',?,0)").run(oldKeys[1]!);
  store.prepare("INSERT INTO agent_choice VALUES('lane:check',?,0)").run(JSON.stringify({ primary: { kind: 'pick', pick: parsePickKey(oldKeys[2]!) }, backups: [] }));
  store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done')").run();
  // Use the real table's default values to seed one historical row; migration must leave it byte-for-byte intact.
  store.prepare("INSERT INTO agent_tasks(id,title,cwd,kind,outlet,seat,status,createdAt,updatedAt) VALUES(1,'example','/tmp','claude','example',?,'idle',1,1)").run(oldKeys[0]!);
  const before = JSON.stringify(store.prepare('SELECT * FROM agent_tasks').all());
  const raw = { agentCatalogVersion: 1, agents: catalog, accounts: credentials };
  const plan = planAccountMigration(raw, tools, store.db); applyAccountMigration(store.db, plan);
  writeFileSync(join(home, 'config.json'), JSON.stringify(plan.config));
  assert.equal(JSON.stringify(store.prepare('SELECT * FROM agent_tasks').all()), before);
  assert.deepEqual(planAccountMigration(plan.config, plan.tools, store.db).changes, []);
  const cat = plan.config.agents as Catalog;
  for (const [name] of Object.entries(mapping)) {
    const resolved = resolveName(store, name, 'main'); assert.ok(resolved, name);
    assert.ok(cat[resolved.pick.agent]?.accounts[resolved.pick.account], name);
  }
  for (const name of ['claude', 'claude-api', 'codex-sol', 'codex-astra']) {
    assert.equal(aliasModeRefusal(store, name, 'rw'), 'readonly-agent-alias');
    assert.equal(aliasModeRefusal(store, name, 'ro'), null);
  }
  for (const old of oldKeys) {
    const p = resolveName(store, old, 'main')!.pick;
    assert.ok(['claude', 'chatgpt'].includes(p.account));
    assert.equal(resolveAccountPick(cat, parsePickKey(old)!).account, p.account);
    assert.ok(activeSeats(store, cat)[old], 'session/switch/handoff seat table accepts old keys');
  }
  assert.equal(projectTask(store, store.prepare('SELECT * FROM agent_tasks WHERE id=1').get() as any).seat, 'claude-code/claude:opus@medium');
  const table = buildRuntimeTable(cat, plan.aliases.map(a => ({ name: a.name, use: '*' as const, pickKey: a.pick, ceiling: a.ceiling as 'ro' | undefined })), plan.tools, credentials);
  assert.equal(table.seats.claude?.force_mode, 'ro');
  assert.equal(table.seats['codex-sol']?.force_mode, 'ro');
  const paid = parsePickKey('claude-code/anthropic-api:claude-opus-5-5@medium')!;
  catalogCapabilities(cat, { readonly: new Set([pickKey(paid)]) });
  assert.equal(planRun(cat, store, paid, 'check').mode, 'ro', 'paid review remains dispatch without creation consent');
  const keyA = accountIdentity('claude-code', 'anthropic-api', cat['claude-code']!, cat['claude-code']!.accounts['anthropic-api']!, credentials);
  assert.equal(keyA, accountIdentity('claude-api', 'claude-direct', cat['claude-api']!, cat['claude-api']!.accounts['claude-direct']!, credentials));
  const offered = offeredSeats(store, activeSeats(store, cat));
  assert.equal([...offered.lead].filter(k => k.startsWith('claude-api/')).length, 0, 'new tasks prefer CLI');
  const direct = 'claude-api/claude-direct:claude-opus-5-5';
  const fromDirect = offeredSeats(store, activeSeats(store, cat), direct);
  assert.ok(!fromDirect.lead.has(direct), 'new task choices prefer CLI even when main uses direct');
  assert.ok([...fromDirect.lead].some(k => k.startsWith('claude-code/anthropic-api:')));
  assert.ok(!JSON.stringify(plan.changes).includes(api.apiKeyCommand[0]!));
});
test('config writes preserve existing duplicates and reuse only a newly added identity', () => {
  const { catalog } = migrationFixture();
  const first = reconcileAgentAccounts({ agentCatalogVersion: 1, agents: catalog, accounts: credentials });
  const second = reconcileAgentAccounts(first);
  assert.deepEqual(second, first);
  const cat = first.agents as Catalog;
  assert.equal(Object.keys(cat.codex!.accounts).length, 3);
  assert.deepEqual(Object.keys(cat.codex!.accounts), Object.keys(catalog.codex!.accounts));
  for (const [id, a] of Object.entries(catalog.codex!.accounts)) assert.deepEqual(cat.codex!.accounts[id], { ...a, label: a.credential ? credentials.chatgpt.label : a.label });
  assert.equal(cat['claude-code']!.accounts.claude!.run?.template, 'private-ro');
  assert.ok(dedupeAccounts(cat, credentials)['claude-code']!.accounts.claude!.models.some(m => m.id === 'opus'));
  const inline = duplicateKey(); delete inline['claude-code']!.accounts.key;
  const reused = reconcileAgentAccounts({ agentCatalogVersion: 1, agents: inline, accounts: { key: { ...credentials['anthropic-api'] } } }).agents as Catalog;
  assert.equal(Object.keys(reused['claude-code']!.accounts).filter(id => id !== 'sub').length, 1);
  assert.equal(reused['claude-code']!.accounts.credits!.cost, 'metered');
});

function toolLoginFixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-tool-login-')), store = new Store(join(home, 'heya.db'));
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const account = (model: string) => ({ label: 'Login', cost: 'metered' as const, private: true, models: [{ id: model, label: model }] });
  const catalog: Catalog = {
    pi: { label: 'pi', runner: 'aiw', template: 'agent-use', accounts: {
      deepseek: { ...account('deepseek/deepseek-v4-pro'), run: { template: 'pi-deepseek' } },
      'deepseek-flash': { ...account('deepseek/deepseek-flash'), run: { template: 'pi-deepseek' } },
      pi: { ...account('sample-provider/model'), run: { template: 'pi' } },
    } },
    omp: { label: 'omp', runner: 'aiw', template: 'omp', accounts: { omp: account('sample-provider/model') } },
  };
  const recipe = (bin: string) => ({ kind: 'cli', adapter: 'pi', bin, argv_rw: ['--write'], argv_ro: ['--read'] });
  const tools: ToolFile = { version: 1, capabilities: ['tool-templates-v1'], tools: {
    'pi-deepseek': recipe('pi-deepseek'), pi: recipe('pi'), omp: recipe('omp'),
  } };
  return { home, store, catalog, tools, raw: { agentCatalogVersion: 1, agents: catalog } };
}
test('tool default login requires the same runner and recipe and no unknown auth overrides', t => {
  const { catalog } = toolLoginFixture(t), def = catalog.pi!, a = def.accounts.deepseek!;
  const identity = accountIdentity('pi', 'deepseek', def, a);
  assert.equal(identity, accountIdentity('pi', 'deepseek-flash', def, def.accounts['deepseek-flash']!));
  assert.equal(identity, accountIdentity('other', 'login', { ...def, template: 'pi-deepseek' }, { ...a, run: undefined }));
  const overrides: Partial<AccountDef>[] = [
    { credential: 'unresolved' }, { run: { template: 'omp' } },
    { run: { template: 'pi-deepseek', account: { codex_home: '~/separate' } } },
    { run: { template: 'pi-deepseek', env: { PI_CODING_AGENT_DIR: '${OTHER_LOGIN}' } } },
    { run: { template: 'pi-deepseek', env: { HOME: '${OTHER_HOME}' } } },
    { run: { template: 'pi-deepseek', env: { UNKNOWN_AUTH_REF: '${OTHER_AUTH}' } } },
    { endpoint: { localPort: 1234 } }, { freeOnly: false },
  ];
  for (const override of overrides) assert.notEqual(identity, accountIdentity('pi', 'other', def, { ...a, ...override }));
  assert.notEqual(identity, accountIdentity('pi', 'other', { ...def, runner: 'codex' }, a));
  const unknown = { ...def, template: undefined };
  assert.notEqual(accountIdentity('pi', 'a', unknown, { ...a, run: undefined }), accountIdentity('pi', 'b', unknown, { ...a, run: undefined }));
  const reconciled = reconcileAgentAccounts({ agentCatalogVersion: 1, agents: catalog }).agents as Catalog;
  assert.deepEqual(Object.keys(reconciled.pi!.accounts), ['deepseek', 'deepseek-flash', 'pi']);
  assert.deepEqual(Object.keys(reconciled.omp!.accounts), ['omp']);
});
test('migration merges pi default logins, preserves tool boundaries and removes only unused dangling aliases', t => {
  const { home, store, catalog, tools, raw } = toolLoginFixture(t);
  const oldKey = 'pi/deepseek-flash:deepseek%2Fdeepseek-flash', target = 'pi/deepseek:deepseek%2Fdeepseek-flash';
  const insert = store.prepare('INSERT INTO seat_alias(name,use,pick) VALUES(?,?,?)');
  insert.run('deepseek-flash', '*', oldKey);
  insert.run('deepseek-flash-cc', '*', 'claude-code/deepseek:deepseek-flash');
  insert.run('used-missing', '*', 'pi/missing:model');
  insert.run('used-missing', 'check', 'pi/missing:model');
  insert.run('lead-missing', '*', 'pi/missing:model');
  store.prepare("INSERT INTO agent_choice VALUES('default:pi/deepseek','deepseek%2Fdeepseek-v4-pro',0)").run();
  store.prepare("INSERT INTO agent_choice VALUES('legacy:pi',?,0)").run(JSON.stringify('pi/deepseek:deepseek%2Fdeepseek-v4-pro'));
  store.prepare("INSERT INTO agent_tasks(id,title,cwd,kind,outlet,seat,lead,status,createdAt,updatedAt,closedAt) VALUES(1,'history','/tmp','aiw','app','used-missing','lead-missing','idle',1,1,2)").run();
  const before = JSON.stringify(store.prepare('SELECT * FROM agent_tasks').all());
  const plan = planAccountMigration(raw, tools, store.db);
  assert.ok(plan.changes.includes('account pi/deepseek (deepseek-flash; metered)'));
  assert.ok(plan.changes.some(line => line.startsWith('remove alias deepseek-flash-cc')));
  assert.equal(plan.aliases.find(a => a.name === 'deepseek-flash')?.pick, target);
  assert.ok(!plan.aliases.some(a => a.name === 'deepseek-flash-cc'));
  assert.equal(plan.warnings.length, 3);
  assert.ok(plan.warnings.every(line => /keep alias .*target account missing; referenced by task/.test(line)));
  assert.deepEqual(catalog.pi!.accounts['deepseek-flash']!.aliases, undefined, 'planning leaves input unchanged');
  applyAccountMigration(store.db, plan);
  assert.equal(JSON.stringify(store.prepare('SELECT * FROM agent_tasks').all()), before);
  assert.equal(store.prepare("SELECT count(*) AS n FROM seat_alias WHERE name='used-missing'").get()?.n, 2);
  assert.equal(store.prepare("SELECT count(*) AS n FROM seat_alias WHERE name='deepseek-flash-cc'").get()?.n, 0);
  const cat = plan.config.agents as Catalog;
  assert.deepEqual(resolveAccountPick(cat, parsePickKey(oldKey)!), parsePickKey(target));
  writeFileSync(join(home, 'config.json'), JSON.stringify(plan.config));
  writeFileSync(join(home, 'agent-tools.json'), JSON.stringify(plan.tools));
  const offered = offeredSeats(store, activeSeats(store, cat));
  assert.equal(offered.dispatch.size, 3, 'DeepSeek is one row; sample-provider through pi and omp remain two');
  for (const agent of ['pi', 'omp']) assert.ok([...offered.dispatch].some(name => name === transportName(parsePickKey(`${agent}/${agent}:sample-provider%2Fmodel`)!, 'rw')));
  const again = planAccountMigration(plan.config, plan.tools, store.db);
  assert.deepEqual(again.changes, []);
  assert.deepEqual(again.warnings, plan.warnings);
  const cli = spawnSync(process.execPath, ['scripts/migrate-account-identity.ts', '--home', home, '--dry-run'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.trim(), 'no changes');
  assert.match(cli.stderr, /warning: keep alias used-missing/);
});

import { fixture as baseFixture } from './agents-fixture.ts';
import { taskLead } from '../src/agents/task-identity.ts';
import { readConfig } from '../src/config/index.ts';
import { switchTaskSeat } from '../src/agent/tasks.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { dispatchAdmission } from '../src/agent/hook-dispatch.ts';
import { dispatchRefusal, refusalReason } from '../src/agent/dispatch-refusal.ts';
import { writeRuntimeTable, transportName } from '../src/agents/aiw-table.ts';
import { initializeTeam } from '../src/team/service.ts';
import { bindActiveConfig } from '../src/agents/compat.ts';
import { readFileSync } from 'node:fs';

test('old account keys create sessions, switch models and arrive through handoff; readonly aliases reject writes at dispatch', async t => {
  const f = baseFixture(t), { catalog, tools } = migrationFixture();
  const cat = dedupeAccounts(catalog, credentials);
  const file = JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8'));
  delete file.seats; delete file.seatRoles;
  file.agents = cat; file.accounts = credentials; file.agentCatalogVersion = 1;
  file.agent = { ...file.agent, seat: undefined, kind: undefined, model: undefined, effort: undefined, account: undefined };
  file.aiwConfig = join(f.home, 'runtime.json');
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(file));
  f.store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done')").run();
  f.store.prepare("INSERT INTO agent_choice VALUES('main','codex/chatgpt:gpt-6.1-sol@low',0)").run();
  f.store.prepare("INSERT INTO seat_alias(name,use,pick,ceiling) VALUES('codex-sol','*','codex/chatgpt:gpt-6.1-sol@low','ro')").run();
  writeFileSync(join(f.home, 'agent-tools.json'), JSON.stringify(tools));
  writeRuntimeTable(file.aiwConfig, buildRuntimeTable(cat, [{ name: 'codex-sol', use: '*', pickKey: 'codex/chatgpt:gpt-6.1-sol@low', ceiling: 'ro' }], tools, credentials));
  const config = readConfig(f.home); bindActiveConfig(f.store, config); initializeTeam(f.store, config, 1);
  const oldKeys = ['claude-code/claude-30c3d2e8:opus@medium', 'claude-code/claude-93cd71a3:claude-opus-5-5@medium', 'codex/chatgpt-e9bffd83:gpt-6.1-sol@low'];
  for (const key of oldKeys) {
    const kind = key.startsWith('codex/') ? 'codex' : 'claude';
    const lead = taskLead(f.store, { kind, seat: key, model: null, effort: null });
    assert.equal(lead, pickKey(resolveAccountPick(cat, parsePickKey(key)!)));
    const task = f.store.createAgentTask({ title: 'Example', cwd: f.home, kind, seat: key, model: null, effort: null, outlet: 'app' }, () => 'Example');
    assert.equal(task.lead, lead);
    const result = switchTaskSeat(f.store, task.id, { seat: key }, config.seats);
    assert.ok(!('error' in result), JSON.stringify(result));
    const session = f.store.createAgentSession({ logical: `task:${task.id}`, seat: key, kind, cwd: f.home, agentName: `example-${task.id}`, tokenHash: String(task.id).padStart(64, '0') });
    assert.equal(resolveName(f.store, session.seat!, 'main')!.pick.account, parsePickKey(lead!)!.account);
    const host = new Handoff({ store: f.store, heyaHome: f.home, kinds: ['claude', 'codex'], now: () => 1000,
      taskDir: () => join(f.home, 'hosted'), log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {},
      policy: () => buildGuard({}, [], 60000), send: async () => [] });
    host.inbox('A', { envelopes: [{ id: `old-${task.id}`, task: 100 + task.id, epoch: 0, kind: 'start', kindOf: kind, seat: key, prompt: 'Example', policy: buildGuard({}, [], 60000) }] });
    assert.ok(f.store.prepare('SELECT task FROM computer_hosted WHERE originTask=?').get(100 + task.id), 'handoff accepts old account key');
  }
  const task = f.store.createAgentTask({ title: 'Review', cwd: f.home, kind: 'codex', seat: 'codex/chatgpt:gpt-6.1-sol@low', model: null, effort: null, outlet: 'app' }, () => 'Example');
  const session = f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: f.home, agentName: 'review', tokenHash: 'b'.repeat(64) });
  const deps = { store: f.store, seats: config.seats, aiwConfig: config.aiwConfig } as any;
  const write = dispatchAdmission(deps, session, 'aiw codex-sol /example 30 /example/brief --no-fallback', ['codex-sol'], undefined, task, undefined);
  assert.ok('reason' in write);
  assert.match(write.reason, /codex-sol.*只读旧名.*--ro.*--text/);
  assert.equal(write.result, 'dispatch-shape');
  assert.deepEqual(write.repair, { scope: 'readonly-mode-flag-only', maxRetries: 1 });
  const paid = parsePickKey('claude-code/anthropic-api:claude-opus-5-5@medium')!, read = transportName(paid, 'ro');
  const review = dispatchAdmission(deps, session, `aiw ${read} /example 30 /example/brief --ro --no-fallback`, [read], undefined,
    { ...task, allow: JSON.stringify({ review: read }) }, undefined);
  assert.ok('chains' in review, 'a metered review uses dispatch admission, without new-task metered consent: ' + JSON.stringify(review));
  // aiw knows rows only; a pick key named in a dispatch gets the row for this call's mode, once.
  const allowed = { ...task, allow: JSON.stringify({ review: pickKey(paid) }) };
  for (const [flags, mode] of [['--ro', 'ro'], ['--text', 'text'], ['', 'rw']] as const) {
    const named = dispatchAdmission(deps, session, `aiw ${pickKey(paid)} /example 30 /example/brief ${flags} --no-fallback`, [pickKey(paid)], undefined, allowed, undefined);
    assert.ok('reason' in named);
    assert.ok(named.reason.includes(transportName(paid, mode)), named.reason);
    assert.equal(named.result, 'dispatch-shape');
    assert.deepEqual(named.repair, { scope: 'seat-transport-name-only', maxRetries: 1 });
    assert.match(refusalReason(dispatchRefusal({ decision: 'deny', ...named }), ''), /仅把座位名换成提示里的 aiw 座位名/);
  }
  const rewritten = dispatchAdmission(deps, session, `aiw ${read} /example 30 /example/brief --ro --no-fallback`, [read], undefined, allowed, undefined);
  assert.ok('chains' in rewritten, 'the row of an allowed pick key passes: ' + JSON.stringify(rewritten));
  const unknown = 'claude-code/nobody:claude-opus-5-5@medium';
  const missing = dispatchAdmission(deps, session, `aiw ${unknown} /example 30 /example/brief --ro --no-fallback`, [unknown], undefined, allowed, undefined);
  assert.ok('reason' in missing && !missing.repair && /派单表里也没有/.test(missing.reason), JSON.stringify(missing));
  const chained = dispatchAdmission(deps, session, `aiw ${read} /example 30 /example/brief --ro --chain ${read},${pickKey(paid)}`, [read], undefined, allowed, undefined);
  assert.ok('reason' in chained && chained.reason.includes(read) && chained.repair, JSON.stringify(chained));
  const flowRead = { seats: [pickKey(paid)], texts: [''], paths: ['/example/f.json'], invocations: [{ seat: pickKey(paid), text: true, fallback: false }] } as any;
  const inFlow = dispatchAdmission(deps, session, 'aiw flow run /example/f.json', [], flowRead, allowed, undefined);
  assert.ok('reason' in inFlow && inFlow.reason.includes(transportName(paid, 'text')), 'a pick key in a flow file gets the text row: ' + JSON.stringify(inFlow));
  assert.match((inFlow as { reason: string }).reason, /流程文件/);
});
