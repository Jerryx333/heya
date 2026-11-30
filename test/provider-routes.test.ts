// 设置 → AI's magpie routes  through the real
// AppChannel: a phone is refused on every one, this Mac's calls are checked field by field,
// the service's errors map to statuses, and no key comes back. The service is a stub here
// (test/provider-service.test.ts covers it).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { MemoryKeychain } from '../src/providers/keychain.ts';
import { fixture as syncFixture, target as syncTarget } from './provider-sync-fixture.ts';
import { ApiProviderError, ApiProviders } from '../src/providers/service.ts';
import { readConfig } from '../src/config/index.ts';
import { init } from '../src/setup/init.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-provider-routes-'));
  const store = new Store(join(home, 'heya.db')), now = 1000000;
  const seen: Array<[string, unknown[]]> = [];
  const record = (name: string, result: unknown = { ok: true }) => async (...args: unknown[]) => { seen.push([name, args]); return result; };
  const stub = {
    status: record('status', { found: true, source: 'friend' }), presets: record('presets', []), list: (...args: unknown[]) => { seen.push(['list', args]); return { providers: [], legacy: [], migration: { failed: [] } }; },
    migrate: record('migrate', { migrated: [], failed: [], message: 'magpie 里还有 0 家没接到 Agent，没搬' }),
    add: async (...args: unknown[]) => {
      seen.push(['add', args]);
      if ((args[0] as { preset?: string }).preset === 'deepseek') throw new ApiProviderError('exists', '已经有 DeepSeek', 'deepseek');
      return { id: 'relay', accounts: ['api'] };
    },
    changeKey: async (...args: unknown[]) => { seen.push(['changeKey', args]); throw new ApiProviderError('bad-key', '密钥不对：拉取模型清单被拒绝（401）'); },
    refreshModels: record('refreshModels', ['relay/a']), setAgents: record('setAgents'), remove: record('remove'),
    setDisabled: (...args: unknown[]) => { seen.push(['setDisabled', args]); },
  } as unknown as ApiProviders;
  const app = new AppChannel({ store, config: { port: 0 }, providers: stub, now: () => now, log: () => {} });
  const key = deviceKey(), device = 'm'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { app.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  async function call(method: string, pathname: string, body: unknown = {}, transport = 'local') {
    const text = body === undefined ? '' : JSON.stringify(body); let result!: { status: number; body: any };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ method, pathname, path: pathname, query: new URLSearchParams(), body: Buffer.from(text),
      via: ['local', 'unsigned'].includes(transport) ? 'local' : transport === 'relay' ? 'relay' : 'proxy', remoteAddress: transport === 'lan' ? '192.0.2.1' : '127.0.0.1', headers: {
        ...(transport === 'unsigned' ? {} : signedHeaders(key, method, pathname, { device, timestamp: now, body: text })),
        ...(transport === 'cf' ? { 'cf-ray': '' } : transport === 'relay' ? { 'x-forwarded-for': 'relay' } : {}),
      } }, response, new AbortController().signal);
    return result;
  }
  return { call, seen, stub, home };
}

const secret = () => `sk-${randomBytes(18).toString('hex')}`;
const ROUTES: Array<[string, string, unknown?]> = [
  ['POST', '/api/ai/providers/migrate'], ['GET', '/api/ai/presets'], ['GET', '/api/ai/providers'],
  ['POST', '/api/ai/providers', { preset: 'moonshot', key: 'KEY', agents: ['claude'] }], ['POST', '/api/ai/providers/relay/key', { key: 'KEY' }],
  ['POST', '/api/ai/providers/relay/sync-keep'], ['POST', '/api/ai/providers/relay/sync-delete'],
  ['POST', '/api/ai/providers/relay/sync-retry'], ['POST', '/api/ai/providers/relay/models'], ['POST', '/api/ai/providers/relay/agents', { agents: ['codex'] }],
  ['POST', '/api/ai/providers/relay/disable'], ['POST', '/api/ai/providers/relay/enable'], ['DELETE', '/api/ai/providers/relay'],
];

for (const transport of ['lan', 'cf', 'relay']) {
  test(`magpie routes: a phone through ${transport} is refused on every one, key never echoed`, async t => {
    const f = fixture(t), key = secret();
    for (const [method, path, body] of ROUTES) {
      const sent = body === undefined ? undefined : JSON.parse(JSON.stringify(body).replaceAll('KEY', key));
      const result = await f.call(method, path, sent, transport);
      assert.deepEqual(result, { status: 403, body: { error: 'local-only' } }, `${method} ${path}`);
    }
    assert.deepEqual(f.seen, []);
  });
}

