// Names on the 分工 page and the 供应商 list: 「Agent · 供应商 · 模型」, each part once,
// no raw model id where the account's label gives a name. The accounts are 老板's free ones as example-mac-a's config has them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountNames, pickLabel, rawModelId } from '../src/agents/pick-label.ts';
import { agentsPage } from '../src/agents/page.ts';
import { activeRoster } from '../src/agents/roster.ts';
import { activeSeats, pickSeat } from '../src/agents/compat.ts';
import { providerAccounts } from '../src/agents/provider-accounts.ts';
import { Store } from '../src/store/index.ts';

const agents = {
  'qwen-code': { label: 'Qwen Code', runner: 'aiw', accounts: {
    qwen: { label: 'Qwen Code · Qwen4 Max 预览', cost: 'free', private: false, models: [{ id: 'qmodel_latest', label: 'qmodel_latest' }] },
  } },
  pi: { label: 'pi', runner: 'aiw', accounts: {
    xhz: { label: '小浣熊 · SenseNova-6.8-Flash', cost: 'free', private: false, models: [
      { id: 'sn-sensenova-6-8-flash', label: 'SenseNova-6.8-Flash' }, { id: 'sn-glm-5-3', label: 'GLM-5-3' }, { id: 'sn-kimi-k3', label: 'Kimi-K3' },
      { id: 'xhz/sn-sensenova-6-8-flash', label: 'xhz/sn-sensenova-6-8-flash' }] },
  } },
  opencode: { label: 'OpenCode', runner: 'aiw', accounts: {
    opencode: { label: 'OpenCode Zen 免费模型', cost: 'free', private: false, models: [
      { id: 'deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash' }, { id: 'glm-5.3-flash-free', label: 'GLM 5.3 Flash' }] },
  } },
  workbuddy: { label: 'WorkBuddy', runner: 'aiw', accounts: {
    'workbuddy-cn': { label: 'workbuddy-cn', cost: 'free', private: false, models: [{ id: 'hy4-preview', label: 'Hy4 Preview（限免费时段）' }, { id: 'hy3', label: 'Hy3' }] },
  } },
  codex: { label: 'Codex', runner: 'codex', accounts: {
    sub: { label: 'ChatGPT 订阅', cost: 'subscription', private: false, models: [{ id: 'gpt-6-sol', label: 'GPT-6-Sol' }, { id: 'gpt-6-luna', label: 'GPT-6-Luna' }] },
    local: { label: 'Codex · sol 本机对照', cost: 'subscription', private: false, models: [{ id: 'gpt-6-sol', label: 'gpt-6-sol' }] },
  } },
};

function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-pick-label-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { store, config: { accounts: {}, agents } as never };
}

test('raw ids are told from names', () => {
  for (const id of ['qmodel_latest', 'xhz/sn-sensenova-6-8-flash', 'gpt-6.1-sol']) assert.ok(rawModelId(id), id);
  for (const name of ['GLM-5-3', 'Opus 5.5', 'Hy3', 'SenseNova-6.8-Flash', '工具默认']) assert.ok(!rawModelId(name), name);
});

test('the 分工 page names each pick 「Agent · 供应商 · 模型」, no part twice, no raw id', t => {
  const { store, config } = fixture(t);
  const labels = agentsPage(store, (config as { agents: never }).agents, [], undefined, {}).labels;
  assert.equal(labels['qwen-code/qwen:qmodel_latest'], 'Qwen Code · Qwen4 Max 预览');
  assert.equal(labels['pi/xhz:sn-sensenova-6-8-flash'], 'pi · 小浣熊 · SenseNova-6.8-Flash');
  assert.equal(labels['pi/xhz:sn-glm-5-3'], 'pi · 小浣熊 · GLM-5-3');
  assert.equal(labels['opencode/opencode:glm-5.3-flash-free'], 'OpenCode · OpenCode Zen 免费模型 · GLM 5.3 Flash');
  assert.equal(labels['workbuddy/workbuddy-cn:hy3'], 'WorkBuddy · workbuddy-cn · Hy3');
  assert.equal(labels['codex/sub:gpt-6-sol'], 'Codex · ChatGPT 订阅 · GPT-6-Sol');
  assert.equal(labels['qwen-code/qwen'], 'Qwen Code');
  assert.equal(labels['codex/local:gpt-6-sol'], 'Codex · sol 本机对照 · GPT-6-Sol', 'a raw id the catalog names elsewhere goes by that name');
  assert.equal(labels['pi/xhz'], 'pi · 小浣熊');
  for (const [key, label] of Object.entries(labels)) {
    const parts = label.split(' · ');
    assert.equal(new Set(parts.map(p => p.toLowerCase())).size, parts.length, `${key}: ${label}`);
    assert.ok(!label.includes('qmodel_latest'), label);
  }
});

