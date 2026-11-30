import { setPrivacyMask } from '../src/security/outbound.ts';
import { markPrivateTask } from '../src/security/privacy-state.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { suggestionSuffix } from '../src/channels/app/suggest.ts';
import { readConfig } from '../src/config/index.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

function fixture(t: TestContext, options: Partial<AppChannelOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-suggest-'));
  const store = new Store(join(home, 'heya.db'));
  const now = 1_000_000;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, ...options });
  const key = deviceKey(), device = 'g'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const call = async (body: unknown, signal = new AbortController().signal) => {
    const text = JSON.stringify(body);
    let result: { status: number; body: any } | undefined;
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method: 'POST', path: '/api/suggest', pathname: '/api/suggest', query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, 'POST', '/api/suggest', { device, timestamp: now, body: text }) }, response, signal);
    return result;
  };
  return { call, home, store };
}

test('suggest: the model continues the draft; one line, no repeat, no quotes', async t => {
  const asked: { system: string; user: string }[] = [];
  const answers = ['"pinch gesture, and keep the zoom centered on the cursor."\nMore lines'];
  const f = fixture(t, { suggest: async (system, user) => { asked.push({ system, user: user() }); return answers.shift() ?? ''; } });
  assert.deepEqual(await f.call({ text: 'svg zoom should support touchpad ' }), { status: 200, body: { suffix: 'pinch gesture, and keep the zoom centered on the cursor.' } });
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.user, '<draft>\nsvg zoom should support touchpad </draft>');
  assert.match(asked[0]!.system, /Never answer/);
  // Too short to guess from: no model call.
  assert.deepEqual(await f.call({ text: '  hi ' }), { status: 200, body: { suffix: '' } });
  assert.equal(asked.length, 1);
  for (const body of [{}, { text: 1 }, { text: 'abcd', extra: true }, { text: 'x'.repeat(16_001) }])
    assert.deepEqual(await f.call(body), { status: 400, body: { error: 'invalid' } });
});

test('suggest: no model configured is busy; failures and timeouts give no grey text', async t => {
  assert.deepEqual(await fixture(t).call({ text: 'hello there' }), { status: 503, body: { error: 'busy' } });
  const failing = fixture(t, { suggest: async () => { throw new Error('relay 502 secret-ish detail'); } });
  assert.deepEqual(await failing.call({ text: 'hello there' }), { status: 200, body: { suffix: '' } });
  const slow = fixture(t, { suggestTimeoutMs: 20, suggest: (_s, _u, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  assert.deepEqual(await slow.call({ text: 'hello there' }), { status: 200, body: { suffix: '' } });
});

test('suggest: a newer draft from the same device cancels the older question', async t => {
  const signals: AbortSignal[] = [];
  const f = fixture(t, { suggest: (_s, user, signal) => {
    signals.push(signal);
    return user().includes('second') ? Promise.resolve(' done') : new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  } });
  const first = f.call({ text: 'the first draft' });
  const second = await f.call({ text: 'the second draft' });
  assert.deepEqual(second, { status: 200, body: { suffix: ' done' } });
  assert.equal(signals[0]!.aborted, true);
  assert.deepEqual(await first, { status: 200, body: { suffix: '' } });
  // The App closing the request answers nothing.
  const gone = new AbortController();
  const pending = f.call({ text: 'the third draft' }, gone.signal);
  gone.abort();
  assert.equal(await pending, undefined);
});

test('suggestionSuffix: trims what the caret already has', () => {
  assert.equal(suggestionSuffix('fix the bug in', 'fix the bug in the login page.'), ' the login page.');
  assert.equal(suggestionSuffix('fix the ', '  login page'), 'login page');
  assert.equal(suggestionSuffix('fix the', ' login page'), ' login page');
  assert.equal(suggestionSuffix('把这个页面', '改成深色主题。\n然后'), '改成深色主题。');
  assert.equal(suggestionSuffix('done.', '\n\n'), '');
  assert.equal([...suggestionSuffix('a', 'b'.repeat(500))].length, 240);
});

test('suggest: config.app.suggest takes a model', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-suggest-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = (suggest: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hello'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
      agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' }, app: { port: 8790, suggest } }));
    return readConfig(home);
  };
  const model = { provider: 'openai-responses', modelId: 'small', baseUrl: 'https://relay.example', apiKeyEnv: 'KEY', contextWindow: 100000, maxTokens: 1000, reasoning: true, reasoningEffort: 'low' };
  assert.equal(config({ model }).app?.suggest?.model.provider, 'openai-responses');
  assert.equal(config(undefined).app?.suggest, undefined);
  for (const bad of [{}, { model: 'x' }, { model, extra: 1 }, { model: { provider: 'nope' } }])
    assert.throws(() => config(bad), /app\.suggest/);
});

test('灰字只停当前私密或锁定任务；普通、未知和无任务输入照常遮密钥后发送', async t => {
  const seen: string[] = [], f = fixture(t, { suggest: async (_system, user) => { seen.push(user()); return '继续整理'; } });
  setPrivacyMask(f.home, true);
  const create = () => f.store.createAgentTask({ title: '测试', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '资料', 1);
  const privateOne = create(), ordinary = create(), locked = create(); markPrivateTask(f.store, privateOne.id);
  setTaskLock(f.store.db, locked.id, { makers: ['anthropic'] }, 1);
  const key = 'ghp_FAKEfake0123456789abcdefghijklmnop', text = `继续整理 ${key}`;
  for (const taskId of [undefined, ordinary.id, 999999]) {
    assert.equal((await f.call({ text, ...(taskId ? { taskId } : {}) }))?.status, 200);
  }
  assert.equal(seen.length, 3); assert.ok(seen.every(text => !text.includes(key) && text.includes('密钥已遮住')));
  for (const taskId of [privateOne.id, locked.id]) assert.deepEqual(await f.call({ text, taskId }), { status: 200, body: { suffix: '' } });
  assert.equal(seen.length, 3);
  assert.deepEqual(await f.call({ text: '联系 li.wei@acme-corp.cn', taskId: ordinary.id }), { status: 200, body: { suffix: '' } });
  assert.equal(seen.length, 3);
  assert.equal((await f.call({ text, taskId: 'wrong' }))?.status, 400);
});