test('magpie routes: this Mac reaches the service; bodies are checked field by field', async t => {
  const f = fixture(t), key = secret();
  assert.equal((await f.call('GET', '/api/ai/magpie', undefined)).status, 404);
  assert.equal((await f.call('POST', '/api/ai/magpie/install', undefined)).status, 404);
  const added = await f.call('POST', '/api/ai/providers', { custom: { name: 'My Relay', anthropic: 'http://127.0.0.1:1/anthropic' }, key, agents: ['claude'] });
  assert.deepEqual(added, { status: 200, body: { id: 'relay', accounts: ['api'] } });
  for (const body of [
    { preset: 'moonshot', key, agents: ['claude'], extra: 1 }, { preset: 'moonshot', key, agents: [] }, { preset: 'moonshot', key, agents: ['pi'] },
    { preset: 'moonshot', custom: { name: 'x', chat: 'http://x' }, key, agents: ['claude'] }, { preset: 'moonshot', key: 'has space', agents: ['claude'] },
    { custom: { name: 'x', chat: 'ftp://x' }, key, agents: ['claude'] }, { custom: { name: 'x', token: 'y' }, key, agents: ['claude'] },
  ]) {
    const result = await f.call('POST', '/api/ai/providers', body);
    assert.equal(result.status, 400, JSON.stringify(body).replaceAll(key, '…'));
    assert.ok(!JSON.stringify(result).includes(key));
  }
  assert.equal((await f.call('POST', '/api/ai/providers/relay/models', { force: true })).status, 400);
  assert.equal((await f.call('POST', '/api/ai/providers/relay/agents', { agents: ['claude', 'codex'] })).status, 200);
  assert.equal((await f.call('POST', '/api/ai/providers/relay/disable', undefined)).status, 200);
  assert.equal((await f.call('DELETE', '/api/ai/providers/relay', undefined)).status, 200);
  assert.equal((await f.call('DELETE', '/api/ai/providers/..', undefined)).status, 404);
  assert.deepEqual(f.seen.map(([name]) => name), ['add', 'setAgents', 'setDisabled', 'remove']);
});

test('magpie routes: service errors map to statuses, with the provider to use instead', async t => {
  const f = fixture(t), key = secret();
  const exists = await f.call('POST', '/api/ai/providers', { preset: 'deepseek', key, agents: ['codex'] });
  assert.deepEqual(exists, { status: 409, body: { error: 'exists', message: '已经有 DeepSeek', existing: 'deepseek' } });
  const bad = await f.call('POST', '/api/ai/providers/relay/key', { key });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'bad-key');
  assert.ok(!JSON.stringify([exists, bad]).includes(key));
});


test('GET providers with nine empty-key logins and two identical legacy readers returns one key row', async t => {
  const f = fixture(t);
  const ids = ['copilot', 'kiro', 'zcode', 'workbuddy', 'qoder-cn', 'trae-cn', 'codex', 'claude', 'qoder'];
  writeFileSync(join(f.home, 'providers.json'), JSON.stringify({ providers: ids.map(id => ({ id, key: '', keys: [] })) }));
  const apiKeyCommand = ['/bin/cat', '/tmp/example-api-key'];
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ accounts: {
    'anthropic-api': { kind: 'api', agent: 'claude', apiKeyCommand },
    'claude-direct': { kind: 'native-api', apiKeyCommand },
  } }));
  const service = new ApiProviders({ heyaHome: f.home, changed: () => {} });
  f.stub.list = () => service.list();
  const response = await f.call('GET', '/api/ai/providers', undefined);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.providers, []);
  assert.deepEqual(response.body.migration, { failed: [] });
  assert.equal(response.body.legacy.length, 1);
  assert.deepEqual(response.body.legacy[0].accounts.map((a: { account: string }) => a.account), ['anthropic-api', 'claude-direct']);
  assert.ok(!JSON.stringify(response.body).includes('example-api-key'));
});


