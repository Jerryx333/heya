import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ApiProviders, ApiProviderError, accountInUse, classifyHttp, shownEndpoints } from '../src/providers/service.ts';
import { MemoryKeychain, keyCommand } from '../src/providers/keychain.ts';
import { validateAccounts, magpieCommand } from '../src/config/accounts.ts';
import { parseConfig } from '../src/config/index.ts';
import { validateProviders } from '../src/config/providers.ts';
import { pickKey } from '../src/agents/catalog.ts';
import { Store } from '../src/store/index.ts';
import { prepareCatalog, pickOf } from './catalog-fixture.ts';
import type { Catalog } from '../src/agents/types.ts';
import { maskKey } from '../src/providers/http.ts';
import { credentialFingerprint } from '../src/providers/identity.ts';
import { ProviderSync } from '../src/providers/sync.ts';
import { captureLocal } from '../src/providers/sync-local.ts';

const secret = () => `sk-${randomBytes(24).toString('hex')}`;
const target = { custom: { name: 'Relay', anthropic: 'https://relay.test/anthropic', responses: 'https://relay.test/v1' } };
const config = () => ({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 },
  seats: { cc: { adapter: 'claude', label: 'CC', private: true, cost: 'paid' }, cx: { adapter: 'codex', label: 'CX', private: true, cost: 'paid' } },
  seatRoles: { write: [], review: [], draft: [] }, agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' } });
function fixture(t: TestContext, keys = new MemoryKeychain()) {
  const home = mkdtempSync(join(tmpdir(), 'heya-providers-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'config.json'); writeFileSync(file, JSON.stringify(config()));
  let status = 200, changed = 0;
  const requests: Array<{ url: string; auth: string | null }> = [];
  const service = new ApiProviders({ heyaHome: home, keychain: keys, changed: () => { changed++; }, fetch: async (url, options) => {
    const headers = new Headers(options?.headers);
    requests.push({ url: String(url), auth: headers.get('authorization') ?? headers.get('x-api-key') });
    return status === 200 ? Response.json({ data: [{ id: 'model-a' }] }) : new Response('rejected', { status });
  } });
  return { home, file, service, keys, requests, changed: () => changed, status: (value: number) => { status = value; },
    raw: () => JSON.parse(readFileSync(file, 'utf8')), save: (raw: unknown) => writeFileSync(file, JSON.stringify(raw)) };
}
const code = (expected: string) => (error: unknown) => error instanceof ApiProviderError && error.code === expected;

test('添加逐个验证 Agent；一次配置写入；换 key、拉模型、删账号再删钥匙串', async t => {
  const f = fixture(t), key = secret(), next = secret();
  const added = await f.service.add(target, key, ['claude', 'codex']);
  assert.deepEqual(added, { id: 'relay', accounts: ['api', 'api-2'] });
  assert.deepEqual(f.requests.map(row => row.url), ['https://relay.test/anthropic/v1/models', 'https://relay.test/v1/models']);
  assert.equal(await f.keys.read('relay'), key);
  assert.equal(f.raw().providers.relay.keyMasked, maskKey(key));
  for (const name of added.accounts) assert.deepEqual(f.raw().accounts[name].apiKeyCommand, keyCommand('relay'));
  assert.equal(parseConfig(f.raw()).accounts?.api.kind, 'api');
  f.status(401);
  await assert.rejects(f.service.changeKey('relay', next), code('bad-key'));
  assert.equal(await f.keys.read('relay'), key);
  assert.equal(f.raw().providers.relay.keyMasked, maskKey(key));
  f.status(200); await f.service.changeKey('relay', next);
  assert.equal(await f.keys.read('relay'), next);
  assert.equal(f.raw().providers.relay.keyMasked, maskKey(next));
  assert.deepEqual(await f.service.refreshModels('relay'), ['relay/model-a']);
  assert.deepEqual(f.service.list().migration, { failed: [] });
  assert.equal(f.service.list().legacy.length, 0);
  await f.service.setAgents('relay', ['codex']);
  assert.deepEqual(Object.keys(f.raw().accounts), ['api-2']);
  const deleteKey = f.keys.delete.bind(f.keys), beforeDelete = f.changed();
  f.keys.delete = async id => { assert.deepEqual(f.raw().accounts, {}); assert.equal(f.changed(), beforeDelete, '删除钥匙串结束前不能通知 daemon 重启'); await deleteKey(id); };
  await f.service.remove('relay');
  assert.equal(await f.keys.read('relay'), undefined);
  assert.deepEqual(f.raw().providers, {});
  assert.ok(f.changed() >= 4);
});

test('添加验证失败不落盘；读回失败及配置失败均撤回钥匙串', async t => {
  for (const failure of ['probe', 'readback', 'config', 'write']) {
    const f = fixture(t), key = secret(), before = readFileSync(f.file, 'utf8');
    if (failure === 'probe') f.status(403);
    if (failure === 'config') f.save({ ...f.raw(), model: {} });
    if (failure === 'readback') {
      const read = f.keys.read.bind(f.keys); f.keys.read = async id => await read(id) === undefined ? undefined : 'wrong';
    }
    if (failure === 'write') {
      const write = f.keys.write.bind(f.keys); f.keys.write = async (id, value) => { await write(id, value); throw new Error(value); };
    }
    await assert.rejects(f.service.add(target, key, ['claude']), error => error instanceof ApiProviderError && !String(error).includes(key));
    assert.equal(await f.keys.read('relay'), undefined);
    assert.equal(f.raw().providers, undefined); assert.equal(f.raw().accounts, undefined);
    if (failure !== 'config') assert.equal(readFileSync(f.file, 'utf8'), before);
    assert.equal(f.changed(), 0);
  }
});

test('换 key 后配置写入失败恢复旧 key；不会覆盖同 id 的孤立钥匙串条目', async t => {
  const f = fixture(t), key = secret(), next = secret();
  await f.service.add(target, key, ['claude']);
  f.save({ ...f.raw(), model: {} });
  await assert.rejects(f.service.changeKey('relay', next), code('config'));
  assert.equal(await f.keys.read('relay'), key);
  assert.equal(f.raw().providers.relay.keyMasked, maskKey(key));
  const g = fixture(t); await g.keys.write('relay', key);
  await assert.rejects(g.service.add(target, next, ['claude']), code('config'));
  assert.equal(await g.keys.read('relay'), key);
});

test('在用拒删及拒绝移除 Agent；未知 id 拒绝，未绑定停启成功', async t => {
  const f = fixture(t); await f.service.add(target, secret(), ['claude', 'codex']);
  const raw = f.raw(); raw.seats.cc.account = 'api'; f.save(raw);
  assert.equal(accountInUse(f.home, 'api'), true);
  await assert.rejects(f.service.remove('relay'), code('in-use'));
  await assert.rejects(f.service.setAgents('relay', ['codex']), code('in-use'));
  assert.equal(Object.keys(f.raw().accounts).length, 2);
  delete raw.seats.cc.account; raw.accounts = {}; f.save(raw);
  f.service.setDisabled('relay', true); f.service.setDisabled('relay', false);
  await assert.rejects(f.service.remove('missing'), code('not-found'));
});

test('同一预设不同密钥分开，同家同密钥返回已有条目并补接口', async t => {
  const f = fixture(t), key = secret(), other = secret();
  await f.service.add({ preset: 'deepseek' }, key, ['claude']);
  const second = await f.service.add({ preset: 'deepseek' }, other, ['claude']);
  assert.notEqual(second.id, 'deepseek');
  const added = await f.service.add({ custom: { name: '同一家', responses: 'https://api.deepseek.com/other' } }, key, ['codex']);
  assert.equal(added.id, 'deepseek');
  assert.equal(added.accounts.length, 1);
  await assert.rejects(f.service.add({ preset: 'deepseek' }, key, ['codex']), code('exists'));
  assert.equal(Object.keys(f.raw().providers).length, 2);
  assert.equal(Object.values(f.raw().accounts).filter((a: any) => a.provider === 'deepseek').length, 2);
  await assert.rejects(f.service.changeKey(second.id, key), code('exists'));
  const before = f.requests.length;
  for (const custom of [
    { name: 'Chat', chat: 'https://relay.test' }, { name: 'Bad', anthropic: 'https://relay.test?key=x' },
    { name: 'Bad', anthropic: 'https://user:pass@relay.test' }, { name: key, anthropic: 'https://relay.test' },
  ]) await assert.rejects(f.service.add({ custom }, key, ['claude']), code('invalid'));
  assert.equal(f.requests.length, before);
});

test('随机 key 添加/换 key：配置、接口结果、日志和失败文本都不出现明文', async t => {
  const f = fixture(t), first = secret(), second = secret(), logs: string[] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => logs.push(args.join(' ')));
  t.mock.method(console, 'error', (...args: unknown[]) => logs.push(args.join(' ')));
  const added = await f.service.add(target, first, ['claude', 'codex']);
  const one = JSON.stringify(f.service.list());
  await f.service.changeKey(added.id, second);
  f.status(401);
  let failure = ''; try { await f.service.changeKey(added.id, first); } catch (error) { failure = String(error); }
  const output = [readFileSync(f.file, 'utf8'), JSON.stringify(added), one, JSON.stringify(f.service.list()), failure, ...logs].join('\n');
  assert.ok(!output.includes(first)); assert.ok(!output.includes(second));
  assert.ok(output.includes(maskKey(first))); assert.ok(output.includes(maskKey(second)));
});

test('新旧账号命令严格匹配；providers 校验及引用完整性', () => {
  const account = { kind: 'api', label: 'Relay', agent: 'claude', baseUrl: 'https://relay.test', provider: 'relay', apiKeyCommand: keyCommand('relay') };
  assert.equal(validateAccounts({ api: account })?.api.kind, 'api');
  const { provider: _, ...rest } = account;
  assert.equal(validateAccounts({ api: { ...rest, magpie: 'old', apiKeyCommand: magpieCommand('old') } })?.api.kind, 'api');
  for (const change of [ { magpie: 'old' }, { provider: '' }, { apiKeyCommand: keyCommand('other') },
    { apiKeyCommand: [...keyCommand('relay'), 'extra'] }, { apiKeyCommand: ['security', ...keyCommand('relay').slice(1)] },
    { apiKeyCommand: ['/bin/cat', '/tmp/key'] }, { apiKeyCommand: keyCommand('relay', 'wrong-service') } ])
    assert.throws(() => validateAccounts({ api: { ...account, ...change } }));
  const row = { name: 'Relay', keyMasked: '***', endpoints: { anthropic: 'https://relay.test' } };
  for (const providers of [[], { relay: { ...row, key: 'plaintext' } }, { relay: { ...row, keyMasked: 'plaintext' } },
    { relay: { ...row, endpoints: { anthropic: 'https://relay.test?k=x' } } }, { relay: { ...row, endpoints: {} } }])
    assert.throws(() => validateProviders(providers));
  assert.throws(() => parseConfig({ ...config(), accounts: { api: account } }), /reference providers/);
  assert.equal(parseConfig({ ...config(), providers: { relay: row }, accounts: { api: account } }).providers?.relay.name, 'Relay');
});

test('分类表和展示地址保持原合同', () => {
  for (const [status, body, expected] of [[401, '', 'bad-key'], [403, '', 'forbidden'], [402, '', 'no-balance'], [500, 'balance', 'no-balance'], [404, '', 'other']] as const)
    assert.equal(classifyHttp(status, body).code, expected);
  assert.deepEqual(shownEndpoints({ chat: 'https://user:pass@relay.test/v1?key=secret#fragment' }), { chat: 'https://relay.test/v1' });
});

test('余额按身份首次出现的位置显示能查余额的代表', async t => {
  const f = fixture(t), key = secret();
  const row = { keyMasked: maskKey(key), preset: 'deepseek' };
  f.save({ ...f.raw(), providers: {
    first: { ...row, name: '旧接口', endpoints: { chat: 'https://api.deepseek.com/legacy' } },
    separate: { keyMasked: '***', name: '独立供应商', endpoints: { chat: 'https://api.deepseek.com/v1' } },
    later: { ...row, name: '官方接口', endpoints: { chat: 'https://api.deepseek.com/v1' } },
  } });
  const fingerprint = credentialFingerprint(key);
  await f.keys.write('first', key);
  await f.keys.write('separate', secret());
  await f.keys.write('later', key);
  captureLocal(f.home, new ProviderSync(f.home, 'test'), undefined, undefined, [],
    undefined, new Map([['first', fingerprint], ['later', fingerprint]]));
  const service = new ApiProviders({ heyaHome: f.home, keychain: f.keys, changed: () => {},
    fetch: async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '12.34' }] }) });
  assert.deepEqual((await service.balances(1000)).map(({ provider, label, balance, error }) => [provider, label, balance, error]), [
    ['later', '官方接口', '¥12.34', undefined],
    ['separate', '独立供应商', '¥12.34', undefined],
  ]);
});

