import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ApiProviderError } from '../src/providers/service.ts';
import { retryProviders } from '../src/computers/providers.ts';
import { fixture, connect, target } from './provider-sync-fixture.ts';

const secret = () => `sk-${randomBytes(18).toString('hex')}`;
test('手动重试强制重拉快照与 key，仅应用选中供应商；未知或完成项 409', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), first = secret(), next = secret();
  const added = await a.service.add(target, first, ['codex']);
  await a.service.add({ custom: { name: 'Another', responses: 'https://other.example.test/v1' } }, secret(), ['codex']);
  await b.service.applyRemote(a.service.snapshot().snapshot, async () => undefined);
  const pending = b.service.list().sync.pending, id = pending[0]!.id!;
  const link = await connect(t, a, b);
  const paths: string[] = [], request = link.session.request.bind(link.session);
  t.mock.method(link.session, 'request', async (...args: Parameters<typeof request>) => { paths.push(args[1]); return request(...args); });
  let allowed = true;
  b.service.configureSync('b', () => ({ elsewhere: [], blocked: [] }), {
    name: peer => peer === 'a' ? '书房 Mac' : undefined,
    retry: (peer, uid) => retryProviders(b.service, 'b', peer, uid, {
      providerAllowed: () => allowed, session: async () => link.session,
    }),
  });
  await a.service.changeKey(added.id, next);
  const result = await b.service.retrySync(id);
  assert.deepEqual(paths, ['/api/computer/status', '/api/computer/providers-v4', '/api/computer/provider-key-v4']);
  assert.equal(await b.keys.read(id), next, '重新拉取后须使用最新 keyRev');
  assert.equal(result.sync.pending.length, 1);
  assert.equal(result.sync.pending[0]!.uid, pending[1]!.uid);
  assert.equal(result.sync.pending[0]!.source, '书房 Mac');
  for (const value of [id, 'unknown']) await assert.rejects(b.service.retrySync(value), (e: unknown) => e instanceof ApiProviderError && e.code === 'no-pending');
  allowed = false;
  await assert.rejects(b.service.retrySync(pending[1]!.id!), (e: unknown) => e instanceof ApiProviderError && e.code === 'network');
  assert.equal(paths.length, 3, '权限未通过不能发请求');
  assert.ok(!JSON.stringify(result).includes(first) && !JSON.stringify(result).includes(next));
});


test('钥匙串和配置失败手动重试，仍失败保留状态、恢复后清除', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'), key = secret();
  await a.service.add(target, key, ['codex']);
  const link = await connect(t, a, b);
  b.service.configureSync('b', () => ({ elsewhere: [], blocked: [] }), {
    name: () => '书房 Mac', retry: (peer, uid) => retryProviders(b.service, 'b', peer, uid, {
      providerAllowed: () => true, session: async () => link.session,
    }),
  });
  const write = b.keys.write.bind(b.keys);
  b.keys.write = async () => { throw new Error('test keychain unavailable'); };
  await link.pull();
  const id = b.service.list().sync.pending[0]!.id!;
  assert.equal((await b.service.retrySync(id)).sync.pending[0]!.state, 'keychain');
  b.keys.write = write;
  const path = join(b.home, 'config.json'), before = readFileSync(path, 'utf8');
  writeFileSync(path, JSON.stringify({ ...b.raw(), model: {} }));
  assert.equal((await b.service.retrySync(id)).sync.pending[0]!.state, 'config');
  writeFileSync(path, before);
  assert.deepEqual((await b.service.retrySync(id)).sync.pending, []);
  assert.equal(await b.keys.read(id), key);
});
