import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProviderSync, compareClock, mergeRecord, parseSnapshot, providersRev, tick, type ProviderValues } from '../src/providers/sync.ts';
import { keyReceiver, openKey, sealKey } from '../src/providers/key-seal.ts';
import { fixture, connect, target } from './provider-sync-fixture.ts';
import { accountsView } from '../src/setup/account.ts';
import { ApiProviders } from '../src/providers/service.ts';
import { pickKey } from '../src/agents/catalog.ts';
import { pickOf } from './catalog-fixture.ts';
const secret = () => randomBytes(32).toString('hex');
const values = (): ProviderValues => ({ def: { name: '测试', endpoints: { responses: 'https://api.example.test/v1' } }, key: { keyRev: 'r1', keyMasked: 'abcd…wxyz' }, agents: ['codex'], disabled: { codex: false }, catalog: [], deleted: false });

test('HLC 时钟回退、同时编辑、乱序幂等、删除胜过新编辑且墓碑重启保留', t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const x = new ProviderSync(a.home, 'a', () => 100), y = new ProviderSync(b.home, 'b', () => 100);
  const first = x.local('one', values()); y.merge(x.snapshot()); y.map(first.uid, 'local-name'); y.markApplied(first);
  x.local('one', { ...values(), def: { ...values().def, name: '本机编辑' } });
  y.local('local-name', { ...values(), disabled: { codex: true } });
  const left = x.snapshot(), right = y.snapshot(); x.merge(right); y.merge(left);
  assert.equal(x.rev(), y.rev()); assert.equal(x.snapshot().records[0]!.def.value.name, '本机编辑');
  assert.equal(x.snapshot().records[0]!.disabled.value.codex, true);
  x.merge(left); assert.equal(x.rev(), y.rev(), '旧消息不盖新消息');
  const deleted = structuredClone(first); deleted.deleted.value = true;
  const edited = structuredClone(first); edited.def.clock.ms = 100000; edited.def.value.name = '后来改名';
  assert.equal(mergeRecord(deleted, edited).deleted.value, true);
  assert.deepEqual(mergeRecord(deleted, edited), mergeRecord(edited, deleted));
  x.merge({ version: 1, records: [deleted] });
  assert.equal(new ProviderSync(a.home, 'a').snapshot().records[0]!.deleted.value, true);
  assert.ok(compareClock(tick({ ms: 10, count: 4, device: 'a' }, 'a', 1), { ms: 10, count: 4, device: 'a' }) > 0);
  assert.equal(providersRev({ version: 1, records: [first, { ...first, uid: 'second' }] }), providersRev({ version: 1, records: [{ ...first, uid: 'second' }, first] }));
  assert.throws(() => parseSnapshot({ version: 1, records: [{ ...first, apiKey: secret() }] }));
  assert.equal(statSync(x.path).mode & 0o777, 0o600);
});

test('一次性密钥封装：篡改附加数据四项、密文、公钥、nonce、tag 都拒绝', () => {
  const receiver = keyReceiver(), key = secret(), context = { uid: 'u', keyRev: 'r', from: 'a', to: 'b' };
  const sealed = sealKey(key, receiver.publicKey, context);
  assert.equal(openKey(sealed, receiver.privateKey, context), key); assert.ok(!JSON.stringify(sealed).includes(key));
  for (const field of ['uid', 'keyRev', 'from', 'to'] as const) assert.throws(() => openKey(sealed, receiver.privateKey, { ...context, [field]: 'other' }));
  for (const field of ['ciphertext', 'publicKey', 'nonce', 'tag'] as const) {
    const bytes = Buffer.from(sealed[field], 'base64'); bytes[0] ^= 1;
    assert.throws(() => openKey({ ...sealed, [field]: bytes.toString('base64') }, receiver.privateKey, context));
  }
});

