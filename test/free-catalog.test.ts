import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSourceModels } from '../src/free/catalog.ts';
import { pinKeyModels, setSeatModel, applySeatModelRows, withSeatModels } from '../src/seats/models.ts';
import type { SeatTable } from '../src/config/index.ts';

test('官方菜单包含推荐模型集，隐藏实验模型不出现，倍率和限免保留', () => {
  const item = (id: string, extra = {}) => ({ model_name: id, description: id, visible: true, billing_effective_multiplier: 0.25, ...extra });
  const result = parseSourceModels({ data: { categories: [{ default_model: 'raccoon-current', models: [
    item('raccoon-current', { visible: false, billing_effective_multiplier: 1 }),
    item('hidden', { visible: false }), item('deepseek'), item('flash', { billing_effective_multiplier: 0, billing_status: 'limited_free', billing_status_note: '限免到11月30日' }),
    item('glm', { billing_effective_multiplier: 0.2 }), item('missing', { billing_effective_multiplier: undefined }),
  ] }] } });
  assert.deepEqual(result, [
    { id: 'raccoon-current', label: 'raccoon-current · 1 倍' }, { id: 'deepseek', label: 'deepseek · 0.25 倍' },
    { id: 'flash', label: 'flash · 限免中（限免到11月30日）' }, { id: 'glm', label: 'glm · 0.2 倍' }, { id: 'missing', label: 'missing · 倍率待同步' },
  ]);
  assert.deepEqual(parseSourceModels({ data: { categories: 'bad' } }), []);
});

test('朋友小浣熊菜单能切换所有内置模型，重启保留，不出现 Claude 模型', async () => {
  const make = () => ({ friend: { adapter: 'claude', account: 'main', model: 'sn-deepseek-v4-1-flash-1017', label: '小浣熊' } }) as unknown as SeatTable;
  const seats = make(); pinKeyModels(seats, { main: { kind: 'api', free: 'xhz' } });
  const catalog = withSeatModels({ claude: [], codex: [] }, seats);
  assert.equal(catalog.seats!.friend!.length, 6);
  const rows: { name: string; model: string; effort: string | null; label: string | null }[] = [];
  for (const model of seats.friend!.models!) {
    await setSeatModel('friend', model.id, '', { seats, catalog, store: { setSeatModel: (name, model, effort, label) => { rows.splice(0, rows.length, { name, model, effort, label }); } }, now: 1, by: 'app' });
    const next = make(); pinKeyModels(next, { main: { kind: 'api', free: 'xhz' } });
    applySeatModelRows(next, rows);
    assert.equal(next.friend!.model, model.id);
  }
  await assert.rejects(setSeatModel('friend', 'claude-opus-5-5', '', { seats, catalog, store: {} as never, now: 1, by: 'app' }), { code: 'model' });
});

test('目录刷新使用账号官方接口，网络失败撤下旧倍率，缓存不含凭据', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { refreshSourceModels, sourceModels } = await import('../src/free/catalog.ts');
  const { FREE_SOURCES } = await import('../src/free/sources.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-catalog-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const auth = FREE_SOURCES.xhz.authFile(home); mkdirSync(join(auth, '..'), { recursive: true });
  writeFileSync(auth, JSON.stringify({ access_token: 'fake-catalog-secret' }));
  await refreshSourceModels({ home, now: 1, fetch: (async (url, init) => {
    assert.equal(url, `${FREE_SOURCES.xhz.upstream}/model_catalog`);
    assert.equal((init!.headers as Record<string, string>).authorization, 'Bearer fake-catalog-secret');
    return Response.json({ data: { categories: [{ default_model: 'raccoon-current', models: [
      { model_name: 'raccoon-current', description: 'Raccoon-Work', visible: false, billing_effective_multiplier: 1 },
      { model_name: 'sn-sensenova-6-8-flash', description: 'Flash', visible: true, billing_effective_multiplier: 0, billing_status: 'limited_free' },
    ] }] } });
  }) as typeof fetch });
  assert.equal(sourceModels()[1]!.label, 'Flash · 限免中');
  assert.ok(!readFileSync(join(home, '.cache/heya/xhz-models.json'), 'utf8').includes('secret'));
  await refreshSourceModels({ home, now: 300_002, fetch: (async () => { throw new Error('offline'); }) as typeof fetch });
  assert.ok(sourceModels().every(m => m.label.endsWith('倍率待同步')));
  assert.equal(sourceModels()[0]!.id, 'raccoon-current');
});
