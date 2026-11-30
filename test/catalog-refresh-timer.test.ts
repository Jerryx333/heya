import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { fixture } from './agents-fixture.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { refreshCatalogOnce } from '../src/agents/catalog-refresh-timer.ts';
import type { ModelCatalogJson } from '../src/seats/models.ts';

// 家里那台帮人接活的 Heya 没人开 AI 设置页，新模型要靠后台定时并进目录；做的和开页时一样。
const codexSetup = (t: Parameters<typeof fixture>[0]) => {
  const f = fixture(t), raw = starterConfig({ agent: 'codex', home: f.home });
  writeFileSync(f.inputs.configPath, JSON.stringify(raw)); initializeAgentChoices(f.home, raw);
  return f;
};

test('timed refresh folds newly listed Codex models into the catalog once', t => {
  const f = codexSetup(t), logs: string[] = [];
  const main = () => f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, before = main();
  const live = { codex: [{ id: 'gpt-new', label: 'New', efforts: [], defaultEffort: null }], claude: [] } as unknown as ModelCatalogJson;
  const deps = { store: f.store, home: f.home, models: { list: () => live }, now: () => 1, log: (l: string) => logs.push(l) };
  assert.equal(refreshCatalogOnce(deps), true);
  assert.ok(JSON.parse(readFileSync(f.inputs.configPath, 'utf8')).agents.codex.accounts.main.models.some((m: { id: string }) => m.id === 'gpt-new'));
  assert.equal(main(), before);
  assert.deepEqual(logs, ['agents: catalog picked up new models']);
  assert.equal(refreshCatalogOnce(deps), false);
});

test('timed refresh only logs when reading the lists fails', t => {
  const f = codexSetup(t), logs: string[] = [], before = readFileSync(f.inputs.configPath, 'utf8');
  assert.equal(refreshCatalogOnce({ store: f.store, home: f.home, models: { list: () => { throw new TypeError('x'); } }, now: () => 1, log: l => logs.push(l) }), false);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), before);
  assert.deepEqual(logs, ['agents: catalog refresh failed cause=TypeError']);
});
