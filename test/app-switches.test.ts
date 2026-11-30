import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel, APP_ROUTE_NAMES } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { settingsRev } from '../src/store/settings-rev.ts';
import { handsoffOn, handsoffCli } from '../src/agent/handsoff-flag.ts';
import { privacyMaskOn, privacyMaskCli } from '../src/security/outbound.ts';
import { autopilotOn } from '../src/store/autopilot.ts';
import { setShadow } from '../src/agent/shadow-flag.ts';
import { handsoffEvents, handsoffCounts } from '../src/store/task-handsoff.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
function fixture(t: TestContext, active = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-team-')), previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), now = 1000000;
  const app = new AppChannel({ store, config: { port: 0 }, now: () => now, log() {}, taskStart: { defaultCwd: home, kinds: ['claude'], destination: () => 'owner', poke() {} } });
  const key = deviceKey(), device = 'd'.repeat(22);
  store.createAppPairing(appCodeHash('test'), now + 1000, now);
  store.claimAppPairing(appCodeHash('test'), { id: device, name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  if (active) store.setAppDeviceStatus(device, 'active');
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { app.stop(); store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  async function call(method: string, pathname: string, body?: unknown, remoteAddress = '127.0.0.1', forwarded = false, signed = true, headers: Record<string, string> = {}) {
    const text = body === undefined ? '' : JSON.stringify(body); let result!: { status: number; body: any };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ method, pathname, path: pathname, query: new URLSearchParams(), via: remoteAddress === '127.0.0.1' && !forwarded ? 'local' : 'proxy', remoteAddress, body: Buffer.from(text),
      headers: { ...headers, ...(signed ? signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) : {}), ...(forwarded ? { 'x-forwarded-for': '127.0.0.1' } : {}) } }, response, new AbortController().signal);
    return result;
  }
  return { call, store, home, frame: () => (app as unknown as { settingsFrame(): unknown }).settingsFrame() };
}
const path = '/api/settings/switches';
test('paired active owner devices alone can read/write switches', async t => {
  for (const active of [false, true]) {
    const f = fixture(t, active);
    for (const method of ['GET', 'POST']) {
      assert.ok(APP_ROUTE_NAMES.includes(`${method} ${path}`));
      const body = method === 'POST' ? { autopilotDefault: true } : undefined;
      assert.equal((await f.call(method, path, body, '192.0.2.1', false, false)).status, 401);
      assert.equal((await f.call(method, path, body, '192.0.2.1')).status, active ? 200 : 403);
    }
    f.store.setAppDeviceStatus('d'.repeat(22), 'revoked');
    assert.equal((await f.call('POST', path, { autopilotDefault: false })).status, 403);
  }
});
test('both flags agree with CLI status; one settings revision and distinct global events', async t => {
  const f = fixture(t);
  setShadow(f.home, true);
  const initial = (await f.call('GET', path)).body;
  assert.equal(initial.handsoff, false); assert.equal(initial.privacyMask, false);
  assert.equal(initial.shadow, true); assert.equal(typeof initial.machine, 'string'); assert.ok(initial.machine);
  const rev = settingsRev(f.store.db).rev;
  const first = await f.call('POST', path, { handsoff: true, privacyMask: true });
  assert.equal(first.status, 200);
  assert.equal(first.body.handsoff, true); assert.equal(first.body.privacyMask, true);
  assert.ok(existsSync(join(f.home, 'agent', 'handsoff-on')));
  assert.ok(existsSync(join(f.home, 'agent', 'privacy-mask-on')));
  assert.match(handsoffCli(['status'], f.home), /已打开/);
  assert.match(privacyMaskCli(['status'], f.home), /已开启/);
  assert.equal(settingsRev(f.store.db).rev, rev + 1);
  assert.deepEqual(f.frame(), { settings: { rev: rev + 1 } });
  assert.deepEqual(handsoffEvents(f.store.db).map(e => [e.taskId, e.reason, e.detail]), [[0, 'switch-on', ''], [0, 'switch-on', 'privacyMask']]);
  assert.equal(handsoffCounts(f.store.db, 0)['switch-on'], 1);
  assert.deepEqual(handsoffEvents(f.store.db, 0, 1).map(e => e.detail), ['']);
  assert.equal((await f.call('POST', path, { handsoff: true })).status, 200);
  assert.equal(handsoffEvents(f.store.db).length, 2);
  assert.equal(settingsRev(f.store.db).rev, rev + 2);
  const end = await f.call('POST', path, { handsoff: false, privacyMask: false });
  assert.equal(end.status, 200); assert.equal(end.body.shadow, true);
  assert.equal(handsoffOn(f.home), false); assert.equal(privacyMaskOn(f.home), false);
  assert.match(handsoffCli(['status'], f.home), /已关闭/); assert.match(privacyMaskCli(['status'], f.home), /已关闭/);
  assert.equal(handsoffEvents(f.store.db).filter(e => e.reason === 'switch-off').length, 2);
  assert.equal(settingsRev(f.store.db).rev, rev + 3);
});
test('strict validation rejects writable shadow, coercion and unknown fields without changes', async t => {
  const f = fixture(t), rev = settingsRev(f.store.db).rev;
  for (const body of [null, [], {}, true, { handsoff: 'true' }, { privacyMask: 1 }, { autopilotDefault: 'true' }, { handsoff: true, shadow: false }, { machine: 'peer:x' }, { privacyMask: null }]) {
    assert.equal((await f.call('POST', path, body)).status, 400);
  }
  assert.equal((await f.call('GET', path, {})).status, 400);
  assert.equal(settingsRev(f.store.db).rev, rev);
  assert.equal(handsoffOn(f.home), false); assert.deepEqual(handsoffEvents(f.store.db), []);
});
test('task and main-chat tokens cannot write via HTTP or hook handler', async t => {
  const f = fixture(t);
  const hook = new AgentHookServer({ store: f.store, ownerUserId: 'owner', guard: buildGuard({}, [], 1000), destination: () => 'owner', now: () => 1000000, log() {} });
  for (const logical of ['main', 'task:1']) {
    const token = (logical === 'main' ? 'a' : 'b').repeat(64);
    const row = f.store.createAgentSession({ logical, kind: 'claude', cwd: f.home, agentName: logical.replace(':', '-'), tokenHash: hashAgentToken(token) });
    f.store.updateAgentSessionIds(row.id, { sessionId: logical });
    for (const headers of [{ authorization: `Bearer ${token}` }, { 'x-heya-agent-token': token }, { 'x-heya-device': token }] as Record<string, string>[]) {
      const result = await f.call('POST', path, { handsoff: true, privacyMask: true, autopilotDefault: true }, '127.0.0.1', false, false, headers);
      assert.equal(result.status, 401); assert.ok(!JSON.stringify(result).includes(token));
    }
    assert.deepEqual(await hook.handle({ v: 1, op: 'progress', token, payload: { session_id: logical } }, new AbortController().signal), {}, 'valid session token reaches the hook handler');
    for (const op of ['settings', 'switches', 'POST /api/settings/switches']) {
      const result = await hook.handle({ v: 1, op, token, payload: { session_id: logical, handsoff: true, privacyMask: true, autopilotDefault: true, path } }, new AbortController().signal);
      assert.equal(result.decision, 'deny'); assert.ok(!JSON.stringify(result).includes(token));
    }
  }
  assert.equal(handsoffOn(f.home), false); assert.equal(privacyMaskOn(f.home), false);
  assert.equal(settingsRev(f.store.db).rev, 0); assert.deepEqual(handsoffEvents(f.store.db), []);
});
test('a failed second flag write restores first flag, events and settings revision', async t => {
  const f = fixture(t);
  mkdirSync(join(f.home, 'agent', 'privacy-mask-on'), { recursive: true });
  writeFileSync(join(f.home, 'agent', 'privacy-mask-on', 'keep'), 'keep');
  const result = await f.call('POST', path, { handsoff: true, privacyMask: false });
  assert.deepEqual(result, { status: 503, body: { error: 'switches-unavailable' } });
  assert.equal(handsoffOn(f.home), false); assert.equal(settingsRev(f.store.db).rev, 0);
  assert.deepEqual(handsoffEvents(f.store.db), []);
});

