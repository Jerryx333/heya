import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateProviders, migrateConfiguredProviders, migrationState, notifyMigration, migrationFailureView } from '../src/providers/migrate.ts';
import { MemoryKeychain, keyCommand } from '../src/providers/keychain.ts';
import { ApiProviders } from '../src/providers/service.ts';
import { writeRaw } from '../src/setup/account.ts';
import { prepareCatalog, pickOf } from './catalog-fixture.ts';
import { Store } from '../src/store/index.ts';

const secret = () => randomBytes(24).toString('hex');
function fixture(t: TestContext, ids = ['old', 'bad']) {
  const home = mkdtempSync(join(tmpdir(), 'migration-'));
  const heyaHome = join(home, 'heya'), dir = join(home, '.config', 'magpie');
  mkdirSync(heyaHome); mkdirSync(dir, { recursive: true });
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const file = join(heyaHome, 'config.json'), legacy = join(dir, 'providers.json');
  const accounts = Object.fromEntries(ids.map((id, n) => [`account-${n}`, { kind: 'api', agent: n % 2 ? 'codex' : 'claude',
    label: `名字 ${n}`, disabled: n % 2 === 1, magpie: id, baseUrl: 'https://example.test/v1', apiKeyCommand: ['/fake/bin/heya', 'magpie', 'key', id] }]));
  writeFileSync(file, JSON.stringify({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 }, agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' }, seats: { cc: { adapter: 'claude', label: 'CC', private: true, cost: 'paid' } }, seatRoles: { write: [], review: [], draft: [] }, accounts }));
  const key = secret(), keys = new MemoryKeychain();
  const providers = [{ id: 'new', name: '测试', was: ['old'], keys: ['', { value: key }], anthropic: 'https://example.test/v1', responses: 'https://example.test/v1' },
    { id: 'bad', name: '缺 key', keys: [], responses: 'https://example.test/v1' }, { id: 'unused', key, chat: 'https://example.test/v1' }];
  writeFileSync(legacy, JSON.stringify({ providers }));
  const notices: unknown[] = [];
  const deps = { heyaHome, home, applications: join(home, 'apps'), keychain: keys, notify: (failure: unknown) => notices.push(failure) };
  return { home, heyaHome, file, legacy, key, keys, providers, deps, notices, raw: () => JSON.parse(readFileSync(file, 'utf8')) };
}

test('迁移：keys/was 合并分组、保留账号字段、部分成功、备份不覆盖、重跑一致、未绑定不迁', async t => {
  const f = fixture(t, ['old', 'new', 'bad']), before = readFileSync(f.file, 'utf8');
  const result = await migrateProviders(f.deps);
  assert.deepEqual(result.migrated, ['new']); assert.equal(result.failed[0].reason, '这家没有 API 密钥');
  assert.equal(result.message, 'magpie 里还有 1 家没接到 Agent，没搬');
  assert.equal(readFileSync(`${f.file}.pre-1290`, 'utf8'), before);
  for (const name of ['account-0', 'account-1']) {
    const old = JSON.parse(before).accounts[name], actual = f.raw().accounts[name];
    assert.deepEqual(actual, { ...Object.fromEntries(Object.entries(old).filter(([k]) => k !== 'magpie')), provider: 'new', apiKeyCommand: keyCommand('new') });
  }
  assert.deepEqual(f.raw().accounts['account-2'], JSON.parse(before).accounts['account-2']);
  const saved = readFileSync(f.file, 'utf8'), legacy = readFileSync(f.legacy, 'utf8');
  const again = await migrateProviders(f.deps);
  assert.deepEqual(again.failed, result.failed); assert.deepEqual(again.migrated, []);
  assert.equal(readFileSync(f.file, 'utf8'), saved); assert.equal(readFileSync(f.legacy, 'utf8'), legacy);
  assert.equal(readFileSync(`${f.file}.pre-1290`, 'utf8'), before);
  assert.equal(await f.keys.read('unused'), undefined);
  const view = new ApiProviders({ heyaHome: f.heyaHome, keychain: f.keys, changed() {} }).list();
  assert.deepEqual(view.migration.failed, result.failed.map(migrationFailureView));
  assert.equal(view.migration.failed[0].reasonCode, 'missing-key');
  for (const text of [saved, before, JSON.stringify(result), JSON.stringify(view), JSON.stringify(f.notices), readFileSync(join(f.heyaHome, 'provider-migration.json'), 'utf8')]) {
    assert.ok(!text.includes(f.key));
  }
});

test('迁移：账号原有的 webSearch、smallModel 保留', async t => {
  const f = fixture(t, ['old', 'new']), raw = f.raw();
  raw.accounts['account-0'].smallModel = 'small-1'; Object.assign(raw.accounts['account-1'], { webSearch: false, smallModel: 'mini' });
  writeFileSync(f.file, JSON.stringify(raw));
  assert.deepEqual((await migrateProviders(f.deps)).migrated, ['new']);
  const { 'account-0': claude, 'account-1': codex } = f.raw().accounts;
  assert.equal(claude.provider, 'new'); assert.equal(claude.smallModel, 'small-1'); assert.ok(!('webSearch' in claude));
  assert.equal(codex.provider, 'new'); assert.equal(codex.webSearch, false); assert.equal(codex.smallModel, 'mini');
});

test('迁移：坏 JSON、缺文件、有绑定但缺条目都明确失败且原样留下', async t => {
  for (const condition of ['json', 'missing-file', 'missing-provider']) {
    const f = fixture(t, ['old']), before = readFileSync(f.file, 'utf8');
    if (condition === 'json') writeFileSync(f.legacy, `{${f.key}`);
    else if (condition === 'missing-file') rmSync(f.legacy);
    else writeFileSync(f.legacy, '{"providers":[]}');
    const result = await migrateProviders(f.deps);
    assert.equal(result.failed[0].reason, condition === 'json' ? '数据读不懂' : '没找到连接工具的数据');
    assert.equal(readFileSync(f.file, 'utf8'), before);
    assert.ok(!JSON.stringify(result).includes(f.key));
    assert.deepEqual((await migrateProviders(f.deps)).failed, result.failed);
  }
});

test('迁移：同 id 不同 key 不覆盖；相同 key 是断电重入；writeRaw 失败后可接上', async t => {
  const f = fixture(t, ['old']), before = readFileSync(f.file, 'utf8'), other = secret();
  await f.keys.write('new', other);
  assert.match((await migrateProviders(f.deps)).failed[0].reason, /另一把密钥/);
  assert.equal(await f.keys.read('new'), other); assert.equal(readFileSync(f.file, 'utf8'), before);
  await f.keys.write('new', f.key);
  const failed = await migrateProviders({ ...f.deps, write() { throw new Error(f.key); } });
  assert.equal(failed.failed[0].reason, '配置写入失败，请重试');
  assert.equal(readFileSync(f.file, 'utf8'), before); assert.equal(await f.keys.read('new'), f.key);
  assert.ok(!JSON.stringify(failed).includes(f.key));
  assert.deepEqual((await migrateProviders(f.deps)).migrated, ['new']);
  assert.deepEqual(migrationState(f.heyaHome), { failed: [] });
});

test('迁移：写完后报告失败也恢复配置；读回不一致和超时不改账号', async t => {
  for (const mode of ['write-after', 'readback', 'timeout']) {
    const f = fixture(t, ['old']), before = readFileSync(f.file, 'utf8');
    if (mode === 'readback') f.keys.write = async () => {};
    if (mode === 'timeout') f.keys.read = () => new Promise(resolve => setTimeout(() => resolve(undefined), 40));
    const result = await migrateProviders({ ...f.deps, timeoutMs: 10, ...(mode === 'write-after' ? {
      write: (home: string, raw: Parameters<typeof writeRaw>[1]) => { writeRaw(home, raw); throw new Error(f.key); },
    } : {}) });
    assert.equal(result.failed.length, 1); assert.equal(readFileSync(f.file, 'utf8'), before);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(readFileSync(f.file, 'utf8'), before);
  }
});

test('迁移提醒：跨重跑及重新建 Store 只入通知一次；结果不含随机 key', async t => {
  const f = fixture(t, ['bad']);
  const store = new Store(join(f.heyaHome, 'heya.db'));
  const notify = (failure: Parameters<typeof notifyMigration>[2]) => notifyMigration(store, 'app:owner', failure);
  await migrateProviders({ ...f.deps, notify }); await migrateProviders({ ...f.deps, notify });
  assert.equal((store.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n, 1);
  const output = JSON.stringify(store.db.prepare('SELECT content FROM outbox').all());
  assert.ok(output.includes('这家没有 API 密钥'));
  assert.ok(!output.includes(f.key)); store.close();
  const reopened = new Store(join(f.heyaHome, 'heya.db'));
  try {
    await migrateProviders({ ...f.deps, notify: failure => notifyMigration(reopened, 'app:owner', failure) });
    assert.equal((reopened.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n, 1);
  } finally { reopened.close(); }
});


test('已切换名录：迁移保留凭据名、label、历史 disabled、暂停与主模型选择', async t => {
  const f = fixture(t, ['old']);
  const credential = f.raw().accounts['account-0']; credential.disabled = true;
  const prepared = prepareCatalog(f.heyaHome, { accounts: { 'account-0': credential }, main: pickOf('claude-code', 'account-0', '@default'),
    catalog: { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
      'account-0': { label: credential.label, credential: 'account-0', cost: 'metered', private: true, models: [{ id: '@default', label: '工具默认' }] },
    } } } });
  const choices = prepared.store.db.prepare('SELECT * FROM agent_choice ORDER BY key').all();
  const agents = f.raw().agents;
  try {
    const result = await migrateProviders(f.deps);
    assert.deepEqual(result.failed, []); assert.deepEqual(result.migrated, ['new']);
    assert.deepEqual(f.raw().agents, agents); assert.equal(f.raw().accounts['account-0'].disabled, true);
    assert.deepEqual(prepared.store.db.prepare('SELECT * FROM agent_choice ORDER BY key').all(), choices);
  } finally { prepared.store.close(); }
});

test('钥匙串等待期间配置被修改：不覆盖，重跑采用新配置；读取异常不泄漏 key', async t => {
  const f = fixture(t, ['old']);
  const read = f.keys.read.bind(f.keys);
  let changed = false;
  f.keys.read = async id => {
    if (!changed) { changed = true; const raw = f.raw(); raw.accounts['account-0'].label = '新叫法'; writeFileSync(f.file, JSON.stringify(raw)); }
    return read(id);
  };
  assert.equal((await migrateProviders(f.deps)).failed[0].reason, '配置写入失败，请重试');
  assert.equal(f.raw().accounts['account-0'].label, '新叫法');
  assert.equal(f.raw().accounts['account-0'].magpie, 'old');
  assert.deepEqual((await migrateProviders(f.deps)).failed, []);
  const bad = fixture(t, ['old']);
  bad.keys.read = async () => { throw new Error(bad.key); };
  const result = await migrateProviders(bad.deps);
  assert.equal(result.failed[0].reason, '钥匙串读写失败');
  assert.ok(!JSON.stringify([result, bad.notices, migrationState(bad.heyaHome)]).includes(bad.key));
});


test('手动 CLI 重试：失败退出 1，通知去重，stdout 只有脱敏迁移结果', t => {
  const f = fixture(t, ['bad']);
  for (let i = 0; i < 2; i++) {
    const result = spawnSync(process.execPath, ['src/cli.ts', 'provider', 'migrate'], {
      env: { PATH: process.env.PATH, HOME: f.home, HEYA_HOME: f.heyaHome }, encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(result.status, 1, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.failed[0].reason, '这家没有 API 密钥');
    assert.ok(!JSON.stringify(result).includes(f.key));
  }
  const store = new Store(join(f.heyaHome, 'heya.db'));
  try { assert.equal((store.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n, 1); }
  finally { store.close(); }
});

test('服务重试复用写锁，部分成功后通知后台刷新，列表带出失败', async t => {
  const f = fixture(t);
  let changed = 0;
  const service = new ApiProviders({ heyaHome: f.heyaHome, keychain: f.keys, migration: { home: f.home, applications: join(f.home, 'apps') }, changed() { changed++; } });
  const result = await service.migrate();
  assert.deepEqual(result.migrated, ['new']); assert.equal(changed, 1);
  assert.deepEqual(service.list().migration.failed, result.failed);
  await service.migrate(); assert.equal(changed, 1);
});


test('断电在配置提交与失败记录清理之间：启动按 magpie 字段清掉旧错误，不再查旧数据', async t => {
  const f = fixture(t, ['old']);
  await migrateProviders(f.deps);
  writeFileSync(join(f.heyaHome, 'provider-migration.json'), JSON.stringify({ failed: [{ id: 'new', name: '旧失败', reason: '钥匙串读写失败', at: '2026-11-23T00:00:00Z' }] }));
  rmSync(f.legacy);
  f.keys.read = async () => assert.fail('无旧绑定，不应再读钥匙串');
  assert.deepEqual(await migrateConfiguredProviders(f.heyaHome, f.deps), { failed: [], migrated: [] });
  assert.deepEqual(migrationState(f.heyaHome), { failed: [] });
  assert.ok(readFileSync(`${f.file}.pre-1290`, 'utf8').includes('magpie'));
});
