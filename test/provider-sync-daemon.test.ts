import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { daemon } from '../src/daemon/index.ts';
import { windowsTrialState } from '../src/daemon/relay-fallback.ts';
import { RESTART_DUE } from '../src/daemon/restart-queue.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { maskKey } from '../src/providers/http.ts';
import { MemoryKeychain } from '../src/providers/keychain.ts';
import type { SyncRecord } from '../src/providers/sync.ts';
import { pickOf, prepareCatalog } from './catalog-fixture.ts';
import { homeWithConfig, waitFor } from './prelaunch-helpers.ts';
import { replyingHerdr } from './replying-herdr.ts';

test('Mac 无 Host 后台先服务，慢 scrypt 分批保存并在重启后续跑', { skip: process.platform === 'win32', timeout: 20_000 }, async t => {
  const keys = new MemoryKeychain();
  const providers = Object.fromEntries(await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const id = `fixture-${i}`, key = `synth-${randomUUID()}`;
    await keys.write(id, key);
    return [id, { name: `Fixture ${i}`, endpoints: { responses: 'https://api.example.test/v1' }, keyMasked: maskKey(key) }];
  })));
  const home = homeWithConfig({ providers });
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const native = crypto.scrypt;
  let hashes = 0, releaseFirst: (() => void) | undefined, reachedSecondBatch = false;
  const mock = t.mock.method(crypto, 'scrypt', (key: string, salt: Buffer, length: number, callback: (error: Error | null, result: Buffer) => void) => {
    hashes++;
    if (hashes === 1) { releaseFirst = () => native(key, salt, length, callback); return; }
    if (hashes === 9) { reachedSecondBatch = true; return; } // 停机时取消尚未保存的这一批。
    native(key, salt, length, callback);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });

  const fingerprints = () => {
    const { records } = JSON.parse(readFileSync(join(home, 'provider-sync.json'), 'utf8')) as { records: SyncRecord[] };
    return new Map(records.filter(row => row.key.value.fingerprint).map(row => [row.uid, row.key.value.fingerprint]));
  };
  let receives = 0;
  async function boot(check: () => Promise<void>) {
    const before = new Set(process.listeners('SIGTERM'));
    let failure: unknown;
    const running = daemon(home, { providerMigration: { keychain: keys, home, applications: join(home, 'apps') },
      channel: () => ({ async receive() { receives++; }, async send() { return {}; }, stop() {} }) });
    const observed = running.catch(error => { failure = error; });
    try {
      await waitFor(() => process.listeners('SIGTERM').some(listener => !before.has(listener)) || failure, 4000);
      if (failure) throw failure;
      await check();
    } finally {
      const stop = process.listeners('SIGTERM').find(listener => !before.has(listener)) as (() => void) | undefined;
      stop?.();
      await observed;
    }
    if (failure) throw failure;
  }

  let checkpoint: ReturnType<typeof fingerprints>;
  await boot(async () => {
    await waitFor(() => releaseFirst && receives > 0, 4000);
    assert.equal(hashes, 1);
    assert.equal(fingerprints().size, 0);
    releaseFirst!();
    await waitFor(() => reachedSecondBatch);
    checkpoint = fingerprints();
    assert.equal(checkpoint.size, 8);
  });
  assert.deepEqual(fingerprints(), checkpoint!);
  const served = receives;
  await boot(async () => {
    await waitFor(() => receives > served && fingerprints().size === 10);
    assert.equal(hashes, 11);
    for (const [uid, value] of checkpoint!) assert.equal(fingerprints().get(uid), value);
  });
});

