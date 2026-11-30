import { mainOrigin } from '../src/channels/app/origin.ts';
// The Mac App's review page routes (docs/app-api.md「复盘（仅本机）」): to-dos,
// work-record search and project cards, for the Mac App on this machine only.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { renderDigest } from '../src/review/digest.ts';
import { shiftDay } from '../src/review/collect.ts';
import { searchDigests } from '../src/review/search.ts';
import { call, deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-10-29T03:00:00Z'), TODAY = '2026-10-29';
const DEVICE = 'abcdefghijklmnopqrstuv';
const SECRET = 'fake-review-app-secret-581';
rememberSecret(SECRET);

function digest(source: string, date: string, cwd: string, prompts: string[]) {
  return renderDigest({ source, date, timezone: 'UTC', sessions: [{ tool: 'Claude Code', file: 'f.jsonl', cwd, branch: 'main', title: null,
    turns: prompts.map((prompt, i) => ({ at: Date.parse(`${date}T08:00:00Z`) + i * 60_000, prompt, reply: '好了', commands: [], failed: false })) }] }).text;
}

function setup(t: TestContext, options: { review?: boolean; tasks?: boolean; pages?: { researchHome?: string; githubIntros?: string; toolkitHome?: string } } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'pal-app-review-'));
  const store = new Store(join(home, 'pal.db')), key = deviceKey();
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  const reviewDir = join(home, 'review');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC',
    ...(options.review === false ? {} : { reviewDir, reviewInfo: { machines: ['mac-a', 'mac-b'], at: '04:30' } }),
    ...(options.tasks ? { taskStart: { defaultCwd: home, kinds: ['claude'], palHome: home, destination: () => 'app', poke: () => {} } } : {}), ...options.pages });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  const outputs: string[] = [];
  async function request(method: string, path: string, body?: unknown, extra: { remoteAddress?: string; headers?: Record<string, string>; unsigned?: boolean } = {}) {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method, path, pathname: url.pathname, query: url.searchParams, via: mainOrigin(extra.remoteAddress ?? '127.0.0.1', extra.headers ?? {}), remoteAddress: extra.remoteAddress ?? '127.0.0.1',
      headers: { ...(extra.unsigned ? {} : signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: text })), ...extra.headers },
      body: Buffer.from(text) }, response, new AbortController().signal);
    outputs.push(JSON.stringify(data));
    return { status, data };
  }
  const write = (source: string, date: string, text: string) => {
    mkdirSync(join(reviewDir, 'digests', source), { recursive: true });
    writeFileSync(join(reviewDir, 'digests', source, `${date}.md`), text);
  };
  return { store, key, channel, request, outputs, write, reviewDir, home };
}

// The to-dos reach the iPhone too (老板 2026-11-02「先放 To-do 和 Research 到手机」).
const PHONE_ROUTES: [string, string, unknown?][] = [['GET', '/api/todos'], ['POST', '/api/todos/1/close', { note: 'x' }]];
const ROUTES: [string, string, unknown?][] = [['GET', '/api/review'], ['GET', '/api/review/search?q=x'], ['GET', '/api/review/recent'],
  ['GET', '/api/projects'], ['GET', '/api/projects?q=x'], ['PUT', '/api/projects', { path: '/x', name: 'x', summary: 'x' }], ['DELETE', '/api/projects?path=%2Fx'],
  ['POST', '/api/projects/describe', { path: '/x' }]];