test('两服务+内存钥匙串+真实 peer 签名和假隧道：添加、换 key、停启、在用删除及离线补齐', async t => {
  const logs: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
  t.mock.method(console, 'log', (...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret(), next = secret();
  const added = await a.service.add(target, key, ['claude', 'codex']);
  const link = await connect(t, a, b); await link.pull();
  const [id] = Object.keys(b.raw().providers); assert.ok(id); assert.notEqual(id, added.id);
  assert.equal(await b.keys.read(id), key);
  assert.equal(Object.values(b.raw().accounts).length, 2);
  assert.equal(Object.values(b.raw().agents.codex.accounts).filter((a: any) => a.credential).length, 1);
  const revision = b.service.snapshot().providersRev; await link.pull(); assert.equal(b.service.snapshot().providersRev, revision);
  a.time(2000); await a.service.changeKey(added.id, next); await link.pull(); assert.equal(await b.keys.read(id), next);
  b.running(true); a.service.setDisabled(added.id, true); await link.pull();
  assert.equal(b.service.list().sync.pending[0]?.state, 'in-use');
  assert.ok(accountsView(b.home).accounts.every(a => a.disabled)); assert.equal(await b.keys.read(id), next);
  b.running(false); await link.pull(); assert.equal(b.service.list().sync.pending.length, 0);
  a.service.setDisabled(added.id, false); await link.pull(); assert.ok(accountsView(b.home).accounts.every(a => !a.disabled));
  b.running(true); await a.service.remove(added.id); await link.pull();
  assert.equal(b.service.list().sync.pending[0]?.state, 'in-use'); assert.ok(b.raw().providers[id]);
  b.running(false); await link.pull(); assert.deepEqual(b.raw().providers, {}); assert.equal(await b.keys.read(id), undefined);
  await b.service.applyRemote({ version: 1, records: [] }, async () => undefined);
  assert.equal(b.service.snapshot().snapshot.records.length, 1, '待删除期间没有生成新 uid 复活');
  // 另一台长时间离线，回来拿到长期墓碑。
  const c = fixture(t, 'c'); await c.service.applyRemote(a.service.snapshot().snapshot, async () => undefined);
  assert.deepEqual(c.raw().providers, {}); assert.equal(c.service.snapshot().snapshot.records[0]!.deleted.value, true);
  for (const f of [a, b]) {
    const files = readdirSync(f.home).filter(n => /provider-sync|heya\.db|config\.json/.test(n));
    for (const name of files) for (const value of [key, next]) assert.ok(!readFileSync(join(f.home, name)).includes(Buffer.from(value)), name);
    for (const value of [key, next]) assert.ok(!JSON.stringify([f.service.list(), f.notices, link.responses, logs]).includes(value));
  }
});

test('离线 key-pending 每拍重试；keyRev 过期 409；钥匙串/配置失败恢复旧值和去重提醒', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret(), next = secret();
  const { id } = await a.service.add(target, key, ['codex']);
  const snapshot = a.service.snapshot().snapshot, row = snapshot.records[0]!;
  await b.service.applyRemote(snapshot, async () => undefined); await b.service.applyRemote(snapshot, async () => undefined);
  assert.equal(b.service.list().sync.pending[0]?.state, 'key-pending'); assert.equal(b.notices.length, 1);
  const link = await connect(t, a, b); await link.pull(); const [bid] = Object.keys(b.raw().providers);
  a.time(2000); await a.service.changeKey(id, next);
  const expired = await link.session.request('POST', '/api/computer/provider-key-v4', { uid: row.uid, keyRev: row.key.value.keyRev, publicKey: keyReceiver().publicKey });
  assert.equal(expired.status, 409);
  const write = b.keys.write.bind(b.keys); b.keys.write = async (id, key) => { await write(id, key); if (key === next) throw new Error(key); };
  await link.pull(); assert.equal(await b.keys.read(bid!), key); assert.equal(b.service.list().sync.pending[0]?.state, 'keychain');
  b.keys.write = write;
  const config = readFileSync(join(b.home, 'config.json'), 'utf8');
  writeFileSync(join(b.home, 'config.json'), JSON.stringify({ ...b.raw(), model: {} }));
  await link.pull(); assert.equal(await b.keys.read(bid!), key); assert.equal(b.service.list().sync.pending[0]?.state, 'config');
  writeFileSync(join(b.home, 'config.json'), config); await link.pull(); assert.equal(await b.keys.read(bid!), next);
  assert.equal(b.service.list().sync.pending.length, 0);
});

test('两台同时换 key：同毫秒按计数/设备号收敛，输方提示一次；并发写共用忙锁', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), old = secret(), ak = secret(), bk = secret();
  const { id } = await a.service.add(target, old, ['codex']);
  const ab = await connect(t, a, b); await ab.pull(); const [bid] = Object.keys(b.raw().providers);
  a.time(5000); b.time(5000);
  await a.service.changeKey(id, ak); await b.service.changeKey(bid!, bk);
  const beforeA = a.service.snapshot().snapshot.records[0]!, beforeB = b.service.snapshot().snapshot.records[0]!;
  const expected = compareClock(beforeA.key.clock, beforeB.key.clock) > 0 ? ak : bk;
  const ba = await connect(t, b, a); await ab.pull(); await ba.pull(); await ab.pull();
  assert.equal(await a.keys.read(id), expected); assert.equal(await b.keys.read(bid!), expected);
  assert.equal(a.service.snapshot().providersRev, b.service.snapshot().providersRev);
  const loser = expected === ak ? b : a;
  assert.equal(loser.service.list().sync.warnings.length, 1);
  await ab.pull(); await ba.pull(); assert.equal(loser.service.list().sync.warnings.length, 1);
  a.time(10000); await a.service.changeKey(id, secret());
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const pending = b.service.applyRemote(a.service.snapshot().snapshot, async () => { await waiting; return undefined; });
  await assert.rejects(b.service.changeKey(bid!, secret()), /正在修改/);
  release(); await pending;
});

