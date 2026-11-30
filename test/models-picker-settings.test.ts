import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Catalog } from '../src/agents/types.ts';
import type { Reading } from '../src/computers/types.ts';
import { Store } from '../src/store/index.ts';
import { setPause } from '../src/team/policy.ts';
import { agentsPage } from '../src/agents/page.ts';
import { liveModels } from '../src/models/runtime.ts';
import { taskOptions } from '../src/models/cells.ts';
import { bindingOffers, localBindings, resolveSelection } from '../src/models/bindings.ts';
import { modelLabel } from '../src/models/label.ts';
import { EXACT_FEATURE } from '../src/models/types.ts';
import { readCodexContextWindows, useCodexContextSource } from '../src/models/context-window.ts';
import { undoMeteredSwitch } from '../src/models/task-local.ts';
import type { ComputerStatus } from '../src/computers/types.ts';

// 会话里换模型、新建任务的模型选择器和「设置 → AI → Agent」同一份来源、同一套名字。
const reading = (computer: string): Reading => ({ receivedAt: 1000, status: { computer, name: computer, boot: 'boot', protocol: 1,
  features: [EXACT_FEATURE], offerRev: 'one', cores: 8, cpuIdle: .9, memTotalMiB: 32000, memFreeMiB: 20000, memPressure: 1, userActive: false, onBattery: false,
  capacity: 1000, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [{ kind: 'codex', ready: true }, { kind: 'claude', ready: true }], owns: [], repos: [] } });

// Like the home Mac's config: Codex's labels written as raw ids, and tools that only take handed jobs.
const agents: Catalog = {
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    main: { label: 'Claude', private: true, cost: 'subscription', models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium'] }] },
    deepseek: { label: 'DeepSeek', private: true, cost: 'metered', models: [{ id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', maker: 'deepseek' }] },
  } },
  codex: { label: 'Codex', runner: 'codex', accounts: { chatgpt: { label: 'ChatGPT', private: true, cost: 'subscription',
    models: [{ id: 'gpt-6-astra', label: 'gpt-6-astra', maker: 'openai', efforts: ['low', 'high'] }, { id: 'gpt-6.1-sol', label: 'gpt-6.1-sol', maker: 'openai', efforts: ['high'] }] } } },
  pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: { deepseek: { label: 'DeepSeek', private: false, cost: 'metered',
    models: [{ id: 'deepseek/deepseek-flash', label: 'deepseek/deepseek-flash', maker: 'deepseek' }] } } },
  workbuddy: { label: 'WorkBuddy', runner: 'aiw', template: 'workbuddy', accounts: { 'workbuddy-cn': { label: 'WorkBuddy', private: false, cost: 'free',
    models: [{ id: 'hy4-preview', label: 'Hy4 Preview', maker: 'tencent' }] } } },
  opencode: { label: 'OpenCode', runner: 'aiw', template: 'opencode', accounts: { opencode: { label: 'OpenCode', private: false, cost: 'free',
    models: [{ id: '@default', label: '工具默认' }] } } },
} as Catalog;

function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-picker-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(dir, 'in'), outbox: join(dir, 'out'), failSends: 0 },
    outbox: { retryBaseMs: 1000 }, agents }));
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  return { dir, store };
}
const table = (store: Store, dir: string, peers: Parameters<typeof taskOptions>[1] = []) => {
  const live = liveModels(store, dir);
  return taskOptions({ id: 'local', name: 'home', reading: reading('local'), offers: live.offers, shelf: live.shelf, sources: live.sources }, peers, { privateWork: false }, 1000);
};

