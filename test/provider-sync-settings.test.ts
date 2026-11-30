import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSnapshot, type Snapshot } from '../src/providers/sync.ts';
import { adoptLegacyKeychains } from '../src/providers/legacy-keychain.ts';
import { fixture, connect, target } from './provider-sync-fixture.ts';

type F = ReturnType<typeof fixture>;
const secret = () => randomBytes(32).toString('hex');
const account = (f: F, agent: string): Record<string, unknown> => Object.values(f.raw().accounts as Record<string, Record<string, unknown>>).find(a => a.provider && a.agent === agent)!;
function edit(f: F, agent: string, change: (account: Record<string, unknown>) => void): void {
  const raw = f.raw();
  change(Object.values(raw.accounts as Record<string, Record<string, unknown>>).find(a => a.provider && a.agent === agent)!);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
}
const settingsOf = (f: F) => f.service.snapshot().snapshot.records[0]!.settings;
const ledger = (f: F) => JSON.parse(readFileSync(join(f.home, 'provider-sync.json'), 'utf8'));

test('新建：发方 codex 账号 webSearch:false、claude 账号 smallModel，收方新建的账号带上；只带这两项', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  await a.service.add(target, key, ['claude', 'codex']);
  assert.equal(settingsOf(a), undefined, '从没设过就不发这一组');
  edit(a, 'codex', row => { row.webSearch = false; }); edit(a, 'claude', row => { row.smallModel = 'small-1'; });
  assert.deepEqual(settingsOf(a)?.value, { claude: { smallModel: 'small-1' }, codex: { webSearch: false } });
  const link = await connect(t, a, b); await link.pull();
  assert.equal(account(b, 'codex').webSearch, false); assert.equal(account(b, 'codex').smallModel, undefined);
  assert.equal(account(b, 'claude').smallModel, 'small-1'); assert.equal(account(b, 'claude').webSearch, undefined);
  const sent = JSON.stringify(a.service.snapshot().snapshot);
  assert.ok(!sent.includes('apiKeyCommand') && !sent.includes('baseUrl') && !sent.includes(key));
  assert.equal(b.service.snapshot().providersRev, a.service.snapshot().providersRev, '收方照写后不当成自己的编辑');
  assert.equal(settingsOf(b)!.clock.device, 'a');
});

test('补发：已同步过去但缺这项的账号，发方补上后 providersRev 变化、收方更新；之后改动和清除对方都跟随', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['claude', 'codex']);
  const link = await connect(t, a, b); await link.pull();
  assert.equal(account(b, 'codex').webSearch, undefined);
  const before = a.service.snapshot().providersRev, restarts = b.changes();
  assert.equal(await link.pull(), before, '没变化时不重拉');
  a.time(2000); edit(a, 'codex', row => { row.webSearch = false; });
  const after = a.service.snapshot().providersRev; assert.notEqual(after, before);
  assert.equal(await link.pull(), after);
  assert.equal(account(b, 'codex').webSearch, false); assert.ok(b.changes() > restarts, '收方安排空闲重启，Codex 参数才会变');
  assert.equal(b.service.list().sync.pending.length, 0);
  a.time(3000); edit(a, 'codex', row => { row.webSearch = true; row.smallModel = 'mini'; });
  assert.notEqual(a.service.snapshot().providersRev, after); await link.pull();
  assert.equal(account(b, 'codex').webSearch, true); assert.equal(account(b, 'codex').smallModel, 'mini');
  a.time(4000); edit(a, 'codex', row => { delete row.webSearch; delete row.smallModel; }); await link.pull();
  assert.ok(!('webSearch' in account(b, 'codex')) && !('smallModel' in account(b, 'codex')), '发方明确清掉，收方跟着清');
  // 反方向：收方自己改，发方跟随。
  const back = await connect(t, b, a);
  b.time(5000); edit(b, 'codex', row => { row.webSearch = false; }); await back.pull();
  assert.equal(account(a, 'codex').webSearch, false); assert.equal(settingsOf(a)!.clock.device, 'b');
});

