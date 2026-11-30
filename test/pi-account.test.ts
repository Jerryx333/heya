// pi on a relay or maker's key: an api account for pi becomes the pi Agent in the
// catalog, run by aiw's pi template; it is never a main session, and needs a model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateAccounts, accountAgent } from '../src/config/accounts.ts';
import { reconcileAgentAccounts } from '../src/agents/accounts.ts';
import { validateCatalog, validPick } from '../src/agents/catalog.ts';
import { buildRuntimeTable } from '../src/agents/aiw-table.ts';
import { addAccount, AccountError } from '../src/setup/account.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { localCliDetector } from '../src/setup/local-cli.ts';
import { pickOf, prepareCatalog } from './catalog-fixture.ts';
import type { Catalog } from '../src/agents/types.ts';

const KEY = 'sk-pi-account-test-0123456789';
const pi = { kind: 'api', label: 'DeepSeek', agent: 'pi', baseUrl: 'https://api.deepseek.com', apiKeyCommand: ['/bin/cat', '/k'], smallModel: 'deepseek-flash' };
const models = [{ id: '@default', label: '工具默认' }];
const claudeCatalog = (): Catalog => ({ 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { me: { label: 'Claude', credential: 'me', cost: 'subscription', private: true, models } } } });
// aiw's tools.json pi template (aiw 50a795e), as the engine carries it.
const PI_COMMON = ['{bin}', '-p', '--no-session', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-approve'];
const tools = { version: 1, capabilities: ['tool-templates-v1'], tools: {
  'claude-code': { kind: 'cli', bin: 'claude', bin_env: 'CLAUDE_BIN', argv_rw: ['{bin}', '-p', '{prompt}'], argv_ro: ['{bin}', '-p', '{prompt}'], model_args: ['--model', '{model}'] },
  pi: { kind: 'cli', bin: 'pi', bin_env: 'PI_BIN', model_args: ['--model', '{model}'],
    argv_rw: [...PI_COMMON, '--tools', 'read,bash,edit,write,grep,find,ls', '--', '{prompt}'], argv_ro: [...PI_COMMON, '--tools', 'read,grep,find,ls', '--', '{prompt}'], version_args: ['--version'] } } };

test('an api account for pi needs a model, is run by aiw, and takes no free source', () => {
  const accounts = validateAccounts({ ds: pi });
  assert.equal(accountAgent(accounts!.ds!), 'aiw');
  const { smallModel: _, ...noModel } = pi;
  assert.throws(() => validateAccounts({ ds: noModel }), /smallModel is required for pi/);
  assert.throws(() => validateAccounts({ ds: { ...pi, agent: 'gemini' } }), /claude, codex or pi/);
  assert.throws(() => validateAccounts({ ds: { ...pi, free: 'xhz' } }), /free/);
  assert.throws(() => validateAccounts({ ds: { ...pi, webSearch: false } }), /webSearch/);
});

test('the pi account becomes the pi Agent with its model, and the runtime table runs it on its key', () => {
  const accounts = { me: { kind: 'claude', label: 'Claude' }, ds: pi };
  const raw = reconcileAgentAccounts({ agentCatalogVersion: 1, agents: claudeCatalog(), accounts });
  const catalog = raw.agents as Catalog;
  assert.deepEqual({ runner: catalog.pi!.runner, template: catalog.pi!.template, label: catalog.pi!.label }, { runner: 'aiw', template: 'pi', label: 'pi' });
  const account = catalog.pi!.accounts.ds!;
  assert.equal(account.credential, 'ds');
  assert.equal(account.cost, 'metered');
  assert.deepEqual(account.run, { template: 'pi' });
  assert.deepEqual(account.models.map(m => m.id), ['deepseek-flash']);
  const valid = validateAccounts(accounts)!;
  assert.doesNotThrow(() => validateCatalog(catalog, valid));
  assert.equal(validPick(catalog, pickOf('pi', 'ds', 'deepseek-flash'), 'main'), 'cannot-main');
  const table = buildRuntimeTable(catalog, [], tools, valid);
  const rows = Object.values(table.seats).filter(row => row.agent_pick === 'pi/ds:deepseek-flash');
  assert.deepEqual(rows.map(row => row.force_mode).sort(), ['ro', 'rw', 'text']);
  for (const row of rows) {
    assert.equal(row.bin_env, 'PI_BIN');
    assert.equal(row.model, 'deepseek-flash');
    assert.deepEqual(row.account, { api: { base_url: 'https://api.deepseek.com', key_command: ['/bin/cat', '/k'], small_model: 'deepseek-flash' } });
  }
});

test('an owner\'s pi Agent run through agent-use keeps its own template; the new key runs on pi\'s', () => {
  const catalog = claudeCatalog();
  catalog.pi = { label: 'pi', runner: 'aiw', template: 'agent-use', accounts: { old: { label: 'sample-provider', cost: 'metered', private: true, models: [{ id: 'sample-provider/gpt-6-sol', label: 'gpt-6-sol' }] } } };
  const raw = reconcileAgentAccounts({ agentCatalogVersion: 1, agents: catalog, accounts: { me: { kind: 'claude', label: 'Claude' }, ds: pi } });
  const def = (raw.agents as Catalog).pi!;
  assert.equal(def.template, 'agent-use');
  assert.equal(def.accounts.old!.run, undefined);
  assert.deepEqual(def.accounts.ds!.run, { template: 'pi' });
});

test('adding a pi key: catalog only, a model required, never the main session', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-pi-account-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  prepareCatalog(home, { catalog: claudeCatalog(), accounts: { me: { kind: 'claude', label: 'Claude' } }, main: pickOf('claude-code', 'me', '@default') }).store.close();
  const input = { name: 'ds', kind: 'api', agent: 'pi', baseUrl: 'https://api.deepseek.com/', key: KEY };
  assert.throws(() => addAccount(home, input), (error: unknown) => error instanceof AccountError && /模型/.test(error.message));
  addAccount(home, { ...input, smallModel: 'deepseek-flash' });
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  assert.equal(config.accounts.ds.agent, 'pi');
  assert.equal(config.accounts.ds.smallModel, 'deepseek-flash');
  assert.equal(config.agents.pi.accounts.ds.credential, 'ds');
  assert.notEqual(config.agent?.account, 'ds');
  assert.ok(!readFileSync(join(home, 'config.json'), 'utf8').includes(KEY));
});

