// AI-drafted feedback for Heya for friends: the agent runs `heya
// feedback draft`, heya keeps the scrubbed draft, Heya shows it on a card (GET
// /api/feedback, the `feedback` frame) and says sent or dismissed (POST
// /api/feedback/<id>). Only the friends' build (a daemon run from Heya's engine) has it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { draftFeedback, pendingFeedback, scrubFeedback, settleFeedback, HOURLY_MAX, PENDING_MAX } from '../src/store/feedback.ts';
import { setFeedbackDrafts } from '../src/agent/feedback.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { personaText } from '../src/agent/persona.ts';
import { taskPrompt } from '../src/agent/tasks.ts';
import { starterConfig } from '../src/setup/init.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const minute = 60_000, hour = 60 * minute, now = Date.parse('2026-11-07T08:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv';
const FAKE_KEY = 'sk-ant-api03-FAKEfeedbackKEY0123456789abcdefghijklmnop';

function setup(t: TestContext, friends = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-feedback-'));
  chmodSync(home, 0o700);
  const store = new Store(join(home, 'heya.db'));
  store.metadata('engine', friends ? 'abcdef0123456789abcdef0123456789abcdef01' : null);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store };
}

test('what goes is scrubbed: secrets, the home folder, the user name, e-mail, phone and account numbers', () => {
  const text = scrubFeedback(`打开 /Users/xiaoming/Documents/合同.pdf 报错 ENOENT，${'/Users/other/x'} 也不行\n`
    + `key=${FAKE_KEY} 用户 xiaoming 的邮箱 xm@example.com 手机 13812345678 卡号 6222020200112233445\n版本 0.3.1 端口 8790`,
    '/Users/xiaoming', 'xiaoming');
  assert.doesNotMatch(text, /xiaoming|other|FAKEfeedback|example\.com|13812345678|6222020200112233445/);
  assert.match(text, /~\/Documents\/合同\.pdf/);
  assert.match(text, /<用户名>/);
  assert.match(text, /<邮箱>.*<手机号>.*<号码>/);
  // Short numbers and versions stay; a two-letter name only as a word.
  assert.match(text, /版本 0\.3\.1 端口 8790/);
  // A full stop or a version's dot beside a long number keeps none of it (codex-sol #489).
  assert.equal(scrubFeedback('账号 6222020200112233445. 再 v1.6222020200112233445', '/Users/q', 'q'), '账号 <号码>. 再 v1.<号码>');
  assert.equal(scrubFeedback('that cat', '/Users/example', 'at'), 'that cat');
  assert.equal(scrubFeedback('user at here', '/Users/example', 'at'), 'user <用户名> here');
  // Control and direction characters go; line breaks stay.
  assert.equal(scrubFeedback('a‮b\u0007c\r\nd', '/Users/q', 'q'), 'abc\nd');
});

