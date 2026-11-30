import { activeAgentConfig } from '../src/agents/config.ts';
import { mergeProviderBindings, updateProviderPicks } from '../src/providers/binding-migration.ts';
import type { ComputerRow } from '../src/computers/directory.ts';
import { elsewhere } from '../src/providers/subscriptions.ts';

import { accountReferences } from '../src/agents/account-use.ts';
import { pickKey as makePickKey } from '../src/agents/catalog.ts';
import { pickOf } from './catalog-fixture.ts';
import type { Catalog } from '../src/agents/types.ts';
import { migrateIdentities, readProviderKeys } from '../src/providers/identity-migration.ts';
import { setPause } from '../src/team/policy.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, connect, target, statusOf } from './provider-sync-fixture.ts';
import { migrateProviders } from '../src/providers/migrate.ts';
import { adoptLegacyKeychains } from '../src/providers/legacy-keychain.ts';
import { ProviderSync } from '../src/providers/sync.ts';
import { ApiProviders } from '../src/providers/service.ts';
import { finishCandidateProviders, initializeProviders, notifyProviderSync } from '../src/daemon/providers.ts';
import { acquireLock } from '../src/daemon/lock.ts';
import { accountsView, writeRaw } from '../src/setup/account.ts';
const secret = () => randomBytes(24).toString('hex');

for (const mode of ['preset', 'addresses', 'migration', 'legacy'] as const) {
  test(`H1：两台各自 ${mode} 同一家，双向同步保留本机 id、对齐 uid，删除只有一份`, async t => {
    const a = fixture(t, 'a'), b = fixture(t, 'b');
    const ids: string[] = [];
    const key = secret();
    for (const f of [a, b]) {
      if (mode === 'preset' || mode === 'addresses') {
        ids.push((await f.service.add(mode === 'preset' ? { preset: 'deepseek' } : target, key, ['codex'])).id);
      } else {
        const raw = f.raw();
        (raw.accounts ??= {}).old = { kind: 'api', label: '旧供应商', agent: 'codex', baseUrl: 'https://api.example.test/v1',
          ...(mode === 'migration' ? { magpie: 'old', apiKeyCommand: ['/fake/bin/heya', 'magpie', 'key', 'old'] }
            : { apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'old', '-w'] }) };
        writeRaw(f.home, raw);
        if (mode === 'migration') {
          const dir = join(f.home, '.config/magpie'); mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'providers.json'), JSON.stringify({ providers: [{ id: 'old', name: '旧供应商', key, responses: 'https://api.example.test/v1' }] }));
          assert.deepEqual((await migrateProviders({ heyaHome: f.home, home: f.home, applications: join(f.home, 'apps'), keychain: f.keys })).migrated, ['old']);
        } else assert.equal((await adoptLegacyKeychains(f.home, f.keys, async () => ({ status: 0, stdout: key }))).migrated.length, 1);
        ids.push(Object.keys(f.raw().providers)[0]!);
        await f.service.migrateIdentity();
      }
    }
    const ab = await connect(t, a, b), ba = await connect(t, b, a);
    for (let i = 0; i < 3; i++) { await ab.pull(); await ba.pull(); }
    assert.deepEqual(Object.keys(a.raw().providers), [ids[0]]);
    assert.deepEqual(Object.keys(b.raw().providers), [ids[1]]);
    const sa = a.service.snapshot(), sb = b.service.snapshot();
    assert.equal(sa.snapshot.records.length, 1); assert.equal(sb.snapshot.records.length, 1);
    assert.equal(sa.snapshot.records[0]!.uid, sb.snapshot.records[0]!.uid);
    assert.deepEqual(sa.snapshot.records, sb.snapshot.records);
    assert.equal(sb.snapshot.retired?.length, 1);
    if (sa.snapshot.retired) assert.deepEqual(sa.snapshot.retired, sb.snapshot.retired);
    assert.ok(await a.keys.read(ids[0]!)); assert.equal(await a.keys.read(ids[0]!), await b.keys.read(ids[1]!));
    await a.service.remove(ids[0]!); await ab.pull(); await ba.pull();
    assert.deepEqual(a.raw().providers, {}); assert.deepEqual(b.raw().providers, {});
    assert.equal(await b.keys.read(ids[1]!), undefined);
  });
}

test('M5：配置回滚不产生墓碑，从对方恢复；重新添加不被旧墓碑删除', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), before = a.raw();
  const { id } = await a.service.add(target, secret(), ['codex']);
  const ab = await connect(t, a, b), ba = await connect(t, b, a); await ab.pull(); await ba.pull();
  writeRaw(a.home, before);
  assert.equal(a.service.snapshot().snapshot.records[0]!.deleted.value, false);
  assert.equal(a.service.list().sync.pending[0]!.state, 'local-missing');
  await ab.pull(); await ba.pull();
  assert.deepEqual(Object.keys(a.raw().providers), [id]); assert.equal(Object.keys(b.raw().providers).length, 1);
  await a.service.remove(id); await ab.pull();
  await a.service.add(target, secret(), ['codex']); await ab.pull(); await ba.pull();
  assert.equal(Object.keys(a.raw().providers).length, 1); assert.equal(Object.keys(b.raw().providers).length, 1);
});

