// With no main chosen yet, the default main is picked by cost (需求屏 8，#1232): subscriptions, then local
// models, then other free or credits accounts, metered last; within a class the catalog (adding) order.
// A stored main never moves, and migration keeps its old first-in-catalog fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultTeam, readTeam } from '../src/agents/team.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { migrate } from '../src/agents/legacy.ts';
import { Store } from '../src/store/index.ts';
import { fixture } from './agents-fixture.ts';
import type { AccountDef, Catalog } from '../src/agents/types.ts';

const account = (cost: AccountDef['cost'], model: string, extra: Partial<AccountDef> = {}): AccountDef =>
  ({ label: model, cost, private: true, models: [{ id: model, label: model }], ...extra });
const metered = account('metered', 'metered-model');
const subscription = account('subscription', 'sub-model');
const local = account('free', 'local-model', { endpoint: { localPort: 11434 } });
const credits = account('credits', 'credits-model');
const main = (cat: Catalog) => { const m = defaultTeam(cat).main; return `${m.agent}/${m.account}`; };

test('a subscription leads before a metered account written before it', () => {
  assert.equal(main({ claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, sub: subscription } } }), 'claude/sub');
  assert.equal(main({
    claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, credits } },
    codex: { label: 'Codex', runner: 'codex', accounts: { chatgpt: subscription } },
  }), 'codex/chatgpt');
});

test('with only metered and local accounts the local model leads; credits rank between them', () => {
  assert.equal(main({ claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, credits, ollama: local } } }), 'claude/ollama');
  assert.equal(main({ claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, credits } } }), 'claude/credits');
  // A local model on another computer through an SSH tunnel is local too.
  const tunnel = account('free', 'tunnel-model', { endpoint: { sshHost: 'example-host', remotePort: 11434, localPort: 18000 } });
  assert.equal(main({ claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, tunnel } } }), 'claude/tunnel');
});

test('within one class the account written first leads; aiw never leads', () => {
  assert.equal(main({
    pi: { label: 'pi', runner: 'aiw', accounts: { free: account('subscription', 'pi-model') } },
    claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, first: subscription } },
    codex: { label: 'Codex', runner: 'codex', accounts: { second: account('subscription', 'second-model') } },
  }), 'claude/first');
  assert.equal(main({ claude: { label: 'Claude Code', runner: 'claude', accounts: { a: metered, b: account('metered', 'other') } } }), 'claude/a');
  assert.throws(() => defaultTeam({ pi: { label: 'pi', runner: 'aiw', accounts: { free: subscription } } }), /no-main-agent/);
});

test('a stored main stays when a subscription is added later', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-default-main-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const raw = (agents: Catalog) => ({ agents, agentCatalogVersion: 1 });
  initializeAgentChoices(home, raw({ claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered } } }));
  const later: Catalog = { claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, sub: subscription } } };
  initializeAgentChoices(home, raw(later));
  const store = new Store(join(home, 'heya.db'));
  try {
    const m = readTeam(store, later).main;
    assert.equal(`${m.agent}/${m.account}`, 'claude/key');
    // Without a stored main the same catalog reads the cost-ordered default.
    store.prepare("DELETE FROM agent_choice WHERE key='main'").run();
    const d = readTeam(store, later).main;
    assert.equal(`${d.agent}/${d.account}`, 'claude/sub');
  } finally { store.close(); }
});

test('migration keeps the configured main, and its fallback stays first-in-catalog', t => {
  const f = fixture(t);
  const named = migrate(f.store, f.inputs, { dryRun: true });
  // The fixture names example-codex (a subscription) as main; it stays, model override included.
  assert.equal(named.team.main.agent, 'codex'); assert.equal(named.team.main.model, 'gpt-example-overridden');
  delete (f.config.agent as { seat?: string }).seat;
  const fallback = migrate(f.store, f.inputs, { dryRun: true });
  assert.deepEqual(fallback.team.main, defaultTeam(fallback.catalog, 'catalog').main);
  // The catalog order ignores cost: a metered account written first stays first.
  const cat: Catalog = { claude: { label: 'Claude Code', runner: 'claude', accounts: { key: metered, sub: subscription } } };
  assert.equal(defaultTeam(cat, 'catalog').main.account, 'key');
});
