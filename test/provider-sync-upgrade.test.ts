import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test, type TestContext } from 'node:test';
import { ApiProviders } from '../src/providers/service.ts';
import { ProviderSync } from '../src/providers/sync.ts';
import { retirementFamily } from '../src/providers/sync-schema.ts';
import { connect, fixture } from './provider-sync-fixture.ts';

const repo = fileURLToPath(new URL('../', import.meta.url));
function archiveSource(commit: string) {
  const source = mkdtempSync(join(tmpdir(), 'provider-sync-old-code-'));
  after(() => rmSync(source, { recursive: true, force: true }));
  const archive = execFileSync('git', ['archive', commit, 'src', 'test', 'package.json'], { cwd: repo, maxBuffer: 32 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', source], { input: archive });
  symlinkSync(join(repo, 'node_modules'), join(source, 'node_modules'), 'junction');
  return (path: string) => pathToFileURL(join(source, path)).href;
}
const hasHistory = (commit: string) =>
  spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repo, stdio: 'ignore' }).status === 0;
const v3Source = hasHistory('cefee1e6') ? archiveSource('cefee1e6') : undefined;
const rollbackSource = hasHistory('254d1f71') ? archiveSource('254d1f71') : undefined;
const v3 = (v3Source && await import(v3Source('test/provider-sync-fixture.ts'))) as typeof import('./provider-sync-fixture.ts') | undefined;
const rollback = (rollbackSource && await import(rollbackSource('src/providers/sync.ts'))) as typeof import('../src/providers/sync.ts') | undefined;
const rollbackConfig = (rollbackSource && await import(rollbackSource('src/config/index.ts'))) as typeof import('../src/config/index.ts') | undefined;
const rollbackPeer = (rollbackSource && await import(rollbackSource('test/provider-sync-fixture.ts'))) as typeof import('./provider-sync-fixture.ts') | undefined;
const rollbackService = (rollbackSource && await import(rollbackSource('src/providers/service.ts'))) as typeof import('../src/providers/service.ts') | undefined;
const needsV3 = { skip: v3Source ? false : 'requires the historical v3 peer implementation' };
const needsRollback = { skip: rollbackSource ? false : 'requires the historical rollback binary behavior' };
const needsBoth = { skip: needsV3.skip || needsRollback.skip };
type Computer = ReturnType<typeof fixture>;

function upgrade(t: TestContext, old: Computer, inUse = () => false): Computer {
  old.service.close();
  const service = new ApiProviders({ heyaHome: old.home, device: old.device.signer.device, keychain: old.keys, changed() {}, inUse,
    fetch: async () => Response.json({ data: [{ id: 'model-1' }] }) });
  t.after(() => service.close());
  return { ...old, service };
}

const record = (computer: Computer) => computer.service.snapshot().snapshot.records[0]!;
const ledgerFile = (computer: Computer) => join(computer.home, 'provider-sync.json');
const ledger = (computer: Computer) => JSON.parse(readFileSync(ledgerFile(computer), 'utf8'));
const secret = () => `synth-${randomUUID()}`;

for (const alias of [true, false]) {
  test(`v3 账本升级后续跑删除（${alias ? '有别名' : '无别名'}）`, async t => {
    const owner = fixture(t, 'a'), receiver = fixture(t, 'b'), key = secret();
    await owner.service.add({ preset: 'deepseek' }, key, ['codex']);
    await receiver.service.add({ preset: 'deepseek' }, key, ['codex']);
    const active = record(owner), retired = record(receiver), uid = active.uid;
    const before = ledger(receiver), id = before.ids[retired.uid];
    await owner.service.remove('deepseek');
    writeFileSync(ledgerFile(receiver), JSON.stringify({
      ...before,
      verifiedRetirements: undefined,
      records: [{ ...record(owner), key: active.key }],
      ids: { [uid]: id },
      applied: { [uid]: active },
      aliases: alias ? { [retired.uid]: uid } : {},
      states: [{ uid, state: 'in-use', reason: 'in use', at: 1 }],
    }));

    const from = upgrade(t, owner);
    let busy = true;
    const to = upgrade(t, receiver, () => busy);
    assert.equal(record(to).uid, uid);
    assert.deepEqual(to.service.list().sync.pending.map(p => [p.uid, p.id, p.state]), [[uid, id, 'in-use']]);
    assert.equal(record(to).deleted.value, true);
    assert.equal(ledger(to).applied[uid].deleted.value, false);
    const link = await connect(t, from, to);
    assert.equal(await link.pull(), undefined);
    assert.equal(await to.keys.read(id), key);
    busy = false;
    assert.equal(await link.pull(), from.service.snapshot().providersRev);
    assert.deepEqual(to.raw().providers, {});
    assert.equal(await to.keys.read(id), undefined);
    assert.equal(new ProviderSync(to.home).applied(uid)?.deleted.value, true);

  });
}