test('H2：坏同步/迁移记录与占锁只留设置页原因；账本清理未知字段', async t => {
  for (const name of ['provider-sync.json', 'provider-migration.json', 'provider-migration.lock']) {
    const f = fixture(t, 'a'), lines: string[] = [];
    const raw = f.raw(); (raw.accounts ??= {}).old = { kind: 'api', label: '旧供应商', agent: 'codex', magpie: 'old', baseUrl: 'https://example.test', apiKeyCommand: ['/fake/bin/heya', 'magpie', 'key', 'old'] };
    writeRaw(f.home, raw);
    const release = name.endsWith('.lock') ? acquireLock(join(f.home, name)) : undefined;
    if (!release) writeFileSync(join(f.home, name), '{"version":1,');
    try {
      await initializeProviders(f.service, f.home, { home: f.home, applications: join(f.home, 'apps'), keychain: f.keys }, line => lines.push(line));
      assert.ok(f.service.list().migration.failed.length);
      assert.doesNotThrow(() => f.service.snapshot());
      assert.ok(lines.some(line => line.includes('providers startup')));
    } finally { release?.(); }
  }
  const f = fixture(t, 'a'); await f.service.add(target, secret(), ['codex']);
  const path = join(f.home, 'provider-sync.json'), ledger = JSON.parse(readFileSync(path, 'utf8'));
  ledger.extension = { version: 2 }; ledger.records[0].extension = 'future';
  ledger.records[0].catalog.value[0].models[0].label = '长'.repeat(300);
  ledger.records[0].catalog.value[0].models[0].future = true;
  writeFileSync(path, JSON.stringify(ledger));
  const sync = new ProviderSync(f.home); sync.save();
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).records[0].extension, undefined);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).extension, undefined);
});

test('H2/L4：旧钥匙串纳入总期限取消后不写配置，免费账号不进入失败清单', async t => {
  const f = fixture(t, 'a'), raw = f.raw();
  (raw.accounts ??= {}).old = { kind: 'api', label: '旧供应商', agent: 'codex', baseUrl: 'https://api.example.test/v1', apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'old', '-w'] };
  // 免费号不读取命令，也不要求它有普通 API key。
  raw.accounts.free = { kind: 'api', label: '免费', agent: 'claude', free: 'xhz', baseUrl: 'http://127.0.0.1:9876/free/xhz', apiKeyCommand: ['/bin/cat', join(f.home, 'free/bridge-key')] };
  writeRaw(f.home, raw);
  const before = f.raw();
  let finish!: () => void, signal: AbortSignal | undefined;
  const service = new ApiProviders({ heyaHome: f.home, keychain: f.keys, changed() {}, legacyRead: async (_argv, _input, s) => {
    signal = s; await new Promise<void>(resolve => { finish = resolve; }); return { status: 0, stdout: secret() };
  } });
  t.after(() => service.close());
  const start = Date.now(); await service.adoptLegacy(20);
  assert.ok(Date.now() - start < 1000); assert.ok(signal?.aborted);
  assert.equal(service.list().sync.legacy.length, 1); assert.equal(service.list().sync.legacy[0]!.account, 'old');
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.raw(), before);
});

test('M3/L5：忙锁返回423；远端停用取key失败恢复pauses并显示忙重试', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const { id } = await a.service.add(target, secret(), ['codex']);
  const ab = await connect(t, a, b); await ab.pull();
  a.time(2000); await a.service.changeKey(id, secret()); a.service.setDisabled(id, true);
  let release!: () => void;
  let entered!: () => void;
  const fetching = new Promise<void>(resolve => { entered = resolve; });
  const pending = b.service.applyRemote(a.service.snapshot().snapshot, async () => {
    await new Promise<void>(resolve => { release = resolve; entered(); }); throw new Error('provider-busy');
  });
  await fetching;
  assert.equal((await b.service.provideKey('b', 'a', {})).status, 423);
  release(); await pending;
  assert.ok(accountsView(b.home).accounts.every(a => !a.disabled));
  assert.equal(b.service.list().sync.pending[0]?.reason, '对方忙，稍后自动重试');
});

test('M1/M4：同步通知不含uid或迁移文案；重复状态及待处理同步不落盘', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['codex']);
  const snapshot = a.service.snapshot().snapshot;
  await b.service.applyRemote(snapshot, async () => undefined);
  const path = join(b.home, 'provider-sync.json');
  for (let n = 0; n < 3; n++) { b.service.snapshot(); b.service.list(); await b.service.applyRemote(snapshot, async () => undefined); }
  assert.throws(() => statSync(path), { code: 'ENOENT' });
  const state = b.service.list().sync.pending[0]!;
  notifyProviderSync(b.store, 'test', state); notifyProviderSync(b.store, 'test', state);
  const notices = b.store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'local-alert:provider-sync:%'").all();
  assert.equal(notices.length, 1); assert.match(String(notices[0]!.content), /供应商/);
  assert.ok(!String(notices[0]!.content).includes(state.uid)); assert.ok(!String(notices[0]!.content).includes('没迁成'));
});

test('M3：真实peer取key遇到对方修改返回423，下一拍自动恢复且不报离线', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  const { id } = await a.service.add(target, secret(), ['codex']);
  const write = a.keys.write.bind(a.keys), next = secret();
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  a.keys.write = async (id, key) => { entered(); await new Promise<void>(resolve => { release = resolve; }); return write(id, key); };
  const changing = a.service.changeKey(id, next); await waiting;
  const ab = await connect(t, a, b); await ab.pull();
  assert.equal(b.service.list().sync.pending[0]?.reason, '对方忙，稍后自动重试');
  release(); await changing; a.keys.write = write;
  await ab.pull(); assert.equal(b.service.list().sync.pending.length, 0);
  assert.equal(await b.keys.read(Object.keys(b.raw().providers)[0]!), next);
});