test('a draft carries what happened, the words and the task, within limits, until Heya settles it', t => {
  const { store, home } = setup(t);
  const task = store.createAgentTask({ seat: null, allow: null, title: '整理 /Users/xiaoming 的照片', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '整理照片', now);
  // Its first turn ended uncertain: the task page shows an error.
  store.db.prepare("UPDATE agent_requests SET status='uncertain' WHERE requestId=?").run(`task:${task.id}:1`);
  const scrub = (text: string) => scrubFeedback(text, '/Users/xiaoming', 'xiaoming');
  const result = draftFeedback(store, { what: '整理照片的任务中途出错停了', quote: '怎么又出错了', task: task.id }, now, scrub);
  assert.equal(result.status, 'drafted');
  const text = (result as { text: string }).text;
  assert.match(text, /^这份反馈是 Heya 里的 AI 起草的/);
  assert.match(text, /发生了什么：\n整理照片的任务中途出错停了/);
  assert.match(text, /用户原话：\n「怎么又出错了」/);
  assert.match(text, new RegExp(`相关任务：#${task.id} 整理 ~ 的照片（在做，最近一轮出错）`));
  assert.match(text, /heya 版本：abcdef0$/);
  assert.deepEqual(pendingFeedback(store), [{ id: (result as { id: number }).id, createdAt: now, text }]);

  assert.deepEqual(draftFeedback(store, { what: '  ' }, now, scrub), { status: 'invalid', reason: 'what' });
  assert.deepEqual(draftFeedback(store, { what: 'x'.repeat(2001) }, now, scrub), { status: 'invalid', reason: 'what' });
  assert.deepEqual(draftFeedback(store, { what: 'x', quote: 'y'.repeat(1001) }, now, scrub), { status: 'invalid', reason: 'quote' });
  assert.deepEqual(draftFeedback(store, { what: 'x', task: 999 }, now, scrub), { status: 'invalid', reason: 'task' });

  // At most PENDING_MAX wait on the friend; settled ones make room, but not past HOURLY_MAX an hour.
  for (let i = 1; i < PENDING_MAX; i++) assert.equal(draftFeedback(store, { what: `第 ${i} 条` }, now + i, scrub).status, 'drafted');
  assert.deepEqual(draftFeedback(store, { what: '再来一条' }, now + 10, scrub), { status: 'too-many', reason: 'pending' });
  const [first, second] = pendingFeedback(store);
  assert.equal(settleFeedback(store, first!.id, 'sent', now + 20), 'ok');
  assert.equal(settleFeedback(store, first!.id, 'sent', now + 21), 'ok');
  assert.deepEqual(settleFeedback(store, first!.id, 'dismissed', now + 22), { conflict: 'sent' });
  assert.equal(settleFeedback(store, second!.id, 'dismissed', now + 23), 'ok');
  assert.equal(settleFeedback(store, 12345, 'sent', now), 'not-found');
  for (let i = PENDING_MAX; i < HOURLY_MAX; i++) {
    const made = draftFeedback(store, { what: `又一条 ${i}` }, now + 30 + i, scrub);
    assert.equal(made.status, 'drafted');
    settleFeedback(store, (made as { id: number }).id, 'dismissed', now + 40 + i);
  }
  assert.deepEqual(draftFeedback(store, { what: '一小时内太多' }, now + 100, scrub), { status: 'too-many', reason: 'hourly' });
  assert.equal(draftFeedback(store, { what: '一小时后' }, now + hour + 100, scrub).status, 'drafted');
});

function cli(home: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, 'feedback', ...args], { env: { ...process.env, HEYA_HOME: home }, encoding: 'utf8' });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

test('`heya feedback draft` works on the friends\' build only, and the friend\'s model key never shows', t => {
  const owner = setup(t, false);
  writeFileSync(join(owner.home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['x'] }, agent: { kind: 'claude', runtime: 'hc' }, app: { port: 8790 } }), { mode: 0o600 });
  const refused = cli(owner.home, 'draft', '--what', '不好用');
  assert.equal(refused.code, 1);
  assert.match(refused.err, /只有 Heya 朋友版能起草反馈/);
  assert.deepEqual(pendingFeedback(owner.store), []);

  const { home, store } = setup(t);
  const keyFile = join(home, 'agent-api-key-0123456789ab');
  writeFileSync(keyFile, `${FAKE_KEY.replace('sk-ant-api03-', 'zz')}\n`, { mode: 0o600 });
  // What Heya's guide writes with a relay's key (heya init, #359).
  const starter = starterConfig({ agent: 'claude', home, api: { baseUrl: 'https://relay.example.com', key: 'k', model: 'm' } }, keyFile);
  writeFileSync(join(home, 'config.json'), JSON.stringify(starter), { mode: 0o600 });
  initializeAgentChoices(home, starter);
  for (const args of [['draft'], ['draft', '--quote', 'x'], ['send', '--what', 'x'], ['draft', '--what'], ['draft', '--what', 'a', '--what', 'b'], ['draft', '--what', 'a', '--bogus', 'b']])
    assert.match(cli(home, ...args).err, /用法 heya feedback draft/);
  assert.match(cli(home, 'draft', '--what', 'x', '--task', '7').err, /没有这个任务/);
  const made = cli(home, 'draft', '--what', `设置里填的密钥 ${FAKE_KEY.replace('sk-ant-api03-', 'zz')} 一直报错`, '--quote', '这个不好用');
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /已起草反馈 #1：Heya 会弹出一张卡/);
  assert.doesNotMatch(made.out + made.err, /FAKEfeedbackKEY/);
  const [draft] = pendingFeedback(store);
  assert.match(draft!.text, /用户原话：\n「这个不好用」/);
  assert.doesNotMatch(draft!.text, /FAKEfeedbackKEY/);
});

