import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ComputerRoutes } from '../src/computers/routes.ts';
import { Directory } from '../src/computers/directory.ts';
import { signedHeaders } from '../src/computers/peer.ts';
import { rawPublic } from '../src/channels/app/relay.ts';
import { providerHandlers, pullProviders } from '../src/computers/providers.ts';
import { fixture, serve, statusOf, target } from './provider-sync-fixture.ts';
import { fakeRelay } from './computers-fixtures.ts';
import { elsewhere, subscriptionSummary, type Subscription } from '../src/providers/subscriptions.ts';
import type { LocalCli } from '../src/setup/local-cli.ts';
import type { AccountView } from '../src/setup/account.ts';

test('两条路由都执行：未签名401、吊销403、名单外401、非peer403、电脑关闭403、重放401', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b');
  let revoked = false, known = true, allowed = true;
  const routes = new ComputerRoutes({ status: () => statusOf('a'), peerKey: () => known ? { key: b.device.x963, revoked } : undefined,
    handlers: providerHandlers(a.service, 'a', () => allowed) });
  const call = serve(routes);
  for (const [method, path] of [['GET', '/api/computer/providers-v4'], ['POST', '/api/computer/provider-key-v4']]) {
    const body = method === 'POST' ? Buffer.from('{}') : Buffer.alloc(0);
    const request = () => ({ method: method!, path: path!, headers: signedHeaders(b.device.signer, method!, path!, body, Date.now()) });
    assert.equal((await call({ ...request(), headers: [] }, body)).status, 401);
    revoked = true; assert.equal((await call(request(), body)).status, 403); revoked = false;
    known = false; assert.equal((await call(request(), body)).status, 401); known = true;
    allowed = false; assert.equal((await call(request(), body)).status, 403); allowed = true;
    const signed = request(); await call(signed, body); assert.equal((await call(signed, body)).status, 401);
  }
  const oldPath = '/api/computer/providers';
  const oldHeaders = signedHeaders(b.device.signer, 'GET', oldPath, Buffer.alloc(0), Date.now());
  assert.equal((await call({ method: 'GET', path: oldPath, headers: oldHeaders }, Buffer.alloc(0))).status, 404);
  const identity = { account: 'u_test', device: 'a', deviceKey: a.device.der, hostKey: rawPublic(generateKeyPairSync('x25519').privateKey).toString('base64'), nodes: [] };
  mkdirSync(join(a.home, 'computers'), { recursive: true });
  writeFileSync(join(a.home, 'cloud-roster.json'), JSON.stringify({ v: 1, device: 'a', nodes: { n: { at: 1, seq: 1, devices: [{ id: 'b', kind: 'host', name: 'B', key: b.device.x963, revoked: false }] } } }));
  const directory = new Directory({ home: a.home, now: Date.now, identity: () => identity }); t.after(() => directory.stop());
  assert.equal(directory.providerAllowed('b'), true);
  for (const settings of [{ enabled: false }, { mode: { b: 'ssh' } }, { mode: { B: 'off' } }]) {
    writeFileSync(join(a.home, 'computers', 'settings.json'), JSON.stringify(settings)); assert.equal(directory.providerAllowed('b'), false);
  }
});

test('旧版404静默；无特性不发请求；known.json 公钥变化阻断供应商同步', async t => {
  const a = fixture(t, 'a'), b = fixture(t, 'b'); let pulls = 0;
  const status = { ...statusOf('b'), providersRev: 'rev', features: ['provider-sync-v4'] };
  const peer = { request: async () => { pulls++; return { status: 404, headers: [], body: Buffer.alloc(0) }; } };
  assert.equal(await pullProviders(a.service, 'a', 'b', status, peer), undefined); assert.equal(pulls, 1);
  await pullProviders(a.service, 'a', 'b', { ...status, features: [] }, peer); assert.equal(pulls, 1);
  for (const feature of ['provider-sync-v1', 'provider-sync-v2', 'provider-sync-v3']) {
    await pullProviders(a.service, 'a', 'b', { ...status, features: [feature] }, peer);
    assert.equal(pulls, 1);
  }
  await b.service.add(target, randomBytes(32).toString('hex'), ['codex']);
  const host = generateKeyPairSync('x25519').privateKey;
  const relay = fakeRelay(host, serve(new ComputerRoutes({ status: () => ({ ...statusOf('b'), features: ['provider-sync-v4'], providersRev: b.service.snapshot().providersRev }),
    peerKey: () => ({ key: a.device.x963, revoked: false }), handlers: providerHandlers(b.service, 'b', () => true) })));
  const identity = { account: 'u_test', device: 'a', deviceKey: a.device.der, hostKey: rawPublic(generateKeyPairSync('x25519').privateKey).toString('base64'),
    nodes: [{ id: 'n', api: 'https://fake.invalid', ws: 'wss://fake.invalid' }] };
  writeFileSync(join(a.home, 'cloud-roster.json'), JSON.stringify({ v: 1, device: 'a', nodes: { n: { at: 1, seq: 1, devices: [{ id: 'b', kind: 'host', name: 'B', key: b.device.x963, revoked: false }] } } }));
  mkdirSync(join(a.home, 'computers'), { recursive: true });
  writeFileSync(join(a.home, 'computers', 'known.json'), JSON.stringify({ b: rawPublic(generateKeyPairSync('x25519').privateKey).toString('base64') }));
  const logs: string[] = [];
  const directory = new Directory({ home: a.home, now: Date.now, identity: () => identity, dial: relay.dial, log: line => logs.push(line),
    providers: async () => { pulls++; return 'rev'; } }); t.after(() => directory.stop());
  await directory.refresh();
  assert.equal(directory.list()[0]?.providerSyncError, 'key-changed'); assert.equal(directory.providerAllowed('b'), false); assert.equal(pulls, 1);
  assert.ok(logs.every(l => !l.includes('ciphertext')));
});

test('订阅名称统一，缺少 ChatGPT 账号身份按家匹配，过期不给', () => {
  const cli = { kind: 'claude', signedIn: false, added: true } as LocalCli;
  const local = subscriptionSummary([{ name: 'claude-local', label: '我的Claude', kind: 'claude', signedIn: true },
    { name: 'gpt', label: '工作', kind: 'chatgpt', local: false, signedIn: true }] as AccountView[], [cli]);
  assert.deepEqual(local[0], { kind: 'claude', account: 'claude-local', label: 'Claude', signedIn: false });
  const remote: Subscription[] = [{ kind: 'claude', account: 'other', label: '另一名字', signedIn: true },
    { kind: 'chatgpt', account: 'other', label: '工作', signedIn: true }, { kind: 'chatgpt', account: 'third', label: '个人', signedIn: true }];
  const row = { id: 'b', name: '电脑B', mode: 'peer' as const, reading: { status: { ...statusOf('b'), subscriptions: remote }, receivedAt: 100 } };
  assert.deepEqual(elsewhere(local, [row], 101), [{ computer: '电脑B', kind: 'claude', label: 'Claude', localAccount: 'claude-local', here: 'signed-out' }, { computer: '电脑B', kind: 'chatgpt', label: 'ChatGPT', localAccount: 'gpt', here: 'signed-in' }]);
  assert.deepEqual(elsewhere(local, [row], 45101), []);
  assert.deepEqual(elsewhere(local, [{ ...row, mode: 'off' }], 101), []);
  assert.ok(!JSON.stringify(local).includes('home'));
});