test('真实服务路由：随机 key 添加、换 key、拉模型，返回和配置无明文', async t => {
  const f = fixture(t), first = secret(), next = secret(), logs: string[] = [];
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 }, agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' } }));
  const service = new ApiProviders({ heyaHome: f.home, keychain: new MemoryKeychain(), changed: () => {}, fetch: async () => Response.json({ data: [{ id: 'model' }] }) });
  f.stub.add = service.add.bind(service); f.stub.changeKey = service.changeKey.bind(service);
  f.stub.list = service.list.bind(service); f.stub.refreshModels = service.refreshModels.bind(service);
  t.mock.method(console, 'log', (...args: unknown[]) => logs.push(args.join(' ')));
  t.mock.method(console, 'error', (...args: unknown[]) => logs.push(args.join(' ')));
  const responses = [];
  responses.push(await f.call('POST', '/api/ai/providers', { custom: { name: 'Relay', anthropic: 'https://relay.test' }, key: first, agents: ['claude'] }));
  responses.push(await f.call('GET', '/api/ai/providers'));
  responses.push(await f.call('POST', '/api/ai/providers/relay/key', { key: next }));
  responses.push(await f.call('POST', '/api/ai/providers/relay/models'));
  responses.push(await f.call('GET', '/api/ai/providers'));
  assert.ok(responses.every(row => row.status === 200), JSON.stringify(responses));
  const output = JSON.stringify(responses) + readFileSync(join(f.home, 'config.json'), 'utf8') + logs.join('\n');
  for (const key of [first, next]) assert.ok(!output.includes(key));
});

test('桌面添加 DeepSeek 预设给 Codex 用时写入明确模型', async t => {
  const f = fixture(t), key = secret();
  init(f.home, { agent: 'codex', home: f.home });
  const probes: Array<[string, string, string | undefined]> = [];
  const service = new ApiProviders({
    heyaHome: f.home, keychain: new MemoryKeychain(), changed: () => {},
    fetch: async (url, options) => {
      const model = typeof options?.body === 'string' ? JSON.parse(options.body).model : undefined;
      probes.push([String(url), options?.method ?? 'GET', model]);
      return model === 'deepseek-flash' ? Response.json({ choices: [{}] }) : new Response(null, { status: 404 });
    },
  });
  f.stub.add = service.add.bind(service);
  const result = await f.call('POST', '/api/ai/providers', { preset: 'deepseek', key, agents: ['codex'] });
  assert.equal(result.status, 200);
  assert.deepEqual(probes, [
    ['https://api.deepseek.com/v1/models', 'GET', undefined],
    ['https://api.deepseek.com/v1/chat/completions', 'POST', 'deepseek-flash'],
  ]);
  const [credential] = result.body.accounts;
  const config = readConfig(f.home);
  const account = config.accounts?.[credential];
  assert.ok(account?.kind === 'api');
  assert.equal(account.smallModel, 'deepseek-flash');
  const row = Object.values(config.agents!.codex!.accounts).find(entry => entry.credential === credential);
  assert.deepEqual(row?.models.map(({ id, maker }) => [id, maker]), [['deepseek-flash', 'deepseek']]);
  assert.ok(!(JSON.stringify(result) + readFileSync(join(f.home, 'config.json'), 'utf8')).includes(key));
});

test('路由错误码表保持合同', async t => {
  const f = fixture(t);
  for (const [code, status] of Object.entries({ 'bad-key': 400, forbidden: 403, 'no-balance': 402, network: 502, other: 502, invalid: 400, 'not-found': 404, 'in-use': 409, config: 500, exists: 409 })) {
    f.stub.refreshModels = async () => { throw new ApiProviderError(code as ApiProviderError['code'], '测试失败'); };
    const response = await f.call('POST', '/api/ai/providers/relay/models');
    assert.equal(response.status, status); assert.equal(response.body.error, code);
  }
});


test('迁移重试路由只接受空对象，返回脱敏迁移结果', async t => {
 const f = fixture(t);
 assert.equal((await f.call('POST', '/api/ai/providers/migrate', { force: true })).status, 400);
 const result = await f.call('POST', '/api/ai/providers/migrate', {});
 assert.equal(result.status, 200);
 assert.deepEqual(result.body.failed, []);
 assert.deepEqual(f.seen, [['migrate', []]]);
});


