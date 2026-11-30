import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { activePage } from '../src/agents/active-page.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { loadCatalog, validPick } from '../src/agents/catalog.ts';
import { qwenConnector } from '../src/agents/connectors.ts';
import { pickMaker } from '../src/agents/maker.ts';
import { prepareCatalogDispatch } from '../src/agents/startup.ts';
import { admitDispatch } from '../src/agent/hook-dispatch.ts';
import type { AgentHookServerDeps } from '../src/agent/hook-server.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { readConfig } from '../src/config/index.ts';
import { detectQwen } from '../src/setup/tool-cli.ts';
import type { AgentSession } from '../src/store/index.ts';
import { currentRoster, registerRoster } from '../src/team/context.ts';
import { catalogFixture, pickOf } from './catalog-fixture.ts';

const main = pickOf('claude-code', 'main', 'claude-test');
const original = { label: 'Owner Qwen', cost: 'free' as const, private: false, models: [{ id: 'qwen-test', label: 'Qwen' }] };
const secret = 'fake-qwen-secret-fixture';
const data = { kind: 'tool', tool: 'qwen-code' };
const excluded = 'write_file,edit,notebook_edit,run_shell_command,monitor,exec,agent,autofix_pr,cron_create,cron_delete,cron_list,enter_worktree,exit_worktree,list_agents,loop_wakeup,read_mcp_resource,record_artifact,report_findings,send_message,task_stop,web_fetch,skill,tool_call,tool_search,update_goal,get_goal'.split(',');

