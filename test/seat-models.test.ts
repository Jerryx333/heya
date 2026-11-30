import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatKeyText } from '../src/seats/aiw.ts';
import { CLAUDE_MODELS, claudeModelOption, codexModels, ModelCatalog, newestClaude } from '../src/seats/models.ts';
import { parseConfig } from '../src/config/index.ts';
import { starterConfig } from '../src/setup/init.ts';

const CODEX = JSON.stringify({ models: [
  { slug: 'gpt-6-astra', display_name: 'GPT-6-Astra', visibility: 'list', priority: 2, default_reasoning_level: 'low', supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(effort => ({ effort, description: '' })) },
  { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', priority: 1, default_reasoning_level: 'low', supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(effort => ({ effort })) },
  { slug: 'gpt-daybreak-blue-latest', display_name: 'Daybreak Blue', visibility: 'hide', priority: 0, supported_reasoning_levels: [] },
  { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', priority: 4, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'max' }, { effort: 'minimal' }] },
  { slug: 'gpt-6-sol', display_name: 'GPT-6-Sol', visibility: 'list', priority: 3, supported_reasoning_levels: [{ effort: 'medium' }] },
  { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', priority: 13, supported_reasoning_levels: [{ effort: 'low' }] },
  { slug: '-rf', display_name: 'bad', visibility: 'list', priority: 0, supported_reasoning_levels: [] },
] });

test('codex models: the newest four it lists, by priority, with the tiers heya knows', () => {
  const models = codexModels(CODEX);
  assert.deepEqual(models.map(model => model.id), ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna']);
  assert.deepEqual(models[0], { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low' });
  assert.deepEqual(models[3]!.efforts, ['low', 'max']);
  assert.equal(models[2]!.defaultEffort, null);
  for (const text of ['', '{', '[]', '{"models":{}}']) assert.deepEqual(codexModels(text), []);
});

test('model catalog: Codex is read in the background, once a day, again ten minutes after a failure', async () => {
  let runs = 0, fail = true;
  const catalog = new ModelCatalog({ codex: async () => { runs++; if (fail) throw new Error('down'); return CODEX; } });
  assert.deepEqual(catalog.list(0), { claude: CLAUDE_MODELS, codex: [] });
  await new Promise(resolve => setImmediate(resolve));
  catalog.list(1000);
  assert.equal(runs, 1);
  fail = false;
  catalog.list(600_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 2);
  assert.equal(catalog.list(700_000).codex.length, 4);
  assert.equal(runs, 2);
  catalog.list(600_000 + 86_400_000);
  assert.equal(runs, 3);
  assert.deepEqual(new ModelCatalog().list(0).codex, []);
});

test('Claude models: named from the ID, the newest of each family, what Claude Code says read once a day', async () => {
  assert.equal(claudeModelOption('claude-fable-5-2')!.label, 'Fable 5.2');
  assert.equal(claudeModelOption('claude-opus-6')!.label, 'Opus 6');
  for (const id of ['claude-opus-4-20250514', 'claude-opus-5-5[1m]', 'gpt-6.1-sol', 'claude-mythos-5']) assert.equal(claudeModelOption(id), undefined);
  assert.deepEqual(newestClaude(CLAUDE_MODELS, ['claude-opus-6', 'claude-fable-5-1', 'claude-sonnet-5-10'].map(id => claudeModelOption(id)!)).map(m => m.label),
    ['Opus 6', 'Sonnet 5.10', 'Fable 5.2', 'Haiku 5.5']);
  const asked: string[] = []; let changed: string[] | undefined;
  const says: Record<string, string> = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-5', fable: 'claude-haiku-9', haiku: '' };
  const catalog = new ModelCatalog({ claude: async alias => { asked.push(alias); if (!says[alias]) throw new Error('no'); return says[alias]!; }, onClaude: models => { changed = models.map(m => m.id); } });
  assert.deepEqual(catalog.list(0).claude, CLAUDE_MODELS);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(asked, ['opus', 'sonnet', 'fable', 'haiku'], 'one at a time; a name answering another family is left out');
  assert.deepEqual(changed, ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5']);
  assert.deepEqual(catalog.list(1000).claude.map(m => m.label), ['Opus 5.6', 'Sonnet 5.5', 'Fable 5.2', 'Haiku 5.5']);
  assert.equal(asked.length, 4, 'not again the same day');
  says.opus = ''; says.sonnet = ''; says.fable = '';
  catalog.list(86_400_000);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(asked.length, 8);
  assert.equal(catalog.list(86_400_001).claude[0]!.id, 'claude-opus-5-6', 'a failed day keeps the newer model found before');
});

test('aiw key text: a seat key set, changed or removed, the rest keeps its layout', () => {
  const text = '{\n  "seats": {\n    "codex": {},\n    "qoder": {\n      "kind": "agent_use"\n    }\n  }\n}\n';
  const set = seatKeyText(text, 'codex', 'model', 'gpt-6-astra')!;
  assert.equal(set, text.replace('"codex": {}', '"codex": {"model": "gpt-6-astra"}'));
  const both = seatKeyText(set, 'codex', 'effort', 'max')!;
  assert.equal(both, text.replace('"codex": {}', '"codex": {"effort": "max", "model": "gpt-6-astra"}'));
  assert.equal(seatKeyText(both, 'codex', 'model', 'gpt-6-sol'), both.replace('gpt-6-astra', 'gpt-6-sol'));
  assert.equal(seatKeyText(both, 'codex', 'model', 'gpt-6-astra'), undefined);
  assert.equal(seatKeyText(text, 'qoder', 'model', 'q'), text.replace('"qoder": {\n      "kind"', '"qoder": {\n      "model": "q",\n      "kind"'));
});

test('config: a seat model\'s tiers must be known, unique, and hold its default', () => {
  const withModels = (models: unknown) => {
    const raw = starterConfig({ agent: 'claude', home: '/Users/friend' }) as Record<string, unknown>;
    delete raw.agents; delete raw.agentCatalogVersion;
    raw.seats = { lead: { adapter: 'claude', label: 'DeepSeek', model: 'a', private: true, cost: 'paid', models } };
    const agent = raw.agent as Record<string, unknown>; delete agent.kind; delete agent.account; agent.seat = 'lead';
    return () => parseConfig(raw);
  };
  assert.deepEqual(withModels([{ id: 'a', label: 'A', efforts: ['low', 'max'], defaultEffort: 'max' }, { id: 'b', label: 'B' }])().seats!.lead!.models,
    [{ id: 'a', label: 'A', efforts: ['low', 'max'], defaultEffort: 'max' }, { id: 'b', label: 'B' }]);
  for (const bad of [{ efforts: ['minimal'] }, { efforts: [] }, { efforts: ['low', 'low'] }, { efforts: ['low'], defaultEffort: 'max' }, { defaultEffort: 'low' }, { efforts: 'low' }])
    assert.throws(withModels([{ id: 'a', label: 'A', ...bad }]), /seats.models is invalid/, JSON.stringify(bad));
  // A synced seat's runner is told the model only (codex-sol 评审 #756).
  const synced = starterConfig({ agent: 'claude', home: '/Users/friend' }) as Record<string, unknown>;
  delete synced.agents; delete synced.agentCatalogVersion;
  synced.seats = { buddy: { adapter: 'aiw', label: 'Buddy', private: false, cost: 'free', models: [{ id: 'a', label: 'A', efforts: ['low'] }], modelSyncCommand: ['/bin/true'] } };
  assert.throws(() => parseConfig(synced), /modelSyncCommand takes no model tiers/);
});
