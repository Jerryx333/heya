import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adoptLegacyKeychains, legacyKeyCommand } from '../src/providers/legacy-keychain.ts';
import { fixture } from './provider-sync-fixture.ts';
import { keyCommand } from '../src/providers/keychain.ts';
import { ApiProviders } from '../src/providers/service.ts';

test('旧钥匙串字面命令：有无account合格；shell、重排、附加参数均拒绝', () => {
  for (const argv of [['/usr/bin/security', 'find-generic-password', '-s', 'mistral-api', '-w'], keyCommand('old', 'old-service')]) assert.deepEqual(legacyKeyCommand(argv), argv);
  for (const argv of [['security', 'find-generic-password', '-s', 'x', '-w'], ['/bin/sh', '-c', 'security find-generic-password -s x -w'],
    ['/usr/bin/security', 'find-generic-password', '-a', 'x', '-s', 'y', '-w'], [...keyCommand('old'), 'login.keychain'],
    ['/usr/bin/security', 'find-generic-password', '-s', '-w', '-w'], ['/bin/cat', '/private/key']]) assert.equal(legacyKeyCommand(argv), undefined);
});

test('纳入保留账号名、旧key和pi local_only；地址按Agent推；备份、幂等、失败保留原样', async t => {
  const f = fixture(t, 'a'), key = randomBytes(32).toString('hex'), commands: string[][] = [];
  const legacy = ['/usr/bin/security', 'find-generic-password', '-s', 'mistral-api', '-w'];
  const raw = f.raw();
  raw.accounts = {
    mistral: { kind: 'api', agent: 'codex', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', apiKeyCommand: legacy },
    'claude-key': { kind: 'api', agent: 'claude', label: 'Claude API', baseUrl: 'https://api.example.test', apiKeyCommand: keyCommand('old', 'old-service') },
    custom: { kind: 'api', agent: 'codex', label: '脚本', baseUrl: 'https://api.example.test/v1', apiKeyCommand: ['/bin/cat', '/not-read'] },
  };
  raw.agents.pi = { runner: 'aiw', template: 'pi', label: 'pi', accounts: { mistral: { label: '本机pi', private: true, cost: 'metered',
    models: [{ id: 'model', label: 'model' }], run: { template: 'pi', local_only: true } } } };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  const run = async (argv: string[]) => { commands.push(argv); return { status: 0, stdout: `${key}\n` }; };
  const result = await adoptLegacyKeychains(f.home, f.keys, run);
  assert.equal(result.migrated.length, 2); assert.equal(result.failed.length, 2);
  assert.ok(result.failed.some(row => row.account === 'pi/mistral' && row.reason === 'Pi 的本机配置不同步'));
  assert.deepEqual(Object.keys(f.raw().accounts).sort(), ['claude-key', 'custom', 'mistral']);
  const provider = f.raw().accounts.mistral.provider;
  assert.equal(f.raw().providers[provider].endpoints.responses, raw.accounts.mistral.baseUrl);
  assert.equal(f.raw().providers[f.raw().accounts['claude-key'].provider].endpoints.anthropic, raw.accounts['claude-key'].baseUrl);
  assert.deepEqual(f.raw().agents.pi, raw.agents.pi);
  assert.equal(await f.keys.read(provider), key);
  assert.deepEqual(JSON.parse(readFileSync(join(f.home, 'config.json.pre-provider-sync'), 'utf8')), raw);
  await adoptLegacyKeychains(f.home, f.keys, run); assert.equal(commands.length, 2, '只读旧条目两次，不删旧项、不执行不合格命令');
  assert.ok(!readFileSync(join(f.home, 'config.json'), 'utf8').includes(key));
  const g = fixture(t, 'b'); writeFileSync(join(g.home, 'config.json'), JSON.stringify(raw));
  const failure = await adoptLegacyKeychains(g.home, g.keys, async () => { throw new Error(key); });
  assert.equal(failure.migrated.length, 0); assert.deepEqual(g.raw(), raw); assert.ok(!JSON.stringify(failure).includes(key));
});

test('服务的迁移重试包含旧钥匙串纳入结果，并安排一次空闲重启', async t => {
  const f = fixture(t, 'a'), key = randomBytes(32).toString('hex'); let changed = 0, reads = 0;
  const raw = f.raw(); raw.accounts = { mistral: { kind: 'api', agent: 'codex', label: 'Mistral', baseUrl: 'https://api.example.test/v1',
    apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'old-service', '-w'] } };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  const service = new ApiProviders({ heyaHome: f.home, keychain: f.keys, changed: () => { changed++; },
    migration: { home: f.home, applications: join(f.home, 'apps') }, legacyRead: async () => { reads++; return { status: 0, stdout: key }; } });
  const result = await service.migrate();
  assert.equal(result.migrated.length, 1); assert.equal(changed, 1); assert.equal(reads, 1);
  assert.equal(service.snapshot().snapshot.records.length, 1);
  assert.equal((await service.migrate()).migrated.length, 0); assert.equal(changed, 1); assert.equal(reads, 1);
  assert.ok(!JSON.stringify([result, service.list()]).includes(key));
});