test('Heya 新任务跟随本机自动驾驶默认值，已有任务保留状态', async t => {
  const f = fixture(t);
  const start = async () => {
    const result = await f.call('POST', '/api/tasks', { title: '检查', prompt: '检查工作', computer: 'local' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return Number(result.body.id);
  };
  assert.equal((await f.call('GET', path)).body.autopilotDefault, false);
  const before = await start();
  assert.equal((await f.call('POST', path, { autopilotDefault: true })).body.autopilotDefault, true);
  assert.equal((await f.call('GET', path)).body.autopilotDefault, true);
  assert.ok(existsSync(join(f.home, 'agent', 'autopilot-default-on')));
  const enabled = await start();
  assert.equal(autopilotOn(f.store.db, before), false);
  assert.equal(autopilotOn(f.store.db, enabled), true);
  assert.equal((await f.call('POST', path, { autopilotDefault: false })).body.autopilotDefault, false);
  assert.equal(autopilotOn(f.store.db, await start()), false);
  assert.equal(autopilotOn(f.store.db, enabled), true);
  assert.equal(settingsRev(f.store.db).rev, 2);
  assert.deepEqual(handsoffEvents(f.store.db).map(e => [e.taskId, e.reason, e.detail]), [
    [0, 'switch-on', 'autopilotDefault'], [0, 'switch-off', 'autopilotDefault'],
  ]);
  assert.equal(handsoffCounts(f.store.db, 0)['switch-on'], 0);
  assert.deepEqual(handsoffEvents(f.store.db, 0, enabled), []);
});
