import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { activePage } from '../src/agents/active-page.ts';
import { buildRuntimeTable, transportName, writeRuntimeTable } from '../src/agents/aiw-table.ts';
import { loadCatalog, validPick } from '../src/agents/catalog.ts';
import { opencodeConnector, supportedConnector } from '../src/agents/connectors.ts';
import { pickMaker } from '../src/agents/maker.ts';
import { prepareCatalogDispatch } from '../src/agents/startup.ts';
import { bindActiveConfig } from '../src/agents/compat.ts';
import { admitDispatch } from '../src/agent/hook-dispatch.ts';
import type { AgentHookServerDeps } from '../src/agent/hook-server.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { readConfig } from '../src/config/index.ts';
import { detectTool } from '../src/setup/tool-cli.ts';
import type { AgentSession } from '../src/store/index.ts';
import { currentRoster, registerRoster } from '../src/team/context.ts';
import { catalogFixture, pickOf } from './catalog-fixture.ts';

const main = pickOf('claude-code', 'main', 'claude-test');
const secret = 'sk-fake-opencode-connector-test';
const model = 'opencode/deepseek-v4.1-flash-free', unknown = 'opencode/mimo-v2.6-flash-free';
const owner = { label: 'Owner OpenCode', private: false, cost: 'free' as const,
  run: { template: 'private-opencode' }, models: [{ id: 'owner-model', label: 'Owner' }] };
const qwen = { label: 'Qwen Code', private: false, cost: 'free' as const,
  run: { template: 'qwen-code-cli' }, models: [{ id: '@default', label: '工具默认', maker: 'qwen' }] };
const tools = {
  version: 1 as const, capabilities: ['tool-templates-v1'], tools: {
    'claude-code': { kind: 'cli', bin: 'claude', argv_rw: ['w'], argv_ro: ['r'] },
    'private-opencode': { kind: 'agent_use', provider: 'opencode' },
    'qwen-code-cli': { kind: 'cli', bin: 'qwen', argv_rw: ['w'], argv_ro: ['r'] },
  },
};

