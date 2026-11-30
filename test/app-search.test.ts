// Heya's ⌘K search beyond what the App loaded:
// the main chat as far back as kept and every task's whole timeline.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Store, appCodeHash, taskLogical } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { searchApp, searchSnippet } from '../src/channels/app/search.ts';
import { taskDetail } from '../src/channels/app/tasks.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-11-03T03:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv';
const SECRET = 'fake-search-app-secret-219';
rememberSecret(SECRET);

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-search-'));
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC' });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  async function request(path: string) {
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: 'proxy', remoteAddress: '203.0.113.9',
      headers: signedHeaders(key, 'GET', path, { device: DEVICE, timestamp: now, body: '' }), body: Buffer.alloc(0) }, response, new AbortController().signal);
    return { status, data };
  }
  let events = 0;
  const event = (kind: string, text: string, at: number, data?: Record<string, unknown>) => Number(store.db.prepare(
    'INSERT INTO conversation_events(key,kind,outlet,requestId,text,data,createdAt) VALUES (?,?,?,?,?,?,?)').run(`test:${++events}`, kind, 'app', null, text, data ? JSON.stringify(data) : null, at).lastInsertRowid);
  const task = (title: string) => Number(store.db.prepare(
    "INSERT INTO agent_tasks(title,status,outlet,createdAt,updatedAt,cwd,kind) VALUES (?,'idle','app',1000,1000,?,'claude')").run(title, home).lastInsertRowid);
  return { store, request, event, task };
}

test('search finds the main chat\'s words and a task\'s entries, newest first, every word, any case', async t => {
  const f = setup(t);
  const owner = f.event('in', '把 Bark 通知关掉吧', now - 5000, { via: 'app' });
  const reply = f.event('out', '好，Bark 已经关了。', now - 4000, { type: 'reply' });
  f.event('in', '/new bark', now - 3500, { via: 'app', handled: 'command' });
  f.event('out', 'bark 卡片', now - 3400, { type: 'approval' });
  const withdrawn = f.event('in', 'bark 撤回的', now - 3300, { via: 'app' });
  f.event('withdrawn', '', now - 3200, { eventId: withdrawn });
  f.event('out', '#1 关于 bark 的回复', now - 3100, { type: 'reply', tasks: [1] });
  const id = f.task('关闭通知');
  f.store.enqueueAgentRequest({ requestId: 'w1', logical: taskLogical(id), destination: 'app', replyTo: 'app', content: '把 BARK 推送改成按需' }, now - 2000);
  const { status, data } = await f.request(`/api/search?q=${encodeURIComponent('bark  关')}`);
  assert.equal(status, 200);
  assert.deepEqual(data.hits.map((hit: any) => hit.kind === 'chat' ? `chat:${hit.id}:${hit.who}` : `task:${hit.task}:${hit.title}`),
    ['task:1:关闭通知', `chat:${reply}:heya`, `chat:${owner}:owner`], 'only words with both terms; commands, cards and withdrawn words left out, a reply about a task in the task');
  const found = await f.request(`/api/search?q=${encodeURIComponent('bark 按需')}`);
  assert.deepEqual(found.data, { hits: [{ kind: 'task', task: id, title: '关闭通知', status: 'idle', dir: basename(f.store.agentTask(id)!.cwd), at: now - 2000, who: 'heya', text: '把 BARK 推送改成按需' }], total: 1 });
});

