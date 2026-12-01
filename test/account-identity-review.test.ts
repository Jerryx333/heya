import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { accountIdentity } from '../src/agents/account-identity.ts';
import { reconcileAgentAccounts } from '../src/agents/accounts.ts';
import { planAccountMigration, applyAccountMigration } from '../src/agents/account-migration.ts';
import { validateIdentityMigration } from '../src/agents/account-migration-state.ts';
import { migrationArgs } from '../src/agents/account-migration-cli.ts';
import { acquireLock } from '../src/daemon/lock.ts';
import { buildRuntimeTable } from '../src/agents/aiw-table.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { dispatchRefusal, refusalReason } from '../src/agent/dispatch-refusal.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { due } from '../src/computers/outbox.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { starterConfig } from '../src/setup/init.ts';
import { saveCatalogModels } from '../src/agents/model-refresh.ts';
import { readConfig } from '../src/config/index.ts';
import { agentsPage } from '../src/agents/page.ts';
import { seatsJson } from '../src/channels/app/seat-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import { Mover } from '../src/computers/move.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import { offeredSeats } from '../src/agents/offered.ts';
import type { Catalog, AccountDef } from '../src/agents/types.ts';
import type { ToolFile } from '../src/agents/private-tools.ts';

const account = (label: string): AccountDef => ({ label, private: true, cost: 'subscription', models: [{ id: 'model', label: 'Model' }] });
const cat = (): Catalog => ({ codex: { label: 'Codex', runner: 'codex', accounts: { a: account('A'), z: account('Z') } } });
const tools: ToolFile = { version: 1, capabilities: ['tool-templates-v1'], tools: {
  codex: { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['--write'], argv_ro: ['--read'] },
  'private-ro': { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['--read'], argv_ro: ['--read'], ro_only: true },
} };
const raw = () => ({ agentCatalogVersion: 1, agents: cat() });

test('S1 ordinary config writes preserve duplicate recipes before and after identity migration', t => {
  const f = fixture(t), config = raw(); config.agents.codex!.accounts.z!.run = { template: 'private-ro' };
  for (const state of ['pending', 'done']) {
    f.store.prepare("INSERT OR REPLACE INTO migration_state VALUES('account-identity-v1',?)").run(state);
    const next = reconcileAgentAccounts(config);
    assert.deepEqual(next, config);
  }
});

test('S2 historical missing aliases and retired trials never block complete runtime validation', t => {
  const f = fixture(t), config = raw();
  f.store.prepare("INSERT INTO seat_alias VALUES('gone','*','codex/missing:model',NULL)").run();
  f.store.prepare("INSERT INTO seat_alias VALUES('codex-sol-cm','*','codex/trial:model',NULL)").run();
  config.agents.codex!.accounts.trial = account('Trial');
  f.store.prepare("INSERT INTO agent_tasks(id,title,cwd,kind,outlet,seat,lead,status,createdAt,updatedAt) VALUES(1,'History','/tmp','codex','app','gone','codex-sol-cm','idle',1,1)").run();
  f.store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1:prepared',?)").run(JSON.stringify({ runtime: { seats: {
    'codex-sol-cm': { agent_pick: 'codex/trial:model' },
  } } }));
  const plan = planAccountMigration(config, tools, f.store.db), table = validateIdentityMigration(f.store.db, plan);
  assert.equal(table.seats.gone, undefined);
  assert.equal(table.seats['codex-sol-cm']?.disabled, true);
  applyAccountMigration(f.store.db, plan);
  assert.deepEqual(planAccountMigration(plan.config, plan.tools, f.store.db).changes, []);
  assert.doesNotThrow(() => buildRuntimeTable(cat(), [{ name: 'gone', use: '*', pickKey: 'codex/gone:model' }], tools));
});

test('S2 invalid catalog or recipe fails planning and CLI dry-run before writing', t => {
  const f = fixture(t), config = raw();
  config.agents.codex!.accounts.a!.models[0]!.efforts = ['low'];
  config.agents.codex!.accounts.a!.models[0]!.defaultEffort = 'high';
  delete config.agents.codex!.accounts.z;
  assert.throws(() => planAccountMigration(config, tools, f.store.db), /Invalid config/);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw()));
  const invalid = { ...tools, tools: {} }; writeFileSync(join(f.home, 'agent-tools.json'), JSON.stringify(invalid));
  const before = readFileSync(join(f.home, 'config.json'), 'utf8');
  const result = spawnSync(process.execPath, ['scripts/migrate-account-identity.ts', '--home', f.home, '--dry-run'], { encoding: 'utf8' });
  assert.equal(result.status, 1); assert.match(result.stderr, /migration failed/);
  assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before);
});