test('后台指纹挂起期间新增、换钥、删除，释放后续跑', async t => {
  const { fixture, target } = await import('./provider-sync-fixture.ts');
  const { writeFileSync } = await import('node:fs');
  const { ApiProviders } = await import('../src/providers/service.ts');
  const computer = fixture(t, 'fixture');
  const add = (name: string) => computer.service.add({ custom: { ...target.custom, name } }, randomUUID(), ['codex']);
  const a = await add('first'), b = await add('second'), c = await add('third');
  const path = join(computer.home, 'provider-sync.json');
  const ledger = JSON.parse(readFileSync(path, 'utf8'));
  for (const row of [...ledger.records, ...Object.values<SyncRecord>(ledger.applied)]) delete row.key.value.fingerprint;
  writeFileSync(path, JSON.stringify(ledger));
  const native = crypto.scrypt;
  let release: (() => void) | undefined;
  const mock = t.mock.method(crypto, 'scrypt', (...args: Parameters<typeof native>) => {
    if (!release) { release = () => native(...args); return; }
    native(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const controller = new AbortController();
  const service = new ApiProviders({ heyaHome: computer.home, device: 'fixture', keychain: computer.keys,
    changed() {}, fetch: async () => Response.json({ data: [{ id: 'model-1' }] }) });
  t.after(() => service.close());
  const running = service.migrateIdentity(controller.signal);
  try {
    await waitFor(() => release);
    const added = await service.add({ custom: { ...target.custom, name: 'fourth' } }, randomUUID(), ['codex']);
    const replacement = randomUUID();
    await service.changeKey(a.id, replacement);
    await service.remove(b.id);
    release!();
    await running;
    assert.equal(await computer.keys.read(a.id), replacement);
    assert.equal(await computer.keys.read(b.id), undefined);
    assert.ok(computer.raw().providers[added.id]);
    const view = service.list();
    assert.ok(Array.isArray(view.providers));
    assert.ok(service.snapshot().snapshot.records.find(row => row.uid === (view.providers as Array<{ id: string; uid?: string }>).find(row => row.id === c.id)?.uid)?.key.value.fingerprint);
  } finally {
    controller.abort();
    await running.catch(() => {});
  }
});

test('Mac 无重复供应商时首个接收早于慢密钥读取完成', { skip: process.platform === 'win32' }, async t => {
  const key = randomUUID(), keys = new MemoryKeychain();
  await keys.write('single', key);
  const home = homeWithConfig({ providers: { single: { name: '单一供应商', endpoints: { responses: 'https://single.example.test/v1' }, keyMasked: maskKey(key) } } });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const read = keys.read.bind(keys);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let reading = false, receives = 0, failure: unknown;
  keys.read = async id => { reading = true; await blocked; return read(id); };
  const before = new Set(process.listeners('SIGTERM'));
  const running = daemon(home, { providerMigration: { home, keychain: keys, applications: join(home, 'apps') },
    channel: () => ({ async receive() { receives++; }, async send() { return {}; }, stop() {} }) }).catch(error => { failure = error; });
  try {
    await waitFor(() => reading || failure, 4000);
    assert.ifError(failure);
    assert.ok(receives > 0);
  } finally {
    const stop = process.listeners('SIGTERM').find(listener => !before.has(listener)) as (() => void) | undefined;
    stop?.();
    release();
    await running;
  }
  assert.ifError(failure);
});

test('重复 DeepSeek 首启合并后持续服务，无账号重启', { skip: process.platform === 'win32', timeout: 205_000 }, async t => {
  const { setTimeout: delay } = await import('node:timers/promises');
  const { keyCommand } = await import('../src/providers/keychain.ts');
  const key = randomUUID();
  const source = process.env.HEYA_TEST_PROVIDER_UPGRADE_CONFIG;
  const evidence = source ? JSON.parse(readFileSync(source, 'utf8')) : undefined;
  const duplicate = evidence ? evidence.accounts['api-3'].provider as string : 'duplicate';
  const anthropic = 'https://api.deepseek.com/anthropic', responses = 'https://api.deepseek.com/v1';
  const rows = evidence?.providers ?? {
    deepseek: { preset: 'deepseek', name: 'DeepSeek', endpoints: { anthropic, responses, chat: responses } },
    [duplicate]: { name: 'DeepSeek', endpoints: { anthropic } },
  };
  const bindings = evidence?.accounts ?? {
    api: { kind: 'api', agent: 'claude', label: 'DeepSeek', provider: 'deepseek', baseUrl: anthropic },
    'api-2': { kind: 'api', agent: 'codex', label: 'DeepSeek', provider: 'deepseek', baseUrl: responses },
    'api-3': { kind: 'api', agent: 'claude', label: 'DeepSeek', provider: duplicate, baseUrl: anthropic },
  };
  // 保留事故配置的供应商和账号绑定，换掉原密钥、命令、运行时和渠道。
  const providers = Object.fromEntries(['deepseek', duplicate].map(id => {
    const { name, preset, endpoints } = rows[id];
    return [id, { name, preset, endpoints, keyMasked: maskKey(key) }];
  }));
  const accounts = Object.fromEntries(['api', 'api-2', 'api-3'].map(id => {
    const { kind, agent, label, provider, baseUrl, smallModel } = bindings[id];
    return [id, { kind, agent, label, provider, baseUrl, smallModel, apiKeyCommand: keyCommand(provider) }];
  }));
  const keys = new MemoryKeychain();
  for (const id of Object.keys(providers)) await keys.write(id, key);
  const home = homeWithConfig({ providers, accounts });
  const path = join(home, 'config.json');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const observed: string[] = [];
  t.mock.method(console, 'error', (line: unknown) => { if (line === 'accounts changed: restarting once idle') observed.push(line); });
  const before = new Set(process.listeners('SIGTERM'));
  let receives = 0;
  let ended = false;
  const originalCode = process.exitCode;
  const running = daemon(home, { providerMigration: { home, keychain: keys, applications: join(home, 'apps') },
    channel: () => ({ async receive() { receives++; }, async send() { return {}; }, stop() {} }) }).finally(() => { ended = true; });
  const settled = running.catch(() => {});
  try {
    await waitFor(() => ended || (receives > 0 && !JSON.parse(readFileSync(path, 'utf8')).accounts['api-3']));
    assert.equal(ended, false);
    assert.deepEqual(observed, []);
    const count = receives;
    await Promise.race([running, delay(process.env.HEYA_TEST_PROVIDER_UPGRADE_CONFIG ? 180_000 : 6_000, undefined, { ref: false })]);
    assert.equal(ended, false);
    assert.deepEqual(observed, []);
    assert.ok(receives > count);
    assert.equal(await keys.read(duplicate), undefined);
    const migrated = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(migrated.accounts.api.provider, 'deepseek');
    assert.equal(migrated.accounts['api-2'].provider, 'deepseek');
    assert.equal(migrated.accounts.api.smallModel, accounts['api-3']?.smallModel);
  } finally {
    const stop = process.listeners('SIGTERM').find(listener => !before.has(listener)) as (() => void) | undefined;
    stop?.();
    await settled;
    process.exitCode = originalCode;
  }
});

for (const fail of [false, true]) test(fail
  ? '665 Windows 候选主聊天初始化失败不报就绪，供应商数据保持原样'
  : '665 Windows 候选完整初始化后按旧协议就绪，激活后整理并空闲重启', async t => {
  const { keyCommand } = await import('../src/providers/keychain.ts');
  const key = randomUUID(), keys = new MemoryKeychain(), root = homeWithConfig(), home = join(root, 'heya');
  mkdirSync(home);
  writeFileSync(join(home, 'config.json'), readFileSync(join(root, 'config.json')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = readFileSync(join(home, 'config.json'), 'utf8');
  const url = 'https://api.deepseek.com/anthropic';
  const provider = { name: 'DeepSeek', endpoints: { anthropic: url }, keyMasked: maskKey(key) };
  const accounts = { api: { kind: 'api' as const, agent: 'claude' as const, label: 'DeepSeek', provider: 'deepseek', baseUrl: url, apiKeyCommand: keyCommand('deepseek') },
    duplicate: { kind: 'api' as const, agent: 'claude' as const, label: 'DeepSeek', provider: 'duplicate', baseUrl: url, apiKeyCommand: keyCommand('duplicate') } };
  const model = { id: '@default', label: '工具默认' };
  const binding = { label: 'DeepSeek', cost: 'metered' as const, private: true, models: [model] };
  prepareCatalog(home, { accounts, configAiw: false, main: pickOf('claude-code', 'duplicate', model.id),
    catalog: { 'claude-code': { runner: 'claude', label: 'Claude Code', accounts: {
      api: { ...binding, credential: 'api' }, duplicate: { ...binding, credential: 'duplicate' },
    } } },
    configExtra: { discord: JSON.parse(base).discord, providers: { deepseek: { ...provider, preset: 'deepseek' }, duplicate: provider } },
  }).store.close();
  const beforeTrial = readFileSync(join(home, 'config.json'), 'utf8');
  await keys.write('deepseek', key);
  await keys.write('duplicate', key);
  const activation = (active: string, pending: string | null) =>
    writeFileSync(join(root, 'active.json'), JSON.stringify({ active, pending, testing: pending !== null }), { mode: 0o600 });
  activation('stable', 'candidate');
  let ready = false, receives = 0, restarts = 0, bindingAtLoad: string | undefined, failure: unknown, stopped = false;
  let sendPrompt = false, replied = false;
  const hookFailures: unknown[] = [];
  t.mock.method(console, 'error', (line: unknown) => { if (line === 'accounts changed: restarting once idle') restarts++; });
  const originalCode = process.exitCode;
  const before = new Set(process.listeners('SIGTERM'));
  const run = (first: boolean) => daemon(home, {
    providerTrial: first ? windowsTrialState(home, 'candidate') : undefined,
    windowsService: value => { ready ||= value; },
    providerMigration: { home, keychain: keys, applications: join(home, 'apps') },
    channel: () => ({
      async receive(accept) {
        receives++;
        if (sendPrompt) {
          sendPrompt = false;
          await accept({ id: 'after-restart', requestId: 'discord:after-restart', authorId: '111', dm: true, content: '测试重启后的主聊天' }, 0);
        }
      },
      async send(message) { replied ||= message.content === 'agent reply'; return {}; },
      stop() {},
    }),
    herdr: config => {
      if (first && fail) throw new Error('fixture main runtime initialization failed');
      bindingAtLoad = config.account;
      return replyingHerdr(hookFailures)();
    },
  }).catch(error => { failure = error; }).finally(() => { stopped = true; });
  let running = run(true);
  const assertUnchanged = async () => {
    assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), beforeTrial);
    assert.equal(existsSync(join(home, 'provider-sync.json')), false);
    assert.ok(await keys.read('duplicate') === key);
    assert.equal(restarts, 0);
    assert.equal(receives, 0);
  };
  try {
    await waitFor(() => ready || stopped);
    if (fail) {
      assert.match(String(failure), /fixture main runtime initialization failed/);
      assert.equal(ready, false);
      await assertUnchanged();
      return;
    }
    assert.ifError(failure);
    assert.equal(bindingAtLoad, 'duplicate');
    // A mismatched active version, even with pending cleared, must not start migration.
    activation('stable', null);
    await delay(350);
    await assertUnchanged();
    activation('candidate', null);
    await waitFor(() => stopped || restarts > 0);
    assert.ifError(failure);
    assert.equal(restarts, 1);
    assert.equal(await keys.read('duplicate'), undefined);
    await waitFor(() => stopped);
    assert.ifError(failure);
    assert.equal(process.exitCode, RESTART_DUE);
    process.exitCode = originalCode;
    stopped = ready = false;
    sendPrompt = true;
    running = run(false);
    await waitFor(() => stopped || hookFailures.length > 0 || ready && replied);
    assert.deepEqual(hookFailures, []);
    assert.ifError(failure);
    assert.equal(stopped, false);
    assert.equal(bindingAtLoad, 'api');
    assert.equal(restarts, 1);
  } finally {
    const stop = process.listeners('SIGTERM').find(listener => !before.has(listener)) as (() => void) | undefined;
    stop?.();
    await running;
    process.exitCode = originalCode;
  }
});