test('H2：迁移与纳入共用期限，未知模型扩展应用后不会反写或反复重启', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  await a.service.add(target, secret(), ['codex']);
  const snapshot = a.service.snapshot().snapshot;
  const record = snapshot.records[0]!;
  Object.assign(record, { future: { version: 2 } });
  Object.assign(record.def.value, { futureName: '保留' });
  Object.assign(record.catalog.value[0]!.models[0]!, { futureCapability: true });
  const id = Object.keys(a.raw().providers)[0]!;
  await b.service.applyRemote(snapshot, async () => a.keys.read(id));
  const rev = b.service.snapshot().providersRev, changes = b.changes();
  for (let i = 0; i < 3; i++) { await b.service.applyRemote(snapshot, async () => a.keys.read(id)); assert.equal(b.service.snapshot().providersRev, rev); }
  assert.equal(b.changes(), changes);
  const saved = JSON.parse(readFileSync(join(b.home, 'provider-sync.json'), 'utf8'));
  assert.equal(saved.records[0].catalog.value[0].models[0].futureCapability, undefined);
  assert.equal(saved.records[0].def.value.futureName, undefined);
  const f = fixture(t, 'c'), raw = f.raw(), key = secret();
  raw.accounts = {
    migrating: { kind: 'api', label: '迁移', agent: 'codex', magpie: 'old', baseUrl: 'https://example.test', apiKeyCommand: ['/fake/bin/heya', 'magpie', 'key', 'old'] },
    adopting: { kind: 'api', label: '纳入', agent: 'codex', baseUrl: 'https://other.test', apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'old', '-w'] },
  };
  writeRaw(f.home, raw);
  const dir = join(f.home, '.config/magpie'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'providers.json'), JSON.stringify({ providers: [{ id: 'old', name: '测试', key, responses: 'https://example.test' }] }));
  const read = f.keys.read.bind(f.keys);
  let first = true, legacyReadCalled = false, signaled = false;
  f.keys.read = async id => { if (first) { first = false; await new Promise(resolve => setTimeout(resolve, 20)); } return read(id); };
  const service = new ApiProviders({ heyaHome: f.home, keychain: f.keys, changed() {}, legacyRead: async (_a, _i, signal) => new Promise((_resolve, reject) => {
    legacyReadCalled = true;
    signal!.addEventListener('abort', () => { signaled = true; reject(new Error('aborted')); }, { once: true });
  }) });
  t.after(() => service.close());
  const started = Date.now();
  // 并发负载下给迁移留出余量，确保真正进入纳入阶段后再验证共用期限取消。
  await initializeProviders(service, f.home, { home: f.home, applications: join(f.home, 'apps'), keychain: f.keys, timeoutMs: 600 }, () => {});
  assert.ok(Date.now() - started < 3000);
  assert.ok(legacyReadCalled, '应进入旧钥匙串纳入阶段');
  assert.ok(signaled, '共用期限耗尽后应中止纳入');
  assert.equal(service.list().sync.legacy.length, 1);
  assert.equal(f.raw().accounts.adopting.provider, undefined);
});

test('账户迁移保留预设、分工引用，清理重复密钥且重跑幂等', async t => {
  const f = fixture(t, 'a'), key = secret(), other = secret();
  const preferred = await f.service.add({ preset: 'deepseek' }, key, ['codex']);
  const duplicate = await f.service.add({ custom: { name: 'DeepSeek Claude', anthropic: 'https://api.deepseek.com/anthropic' } }, other, ['claude']);
  const raw = f.raw(), keep = preferred.id, drop = duplicate.id;
  const account = duplicate.accounts[0]!;
  const bound = Object.entries(raw.agents as Record<string, { accounts: Record<string, { credential: string }> }>).flatMap(([agent, def]) =>
    Object.entries(def.accounts).filter(([, value]) => value.credential === account).map(([id]) => `account:${agent}/${id}`))[0]!;
  const [agent, catalogId] = bound.slice('account:'.length).split('/');
  const pick = pickOf(agent!, catalogId!, '@default'), pickKey = makePickKey(pick);
  const put = f.store.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  put.run('main', pickKey);
  put.run('main:backups', JSON.stringify([pick]));
  put.run('lane:check', JSON.stringify({ primary: { kind: 'pick', pick }, backups: [pick] }));
  const lead = f.store.createAgentTask({ title: 'Lead', kind: 'claude', cwd: f.home, model: null, effort: null, outlet: 'test' }, () => 'test');
  const backup = f.store.createAgentTask({ title: 'Backup', kind: 'codex', cwd: f.home, model: null, effort: null, outlet: 'test',
    allow: JSON.stringify({ review: pickKey }) }, () => 'test');
  f.store.prepare('UPDATE agent_tasks SET lead=? WHERE id=?').run(pickKey, lead.id);
  setPause(f.store, bound, true, 1);
  setPause(f.store, `model:${pickKey}`, true, 1);
  raw.providers[drop].keyMasked = raw.providers[keep].keyMasked;
  writeRaw(f.home, raw);
  await f.keys.write(drop, key);
  await f.service.migrateIdentity();
  assert.deepEqual(Object.keys(f.raw().providers), [keep]);
  assert.equal(f.raw().accounts[account].provider, keep);
  const refs = accountReferences(f.store, f.raw().agents as Catalog, account);
  for (const expected of ['main', 'main:backups', 'lane:check', `task:${lead.id}`, `task:${backup.id}`]) assert.ok(refs.includes(expected), expected);
  const paused = f.store.prepare('SELECT target FROM pauses WHERE target=?');
  assert.ok(paused.get(bound));
  assert.ok(paused.get(`model:${pickKey}`));
  assert.equal(await f.keys.read(drop), undefined);
  assert.equal(await f.keys.read(keep), key);
  const settled = f.service.snapshot();
  assert.equal(settled.snapshot.retired?.length, 1);
  await f.service.migrateIdentity();
  assert.deepEqual(f.service.snapshot(), settled);
  for (const file of ['provider-sync.json', 'config.json', 'config.json.pre-provider-identity']) {
    const contents = readFileSync(join(f.home, file), 'utf8');
    assert.ok(!contents.includes(key) && !contents.includes(other));
  }
});

