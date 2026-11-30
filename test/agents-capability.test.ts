import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { dispatchPaths, sessionDispatchEnv, PYTHON } from '../src/seats/runtime.ts';
import { fixture } from './agents-fixture.ts';
import { runtimeConsumer } from '../src/agents/capability.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { parsePickKey } from '../src/agents/catalog.ts';
import { refreshAgentRuntime } from '../src/agents/runtime.ts';
import type { Config } from '../src/config/index.ts';

test('consumer capability is explicit and malformed or old consumers fail closed', t => {
  const f = fixture(t), old = process.env.HEYA_AIW_BIN, bin = join(f.home, 'aiw');
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (old === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = old; });
  const script = (value: string) => { writeFileSync(bin, `#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = capabilities ] || exit 3\nprintf '%s\\n' '${value}'\n`); chmodSync(bin, 0o700); };
  script('{"capabilities":["tool-templates-v1","agent-runtime-v1"]}');
  assert.equal(runtimeConsumer(f.home), realpathSync(bin));
  for (const value of ['{}', '{"capabilities":["tool-templates-v1"]}', 'bad']) {
    script(value); assert.throws(() => runtimeConsumer(f.home), /upgrade-required/);
  }
});

test('startup migrates only after installed capability proof and resumes a committed checkpoint', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true });
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  const { activateAgentCatalog, resumeAgentCutover } = await import('../src/agents/startup.ts');
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  writeFileSync(f.config.aiwConfig!, JSON.stringify(f.aiw));
  const before = readFileSync(f.inputs.configPath, 'utf8');
  assert.equal(activateAgentCatalog(f.store, f.config, f.home, f.home), false);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), before);
  writeFileSync(bin, '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = capabilities ] || exit 3\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(root, 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'], tools: {} }));
  assert.equal(activateAgentCatalog(f.store, f.config, f.home, f.home), true);
  assert.equal(JSON.parse(readFileSync(f.inputs.configPath, 'utf8')).agentCatalogVersion, 1);
  f.store.prepare("UPDATE migration_state SET value='db-done' WHERE key='agent-catalog-cutover-v1'").run();
  assert.equal(resumeAgentCutover(f.store, f.home), true);
  assert.equal(resumeAgentCutover(f.store, f.home), false);
});

// A pre-cutover config may have no aiwConfig. The upgrade chain must still read the shell's
// old default (~/.config/aiw/seats.local.json) so private aiw seats keep their model instead
// of quietly disappearing from the new catalog. Runtime reads do not fall back this way.
test('activation without aiwConfig reads the old aiw seats file for the upgrade chain', async t => {
  const f = fixture(t), priorBin = process.env.HEYA_AIW_BIN, priorHome = process.env.HOME, priorConfig = process.env.AIW_CONFIG;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw'), fakeHome = join(f.home, 'fake-home');
  mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(join(fakeHome, '.config/aiw'), { recursive: true });
  process.env.HEYA_AIW_BIN = bin; delete process.env.AIW_CONFIG; process.env.HOME = fakeHome;
  t.after(() => { if (priorBin === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = priorBin;
    if (priorHome === undefined) delete process.env.HOME; else process.env.HOME = priorHome;
    if (priorConfig === undefined) delete process.env.AIW_CONFIG; else process.env.AIW_CONFIG = priorConfig; });
  writeFileSync(bin, '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = capabilities ] || exit 3\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(root, 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'], tools: {} }));
  // The seat's model only exists in the old aiw file, so reading an empty table loses it.
  const { aiwConfig: _aiwConfig, ...config } = f.config as typeof f.config & { aiwConfig?: string };
  config.seats = { 'example-file': { adapter: 'aiw', label: 'File seat', private: true, cost: 'free', canMain: true, canLead: true } };
  config.agent = { ...config.agent!, seat: 'example-file' };
  writeFileSync(f.inputs.configPath, JSON.stringify(config));
  writeFileSync(join(fakeHome, '.config/aiw/seats.local.json'), JSON.stringify({ seats: {
    'example-file': { kind: 'cli', provider: 'pi', bin: '/example/file', model: 'file-model', argv_rw: ['example'], argv_ro: ['example', '--read-only'] } } }));
  const { activateAgentCatalog } = await import('../src/agents/startup.ts');
  assert.equal(activateAgentCatalog(f.store, config, f.home, f.home), true);
  const next = JSON.parse(readFileSync(f.inputs.configPath, 'utf8'));
  assert.equal(next.agentCatalogVersion, 1);
  const account = next.agents.pi?.accounts['example-file'];
  assert.ok(account, 'the seat from the old aiw file is in the catalog');
  assert.equal(account.models[0].id, 'file-model');
  // The same defaults must not leak into runtime reads after the cutover.
  const { readAiwInput } = await import('../src/agents/aiw-input.ts');
  assert.deepEqual(readAiwInput({ seats: config.seats }), { seats: {} });
  assert.equal(readAiwInput({ seats: config.seats }, { upgrade: true }).seats['example-file']?.model, 'file-model');
});