test('名字：设置页和选择器同一个函数，配置写的是原始 id 时说成人话，写了正经名字照用', () => {
  assert.equal(modelLabel({ id: 'gpt-6-astra', label: 'gpt-6-astra' }), 'GPT-6-Astra');
  assert.equal(modelLabel({ id: 'gpt-6-astra', label: 'GPT-6-Astra' }), 'GPT-6-Astra');
  assert.equal(modelLabel({ id: 'gpt-6.1-sol', label: '' }), 'GPT-6.1-Sol');
  assert.equal(modelLabel({ id: 'opus', label: 'opus' }), 'Opus');
  assert.equal(modelLabel({ id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' }), 'GPT-6.1 Terra');
  assert.equal(modelLabel({ id: 'hy4-preview', label: 'hy4-preview' }), 'hy4-preview');
});

test('设置页 Agent 段和选择器给同一个模型同一个名字', t => {
  const { dir, store } = home(t);
  const page = agentsPage(store, agents, []);
  const settings = page.agents.find(a => a.id === 'codex')!.accounts[0]!.models.map(m => m.label);
  assert.deepEqual(settings, ['GPT-6-Astra', 'GPT-6.1-Sol']);
  const options = table(store, dir);
  assert.equal(options.models.find(m => m.choice === 'openai/gpt-6-astra')!.label, 'GPT-6-Astra');
  assert.equal(options.models.find(m => m.choice === 'openai/gpt-6.1-sol')!.label, 'GPT-6.1-Sol');
});

test('小写和大写的同一个模型合成一行，两台都能选，另一台按自己的写法落座', () => {
  const lower = agents.codex!;
  const upper = { codex: { ...lower, accounts: { plus: { ...lower.accounts.chatgpt!, models: [{ id: 'GPT-6-Astra', label: 'GPT-6-Astra', maker: 'openai', efforts: ['low', 'high'] }] } } } } as Catalog;
  const here = localBindings({ codex: lower }, { available: () => true }), there = localBindings(upper, { available: () => true });
  const options = taskOptions({ id: 'local', name: 'home', reading: reading('local'), offers: bindingOffers(here, { codex: lower }) },
    [{ id: 'B', name: 'office', reading: reading('B'), offers: bindingOffers(there, upper) }], { privateWork: false }, 1000);
  const astra = options.models.filter(m => m.label.toLowerCase() === 'gpt-6-astra');
  assert.equal(astra.length, 1);
  assert.equal(astra[0]!.label, 'GPT-6-Astra');
  assert.deepEqual(options.cells.filter(c => c.choice === astra[0]!.choice && c.effort === 'high').map(c => [c.computer, c.state]), [['local', 'ready'], ['B', 'ready']]);
  // The table's selection is this computer's spelling; the other one still binds it to its own account.
  const sent = { model: astra[0]!.selection, effort: 'high' as const };
  const bound = resolveSelection(there, sent);
  assert.ok('binding' in bound);
  assert.equal(bound.binding.pick.model, 'GPT-6-Astra');
});

test('设置里暂停的账号不在可选里：那一行灰掉写「暂停了」，开单也落不了座', t => {
  const { dir, store } = home(t);
  setPause(store, 'account:codex/chatgpt', true, 1000);
  const options = table(store, dir);
  const astra = options.cells.filter(c => c.choice === 'openai/gpt-6-astra');
  assert.ok(astra.length > 0);
  assert.ok(astra.every(c => c.state === 'blocked' && c.why === 'paused'), JSON.stringify(astra));
  assert.ok(!options.cells.some(c => c.choice.startsWith('openai/') && c.state !== 'blocked'));
  const live = liveModels(store, dir);
  assert.deepEqual(resolveSelection(live.bindings, { model: { ns: 'openai', id: 'gpt-6-astra' }, effort: 'high' }), { refuse: 'model-missing' });
  // Paused at one tier only: that tier says so, the other stays ready.
  setPause(store, 'account:codex/chatgpt', false, 1001);
  setPause(store, 'model:codex/chatgpt:gpt-6-astra@low', true, 1002);
  const tiers = table(store, dir).cells.filter(c => c.choice === 'openai/gpt-6-astra' && c.computer === 'local');
  assert.deepEqual(tiers.map(c => [c.effort, c.state, c.state === 'blocked' ? c.why : '']).sort(), [['high', 'ready', ''], ['low', 'blocked', 'paused']]);
});

test('只接派活的工具也列出来但灰掉，写明只在哪个工具里；已有 Claude Code 路子的不再多列', t => {
  const { dir, store } = home(t);
  const options = table(store, dir);
  const hy4 = options.models.find(m => m.label === 'Hy4 Preview')!;
  assert.ok(hy4, JSON.stringify(options.models.map(m => m.label)));
  assert.deepEqual(options.cells.filter(c => c.choice === hy4.choice && c.computer === 'local'),
    [{ choice: hy4.choice, effort: null, computer: 'local', state: 'blocked', why: 'cannot-lead', tool: 'WorkBuddy' }]);
  // OpenCode's only model is the tool's own default: said with the tool's name.
  const zen = options.models.find(m => m.label === 'OpenCode · 工具默认');
  assert.ok(zen);
  assert.equal((options.cells.find(c => c.choice === zen.choice) as { why?: string }).why, 'cannot-lead');
  // pi's DeepSeek is the one Claude Code already runs: one row, its own tiers, no greyed copy.
  const deepseek = options.models.filter(m => m.label.startsWith('DeepSeek'));
  assert.equal(deepseek.length, 1);
  assert.ok(options.cells.filter(c => c.choice === deepseek[0]!.choice).every(c => c.state !== 'blocked'));
  // No model shows twice, by key or by name.
  assert.equal(new Set(options.models.map(m => m.choice)).size, options.models.length);
  assert.equal(new Set(options.models.map(m => m.label.toLowerCase())).size, options.models.length);
  // A greyed one never travels: the offers other computers read are unchanged.
  assert.ok(!liveModels(store, dir).offers.some(o => o.selection.model.id === 'hy4-preview'));
});

test('本机只在派活工具里有、另一台能跑的模型：一行，本机格子写只在哪个工具里', t => {
  const { dir, store } = home(t);
  const peer = { selection: { model: { ns: 'tencent', id: 'HY4-Preview' }, effort: null }, label: 'Hy4 Preview', maker: 'tencent', billing: 'subscription' as const, local: false };
  const options = table(store, dir, [{ id: 'B', name: 'office', reading: reading('B'), offers: [peer] }]);
  const rows = options.models.filter(m => m.label === 'Hy4 Preview');
  assert.equal(rows.length, 1);
  const cells = options.cells.filter(c => c.choice === rows[0]!.choice);
  assert.deepEqual(cells.map(c => [c.computer, c.state, c.state === 'blocked' ? c.why : '']), [['local', 'blocked', 'cannot-lead'], ['B', 'ready', '']]);
});

test('contextWindow：Codex 自己的模型表说了才给，别的给 null，不编；另一台报来的也用上', t => {
  const { dir, store } = home(t);
  assert.equal(table(store, dir).models.find(m => m.choice === 'openai/gpt-6-astra')!.contextWindow, null);
  // A fake Codex directory, never the owner's: its models_cache.json as Codex writes it.
  const codex = mkdtempSync(join(tmpdir(), 'heya-codex-'));
  t.after(() => { useCodexContextSource(undefined); rmSync(codex, { recursive: true, force: true }); });
  writeFileSync(join(codex, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6-astra', context_window: 272000 }, { slug: 'gpt-6.1-sol', context_window: 'big' }] }));
  const seen: string[] = [];
  useCodexContextSource(home => { seen.push(home); return readCodexContextWindows(codex); });
  const options = table(store, dir, [{ id: 'B', name: 'office', reading: reading('B'),
    offers: [{ selection: { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }, label: 'Opus 5.5', maker: 'anthropic', billing: 'subscription', local: false, contextWindow: 200000 }] }]);
  const size = (choice: string) => options.models.find(m => m.choice === choice)!.contextWindow;
  assert.equal(size('openai/gpt-6-astra'), 272000);
  assert.equal(size('openai/gpt-6.1-sol'), null);
  assert.equal(size('anthropic/claude-opus-5-5'), 200000);
  assert.equal(size('tencent/hy4-preview'), null);
  assert.ok(seen.length > 0);
});

test('没登录的 Codex 暂停了也不进菜单；派活工具没有登录这一说，照列', t => {
  const { dir, store } = home(t);
  setPause(store, 'agent:codex', true, 1000);
  const signedOut = { ...reading('local').status, agents: [{ kind: 'claude', ready: true }] } as ComputerStatus;
  const shelf = liveModels(store, dir, signedOut).shelf;
  assert.ok(!shelf.some(row => row.selection.model.ns === 'openai'), JSON.stringify(shelf));
  assert.ok(shelf.some(row => row.selection.model.id === 'hy4-preview' && row.why === 'cannot-lead'));
  // Signed in, the paused Codex is listed greyed.
  assert.ok(liveModels(store, dir, reading('local').status).shelf.some(row => row.selection.model.ns === 'openai' && row.why === 'paused'));
});

test('同一模型第一条账号读不到上下文大小，后面的账号说了就用；多个 Codex 登录各读自己的目录', () => {
  const catalog = { codex: { label: 'Codex', runner: 'codex', accounts: {
    relay: { label: 'Relay', private: false, cost: 'free', credential: 'relay', models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra', maker: 'openai' }] },
    one: { label: 'One', private: true, cost: 'subscription', credential: 'one', models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra', maker: 'openai' }] },
  } } } as unknown as Catalog;
  const bindings = localBindings(catalog, { accounts: {}, available: () => true });
  assert.equal(bindings.length, 2);
  const sizes = new Map([['relay', null], ['one', 272000]]);
  const offers = bindingOffers(bindings, catalog, b => sizes.get(b.pick.account) ?? null);
  assert.deepEqual(offers.map(o => o.contextWindow), [272000]);
});

test('contextWindow：每个 Codex 登录读自己 CODEX_HOME 里的表', t => {
  const { dir, store } = home(t);
  const one = mkdtempSync(join(tmpdir(), 'heya-codex-one-')), two = mkdtempSync(join(tmpdir(), 'heya-codex-two-'));
  t.after(() => { useCodexContextSource(undefined); rmSync(one, { recursive: true, force: true }); rmSync(two, { recursive: true, force: true }); });
  writeFileSync(join(one, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6-astra', context_window: 111000 }] }));
  writeFileSync(join(two, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', context_window: 222000 }] }));
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  config.accounts = { one: { kind: 'chatgpt', label: 'One', home: one }, two: { kind: 'chatgpt', label: 'Two', home: two } };
  config.agents.codex.accounts = {
    one: { label: 'One', private: true, cost: 'subscription', credential: 'one', models: [{ id: 'gpt-6-astra', label: 'gpt-6-astra', maker: 'openai', efforts: ['high'] }] },
    two: { label: 'Two', private: true, cost: 'subscription', credential: 'two', models: [{ id: 'gpt-6.1-sol', label: 'gpt-6.1-sol', maker: 'openai', efforts: ['high'] }] },
  };
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  const seen = new Set<string>();
  useCodexContextSource(codexHome => { seen.add(codexHome); return readCodexContextWindows(codexHome); });
  const offers = liveModels(store, dir).offers.filter(o => o.selection.model.ns === 'openai');
  assert.deepEqual(offers.map(o => [o.selection.model.id, o.contextWindow]).sort(), [['gpt-6-astra', 111000], ['gpt-6.1-sol', 222000]]);
  assert.deepEqual([...seen].sort(), [realpathSync(one), realpathSync(two)].sort());
});

test('id 改小写前记下的按量切换，拒收时照样撤回', t => {
  const { store } = home(t);
  store.metadata('task-metered:7', true);
  store.metadata('task-metered-switch:7', { switches: [{ selection: JSON.stringify(['openai', 'GPT-6-Astra', 'high']), was: false }] });
  undoMeteredSwitch(store, 7, { model: { ns: 'openai', id: 'gpt-6-astra' }, effort: 'high' });
  assert.equal(store.prepare('SELECT value FROM metadata WHERE key=?').get('task-metered:7'), undefined);
});

test('sources：每行写这台能主导的供应商和收费，名字和设置页同一套，先挑的在前；派活、暂停的不列，另一台的不写', t => {
  const { dir, store } = home(t);
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  // One model on two routes: the Claude subscription and a metered DeepSeek-hosted key.
  config.agents['claude-code'].accounts.deepseek.models.push({ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium'] });
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  const settings = agentsPage(store, config.agents, []).labels;
  const options = table(store, dir, [{ id: 'B', name: 'office', reading: reading('B'),
    offers: [{ selection: { model: { ns: 'moonshot', id: 'kimi-k3' }, effort: null }, label: 'Kimi K3', maker: 'moonshot', billing: 'free', local: false }] }]);
  const sources = (choice: string) => options.models.find(m => m.choice === choice)!.sources;
  assert.deepEqual(sources('anthropic/claude-opus-5-5'), [
    { label: settings['claude-code/main'], billing: 'subscription' }, { label: settings['claude-code/deepseek'], billing: 'metered' }]);
  assert.equal(settings['claude-code/main'], 'Claude Code · Claude');
  assert.ok(!sources('anthropic/claude-opus-5-5')!.some(s => /opus/i.test(s.label)), '不带模型名');
  assert.deepEqual(sources('openai/gpt-6-astra'), [{ label: settings['codex/chatgpt'], billing: 'subscription' }]);
  assert.equal(sources('tencent/hy4-preview'), undefined);
  assert.equal(sources('moonshot/kimi-k3'), undefined);
  setPause(store, 'account:claude-code/deepseek', true, 1000);
  assert.deepEqual(table(store, dir).models.find(m => m.choice === 'anthropic/claude-opus-5-5')!.sources, [{ label: settings['claude-code/main'], billing: 'subscription' }]);
});
