import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { offeredSeats } from '../src/agents/offered.ts';
import { seatsJson } from '../src/channels/app/seat-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import type { Catalog } from '../src/agents/types.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { changeConfig, removeAccount } from '../src/setup/account.ts';
import { readConfig } from '../src/config/index.ts';
import { reconcileAgentAccounts } from '../src/agents/accounts.ts';
import { dedupeAccounts } from '../src/agents/account-dedupe.ts';
import { validateCatalog } from '../src/agents/catalog.ts';
import { outgoingSeat } from '../src/computers/seat-identity.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { Mover } from '../src/computers/move.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { due } from '../src/computers/outbox.ts';
import { migrationError } from '../src/agents/account-migration-cli.ts';

test('v3 G1 current main remains canMain even when its table capability is false', t => {
  const f = fixture(t), seats = { current: { adapter: 'codex' as const, label: 'Current', cost: 'paid' as const,
    private: true, canMain: false, canLead: false } };
  f.store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done')").run();
  assert.ok(offeredSeats(f.store, seats, 'current').main.has('current'));
  const app = { store: f.store, options: { seats, mainSeat: 'current' },
    models: { list: () => ({ claude: [], codex: [] }) }, now: () => 1000 } as unknown as AppChannel;
  assert.equal(seatsJson(app).seats[0]!.canMain, true);
});

test('v3 suggestion 1 attached credential restores original label and raised cost after merge and deletion', t => {
  const f = fixture(t), file = starterConfig({ agent: 'codex', home: f.home });
  const original = (file.agents as Catalog).codex!.accounts.main!;
  file.accounts = {}; delete original.credential;
  original.label = 'Original tool login'; original.cost = 'credits';
  const api = { baseUrl: 'https://example.invalid', apiKeyCommand: ['/example/key-reference'] };
  original.run = { account: { api: { base_url: api.baseUrl, key_command: api.apiKeyCommand } } };
  const credential = { kind: 'api', agent: 'codex', ...api };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(file)); initializeAgentChoices(f.home, file);
  changeConfig(f.home, raw => ({ ...raw, accounts: { login: { ...credential, label: 'Named subscription' } } }));
  let attached = readConfig(f.home).agents!.codex!.accounts.main!;
  assert.equal(attached.label, 'Named subscription'); assert.equal(attached.cost, 'metered');
  // Subsequent reconciles, credential renames and explicit migration must retain the original snapshot.
  changeConfig(f.home, raw => {
    const agents = structuredClone(raw.agents) as Catalog;
    agents.codex!.accounts.duplicate = { ...original, label: 'Other name' };
    return { ...raw, agents, accounts: { login: { ...credential, label: 'Renamed subscription' } } };
  });
  changeConfig(f.home, raw => ({ ...raw, agents: dedupeAccounts(raw.agents as Catalog, readConfig(f.home).accounts) }));
  attached = readConfig(f.home).agents!.codex!.accounts.main!;
  assert.equal(attached.label, 'Renamed subscription');
  removeAccount(f.home, 'login');
  const restored = readConfig(f.home).agents!.codex!.accounts.main!;
  assert.equal(restored.label, original.label); assert.equal(restored.cost, original.cost);
  assert.equal(restored.credential, undefined); assert.equal(restored.keepWithoutCredential, undefined);
  assert.equal(restored.credentialFallback, undefined);
  assert.deepEqual(restored.models, original.models);
  // A second attach/remove cycle starts from the restored values.
  changeConfig(f.home, raw => ({ ...raw, accounts: { again: { ...credential, label: 'Another subscription' } } }));
  removeAccount(f.home, 'again');
  assert.equal(readConfig(f.home).agents!.codex!.accounts.main!.label, original.label);
  assert.equal(readConfig(f.home).agents!.codex!.accounts.main!.cost, original.cost);
});