test('review routes answer only this machine, a signed request and an active device', async t => {
  const { store, request } = setup(t);
  for (const [method, path, body] of ROUTES) {
    for (const remoteAddress of ['192.168.1.2', '::ffff:127.0.0.1'])
      assert.deepEqual(await request(method, path, body, { remoteAddress }), { status: 403, data: { error: 'local-only' } }, `${method} ${path} ${remoteAddress}`);
    for (const header of ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for'])
      assert.deepEqual(await request(method, path, body, { headers: { [header]: '' } }), { status: 403, data: { error: 'local-only' } }, `${method} ${path} ${header}`);
    assert.equal((await request(method, path, body, { unsigned: true })).status, 401);
    assert.deepEqual(await request(method, path, body), { status: 403, data: { error: 'pending' } });
  }
  for (const [method, path, body] of PHONE_ROUTES) {
    assert.deepEqual(await request(method, path, body, { remoteAddress: '192.168.1.2' }), { status: 403, data: { error: 'pending' } }, `${method} ${path}`);
    assert.deepEqual(await request(method, path, body, { headers: { 'cf-ray': 'x' } }), { status: 403, data: { error: 'pending' } }, `${method} ${path}`);
    assert.equal((await request(method, path, body, { unsigned: true, headers: { 'cf-ray': 'x' } })).status, 401);
  }
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.equal((await request('GET', '/api/todos')).status, 200);
  assert.deepEqual(await request('GET', '/api/todos', undefined, { headers: { 'cf-ray': 'x' } }), { status: 200, data: { items: [], pages: [] } });
  store.setAppDeviceStatus(DEVICE, 'revoked');
  assert.equal((await request('GET', '/api/todos')).status, 403);
});

// Which of the pages beside the core's own this pal has: a pal Heya set up
// for a friend has none, the owner's has those its config and records give.
test('todos say which of Research, GitHub and Toolkit this pal has', async t => {
  const none = setup(t);
  none.store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual((await none.request('GET', '/api/todos')).data.pages, []);
  const home = mkdtempSync(join(tmpdir(), 'pal-app-pages-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const toolkit = (tools: unknown[]) => writeFileSync(join(home, 'toolkit.json'), JSON.stringify({ checkedAt: now, machines: [{ name: 'mac-a', checkedAt: now }], tools }));
  const all = setup(t, { pages: { researchHome: join(home, 'research'), githubIntros: join(home, 'intros'), toolkitHome: home } });
  all.store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual((await all.request('GET', '/api/todos')).data.pages, ['research', 'github'], 'no toolkit.json yet');
  toolkit([]);
  assert.deepEqual((await all.request('GET', '/api/todos')).data.pages, ['research', 'github'], 'the check found no tool (no `use` here)');
  toolkit([{ name: 'chrome-use', cells: { 'mac-a': { version: '1.0.0' } } }]);
  assert.deepEqual((await all.request('GET', '/api/todos')).data.pages, ['research', 'github', 'toolkit']);
});

test('todos: the open-items list, and closing one with a note (404, 409, 400)', async t => {
  const { store, request, outputs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  const old = store.addOpenItem('早关的', '详情', undefined, now - 10 * day);
  store.closeOpenItem(old, '很早就做完', now - 8 * day);
  const recent = store.addOpenItem('近关的', '详情', 'mac-a · ~/code/pal', now - 3 * day);
  store.closeOpenItem(recent, '上周做完', now - 2 * day);
  const open = store.addOpenItem('没做完', `第一行\n第二行 ${SECRET}`, 'mac-a · ~/code/pal', now - day);
  const listed = await request('GET', '/api/todos');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.items.map((item: any) => item.id), [recent, open]);
  assert.deepEqual(Object.keys(listed.data.items[1]).sort(), ['closeNote', 'closedAt', 'createdAt', 'detail', 'id', 'origin', 'title', 'updatedAt']);
  assert.equal(listed.data.items[0].closeNote, '上周做完');
  for (const body of [{}, { note: '' }, { note: '   ' }, { note: 'x'.repeat(501) }, { note: 1 }, { note: 'x', extra: 1 }, { note: '\ud800' }, '[]', '{'])
    assert.deepEqual(await request('POST', `/api/todos/${open}/close`, body), { status: 400, data: { error: 'invalid' } }, JSON.stringify(body));
  assert.deepEqual(await request('POST', `/api/todos/${open}/close?x=1`, { note: 'x' }), { status: 400, data: { error: 'invalid' } });
  assert.deepEqual(await request('GET', '/api/todos?all=1'), { status: 400, data: { error: 'invalid' } });
  assert.deepEqual(await request('POST', '/api/todos/999/close', { note: 'x' }), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(await request('POST', '/api/todos/abc/close', { note: 'x' }), { status: 404, data: { error: 'not-found' } });
  const closed = await request('POST', `/api/todos/${open}/close`, { note: `老板在 App 里标记做完 ${SECRET}` });
  assert.equal(closed.status, 200);
  assert.deepEqual([closed.data.item.id, closed.data.item.closedAt], [open, now]);
  assert.match(closed.data.item.closeNote, /^老板在 App 里标记做完 /);
  assert.deepEqual(await request('POST', `/api/todos/${open}/close`, { note: 'again' }), { status: 409, data: { error: 'closed' } });
  assert.deepEqual(await request('POST', `/api/todos/${old}/close`, { note: 'again' }), { status: 409, data: { error: 'closed' } });
  assert.ok(!outputs.join('\n').includes(SECRET));
});

test('review search: the same hits in the same order and caps as the CLI, structured; days and query checks', async t => {
  const { store, request, outputs, write, reviewDir } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/review/search?q=采集'), { status: 404, data: { error: 'no-records' } });
  write('mac-a', TODAY, digest('mac-a', TODAY, '/Users/me/code/rereel', [`采集程序在哪 ${SECRET}`, '别的事']));
  write('mac-b', shiftDay(TODAY, -3), digest('mac-b', shiftDay(TODAY, -3), '/Users/me/code/dev', ['采集程序的结果写进 Postgres']));
  write('mac-a', shiftDay(TODAY, -100), digest('mac-a', shiftDay(TODAY, -100), '/x', ['采集程序 老记录']));
  const found = await request('GET', '/api/review/search?q=' + encodeURIComponent('采集程序'));
  assert.equal(found.status, 200);
  assert.equal(found.data.total, 2);
  assert.deepEqual(found.data.hits.map((hit: any) => [hit.source, hit.date]), [['mac-a', TODAY], ['mac-b', shiftDay(TODAY, -3)]]);
  assert.deepEqual(Object.keys(found.data.hits[0]).sort(), ['date', 'header', 'line', 'snippet', 'source']);
  assert.match(found.data.hits[0].header, /~\/code\/rereel/);
  const cli = searchDigests(reviewDir, '采集程序', { today: TODAY }).split('\n').filter(line => line.startsWith('- '));
  assert.deepEqual(found.data.hits.map((hit: any) => `- ${hit.source} · ${hit.date} · ${hit.header} · 第 ${hit.line} 行：${hit.snippet}`), cli);
  assert.equal((await request('GET', '/api/review/search?q=' + encodeURIComponent('采集程序') + '&days=120')).data.total, 3);
  assert.deepEqual((await request('GET', '/api/review/search?q=' + encodeURIComponent('天气预报'))).data, { hits: [], total: 0 });
  for (let i = 0; i < 30; i++) write('mac-a', shiftDay(TODAY, -10 - i), digest('mac-a', shiftDay(TODAY, -10 - i), '/y', [`采集程序 第 ${i} 次`]));
  const many = await request('GET', '/api/review/search?q=' + encodeURIComponent('采集程序'));
  assert.equal(many.data.total, 32);
  assert.equal(many.data.hits.length, 20);
  assert.deepEqual(many.data.hits.map((hit: any) => `- ${hit.source} · ${hit.date} · ${hit.header} · 第 ${hit.line} 行：${hit.snippet}`),
    searchDigests(reviewDir, '采集程序', { today: TODAY }).split('\n').filter(line => line.startsWith('- ')));
  for (const query of ['', '?q=', '?q=%20%20', '?days=7', '?q=x&q=y', '?q=x&days=0', '?q=x&days=3651', '?q=x&days=abc', '?q=x&days=07', '?q=x&days=7&days=8', '?q=x&extra=1'])
    assert.deepEqual(await request('GET', '/api/review/search' + query), { status: 400, data: { error: 'invalid' } }, query);
  assert.equal((await request('GET', '/api/review/search?q=x&days=3650')).status, 200);
  assert.ok(!outputs.join('\n').includes(SECRET));
});

test('review recent: the latest turns of the chosen days, newest first, before any words', async t => {
  const { store, request, outputs, write } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/review/recent'), { status: 404, data: { error: 'no-records' } });
  write('mac-a', TODAY, digest('mac-a', TODAY, '/Users/me/code/rereel', [`采集程序在哪 ${SECRET}`, '第二句\n换了行' + '长'.repeat(300)]));
  write('mac-b', shiftDay(TODAY, -3), digest('mac-b', shiftDay(TODAY, -3), '/Users/me/code/dev', ['结果写进 Postgres']));
  write('mac-a', shiftDay(TODAY, -100), digest('mac-a', shiftDay(TODAY, -100), '/x', ['老记录']));
  const recent = await request('GET', '/api/review/recent');
  assert.equal(recent.status, 200);
  assert.equal(recent.data.total, 3);
  assert.deepEqual(recent.data.hits.map((hit: any) => [hit.source, hit.date, hit.snippet.slice(0, 10)]),
    [['mac-a', TODAY, '08:01 第二句 '], ['mac-a', TODAY, '08:00 采集程序'], ['mac-b', shiftDay(TODAY, -3), '08:00 结果写进']]);
  assert.deepEqual(Object.keys(recent.data.hits[0]).sort(), ['date', 'header', 'line', 'snippet', 'source']);
  assert.match(recent.data.hits[0].header, /~\/code\/rereel/);
  assert.equal([...recent.data.hits[0].snippet].length, 161);
  assert.equal(recent.data.hits[2].snippet, '08:00 结果写进 Postgres'); // the owner's words, not the reply
  assert.ok(recent.data.hits[0].snippet.endsWith('…'));
  assert.equal((await request('GET', '/api/review/recent?days=120')).data.total, 4);
  assert.equal((await request('GET', '/api/review/recent?days=1')).data.total, 2);
  for (let i = 0; i < 40; i++) write('mac-b', shiftDay(TODAY, -10 - i), digest('mac-b', shiftDay(TODAY, -10 - i), '/y', [`第 ${i} 次`]));
  const many = await request('GET', '/api/review/recent');
  assert.deepEqual([many.data.total, many.data.hits.length], [43, 30]);
  write('mac-c', TODAY, ['## Codex · ~/z · 09:00–09:01 · 1 轮', '', '**09:00 用户**：[用户直接发来]', '改一下', '', '关键命令：git status', '', '**回复**：好'].join('\n'));
  assert.equal((await request('GET', '/api/review/recent')).data.hits[0].snippet, '09:00 改一下');
  write('mac-c', TODAY, ['## Codex · ~/z · 09:00–09:01 · 1 轮', '', '**09:00 用户**：帮我检查', '', '**回复（中断/出错）**：失败正文'].join('\n'));
  assert.equal((await request('GET', '/api/review/recent')).data.hits[0].snippet, '09:00 帮我检查');
  for (const query of ['?q=x', '?days=0', '?days=3651', '?days=07', '?days=abc', '?days=7&days=8'])
    assert.deepEqual(await request('GET', '/api/review/recent' + query), { status: 400, data: { error: 'invalid' } }, query);
  assert.ok(!JSON.stringify(recent.data).includes(SECRET));
  assert.ok(!outputs.join('\n').includes(SECRET));
});

test('review info: the Macs whose work records are collected and when, for the Search page', async t => {
  const { store, request } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/review'), { status: 200, data: { machines: ['mac-a', 'mac-b'], at: '04:30' } });
  assert.deepEqual(await request('GET', '/api/review?x=1'), { status: 400, data: { error: 'invalid' } });
});

test('review info and search without config.review are no-records', async t => {
  const { store, request } = setup(t, { review: false });
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/review'), { status: 404, data: { error: 'no-records' } });
  assert.deepEqual(await request('GET', '/api/review/search?q=x'), { status: 404, data: { error: 'no-records' } });
  assert.deepEqual(await request('GET', '/api/review/recent'), { status: 404, data: { error: 'no-records' } });
});

test('projects: list, search, replace keeping createdAt, delete by path, and validation', async t => {
  const { store, request, outputs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/projects'), { status: 200, data: { projects: [] } });
  store.setProject('/srv/older', '旧项目', '老的', '', now - day);
  const made = await request('PUT', '/api/projects', { path: '/srv/rereel', name: 'rereel', summary: '视频采集', resources: `外置盘 /Volumes/T7 ${SECRET}` });
  assert.equal(made.status, 200);
  assert.deepEqual(Object.keys(made.data.project).sort(), ['createdAt', 'name', 'path', 'resources', 'summary', 'updatedAt']);
  assert.deepEqual([made.data.project.path, made.data.project.createdAt], ['/srv/rereel', now]);
  assert.deepEqual((await request('GET', '/api/projects')).data.projects.map((p: any) => p.path), ['/srv/rereel', '/srv/older']);
  assert.deepEqual((await request('GET', '/api/projects?q=' + encodeURIComponent('视频'))).data.projects.map((p: any) => p.path), ['/srv/rereel']);
  assert.deepEqual((await request('GET', '/api/projects?q=')).data.projects, []);
  const replaced = await request('PUT', '/api/projects', { path: '/srv/older', name: '旧项目', summary: '改过' });
  assert.deepEqual([replaced.data.project.summary, replaced.data.project.resources, replaced.data.project.createdAt, replaced.data.project.updatedAt], ['改过', '', now - day, now]);
  for (const body of [{}, { path: '/x', name: 'x' }, { path: '/x', name: '', summary: 'x' }, { path: '', name: 'x', summary: 'x' }, { path: '/x', name: 'a\nb', summary: 'x' },
    { path: '/x', name: 'x', summary: 'x'.repeat(501) }, { path: '/x', name: 'x', summary: 'x', resources: 1 }, { path: '/x', name: 'x', summary: 'x', extra: 1 }, '[]', '{'])
    assert.deepEqual(await request('PUT', '/api/projects', body), { status: 400, data: { error: 'invalid' } }, JSON.stringify(body));
  assert.deepEqual(await request('PUT', '/api/projects?path=%2Fx', { path: '/x', name: 'x', summary: 'x' }), { status: 400, data: { error: 'invalid' } });
  for (const query of ['', '?q=x', '?path=%2Fx&path=%2Fy', '?path=%2Fx&q=1', '?path='])
    assert.deepEqual(await request('DELETE', '/api/projects' + query), { status: 400, data: { error: 'invalid' } }, query);
  assert.deepEqual(await request('GET', '/api/projects?path=%2Fx'), { status: 400, data: { error: 'invalid' } });
  assert.deepEqual(await request('DELETE', '/api/projects?path=' + encodeURIComponent('/srv/older')), { status: 200, data: { ok: true } });
  assert.deepEqual(await request('DELETE', '/api/projects?path=' + encodeURIComponent('/srv/older')), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(store.projects().map(p => p.path), ['/srv/rereel']);
  assert.ok(!outputs.join('\n').includes(SECRET));
});

test('project describe starts a read-only task in the folder and refuses a card already there, a missing folder and a bad body', async t => {
  assert.deepEqual(await (async () => { const f = setup(t); f.store.setAppDeviceStatus(DEVICE, 'active'); return f.request('POST', '/api/projects/describe', { path: '/tmp' }); })(),
    { status: 503, data: { error: 'busy' } });
  const { store, request, home } = setup(t, { tasks: true });
  store.setAppDeviceStatus(DEVICE, 'active');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pal-project-describe-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const started = await request('POST', '/api/projects/describe', { path: dir + '/' });
  assert.equal(started.status, 200);
  const task = store.agentTask(started.data.id)!;
  assert.deepEqual([task.title, task.cwd, JSON.parse(task.allow!)], [`写项目档案：${basename(dir)}`, dir, { write: null, review: null, draft: null }]);
  const prompt = store.queuedAgentRequests(`task:${task.id}`)[0]!.content;
  assert.ok(prompt.includes(`- 目录：${dir}\n`) && prompt.includes(`先用目录名「${basename(dir)}」`) && prompt.includes(' project set <目录> <名字> <说明> <资源>'), prompt);
  const named = await request('POST', '/api/projects/describe', { path: home, name: ' 复盘 ' });
  assert.equal(named.status, 200);
  assert.equal(store.agentTask(named.data.id)!.title, '写项目档案：复盘');
  assert.ok(store.queuedAgentRequests(`task:${named.data.id}`)[0]!.content.includes('- 名字：复盘\n'));
  store.setProject(dir, 'x', '有了', '', now);
  assert.deepEqual(await request('POST', '/api/projects/describe', { path: dir }), { status: 409, data: { error: 'exists' } });
  // Again rewrites the card there, under its name, starting from what it says.
  const again = await request('POST', '/api/projects/describe', { path: dir, again: true });
  assert.equal(again.status, 200);
  assert.equal(store.agentTask(again.data.id)!.title, '重写项目档案：x');
  const rewrite = store.queuedAgentRequests(`task:${again.data.id}`)[0]!.content;
  assert.ok(rewrite.includes('现在叫「x」') && rewrite.includes('这个目录已经有档案') && rewrite.includes(' project show <目录>'), rewrite);
  assert.deepEqual(await request('POST', '/api/projects/describe', { path: home, again: true }), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(await request('POST', '/api/projects/describe', { path: dir, again: 'yes' }), { status: 400, data: { error: 'invalid' } });
  for (const path of [join(dir, 'missing'), 'relative/dir', '~/' + 'pal-no-such-dir-'.repeat(3), '', join(dir, 'a\nb')])
    assert.deepEqual(await request('POST', '/api/projects/describe', { path }), { status: 400, data: { error: 'cwd' } }, path);
  if (homedir() !== '/') assert.equal((await request('POST', '/api/projects/describe', { path: '~', name: 'n'.repeat(101) })).status, 400);
  for (const body of [{}, { path: 1 }, { path: dir, name: 1 }, { path: dir, extra: 1 }, '[]', '{'])
    assert.deepEqual(await request('POST', '/api/projects/describe', body), { status: 400, data: { error: 'invalid' } }, JSON.stringify(body));
  assert.deepEqual(await request('POST', '/api/projects/describe?x=1', { path: dir }), { status: 400, data: { error: 'invalid' } });
});

// the route once returned before the task started, so the server answered 500 while the task was made.
test('over a real loopback socket project describe answers with the task it started', async t => {
  const { store, key, channel, home } = setup(t, { tasks: true });
  store.setAppDeviceStatus(DEVICE, 'active');
  const port = await channel.start();
  t.after(() => channel.close());
  const body = JSON.stringify({ path: home });
  const reply = await call(port, 'POST', '/api/projects/describe', signedHeaders(key, 'POST', '/api/projects/describe', { device: DEVICE, timestamp: now, body }), body);
  assert.equal(reply.status, 200, JSON.stringify(reply.json));
  assert.deepEqual(store.agentTasksSince(0).map(task => task.id), [(reply.json as { id: number }).id]);
});

test('over a real loopback socket the review routes work, and a tunnel header is still refused', async t => {
  const { store, key, channel } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  const port = await channel.start();
  t.after(() => channel.close());
  const headers = (method: string, path: string) => signedHeaders(key, method, path, { device: DEVICE, timestamp: now });
  const ok = await call(port, 'GET', '/api/todos', headers('GET', '/api/todos'));
  assert.deepEqual([ok.status, ok.json], [200, { items: [], pages: [] }]);
  const denied = await call(port, 'GET', '/api/projects', { ...headers('GET', '/api/projects'), 'cf-ray': 'x' });
  assert.deepEqual([denied.status, denied.json], [403, { error: 'local-only' }]);
});