test('同步重试：本机鉴权、空体、返回状态及无待处理 409', async t => {
  const f = fixture(t), path = '/api/ai/providers/relay/sync-retry';
  const sync = { pending: [], warnings: [], legacy: [], blocked: [] };
  f.stub.retrySync = async id => { f.seen.push(['retrySync', [id]]); return { id, sync }; };
  assert.equal((await f.call('POST', path, {}, 'unsigned')).status, 401);
  assert.equal((await f.call('POST', path, { force: true })).status, 400);
  assert.deepEqual(f.seen, []);
  assert.deepEqual(await f.call('POST', path), { status: 200, body: { id: 'relay', sync } });
  assert.deepEqual(f.seen, [['retrySync', ['relay']]]);
  f.stub.retrySync = async () => { throw new ApiProviderError('no-pending', '没有待处理的同步'); };
  assert.equal((await f.call('POST', path)).status, 409);
});


test('GET providers：来源电脑显示名已知才带 source', async t => {
  const f = fixture(t), a = syncFixture(t, 'a'), b = syncFixture(t, 'b');
  const key = secret();
  await a.service.add(syncTarget, key, ['codex']);
  let name: string | undefined = '书房 Mac';
  b.service.configureSync('b', () => ({ elsewhere: [], blocked: [] }), { name: () => name, retry: async () => {} });
  await b.service.applyRemote(a.service.snapshot().snapshot, async () => undefined);
  f.stub.list = () => b.service.list();
  const known = await f.call('GET', '/api/ai/providers');
  assert.equal(known.body.sync.pending[0].source, '书房 Mac');
  name = undefined;
  const unknown = await f.call('GET', '/api/ai/providers');
  assert.ok(!Object.hasOwn(unknown.body.sync.pending[0], 'source'));
  assert.ok(!JSON.stringify([known, unknown]).includes(key));
});

test('本机接口按原 UID 归档旧删除，重启后仍保留账号和密钥', async t => {
  const f = fixture(t), copy = syncFixture(t, 'old-deletion'), key = secret();
  const { id } = await copy.service.add(syncTarget, key, ['codex']);
  const [active] = copy.service.snapshot().snapshot.records;
  assert.ok(active);
  const path = join(copy.home, 'provider-sync.json');
  const disk = JSON.parse(readFileSync(path, 'utf8'));
  const uid = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const old = { ...active, uid, deleted: { ...active.deleted, value: true, clock: { ...active.deleted.clock, count: active.deleted.clock.count + 1 } } };
  disk.pendingConfirmations = [{
    state: { uid, state: 'confirmation-pending', reason: '待确认', at: 1 },
    deferred: { deletion: old, appliedKeyRev: active.key.value.keyRev },
  }];
  writeFileSync(path, JSON.stringify(disk));
  copy.service.close();

  const reopen = () => {
    const service = new ApiProviders({ heyaHome: copy.home, keychain: copy.keys, changed: () => assert.fail('归档不应改变账号') });
    f.stub.list = service.list.bind(service);
    f.stub.keepQuarantined = service.keepQuarantined.bind(service);
    f.stub.deletePendingProvider = service.deletePendingProvider.bind(service);
    t.after(() => service.close());
    return service;
  };
  const service = reopen();
  const list = '/api/ai/providers';
  const before = await f.call('GET', list);
  assert.equal(before.status, 200);
  const [pending] = before.body.sync.pending;
  assert.equal(pending.uid, uid);
  assert.equal(pending.archiveOnly, true);
  assert.equal((await f.call('POST', list + '/' + pending.id + '/sync-delete')).body.error, 'no-pending');
  assert.equal((await f.call('POST', list + '/' + id + '/sync-delete')).body.error, 'no-pending');
  const kept = await f.call('POST', list + '/' + pending.id + '/sync-keep');
  assert.equal(kept.status, 200);
  assert.deepEqual(kept.body.sync.pending, []);
  service.close();

  // Later binding evidence cannot revive an archived deletion.
  const archived = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(archived.pendingConfirmations[0].archived, true);
  archived.aliases = { ...archived.aliases, [uid]: active.uid };
  writeFileSync(path, JSON.stringify(archived));
  const restarted = reopen();
  assert.deepEqual((await f.call('GET', list)).body.sync.pending, []);
  assert.equal((await f.call('POST', list + '/' + pending.id + '/sync-keep')).body.error, 'no-pending');
  assert.equal(restarted.snapshot().snapshot.records[0]?.deleted.value, false);
  assert.equal(await copy.keys.read(id), key);
  assert.ok(!JSON.stringify([before, kept]).includes(key));
});
