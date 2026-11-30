import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Catalog } from '../src/agents/types.ts';
import { displayCatalog } from '../src/agents/page.ts';
import { refreshCatalogModels } from '../src/agents/model-refresh.ts';
import { parseCredits, parseWorkBuddyConfig, promotionActive, resetWorkBuddyMemo, workBuddyCatalog, workBuddyLabel, type WorkBuddyCatalog } from '../src/free/workbuddy.ts';

// WorkBuddy 下拉里的模型和倍率，取自它应用缓存的产品配置（下面是 11-20 那份裁出来的样子）。
const sample = {
  agents: [{ name: 'general-purpose', models: [] }, { name: 'cli', models: ['fast-model', 'hy4flash-free', 'deepseek-v4.1-flash', 'glm-5.3', 'glm-5.2', 'space-bunny', 'glm-5.3'] }],
  models: [
    { id: 'fast-model', name: '快速', credits: 'x0.15' }, { id: 'hy4flash-free', name: 'Hy4 flash', credits: 'x0.00' },
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', credits: 'x0.11' }, { id: 'glm-5.3', name: 'GLM-5.3', credits: 'x0.69' },
    { id: 'glm-5.2', name: 'GLM-5.2', credits: 'x0.79 credits' }, { id: 'space-bunny', name: 'Space-Bunny', credits: 'x0.08' },
  ],
  modelTiers: [{ enabled: true, badge: { label: '订阅优先' }, modelIds: ['glm-5.3'] }, { enabled: false, badge: { label: '停了' }, modelIds: ['glm-5.2'] }],
  modelPromotions: [
    { enabled: true, id: 'night', priority: 100, badge: { label: '夜间折扣' }, discount: { discountedCredits: '0.50x', factor: 0.5 }, modelIds: ['glm-5.2'],
      schedule: { daily: [{ start: '23:00', end: '7:50' }], timezone: 'Asia/Shanghai' } },
    { enabled: true, id: 'day', priority: 50, badge: { label: '夜间折扣' }, modelIds: ['glm-5.2'], schedule: { daily: [{ start: '7:50', end: '23:00' }], timezone: 'Asia/Shanghai' } },
    { enabled: true, id: 'ds', priority: 50, badge: { label: '夜间折扣' }, modelIds: ['deepseek-v4.1-flash'], schedule: { daily: [{ start: '0:00', end: '23:59' }], timezone: 'Asia/Shanghai' } },
    { enabled: true, id: 'bunny', priority: 100, badge: { label: '限时折扣' }, discount: { factor: 0.5 }, modelIds: ['space-bunny'],
      schedule: { validFrom: '2026-10-02T00:00:00+08:00', validUntil: '2026-10-08T00:00:00+08:00' } },
    { enabled: true, id: 'free', priority: 200, badge: { label: '限时免费' }, discount: { discountedCredits: '0x', factor: 0 }, modelIds: ['hy4flash-free'],
      schedule: { validFrom: '2026-11-16T00:00:00+08:00', validUntil: '2026-12-01T00:00:00+08:00' } },
  ],
};
const at = (iso: string) => Date.parse(iso);
const noon = at('2026-11-23T12:00:00+08:00'), night = at('2026-11-23T23:30:00+08:00'), dawn = at('2026-11-24T07:49:00+08:00');

test('credits strings parse; others are not guessed', () => {
  assert.deepEqual(['x0.69', 'x1.33 credits', '0.50x', '0x', ' x2.00 credits ', '', 'free', null, undefined].map(parseCredits), [0.69, 1.33, 0.5, 0, 2, null, null, null, null]);
});

test('promotion windows: dates, daily spans across midnight, all day', () => {
  const nightly = { daily: [{ start: '23:00', end: '7:50' }], timezone: 'Asia/Shanghai' };
  assert.deepEqual([noon, night, dawn, at('2026-11-24T07:50:00+08:00')].map(t => promotionActive(nightly, t)), [false, true, true, false]);
  assert.equal(promotionActive({ daily: [{ start: '0:00', end: '23:59' }] }, at('2026-11-23T23:59:30+08:00')), true);
  const trial = { validFrom: '2026-11-16T00:00:00+08:00', validUntil: '2026-12-01T00:00:00+08:00' };
  assert.deepEqual([at('2026-11-15T23:59:00+08:00'), noon, at('2026-12-01T00:00:00+08:00')].map(t => promotionActive(trial, t)), [false, true, false]);
  assert.equal(promotionActive({ validFrom: 'not a date' }, noon), false);
  assert.equal(promotionActive({ daily: [{ start: 'x', end: '7:00' }] }, noon), false);
});