// N1: a hand-written old config with its own seats but no aiwConfig and no default aiw file used
// to fail the cutover on the missing file. Main read the absent default as an empty table; the
// cutover has to do the same instead of stopping the daemon for a file it never needed.
test('activation with own seats and no default aiw file still switches', async t => {
  const f = fixture(t), priorBin = process.env.HEYA_AIW_BIN, priorHome = process.env.HOME, priorConfig = process.env.AIW_CONFIG;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw'), fakeHome = join(f.home, 'fake-home');
  mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(fakeHome, { recursive: true });
  process.env.HEYA_AIW_BIN = bin; delete process.env.AIW_CONFIG; process.env.HOME = fakeHome;
  t.after(() => { if (priorBin === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = priorBin;
    if (priorHome === undefined) delete process.env.HOME; else process.env.HOME = priorHome;
    if (priorConfig === undefined) delete process.env.AIW_CONFIG; else process.env.AIW_CONFIG = priorConfig; });
  writeFileSync(bin, '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = capabilities ] || exit 3\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(root, 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'],
    tools: { codex: { kind: 'cli', adapter: 'codex', bin: '/example/codex', argv_rw: ['write'], argv_ro: ['read'] } } }));
  const { aiwConfig: _aiwConfig, ...config } = f.config as typeof f.config & { aiwConfig?: string };
  config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  config.agent = { ...config.agent!, seat: 'custom' };
  writeFileSync(f.inputs.configPath, JSON.stringify(config));
  assert.equal(existsSync(join(fakeHome, '.config/aiw/seats.local.json')), false);
  const { activateAgentCatalog } = await import('../src/agents/startup.ts');
  assert.equal(activateAgentCatalog(f.store, config, f.home, f.home), true);
  assert.equal(JSON.parse(readFileSync(f.inputs.configPath, 'utf8')).agentCatalogVersion, 1);
  assert.ok(f.store.prepare("SELECT 1 FROM seat_alias WHERE name='custom'").get(), 'the seat came through the cutover');
});

// 's loop: a cutover that already wrote the database and then failed cannot be retried with
// the old config, and launchd's KeepAlive would restart it every ThrottleInterval. The failure
// must ask for the deliberate stop (cli.ts exits 0), with a reason the owner can read.
test('a cutover failure after the database switched asks the daemon to stop without restarting', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true }); process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  writeFileSync(bin, '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = capabilities ] || exit 3\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(root, 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'], tools: {} }));
  f.store.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','db-done')").run();
  f.store.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1:prepared','not json')").run();
  const { activateAgentCatalog } = await import('../src/agents/startup.ts');
  assert.throws(() => activateAgentCatalog(f.store, f.config, f.home, f.home), (error: Error & { stopWithoutRestart?: boolean }) => {
    assert.equal(error.stopWithoutRestart, true);
    assert.match(error.message, /^Agent 名录切换没有完成：/);
    assert.match(error.message, /切换已写入数据库/);
    assert.match(error.message, /后台停下/);
    assert.ok(!error.message.includes(f.home), 'the reason carries no path from this machine');
    return true;
  });
});