test('seats and the pick name the same way (roster.ts reads pickLabel)', () => {
  assert.equal(pickLabel('Qwen Code', accountNames('Qwen Code', 'Qwen Code · Qwen4 Max 预览', ['qmodel_latest']), 'qmodel_latest'), 'Qwen Code · Qwen4 Max 预览');
  assert.equal(pickLabel('Codex', accountNames('Codex', '', ['GPT-6-Sol']), 'GPT-6-Sol'), 'Codex · GPT-6-Sol', 'an empty account label leaves no empty part');
  assert.equal(pickLabel('pi', accountNames('pi', '小浣熊 · SenseNova-6.8-Flash', ['SenseNova-6.8-Flash', 'GLM-5-3']), 'GLM-5-3'), 'pi · 小浣熊 · GLM-5-3');

  // Review: an account named only by its Agent and its one model leaves the Agent as provider, said once.
  assert.equal(pickLabel('Codex', accountNames('Codex', 'Codex · GPT-6-Sol', ['GPT-6-Sol']), 'GPT-6-Sol'), 'Codex · GPT-6-Sol');
  assert.equal(pickLabel('Codex', accountNames('Codex', 'Codex', ['GPT-6-Sol']), 'GPT-6-Sol'), 'Codex · GPT-6-Sol');
});

test('the seats the daemon runs (compat.ts pickSeat) are named as the 分工 page names them', t => {
  const { store, config } = fixture(t);
  const cat = (config as { agents: never }).agents;
  assert.equal(pickSeat(cat, { agent: 'qwen-code', account: 'qwen', model: 'qmodel_latest' } as never)?.label, 'Qwen Code · Qwen4 Max 预览');
  assert.equal(pickSeat(cat, { agent: 'codex', account: 'local', model: 'gpt-6-sol' } as never)?.label, 'Codex · sol 本机对照 · GPT-6-Sol');
  const page = agentsPage(store, cat, [], undefined, {}).labels;
  for (const [key, seat] of Object.entries(activeSeats(store, cat))) if (page[key]) assert.equal(seat.label, page[key], key);
});

test('the 供应商 list has the free sources as 号s, named as providers, their models by name', t => {
  const { store, config } = fixture(t);
  const roster = activeRoster(store, config);
  const list = providerAccounts(agents as never, {}, roster, () => 'idle');
  const free = list.filter(a => a.billing === 'free');
  assert.deepEqual(free.map(a => [a.id, a.label]), [
    ['qwen-code/qwen', 'Qwen Code'], ['pi/xhz', '小浣熊'], ['opencode/opencode', 'OpenCode Zen 免费模型'], ['workbuddy/workbuddy-cn', 'workbuddy-cn']]);
  assert.deepEqual(free[0]!.models.map(m => m.label), ['Qwen4 Max 预览']);
  assert.deepEqual(free[1]!.models.map(m => m.label), ['SenseNova-6.8-Flash', 'GLM-5-3', 'Kimi-K3']);
  assert.deepEqual(free.map(a => a.entries), [['qwen-code/qwen'], ['pi/xhz'], ['opencode/opencode'], ['workbuddy/workbuddy-cn']], 'the switch pauses its entry');
});