// Old peers persisted an alias and, when available, its retirement proof.
function writeLegacyRetirement(owner: Computer, retired: ReturnType<typeof record>, proof = true) {
  const target = record(owner).uid;
  writeFileSync(ledgerFile(owner), JSON.stringify({
    ...ledger(owner),
    verifiedRetirements: undefined,
    aliases: { [retired.uid]: target },
    retired: proof ? [{ uid: retired.uid, target, family: retirementFamily(retired.def.value),
      fingerprint: retired.key.value.fingerprint }] : undefined,
  }));
}

for (const rotated of [false, true]) {
  test(`v3 退役源离线后回归（${rotated ? '独立换钥' : '原凭据世代'}）`, async t => {
    const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
    await a.service.add({ preset: 'deepseek' }, key, ['codex']);
    await b.service.add({ preset: 'deepseek' }, key, ['codex']);
    const [owner, offline] = record(a).uid < record(b).uid ? [a, b] : [b, a];
    const canonical = record(owner).uid, retired = structuredClone(record(offline));
    await owner.service.remove('deepseek');
    writeLegacyRetirement(owner, retired);
    const replacement = secret();
    if (rotated) await offline.service.changeKey('deepseek', replacement);
    const destination = upgrade(t, owner), source = upgrade(t, offline);
    const view = destination.service.snapshot().snapshot;
    assert.equal(view.retired, undefined);
    assert.ok(!JSON.stringify(view).includes(retired.uid));
    // Reopen after migration so the decision must come from disk.
    const reopened = upgrade(t, destination);
    const link = await connect(t, source, reopened);
    assert.equal(await link.pull(), source.service.snapshot().providersRev);
    const sync = new ProviderSync(reopened.home);
    assert.equal(sync.snapshot().records.find(row => row.uid === canonical)?.deleted.value, true);
    const id = sync.id(retired.uid);
    if (rotated) {
      assert.ok(id && reopened.raw().providers[id]);
      assert.equal(await reopened.keys.read(id), replacement);
    } else {
      assert.equal(id, undefined);
      assert.deepEqual(reopened.raw().providers, {});
    }
    const hints = ledger(destination).legacyRetired;
    assert.ok(hints?.some((row: { uid: string; fingerprint: string }) => row.uid === retired.uid && row.fingerprint === retired.key.value.fingerprint));
  });
}

test('缺少源世代的旧别名保留为本机待确认线索', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  await a.service.add({ preset: 'deepseek' }, key, ['codex']);
  await b.service.add({ preset: 'deepseek' }, key, ['codex']);
  const [owner, offline] = record(a).uid < record(b).uid ? [a, b] : [b, a];
  const oldUID = record(offline).uid;
  const retired = record(offline);
  await owner.service.remove('deepseek');
  writeLegacyRetirement(owner, retired, false);
  const to = upgrade(t, owner), from = upgrade(t, offline);
  to.service.snapshot();
  const restarted = upgrade(t, to);
  const link = await connect(t, from, restarted);
  assert.equal(await link.pull(), from.service.snapshot().providersRev);
  assert.deepEqual(restarted.raw().providers, {});
  assert.equal(restarted.service.list().sync.pending[0]?.uid, oldUID);
  assert.match(restarted.service.list().sync.pending[0]?.reason ?? '', /^待确认/);
  assert.equal(new ProviderSync(restarted.home).id(oldUID), undefined);
  const before = link.responses.length;
  await link.pull();
  assert.equal(link.responses.length, before, 'same revision must not reopen the peer snapshot or key');
  const id = restarted.service.list().sync.pending[0]!.id!;
  await restarted.service.keepQuarantined(id);
  const reopened = upgrade(t, restarted);
  const again = await connect(t, from, reopened);
  assert.equal(await again.pull(), from.service.snapshot().providersRev);
  assert.equal(again.responses.length, 1);
  assert.deepEqual(reopened.service.list().sync.pending, []);
  await from.service.changeKey('deepseek', secret());
  assert.equal(await again.pull(), from.service.snapshot().providersRev);
  assert.equal(again.responses.length, 3, 'the new generation must be verified');
  assert.equal(reopened.service.list().sync.pending[0]?.uid, oldUID);
  assert.notEqual(reopened.service.list().sync.pending[0]?.id, id);
});

