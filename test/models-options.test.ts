import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Catalog } from '../src/agents/types.ts';
import type { Reading } from '../src/computers/types.ts';
import { localBindings, resolveSelection, bindingOffers } from '../src/models/bindings.ts';
import { modelIdentity } from '../src/models/identity.ts';
import { taskOptions } from '../src/models/cells.ts';
import { EXACT_FEATURE, type Selection } from '../src/models/types.ts';
import { placeTask, needsOf } from '../src/computers/placement.ts';
const selection: Selection = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' };
const catalog = (account: string, cost: 'subscription' | 'metered' = 'subscription', priv = true): Catalog => ({ claude: { label: 'Claude', runner: 'claude', accounts: { [account]: {
  label: account, cost, private: priv, models: [{ id: selection.model.id, label: 'Opus 5.5', efforts: ['medium', 'high'] }],
} } } });
const available = () => true;
const reading = (computer: string, cpuIdle = .9): Reading => ({ receivedAt: 1000, status: { computer, name: computer, boot: 'boot', protocol: 1,
  features: [EXACT_FEATURE], offerRev: 'one', cores: 8, cpuIdle, memTotalMiB: 32000, memFreeMiB: 20000, memPressure: 1, userActive: false, onBattery: false,
  capacity: 1000, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [{ kind: 'claude', ready: true }], owns: [], repos: [] } });