test('the dropdown in cli order with credits, tiers and live promotions', () => {
  const day = parseWorkBuddyConfig(sample, noon)!;
  assert.deepEqual(day.map(m => [m.id, m.credits, m.badges.join('/')]), [
    ['fast-model', 0.15, ''], ['hy4flash-free', 0, '限时免费'], ['deepseek-v4.1-flash', 0.11, '夜间折扣'],
    ['glm-5.3', 0.69, '订阅优先'], ['glm-5.2', 0.79, '夜间折扣'], ['space-bunny', 0.08, ''],
  ]);
  const late = parseWorkBuddyConfig(sample, night)!;
  assert.deepEqual(late.find(m => m.id === 'glm-5.2'), { id: 'glm-5.2', name: 'GLM-5.2', credits: 0.5, badges: ['夜间折扣'] });
  assert.equal(parseWorkBuddyConfig(sample, at('2026-10-03T12:00:00+08:00'))!.find(m => m.id === 'space-bunny')!.credits, 0.04);
  assert.equal(parseWorkBuddyConfig({ agents: [{ name: 'cli', models: [] }] }, noon), undefined);
  assert.equal(parseWorkBuddyConfig([], noon), undefined);
  assert.deepEqual(parseWorkBuddyConfig({ agents: [{ name: 'cli', models: ['ghost'] }] }, noon), [{ id: 'ghost', name: 'ghost', credits: null, badges: [] }]);
});

test('labels say the multiplier and, for data over a day old, its time', () => {
  const m = { id: 'glm-5.3', name: 'GLM-5.3', credits: 0.69, badges: ['订阅优先'] };
  assert.equal(workBuddyLabel(m, noon - 3_600_000, noon), 'GLM-5.3 · 0.69 倍 · 订阅优先');
  assert.match(workBuddyLabel(m, at('2026-11-20T14:27:00+08:00'), noon), /^GLM-5\.3 · 0\.69 倍 · 订阅优先 · 截至 11-20 \d\d:27$/);
  assert.equal(workBuddyLabel({ ...m, credits: null, badges: [] }, noon, noon), 'GLM-5.3 · 倍率待同步');
});

function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-wb-'));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); resetWorkBuddyMemo(); });
  return dir;
}
const put = (path: string, body: string, when: number) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, body); utimesSync(path, when / 1000, when / 1000); };

test('reads the newest usable cache of each app, spill folder included', t => {
  const dir = home(t), cn = join(dir, '.workbuddy', 'cache'), ai = join(dir, '.workbuddy-ai', 'cache');
  put(join(cn, 'acc-product-config-v3.json'), JSON.stringify(sample), noon - 9e6);
  put(join(cn, 'acc-product-config-v3-1-old.json'), JSON.stringify({ ...sample, agents: [{ name: 'cli', models: ['glm-5.2'] }] }), noon - 8e6);
  put(join(cn, 'conversation-product-spill', 'acc-product-config-v3-x.json'), JSON.stringify({ ...sample, agents: [{ name: 'cli', models: ['glm-5.3'] }] }), noon - 5e6);
  put(join(cn, 'acc-product-config-v3-2-broken.json'), '{', noon - 1e6);
  put(join(cn, 'acc-product-config-v3-3-anon.json'), JSON.stringify({ agents: [{ name: 'cli', models: [] }] }), noon - 2e6);
  put(join(cn, 'other.json'), JSON.stringify(sample), noon);
  const got = workBuddyCatalog('workbuddy-cn', { home: dir, now: noon })!;
  assert.deepEqual([got.models.map(m => m.id), got.at], [['glm-5.3'], noon - 5e6]);
  assert.equal(workBuddyCatalog('workbuddy', { home: dir, now: noon }), undefined);
  put(join(ai, 'acc-product-config-v3.json'), JSON.stringify(sample), noon);
  assert.equal(workBuddyCatalog('workbuddy', { home: dir, now: noon })!.models.length, 6);
});

const catalog = (): Catalog => ({
  workbuddy: { label: 'WorkBuddy', runner: 'aiw', template: 'agent-use', accounts: {
    'workbuddy-cn': { label: 'workbuddy-cn', cost: 'metered', private: false, freeOnly: true, run: { provider: 'workbuddy-cn' },
      models: [{ id: 'hy4-preview', label: 'hy4-preview', maker: 'tencent', allowDefaultEffort: true }, { id: 'glm-5.3', label: 'glm-5.3' }] },
    workbuddy: { label: 'WorkBuddy 国际版', cost: 'metered', private: false, freeOnly: true, run: { provider: 'workbuddy' },
      models: [{ id: 'deepseek-v4.1-flash', label: 'deepseek-v4.1-flash' }] },
  } },
  pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: { deepseek: { label: 'DeepSeek', cost: 'metered', private: false, models: [{ id: 'deepseek/flash', label: 'deepseek/flash' }] } } },
} as unknown as Catalog);
const fake = (p: string): WorkBuddyCatalog | undefined => p === 'workbuddy-cn' ? { models: parseWorkBuddyConfig(sample, noon)!, at: noon - 60_000 } : undefined;