test('首次引导密钥进入账户身份迁移，保留原凭据名和备份读取路径', async t => {
  const f = fixture(t, 'a'), key = randomBytes(32).toString('hex');
  const path = join(f.home, 'agent-api-key-123456abcdef');
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  const raw = f.raw();
  raw.accounts = { main: { kind: 'api', agent: 'codex', label: '首次引导', baseUrl: 'https://api.deepseek.com/v1',
    apiKeyCommand: ['/bin/cat', path] } };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  await f.service.adoptLegacy();
  await f.service.migrateIdentity();
  const id = f.raw().accounts.main.provider;
  assert.equal(await f.keys.read(id), key);
  assert.deepEqual(JSON.parse(readFileSync(join(f.home, 'config.json.pre-provider-sync'), 'utf8')), raw);
  assert.ok(readFileSync(path, 'utf8') === `${key}\n`);
  assert.match(f.service.snapshot().snapshot.records[0]!.key.value.fingerprint ?? '', /^s1\.[a-f0-9]{32}\.[a-f0-9]{48}$/);
  assert.ok(!readFileSync(join(f.home, 'provider-sync.json'), 'utf8').includes(key));
});

test('首次引导允许状态目录链接，拒绝密钥文件链接和目录外路径', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t, 'a'), outside = fixture(t, 'b');
  const home = join(outside.home, 'linked-home');
  symlinkSync(f.home, home);
  const name = 'agent-api-key-123456abcdef';
  const localKey = join(home, name), outsideKey = join(outside.home, name);
  const localLink = join(home, 'agent-api-key-123456aaaaaa'), outsideLink = join(home, 'agent-api-key-123456bbbbbb');
  const key = randomBytes(32).toString('hex');
  writeFileSync(localKey, key, { mode: 0o600 });
  writeFileSync(outsideKey, key, { mode: 0o600 });
  symlinkSync(name, localLink);
  symlinkSync(outsideKey, outsideLink);

  const raw = f.raw();
  raw.accounts = Object.fromEntries(Object.entries({ main: localKey, 'local-link': localLink, 'outside-link': outsideLink, 'outside-path': outsideKey }).map(([account, path]) =>
    [account, { kind: 'api', agent: 'codex', label: '首次引导', baseUrl: 'https://api.deepseek.com/v1', apiKeyCommand: ['/bin/cat', path] }]));
  writeFileSync(join(home, 'config.json'), JSON.stringify(raw));

  const commands: string[][] = [];
  const result = await adoptLegacyKeychains(home, f.keys, async argv => {
    commands.push(argv);
    return { status: 1, stdout: '' };
  });
  assert.deepEqual(commands, []);
  const accounts = f.raw().accounts;
  assert.equal(result.migrated.length, 1);
  assert.deepEqual(result.migrated, [accounts.main.provider]);
  assert.deepEqual(result.failed.map(row => row.account), ['local-link', 'outside-link', 'outside-path']);
  for (const { account } of result.failed) assert.deepEqual(accounts[account], raw.accounts[account]);
});