test('v3 旧退役关系接管墓碑时保留本机账户、引用与密钥待确认', needsBoth, async t => {
  const a = v3!.fixture(t, 'a'), b = v3!.fixture(t, 'b'), key = secret();
  await a.service.add({ preset: 'deepseek' }, key, ['codex']);
  await b.service.add({ preset: 'deepseek' }, key, ['codex']);
  const [owner, receiver] = record(a).uid < record(b).uid ? [a, b] : [b, a];
  const uid = record(owner).uid, oldUID = record(receiver).uid;
  await (await v3!.connect(t, receiver, owner)).pull();
  await owner.service.changeKey('deepseek', secret());
  await owner.service.remove('deepseek');
  receiver.running(true);
  await (await v3!.connect(t, owner, receiver)).pull();
  const before = ledger(receiver);
  assert.equal(before.aliases[oldUID], uid);
  assert.equal(before.states[0].state, 'in-use');
  assert.notEqual(before.applied[uid].key.value.keyRev, before.records.find((r: { uid: string }) => r.uid === uid).key.value.keyRev);
  // v3 在 begin 落盘、fail 写入在用状态之间退出，会留下 applying。
  writeFileSync(ledgerFile(receiver), JSON.stringify({ ...before, states: [], applying: [uid] }));
  const id = before.ids[uid], raw = receiver.raw();
  const from = upgrade(t, owner), to = upgrade(t, receiver);
  assert.equal(record(to).uid, uid);
  const oldSync = new rollback!.ProviderSync(to.home);
  assert.equal(oldSync.snapshot().records.find(row => row.uid === uid)?.deleted.value, false);
  assert.equal(oldSync.states().length, 0);
  const oldService = new rollbackService!.ApiProviders({ heyaHome: to.home, keychain: to.keys, changed() {} });
  t.after(() => oldService.close());
  const other = rollbackPeer!.fixture(t, 'rollback-peer');
  assert.equal(await (await rollbackPeer!.connect(t, { ...to, service: oldService }, other)).pull(), oldService.snapshot().providersRev);
  assert.equal(other.service.snapshot().snapshot.records.some(row => row.deleted.value), false);
  assert.equal(await to.keys.read(id), key);
  const reopened = upgrade(t, to);
  const link = await connect(t, from, reopened);
  assert.equal(await link.pull(), undefined);
  const view = reopened.service.list();
  assert.equal(view.sync.pending[0]?.state, 'confirmation-pending');
  assert.match(view.sync.pending[0]?.reason ?? '', /^待确认/);
  assert.deepEqual(reopened.raw(), raw);
  assert.equal(await reopened.keys.read(id), key);
  assert.deepEqual(reopened.service.snapshot().snapshot.records.map(r => [r.uid, r.deleted.value]), [[uid, true]]);
  await reopened.service.deletePendingProvider(id);
  assert.equal(reopened.service.list().sync.pending.length, 0);
  assert.equal(reopened.service.hasPendingSync(), false);
  assert.equal(await reopened.keys.read(id), undefined);
});