test('同预设不同密钥在两台分开，删除一个不传播到另一个', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), first = secret(), second = secret();
  const { id } = await a.service.add({ preset: 'deepseek' }, first, ['codex']);
  const retained = await b.service.add({ preset: 'deepseek' }, second, ['codex']);
  const ab = await connect(t, a, b), ba = await connect(t, b, a);
  await ab.pull(); await ba.pull();
  assert.equal(Object.keys(a.raw().providers).length, 2);
  assert.equal(Object.keys(b.raw().providers).length, 2);
  await a.service.remove(id);
  await ab.pull();
  assert.deepEqual(Object.keys(b.raw().providers), [retained.id]);
  assert.equal(await b.keys.read(retained.id), second);
});

test('双向同步同家不同官方地址同凭据，接口取并集并收敛', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  await a.service.add({ custom: { name: 'DeepSeek Claude', anthropic: 'https://api.deepseek.com/anthropic' } }, key, ['claude']);
  await b.service.add({ custom: { name: 'DeepSeek Codex', responses: 'https://api.deepseek.com/v1' } }, key, ['codex']);
  const ab = await connect(t, a, b), ba = await connect(t, b, a);
  for (let i = 0; i < 3; i++) { await ab.pull(); await ba.pull(); }
  for (const f of [a, b]) {
    const rows = f.service.list().providers;
    assert.ok(Array.isArray(rows));
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.agentsAvailable, ['claude', 'codex']);
  }
  const left = a.service.snapshot().snapshot, right = b.service.snapshot().snapshot;
  assert.deepEqual(left.records, right.records);
  assert.equal(right.retired?.length, 1);
  if (left.retired) assert.deepEqual(left.retired, right.retired);
});

test('账户迁移写配置失败，原配置和两份密钥仍可用，重跑完成', async t => {
  const f = fixture(t, 'a'), key = secret(), other = secret();
  const keep = (await f.service.add({ preset: 'deepseek' }, key, ['codex'])).id;
  const drop = (await f.service.add({ preset: 'deepseek' }, other, ['codex'])).id;
  await f.keys.write(drop, key);
  const raw = f.raw();
  const fingerprints = await readProviderKeys(raw, f.keys);
  await assert.rejects(migrateIdentities(f.home, f.keys, new ProviderSync(f.home), () => { throw new Error('write-error'); }, fingerprints), /write-error/);
  assert.deepEqual(f.raw(), raw);
  assert.equal(await f.keys.read(keep), key);
  assert.equal(await f.keys.read(drop), key);
  await f.service.migrateIdentity();
  assert.deepEqual(Object.keys(f.raw().providers), [keep]);
  assert.equal(await f.keys.read(drop), undefined);
  assert.equal(await f.keys.read(keep), key);
});

test('旧账本误对齐的 UID 由本机实际密钥拆开，旧 UID 的墓碑不会删除新账号', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), legacyUid = randomUUID();
  for (const [f, key] of [[a, secret()], [b, secret()]] as const) {
    await f.service.add({ preset: 'deepseek' }, key, ['codex']);
    const path = join(f.home, 'provider-sync.json'), ledger = JSON.parse(readFileSync(path, 'utf8'));
    const original = ledger.records[0];
    original.uid = legacyUid;
    delete original.key.value.fingerprint;
    ledger.ids = { [legacyUid]: 'deepseek' };
    ledger.applied = { [legacyUid]: original };
    writeFileSync(path, JSON.stringify(ledger, null, 2));
    await f.service.migrateIdentity();
  }
  assert.notEqual(a.service.snapshot().snapshot.records[0]!.uid, b.service.snapshot().snapshot.records[0]!.uid);
  const stale = structuredClone(a.service.snapshot().snapshot.records[0]!);
  stale.uid = legacyUid;
  delete stale.key.value.fingerprint;
  stale.deleted.value = true;
  await b.service.applyRemote({ version: 1, records: [stale] }, async () => undefined);
  assert.deepEqual(Object.keys(b.raw().providers), ['deepseek']);
  const ab = await connect(t, a, b); await ab.pull();
  assert.equal(Object.keys(b.raw().providers).length, 2);
});

