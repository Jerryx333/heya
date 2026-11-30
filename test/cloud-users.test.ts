// The 所有用户 page: GET /api/cloud/users runs heya-relay's accounts.sh
// (app.cloudUsers) on this Mac only, a minute's cache, 刷新 reads again.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { CloudUsers, type CloudUsersRun } from '../src/cloud/users.ts';
import { readConfig } from '../src/config/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const now = Date.parse('2026-11-10T11:00:00Z'), DEVICE = 'abcdefghijklmnopqrstuv';
const REPORT = JSON.stringify({ ops: 18, accounts: [{ id: 'u_a', region: 'intl', identities: ['a***@x.com'], devices: [] }] });

function setup(t: TestContext, extra: Partial<AppChannelOptions>) {
  const home = mkdtempSync(join(tmpdir(), 'heya-cloud-users-'));
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.setEventOutlets({ ownerUserId: 'owner' });
  store.createAppPairing(appCodeHash('test-code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', ...extra });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  return async (path: string, remoteAddress = '127.0.0.1') => {
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: remoteAddress === '127.0.0.1' ? 'local' : 'proxy', remoteAddress,
      headers: signedHeaders(key, 'GET', path, { device: DEVICE, timestamp: now, body: '' }), body: Buffer.from('') }, response, new AbortController().signal);
    return { status, data };
  };
}

test('GET /api/cloud/users: 404 without app.cloudUsers; this Mac only; the report and the sync line', async t => {
  assert.deepEqual(await setup(t, {})('/api/cloud/users'), { status: 404, data: { error: 'not-found' } });
  let runs = 0;
  const request = setup(t, { cloudUsersRun: async () => { runs++; return { stdout: REPORT, stderr: '（两个节点记录一致，各 18 条）\n' }; } });
  assert.deepEqual(await request('/api/cloud/users', '192.168.1.2'), { status: 403, data: { error: 'local-only' } });
  assert.equal(runs, 0);
  const { status, data } = await request('/api/cloud/users');
  assert.equal(status, 200);
  assert.deepEqual(data, { at: now, ops: 18, accounts: JSON.parse(REPORT).accounts, sync: '两个节点记录一致，各 18 条' });
  // 刷新 asks with ?fresh=1: it runs again; other queries are refused.
  assert.equal((await request('/api/cloud/users?fresh=1')).status, 200);
  assert.equal(runs, 2);
  assert.equal((await request('/api/cloud/users?x=1')).status, 400);
});

test('GET /api/cloud/users: a failed run is 502, not the error text', async t => {
  const request = setup(t, { cloudUsersRun: async () => { throw new Error('ssh: connect to host oracle: timed out'); } });
  assert.deepEqual(await request('/api/cloud/users'), { status: 502, data: { error: 'unavailable' } });
});

test('CloudUsers: a minute of cache, fresh reads again, one run at a time, bad output throws', async () => {
  let clock = now, runs = 0, release!: () => void;
  const gate = () => new Promise<void>(resolve => { release = resolve; });
  let wait: Promise<void> | undefined;
  const run: CloudUsersRun = async () => { runs++; if (wait) await wait; return { stdout: REPORT, stderr: '' }; };
  const users = new CloudUsers(run, () => clock);
  await users.get(false);
  await users.get(false);
  assert.equal(runs, 1);
  clock += 61_000;
  await users.get(false);
  assert.equal(runs, 2);
  wait = gate();
  const both = Promise.all([users.get(true), users.get(true)]);
  release();
  await both;
  assert.equal(runs, 3);
  await assert.rejects(new CloudUsers(async () => ({ stdout: '{"ops":"x"}', stderr: '' })).get(false));
  // Only the sync line of stderr goes out.
  const said = async (stderr: string) => (await new CloudUsers(async () => ({ stdout: REPORT, stderr })).get(false)).sync;
  assert.equal(await said('Warning: Permanently added oracle\n/Users/x/.ssh/id_ed25519\n'), '');
  assert.equal(await said('（两个节点记录一致，各 18 条）\n'), '两个节点记录一致，各 18 条');
  assert.equal(await said('注意：海外节点 18 条、国内节点 17 条，还没同步齐\n'), '注意：海外节点 18 条、国内节点 17 条，还没同步齐');
});

test('config.app.cloudUsers must be an absolute path', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-cloud-users-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = (cloudUsers: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hello'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
      agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' }, app: { port: 8790, cloudUsers } }));
    return readConfig(home);
  };
  assert.equal(config('/Users/x/code/ai/heya-relay').app?.cloudUsers, '/Users/x/code/ai/heya-relay');
  assert.equal(config(undefined).app?.cloudUsers, undefined);
  for (const value of ['relative/dir', '', 1, '/x\0y']) assert.throws(() => config(value), /app\.cloudUsers/);
});

// ?last=1 answers at once with the last list, without running the script; the
// list is kept in a file, so a restarted heya has it before its first run.
test('GET /api/cloud/users?last=1: the last list at once, kept across restarts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-cloud-users-last-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'cloud-users.json');
  let runs = 0;
  const run: CloudUsersRun = async () => { runs++; return { stdout: REPORT, stderr: '（两个节点记录一致，各 18 条）\n' }; };
  const request = setup(t, { cloudUsersRun: run, cloudUsersFile: file });
  assert.deepEqual(await request('/api/cloud/users?last=1'), { status: 200, data: { at: 0, ops: 0, accounts: [], sync: '' } });
  assert.equal(runs, 0);
  assert.equal((await request('/api/cloud/users')).status, 200);
  const want = { at: now, ops: 18, accounts: JSON.parse(REPORT).accounts, sync: '两个节点记录一致，各 18 条' };
  assert.deepEqual(await request('/api/cloud/users?last=1'), { status: 200, data: want });
  assert.equal(runs, 1);
  const again = setup(t, { cloudUsersRun: run, cloudUsersFile: file });
  assert.deepEqual(await again('/api/cloud/users?last=1'), { status: 200, data: want });
  assert.equal(runs, 1);
  assert.equal((await again('/api/cloud/users?last=1&fresh=1')).status, 400);
  assert.equal((await again('/api/cloud/users?last=1&last=1')).status, 400);
  assert.equal((await again('/api/cloud/users?last=x')).status, 400);
  assert.equal(runs, 1);
  // A leftover .tmp that anyone may read does not make the list readable.
  writeFileSync(`${file}.tmp`, ''); chmodSync(`${file}.tmp`, 0o644);
  await new CloudUsers(run, () => now, file).get(true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileSync(file, '{"at":"x"}');
  assert.equal(new CloudUsers(run, () => now, file).last().at, 0);
});
