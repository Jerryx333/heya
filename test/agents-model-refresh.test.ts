import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshCatalogModels } from '../src/agents/model-refresh.ts';
import type { Catalog } from '../src/agents/types.ts';

test('live lists add models only to declared sources and retain historic choices', () => {
  const cat: Catalog = { codex: { label: 'Codex', runner: 'codex', accounts: {
    local: { label: 'Local', private: true, cost: 'subscription', modelSource: 'codex', models: [{ id: 'old', label: 'Old' }] },
    limited: { label: 'Limited key', private: true, cost: 'metered', models: [{ id: 'only', label: 'Only' }] },
  } } };
  const next = refreshCatalogModels(cat, { codex: [{ id: 'new', label: 'New', efforts: ['high'], defaultEffort: 'high' }], claude: [] }, []);
  assert.deepEqual(next.codex.accounts.local.models.map(m => m.id), ['old', 'new']);
  assert.deepEqual(next.codex.accounts.limited.models.map(m => m.id), ['only']);
  assert.equal(cat.codex.accounts.local.models.length, 1);
});

import { fixture } from './agents-fixture.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { saveCatalogModels } from '../src/agents/model-refresh.ts';
import { readConfig } from '../src/config/index.ts';
import { writeFileSync, readFileSync } from 'node:fs';

test('directory update persists once and preserves stored main and historical tasks', t => {
  const f = fixture(t), raw = starterConfig({ agent: 'codex', home: f.home });
  writeFileSync(f.inputs.configPath, JSON.stringify(raw)); initializeAgentChoices(f.home, raw);
  const config = readConfig(f.home), before = f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value;
  const live = { codex: [{ id: 'new', label: 'New', efforts: [], defaultEffort: null }], claude: [] };
  assert.equal(saveCatalogModels(f.store, config, f.home, live, []), true);
  assert.equal(saveCatalogModels(f.store, config, f.home, live, []), false);
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, before);
  assert.ok(JSON.parse(readFileSync(f.inputs.configPath, 'utf8')).agents.codex.accounts.main.models.some((m: any) => m.id === 'new'));
});

test('Claude current choices follow the newer family while historical task identity stays pinned', async t => {
  const f = fixture(t), raw = starterConfig({ agent: 'claude', home: f.home });
  const agents = raw.agents as Catalog;
  agents['claude-code'].accounts.main.models = [{ id: 'claude-opus-5', label: 'Old', efforts: ['high'] }];
  writeFileSync(f.inputs.configPath, JSON.stringify(raw)); initializeAgentChoices(f.home, raw);
  f.store.prepare("UPDATE agent_choice SET value='claude-code/main:claude-opus-5@high' WHERE key='main'").run();
  const old = 'claude-code/main:claude-opus-5@high';
  const task = f.store.createAgentTask({ title: 'Historic', kind: 'claude', seat: old, model: 'claude-opus-5', effort: 'high', cwd: f.home, outlet: 'test' }, () => 'test');
  const config = readConfig(f.home);
  saveCatalogModels(f.store, config, f.home, { codex: [], claude: [{ id: 'claude-opus-5-5', label: 'New', efforts: ['high'], defaultEffort: null }] }, []);
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, 'claude-code/main:claude-opus-5-5@high');
  assert.equal(f.store.agentTask(task.id)?.lead, old);
});

import { registerRoster, currentRoster } from '../src/team/context.ts';
import { bindActiveConfig } from '../src/agents/compat.ts';

for (const activeFallback of [false, true]) test(`model refresh preserves fallback active=${activeFallback}`, t => {
  const f = fixture(t), raw = starterConfig({ agent: 'claude', home: f.home });
  (raw.agents as Catalog)['claude-code'].accounts.main.models = [{ id: 'claude-opus-5', label: 'Old', efforts: ['high'] }];
  writeFileSync(f.inputs.configPath, JSON.stringify(raw)); initializeAgentChoices(f.home, raw);
  const old = 'claude-code/main:claude-opus-5@high';
  f.store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(old);
  const running = readConfig(f.home); bindActiveConfig(f.store, running); registerRoster(f.store, running);
  const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', seat: old, cwd: f.home, agentName: 'test', tokenHash: 'c'.repeat(64) }, 1);
  if (activeFallback) f.store.setAgentFallback('main', { seat: old, fault: 'auth', label: 'test' }, 1);
  else f.store.setAgentSessionOptions(session.id, { pendingAction: 'fallback', pendingSeat: old });
  saveCatalogModels(f.store, readConfig(f.home), f.home, { codex: [], claude: [{ id: 'claude-opus-5-5', label: 'New', efforts: ['high'], defaultEffort: null }] }, []);
  assert.ok(currentRoster(f.store).models.some(m => m.seat === 'claude-code/main:claude-opus-5-5@high'));
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, old);
  assert.equal(f.store.currentAgentSession('main')?.pendingAction, activeFallback ? null : 'fallback');
});

import { settingsRev } from '../src/store/settings-rev.ts';
test('billing display changes do not rewrite model catalog or request restart', t => {
  const f = fixture(t), raw = starterConfig({ agent: 'codex', home: f.home });
  (raw.agents as Catalog).codex.accounts.main.modelSource = 'xhz';
  writeFileSync(f.inputs.configPath, JSON.stringify(raw)); initializeAgentChoices(f.home, raw);
  const config = readConfig(f.home), live = { codex: [], claude: [] };
  saveCatalogModels(f.store, config, f.home, live, [{ id: 'free-model', label: 'Free · 0.5 倍' }]);
  const before = readFileSync(f.inputs.configPath, 'utf8');
  assert.equal(saveCatalogModels(f.store, config, f.home, live, [{ id: 'free-model', label: 'Free · 倍率待同步' }]), false);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), before);
  assert.equal(settingsRev(f.store.db).restartAt, null);
});
