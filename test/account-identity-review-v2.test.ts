import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixture } from './agents-fixture.ts';
import { planAccountMigration, applyAccountMigration } from '../src/agents/account-migration.ts';
import { migrationError } from '../src/agents/account-migration-cli.ts';
import { assertAccountMigrationComplete } from '../src/agents/account-migration-guard.ts';
import { daemon } from '../src/daemon/index.ts';
import { Handoff, type HandoffDeps } from '../src/computers/handoff.ts';
import { due } from '../src/computers/outbox.ts';
import { outgoingSeat } from '../src/computers/seat-identity.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { offeredSeats } from '../src/agents/offered.ts';
import { seatsJson, dispatchListed } from '../src/channels/app/seat-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import type { Catalog, AccountDef } from '../src/agents/types.ts';
import type { ToolFile } from '../src/agents/private-tools.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { changeConfig, removeAccount } from '../src/setup/account.ts';
import { readConfig } from '../src/config/index.ts';

const account = (): AccountDef => ({ label: 'Login', private: true, cost: 'subscription', models: [{ id: 'model', label: 'Model' }] });
const catalog = (): Catalog => ({ codex: { label: 'Codex', runner: 'codex', accounts: { a: account(), z: account() } } });
const tools: ToolFile = { version: 1, capabilities: ['tool-templates-v1'], tools: {
  codex: { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['--write'], argv_ro: ['--read'] },
} };
const cli = (home: string, ...args: string[]) => spawnSync(process.execPath,
  ['scripts/migrate-account-identity.ts', '--home', home, ...args], { encoding: 'utf8' });

test('v2 S1 ongoing legacy peer task survives origin and receiver migrations without switching or dropping messages', async t => {
  const a = fixture(t), b = fixture(t);
  const setup = (f: typeof a, cat: Catalog) => {
    const file = { ...starterConfig({ agent: 'codex', home: f.home }), agents: cat };
    writeFileSync(join(f.home, 'config.json'), JSON.stringify(file));
    initializeAgentChoices(f.home, file);
  };
  setup(a, catalog());
  // Different canonical IDs on the two computers: only the shared name is portable.
  setup(b, { codex: { label: 'Codex', runner: 'codex', accounts: { local: account(), previous: account() } } });
  a.store.prepare("INSERT INTO seat_alias VALUES('old','*','codex/z:model',NULL)").run();
  b.store.prepare("INSERT INTO seat_alias VALUES('old','*','codex/previous:model',NULL)").run();
  const switches: unknown[] = [];
  let ha: Handoff, hb: Handoff;
  const deps = (f: typeof a): Omit<HandoffDeps, 'send'> => ({ store: f.store, heyaHome: f.home, kinds: ['codex'], now: () => 1000,
    taskDir: () => f.home, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {}, policy: () => buildGuard({}, [], 60000) });
  ha = new Handoff({ ...deps(a), send: async (_peer, envelopes) => (hb.inbox('A', { envelopes }).body as { stored: string[] }).stored });
  hb = new Handoff({ ...deps(b), switchSeat: (_id, input) => { switches.push(input); return { error: 'should-not-switch' }; },
    send: async (_peer, envelopes) => (ha.inbox('B', { envelopes }).body as { stored: string[] }).stored });
  const task = a.store.createAgentTask({ title: 'Legacy', cwd: a.home, kind: 'codex', seat: 'old', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => 'Start');
  assert.equal(task.seat, 'codex/z:model', 'active Store projects the original legacy name');
  ha.forward(task);
  assert.equal(due(a.store.db, 'B')[0]!.seat, 'old');
  const settle = async () => { for (let i = 0; i < 3; i++) { await ha.tick(); await hb.tick(); } };
  await settle();
  const hosted = b.store.openAgentTasks()[0]!;
  assert.ok(hosted);
  assert.equal(JSON.parse(String(b.store.prepare('SELECT selection FROM computer_hosted WHERE task=?').get(hosted.id)!.selection)).seat, 'old');
  for (const [step, f] of [['origin', a], ['receiver', b]] as const) {
    const raw = JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8'));
    const plan = planAccountMigration(raw, tools, f.store.db);
    applyAccountMigration(f.store.db, plan);
    writeFileSync(join(f.home, 'config.json'), JSON.stringify(plan.config));
    a.store.sendAgentTask(task.id, step, 2000);
    ha.forward(a.store.agentTask(task.id)!);
    assert.equal((due(a.store.db, 'B').find(e => e.kind === 'message')!.selection as { seat: string }).seat, 'old');
    await settle();
    assert.ok(b.store.queuedAgentRequests(`task:${hosted.id}`).some(r => r.content === step));
  }
  // A peer may still hold the pre-migration raw name while another sends an account alias.
  hb.inbox('A', { envelopes: [{ id: 'old-account-form', task: task.id, epoch: 0, kind: 'message', ref: 'account-form',
    text: 'Same account', selection: { seat: 'codex/previous:model', model: 'model', effort: null } }] });
  assert.ok(b.store.queuedAgentRequests(`task:${hosted.id}`).some(r => r.content === 'Same account'));
  assert.deepEqual(switches, []);
  assert.ok(!due(b.store.db, 'A').some(e => e.kind === 'selection-refused'));
  assert.equal(outgoingSeat(a.store, 'codex/z:model'), 'codex/z:model');
});

test('v2 G2 known CLI errors remain readable; unexpected input and fake secrets are suppressed', t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ agentCatalogVersion: 1, agents: catalog() }));
  writeFileSync(join(f.home, 'agent-tools.json'), JSON.stringify({ ...tools, tools: {} }));
  const result = cli(f.home, '--dry-run');
  assert.equal(result.status, 1); assert.match(result.stderr, /runtime-template-missing/);
  const args = cli(f.home, '--bad');
  assert.equal(args.status, 1); assert.match(args.stderr, /usage: --home/);
  const secret = 'FAKE-secret-never-in-errors';
  assert.equal(migrationError(new Error(secret)), 'input values suppressed');
  assert.equal(migrationError(new Error('runtime-invalid-pick')), 'runtime-invalid-pick');
  assert.ok(!args.stderr.includes(secret) && !result.stderr.includes(secret));
});