test('G1 pause and source preferences follow merged accounts, conflicts are visible and conservative', t => {
  const f = fixture(t), config = raw();
  f.store.prepare("INSERT INTO pauses VALUES('account:codex/z',23)").run();
  f.store.prepare("INSERT INTO pauses VALUES('model:codex/z:model',24)").run();
  f.store.prepare("INSERT INTO source_prefs VALUES('codex/a',1)").run();
  f.store.prepare("INSERT INTO source_prefs VALUES('codex/z',0)").run();
  const plan = planAccountMigration(config, tools, f.store.db);
  assert.ok(plan.warnings.some(w => w.includes('conflict: pause account:codex/a')));
  assert.ok(plan.warnings.some(w => w.includes('conflict: preference codex/a')));
  applyAccountMigration(f.store.db, plan);
  assert.equal(f.store.prepare("SELECT since FROM pauses WHERE target='account:codex/a'").get()?.since, 23);
  assert.equal(f.store.prepare("SELECT since FROM pauses WHERE target='model:codex/a:model'").get()?.since, 24);
  assert.equal(f.store.prepare("SELECT 1 FROM pauses WHERE target='account:codex/z'").get(), undefined);
  assert.deepEqual({ ...f.store.prepare("SELECT trusted FROM source_prefs WHERE source='codex/a'").get()! }, { trusted: 0 });
  assert.deepEqual(planAccountMigration(plan.config, plan.tools, f.store.db).changes, []);
});

test('G2 default tool login digest includes every non-template execution override and stable key order', () => {
  const def = { runner: 'aiw' as const, template: 'pi', label: 'Pi', accounts: {} }, a = { ...account('A'), cost: 'metered' as const };
  const id = (run?: AccountDef['run']) => accountIdentity('pi', 'a', def, { ...a, run });
  for (const run of [{ provider: 'other' }, { bin_env: 'OTHER_BIN' }, { free_guard: true }, { expects_credits: true },
    { max_concurrency: 2 }, { workspace: false }, { require_no_tools: true }, { local_only: true }]) assert.notEqual(id(), id(run));
  assert.equal(id({ provider: 'other', max_concurrency: 2 }), id({ max_concurrency: 2, provider: 'other', template: 'pi' }));
});

test('G3 readonly recipes constrain dispatch uses while wildcard main remains leadable', t => {
  const f = fixture(t), config = raw(); config.agents.codex!.accounts.z!.run = { template: 'private-ro' };
  for (const use of ['*', 'main', 'change']) f.store.prepare("INSERT INTO seat_alias VALUES('old',?,'codex/z:model',NULL)").run(use);
  const plan = planAccountMigration(config, tools, f.store.db);
  for (const use of ['main', '*']) assert.equal(plan.aliases.find(a => a.use === use)?.ceiling, null);
  for (const use of ['change', 'check', 'research']) assert.equal(plan.aliases.find(a => a.use === use)?.ceiling, 'ro');
  applyAccountMigration(f.store.db, plan);
  assert.equal(activeSeats(f.store, plan.config.agents as Catalog).old?.canMain, true);
  assert.equal(validateIdentityMigration(f.store.db, plan).seats.old?.force_mode, 'ro');
});

test('G4 readonly refusal permits one mode flag correction in the existing dispatch-shape format', () => {
  const result = dispatchRefusal({ decision: 'deny', result: 'dispatch-shape', reason: '请加 --ro 或 --text',
    repair: { scope: 'readonly-mode-flag-only', maxRetries: 1 } });
  assert.equal(result.executed, false);
  assert.deepEqual(result.repair, { scope: 'readonly-mode-flag-only', maxRetries: 1 });
  assert.match(refusalReason(result, ''), /仅补 --ro 或 --text.*其他选项不变.*完整重检一次/);
});

test('G5 --live refuses an active daemon and holds its ownership lock during migration', t => {
  const f = fixture(t); writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw()));
  writeFileSync(join(f.home, 'agent-tools.json'), JSON.stringify(tools));
  const release = acquireLock(join(f.home, 'daemon.lock'));
  try {
    const result = spawnSync(process.execPath, ['scripts/migrate-account-identity.ts', '--home', f.home, '--live'], { encoding: 'utf8' });
    assert.equal(result.status, 1); assert.match(result.stderr, /stop-daemon-before-migration/);
    assert.equal(f.store.prepare("SELECT value FROM migration_state WHERE key='account-identity-v1'").get(), undefined);
  } finally { release(); }
  const result = spawnSync(process.execPath, ['scripts/migrate-account-identity.ts', '--home', f.home, '--live'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /migration done/);
});