test('删除钥匙串失败保留可重试记录；并发写拒绝，余额总期限覆盖钥匙串', async t => {
  const f = fixture(t); await f.service.add(target, secret(), ['claude']);
  const remove = f.keys.delete.bind(f.keys);
  f.keys.delete = async () => { throw new Error('locked'); };
  await assert.rejects(f.service.remove('relay'), code('config'));
  assert.deepEqual(f.raw().accounts, {}); assert.ok(f.raw().providers.relay);
  f.keys.delete = remove; await f.service.remove('relay');
  assert.deepEqual(f.raw().providers, {});
  let release!: () => void;
  const waiting = new ApiProviders({ heyaHome: f.home, keychain: f.keys, changed: () => {}, fetch: async () => {
    await new Promise<void>(resolve => { release = resolve; }); return Response.json({ data: [] });
  } });
  const first = waiting.add(target, secret(), ['claude']);
  await assert.rejects(waiting.add(target, secret(), ['claude']), code('config'));
  release(); await first;
  f.keys.read = async () => new Promise(() => {});
  // Unsupported entries never call the blocked key reader.
  assert.equal((await waiting.balances(100))[0].error, 'unsupported');
  f.save({ ...f.raw(), providers: { deepseek: { name: 'DeepSeek', keyMasked: '***', endpoints: { chat: 'https://api.deepseek.com' } } } });
  await assert.rejects(waiting.balances(10), code('network'));
});