test('v2 G3 deleting an attached credential preserves the default login, aliases, main and tasks', t => {
  const f = fixture(t), file = starterConfig({ agent: 'codex', home: f.home });
  file.accounts = {}; delete (file.agents as Catalog).codex!.accounts.main!.credential;
  const original = structuredClone((file.agents as Catalog).codex!.accounts.main!);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(file)); initializeAgentChoices(f.home, file);
  f.store.prepare("INSERT INTO seat_alias VALUES('old','*','codex/main:%40default',NULL)").run();
  const task = f.store.createAgentTask({ title: 'Keep', cwd: f.home, kind: 'codex', seat: 'old', model: null, effort: null, outlet: 'app' }, () => 'Start');
  changeConfig(f.home, raw => ({ ...raw, accounts: { login: { kind: 'chatgpt', label: 'Named login' } } }));
  assert.equal(readConfig(f.home).agents!.codex!.accounts.main!.keepWithoutCredential, true);
  removeAccount(f.home, 'login');
  const config = readConfig(f.home);
  assert.equal(config.agents!.codex!.accounts.main!.credential, undefined);
  assert.equal(config.agents!.codex!.accounts.main!.label, original.label);
  assert.equal(config.agents!.codex!.accounts.main!.cost, original.cost);
  assert.ok(config.agents!.codex!.accounts.main!.models.length);
  assert.equal(f.store.agentTask(task.id)!.seat, 'codex/main:%40default');
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, 'codex/main:%40default');
  assert.equal(f.store.prepare("SELECT pick FROM seat_alias WHERE name='old'").get()?.pick, 'codex/main:%40default');
});

test('v2 G4-G5 backend offers CLI when main uses direct and keeps usable dispatch across paused identities', t => {
  const f = fixture(t), api = { baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/example/key-reference'] };
  const key = { kind: 'api' as const, agent: 'codex' as const, label: 'Key', ...api };
  const accounts = { key, other: { ...key, agent: 'claude' as const }, direct: { kind: 'native-api' as const, protocol: 'anthropic-messages' as const, label: 'Key', ...api } };
  const cat: Catalog = { codex: { label: 'Codex', runner: 'codex', accounts: { a: { ...account(), cost: 'metered', credential: 'key' } } },
    claude: { label: 'Claude', runner: 'claude', accounts: { a: { ...account(), cost: 'metered', credential: 'other' } } },
    direct: { label: 'Direct', runner: 'native-api', accounts: { a: { ...account(), cost: 'metered', credential: 'direct' } } } };
  const file = { ...starterConfig({ agent: 'codex', home: f.home }), agents: cat, accounts };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(file)); initializeAgentChoices(f.home, file);
  const seats = activeSeats(f.store, cat), path = join(f.home, 'runtime.json');
  writeFileSync(path, JSON.stringify({ seats: Object.fromEntries(Object.keys(seats).map(name => [name, {}])) }));
  const app = { store: f.store, options: { seats, accounts, mainSeat: 'direct/a:model', aiwConfig: { path } },
    models: { list: () => ({ claude: [], codex: [] }) }, now: () => 1000 } as unknown as AppChannel;
  let rows = seatsJson(app).seats;
  for (const name of ['codex/a:model', 'claude/a:model', 'direct/a:model']) {
    assert.ok(offeredSeats(f.store, seats, 'direct/a:model').main.has(name), name);
    assert.equal(rows.find(s => s.name === name)?.canMain, true, name);
  }
  assert.ok(rows.find(s => s.name === 'codex/a:model')?.canLead, 'main direct must not swallow the CLI');
  assert.equal(rows.find(s => s.name === 'direct/a:model')?.canLead, false);
  app.options.mainSeat = 'codex/a:model';
  for (const name of ['codex/a:model', 'claude/a:model', 'direct/a:model']) {
    assert.equal(seatsJson(app).seats.find(s => s.name === name)?.canMain, true, name);
  }
  app.options.mainSeat = 'direct/a:model';
  f.store.prepare("INSERT INTO pauses VALUES('account:codex/a',1)").run();
  rows = seatsJson(app).seats;
  assert.equal(rows.find(s => s.name === 'direct/a:model')?.canMain, true);
  assert.ok(rows.find(s => s.name === 'claude/a:model')?.canLead);
  assert.equal(rows.find(s => s.name === 'direct/a:model')?.canLead, false);
  assert.equal(seatsJson(app).main?.seat, 'direct/a:model');
  const listed = [...dispatchListed(app)].map(name => seats[name]!.adapter);
  assert.deepEqual(listed.sort(), ['claude', 'codex']);
});