// The same deliberate stop for a probe failure outside the two named codes: nothing about the
// next 10-second restart makes an unreadable component readable again.
test('an unexpected dispatch component probe failure stops without restarting', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true }); process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  // A valid answer, but the binary is gone by the time the probe resolves its real path.
  writeFileSync(bin, '#!/bin/sh\nrm -f "$0"\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  const { activateAgentCatalog } = await import('../src/agents/startup.ts');
  assert.throws(() => activateAgentCatalog(f.store, f.config, f.home, f.home), (error: Error & { stopWithoutRestart?: boolean }) => {
    assert.equal(error.stopWithoutRestart, true);
    assert.match(error.message, /^Agent 名录切换没有完成：/);
    assert.match(error.message, /检查派活组件失败/);
    assert.ok(!error.message.includes(f.home), 'the reason carries no path from this machine');
    return true;
  });
});

test('fresh catalog accounts can be added, paused and removed without legacy storage', async t => {
  const f = fixture(t);
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const { addAccount, setAccountDisabled, accountsView, removeAccount } = await import('../src/setup/account.ts');
  const raw = starterConfig({ agent: 'codex', home: f.home });
  // Use the fixture connection, but reset old staged migration choices.
  f.store.prepare('DELETE FROM agent_choice').run();
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  initializeAgentChoices(f.home, raw);
  const { sessionDispatchEnv } = await import('../src/seats/runtime.ts');
  assert.deepEqual(sessionDispatchEnv({ agentCatalogVersion: 1 }, f.home, f.home), {});
  addAccount(f.home, { name: 'second', kind: 'chatgpt' });
  assert.ok(accountsView(f.home).accounts.some(a => a.name === 'second'));
  setAccountDisabled(f.home, 'second', true);
  assert.equal(accountsView(f.home).accounts.find(a => a.name === 'second')!.disabled, true);
  removeAccount(f.home, 'second');
  assert.equal(accountsView(f.home).accounts.some(a => a.name === 'second'), false);
  const main = accountsView(f.home).accounts.find(a => a.main)!;
  assert.throws(() => removeAccount(f.home, main.name), { code: 'in-use' });
});

test('preflight failure keeps legacy startup usable without committing a cutover', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true });
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  writeFileSync(bin, '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(root, 'tools.json'), 'broken');
  const { activateAgentCatalog, catalogFailureReason } = await import('../src/agents/startup.ts');
  const before = readFileSync(f.inputs.configPath, 'utf8');
  assert.equal(activateAgentCatalog(f.store, f.config, f.home, f.home), false);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), before);
  assert.equal(f.store.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-cutover-v1'").get(), undefined);
  // The daemon puts this in the error the owner sees; it carries no path from this machine.
  assert.match(catalogFailureReason() ?? '', /兼容检查或备份失败/);
  assert.ok(!(catalogFailureReason() ?? '').includes(f.home));
});

test('a catalog switch that finds no dispatch component says so by code, without paths', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  process.env.HEYA_AIW_BIN = join(f.home, 'missing-aiw');
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  const { activateAgentCatalog, catalogFailureReason } = await import('../src/agents/startup.ts');
  assert.equal(activateAgentCatalog(f.store, f.config, f.home, f.home), false);
  assert.match(catalogFailureReason() ?? '', /找不到派活组件/);
  assert.ok(!(catalogFailureReason() ?? '').includes(f.home));
});