for (const rivalRotates of [false, true]) {
  test(`未核验退役关系的离线端保留原账户（离线对端${rivalRotates ? '已' : '未'}独立换密钥）`, async t => {
    const a = fixture(t, 'a'), b = fixture(t, 'b'), initial = secret(), updated = secret();
    for (const f of [a, b]) await f.service.add({ preset: 'deepseek' }, initial, ['codex']);
    const [winner, stale] = a.service.snapshot().snapshot.records[0]!.uid < b.service.snapshot().snapshot.records[0]!.uid ? [a, b] : [b, a];
    await (await connect(t, stale, winner)).pull();
    assert.equal(winner.service.snapshot().snapshot.retired?.length, 1);
    await winner.service.changeKey('deepseek', updated);
    const independent = secret();
    if (rivalRotates) await stale.service.changeKey('deepseek', independent);
    await (await connect(t, winner, stale)).pull();
    const rows = Object.keys(stale.raw().providers);
    assert.equal(rows.length, 2);
    const keys = await Promise.all(rows.map(id => stale.keys.read(id)));
    assert.ok(keys.includes(updated));
    assert.ok(keys.includes(rivalRotates ? independent : initial));
  });
}

test('离线端从未核验目标 UID，收到目标墓碑后保留源账户', async t => {
  for (const rivalRotates of [false, true]) {
    const a = fixture(t, 'a'), b = fixture(t, 'b'), initial = secret();
    for (const f of [a, b]) await f.service.add({ preset: 'deepseek' }, initial, ['codex']);
    const [winner, stale] = a.service.snapshot().snapshot.records[0]!.uid < b.service.snapshot().snapshot.records[0]!.uid ? [a, b] : [b, a];
    await (await connect(t, stale, winner)).pull();
    const independent = secret();
    if (rivalRotates) await stale.service.changeKey('deepseek', independent);
    await winner.service.remove('deepseek');
    await (await connect(t, winner, stale)).pull();
    assert.equal(Object.keys(stale.raw().providers).length, 1);
    assert.equal(await stale.keys.read('deepseek'), rivalRotates ? independent : initial);
  }
});

test('B 双端核验后保留较大 UID，冲突、轮换与重复重放按已确认方向生效', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  const { id } = await a.service.add({ preset: 'deepseek' }, key, ['codex']);
  await b.service.add({ preset: 'deepseek' }, key, ['codex']);
  const low = '00000000-0000-4000-8000-000000000001', high = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const local = { ...a.service.snapshot().snapshot.records[0]!, uid: low };
  const remote = { ...b.service.snapshot().snapshot.records[0]!, uid: high };
  const path = join(a.home, 'provider-sync.json'), ledger = JSON.parse(readFileSync(path, 'utf8'));
  Object.assign(ledger, { records: [local], ids: { [low]: id }, applied: { [low]: local } });
  writeFileSync(path, JSON.stringify(ledger));
  const retired = [{ uid: low, target: high, family: 'preset:deepseek', fingerprint: local.key.value.fingerprint! }];
  for (let attempt = 0; attempt < 2; attempt++) {
    await a.service.applyRemote({ version: 1, records: [remote], retired }, async () => key);
    const current = a.service.snapshot().snapshot;
    assert.deepEqual(current.records.map(row => row.uid), [high]);
    assert.deepEqual(current.retired, retired);
  }
  const reverse = { uid: high, target: low, family: retired[0]!.family, fingerprint: a.service.snapshot().snapshot.records[0]!.key.value.fingerprint! };
  await a.service.applyRemote({ version: 1, records: [local], retired: [reverse] }, async () => key);
  assert.deepEqual(a.service.snapshot().snapshot.retired, retired);
  const rotated = secret();
  await a.service.changeKey(id, rotated);
  const middle = a.service.snapshot().snapshot.records[0]!;
  const c = fixture(t, 'c');
  await c.service.add({ preset: 'deepseek' }, rotated, ['codex']);
  const next = c.service.snapshot().snapshot.records[0]!;
  retired.push({ uid: middle.uid, target: next.uid, family: 'preset:deepseek', fingerprint: middle.key.value.fingerprint! });
  assert.equal(await a.service.applyRemote({ version: 1, records: [next], retired }, async () => rotated), true);
  const tombstone = structuredClone(a.service.snapshot().snapshot.records[0]!);
  assert.equal(tombstone.uid, next.uid);
  assert.equal(await a.keys.read(id), rotated);
  tombstone.deleted.value = true;
  const restarted = new ApiProviders({ heyaHome: a.home, device: 'a', keychain: a.keys, changed() {} });
  t.after(() => restarted.close());
  assert.equal(new ProviderSync(a.home).retirementTarget(local), next.uid);
  await restarted.applyRemote({ version: 1, records: [tombstone], retired }, async () => undefined);
  assert.deepEqual(a.raw().providers, {});
  assert.equal(await a.keys.read(id), undefined);
});