test('回滚副本接收旧端对齐 UID 后再升级，保留待确认和设置页删除入口', async t => {
  const copy = fixture(t, 'copy'), key = secret();
  const { id } = await copy.service.add({ preset: 'deepseek' }, key, ['codex']);
  const original = record(copy), uid = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const target = '11111111-1111-4111-8111-111111111111';
  const pending = ledger(copy);
  const applied = { ...original, uid };
  const deletion = { ...applied, deleted: { value: true, clock: { ...applied.deleted.clock, count: applied.deleted.clock.count + 1 } } };
  // Captured shape after a rollback peer aligns the UID: the active maps follow
  // the canonical UID, while the deferred confirmation still names the old UID.
  const canonical = { ...applied, uid: target };
  const aligned = {
    ...pending,
    records: [canonical], ids: { [target]: id }, applied: { [target]: canonical },
    aliases: { [uid]: target },
    pendingConfirmations: [{
      state: { uid, state: 'confirmation-pending', reason: '待确认', at: 1 },
      deferred: { deletion, appliedKeyRev: applied.key.value.keyRev },
    }],
  };
  const originalConfig = copy.raw();

  for (const scenario of ['missing-alias', 'missing-binding', 'applied-rotation', 'desired-rotation']) {
    const changed = structuredClone(aligned);
    if (scenario === 'missing-alias') delete (changed.aliases as Partial<typeof changed.aliases>)[uid];
    else if (scenario === 'missing-binding') delete (changed.ids as Partial<typeof changed.ids>)[target];
    else if (scenario === 'applied-rotation') changed.applied[target].key.value.keyRev = 'another-generation';
    else changed.records[0]!.key.value.keyRev = 'another-generation';
    writeFileSync(ledgerFile(copy), JSON.stringify(changed));
    assert.equal(new ProviderSync(copy.home).snapshot().records[0]?.deleted.value, false, scenario);
    const unresolved = upgrade(t, copy);
    const { pending } = unresolved.service.list().sync;
    assert.deepEqual(pending.map(row => [row.uid, row.archiveOnly]), [[uid, true]], scenario);
    assert.ok(unresolved.service.snapshot().snapshot.records.every(row => !row.deleted.value), scenario);
    assert.deepEqual(new ProviderSync(copy.home).unresolvedStates().map(row => row.uid), [uid], scenario);
    assert.equal(ledger(copy).pendingConfirmations[0].deferred.deletion.uid, uid, scenario);
    assert.equal(await copy.keys.read(id), key);
  }

  writeFileSync(ledgerFile(copy), JSON.stringify(aligned));
  const current = upgrade(t, copy);
  assert.deepEqual(current.service.list().sync.pending.map(row => [row.uid, row.id, row.state]), [[target, id, 'confirmation-pending']]);
  assert.equal(record(current).deleted.value, true);
  assert.equal(await current.keys.read(id), key);
  await current.service.deletePendingProvider(id);
  assert.deepEqual(current.service.list().sync.pending, []);
  assert.equal(await current.keys.read(id), undefined);

  writeFileSync(ledgerFile(copy), JSON.stringify(aligned));
  await copy.keys.write(id, key);
  writeFileSync(join(copy.home, 'config.json'), JSON.stringify(originalConfig));
  const rotating = upgrade(t, copy);
  assert.equal(rotating.service.list().sync.pending[0]?.canDelete, true);
  const replacement = secret();
  await rotating.service.changeKey(id, replacement);
  const afterRotation = upgrade(t, rotating);
  assert.equal(afterRotation.service.list().sync.pending[0]?.archiveOnly, true);
  await assert.rejects(afterRotation.service.deletePendingProvider(id), { code: 'no-pending' });
  assert.equal(await copy.keys.read(id), replacement);
});

test('同一快照的规范墓碑与旧源活动记录一起复核', async t => {
  const owner = fixture(t, 'owner'), offline = fixture(t, 'offline'), replica = fixture(t, 'replica');
  const key = secret();
  await owner.service.add({ preset: 'deepseek' }, key, ['codex']);
  await offline.service.add({ preset: 'deepseek' }, key, ['codex']);
  await (await connect(t, owner, replica)).pull();
  const source = record(offline);
  writeLegacyRetirement(replica, source);
  await owner.service.remove('deepseek');
  const to = upgrade(t, replica), tombstone = record(owner);
  assert.equal(await to.service.applyRemote({ version: 1, records: [source, tombstone] }, async () => key), true);
  assert.deepEqual(to.raw().providers, {});
  assert.deepEqual(to.service.snapshot().snapshot.records.map(r => [r.uid, r.deleted.value]), [[tombstone.uid, true]]);
});