for (const [version, login, error, readOnly] of [
  [null, false, 'cli-missing', false],
  ['0.27.9', true, 'too-old', false],
  ['1.0.0-preview', true, 'unsupported-version', false],
  ['unknown', true, 'version-unknown', false],
  ['0.28.6', false, 'signed-out', true],
  ['0.28.6', 'invalid', 'signed-out', true],
  ['0.28.6', true, undefined, true],
  ['0.28.7', true, undefined, false],
] as const) test(`Qwen ${version} / ${login}: ${error ?? 'add'}`, async t => {
  const f = catalogFixture(t, { main, catalog: {
    'claude-code': { label: 'Claude', runner: 'claude', accounts: { main: {
      label: 'Claude', cost: 'subscription', private: true, models: [{ id: main.model, label: 'Claude' }],
    } } },
    'qwen-code': { label: 'Owner tool', runner: 'aiw', template: 'qwen-owner', accounts: { qwen: original } },
  }, tools: { version: 1, capabilities: ['tool-templates-v1'], tools: {
    'claude-code': { kind: 'cli', bin: 'claude', argv_rw: ['w'], argv_ro: ['r'] },
    'qwen-owner': { kind: 'agent_use', provider: 'qwen' },
  } } });
  const env = { HOME: f.home, QWEN_HOME: join(f.home, '.qwen'), SHELL: '/bin/sh',
    QWEN_BIN: undefined, PATH: `${f.home}:/usr/bin:/bin`, HEYA_AIW_BIN: join(f.home, 'component/bin/aiw') };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  if (process.platform === 'win32') { t.skip('POSIX fake CLI'); return; }
  const fake = join(f.home, 'qwen');
  if (version) writeFileSync(fake, `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '${version}'
else
  printf '%s\\n' "$@"
fi
`, { mode: 0o700 });
  mkdirSync(env.QWEN_HOME);
  if (login) writeFileSync(join(env.QWEN_HOME, 'settings.json'),
    login === 'invalid' ? `{${secret}` : JSON.stringify({ security: { auth: { selectedType: 'openai', apiKey: secret } } }));
  const cli = await detectQwen(f.home);
  assert.equal(cli.installed, version !== null);
  assert.equal(cli.signedIn, version === null || login === 'invalid' ? null : login);
  assert.equal(cli.readOnlyOk, readOnly);
  assert.ok(!JSON.stringify(cli).includes(secret));

  let changes = 0;
  const api = new AccountsApi({ heyaHome: f.home, repoRoot: f.home, changed: () => { changes++; }, log: () => {},
    now: Date.now, restarting: () => false });
  const request = async (method = 'POST', pathname = '/api/accounts', body: Record<string, unknown> = data) => {
    let result!: { status: number; body: any };
    await api.handle({ method, pathname } as AppRequest, body, {
      json(status: number, body: unknown) { result = { status, body }; },
    } as AppResponse);
    assert.ok(!JSON.stringify(result).includes(secret));
    return result;
  };
  const result = await request();
  if (error) {
    assert.equal(result.status, 400);
    assert.equal(result.body.error, error);
    assert.equal(changes, 0);
    return;
  }
  assert.deepEqual(result, { status: 200, body: { name: 'local' } });
  assert.equal((await request()).body.error, 'local-taken');
  const config = readConfig(f.home);
  assert.deepEqual(config.agents?.['qwen-code']?.accounts.qwen, original);
  assert.equal(config.agents?.['qwen-code']?.template, 'qwen-owner');
  const pick = pickOf('qwen-code', 'local', '@default');

  const component = dirname(dirname(env.HEYA_AIW_BIN));
  mkdirSync(dirname(env.HEYA_AIW_BIN), { recursive: true });
  writeFileSync(env.HEYA_AIW_BIN, '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n', { mode: 0o700 });
  writeFileSync(join(component, 'tools.json'), readFileSync(join(f.home, 'agent-tools.json')));
  await prepareCatalogDispatch(f.store, config, f.home, f.home);
  const table = JSON.parse(readFileSync(f.aiwConfig, 'utf8'));
  const ro = transportName(pick, 'ro'), rw = transportName(pick, 'rw');
  const row = table.seats[ro];
  assert.equal(row.model, '');
  assert.equal(row.force_mode, 'ro');
  assert.equal(row.bin, fake);
  assert.deepEqual(table.seats[rw].argv_rw, qwenConnector.recipe.argv_rw);
  assert.deepEqual(row.model_args, ['-m', '{model}']);
  assert.deepEqual(row.argv_ro, qwenConnector.recipe.argv_ro, 'aiw requires argv_ro even for an unverified version');
  const prompt = 'with spaces and --flags';
  const [command, ...args] = (row.argv_ro as string[]).map(a => a.replace('{bin}', row.bin).replace('{prompt}', prompt));
  const execution = spawnSync(command!, args, { encoding: 'utf8' });
  assert.equal(execution.status, 0);
  assert.ok(!execution.stdout.includes(secret));
  const received = execution.stdout.trim().split('\n');
  assert.ok(received.includes('--safe-mode'));
  assert.equal(received[received.indexOf('--approval-mode') + 1], 'plan');
  assert.deepEqual(new Set(received[received.indexOf('--exclude-tools') + 1]?.split(',')), new Set(excluded));
  assert.equal(received.at(-1), `--prompt=${prompt}`);

  const cat = loadCatalog(config)!;
  assert.equal(pickMaker(cat, pick), 'qwen');
  assert.equal(validPick(cat, pick, 'change'), null);
  for (const use of ['check', 'research'] as const) assert.equal(validPick(cat, pick, use), readOnly ? null : 'no-readonly-runner');
  const page = activePage(f.store, config);
  assert.equal(page.agents.find(a => a.id === 'qwen-code')?.accounts.find(a => a.id === 'local')?.readOnlyOk, readOnly);
  assert.equal(page.checkSuggestion?.pick.account === 'local', readOnly);
  registerRoster(f.store, config);
  const model = currentRoster(f.store).models.find(m => m.source === 'qwen-code/local' && !m.compatibilityOnly);
  assert.equal(model?.dispatchNames?.write, rw);
  assert.equal(model?.dispatchNames?.review, readOnly ? ro : undefined);
  const hooks = (name: string, flags: string) => admitDispatch({
    store: f.store, aiwConfig: f.aiwConfig, aiwPublicConfig: join(f.home, 'seats.json'),
    ownerUserId: 'owner', guard: { v: 1, ttlMs: 60000, rules: [] }, destination: () => 'owner', now: Date.now, log() {},
  } satisfies AgentHookServerDeps, { logical: 'main', cwd: f.home } as AgentSession,
  `aiw ${name} ${f.home} 60 brief.md --no-fallback ${flags}`, [name], undefined, undefined, undefined);
  const plan = JSON.stringify({ primary: { kind: 'pick', pick }, backups: [] });
  for (const use of ['change', 'check', 'research']) {
    // Simulate an old saved assignment after the installed CLI is upgraded.
    f.store.prepare('INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES(?,?,0)').run(`lane:${use}`, plan);
  }
  assert.equal('chains' in hooks(rw, ''), true);
  if (readOnly) assert.equal('chains' in hooks(ro, '--ro'), true);
  else assert.deepEqual(hooks(ro, '--ro'), { reason: qwenConnector.readOnlyNote });
  const text = transportName(pick, 'text');
  if (readOnly) assert.equal('chains' in hooks(text, '--text'), true);
  else assert.deepEqual(hooks(text, '--text'), { reason: qwenConnector.readOnlyNote });
  assert.equal((await request('DELETE', '/api/accounts/local', {})).status, 409);
  f.store.prepare("DELETE FROM agent_choice WHERE key LIKE 'lane:%'").run();

  assert.equal((await request('DELETE', '/api/accounts/local', {})).status, 200);
  assert.deepEqual(readConfig(f.home).agents?.['qwen-code']?.accounts, { qwen: original });
  assert.ok(readFileSync(join(env.QWEN_HOME, 'settings.json'), 'utf8').includes(secret));
  if (readOnly) {
    const cliAdd = spawnSync(process.execPath, ['src/cli.ts', 'account', 'add', 'terminal', 'tool', '--tool', 'qwen-code'], { encoding: 'utf8' });
    assert.equal(cliAdd.status, 0, cliAdd.stderr);
    assert.ok(!(cliAdd.stdout + cliAdd.stderr).includes(secret));
    assert.equal(readConfig(f.home).agents?.['qwen-code']?.accounts.terminal?.run?.template, qwenConnector.template);
  }
});