test('A 墓碑和退役边按白名单应用、重启重写并转发', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), c = fixture(t, 'c'), key = secret(), extra = secret();
  const { id } = await a.service.add({ preset: 'deepseek' }, key, ['codex']);
  await b.service.add({ preset: 'deepseek' }, key, ['codex']);
  const source = a.service.snapshot().snapshot.records[0]!, incoming = b.service.snapshot().snapshot.records[0]!;
  const edge = { uid: source.uid, target: incoming.uid, family: 'preset:deepseek', fingerprint: source.key.value.fingerprint!, name: extra };
  const tombstone = structuredClone(incoming);
  tombstone.uid = randomUUID();
  tombstone.deleted.value = true;
  tombstone.def.value = { name: extra, endpoints: { responses: `https://example.test/${extra}` } };
  tombstone.catalog.value[0]!.models[0]!.label = extra;
  tombstone.key.value.keyMasked = extra;
  Object.assign(tombstone, { note: extra });
  Object.assign(tombstone.deleted.clock, { note: extra });

  const snapshot = { version: 1, records: [incoming, tombstone], retired: [edge] };
  assert.equal(await a.service.applyRemote(snapshot, async () => key), true);
  assert.equal(await a.keys.read(id), key);
  const path = join(a.home, 'provider-sync.json');
  const verify = () => {
    const contents = readFileSync(path, 'utf8'), ledger = JSON.parse(contents);
    assert.ok(!contents.includes(extra));
    assert.deepEqual(Object.keys(ledger.retired[0]).sort(), ['family', 'fingerprint', 'target', 'uid']);
    for (const stored of [ledger.records.find((row: typeof tombstone) => row.uid === tombstone.uid), ledger.applied[tombstone.uid]]) {
      assert.deepEqual(Object.keys(stored).sort(), ['agents', 'catalog', 'def', 'deleted', 'disabled', 'key', 'uid']);
      assert.deepEqual(Object.keys(stored.key.value).sort(), ['fingerprint', 'keyMasked', 'keyRev']);
      assert.deepEqual(stored.def.value, { name: 'Deleted', endpoints: { responses: 'https://deleted.invalid/v1' } });
      for (const group of ['def', 'agents', 'disabled', 'catalog']) assert.deepEqual(stored[group].clock, stored.deleted.clock);
    }
    return ledger;
  };
  const ledger = verify();
  for (const invalid of [{ ...edge, target: extra }, { ...edge, family: `address:https://example.test/${extra}` }]) {
    await assert.rejects(a.service.applyRemote({ version: 1, records: [], retired: [invalid] }, async () => undefined));
    assert.deepEqual(verify(), ledger);
  }
  ledger.records = ledger.records.map((row: typeof tombstone) => row.uid === tombstone.uid ? tombstone : row);
  ledger.applied[tombstone.uid] = tombstone;
  ledger.retired[0].name = extra;
  writeFileSync(path, JSON.stringify(ledger));
  const restarted = new ProviderSync(a.home);
  verify();
  assert.ok(!JSON.stringify(restarted.snapshot()).includes(extra));
  const link = await connect(t, a, c);
  await link.pull();
  const forwarded = JSON.parse(link.responses.find(response => response.includes(tombstone.uid))!);
  assert.deepEqual(Object.keys(forwarded.snapshot.records.find((row: typeof tombstone) => row.uid === tombstone.uid)).sort(), ['deleted', 'key', 'uid']);
  assert.deepEqual(Object.keys(forwarded.snapshot.retired[0]).sort(), ['family', 'fingerprint', 'target', 'uid']);
  assert.ok(link.responses.every(response => !response.includes(extra)));
  assert.equal(new ProviderSync(c.home).snapshot().records.find(row => row.uid === tombstone.uid)?.deleted.value, true);

  // 旧版只核验单端的退役边，以及它留下的待应用删除，都不能在升级后继续生效。
  const active = restarted.snapshot().records.find(row => !row.deleted.value)!;
  const old = verify();
  delete old.verifiedRetirements;
  old.aliases = { [randomUUID()]: active.uid };
  old.records = old.records.map((row: typeof active) => row.uid === active.uid
    ? { ...active, deleted: { ...active.deleted, value: true } } : row);
  old.retired[0].family = `address:https://example.test/${extra}`;
  writeFileSync(path, JSON.stringify(old));
  const upgraded = new ProviderSync(a.home).snapshot();
  assert.equal(upgraded.retired, undefined);
  const pending = new ProviderSync(a.home);
  assert.equal(upgraded.records.find(row => row.uid === active.uid)?.deleted.value, true);
  assert.equal(upgraded.records.some(row => !row.deleted.value), false);
  assert.equal(pending.id(active.uid), id);
  assert.equal(pending.applied(active.uid)?.deleted.value, false);
  assert.match(a.service.list().sync.pending.find(row => row.uid === active.uid)?.reason ?? '', /^待确认/);
  await a.service.migrateIdentity();
  assert.equal(await a.service.applyRemote({ version: 1, records: [old.records.find((row: typeof active) => row.uid === active.uid)!] }, async () => undefined), false);
  assert.ok(a.raw().providers[id]);
  assert.equal(await a.keys.read(id), key);
  assert.ok(!readFileSync(path, 'utf8').includes(extra));
});