test('the agent hears of it on the friends\' build only', t => {
  t.after(() => setFeedbackDrafts(false));
  const off = personaText('/heya', undefined, undefined, undefined, undefined, false);
  assert.doesNotMatch(off + taskPrompt(3, '做点事'), /feedback draft/);
  setFeedbackDrafts(true);
  assert.match(personaText('/heya', undefined, undefined, undefined, undefined, false), /## 替用户给 Heya 的作者提反馈[\s\S]*\/heya\/bin\/heya feedback draft --what/);
  assert.match(taskPrompt(3, '做点事'), /feedback draft --what <发生了什么> \[--quote <用户的原话>\] --task 3/);
});

function channel(t: TestContext, friends: boolean) {
  const { store, home } = setup(t, friends);
  const key = deviceKey();
  store.createAppPairing(appCodeHash('test-code'), now + hour, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const app = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC',
    ...(friends ? { feedback: () => pendingFeedback(store) } : {}) });
  t.after(() => app.stop());
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler; live(stream: unknown, count: number, tasks: unknown, queue: unknown): boolean };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
    let status = 0, data: any;
    const raw = Buffer.from(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; },
      raw: { writeHead(code: number) { status = code; }, end() {} } } as unknown as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method, path, pathname: url.pathname, query: url.searchParams, via: 'local', remoteAddress: '127.0.0.1',
      headers: { ...signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: raw }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: raw }, response, new AbortController().signal);
    return { status, data };
  }
  // The live frames one stream would get now.
  const frames = () => {
    const sent: { event: string; data: unknown }[] = [];
    internals.live({ live: new Map(), connection: { deviceId: DEVICE, send: (frame: { event: string; data: unknown }) => { sent.push(frame); return true; } } }, 0, { tasks: [] }, undefined);
    return Object.fromEntries(sent.map(frame => [frame.event, frame.data]));
  };
  return { store, home, call, frames };
}

test('Heya reads the drafts and settles them; a heya not the friends\' build has no such route or frame', async t => {
  const owner = channel(t, false);
  assert.deepEqual(await owner.call('GET', '/api/feedback'), { status: 404, data: { error: 'not-found' } });
  assert.equal((await owner.call('POST', '/api/feedback/1', { status: 'sent' })).status, 404);
  assert.equal('feedback' in owner.frames(), false);

  const { store, call, frames } = channel(t, true);
  assert.deepEqual(await call('GET', '/api/feedback'), { status: 200, data: { drafts: [] } });
  assert.deepEqual(frames().feedback, { drafts: [] });
  const made = draftFeedback(store, { what: '点了没反应', quote: '这个不好用' }, now) as { id: number; text: string };
  const draft = { id: made.id, createdAt: now, text: made.text };
  assert.deepEqual(await call('GET', '/api/feedback'), { status: 200, data: { drafts: [draft] } });
  assert.deepEqual(frames().feedback, { drafts: [draft] });
  for (const body of [{}, { status: 'pending' }, { status: 'sent', extra: 1 }, 'not json'])
    assert.deepEqual(await call('POST', `/api/feedback/${made.id}`, body), { status: 400, data: { error: 'invalid' } });
  assert.equal((await call('POST', '/api/feedback/999', { status: 'dismissed' })).status, 404);
  assert.equal((await call('POST', `/api/feedback/${made.id}`, { status: 'dismissed' })).status, 204);
  assert.deepEqual(await call('POST', `/api/feedback/${made.id}`, { status: 'sent' }), { status: 409, data: { error: 'decided', status: 'dismissed' } });
  assert.deepEqual(frames().feedback, { drafts: [] });
  // A query string is not taken.
  assert.equal((await call('GET', '/api/feedback?all=1')).status, 400);
});