test('本机显式重新启用能覆盖远端尚在等待的停用，不会被下一拍重新暂停', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const { id } = await a.service.add(target, secret(), ['codex']);
  const ab = await connect(t, a, b); await ab.pull(); const [bid] = Object.keys(b.raw().providers);
  b.running(true); a.service.setDisabled(id, true); await ab.pull();
  assert.equal(b.service.list().sync.pending[0]?.state, 'in-use');
  b.service.setDisabled(bid!, false); b.running(false); await ab.pull();
  assert.ok(accountsView(b.home).accounts.every(a => !a.disabled));
  assert.equal(b.service.snapshot().snapshot.records[0]!.disabled.value.codex, false);
});

test('离线后重建服务重新取 key，保留本机目录和旧墓碑', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret(), next = secret();
  const { id } = await a.service.add(target, key, ['codex']);
  const ab = await connect(t, a, b); await ab.pull(); const [bid] = Object.keys(b.raw().providers);
  const raw = a.raw(), account = Object.values(raw.agents.codex.accounts).find((x: any) => x.credential) as { models: unknown[] };
  account.models = [{ id: 'custom-model', label: '自选模型', efforts: ['high'], defaultEffort: 'high' }];
  const [sourceName] = Object.entries(raw.agents.codex.accounts).find(([, x]: [string, any]) => x.credential)!;
  raw.agents.custom = { runner: 'codex', label: '自选Codex', accounts: { [sourceName]: account } };
  delete raw.agents.codex.accounts[sourceName];
  writeFileSync(join(a.home, 'config.json'), JSON.stringify(raw));
  await ab.pull();
  const received = Object.values(b.raw().agents.codex.accounts).find((x: any) => x.credential) as { models: unknown[] };
  assert.ok(received.models.some(model => (model as { id: string }).id === 'custom-model'));
  assert.equal(b.raw().agents.custom, undefined);
  a.time(2000); await a.service.changeKey(id, next);
  await b.service.applyRemote(a.service.snapshot().snapshot, async () => undefined);
  b.service = new ApiProviders({ heyaHome: b.home, device: 'b', keychain: b.keys, changed() {}, inUse: () => false });
  assert.equal(b.service.list().sync.pending.length, 0, '待验证记录只保留在内存');
  const reconnected = await connect(t, a, b); await reconnected.pull();
  assert.deepEqual(Object.keys(b.raw().providers), [bid]); assert.equal(await b.keys.read(bid!), next);
  await a.service.remove(id); // 此时不拉，B 保留旧供应商，模拟关机。
  assert.ok(b.raw().providers[bid!]);
  b.service = new ApiProviders({ heyaHome: b.home, device: 'b', keychain: b.keys, changed() {}, inUse: () => false });
  const online = await connect(t, a, b); await online.pull();
  assert.deepEqual(b.raw().providers, {}); assert.equal(await b.keys.read(bid!), undefined);
  assert.equal(b.service.snapshot().snapshot.records[0]!.deleted.value, true);
  assert.equal(b.store.prepare('SELECT count(*) AS n FROM computer_outbox').get()!.n, 0);
  b.service = new ApiProviders({ heyaHome: b.home, device: 'b', keychain: b.keys, changed() {}, fetch: async () => Response.json({ data: [{ id: 'test' }] }) });
  await b.service.add(target, secret(), ['codex']);
  assert.ok(accountsView(b.home).accounts.every(a => !a.disabled), '重新添加不能继承被删账号留下的暂停');
});