test('v2 suggestion 2 daemon refuses pending files and db-done before reading config or keys', async t => {
  const f = fixture(t), pending = join(f.home, 'account-identity.pending.json');
  writeFileSync(pending, '{}');
  await assert.rejects(daemon(f.home), /account-identity-migration-pending/);
  const { rmSync } = await import('node:fs'); rmSync(pending);
  f.store.prepare("INSERT INTO migration_state VALUES('account-identity-v1','db-done')").run();
  await assert.rejects(daemon(f.home), /account-identity-migration-pending/);
  f.store.prepare("UPDATE migration_state SET value='done' WHERE key='account-identity-v1'").run();
  assert.doesNotThrow(() => assertAccountMigrationComplete(f.home));
});

test('v2 suggestion 3 transaction rechecks state and never overwrites intervening CLI changes', t => {
  const f = fixture(t), plan = planAccountMigration({ agentCatalogVersion: 1, agents: catalog() }, tools, f.store.db);
  f.store.prepare("INSERT INTO agent_choice VALUES('new-choice','keep',0)").run();
  assert.throws(() => applyAccountMigration(f.store.db, plan), /account-identity-source-changed/);
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='new-choice'").get()?.value, 'keep');
  assert.equal(f.store.prepare("SELECT value FROM migration_state WHERE key='account-identity-v1'").get(), undefined);
});

test('v2 suggestion 3 rechecks JSON inside the write transaction and preserves changes on refusal', t => {
  const f = fixture(t), file = join(f.home, 'config.json');
  const plan = planAccountMigration({ agentCatalogVersion: 1, agents: catalog() }, tools, f.store.db);
  const before = JSON.stringify(f.store.prepare('SELECT * FROM seat_alias').all());
  writeFileSync(file, 'intervening CLI config');
  assert.throws(() => applyAccountMigration(f.store.db, plan, () => {
    assert.equal(f.store.db.isTransaction, true);
    if (readFileSync(file, 'utf8') !== 'planned config') throw new Error('account-identity-source-changed');
  }), /account-identity-source-changed/);
  assert.equal(JSON.stringify(f.store.prepare('SELECT * FROM seat_alias').all()), before);
  assert.equal(readFileSync(file, 'utf8'), 'intervening CLI config');
});

test('v2 suggestion 2-3 journal resumes db-done after partial JSON writes and then reports no changes', t => {
  const f = fixture(t), raw = { agentCatalogVersion: 1, agents: catalog() };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  writeFileSync(join(f.home, 'agent-tools.json'), JSON.stringify(tools));
  const plan = planAccountMigration(raw, tools, f.store.db);
  writeFileSync(join(f.home, 'account-identity.pending.json'), JSON.stringify(plan));
  applyAccountMigration(f.store.db, plan);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(plan.config));
  const result = cli(f.home);
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /migration done/);
  assert.equal(existsSync(join(f.home, 'account-identity.pending.json')), false);
  // Crash after marking done but before removing the pending file is also resumable.
  writeFileSync(join(f.home, 'account-identity.pending.json'), JSON.stringify(plan));
  const finishedPending = cli(f.home);
  assert.equal(finishedPending.status, 0, finishedPending.stderr);
  assert.match(finishedPending.stdout, /migration done/);
  const again = cli(f.home);
  assert.equal(again.status, 0, again.stderr); assert.match(again.stdout, /no changes/);
  // A new plan journaled before commit must not be mistaken for the prior completed migration.
  const next = JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8'));
  next.agents.codex.accounts.extra = account();
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(next));
  f.store.prepare("INSERT INTO seat_alias VALUES('new-old','*','codex/extra:model',NULL)").run();
  const nextPlan = planAccountMigration(next, tools, f.store.db);
  writeFileSync(join(f.home, 'account-identity.pending.json'), JSON.stringify(nextPlan));
  const resumedNew = cli(f.home);
  assert.equal(resumedNew.status, 0, resumedNew.stderr);
  assert.equal(f.store.prepare("SELECT pick FROM seat_alias WHERE name='new-old'").get()?.pick, 'codex/a:model');
});