test('v3 suggestion 1 legacy keepWithoutCredential without snapshot remains removable', () => {
  const agents: Catalog = { codex: { label: 'Codex', runner: 'codex', accounts: {
    main: { label: 'Existing', cost: 'credits', private: true, models: [{ id: 'model', label: 'Model' }],
      credential: 'gone', keepWithoutCredential: true },
  } } };
  const raw = reconcileAgentAccounts({ agentCatalogVersion: 1, agents, accounts: {} });
  const restored = validateCatalog(raw.agents, {}).codex!.accounts.main!;
  assert.equal(restored.label, 'Existing'); assert.equal(restored.cost, 'credits');
  assert.equal(restored.credential, undefined);
});

test('v3 suggestion 2 start, subsequent selections and move preserve raw account key through Store projection', async t => {
  const f = fixture(t), file = starterConfig({ agent: 'codex', home: f.home });
  (file.agents as Catalog).codex!.accounts.main!.aliases = ['previous'];
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(file)); initializeAgentChoices(f.home, file);
  const host = new Handoff({ store: f.store, heyaHome: f.home, kinds: ['codex'], now: () => 1000,
    taskDir: () => f.home, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {}, send: async () => [] });
  const raw = 'codex/previous:%40default';
  const task = f.store.createAgentTask({ title: 'Raw account', cwd: f.home, kind: 'codex', seat: raw,
    model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => 'Start');
  assert.equal(task.seat, 'codex/main:%40default');
  assert.equal(outgoingSeat(f.store, task.seat, task.id), raw);
  assert.equal(outgoingSeat(f.store, raw), raw);
  assert.equal(outgoingSeat(f.store, null), null);
  host.forward(task);
  assert.equal(due(f.store.db, 'B').find(e => e.kind === 'start')?.seat, raw);
  f.store.sendAgentTask(task.id, 'Next', 1001); host.forward(f.store.agentTask(task.id)!);
  assert.equal((due(f.store.db, 'B').find(e => e.kind === 'message')!.selection as { seat: string }).seat, raw);
  const local = f.store.createAgentTask({ title: 'Move raw account', cwd: f.home, kind: 'codex', seat: raw,
    model: null, effort: null, outlet: 'app' }, () => 'Start');
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${local.id}`);
  const status: ComputerStatus = { computer: 'B', name: 'mac-b', boot: 'boot', protocol: 1, cores: 8, cpuIdle: .9,
    memTotalMiB: 32000, memFreeMiB: 24000, memPressure: 1, userActive: false, onBattery: false,
    capacity: 4, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [{ kind: 'codex', ready: true }], owns: [], repos: [] };
  const mover = new Mover({ store: f.store, now: () => 1000, log() {}, self: () => ({ ...status, computer: 'local' }),
    computers: () => [{ id: 'B', name: 'mac-b', mode: 'peer', reading: { status, receivedAt: 1000 }, lastOk: 1000 }],
    stop: async () => true, kinds: ['codex'], kick() {}, poke() {}, dirty: () => false, policy: () => buildGuard({}, [], 60000) });
  assert.deepEqual(await mover.move(local.id, 'mac-b', false), { ok: true, to: 'mac-b' });
  assert.equal(due(f.store.db, 'B').find(e => e.kind === 'start' && e.task === local.id)?.seat, raw);
  // A later seat change replaces the raw value too.
  f.store.prepare('UPDATE agent_tasks SET seat=? WHERE id=?').run('codex/main:%40default', task.id);
  assert.equal(outgoingSeat(f.store, raw, task.id), 'codex/main:%40default');
});

test('v3 suggestion 3 Invalid config field paths stay readable while values and fake secrets stay suppressed', () => {
  for (const field of ['accounts.login.baseUrl', 'agents.codex.accounts.main.cost', 'accounts', 'agents']) {
    const message = `Invalid config: ${field}`;
    assert.equal(migrationError(new Error(message)), message);
  }
  const secret = 'FAKE-secret-never-in-errors';
  for (const message of [secret, `Invalid config: accounts.login.apiKey=${secret}`, `Invalid config: accounts\n${secret}`]) {
    const result = migrationError(new Error(message));
    assert.equal(result, 'input values suppressed'); assert.ok(!result.includes(secret));
  }
});