test('旧版快照不含这一组：不清除本机已有值，本机没设过也不把「没设」发出去', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['codex']);
  const link = await connect(t, a, b); await link.pull();
  edit(a, 'codex', row => { row.webSearch = false; }); a.time(2000); await link.pull();
  assert.equal(account(b, 'codex').webSearch, false);
  // 旧版对端：同一条记录、别的组更新了，但没有 settings。
  const old = structuredClone(a.service.snapshot().snapshot) as Snapshot, record = old.records[0]!;
  delete record.settings; record.def = { value: { ...record.def.value, name: '旧版改名' }, clock: { ms: 9000, count: 0, device: 'a' } };
  assert.ok(await b.service.applyRemote(old, async () => undefined));
  assert.equal(b.raw().providers[Object.keys(b.raw().providers)[0]!].name, '旧版改名');
  assert.equal(account(b, 'codex').webSearch, false); assert.deepEqual(settingsOf(b)?.value, { codex: { webSearch: false } });
  // 本机自己设了、对方从没带过这一组：本机值保留并由本机发出。
  const c = fixture(t, 'c'), d = fixture(t, 'd');
  await c.service.add(target, secret(), ['codex']);
  const other = await connect(t, c, d); await other.pull();
  d.time(2000); edit(d, 'codex', row => { row.webSearch = false; });
  c.time(3000); c.service.setDisabled(Object.keys(c.raw().providers)[0]!, true); await other.pull();
  assert.equal(account(d, 'codex').webSearch, false); assert.equal(settingsOf(c), undefined);
  assert.equal(settingsOf(d)!.clock.device, 'd');
});

test('升级顺序：旧版把没写进账号的设置记成已应用，升级后补写账号，不拿本机的「没设」去清对方', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['codex']);
  const link = await connect(t, a, b); await link.pull();
  a.time(2000); edit(a, 'codex', row => { row.webSearch = false; });
  const sent = a.service.snapshot().snapshot.records[0]!.settings!;
  // 旧版收方：未知字段随记录存进账本和 applied，但账号没写。
  const file = join(b.home, 'provider-sync.json'), data = ledger(b), uid = data.records[0].uid;
  data.records[0].settings = sent; data.applied[uid].settings = sent; assert.equal(data.settingsApplied, undefined);
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(settingsOf(b), sent, '本机没设过，不重新打时钟');
  assert.equal(account(b, 'codex').webSearch, undefined);
  await link.pull();
  assert.equal(account(b, 'codex').webSearch, false); assert.deepEqual(ledger(b).settingsApplied[uid], sent);
  assert.equal(account(a, 'codex').webSearch, false);
});

test('合并按 HLC：较新的赢、旧消息不盖新值；claude 的 webSearch:false 和坏 smallModel 拒收', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['claude', 'codex']);
  const link = await connect(t, a, b); await link.pull();
  a.time(2000); edit(a, 'codex', row => { row.webSearch = false; }); await link.pull();
  const stale = structuredClone(a.service.snapshot().snapshot);
  a.time(3000); edit(a, 'codex', row => { row.webSearch = true; }); await link.pull();
  assert.equal(account(b, 'codex').webSearch, true);
  await b.service.applyRemote(stale, async () => undefined); assert.equal(account(b, 'codex').webSearch, true);
  const record = a.service.snapshot().snapshot.records[0]!;
  const withSettings = (value: unknown) => ({ version: 1, records: [{ ...record, settings: { value, clock: record.settings!.clock } }] });
  parseSnapshot(withSettings({ codex: { webSearch: false, future: 1 }, claude: { webSearch: true, smallModel: 'm' } }));
  for (const bad of [{ claude: { webSearch: false } }, { codex: { webSearch: 'no' } }, { codex: { smallModel: 'a b' } }, { codex: { smallModel: '' } }, { pi: {} }, { codex: [] }, []])
    assert.throws(() => parseSnapshot(withSettings(bad)), JSON.stringify(bad));
  assert.throws(() => parseSnapshot({ version: 1, records: [{ ...record, settings: { value: {}, clock: { ms: -1, count: 0, device: 'a' } } }] }));
});