test('G6 canonical account selection is independent of task references and outgoing legacy names stay shared', t => {
  const f = fixture(t), config = raw();
  const first = planAccountMigration(config, tools, f.store.db);
  f.store.prepare("INSERT INTO agent_tasks(id,title,cwd,kind,outlet,seat,status,createdAt,updatedAt) VALUES(1,'History','/tmp','codex','app','codex/z:model','idle',1,1)").run();
  const second = planAccountMigration(config, tools, f.store.db);
  assert.deepEqual(first.config, second.config);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(second.config));
  f.store.prepare("INSERT INTO seat_alias VALUES('old','*','codex/z:model',NULL)").run();
  const host = new Handoff({ store: f.store, heyaHome: f.home, kinds: ['codex'], now: () => 1000,
    taskDir: () => f.home, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {},
    policy: () => buildGuard({}, [], 60000), send: async () => [] });
  const task = f.store.createAgentTask({ title: 'Forward', cwd: f.home, kind: 'codex', seat: 'old', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => 'Example');
  f.store.enqueueAgentRequest({ logical: `task:${task.id}`, requestId: `task:${task.id}:1`, content: 'Example', destination: 'app', replyTo: 'example' });
  host.forward(task);
  const start = due(f.store.db, 'B')[0]!;
  assert.equal(start.seat, 'old');
  f.store.sendAgentTask(task.id, 'Next', 1001);
  host.forward(f.store.agentTask(task.id)!);
  const message = due(f.store.db, 'B').find(e => e.kind === 'message')!;
  assert.equal((message.selection as { seat: string }).seat, 'old');
});

test('G6 moving a historical task preserves its shared legacy name', async t => {
  const f = fixture(t), plan = planAccountMigration(raw(), tools, f.store.db);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(plan.config));
  f.store.prepare("INSERT INTO seat_alias VALUES('old','*','codex/z:model',NULL)").run();
  new Handoff({ store: f.store, heyaHome: f.home, kinds: ['codex'], now: () => 1000,
    taskDir: () => f.home, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {}, send: async () => [] });
  const task = f.store.createAgentTask({ title: 'Move', cwd: f.home, kind: 'codex', seat: 'old', model: null, effort: null, outlet: 'app' }, () => 'Example');
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  const status: ComputerStatus = { computer: 'B', name: 'mac-b', boot: 'boot', protocol: 1, cores: 8, cpuIdle: .9,
    memTotalMiB: 32000, memFreeMiB: 24000, memPressure: 1, userActive: false, onBattery: false,
    capacity: 4, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [{ kind: 'codex', ready: true }], owns: [], repos: [] };
  const mover = new Mover({ store: f.store, now: () => 1000, log() {}, self: () => ({ ...status, computer: 'local' }),
    computers: () => [{ id: 'B', name: 'mac-b', mode: 'peer', reading: { status, receivedAt: 1000 }, lastOk: 1000 }],
    stop: async () => true, kinds: ['codex'], kick() {}, poke() {}, dirty: () => false, policy: () => buildGuard({}, [], 60000) });
  assert.deepEqual(await mover.move(task.id, 'mac-b', false), { ok: true, to: 'mac-b' });
  assert.equal(due(f.store.db, 'B').find(e => e.kind === 'start')?.seat, 'old');
});

test('suggestion: Agent and seat menu labels use credential names even before migration', t => {
  const f = fixture(t), config = raw();
  config.agents.codex!.accounts.a!.credential = 'login';
  const accounts = { login: { kind: 'chatgpt' as const, label: 'Named subscription' } };
  const file = { ...starterConfig({ agent: 'codex', home: f.home }), ...config, accounts };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(file));
  f.store.prepare("INSERT INTO agent_choice VALUES('main','codex/a:model',0)").run();
  f.store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done')").run();
  assert.equal(agentsPage(f.store, config.agents, [], undefined, accounts).agents[0]!.accounts[0]!.label, 'Named subscription');
  const app = { store: f.store, options: { seats: activeSeats(f.store, config.agents), accounts, mainSeat: 'codex/a:model' },
    models: { list: () => ({ claude: [], codex: [] }) }, now: () => 1000 } as unknown as AppChannel;
  assert.equal(seatsJson(app).seats.find(s => s.name === 'codex/a:model')?.label, 'Codex · Named subscription · Model');
  assert.equal(seatsJson(app).main?.label, 'Codex · Named subscription · Model');
});