test('已切换的 Agent catalog：新增账号可被目录找到，停启列表同步，在用拒删', async t => {
  const f = fixture(t);
  const models = [{ id: '@default', label: '工具默认' }];
  const catalog: Catalog = { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    me: { label: 'Claude', credential: 'me', cost: 'subscription', private: true, models },
  } } };
  prepareCatalog(f.home, { catalog, accounts: { me: { kind: 'claude', label: 'Claude' } }, main: pickOf('claude-code', 'me', '@default') }).store.close();
  await f.service.add(target, secret(), ['claude']);
  assert.equal(f.raw().agents['claude-code'].accounts.api.credential, 'api');
  f.service.setDisabled('relay', true);
  let listed = f.service.list().providers; assert.ok(Array.isArray(listed)); assert.equal(listed[0].bound[0].disabled, true);
  f.service.setDisabled('relay', false);
  listed = f.service.list().providers; assert.ok(Array.isArray(listed)); assert.equal(listed[0].bound[0].disabled, false);
  const store = new Store(join(f.home, 'heya.db'));
  try {
    store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(pickKey(pickOf('claude-code', 'api', '@default')));
    await assert.rejects(f.service.remove('relay'), code('in-use'));
    store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(pickKey(pickOf('claude-code', 'me', '@default')));
  } finally { store.close(); }
  await f.service.remove('relay');
  assert.equal(f.raw().agents['claude-code'].accounts.api, undefined);
});


test('rename 后目录 fsync 失败：恢复原配置，添加撤回 key / 换 key 恢复旧值', async t => {
  for (const operation of ['add', 'change']) {
    const f = fixture(t), key = secret(), next = secret();
    if (operation === 'change') await f.service.add(target, key, ['claude']);
    const before = readFileSync(f.file, 'utf8'), original = fs.fsyncSync;
    let failed = false;
    const mock = t.mock.method(fs, 'fsyncSync', (fd: number) => {
      if (!failed && fs.fstatSync(fd).isDirectory()) { failed = true; throw new Error('simulated directory fsync failure'); }
      original(fd);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(operation === 'add' ? f.service.add(target, next, ['claude']) : f.service.changeKey('relay', next), code('config'));
    } finally { mock.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(failed, true); assert.equal(readFileSync(f.file, 'utf8'), before);
    assert.equal(await f.keys.read('relay'), operation === 'add' ? undefined : key);
  }
});