test('旧写法纳入保留 webSearch、smallModel，并随同步带到另一台（帮手电脑的 mistral）', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  const raw = a.raw();
  raw.accounts = { mistral: { kind: 'api', agent: 'codex', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', webSearch: false, smallModel: 'mistral-small-latest',
    apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'mistral-api', '-w'] } };
  writeFileSync(join(a.home, 'config.json'), JSON.stringify(raw));
  const result = await adoptLegacyKeychains(a.home, a.keys, async () => ({ status: 0, stdout: `${key}\n` }));
  assert.equal(result.migrated.length, 1);
  const adopted = a.raw().accounts.mistral;
  assert.equal(adopted.webSearch, false); assert.equal(adopted.smallModel, 'mistral-small-latest'); assert.ok(adopted.provider);
  assert.deepEqual(settingsOf(a)?.value, { codex: { webSearch: false, smallModel: 'mistral-small-latest' } });
  const link = await connect(t, a, b); await link.pull();
  assert.equal(account(b, 'codex').webSearch, false); assert.equal(account(b, 'codex').smallModel, 'mistral-small-latest');
  assert.equal(account(b, 'codex').baseUrl, 'https://api.mistral.ai/v1');
});

test('按 Agent 出行：只给 codex 设值不带出 claude 的空行，对端 claude 本机自设的值不被清；发方清掉 codex 时对端跟着清', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['claude', 'codex']);
  const link = await connect(t, a, b); await link.pull();
  edit(b, 'claude', row => { row.smallModel = 'small-claude-B'; });
  a.time(2000); edit(a, 'codex', row => { row.webSearch = false; });
  assert.deepEqual(settingsOf(a)?.value, { codex: { webSearch: false } }, '从没设过的 claude 不出行');
  await link.pull();
  assert.equal(account(b, 'codex').webSearch, false);
  assert.equal(account(b, 'claude').smallModel, 'small-claude-B', '缺行的 Agent 不动本机值');
  // 曾有过值、现在清掉：发空行，对端跟着清；claude 仍不受影响。
  a.time(3000); edit(a, 'codex', row => { delete row.webSearch; });
  assert.deepEqual(settingsOf(a)?.value, { codex: {} }, '明确清除发空行');
  await link.pull();
  assert.ok(!('webSearch' in account(b, 'codex')), '发方清掉，收方跟着清');
  assert.equal(account(b, 'claude').smallModel, 'small-claude-B');
  assert.equal(b.service.list().sync.pending.length, 0);
});

test('同 Agent 多账号：只同步第一个账号的设置，收方第二个账号不被改', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['codex']);
  const link = await connect(t, a, b); await link.pull();
  const raw = b.raw(), [first, row] = Object.entries(raw.accounts as Record<string, Record<string, unknown>>).find(([, v]) => v.provider && v.agent === 'codex')!;
  row.smallModel = 'small-B1'; raw.accounts.b2 = { ...row, label: 'b2', smallModel: 'small-B2' };
  writeFileSync(join(b.home, 'config.json'), JSON.stringify(raw));
  a.time(5000); edit(a, 'codex', row => { row.smallModel = 'small-A'; row.webSearch = false; });
  assert.deepEqual(settingsOf(a)?.value, { codex: { webSearch: false, smallModel: 'small-A' } });
  await link.pull();
  const after = b.raw().accounts;
  assert.equal(after[first].smallModel, 'small-A'); assert.equal(after[first].webSearch, false);
  assert.equal(after.b2.smallModel, 'small-B2', '第二个账号不动'); assert.ok(!('webSearch' in after.b2));
});