test('the App refuses a pi key when pi is not on this Mac, before anything is written', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-pi-app-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  prepareCatalog(home, { catalog: claudeCatalog(), accounts: { me: { kind: 'claude', label: 'Claude' } }, main: pickOf('claude-code', 'me', '@default') }).store.close();
  let found = false;
  const api = new AccountsApi({ detect: localCliDetector(async () => ({ code: 127, stdout: '' })), heyaHome: home, repoRoot: join(home, 'no-engine', 'heya'),
    changed: () => {}, restarting: () => false, log: () => {}, now: () => 1000, login: async () => 0, findPi: async () => found });
  const call = async (body: Record<string, unknown>) => {
    let status = 0, value: Record<string, unknown> = {};
    const response = { json(s: number, v: unknown) { status = s; value = v as Record<string, unknown>; }, error(s: number, error: string) { status = s; value = { error }; } } as AppResponse;
    const request = { method: 'POST', pathname: '/api/accounts', path: '/api/accounts', query: new URLSearchParams(), headers: {}, body: Buffer.from(JSON.stringify(body)) } as AppRequest;
    await api.handle(request, body, response);
    return { status, value };
  };
  const body = { kind: 'api', agent: 'pi', baseUrl: 'https://api.deepseek.com', smallModel: 'deepseek-flash', key: KEY };
  const before = readFileSync(join(home, 'config.json'), 'utf8');
  const refused = await call(body);
  assert.equal(refused.status, 400);
  assert.equal(refused.value.error, 'cli-missing');
  assert.match(String(refused.value.message), /pi/);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before);
  found = true;
  const added = await call(body);
  assert.equal(added.status, 200);
  assert.ok(!JSON.stringify([refused, added]).includes(KEY));
});