test('reinitializing a missing config replaces invalid choices but preserves history', async t => {
  const f = fixture(t);
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const { readConfig } = await import('../src/config/index.ts');
  const first = starterConfig({ agent: 'codex', home: f.home });
  initializeAgentChoices(f.home, first);
  f.store.metadata('history-sentinel', 'keep');
  const next = starterConfig({ agent: 'claude', home: f.home });
  writeFileSync(f.inputs.configPath, JSON.stringify(next));
  initializeAgentChoices(f.home, next);
  assert.equal(readConfig(f.home).agent!.kind, 'claude');
  assert.equal(f.store.prepare("SELECT value FROM metadata WHERE key='history-sentinel'").get()?.value, JSON.stringify('keep'));
});

test('fresh dispatch runtime path survives config reload without JSON quote characters', async t => {
  const f = fixture(t);
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const { readConfig } = await import('../src/config/index.ts');
  const raw = starterConfig({ agent: 'codex', home: f.home });
  writeFileSync(f.inputs.configPath, JSON.stringify(raw));
  initializeAgentChoices(f.home, raw);
  const path = join(f.home, 'runtime/aiw-seats.json');
  f.store.metadata('agent-runtime-path', path);
  assert.equal(readConfig(f.home).aiwConfig, path);
});

test('reinitialization removes dangling lanes even when the main account still exists', async t => {
  const f = fixture(t);
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const raw = starterConfig({ agent: 'codex', home: f.home });
  initializeAgentChoices(f.home, raw);
  f.store.prepare("UPDATE agent_choice SET value=? WHERE key='lane:change'").run(JSON.stringify({ primary: { kind: 'pick', pick: { agent: 'gone', account: 'gone', model: 'old' } }, backups: [] }));
  initializeAgentChoices(f.home, raw);
  const plan = JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='lane:change'").get()!.value));
  assert.deepEqual(plan, { primary: { kind: 'self' }, backups: [] });
});

function installedTemplateConfig(config: Config, home: string): Config & { aiwConfig: string } {
  const aiwConfig = join(home, 'runtime/aiw-seats.json');
  mkdirSync(dirname(aiwConfig), { recursive: true });
  return { ...config, agentCatalogVersion: 1, aiwConfig, agents: { codex: { runner: 'codex', label: 'Codex',
    accounts: { main: { private: true, cost: 'subscription', label: 'Main', models: [{ id: 'm', label: 'M' }] } } } } };
}

test('installed template refresh updates the existing runtime argv and preserves private recipes', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true });
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  writeFileSync(bin, '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n'); chmodSync(bin, 0o700);
  const recipe = { kind: 'cli', adapter: 'codex', bin: 'example-codex', argv_rw: ['old-write'], argv_ro: ['old-read'] };
  const tools = { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: { ...recipe, argv_rw: ['new-write'], argv_ro: ['new-read'] } } };
  writeFileSync(join(root, 'tools.json'), JSON.stringify(tools));
  const cache = join(f.home, 'agent-tools.json');
  writeFileSync(cache, JSON.stringify({ ...tools, tools: { codex: recipe, 'private-custom': { bin: 'kept' } } }));
  const config = installedTemplateConfig(f.config, f.home);
  refreshAgentRuntime(f.store, config);
  const pick = parsePickKey('codex/main:m');
  assert.ok(pick);
  const rw = transportName(pick, 'rw'), ro = transportName(pick, 'ro');
  const readSeats = () => JSON.parse(readFileSync(config.aiwConfig, 'utf8')).seats;
  assert.deepEqual(readSeats()[rw].argv_rw, ['old-write']);
  assert.deepEqual(readSeats()[ro].argv_ro, ['old-read']);
  const { prepareCatalogDispatch } = await import('../src/agents/startup.ts');
  await prepareCatalogDispatch(f.store, config, f.home, f.home);
  const result = JSON.parse(readFileSync(cache, 'utf8'));
  assert.deepEqual(result.tools.codex, tools.tools.codex); assert.equal(result.tools['private-custom'].bin, 'kept');
  assert.deepEqual(readSeats()[rw].argv_rw, ['new-write']);
  assert.deepEqual(readSeats()[ro].argv_ro, ['new-read']);
});

