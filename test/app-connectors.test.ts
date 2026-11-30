import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { appRegistryPath, appDispatchEnv, syncAppRegistry } from '../src/agents/app-registry.ts';
import { appConnectors } from '../src/agents/connectors.ts';
import { buildRuntimeTable, transportName, writeRuntimeTable } from '../src/agents/aiw-table.ts';
import { prepareCatalogDispatch } from '../src/agents/startup.ts';
import { loadCatalog, validPick } from '../src/agents/catalog.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { readConfig } from '../src/config/index.ts';
import { dispatchPaths, PYTHON } from '../src/seats/runtime.ts';
import { testAppConnection } from '../src/setup/app-connection.ts';
import { detectTool } from '../src/setup/tool-cli.ts';
import { catalogFixture, pickOf } from './catalog-fixture.ts';

const secret = 'sk-offline-app-fixture-secret';
const [wb, qoder, doubao] = appConnectors as [typeof appConnectors[number], typeof appConnectors[number], typeof appConnectors[number]];
const put = (path: string, contents: string, mode = 0o600) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, { mode });
};

test('macOS App connections only persist after PONG and only audited versions get repository review', { skip: process.platform !== 'darwin' }, async t => {
  const main = pickOf('claude-code', 'main', 'claude-test');
  const owner = { label: 'Existing account', cost: 'free' as const, private: false, models: [{ id: 'hy3', label: 'HY3' }] };
  const tools = { version: 1 as const, capabilities: ['tool-templates-v1'], tools: {
    'claude-code': { kind: 'cli', bin: 'claude', argv_rw: ['w'], argv_ro: ['r'] },
    'existing-app': { kind: 'agent_use', provider: 'workbuddy', workspace: true },
    'agent-use-app': wb.recipe,
  } };
  const f = catalogFixture(t, { main, tools, catalog: {
    'claude-code': { label: 'Claude', runner: 'claude', accounts: { main: {
      label: 'Claude', cost: 'subscription', private: true, models: [{ id: main.model, label: 'Claude' }],
    } } },
    workbuddy: { label: 'WorkBuddy', runner: 'aiw', template: 'existing-app', accounts: { owner } },
  } });
  const engine = join(f.home, 'engine'), repo = join(engine, 'heya'), runtime = dispatchPaths(f.home);
  const requests = join(f.home, 'requests'), scenario = join(f.home, 'scenario'), relayLog = join(f.home, 'relay');
  for (const [name, value] of Object.entries({ HOME: f.home, HEYA_HOME: f.home })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const writeApp = (c: typeof wb, version: string) => put(join(c.app!.bundle, 'Contents', 'Info.plist'),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`);
  for (const c of appConnectors) {
    const original = c.app!.bundle;
    c.app!.bundle = join(f.home, `${c.id}.app`);
    t.after(() => { c.app!.bundle = original; });
  }
  put(join(repo, '.keep'), '');
  put(join(engine, 'engine.json'), '{}');
  put(join(engine, 'agent-use-apps/scripts/provider_bridge.py'), '');
  put(join(engine, 'aiw/bin/aiw'), `#!/bin/sh
printf '%s\\n' '{"capabilities":["tool-templates-v1","agent-runtime-v1"]}'
`, 0o700);
  put(join(engine, 'aiw/tools.json'), JSON.stringify({ ...tools, tools: {
    'claude-code': tools.tools['claude-code'], 'existing-app': tools.tools['existing-app'],
  } }));
  put(runtime.marker, JSON.stringify({ python: PYTHON.version }));
  put(runtime.python, `#!/bin/sh
shift
exec "${process.execPath}" "$@"
`, 0o700);
  put(join(engine, 'agent-use/scripts/agent_use.py'), `
const fs = require('node:fs');
const request = JSON.parse(fs.readFileSync(0, 'utf8'));
const registry = JSON.parse(fs.readFileSync(process.env.AGENT_USE_CONFIG, 'utf8'));
fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify({request, registry}) + '\\n');
const state = fs.readFileSync(${JSON.stringify(scenario)}, 'utf8');
if (state === 'hang') setInterval(() => {}, 1000);
else if (state === 'PONG' || state === 'wrong') console.log(JSON.stringify({
  state: 'staged_for_review', response: state === 'PONG' ? 'PONG' : ${JSON.stringify(secret)}
}));
else {
  console.log(JSON.stringify({state: 'failed', reason: 'all_providers_failed',
    attempts: [{reason: state, detail: ${JSON.stringify(secret)}}]}));
  process.exitCode = 1;
}
`);
  // node requires a recognized suffix for main scripts under its ESM loader.
  put(join(engine, 'agent-use-apps/skills/doubao-use/scripts/install_relay.py'), `
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(relayLog)}, process.argv[2] + ' ' + process.env.NODE_BIN + '\\n');
console.log(JSON.stringify(process.argv[2] === 'status' ? {manifest:false,tokens:false} : {installed:true}));
`);
  let changes = 0;
  const api = new AccountsApi({ heyaHome: f.home, repoRoot: repo, changed: () => { changes++; }, log: () => {}, now: Date.now, restarting: () => false });
  const add = async (tool: string) => {
    let result!: { status: number; body: Record<string, unknown> };
    await api.handle({ method: 'POST', pathname: '/api/accounts', via: 'local' } as AppRequest, { kind: 'tool', tool }, {
      json(status: number, body: Record<string, unknown>) { result = { status, body }; },
    } as AppResponse);
    assert.ok(!JSON.stringify(result).includes(secret));
    return result;
  };
  assert.equal((await add(wb.id)).body.error, 'not_installed');
  assert.equal(existsSync(requests), false);
  writeApp(wb, '5.9.4');
  assert.equal((await detectTool(wb, f.home)).readOnlyOk, true);
  const originalConfig = readFileSync(join(f.home, 'config.json'), 'utf8');
  for (const reason of ['credential_missing', 'login_required', 'verification_required', 'not_installed', 'timeout', 'wrong']) {
    put(scenario, reason);
    assert.equal((await add(wb.id)).body.error, reason === 'wrong' ? 'validation_failed' : reason);
    assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), originalConfig);
  }
  put(scenario, 'hang');
  await assert.rejects(testAppConnection(wb, f.home, repo, 300), { code: 'timeout' });
  assert.equal(changes, 0);
  put(scenario, 'PONG');
  assert.deepEqual(await add(wb.id), { status: 200, body: { name: 'local' } });
  assert.equal((await add(wb.id)).body.error, 'local-taken');
  writeApp(doubao, '2.37.16');
  assert.equal((await add(doubao.id)).status, 200);
  assert.equal(readFileSync(relayLog, 'utf8'), `status ${engine}/node\ninstall ${engine}/node\n`);
  const config = readConfig(f.home), catalog = config.agents!;
  assert.deepEqual(catalog.workbuddy?.accounts.owner, owner);
  assert.equal(catalog.workbuddy?.template, 'existing-app');
  assert.equal(catalog.workbuddy?.accounts.local?.run?.template, 'agent-use-app');
  const recorded = readFileSync(requests, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const { request, registry } of recorded) {
    assert.equal(request.task, '只回复 PONG');
    assert.equal(request.access, 'none');
    assert.equal(request.timeout, 180);
    assert.deepEqual(Object.keys(registry.providers), request.providers);
  }
  await prepareCatalogDispatch(f.store, config, f.home, repo);
  const registry = JSON.parse(readFileSync(appRegistryPath(f.home), 'utf8'));
  assert.deepEqual(Object.keys(registry.providers), ['workbuddy', 'doubao']);
  assert.equal(registry.providers.workbuddy.command[2], join(engine, 'agent-use-apps/scripts/provider_bridge.py'));
  assert.match(readFileSync(join(runtime.bin, 'aiw'), 'utf8'), /export AGENT_USE_CONFIG=/);
  const sourceHome = join(f.home, 'source-state');
  syncAppRegistry(sourceHome, f.home, catalog);
  assert.equal(existsSync(appRegistryPath(sourceHome)), false);
  assert.deepEqual(appDispatchEnv(f.home, f.home), {});
  const wbPick = pickOf('workbuddy', 'local', wb.app!.model);
  const doubaoPick = pickOf('doubao', Object.keys(catalog.doubao!.accounts)[0]!, doubao.app!.model);
  const table = buildRuntimeTable(catalog, [], tools);
  assert.equal(table.seats[transportName(wbPick, 'ro')]?.workspace, true);
  assert.equal(table.seats[transportName(doubaoPick, 'ro')], undefined);
  assert.equal(table.seats[transportName(doubaoPick, 'rw')]?.workspace, false);
  writeRuntimeTable(f.aiwConfig, table);
  const loaded = () => loadCatalog(config)!;
  assert.equal(validPick(loaded(), wbPick, 'check'), null);
  assert.equal(validPick(loaded(), doubaoPick, 'check'), 'no-readonly-runner');
  assert.equal(validPick(loaded(), doubaoPick, 'research'), null);
  assert.equal(validPick(loaded(), doubaoPick, 'change'), null);
  writeApp(wb, '5.9.5');
  assert.equal(validPick(loaded(), wbPick, 'check'), 'no-readonly-runner');
  assert.equal(buildRuntimeTable(catalog, [], tools).seats[transportName(wbPick, 'ro')], undefined);
  assert.equal(validPick(loaded(), pickOf('workbuddy', 'owner', 'hy3'), 'check'), null);
  writeApp(qoder, '0.5.7');
  assert.equal((await detectTool(qoder, f.home)).readOnlyOk, true);
  writeApp(qoder, '0.5.8');
  assert.equal((await detectTool(qoder, f.home)).readOnlyOk, false);
});