test('验收1：两个独立目录、不同账号的 Opus 只有一个模型，两台落自己的订阅', t => {
  const dirs = ['a', 'b'].map(s => mkdtempSync(join(tmpdir(), `heya-model-${s}-`)));
  t.after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })));
  const cats = [catalog('office-random'), catalog('home-unrelated')];
  dirs.forEach((d, i) => writeFileSync(join(d, 'catalog.json'), JSON.stringify(cats[i])));
  const live = dirs.map(d => { const cat = JSON.parse(readFileSync(join(d, 'catalog.json'), 'utf8')) as Catalog; const bindings = localBindings(cat, { available }); return { cat, bindings, offers: bindingOffers(bindings, cat) }; });
  const options = taskOptions({ id: 'local', name: 'office', reading: reading('local'), offers: live[0]!.offers }, [{ id: 'B', name: 'home', reading: reading('B'), offers: live[1]!.offers }], { privateWork: false }, 1000);
  assert.equal(options.models.length, 1);
  assert.equal(options.cells.filter(c => c.effort === 'medium' && c.state === 'ready').length, 2);
  const result = resolveSelection(live[1]!.bindings, selection);
  assert.ok('binding' in result); assert.equal(result.binding.pick.account, 'home-unrelated');
});
test('private:false 账号也接私密任务：菜单和选人都不再按账号隐私筛', () => {
  const cat = catalog('public-only', 'subscription', false), bindings = localBindings(cat, { available }), offers = bindingOffers(bindings, cat);
  assert.equal(bindings.filter(b => b.selection.effort === 'medium').length, 1);
  const resolved = resolveSelection(bindings, selection, {});
  assert.ok('binding' in resolved);
  assert.equal(resolved.binding.pick.account, 'public-only');
  const options = taskOptions({ id: 'local', name: 'A', reading: reading('local'), offers }, [], { privateWork: true }, 1000);
  assert.equal(options.cells.find(c => c.effort === 'medium')!.state, 'ready');
});
test('验收2：本地模型自动只去能跑的那台，本机无读数不回落', () => {
  const offer = { selection: { model: { ns: 'local', id: 'qwen36' }, effort: null }, label: 'Qwen', maker: 'qwen', local: true, private: true, billing: 'free' } as const;
  const options = taskOptions({ id: 'local', name: 'A', offers: [] }, [{ id: 'B', name: 'B', reading: reading('B'), offers: [offer] }], { privateWork: false }, 1000);
  const needs = needsOf({ agents: [], home: 'local' });
  assert.equal(placeTask(needs, undefined, [reading('B')], 1000, undefined, options.cells).computer, 'B');
  assert.equal(placeTask(needs, undefined, [], 1000, undefined, options.cells).reason, 'no-ready');
});
test('验收3：离线、旧版、无模型、无强度分别拒绝，不变型号', () => {
  const cat = catalog('a'), bindings = localBindings(cat, { available }), offers = bindingOffers(bindings, cat);
  const self = { id: 'local', name: 'A', reading: reading('local'), offers };
  const why = (peer: Parameters<typeof taskOptions>[1][number]) => taskOptions(self, [peer], { privateWork: false }, 1000).cells.find(c => c.computer === 'B' && c.effort === 'medium');
  assert.deepEqual(why({ id: 'B', name: 'B', offers }), { choice: 'anthropic/claude-opus-5-5', effort: 'medium', computer: 'B', state: 'blocked', why: 'computer-offline' });
  const old = reading('B'); delete old.status.features;
  assert.equal((why({ id: 'B', name: 'B', reading: old, offers }) as any).why, 'computer-old');
  assert.equal((why({ id: 'B', name: 'B', reading: reading('B'), offers: [] }) as any).why, 'model-missing');
  const loggedOut = reading('B'); loggedOut.status.agents[0]!.ready = false;
  assert.equal((why({ id: 'B', name: 'B', reading: loggedOut, offers: [] }) as any).why, 'computer-agent');
  assert.equal((why({ id: 'B', name: 'B', reading: reading('B'), offers: offers.filter(o => o.selection.effort === 'high') }) as any).why, 'effort-unsupported');
  assert.deepEqual(resolveSelection([], selection), { refuse: 'model-missing' });
  assert.deepEqual(resolveSelection(bindings, { ...selection, effort: null }), { refuse: 'effort-unsupported' });
});
test('验收4：订阅/免费、积分、按量顺序，确认只传给当前调用', () => {
  const cat = catalog('metered', 'metered'), a = cat.claude!.accounts.metered!;
  cat.claude!.accounts.credits = { ...a, cost: 'credits' };
  cat.claude!.accounts.sub = { ...a, cost: 'subscription' };
  const bindings = localBindings(cat, { available });
  const resolve = resolveSelection(bindings, selection); assert.ok('binding' in resolve); assert.equal(resolve.binding.billing, 'subscription');
  const paid = bindings.filter(b => b.billing === 'metered');
  assert.deepEqual(resolveSelection(paid, selection), { refuse: 'metered-consent' });
  assert.ok('binding' in resolveSelection(paid, selection, { meteredOk: true }));
  assert.deepEqual(resolveSelection(paid, selection), { refuse: 'metered-consent' });
});
test('中转不冒充官方；endpoint 固定 local；未知别名不出跨机清单', () => {
  const cat = catalog('relay'), agent = cat.claude!, account = agent.accounts.relay!;
  account.credential = 'relay';
  const accounts = { relay: { kind: 'api' as const, agent: 'claude' as const, label: 'relay', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/fake/key'] } };
  assert.equal(modelIdentity(account.models[0]!, account, agent, accounts), null);
  assert.deepEqual(modelIdentity({ ...account.models[0]!, maker: 'relay-maker' }, account, agent, accounts), { ns: 'relay-maker', id: selection.model.id });
  account.endpoint = { localPort: 9999 };
  assert.equal(modelIdentity(account.models[0]!, account, agent, accounts)?.ns, 'local');
  assert.equal(modelIdentity({ id: '@default', label: 'Default' }, { ...account, models: [] }, agent), null);
  delete account.endpoint;
  account.models = [{ id: 'relay-model', label: 'Relay', maker: 'relay-maker' }];
  assert.deepEqual(modelIdentity({ id: '@default', label: 'Default' }, account, agent, accounts), { ns: 'relay-maker', id: 'relay-model' });
});

test('@default 不增加 null 档或覆盖具体型号标签（复现6）', () => {
  const cat = catalog('a');
  cat.claude!.accounts.a!.models.unshift({ id: '@default', label: '工具默认', allowDefaultEffort: true });
  const offers = bindingOffers(localBindings(cat, { available }), cat);
  const result = taskOptions({ id: 'local', name: 'A', reading: reading('local'), offers }, [], { privateWork: false }, 1000);
  assert.deepEqual(result.models[0]!.efforts.sort(), ['high', 'medium']);
  assert.equal(result.models[0]!.label, 'Opus 5.5');
});
test('allowDefaultEffort 增加同账号同计费的 null 档，仍检查可用性且不重复无强度档', () => {
  const cat = catalog('a'), model = cat.claude!.accounts.a!.models[0]!;
  model.allowDefaultEffort = true;
  const bindings = localBindings(cat, { available });
  assert.deepEqual(bindings.map(b => b.selection.effort).sort(), ['high', 'medium', null].sort());
  assert.ok(bindings.every(b => b.pick.account === 'a' && b.billing === 'subscription'));
  assert.deepEqual(model.efforts, ['medium', 'high'], 'bindings do not mutate the catalog');
  assert.ok(localBindings(cat, { available: p => p.effort !== undefined }).every(b => b.selection.effort !== null));
  model.efforts = [];
  assert.equal(localBindings(cat, { available }).length, 1);
});
test('自动按真实压力选较闲的本机，缺读数仍可用（复现2）', () => {
  const offers = bindingOffers(localBindings(catalog('a'), { available }), catalog('a'));
  const self = { id: 'local', name: 'A', reading: reading('local'), offers };
  const peer = { id: 'B', name: 'B', reading: reading('B', .2), offers };
  const options = taskOptions(self, [peer], { privateWork: false }, 1000);
  const cells = options.cells.filter(c => c.effort === 'medium');
  assert.equal(placeTask(needsOf({ agents: [], home: 'local' }), self.reading, [peer.reading], 1000, undefined, cells).computer, 'local');
  self.reading.status.cpuIdle = null;
  const readyCells = taskOptions(self, [peer], { privateWork: false }, 1000).cells.filter(c => c.effort === 'medium');
  assert.equal(placeTask(needsOf({ agents: [], home: 'local' }), self.reading, [peer.reading], 1000, undefined, readyCells).computer, 'B', 'a ready peer with a real score remains eligible');
  self.reading.status.loadPerCore = .01; self.reading.status.memIdleMiB = 30000;
  assert.equal(placeTask(needsOf({ agents: [], home: 'local' }), self.reading, [peer.reading], 1000, undefined, readyCells).computer, 'local', 'new load fields can score home without cpuIdle');
  assert.equal(taskOptions(self, [peer], { privateWork: false }, 1000).cells[0]!.state, 'ready');
});
test('需要签名私钥时自动排除本机，指定本机同格拒绝（复现9）', () => {
  const cat = catalog('a'), offers = bindingOffers(localBindings(cat, { available }), cat);
  const self = { id: 'local', name: 'A', reading: reading('local'), offers };
  const peer = { id: 'B', name: 'B', reading: reading('B', .5), offers };
  peer.reading.status.owns = ['release-key'];
  const needs = needsOf({ prompt: '发布新版安装包并签名', agents: [], home: 'local' });
  const options = taskOptions(self, [peer], { needs: needs.needs, privateWork: false }, 1000);
  const cells = options.cells.filter(c => c.effort === 'medium');
  assert.equal(placeTask(needs, self.reading, [peer.reading], 1000, undefined, cells).computer, 'B');
  assert.deepEqual(cells[0], { choice: 'anthropic/claude-opus-5-5', effort: 'medium', computer: 'local', state: 'blocked', why: 'computer-key' });
  assert.equal(taskOptions(self, [peer], { privateWork: false }, 1000).cells[0]!.state, 'ready', 'GET 未提供正文时不判断签名私钥');
});
test('native-api 只允许本机的格子，CLI 同型号仍可跨机', () => {
  const cat: Catalog = { direct: { label: 'Direct', runner: 'native-api', accounts: { a: {
    label: 'Direct', private: true, cost: 'subscription', models: [{ id: 'claude-opus-5-5', label: 'Opus', efforts: ['medium'] }],
  } } } };
  const offers = bindingOffers(localBindings(cat, { available }), cat);
  const self = { id: 'local', name: 'A', reading: reading('local'), offers };
  const peer = { id: 'B', name: 'B', reading: reading('B'), offers };
  const options = taskOptions(self, [peer], { privateWork: false }, 1000);
  assert.equal(options.cells[0]!.state, 'ready');
  assert.deepEqual(options.cells[1], { choice: 'anthropic/claude-opus-5-5', effort: 'medium', computer: 'B', state: 'blocked', why: 'unsupported-kind' });
  peer.offers = [...offers, ...bindingOffers(localBindings(catalog('sub'), { available }), catalog('sub'))];
  assert.equal(taskOptions(self, [peer], { privateWork: false }, 1000).cells[1]!.state, 'ready');
});

test('上线核对：经隧道借用别台的本地模型不算这台的；菜单名用写全型号的账号', () => {
  const cat: Catalog = { claude: { label: 'Claude', runner: 'claude', accounts: {
    borrowed: { label: '家里那台的本地模型', cost: 'free', private: true, endpoint: { sshHost: 'home-mac', remotePort: 11434, localPort: 11435 },
      models: [{ id: 'qwen-local', label: 'Qwen' }] },
    own: { label: '本机', cost: 'free', private: true, endpoint: { localPort: 11434 }, models: [{ id: 'qwen-own', label: 'Qwen 本机' }] },
    alias: { label: 'A', cost: 'subscription', private: false, models: [{ id: 'opus', label: 'opus', efforts: ['medium'] }] },
    full: { label: 'B', cost: 'subscription', private: true, models: [{ id: selection.model.id, label: 'Opus 5.5', efforts: ['medium'] }] },
  } } };
  const bindings = localBindings(cat, { available });
  assert.ok(!bindings.some(b => b.pick.account === 'borrowed'), '隧道借来的不列');
  assert.ok(bindings.some(b => b.pick.account === 'own'), '本机自己的照列');
  const offers = bindingOffers(bindings, cat).filter(o => o.selection.model.id === selection.model.id);
  assert.ok(offers.length >= 1 && offers.every(o => o.label === 'Opus 5.5'), JSON.stringify(offers.map(o => o.label)));
});

test('home missing, incomplete or stale load stays ready; peer availability and other gates stay strict', () => {
  const offers = bindingOffers(localBindings(catalog('a'), { available }), catalog('a'));
  const incomplete = reading('local'); incomplete.status.cpuIdle = null; incomplete.status.memFreeMiB = null;
  const cell = (home: Reading | undefined, peer: Reading | undefined = undefined) => taskOptions(
    { id: 'local', name: 'A', reading: home, offers }, [{ id: 'B', name: 'B', reading: peer, offers }], { privateWork: false }, 1000).cells;
  for (const home of [undefined, incomplete, { ...incomplete, receivedAt: -50000 }, { ...incomplete, receivedAt: 2000 }]) {
    assert.equal(cell(home)[0]!.state, 'ready');
    assert.equal((cell(home)[1] as any).why, 'computer-offline');
  }
  for (const peer of [incomplete, { ...reading('B'), receivedAt: -50000 }, { ...reading('B'), receivedAt: 2000 }])
    assert.equal((cell(incomplete, peer)[1] as any).why, 'computer-offline');
  incomplete.status.running = incomplete.status.capacity;
  assert.equal((cell(incomplete)[0] as any).why, 'computer-full');
  incomplete.status.running = 0; incomplete.status.memPressure = 4;
  assert.equal((cell(incomplete)[0] as any).why, 'computer-busy');
});