test('incompatible installed templates preserve the last validated cache and existing runtime table', async t => {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true }); process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  writeFileSync(bin, '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n'); chmodSync(bin, 0o700);
  const old = { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: { kind: 'cli', adapter: 'codex', bin: 'old', argv_rw: ['w'], argv_ro: ['r'] } } };
  writeFileSync(join(root, 'tools.json'), JSON.stringify({ ...old, tools: {} }));
  const cache = join(f.home, 'agent-tools.json'); writeFileSync(cache, JSON.stringify(old));
  const { prepareCatalogDispatch } = await import('../src/agents/startup.ts');
  const config = installedTemplateConfig(f.config, f.home);
  refreshAgentRuntime(f.store, config);
  const table = JSON.stringify(JSON.parse(readFileSync(config.aiwConfig, 'utf8')));
  writeFileSync(config.aiwConfig, table);
  await prepareCatalogDispatch(f.store, config, f.home, f.home);
  assert.deepEqual(JSON.parse(readFileSync(cache, 'utf8')), old);
  assert.equal(readFileSync(config.aiwConfig, 'utf8'), table);
  assert.equal(config.plannedSeats, undefined, 'an external catalog does not own the engine dispatch environment');
  const repo = join(root, 'heya'), bundled = join(root, 'aiw/bin/aiw'), paths = dispatchPaths(f.home);
  mkdirSync(repo); mkdirSync(dirname(bundled), { recursive: true });
  writeFileSync(join(root, 'engine.json'), '{}'); writeFileSync(bundled, readFileSync(bin)); chmodSync(bundled, 0o700);
  writeFileSync(join(root, 'aiw/tools.json'), JSON.stringify({ ...old, tools: {} }));
  mkdirSync(dirname(paths.python), { recursive: true }); writeFileSync(paths.python, '');
  writeFileSync(paths.marker, JSON.stringify({ python: PYTHON.version }));
  delete config.plannedSeats;
  await prepareCatalogDispatch(f.store, config, f.home, repo);
  const env = sessionDispatchEnv(config, f.home, repo, '/example');
  assert.equal(env.AIW_PYTHON, paths.python); assert.ok(env.PATH.includes(paths.bin));
  assert.ok(readFileSync(join(paths.bin, 'aiw'), 'utf8').includes('AIW_CONFIG'));
});

// restoring an old config (config.pre-agents.json, an old sample-private-project copy, a backup of
// config.json alone) beside the cut-over database stopped every start, and launchd looped.
async function cutOver(t: import('node:test').TestContext) {
  const f = fixture(t), prior = process.env.HEYA_AIW_BIN;
  const root = join(f.home, 'component'), bin = join(root, 'bin/aiw');
  mkdirSync(join(root, 'bin'), { recursive: true });
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = prior; });
  const startup = await import('../src/agents/startup.ts');
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  writeFileSync(f.config.aiwConfig!, JSON.stringify(f.aiw));
  const legacy = readFileSync(f.inputs.configPath, 'utf8');
  writeFileSync(bin, '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = capabilities ] || exit 3\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(root, 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'], tools: {} }));
  assert.equal(startup.activateAgentCatalog(f.store, f.config, f.home, f.home), true);
  return { f, startup, legacy, path: f.inputs.configPath };
}

