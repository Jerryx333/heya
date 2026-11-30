import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './agents-fixture.ts';
import { activePage, writeActiveTeam, type TeamWriteError } from '../src/agents/active-page.ts';
import type { Config } from '../src/config/index.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';

// With 「GPT-6-Astra」 paused and already a backup of 改东西, choosing a new main (or a new 改东西 tier)
// was refused with 「改东西的「GPT-6-Astra」现在暂停了」 and the page fell back to the old choice. Only the pick
// being chosen now may refuse a save; entries already in a list are kept as they are.
function setup(t: TestContext) {
  const f = fixture(t);
  f.store.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  const cat: Catalog = {
    codex: { label: 'Codex', runner: 'codex', accounts: {
      sub: { label: '示例订阅', cost: 'subscription', private: true, models: [
        { id: 'astra', label: 'GPT 星', efforts: ['low', 'medium'] },
        { id: 'sol', label: 'GPT 日', efforts: ['low', 'medium'] },
        { id: 'luna', label: 'GPT 月', efforts: ['low', 'medium'] },
      ] },
    } },
    pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: {
      xhz: { label: '小浣熊 · SenseNova-6.8-Flash', cost: 'free', private: false, modelSource: 'xhz', models: [
        { id: 'sn-sensenova-6-8-flash', label: 'SenseNova-6.8-Flash' },
        { id: 'xhz/sn-sensenova-6-8-flash', label: 'xhz/sn-sensenova-6-8-flash' },
        { id: 'sn-glm-5-3', label: 'GLM-5-3' },
      ] },
    } },
  };
  const config = { ...f.config, agentCatalogVersion: 1 as const, agents: cat } as Config;
  const write = (body: Record<string, unknown>) => writeActiveTeam(f.store, config, { rev: activePage(f.store, config).rev, ...body });
  return { ...f, config, write };
}
const pick = (model: string, effort?: 'low' | 'medium'): Pick => ({ agent: 'codex', account: 'sub', model, ...(effort ? { effort } : {}) } as Pick);
const lane = (primary: Pick, backups: Pick[]) => ({ primary: { kind: 'pick', pick: primary }, backups });
function refused(run: () => unknown, message: RegExp): void {
  assert.throws(run, (error: TeamWriteError) => error.status === 422 && message.test(error.message), String(message));
}

test('a paused backup already in a list does not refuse a new first choice, and the tier saved reads back', t => {
  const f = setup(t);
  f.write({ main: pick('astra', 'medium'), mainBackups: [pick('luna', 'low')],
    lanes: { change: lane(pick('sol', 'low'), [pick('astra', 'medium')]) } });
  f.write({ pauses: [{ target: 'model:codex/sub:astra', paused: true }, { target: 'model:codex/sub:luna', paused: true }] });

  // 改东西 Sol · 低 → Sol · 中: saved, and the tier reads back as chosen.
  const tier = f.write({ lanes: { change: lane(pick('sol', 'medium'), [pick('astra', 'medium')]) } });
  assert.deepEqual(tier.team.hand.change.primary, { kind: 'pick', pick: pick('sol', 'medium') });
  assert.deepEqual(activePage(f.store, f.config).team.hand.change.primary, { kind: 'pick', pick: pick('sol', 'medium') });
  const stored = JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='lane:change'").get()!.value));
  assert.deepEqual(stored.primary.pick, pick('sol', 'medium'));

  // A new main: neither 改东西's paused backup nor main's own paused backup refuses it.
  const main = f.write({ main: pick('sol', 'medium') });
  assert.deepEqual(main.team.main, pick('sol', 'medium'));
  assert.deepEqual(main.team.hand.change.backups, [pick('astra', 'medium')], 'the paused backup stays where it was');
  assert.deepEqual(main.team.mainBackups, [pick('luna', 'low')]);
});

test('a paused pick chosen now is still refused, and a new backup says it is a backup', t => {
  const f = setup(t);
  f.write({ main: pick('sol', 'medium'), lanes: { change: lane(pick('sol', 'low'), []) } });
  f.write({ pauses: [{ target: 'model:codex/sub:astra', paused: true }] });
  const before = JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all());
  refused(() => f.write({ lanes: { change: lane(pick('astra', 'low'), []) } }), /^改东西的「GPT 星」现在暂停了/);
  refused(() => f.write({ lanes: { change: lane(pick('sol', 'low'), [pick('astra', 'low')]) } }), /^改东西备用里的「GPT 星」现在暂停了/);
  refused(() => f.write({ mainBackups: [pick('astra', 'low')] }), /^主 Agent备用里的「GPT 星」现在暂停了/);
  refused(() => f.write({ main: pick('astra', 'medium') }), /^主 Agent的「GPT 星」现在暂停了/);
  assert.equal(JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all()), before, 'nothing written');
});

test('a chosen pick reads 「Agent · 供应商 · 模型」: no raw model id, no source note; the menus keep the note', t => {
  const f = setup(t);
  const page = activePage(f.store, f.config);
  assert.equal(page.labels['pi/xhz:sn-sensenova-6-8-flash'], 'pi · 小浣熊 · SenseNova-6.8-Flash');
  assert.equal(page.labels['pi/xhz:xhz%2Fsn-sensenova-6-8-flash'], 'pi · 小浣熊 · SenseNova-6.8-Flash');
  assert.equal(page.labels['pi/xhz:sn-glm-5-3'], 'pi · 小浣熊 · GLM-5-3');
  assert.equal(page.labels['codex/sub:sol'], 'Codex · 示例订阅 · GPT 日');
  assert.ok(Object.values(page.labels).every(label => !label.includes('倍率') && !label.includes('xhz/')), JSON.stringify(page.labels));
  const menu = page.agents.find(a => a.id === 'pi')!.accounts[0]!.models;
  assert.match(menu.find(m => m.id === 'sn-sensenova-6-8-flash')!.label, /^SenseNova-6\.8-Flash · /, 'the menu still says the rate');
});
