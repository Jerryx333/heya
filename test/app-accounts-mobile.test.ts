import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel } from '../src/channels/app/index.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

function fixture(t: TestContext, cloudLock?: () => 'removed' | 'offline' | 'unjoined' | undefined) {
  const home = mkdtempSync(join(tmpdir(), 'heya-mobile-accounts-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const previousCodex = process.env.CODEX_HOME; process.env.CODEX_HOME = join(home, 'local-codex');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] }, app: { port: 18790 },
    seats: { cc: { adapter: 'claude', label: 'Main', private: true, cost: 'paid' } },
    agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' }, seatRoles: { write: [], review: [], draft: [] }, accounts: {} }));
  const store = new Store(join(home, 'heya.db')), now = 1000000, logs: string[] = [];
  let logins = 0;
  const accounts = new AccountsApi({ heyaHome: home, repoRoot: join(home, 'no-engine'), changed() {}, restarting: () => false,
    now: () => now, log: line => logs.push(line), login: async () => { logins++; return 1; },
    detect: async () => ['claude', 'chatgpt'].map(kind => ({ kind: kind as 'claude' | 'chatgpt', cli: kind === 'claude' ? 'Claude Code' : 'Codex',
      found: true, version: '99.0.0', minVersion: '1.0.0', tooOld: false, signedIn: true, added: false })) });
  const app = new AppChannel({ store, config: { port: 0 }, accounts, cloudLock, now: () => now, log: line => logs.push(line) });
  const key = deviceKey(), device = 'm'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { accounts.stop(); app.stop(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    if (previousCodex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previousCodex; });
  async function call(method: string, pathname: string, body: unknown = {}, transport = 'lan', signed = true) {
    const text = JSON.stringify(body); let result!: { status: number; body: any };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ method, pathname, path: pathname, query: new URLSearchParams(), body: Buffer.from(text),
      via: transport === 'local' ? 'local' : transport === 'relay' ? 'relay' : 'proxy', remoteAddress: transport === 'lan' ? '192.0.2.1' : '127.0.0.1', headers: {
        ...(signed ? signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) : {}),
        ...(transport === 'cf' ? { 'cf-ray': '' } : transport === 'relay' ? { 'x-forwarded-for': 'relay' } : {}),
      } }, response, new AbortController().signal);
    return result;
  }
  return { call, logs, store, device, home, logins: () => logins };
}

for (const transport of ['lan', 'cf', 'relay']) {
  test(`mobile accounts allowlist through ${transport}`, async t => {
    const f = fixture(t), call = (method: string, path: string, body?: unknown) => f.call(method, path, body, transport);
    assert.equal((await call('GET', '/api/accounts')).status, 200);
    for (const kind of ['claude', 'chatgpt']) {
      const added = await call('POST', '/api/accounts', { kind, local: true });
      assert.equal(added.status, 200, JSON.stringify(added.body)); const name = added.body.name;
      assert.equal((await call('POST', `/api/accounts/${name}/rename`, { label: '手机改名' })).status, 200);
      const account = (await call('GET', '/api/accounts')).body.accounts.find((a: any) => a.name === name);
      assert.equal(account.label, '手机改名');
      assert.equal((await call('DELETE', `/api/accounts/${name}`)).status, 200);
    }
    assert.equal(f.logins(), 0, 'local CLI addition never opens browser login');
    const secret = 'sk-mobile-blocked-fixture-only';
    const blocked: [string, string, unknown?][] = [
      ['POST', '/api/accounts', { kind: 'tool', tool: 'qwen-code' }],
      ['POST', '/api/accounts', { kind: 'tool', tool: 'opencode' }],
      ...["workbuddy", "qoder", "doubao"].map(tool => ["POST", "/api/accounts", { kind: "tool", tool }] as [string, string, unknown]),
      ['POST', '/api/accounts', { kind: 'chatgpt' }], ['POST', '/api/accounts', { kind: 'claude' }],
      ['POST', '/api/accounts', { kind: 'chatgpt', local: false }], ['POST', '/api/accounts', { kind: 'chatgpt', local: 'true' }],
      ['POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://example.test', key: secret, extra: true }],
      ['POST', '/api/accounts', { kind: 'api', local: true, key: secret }],
      ['POST', '/api/accounts', { kind: 'chatgpt', local: true, key: secret }],
      ['POST', '/api/accounts/x/login'], ['POST', '/api/accounts/x/logout'], ['POST', '/api/accounts/logout'],
      ['GET', '/api/accounts/login'], ['GET', '/api/accounts/callback'], ['POST', '/api/accounts/x/callback'],
      ['POST', '/api/accounts/x/disable'], ['POST', '/api/accounts/x/enable'], ['POST', '/api/dispatch/install'],
    ];
    for (const [method, path, body] of blocked) {
      const result = await call(method, path, body);
      assert.deepEqual(result, { status: 403, body: { error: 'local-only' } }, `${method} ${path}`);
      assert.ok(!JSON.stringify(result).includes(secret));
    }
    assert.ok(!f.logs.join('\n').includes(secret)); assert.equal(f.logins(), 0);
  });
}