test('the catalog takes every dropdown model of a WorkBuddy account; others untouched', () => {
  const before = catalog(), next = refreshCatalogModels(before, { claude: [], codex: [] }, [], fake);
  const cn = next.workbuddy!.accounts['workbuddy-cn']!;
  // 按下拉的顺序；下拉里已没有的（hy4-preview）排在最后，照旧可选。
  assert.deepEqual(cn.models.map(m => [m.id, m.label]), [['fast-model', '快速'], ['hy4flash-free', 'Hy4 flash'], ['deepseek-v4.1-flash', 'DeepSeek-V4.1-Flash'],
    ['glm-5.3', 'GLM-5.3'], ['glm-5.2', 'GLM-5.2'], ['space-bunny', 'Space-Bunny'], ['hy4-preview', 'hy4-preview']]);
  // 存的是稳定名称，不存倍率；手填的 maker/allowDefaultEffort 留着。
  assert.equal(cn.models.at(-1)!.allowDefaultEffort, true);
  assert.deepEqual(next.workbuddy!.accounts.workbuddy, before.workbuddy!.accounts.workbuddy);
  assert.deepEqual(next.pi, before.pi);
  assert.deepEqual(refreshCatalogModels(next, { claude: [], codex: [] }, [], fake), next);
});

test('the pickers show multipliers and badges; gone or unread models say so', () => {
  const cat = refreshCatalogModels(catalog(), { claude: [], codex: [] }, [], fake);
  const shown = displayCatalog(cat, fake, noon);
  assert.deepEqual(shown.workbuddy!.accounts['workbuddy-cn']!.models.map(m => m.label), ['快速 · 0.15 倍', 'Hy4 flash · 0 倍 · 限时免费',
    'DeepSeek-V4.1-Flash · 0.11 倍 · 夜间折扣', 'GLM-5.3 · 0.69 倍 · 订阅优先', 'GLM-5.2 · 0.79 倍 · 夜间折扣', 'Space-Bunny · 0.08 倍', 'hy4-preview · WorkBuddy 下拉里已没有']);
  assert.deepEqual(shown.workbuddy!.accounts.workbuddy!.models.map(m => m.label), ['deepseek-v4.1-flash · 倍率待同步']);
  assert.equal(shown.pi!.accounts.deepseek!.models[0]!.label, 'deepseek/flash');
  // 显示叠加不改目录本身。
  assert.equal(cat.workbuddy!.accounts['workbuddy-cn']!.models[3]!.label, 'GLM-5.3');
});

test('same-named models keep their id in the name, so a chosen one is still told apart', () => {
  const twins = { agents: [{ name: 'cli', models: ['hy4flash-free', 'hy4flash', 'hy4std'] }],
    models: [{ id: 'hy4flash-free', name: 'Hy4 flash', credits: 'x0.00' }, { id: 'hy4flash', name: 'Hy4 flash', credits: 'x0.03' }, { id: 'hy4std', name: 'Hy4', credits: 'x0.29' }] };
  assert.deepEqual(parseWorkBuddyConfig(twins, noon)!.map(m => m.name), ['Hy4 flash（hy4flash-free）', 'Hy4 flash（hy4flash）', 'Hy4']);
});

test('a dropdown that reorders moves the catalog with it; gone ones stay last', () => {
  const cat = { wb: { label: 'W', runner: 'aiw', accounts: { cn: { label: 'cn', cost: 'metered', private: false, run: { provider: 'workbuddy-cn' },
    models: [{ id: 'b', label: 'B' }, { id: 'gone', label: 'Gone' }] } } } } as unknown as Catalog;
  const next = refreshCatalogModels(cat, { claude: [], codex: [] }, [], () => ({ at: 1, models: [{ id: 'a', name: 'A', credits: 1, badges: [] }, { id: 'b', name: 'B', credits: 1, badges: [] }] }));
  assert.deepEqual(next.wb!.accounts.cn!.models.map(m => m.id), ['a', 'b', 'gone']);
});

test('a newer unusable cache does not make the usable one be read again', t => {
  const dir = home(t), cn = join(dir, '.workbuddy', 'cache');
  put(join(cn, 'acc-product-config-v3-old.json'), JSON.stringify(sample), noon - 9e6);
  put(join(cn, 'acc-product-config-v3-anon.json'), JSON.stringify({ agents: [{ name: 'cli', models: [] }] }), noon - 1e6);
  put(join(cn, 'acc-product-config-v3-bad.json'), '{', noon);
  const first = workBuddyCatalog('workbuddy-cn', { home: dir, now: noon })!;
  // 改坏原文件内容但不动修改时间：读的是记住的那份，说明没有重读。
  writeFileSync(join(cn, 'acc-product-config-v3-old.json'), '{'); utimesSync(join(cn, 'acc-product-config-v3-old.json'), (noon - 9e6) / 1000, (noon - 9e6) / 1000);
  assert.deepEqual(workBuddyCatalog('workbuddy-cn', { home: dir, now: noon }), first);
  // 文件被换掉（修改时间变了）就重读。
  utimesSync(join(cn, 'acc-product-config-v3-old.json'), (noon - 8e6) / 1000, (noon - 8e6) / 1000);
  assert.equal(workBuddyCatalog('workbuddy-cn', { home: dir, now: noon }), undefined);
});