test('B 同家不同凭据或未核验目标的退役关系拒收，本机账户和密钥保留', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret(), other = secret();
  const { id } = await a.service.add({ preset: 'deepseek' }, key, ['codex']);
  await b.service.add({ preset: 'deepseek' }, other, ['codex']);
  const source = a.service.snapshot().snapshot.records[0]!, target = b.service.snapshot().snapshot.records[0]!;
  const original = a.raw();
  const edge = { uid: source.uid, target: target.uid, family: 'preset:deepseek', fingerprint: source.key.value.fingerprint! };
  const unknown = { ...edge, target: randomUUID() };
  await a.service.applyRemote({ version: 1, records: [], retired: [unknown] }, async () => undefined);
  assert.deepEqual(a.raw(), original);
  await a.service.applyRemote({ version: 1, records: [target], retired: [edge] }, async () => other);
  assert.equal(a.service.snapshot().snapshot.retired, undefined);
  assert.equal(Object.keys(a.raw().providers).length, 2);
  assert.equal(await a.keys.read(id), key);
  const tombstone = structuredClone(target);
  tombstone.deleted.value = true;
  await a.service.applyRemote({ version: 1, records: [tombstone], retired: [edge] }, async () => undefined);
  assert.deepEqual(a.raw().providers, original.providers);
  assert.deepEqual(a.raw().accounts, original.accounts);
  assert.equal(await a.keys.read(id), key);
  const snapshot = a.service.snapshot();
  await a.service.applyRemote({ version: 1, records: [tombstone], retired: [edge, unknown] }, async () => undefined);
  assert.deepEqual(a.service.snapshot(), snapshot);
});

test('H2 拒收合法字段夹带的密钥，清理旧账本未知字段', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = randomBytes(16).toString('hex');
  await a.service.add(target, key, ['codex']);
  const snapshot = a.service.snapshot().snapshot, record = snapshot.records[0]!;
  const path = join(a.home, 'provider-sync.json'), old = JSON.parse(readFileSync(path, 'utf8'));
  old.records[0].note = key;
  old.applied[record.uid].catalog.value[0].models[0].note = key;
  writeFileSync(path, JSON.stringify(old));
  assert.ok(!JSON.stringify(a.service.snapshot()).includes(key));
  assert.ok(!readFileSync(path, 'utf8').includes(key));
  record.def.value.name = key;
  assert.equal(await b.service.applyRemote(snapshot, async () => key), false);
  assert.ok(!JSON.stringify(b.service.snapshot()).includes(key));
  assert.ok(!JSON.stringify(b.service.list()).includes(key));
  const rejected = join(b.home, 'provider-sync.json');
  assert.throws(() => statSync(rejected), { code: 'ENOENT' });
  // 重放旧实现已经落盘、但因夹带密钥而拒绝应用的 desired 记录。
  writeFileSync(rejected, JSON.stringify({ version: 1, device: 'b', clock: record.key.clock, records: [record],
    ids: { [record.uid]: 'rejected' }, applied: {},
    states: [{ uid: record.uid, state: 'key-pending', reason: 'waiting', at: 1 }] }));
  assert.deepEqual(b.service.snapshot().snapshot.records, []);
  assert.ok(!readFileSync(rejected, 'utf8').includes(key));
});

test('H3 激活后整理仅在配置变化时请求重启', async t => {
  const f = fixture(t, 'a'), key = secret();
  await f.service.add({ preset: 'deepseek' }, key, ['codex']);
  const { id: drop } = await f.service.add({ custom: { name: 'DeepSeek 官方', responses: 'https://api.deepseek.com/v1' } }, secret(), ['codex']);
  await f.keys.write(drop, key);
  const deps = { home: f.home, keychain: f.keys };
  let restarts = 0;
  const changed = () => { restarts++; };
  await finishCandidateProviders(f.service, f.home, deps, changed);
  assert.equal(restarts, 1);
  await finishCandidateProviders(f.service, f.home, deps, changed);
  assert.equal(restarts, 1);
  assert.deepEqual(Object.keys(f.raw().providers), ['deepseek']);
  assert.equal(await f.keys.read(drop), undefined);
});

test('M1 旧钥匙串项删除失败后，保留项换钥不阻塞清理', async t => {
  const f = fixture(t, 'a'), key = secret(), rotated = secret();
  await f.service.add({ preset: 'deepseek' }, key, ['codex']);
  const { id: drop } = await f.service.add({ custom: { name: 'DeepSeek 官方', responses: 'https://api.deepseek.com/v1' } }, secret(), ['codex']);
  await f.keys.write(drop, key);
  const remove = f.keys.delete.bind(f.keys);
  f.keys.delete = async id => { if (id === drop) throw new Error('模拟删除失败'); await remove(id); };
  await assert.rejects(f.service.migrateIdentity());
  assert.equal(await f.keys.read(drop), key);
  f.keys.delete = remove;
  await f.service.changeKey('deepseek', rotated);
  await f.service.migrateIdentity();
  assert.equal(await f.keys.read(drop), undefined);
  assert.equal(await f.keys.read('deepseek'), rotated);
});

test('M4 相同短凭据在独立账户使用不同随机盐', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = 'short-test-42';
  await a.service.add(target, key, ['codex']);
  await b.service.add(target, key, ['codex']);
  const first = a.service.snapshot().snapshot.records[0]!.key.value.fingerprint!;
  const second = b.service.snapshot().snapshot.records[0]!.key.value.fingerprint!;
  assert.match(first, /^s1\.[a-f0-9]{32}\.[a-f0-9]{48}$/);
  assert.notEqual(first.split('.')[1], second.split('.')[1]);
  assert.notEqual(first.split('.')[2], second.split('.')[2]);
});