test('G7 server lead options preserve an enabled direct connection when the matching CLI is paused', t => {
  const f = fixture(t), config = raw();
  const api = { baseUrl: 'https://example.invalid', apiKeyCommand: ['/example/key-ref'] };
  config.agents.codex!.accounts.a = { ...account('API'), credential: 'key', cost: 'metered' };
  delete config.agents.codex!.accounts.z;
  const catalog: Catalog = { ...config.agents, direct: { label: 'Direct', runner: 'native-api', accounts: {
    api: { ...account('API'), credential: 'direct', cost: 'metered' },
  } } };
  const accounts = { key: { ...api, kind: 'api', agent: 'codex', label: 'API' },
    direct: { ...api, kind: 'native-api', protocol: 'anthropic-messages', label: 'API' } };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ ...config, agents: catalog, accounts }));
  f.store.prepare("INSERT INTO pauses VALUES('account:codex/a',1)").run();
  const offered = offeredSeats(f.store, activeSeats(f.store, catalog));
  assert.ok(offered.lead.has('direct/api:model'));
  assert.ok(offered.lead.has('codex/a:model'));
});

test('suggestion: tool login grouping ignores migration process environment', () => {
  const def = cat().codex!, a = def.accounts.a!, before = accountIdentity('codex', 'a', def, a);
  const previous = process.env.CODEX_HOME; process.env.CODEX_HOME = '/example/unrelated-executor-home';
  try { assert.equal(accountIdentity('codex', 'a', def, a), before); }
  finally { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; }
});

test('suggestion: merged untiered default stays valid when explicit effort models join', t => {
  const f = fixture(t), config = raw(); config.agents.codex!.accounts.a!.models[0]!.defaultEffort = 'high';
  config.agents.codex!.accounts.z!.models[0]!.efforts = ['low'];
  const plan = planAccountMigration(config, tools, f.store.db);
  const model = (plan.config.agents as Catalog).codex!.accounts.a!.models[0]!;
  assert.deepEqual(model.efforts, ['low', 'high']); assert.equal(model.allowDefaultEffort, true);
});

test('suggestion: migration arguments reject unknown first args, missing values and duplicates', () => {
  for (const args of [['bad'], ['--home'], ['--home', '--dry-run'], ['--home', '/tmp', 'extra'], ['--live', '--live']]) {
    assert.throws(() => migrationArgs(args, '/tmp'), /usage/);
  }
  assert.deepEqual(migrationArgs(['--live', '--home', '/tmp', '--dry-run']), { home: '/tmp', live: true, dryRun: true });
});

test('suggestion: model refresh resolves old account keys before following Claude family', t => {
  const f = fixture(t), config = starterConfig({ agent: 'claude', home: f.home });
  const a = (config.agents as Catalog)['claude-code']!.accounts.main!;
  a.aliases = ['old']; a.models = [{ id: 'claude-opus-5', label: 'Old', efforts: ['high'] }];
  writeFileSync(f.inputs.configPath, JSON.stringify(config)); initializeAgentChoices(f.home, config);
  f.store.prepare("UPDATE agent_choice SET value='claude-code/old:claude-opus-5@high' WHERE key='main'").run();
  saveCatalogModels(f.store, readConfig(f.home), f.home, { codex: [], claude: [{ id: 'claude-opus-5-5', label: 'New', efforts: ['high'], defaultEffort: null }] }, []);
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, 'claude-code/main:claude-opus-5-5@high');
});

test('suggestions: documented null effort and native feature-map references match the implementation', () => {
  const design = readFileSync('docs/design/model-device.md', 'utf8');
  assert.match(design, /effort: null.*allowDefaultEffort/);
  assert.doesNotMatch(design, /effort: null.*不是「用对方的默认」/);
  const map = readFileSync('apps/desktop/docs/feature-map.md', 'utf8');
  assert.match(map, /`account_identity_test.go` 的 `TestPickStepsAccountIdentity`/);
  assert.doesNotMatch(map, /`task_model_test.go` 的 `TestPickStepsAccountIdentity`|`TaskTurns.askedToDecide`|`report-parts.ts`/);
});