test('an old config beside the cut-over database is set aside and the last working config comes back', async t => {
  const { f, startup, legacy, path } = await cutOver(t);
  const { readConfig } = await import('../src/config/index.ts');
  const good = { ...JSON.parse(readFileSync(path, 'utf8')), timezone: 'Asia/Jakarta' };
  writeFileSync(path, JSON.stringify(good));
  assert.equal(startup.catalogConfigMismatch(join(f.home, 'heya.db'), good), false);
  assert.equal(startup.catalogConfigMismatch(join(f.home, 'heya.db'), JSON.parse(legacy)), true);
  assert.equal(startup.catalogConfigMismatch(join(f.home, 'none.db'), JSON.parse(legacy)), false);
  assert.equal(startup.resumeAgentCutover(f.store, f.home), false);
  startup.rememberCatalogConfig(f.home);
  writeFileSync(path, legacy);
  let aside = '';
  assert.equal(startup.resumeAgentCutover(f.store, f.home, kept => { aside = kept; }), true);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), good);
  assert.equal(readFileSync(aside, 'utf8'), legacy);
  assert.equal(readConfig(f.home).agentCatalogVersion, 1);
  assert.equal(startup.resumeAgentCutover(f.store, f.home), false);
  // An old config is never remembered as the working one.
  writeFileSync(path, legacy); startup.rememberCatalogConfig(f.home);
  assert.deepEqual(JSON.parse(readFileSync(join(f.home, 'backup/config.agents-last-good.json'), 'utf8')), good);
});

test('without a remembered config the prepared catalog goes into the installed one, and nothing usable still stops the start', async t => {
  const { f, startup, legacy, path } = await cutOver(t);
  const { readConfig } = await import('../src/config/index.ts');
  const catalog = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...JSON.parse(legacy), timezone: 'Asia/Jakarta' }));
  assert.equal(startup.resumeAgentCutover(f.store, f.home), true);
  const back = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(back.agents, catalog.agents);
  assert.equal(back.timezone, 'Asia/Jakarta');
  assert.equal(back.seats, undefined);
  assert.equal(readConfig(f.home).agentCatalogVersion, 1);
  writeFileSync(path, legacy);
  f.store.prepare("DELETE FROM migration_state WHERE key='agent-catalog-cutover-v1:prepared'").run();
  assert.throws(() => startup.resumeAgentCutover(f.store, f.home), /cutover-config-database-mismatch/);
  assert.equal(readFileSync(path, 'utf8'), legacy);
});

// a friend's engine with one seat has no Python of its own, and the Mac's python3 may be the Command Line
// Tools stub (an install dialog, then failure). The aiw the engine carries is not run then: heya trusts it (it was
// checked when the engine was built) and the catalog cutover goes on; with the engine's Python it is probed as before.
test('the engine aiw is not run without the engine Python, and the cutover still happens', async t => {
  const f = fixture(t), engine = join(f.home, 'engine'), repoRoot = join(engine, 'heya'), aiw = join(engine, 'aiw'), bin = join(aiw, 'bin/aiw');
  const ran = join(f.home, 'aiw-ran');
  mkdirSync(repoRoot, { recursive: true }); mkdirSync(join(aiw, 'bin'), { recursive: true });
  writeFileSync(join(engine, 'engine.json'), '{}');
  writeFileSync(bin, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`); chmodSync(bin, 0o700);
  writeFileSync(join(aiw, 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'], tools: {} }));
  assert.equal(runtimeConsumer(repoRoot), realpathSync(bin));
  assert.equal(existsSync(ran), false, 'not run without the engine Python');
  assert.throws(() => runtimeConsumer(repoRoot, '/example/python3'), /upgrade-required/);
  assert.equal(existsSync(ran), true, 'probed when the engine Python is there');
  const { activateAgentCatalog } = await import('../src/agents/startup.ts');
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  writeFileSync(f.config.aiwConfig!, JSON.stringify(f.aiw));
  assert.equal(activateAgentCatalog(f.store, f.config, f.home, repoRoot), true);
  assert.equal(JSON.parse(readFileSync(f.inputs.configPath, 'utf8')).agentCatalogVersion, 1);
});

test('an engine aiw without its tool templates is missing, not trusted', t => {
  const f = fixture(t), engine = join(f.home, 'engine'), repoRoot = join(engine, 'heya'), bin = join(engine, 'aiw/bin/aiw');
  mkdirSync(repoRoot, { recursive: true }); mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(join(engine, 'engine.json'), '{}'); writeFileSync(bin, '#!/bin/sh\nexit 1\n'); chmodSync(bin, 0o700);
  assert.throws(() => runtimeConsumer(repoRoot), /consumer-missing/);
});