test('M2 对端目录 ID 不同且主聊天在用时，保留本机选择并合入模型', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  await a.service.add({ preset: 'deepseek' }, key, ['codex']);
  const added = await b.service.add({ custom: { name: 'DeepSeek Alt', responses: 'https://api.deepseek.com/v1' } }, key, ['codex']);
  const local = Object.entries((b.raw().agents as Catalog).codex!.accounts).find(([, binding]) => binding.credential === added.accounts[0])!;
  const pick = makePickKey(pickOf('codex', local[0], '@default'));
  b.store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(pick);
  const remote = a.service.snapshot().snapshot.records[0]!;
  remote.catalog.value[0]!.agentId = 'remote-codex';
  remote.catalog.clock.ms += 100000;
  remote.uid = '00000000-0000-4000-8000-000000000001';
  assert.equal(await b.service.applyRemote({ version: 1, records: [remote] }, async () => key), true);
  assert.equal(b.raw().agents.codex.accounts[local[0]].credential, added.accounts[0]);
  assert.equal(b.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, pick);
  assert.deepEqual(b.service.list().sync.pending, []);
});

test('M3 已确认的远端订阅只关联本机匹配身份', () => {
  const identity = 'a'.repeat(64);
  const remote = { kind: 'chatgpt' as const, account: 'remote', label: 'ChatGPT', identity, signedIn: true };
  const local = { kind: 'chatgpt' as const, account: 'unknown', label: 'ChatGPT', signedIn: true };
  const status = { ...statusOf('there'), subscriptions: [remote] };
  const row = { name: 'there', mode: 'peer', reading: { receivedAt: 1000, status } } as ComputerRow;
  assert.deepEqual(elsewhere([local, { ...local, identity: 'b'.repeat(64) }], [row], 1000),
    [{ computer: 'there', kind: 'chatgpt', label: 'ChatGPT', identity, here: 'missing' }]);
  assert.equal(elsewhere([local, { ...local, account: 'same', identity }], [row], 1000)[0]?.localAccount, 'same');
  delete (status.subscriptions[0] as Partial<typeof remote>).identity;
  assert.equal(elsewhere([local], [row], 1000)[0]?.localAccount, 'unknown');
});

test('诊断配置合并 Claude 目录，保留 Codex 主聊天和旧模型选择', t => {
  const f = fixture(t, 'diagnosis');
  const diagnosis = process.env.HEYA_TEST_614_DIAGNOSIS;
  const raw = diagnosis ? JSON.parse(readFileSync(join(diagnosis, 'config-迁移后.json'), 'utf8')) : {
    agentCatalogVersion: 1, agent: { kind: 'codex', account: 'main' },
    accounts: {
      main: { kind: 'chatgpt', label: 'ChatGPT 订阅' },
      api: { kind: 'api', agent: 'claude', label: 'DeepSeek · Claude Code', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic' },
      'api-2': { kind: 'api', agent: 'codex', label: 'DeepSeek · Codex', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' },
      'api-3': { kind: 'api', agent: 'claude', label: 'DeepSeek 官方 · Claude Code', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/anthropic' },
    },
    providers: { deepseek: { name: 'DeepSeek' } },
    agents: {
      codex: { runner: 'codex', label: 'Codex', accounts: { 'api-2': { label: 'DeepSeek', credential: 'api-2', private: true, cost: 'metered', models: [{ id: '@default', label: '工具默认' }] } } },
      'claude-code': { runner: 'claude', label: 'Claude Code', accounts: {
        api: { label: 'DeepSeek', credential: 'api', private: true, cost: 'metered', models: [{ id: '@default', label: '工具默认' }] },
        'api-3': { label: 'DeepSeek 官方', credential: 'api-3', private: true, cost: 'metered', models: [{ id: 'deepseek-flash', label: 'Flash' }] },
      } },
    },
  };
  const main = makePickKey(pickOf('codex', 'api-2', '@default'));
  const old = pickOf('claude-code', 'api-3', 'deepseek-flash'), canonical = { ...old, account: 'api' };
  const put = f.store.prepare('INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES (?,?,1)');
  put.run('main', main);
  put.run('main:backups', JSON.stringify([old]));
  put.run('lane:check', JSON.stringify({ primary: { kind: 'pick', pick: old }, backups: [] }));
  setPause(f.store, 'account:claude-code/api-3', true, 42);
  setPause(f.store, `model:${makePickKey(old)}`, true, 43);
  assert.equal(mergeProviderBindings(raw, raw.providers), true);
  updateProviderPicks(f.store, raw.agents);
  assert.deepEqual(Object.keys(raw.agents['claude-code'].accounts), ['api']);
  assert.equal(raw.accounts.api.label, 'DeepSeek · Claude Code');
  assert.equal(raw.accounts['api-3'], undefined);
  assert.ok(raw.agents['claude-code'].accounts.api.models.some((model: { id: string }) => model.id === old.model));
  assert.equal(activeAgentConfig(raw, f.home).agent && (activeAgentConfig(raw, f.home).agent as { account: string }).account, 'api-2');
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, main);
  assert.deepEqual(JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='main:backups'").get()?.value)), [canonical]);
  assert.ok(f.store.prepare('SELECT 1 FROM pauses WHERE target=?').get('account:claude-code/api'));
  assert.ok(f.store.prepare('SELECT 1 FROM pauses WHERE target=?').get(`model:${makePickKey(pickOf('claude-code', 'api', old.model))}`));
});