test('删除本机主聊天所选账号：立即暂停，保留有效main选择，切换后补删除', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  const { id } = await a.service.add(target, key, ['codex']);
  const link = await connect(t, a, b); await link.pull(); const [bid] = Object.keys(b.raw().providers);
  const [account] = Object.entries(b.raw().agents.codex.accounts).find(([, v]: [string, any]) => v.credential)!;
  b.store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(pickKey(pickOf('codex', account, '@default')));
  await a.service.remove(id); await link.pull();
  assert.equal(b.service.list().sync.pending[0]?.state, 'in-use');
  assert.match(b.service.list().sync.pending[0]!.reason, /主聊天/);
  assert.equal(await b.keys.read(bid!), key); assert.ok(b.raw().providers[bid!]);
  b.store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(pickKey(pickOf('codex', 'local', '@default')));
  await link.pull(); assert.deepEqual(b.raw().providers, {}); assert.equal(await b.keys.read(bid!), undefined);
});

test('断电窗口：配置已rename、applied尚未确认，重启不把远端keyRev改成本机旧版本', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const { id } = await a.service.add(target, secret(), ['codex']);
  const link = await connect(t, a, b); await link.pull(); const [bid] = Object.keys(b.raw().providers);
  a.time(2000); const key = secret(); await a.service.changeKey(id, key);
  const remote = a.service.snapshot().snapshot, row = remote.records[0]!;
  const ledger = JSON.parse(readFileSync(join(b.home, 'provider-sync.json'), 'utf8'));
  ledger.records = remote.records; ledger.applying = [row.uid];
  writeFileSync(join(b.home, 'provider-sync.json'), JSON.stringify(ledger), { mode: 0o600 });
  await b.keys.write(bid!, key);
  const raw = b.raw(); raw.providers[bid!].keyMasked = row.key.value.keyMasked;
  writeFileSync(join(b.home, 'config.json'), JSON.stringify(raw));
  b.service = new ApiProviders({ heyaHome: b.home, device: 'b', keychain: b.keys, changed() {}, inUse: () => false });
  assert.equal(b.service.snapshot().snapshot.records[0]!.key.value.keyRev, row.key.value.keyRev);
  const online = await connect(t, a, b); await online.pull();
  assert.equal(await b.keys.read(bid!), key); assert.equal(b.service.list().sync.pending.length, 0);
  assert.equal(b.service.snapshot().providersRev, a.service.snapshot().providersRev);
});

test('跨字段同时编辑：一台去掉Claude、另一台停用，启停不能覆盖Agent选择', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const { id } = await a.service.add(target, secret(), ['claude', 'codex']);
  const ab = await connect(t, a, b); await ab.pull(); const [bid] = Object.keys(b.raw().providers);
  a.time(3000); await a.service.setAgents(id, ['codex']);
  b.time(2000); b.service.setDisabled(bid!, true);
  const ba = await connect(t, b, a); await ab.pull(); await ba.pull(); await ab.pull();
  for (const f of [a, b]) {
    assert.deepEqual(f.service.snapshot().snapshot.records[0]!.agents.value, ['codex']);
    assert.equal(f.service.snapshot().snapshot.records[0]!.disabled.value.codex, true);
    assert.ok(Object.values(f.raw().accounts).every((a: any) => a.agent === 'codex'));
  }
});