test('v3 已对齐规范 UID，漏掉换钥后续跑删除', async t => {
  const owner = fixture(t, 'owner'), receiver = fixture(t, 'receiver');
  const key = secret();
  await owner.service.add({ preset: 'deepseek' }, key, ['codex']);
  await receiver.service.add({ preset: 'deepseek' }, key, ['codex']);
  const applied = record(owner), uid = applied.uid;
  const old = ledger(receiver), retiredUID = record(receiver).uid, id = old.ids[retiredUID];
  await owner.service.changeKey('deepseek', secret());
  const rotated = record(owner);
  await owner.service.remove('deepseek');
  writeFileSync(ledgerFile(receiver), JSON.stringify({
    ...old,
    verifiedRetirements: undefined,
    records: [{ ...record(owner), key: rotated.key }],
    applied: { [uid]: applied },
    ids: { [uid]: id },
    states: [{ uid, state: 'in-use', reason: 'in use', at: 1 }],
  }));
  const from = upgrade(t, owner);
  let busy = true;
  const to = upgrade(t, receiver, () => busy), upgraded = await connect(t, from, to);
  assert.equal(await upgraded.pull(), undefined);
  assert.equal(await to.keys.read(id), key);
  busy = false;
  assert.equal(await upgraded.pull(), from.service.snapshot().providersRev);
  assert.deepEqual(to.raw().providers, {});
  assert.equal(await to.keys.read(id), undefined);
});

test('254d1f71 读取已合并配置、退役账本并向旧版同伴同步，无迁移误删', needsRollback, async t => {
  const { keyCommand } = await import('../src/providers/keychain.ts');
  const old = rollbackPeer!.fixture(t, 'old'), other = rollbackPeer!.fixture(t, 'peer');
  const key = secret();
  await old.service.add({ preset: 'deepseek' }, key, ['claude']);
  const raw = old.raw();
  raw.providers.duplicate = { ...raw.providers.deepseek, preset: undefined };
  raw.accounts['api-3'] = { ...raw.accounts.api, provider: 'duplicate', apiKeyCommand: keyCommand('duplicate') };
  writeFileSync(join(old.home, 'config.json'), JSON.stringify(raw));
  await old.keys.write('duplicate', key);
  old.service.snapshot();
  const originalLedger = new rollback!.ProviderSync(old.home);
  const keepUID = originalLedger.uid('deepseek'), duplicateUID = originalLedger.uid('duplicate');
  assert.equal(originalLedger.snapshot().records.length, 2);
  assert.ok(keepUID && duplicateUID && keepUID !== duplicateUID);
  await (await rollbackPeer!.connect(t, old, other)).pull();

  const current = upgrade(t, old);
  await current.service.migrateIdentity(10_000, 'startup');
  assert.equal(await current.keys.read('duplicate'), undefined);
  assert.deepEqual(Object.keys(current.raw().providers), ['deepseek']);
  assert.equal(current.raw().accounts['api-3'], undefined);
  const edges = new ProviderSync(current.home).snapshot().retired;
  assert.equal(edges?.length, 1);
  const oldSync = new rollback!.ProviderSync(current.home);
  assert.equal(edges?.[0]?.target, oldSync.uid('deepseek'));
  assert.notEqual(edges?.[0]?.uid, edges?.[0]?.target);
  assert.deepEqual(oldSync.snapshot().records.map(row => row.deleted.value), [false]);
  const account = rollbackConfig!.readConfig(current.home).accounts?.api;
  assert.equal(account?.kind, 'api');
  assert.equal(account?.kind === 'api' && account.provider, 'deepseek');

  const service = new rollbackService!.ApiProviders({ heyaHome: current.home, keychain: current.keys, changed() {} });
  t.after(() => service.close());
  assert.equal(await (await rollbackPeer!.connect(t, { ...current, service }, other)).pull(), service.snapshot().providersRev);
  assert.equal(service.snapshot().snapshot.records.some(row => row.deleted.value), false);
  assert.equal(other.service.snapshot().snapshot.records.some(row => row.deleted.value), false);
  assert.equal(Object.keys(other.raw().providers).length, 1);
});