test('search returns old closed task titles and timeline state outside the task list window', async t => {
  const f = setup(t), id = f.task('归档 Needle');
  f.store.setAgentTaskStatus(id, 'closed', now - 3 * day);
  assert.ok(!f.store.agentTasksListed(now - day).some(task => task.id === id));
  const title = await f.request('/api/search?q=needle');
  assert.equal(title.status, 200);
  assert.equal(title.data.total, 1);
  assert.deepEqual(title.data.hits, [{ kind: 'task', task: id, title: '归档 Needle', status: 'closed',
    dir: basename(f.store.agentTask(id)!.cwd), at: 1000, who: 'title', text: '归档 Needle' }]);
  f.store.enqueueAgentRequest({ requestId: 'archived', logical: taskLogical(id), destination: 'app', replyTo: 'app', content: '归档的正文' }, now - 4 * day);
  const body = await f.request(`/api/search?q=${encodeURIComponent('正文')}`);
  assert.equal(body.data.hits[0].status, 'closed');
  assert.equal(body.data.hits[0].dir, basename(f.store.agentTask(id)!.cwd));
  const detail = await f.request(`/api/tasks/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.task.status, 'closed');
  assert.equal(body.data.hits[0].dir, detail.data.task.dir);
  // Legacy closed tasks may have no closedAt at all; search must still find them.
  f.store.db.prepare('UPDATE agent_tasks SET closedAt=NULL WHERE id=?').run(id);
  assert.ok(!f.store.agentTasksListed(now - day).some(task => task.id === id));
  assert.deepEqual(searchApp(f.store, 'needle').hits, title.data.hits);
  assert.deepEqual(searchApp(f.store, '正文').hits, body.data.hits);
});

test('title hits keep their own slot, match number/folder and redact metadata', t => {
  const f = setup(t), id = f.task(`needle ${SECRET}`);
  f.store.db.prepare('UPDATE agent_tasks SET cwd=? WHERE id=?').run(`/work/archive-${SECRET}`, id);
  for (let i = 0; i < 12; i++) f.store.enqueueAgentRequest({ requestId: `title-body-${i}`, logical: taskLogical(id), destination: 'app', replyTo: 'app', content: `needle ${i}` }, now + i);
  const found = searchApp(f.store, 'needle');
  assert.equal(found.total, 13);
  assert.equal(found.hits.length, 11);
  assert.equal(found.hits.filter(hit => hit.who === 'title').length, 1);
  assert.ok(!JSON.stringify(found).includes(SECRET));
  assert.equal(searchApp(f.store, `#${id} archive`).hits[0]?.who, 'title');
});

test('search redacts secrets and cuts a long text around its match', t => {
  const f = setup(t);
  f.event('out', `${'前'.repeat(300)}钥匙 ${SECRET} 在这里${'后'.repeat(300)}`, now, { type: 'reply' });
  const [hit] = searchApp(f.store, '钥匙').hits as { text: string }[];
  assert.ok(!hit!.text.includes(SECRET), 'the secret is masked');
  assert.ok(hit!.text.startsWith('…') && hit!.text.endsWith('…') && hit!.text.includes('钥匙'));
  assert.equal(searchSnippet('Ab cd', ['cd']), 'Ab cd');
});

test('search keeps the chat\'s newest 60, each task\'s newest 10, and says how many matched', t => {
  const f = setup(t);
  for (let i = 0; i < 70; i++) f.event('out', `第 ${i} 条 match`, now - 70_000 + i, { type: 'reply' });
  // An older task beyond the chat's 60 newest still comes, as Heya narrows
  // by folder; a busy task keeps its newest 10.
  const old = f.task('旧任务'), busy = f.task('忙任务');
  f.store.enqueueAgentRequest({ requestId: 'old', logical: taskLogical(old), destination: 'app', replyTo: 'app', content: '很早的 match' }, now - 900_000);
  for (let i = 0; i < 15; i++) f.store.enqueueAgentRequest({ requestId: `b${i}`, logical: taskLogical(busy), destination: 'app', replyTo: 'app', content: `忙 ${i} match` }, now - 60_000 + i * 1000);
  const result = searchApp(f.store, 'MATCH');
  const chat = result.hits.filter(hit => hit.kind === 'chat') as { text: string }[];
  const tasks = result.hits.filter(hit => hit.kind === 'task') as { task: number; text: string }[];
  assert.equal(result.total, 86);
  assert.equal(chat.length, 60);
  assert.equal(chat[0]!.text, '第 69 条 match');
  assert.deepEqual(tasks.filter(hit => hit.task === busy).map(hit => hit.text), Array.from({ length: 10 }, (_, i) => `忙 ${14 - i} match`), 'the busy task\'s newest 10');
  assert.ok(tasks.some(hit => hit.task === old && hit.text === '很早的 match'), 'the old task is kept');
  assert.deepEqual(result.hits.map(hit => hit.at), result.hits.map(hit => hit.at).sort((a, b) => b - a), 'newest first');
});

test('search keeps the 200 tasks hit latest', t => {
  const f = setup(t);
  for (let i = 0; i < 201; i++) {
    const id = f.task(`任务 ${i}`);
    f.store.enqueueAgentRequest({ requestId: `t${i}`, logical: taskLogical(id), destination: 'app', replyTo: 'app', content: `第 ${i} 个 match` }, now - 300_000 + i * 1000);
  }
  const texts = searchApp(f.store, 'match').hits.map(hit => (hit as { text: string }).text);
  assert.equal(texts.length, 200);
  assert.ok(!texts.includes('第 0 个 match') && texts.includes('第 1 个 match') && texts[0] === '第 200 个 match', 'the oldest task is the one left out');
});

test('a task\'s detail keeps its last 50 entries, or from an older one asked for', async t => {
  const f = setup(t);
  const id = f.task('长任务');
  for (let i = 0; i < 70; i++) f.store.enqueueAgentRequest({ requestId: `r${i}`, logical: taskLogical(id), destination: 'app', replyTo: 'app', content: `第 ${i} 条` }, now - 70_000 + i * 1000);
  const timeline = (from?: number) => (taskDetail(f.store, id, undefined, now, from) as { timeline: { text: string }[] }).timeline.map(entry => entry.text);
  assert.equal(timeline().length, 50);
  assert.equal(timeline()[0], '第 20 条');
  assert.equal(timeline(now - 70_000 + 5000)[0], '第 5 条', 'from an older entry');
  assert.equal(timeline(now).length, 50, 'from a newer one still keeps 50');
  const { status, data } = await f.request(`/api/tasks/${id}?from=${now - 70_000 + 5000}`);
  assert.equal(status, 200);
  assert.equal(data.timeline.length, 65);
});

test('search and a task\'s detail turn away bad queries', async t => {
  const f = setup(t);
  const id = f.task('x');
  for (const path of ['/api/search', '/api/search?q=', '/api/search?q=%20', `/api/search?q=${'a'.repeat(201)}`, '/api/search?q=a&q=b', '/api/search?q=a&x=1',
    `/api/tasks/${id}?from=-1`, `/api/tasks/${id}?from=1&from=2`, `/api/tasks/${id}?x=1`, `/api/tasks/${id}?from=01`]) {
    assert.deepEqual(await f.request(path), { status: 400, data: { error: 'invalid' } }, path);
  }
  assert.equal((await f.request(`/api/search?q=${'a'.repeat(200)}`)).status, 200);
});

test('body-hit tasks keep priority over newer title-only hits', t => {
  const f = setup(t), bodies: number[] = [];
  for (let i = 0; i < 30; i++) {
    const id = f.task('older'); bodies.push(id);
    f.store.enqueueAgentRequest({ requestId: `body-${i}`, logical: taskLogical(id), destination: 'app', replyTo: 'app', content: 'needle body' }, 100 + i);
  }
  for (let i = 0; i < 250; i++) f.task('needle title');
  const result = searchApp(f.store, 'needle');
  const kept = new Set(result.hits.filter(h => h.kind === 'task').map(h => h.task));
  assert.equal(result.total, 280);
  assert.equal(kept.size, 200);
  assert.ok(bodies.every(id => kept.has(id)));
  // A newer title on an older body task must not affect which 200 body tasks win.
  for (let i = 0; i < 201; i++) {
    const id = f.task(i === 0 ? 'word' : 'body');
    f.store.enqueueAgentRequest({ requestId: `word-${i}`, logical: taskLogical(id), destination: 'app', replyTo: 'app', content: `word ${i}` }, 100 + i);
  }
  const words = searchApp(f.store, 'word');
  assert.equal(new Set(words.hits.filter(h => h.kind === 'task').map(h => h.task)).size, 200);
  assert.ok(!words.hits.some(h => h.kind === 'task' && h.task === 281));
});

test('title task numbers match complete terms only', t => {
  const f = setup(t);
  f.store.db.prepare("INSERT INTO agent_tasks(id,title,status,outlet,createdAt,updatedAt,cwd,kind) VALUES (852,'archive','idle','app',1000,2000,'/work/project','claude')").run();
  for (const query of ['#', '8', '85', '#85', 'x852', '8520']) assert.equal(searchApp(f.store, query).total, 0, query);
  for (const query of ['852', '#852', '#852 project', '852 archive']) assert.equal(searchApp(f.store, query).hits[0]?.who, 'title', query);
  f.task('literal # and 8');
  assert.equal(searchApp(f.store, '#').total, 1, 'literal title text still matches');
});

test('title time agrees with task detail before and after a report regardless of updates', async t => {
  const f = setup(t);
  for (const reported of [false, true]) {
    const id = f.task('needle');
    if (reported) f.store.reportAgentTask('report-time', [], id, 'done', 'answered', 2000);
    f.store.setAgentTaskStatus(id, 'closed', 9000);
    const detail = await f.request(`/api/tasks/${id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.task.reportedAt, reported ? 2000 : null);
    assert.equal(searchApp(f.store, `#${id}`).hits[0]?.at, Math.max(detail.data.task.createdAt, detail.data.task.reportedAt ?? 0));
  }
});

test('one invalid projected task does not fail the search route', async t => {
  const f = setup(t), bad = f.task('needle broken'), good = f.task('needle healthy');
  f.store.db.prepare('UPDATE agent_tasks SET lead=? WHERE id=?').run('invalid-pick', bad);
  assert.throws(() => f.store.agentTask(bad), /task-agent-invalid/);
  const result = await f.request('/api/search?q=needle');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.hits.map((h: any) => h.task), [good]);
  assert.equal(result.data.total, 1);
});