test('mobile account operations still require signed active devices, and refuse removal in use', async t => {
  const f = fixture(t);
  const open: [string, string, unknown?][] = [['GET', '/api/accounts'], ['POST', '/api/accounts', { kind: 'chatgpt', local: true }],
    ['POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://example.test', key: 'test-only-mobile-key' }],
    ['POST', '/api/accounts/x/rename', { label: 'X' }], ['DELETE', '/api/accounts/x']];
  for (const status of ['active', 'pending', 'revoked'] as const) {
    if (status === 'pending') f.store.db.prepare("UPDATE app_devices SET status='pending' WHERE id=?").run(f.device);
    else f.store.setAppDeviceStatus(f.device, status);
    for (const [method, path, body] of open) {
      const result = await f.call(method, path, body, 'lan', status !== 'active');
      assert.equal(result.status, status === 'active' ? 401 : 403);
      assert.ok(!JSON.stringify(result).includes('test-only-mobile-key'));
    }
  }
  assert.ok(!f.logs.join('\n').includes('test-only-mobile-key'));
  f.store.db.prepare("UPDATE app_devices SET status='active',revokedAt=NULL WHERE id=?").run(f.device);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] }, app: { port: 18790 },
    accounts: { used: { kind: 'claude' } }, seats: { main: { adapter: 'claude', account: 'used', label: 'Main', private: true, cost: 'paid' } } }));
  const refused = await f.call('DELETE', '/api/accounts/used');
  assert.equal(refused.status, 409); assert.equal(refused.body.error, 'in-use');
  assert.ok(refused.body.message);
});

for (const transport of ['lan', 'cf', 'relay']) {
  test(`confirmed phone adds API sources without exposing a key through ${transport}`, async t => {
    const f = fixture(t), secret = 'test-only-mobile-api-secret';
    for (const agent of ['claude', 'codex']) {
      const result = await f.call('POST', '/api/accounts', { kind: 'api', agent, baseUrl: 'https://example.test/v1',
        smallModel: 'test-small', key: secret, label: '测试中转站' }, transport);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.ok(!JSON.stringify(result).includes(secret));
      const list = await f.call('GET', '/api/accounts', {}, transport);
      assert.equal(list.body.accounts.find((a: any) => a.name === result.body.name).agent, agent);
      assert.ok(!JSON.stringify(list).includes(secret));
    }
    for (const extra of [{ local: false }, { local: true }, { apiKeyCommand: ['/bin/echo', secret] }, { home: '/tmp/no' }]) {
      const result = await f.call('POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://example.test', key: secret, ...extra }, transport);
      assert.ok([400, 403].includes(result.status));
      assert.ok(!JSON.stringify(result).includes(secret));
    }
    for (const invalid of [{ agent: 'unknown' }, { smallModel: 'gpt-test', key: '' }, { baseUrl: 42 }, { smallModel: {} }]) {
      const result = await f.call('POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://example.test', key: secret, ...invalid }, transport);
      assert.equal(result.status, 400);
      assert.ok(!JSON.stringify(result).includes(secret));
    }
    assert.ok(!f.logs.join('\n').includes(secret));
    assert.equal(f.logins(), 0);
  });
}

test('account lock still blocks mobile API addition', async t => {
  let locked: 'removed' | 'offline' | 'unjoined' | undefined;
  const f = fixture(t, () => locked), secret = 'test-only-locked-api-key';
  for (const state of ['removed', 'offline', 'unjoined'] as const) {
    locked = state;
    const result = await f.call('POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://example.test', key: secret });
    assert.deepEqual(result, { status: 403, body: { error: `account-${state}` } });
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  assert.ok(!f.logs.join('\n').includes(secret));
});