for (const [version, listFails, error, readOnly] of [
  [null, false, 'cli-missing', false],
  ['1.18.9', false, 'too-old', false],
  ['1.19.4', false, undefined, false],
  ['1.19.5', false, undefined, true],
  ['1.19.5', true, 'model-list-failed', true],
] as const) test(`OpenCode ${version}: ${error ?? (readOnly ? 'read-only' : 'dispatch only')}`, {
  skip: !supportedConnector(opencodeConnector),
}, async t => {
  const existing = version !== '1.19.4';
  const f = catalogFixture(t, { main, tools, catalog: {
    'claude-code': { label: 'Claude', runner: 'claude', accounts: { main: {
      label: 'Claude', private: true, cost: 'subscription', models: [{ id: main.model, label: 'Claude' }],
    } } },
    ...(existing ? { opencode: { label: 'Owner tool', runner: 'aiw' as const, template: 'agent-use', accounts: { opencode: owner } } } : {}),
    'qwen-code': { label: 'Qwen Code', runner: 'aiw', template: 'qwen-code-cli', accounts: { local: qwen } },
  } });
  const bin = join(f.home, 'opencode'), consumer = join(f.home, 'component/bin/aiw');
  for (const [name, value] of Object.entries({ HOME: f.home, OPENCODE_BIN: bin, HEYA_AIW_BIN: consumer, QWEN_BIN: join(f.home, 'missing-qwen') })) {
    const prev = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prev === undefined) delete process.env[name]; else process.env[name] = prev; });
  }
  if (version) writeFileSync(bin, `#!${process.execPath}
const [verb, provider] = process.argv.slice(2);
if (verb === '--version') console.log('${version}');
else if (verb === 'models' && provider === 'opencode') {
  console.error('${secret}');
  console.log(['opencode/paid', '${model}', '${unknown}', '${model}', 'foreign/ignored-free'].join('\\n'));
  process.exitCode = ${listFails ? 1 : 0};
} else console.log(JSON.stringify({ args: process.argv.slice(2), env: Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.startsWith('OPENCODE_') || key === 'NO_COLOR')) }));
`, { mode: 0o700 });
  const cli = await detectTool(opencodeConnector, f.home);
  assert.equal(cli.installed, version !== null);
  assert.equal(cli.signedIn, version ? true : null);
  assert.equal(cli.readOnlyOk, readOnly);
  assert.equal(cli.versionError, error === 'too-old' ? error : undefined);
  assert.ok(!JSON.stringify(cli).includes(secret));

  let changed = 0;
  const api = new AccountsApi({ heyaHome: f.home, repoRoot: f.home, changed: () => { changed++; },
    log: message => assert.ok(!message.includes(secret)), now: Date.now, restarting: () => false });
  async function add() {
    let result!: { status: number; body: unknown };
    await api.handle({ method: 'POST', pathname: '/api/accounts' } as AppRequest, { kind: 'tool', tool: 'opencode' }, {
      json(status: number, body: unknown) { result = { status, body }; },
    } as AppResponse);
    assert.ok(!JSON.stringify(result).includes(secret));
    return result;
  }
  assert.ok(activePage(f.store, f.config).connectable.some(c => c.id === 'opencode'));
  const before = readFileSync(join(f.home, 'config.json'), 'utf8');
  const added = await add();
  if (error) {
    assert.equal(added.status, 400);
    assert.equal((added.body as { error: string }).error, error);
    assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before);
    assert.equal(changed, 0);
    return;
  }
  assert.deepEqual(added, { status: 200, body: { name: 'local-2' } });
  assert.equal((await add()).status, 409);
  const config = readConfig(f.home);
  assert.deepEqual(config.agents?.opencode?.accounts.opencode, existing ? owner : undefined);
  assert.equal(config.agents?.opencode?.template, existing ? 'agent-use' : opencodeConnector.template);
  assert.deepEqual(config.agents?.['qwen-code']?.accounts.local, qwen);
  const account = config.agents!.opencode!.accounts['local-2']!;
  assert.deepEqual(account.models.map(m => [m.id, m.maker ?? null]), [[model, 'deepseek'], [unknown, null]]);
  assert.equal(account.run?.template, opencodeConnector.template);

  mkdirSync(dirname(consumer), { recursive: true });
  writeFileSync(consumer, '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n', { mode: 0o700 });
  writeFileSync(join(dirname(dirname(consumer)), 'tools.json'), JSON.stringify({ ...tools,
    tools: { 'claude-code': tools.tools['claude-code'] } }));
  await prepareCatalogDispatch(f.store, config, f.home, f.home);
  const table = JSON.parse(readFileSync(f.aiwConfig, 'utf8'));
  const pick = pickOf('opencode', 'local-2', model), ro = transportName(pick, 'ro'), rw = transportName(pick, 'rw');
  const row = table.seats[ro];
  assert.equal(row.bin, bin);
  assert.equal(row.bin_env, 'OPENCODE_BIN');
  assert.equal(row.model, '');
  assert.deepEqual(row.model_args, []);
  assert.equal(row.argv_ro[0], '/usr/bin/env');
  const switches = ['OPENCODE_DISABLE_PROJECT_CONFIG', 'OPENCODE_DISABLE_CLAUDE_CODE',
    'OPENCODE_DISABLE_EXTERNAL_SKILLS', 'OPENCODE_DISABLE_DEFAULT_PLUGINS', 'OPENCODE_DISABLE_AUTOUPDATE', 'NO_COLOR'];
  for (const name of switches) assert.ok(row.argv_ro.includes(name + '=1'), name);
  assert.deepEqual(row.argv_ro.slice(-11), ['{bin}', 'run', '--pure', '--agent', 'heya-ro',
    '--format', 'default', '-m', model, '--', '{prompt}']);
  const prompt = '--this is a prompt {bin}';
  const [program, ...args] = (row.argv_ro as string[]).map(arg => arg.replace(/\{\{|\}\}|\{(bin|prompt)\}/g,
    (token, name) => name === 'bin' ? bin : name === 'prompt' ? prompt : token[0]!));
  const result = spawnSync(program!, args, { cwd: f.home, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(secret));
  const received = JSON.parse(result.stdout);
  for (const name of switches) assert.equal(received.env[name], '1');
  const permission = { '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow' };
  assert.deepEqual(JSON.parse(received.env.OPENCODE_CONFIG_CONTENT), {
    permission, agent: { 'heya-ro': { mode: 'primary', disable: false, permission } },
  });
  assert.deepEqual(received.args, ['run', '--pure', '--agent', 'heya-ro', '--format', 'default', '-m', model, '--', prompt]);

  const cat = loadCatalog(config)!;
  assert.equal(pickMaker(cat, pick), 'deepseek');
  assert.equal(pickMaker(cat, pickOf('opencode', 'local-2', unknown)), null);
  assert.equal(validPick(cat, pick, 'change'), null);
  for (const use of ['check', 'research'] as const) assert.equal(validPick(cat, pick, use), readOnly ? null : 'no-readonly-runner');
  const page = activePage(f.store, config);
  assert.ok(!page.connectable.some(c => c.id === 'opencode'));
  assert.equal(page.agents.find(a => a.id === 'opencode')?.accounts.find(a => a.id === 'local-2')?.readOnlyOk, readOnly);

  bindActiveConfig(f.store, config);
  registerRoster(f.store, config);
  const rosterModel = currentRoster(f.store).models.find(m => m.source === 'opencode/local-2' && !m.compatibilityOnly && m.maker === 'deepseek');
  assert.equal(rosterModel?.dispatchNames?.write, rw);
  assert.equal(rosterModel?.dispatchNames?.review, readOnly ? ro : undefined);
  const hook = (name: string) => admitDispatch({
    store: f.store, aiwConfig: f.aiwConfig, aiwPublicConfig: join(f.home, 'seats.json'),
    ownerUserId: 'owner', guard: { v: 1, ttlMs: 60000, rules: [] }, destination: () => 'owner', now: Date.now, log() {},
  } satisfies AgentHookServerDeps, { logical: 'main', cwd: f.home } as AgentSession,
  `aiw ${name} ${f.home} 60 brief.md --no-fallback --ro`, [name], undefined, undefined, undefined);
  f.store.prepare('INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES(?,?,0)').run('lane:check',
    JSON.stringify({ primary: { kind: 'pick', pick }, backups: [] }));
  assert.equal('chains' in hook(ro), readOnly);
  if (readOnly) {
    const templates = JSON.parse(readFileSync(join(f.home, 'agent-tools.json'), 'utf8'));
    const tampered = buildRuntimeTable(config.agents!, [], templates);
    // A same-named template that differs from the recipe leaves OpenCode's seats out; the rest of the table is built.
    const foreign = buildRuntimeTable(config.agents!, [], { ...templates, tools: { ...templates.tools,
      [opencodeConnector.template]: { ...templates.tools[opencodeConnector.template], argv_rw: ['{bin}', 'run', '{prompt}'] } } });
    assert.equal(foreign.seats[ro], undefined);
    assert.ok(Object.keys(foreign.seats).length > 0);
    // An intact write/text sibling can't vouch for an altered canonical review row.
    const seats = { ...tampered.seats, [ro]: { ...tampered.seats[ro], argv_ro: ['/usr/bin/false'] } };
    const { createHash } = await import('node:crypto');
    function stable(value: unknown): string {
      if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
      if (value === null || typeof value !== 'object') return JSON.stringify(value);
      return `{${Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, data]) => `${JSON.stringify(key)}:${stable(data)}`).join(',')}}`;
    }
    const { version: _, ...contents } = { ...tampered, seats };
    writeRuntimeTable(f.aiwConfig, { ...contents, version: createHash('sha256').update(stable(contents)).digest('hex') });
    assert.equal(validPick(loadCatalog(config)!, pick, 'check'), 'no-readonly-runner');
    assert.deepEqual(hook(ro), { reason: opencodeConnector.readOnlyNote });
    writeRuntimeTable(f.aiwConfig, tampered);
    writeFileSync(bin, '#!/bin/sh\nprintf "1.19.6\\n"\n', { mode: 0o700 });
    assert.equal(validPick(loadCatalog(config)!, pick, 'check'), 'no-readonly-runner');
    assert.deepEqual(hook(ro), { reason: opencodeConnector.readOnlyNote });
  } else {
    const fixtureConfig = join(f.home, 'config.json');
    writeFileSync(fixtureConfig, before);
    const addedInTerminal = spawnSync(process.execPath,
      ['src/cli.ts', 'account', 'add', 'terminal', 'tool', '--tool', 'opencode'], { encoding: 'utf8' });
    assert.equal(addedInTerminal.status, 0, addedInTerminal.stderr);
    assert.ok(!(addedInTerminal.stdout + addedInTerminal.stderr).includes(secret));
    assert.equal(readConfig(f.home).agents?.opencode?.accounts.terminal?.run?.template, opencodeConnector.template);
  }
});
