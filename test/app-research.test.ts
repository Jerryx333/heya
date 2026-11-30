import { mainOrigin } from '../src/channels/app/origin.ts';
// The Mac App's Research page routes (docs/app-api.md「Research（仅本机）」):
// sample-research-tool's reports through its own CLI, for the Mac App on this machine only.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { Research, researchRun, type ResearchRun } from '../src/channels/app/research.ts';
import { readConfig } from '../src/config/index.ts';
import { call, deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-10-31T03:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv';
const REPORT = { slug: 'ecc', title: 'ECC 是什么', question: 'ECC 值不值得装？', status: 'published', created: '2026-10-27', published: '2026-10-27',
  tweet: 'https://x.com/u/status/1', url: 'https://example.test/@u/ecc' };
const DRAFT = { slug: 'xuanxue-trading', title: '玄学炒股', question: '玄学能炒股吗？', status: 'draft', created: '2026-10-23', published: '', tweet: '', url: '' };

type Call = { args: string[]; input?: string };
// A fake CLI: answers by command, records each call and its stdin.
function fakeRun(answers: Record<string, (args: string[], input?: string) => { code?: number; stdout: string } | Promise<{ code?: number; stdout: string }>>, calls: Call[]): ResearchRun {
  return async (args, options) => {
    calls.push({ args, ...(options.input ? { input: options.input } : {}) });
    const answer = answers[args[0]!];
    if (!answer) return { code: 1, stdout: JSON.stringify({ ok: false, error: '用法' }) };
    const { code = 0, stdout } = await answer(args, options.input);
    return { code, stdout };
  };
}
const ok = (value: Record<string, unknown>) => ({ stdout: JSON.stringify({ ok: true, ...value }) });
const failure = (error: string) => ({ code: 1, stdout: JSON.stringify({ ok: false, error }) });
// Deployed, but the check after did not pass: the CLI's ok false with stage "verify".
const verifyFailed = (value: Record<string, unknown>) => ({ code: 1, stdout: JSON.stringify({ ok: false, stage: 'verify', error: '已重新部署，但源站 90 秒内一直还在给这篇', ...value }) });

function setup(t: TestContext, options: { research?: boolean; tasks?: boolean; run?: ResearchRun; namer?: (id: number, words: string) => void } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'pal-app-research-'));
  const researchHome = join(home, 'sample-research-tool');
  mkdirSync(researchHome);
  const store = new Store(join(home, 'pal.db')), key = deviceKey();
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  const calls: Call[] = [];
  const run = options.run ?? fakeRun({
    list: () => ok({ reports: [REPORT, DRAFT] }),
    show: args => args[1] === 'ecc' ? ok({ report: { ...REPORT, body: '\n## 摘要\n\n正文\n' } })
      : failure(`ENOENT: no such file or directory, open '${researchHome}/reports/${args[1]}/report.md'`),
    edit: (args, input) => args[1] === 'broken' ? failure('部署失败')
      : ok({ slug: args[1], changed: true, deployed: args[1] === 'ecc', report: { ...REPORT, slug: args[1], title: args[3], question: args[5], body: input ?? '' },
        ...(args[1] === 'untracked' ? { warning: '已保存，但 git 提交失败：fatal: /secret/path' } : {}) }),
    rm: args => args[1] === 'missing' ? failure('ENOENT: no such file') : args[1] === 'broken' ? { code: 1, stdout: 'not json' }
      : args[1] === 'ecc' ? ok({ slug: 'ecc', url: REPORT.url, deployed: true, edge: 'cached', cacheStatus: 'HIT', age: 60, expires: '2026-11-07T02:59:00.000Z',
        warnings: ['源站已撤下，但正式地址在 /secret/path 附近还有缓存'] })
      : args[1] === 'stuck' ? verifyFailed({ slug: 'stuck', url: 'https://example.test/@u/stuck', deployed: true })
      : ok({ slug: args[1], deployed: false }),
    ship: args => args[1] === 'ecc' ? failure('报告已经 published；要补发推文按 SKILL.md 第 8 步') : args[1] === 'broken' ? failure('部署失败')
      : args[1] === 'slow-site' ? verifyFailed({ slug: args[1], url: 'https://example.test/@u/slow-site', published: true, tweeted: false })
      : args[1] === 'tweet-stage' ? { code: 1, stdout: JSON.stringify({ ok: false, stage: 'tweet', published: true, error: 'x' }) }
      : ok({ slug: args[1], url: `https://example.test/@u/${args[1]}`, tweeted: false, ...(args[1] === 'untracked' ? { warning: '发布成功，但 git 提交失败：fatal: /secret/path' } : {}) }),
    unpublish: args => args[1] === 'xuanxue-trading' ? failure('报告不是 published，不用撤下') : args[1] === 'broken' ? failure('部署失败')
      : args[1] === 'stuck' ? verifyFailed({ slug: 'stuck', url: 'https://example.test/@u/stuck', deployed: true })
      : args[1] === 'unchecked' ? ok({ slug: args[1], url: 'https://example.test/@u/unchecked', deployed: true, edge: 'unknown', edgeError: 'fetch /secret/path failed',
        warning: '已撤下，但 git 提交失败：fatal: /secret/path' })
      : args[1] === 'odd-expiry' ? ok({ slug: args[1], url: 'u', deployed: true, edge: 'cached', expires: 'soon' })
      : ok({ slug: args[1], url: REPORT.url, deployed: true, edge: 'gone' }),
  }, calls);
  const logs: string[] = [];
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', log: line => logs.push(line),
    ...(options.research === false ? {} : { researchHome, researchRun: run }),
    ...(options.tasks ? { taskStart: { defaultCwd: home, kinds: ['claude'], palHome: home, destination: () => 'app', poke: () => {}, ...(options.namer ? { namer: options.namer } : {}) } } : {}) });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  async function request(method: string, path: string, body?: unknown, extra: { remoteAddress?: string; headers?: Record<string, string>; unsigned?: boolean } = {}) {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method, path, pathname: url.pathname, query: url.searchParams, via: mainOrigin(extra.remoteAddress ?? '127.0.0.1', extra.headers ?? {}), remoteAddress: extra.remoteAddress ?? '127.0.0.1',
      headers: { ...(extra.unsigned ? {} : signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: text })), ...extra.headers },
      body: Buffer.from(text) }, response, new AbortController().signal);
    return { status, data };
  }
  return { store, key, channel, request, calls, logs, home, researchHome };
}

const EDIT = { title: '新标题', question: '新问题？', body: '\n## 摘要\n\n改过的正文\n' };
// Every route reaches the iPhone too (老板 2026-11-02「先放 To-do 和 Research 到手机」, then「补齐操作」#189).
const ROUTES: [string, string, unknown?][] = [['GET', '/api/research'], ['GET', '/api/research/ecc'], ['POST', '/api/research', { question: 'x' }],
  ['PUT', '/api/research/ecc', EDIT], ['DELETE', '/api/research/ecc'], ['POST', '/api/research/xuanxue-trading/publish'], ['POST', '/api/research/ecc/unpublish']];

test('research routes answer a signed request from an active device, here or through the tunnel', async t => {
  const { store, request, calls } = setup(t);
  for (const [method, path, body] of ROUTES) {
    assert.equal((await request(method, path, body, { unsigned: true })).status, 401);
    assert.deepEqual(await request(method, path, body), { status: 403, data: { error: 'pending' } });
    assert.deepEqual(await request(method, path, body, { remoteAddress: '192.168.1.2' }), { status: 403, data: { error: 'pending' } }, `${method} ${path}`);
    assert.deepEqual(await request(method, path, body, { headers: { 'cf-ray': 'x' } }), { status: 403, data: { error: 'pending' } }, `${method} ${path}`);
  }
  assert.deepEqual(calls, []);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.equal((await request('GET', '/api/research')).status, 200);
  assert.equal((await request('GET', '/api/research', undefined, { headers: { 'cf-ray': 'x' } })).status, 200);
  assert.equal((await request('PUT', '/api/research/ecc', EDIT, { headers: { 'cf-ray': 'x' } })).status, 200);
  assert.deepEqual(await request('PATCH', '/api/research/ecc', EDIT), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(await request('POST', '/api/research/ecc', EDIT), { status: 404, data: { error: 'not-found' } });
});

test('without researchHome every research route is 404 no-research', async t => {
  const { store, request } = setup(t, { research: false, tasks: true });
  store.setAppDeviceStatus(DEVICE, 'active');
  for (const [method, path, body] of ROUTES) assert.deepEqual(await request(method, path, body), { status: 404, data: { error: 'no-research' } }, `${method} ${path}`);
});

test('list and show pass the CLI JSON on; a missing report is 404, a broken CLI 502; bad slugs and queries are 400', async t => {
  const { store, request, calls } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/research'), { status: 200, data: { reports: [REPORT, DRAFT] } });
  assert.deepEqual(await request('GET', '/api/research/ecc'), { status: 200, data: { report: { ...REPORT, body: '\n## 摘要\n\n正文\n' } } });
  assert.deepEqual(await request('GET', '/api/research/missing'), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(calls.map(c => c.args), [['list'], ['show', 'ecc'], ['show', 'missing']]);
  calls.length = 0;
  for (const path of ['/api/research/Upper', '/api/research/a_b', '/api/research/a.b', '/api/research/%61', `/api/research/${'a'.repeat(101)}`, '/api/research/ecc?x=1', '/api/research?q=x'])
    assert.deepEqual(await request('GET', path), { status: 400, data: { error: 'invalid' } }, path);
  assert.deepEqual(await request('GET', '/api/research/a/b'), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(calls, []);
});

test('a CLI answer that is not its JSON, or a report with an unsafe slug, is 502 research-failed', async t => {
  for (const stdout of ['not json', '[]', JSON.stringify({ ok: true }), JSON.stringify({ ok: true, reports: [{ ...REPORT, slug: '../x' }] }),
    JSON.stringify({ ok: true, reports: [{ ...REPORT, title: 1 }] })]) {
    const { store, request } = setup(t, { run: async () => ({ code: 0, stdout }) });
    store.setAppDeviceStatus(DEVICE, 'active');
    assert.deepEqual(await request('GET', '/api/research'), { status: 502, data: { error: 'research-failed' } }, stdout);
  }
  const { store, request } = setup(t, { run: async () => ({ code: 1, stdout: JSON.stringify({ ok: true, reports: [] }) }) });
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('GET', '/api/research'), { status: 502, data: { error: 'research-failed' } });
});

test('save hands the whole report to research edit, the body on stdin; deploy failure is 502, a commit warning only a code', async t => {
  const { store, request, calls, logs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  const saved = await request('PUT', '/api/research/ecc', { ...EDIT, title: '  新标题  ' });
  assert.deepEqual(saved, { status: 200, data: { report: { ...REPORT, ...EDIT }, changed: true, deployed: true } });
  assert.deepEqual(calls.at(-1), { args: ['edit', 'ecc', '--title', '新标题', '--question', '新问题？', '--body-file', '-'], input: EDIT.body });
  assert.ok(logs.includes(`app research-edit device=${DEVICE} changed=true deployed=true`), logs.join('\n'));
  // A title or question that looks like an option is still the option's value.
  await request('PUT', '/api/research/xuanxue-trading', { ...EDIT, title: '--question' });
  assert.deepEqual(calls.at(-1)!.args.slice(2, 4), ['--title', '--question']);
  assert.deepEqual(await request('PUT', '/api/research/broken', EDIT), { status: 502, data: { error: 'deploy-failed' } });
  const warned = await request('PUT', '/api/research/untracked', EDIT);
  assert.equal(warned.data.warning, 'commit');
  assert.ok(!JSON.stringify(warned.data).includes('/secret/path'));
  const count = calls.length;
  for (const body of [{}, { title: 'x', question: 'x' }, { ...EDIT, title: '' }, { ...EDIT, title: '  ' }, { ...EDIT, title: 'a\nb' }, { ...EDIT, question: 'a\rb' },
    { ...EDIT, title: 'x'.repeat(201) }, { ...EDIT, question: 'x'.repeat(2001) }, { ...EDIT, body: 1 }, { ...EDIT, body: 'x'.repeat(500_001) },
    { ...EDIT, body: '\ud800' }, { ...EDIT, status: 'draft' }, '[]', '{'])
    assert.deepEqual(await request('PUT', '/api/research/ecc', body), { status: 400, data: { error: 'invalid' } }, JSON.stringify(body).slice(0, 80));
  assert.deepEqual(await request('PUT', '/api/research/ecc?x=1', EDIT), { status: 400, data: { error: 'invalid' } });
  assert.equal(calls.length, count);
});

test('delete runs research rm and says what the site still shows of a published one; a missing report is 404, a broken CLI 502, a body 400', async t => {
  const { store, request, calls, logs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  const removed = await request('DELETE', '/api/research/ecc');
  assert.deepEqual(removed, { status: 200, data: { ok: true, deployed: true, site: 'cached', expires: '2026-11-07T02:59:00.000Z' } });
  assert.deepEqual(await request('DELETE', '/api/research/xuanxue-trading'), { status: 200, data: { ok: true, deployed: false } });
  // Deleted and deployed, but the site still served it when the CLI stopped looking.
  assert.deepEqual(await request('DELETE', '/api/research/stuck'), { status: 200, data: { ok: true, deployed: true, site: 'still-up' } });
  assert.deepEqual(await request('DELETE', '/api/research/missing'), { status: 404, data: { error: 'not-found' } });
  assert.deepEqual(await request('DELETE', '/api/research/broken'), { status: 502, data: { error: 'research-failed' } });
  assert.deepEqual(calls.map(c => c.args), [['rm', 'ecc'], ['rm', 'xuanxue-trading'], ['rm', 'stuck'], ['rm', 'missing'], ['rm', 'broken']]);
  assert.ok(logs.includes(`app research-remove device=${DEVICE} deployed=true site=cached`), logs.join('\n'));
  assert.ok(logs.includes(`app research-remove device=${DEVICE} deployed=false`));
  assert.ok(!JSON.stringify(removed.data).includes('/secret/path'));
  assert.deepEqual(await request('DELETE', '/api/research/ecc', { x: 1 }), { status: 400, data: { error: 'invalid' } });
  assert.equal(calls.length, 5);
});

test('publish runs research ship --no-tweet; a page not up by the end of the check is published all the same', async t => {
  const { store, request, calls, logs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('POST', '/api/research/xuanxue-trading/publish'), { status: 200, data: { ok: true, live: true } });
  assert.deepEqual(calls.at(-1), { args: ['ship', 'xuanxue-trading', '--no-tweet'] });
  assert.ok(logs.includes(`app research-publish device=${DEVICE} live=true`), logs.join('\n'));
  assert.deepEqual(await request('POST', '/api/research/slow-site/publish'), { status: 200, data: { ok: true, live: false } });
  const warned = await request('POST', '/api/research/untracked/publish');
  assert.deepEqual(warned, { status: 200, data: { ok: true, live: true, warning: 'commit' } });
  // Published already (here or by a session): nothing done.
  assert.deepEqual(await request('POST', '/api/research/ecc/publish'), { status: 409, data: { error: 'state-changed' } });
  assert.deepEqual(await request('POST', '/api/research/broken/publish'), { status: 502, data: { error: 'deploy-failed' } });
  // Only the check after the deploy is an answer; a stop at another stage is a failure.
  assert.deepEqual(await request('POST', '/api/research/tweet-stage/publish'), { status: 502, data: { error: 'research-failed' } });
  const count = calls.length;
  for (const [path, body] of [['/api/research/xuanxue-trading/publish', { x: 1 }], ['/api/research/xuanxue-trading/publish', '{}'], ['/api/research/Upper/publish', undefined],
    ['/api/research/xuanxue-trading/publish?tweet=1', undefined]] as [string, unknown][])
    assert.deepEqual(await request('POST', path, body), { status: 400, data: { error: 'invalid' } }, path);
  for (const [method, path] of [['POST', '/api/research/ecc/tweet'], ['GET', '/api/research/ecc/publish'], ['PUT', '/api/research/ecc/unpublish'], ['POST', '/api/research/ecc/publish/x']])
    assert.deepEqual(await request(method, path), { status: 404, data: { error: 'not-found' } }, `${method} ${path}`);
  assert.equal(calls.length, count);
  assert.ok(!JSON.stringify(warned.data).includes('/secret/path'));
});

test('unpublish runs research unpublish and says what the site still shows; a draft is 409', async t => {
  const { store, request, calls, logs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  assert.deepEqual(await request('POST', '/api/research/ecc/unpublish'), { status: 200, data: { ok: true, deployed: true, site: 'gone' } });
  assert.deepEqual(calls.at(-1), { args: ['unpublish', 'ecc'] });
  assert.ok(logs.includes(`app research-unpublish device=${DEVICE} site=gone`), logs.join('\n'));
  const unchecked = await request('POST', '/api/research/unchecked/unpublish');
  assert.deepEqual(unchecked, { status: 200, data: { ok: true, deployed: true, site: 'unknown', warning: 'commit' } });
  assert.ok(!JSON.stringify(unchecked.data).includes('/secret/path'));
  assert.deepEqual(await request('POST', '/api/research/stuck/unpublish'), { status: 200, data: { ok: true, deployed: true, site: 'still-up' } });
  // An expiry that is not a time is left out.
  assert.deepEqual(await request('POST', '/api/research/odd-expiry/unpublish'), { status: 200, data: { ok: true, deployed: true, site: 'cached' } });
  assert.deepEqual(await request('POST', '/api/research/xuanxue-trading/unpublish'), { status: 409, data: { error: 'state-changed' } });
  assert.deepEqual(await request('POST', '/api/research/broken/unpublish'), { status: 502, data: { error: 'deploy-failed' } });
});

test('a CLI stopped at its timeout is 504 research-timeout: it may have done part of the work', async t => {
  const { store, request } = setup(t, { run: async () => ({ code: null, stdout: '', timedOut: true }) });
  store.setAppDeviceStatus(DEVICE, 'active');
  for (const [method, path] of [['GET', '/api/research'], ['DELETE', '/api/research/ecc'], ['POST', '/api/research/xuanxue-trading/publish'], ['POST', '/api/research/ecc/unpublish']])
    assert.deepEqual(await request(method, path), { status: 504, data: { error: 'research-timeout' } }, `${method} ${path}`);
});

test('edits and removals run one at a time, reads do not wait for them', async t => {
  let running = 0, most = 0;
  const events: string[] = [];
  const slow = async (args: string[]) => {
    running++; most = Math.max(most, running); events.push(`start ${args[0]} ${args[1]}`);
    await new Promise(resolve => setTimeout(resolve, 30));
    running--; events.push(`end ${args[0]} ${args[1]}`);
    return args[0] === 'edit' ? ok({ changed: true, deployed: true, report: { ...REPORT, slug: args[1], body: '' } }) : ok({ deployed: true, edge: 'gone' });
  };
  const calls: Call[] = [];
  const { store, request } = setup(t, { run: fakeRun({ edit: slow, rm: slow, ship: slow, unpublish: slow, list: () => { events.push('list'); return ok({ reports: [] }); } }, calls) });
  store.setAppDeviceStatus(DEVICE, 'active');
  const results = await Promise.all([request('PUT', '/api/research/a', EDIT), request('DELETE', '/api/research/b'), request('GET', '/api/research'),
    request('POST', '/api/research/d/publish'), request('POST', '/api/research/e/unpublish'), request('PUT', '/api/research/c', EDIT)]);
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200, 200]);
  assert.equal(most, 1);
  assert.equal(events.indexOf('list') < events.indexOf('end edit a'), true, events.join(', '));
  // A failed one does not hold up the next.
  const research = new Research('/x', fakeRun({ rm: () => failure('部署失败'), edit: () => ok({ report: { ...REPORT, body: '' } }) }, []));
  await assert.rejects(research.remove('a'), /deploy/);
  assert.equal((await research.edit('a', EDIT)).report.slug, 'ecc');
});

test('new research starts a task in sample-research-tool that names itself, does not publish and dispatches no seat', async t => {
  assert.deepEqual(await (async () => { const f = setup(t); f.store.setAppDeviceStatus(DEVICE, 'active'); return f.request('POST', '/api/research', { question: 'x' }); })(),
    { status: 503, data: { error: 'busy' } });
  const { store, request, researchHome, calls, logs } = setup(t, { tasks: true });
  store.setAppDeviceStatus(DEVICE, 'active');
  const question = '  Claude Code 的插件生态现在什么样？\n哪些值得装  ';
  const started = await request('POST', '/api/research', { question });
  assert.equal(started.status, 200);
  const task = store.agentTask(started.data.id)!;
  assert.deepEqual([task.title, task.cwd, JSON.parse(task.allow!)], ['调研：Claude Code 的插件生态现在什么样？', realpathSync(researchHome), { write: null, review: null, draft: null }]);
  const prompt = store.queuedAgentRequests(`task:${task.id}`)[0]!.content;
  for (const part of ['调研：Claude Code 的插件生态现在什么样？\n', '要回答的问题：\nClaude Code 的插件生态现在什么样？\n哪些值得装\n', `${researchHome}/SKILL.md`,
    `${researchHome}/bin/research`, '不发布、不发推', ' task title "<标题>"'])
    assert.ok(prompt.includes(part), part);
  assert.ok(logs.includes(`app research-start device=${DEVICE} task=${task.id}`));
  assert.deepEqual(calls, []);
  for (const body of [{}, { question: '' }, { question: '   ' }, { question: 1 }, { question: 'x'.repeat(2001) }, { question: 'x', title: 'y' }, '[]', '{'])
    assert.deepEqual(await request('POST', '/api/research', body), { status: 400, data: { error: 'invalid' } }, JSON.stringify(body).slice(0, 60));
  assert.deepEqual(await request('POST', '/api/research?x=1', { question: 'x' }), { status: 400, data: { error: 'invalid' } });
});

test('new research with the small model: pal names it from the question, not the instructions, and the task is not asked to', async t => {
  const asked: Array<[number, string]> = [];
  const { store, request } = setup(t, { tasks: true, namer: (id, words) => { asked.push([id, words]); } });
  store.setAppDeviceStatus(DEVICE, 'active');
  const started = await request('POST', '/api/research', { question: '  Claude Code 的插件生态现在什么样？\n哪些值得装  ' });
  assert.equal(started.status, 200);
  assert.deepEqual(asked, [[started.data.id, '调研：Claude Code 的插件生态现在什么样？\n哪些值得装']]);
  assert.equal(store.queuedAgentRequests(`task:${started.data.id}`)[0]!.content.includes('task title'), false);
});

test('researchRun runs bin/research under this Node with the body on stdin, in its own group, and gives up after the timeout', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'pal-research-run-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin', 'research'), [
    "import { readFileSync } from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args[0] === 'sleep') { setTimeout(() => {}, 60_000); } else {",
    "  const input = args.includes('-') ? readFileSync(0, 'utf8') : '';",
    "  console.log(JSON.stringify({ ok: true, args, input, cwd: process.cwd(), path: process.env.PATH, secret: process.env.PAL_TEST_RESEARCH_SECRET ?? null }));",
    "}",
  ].join('\n'));
  chmodSync(join(home, 'bin', 'research'), 0o755);
  process.env.PAL_TEST_RESEARCH_SECRET = 'fake-research-env-secret';
  t.after(() => { delete process.env.PAL_TEST_RESEARCH_SECRET; });
  const run = researchRun(home);
  const body = '正文\n'.repeat(20_000);
  const { code, stdout } = await run(['edit', 'x', '--body-file', '-'], { input: body, timeoutMs: 10_000 });
  const output = JSON.parse(stdout);
  assert.equal(code, 0);
  assert.deepEqual([output.args, output.input === body, output.cwd, output.secret], [['edit', 'x', '--body-file', '-'], true, home, null]);
  assert.equal(output.path.split(':')[0], dirname(process.execPath));
  const started = Date.now();
  assert.deepEqual(await run(['sleep'], { timeoutMs: 300 }), { code: null, stdout: '', timedOut: true });
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(await researchRun(join(home, 'missing'))(['list'], { timeoutMs: 5_000 }).then(r => r.stdout), '');
});

test('over a real loopback socket a report body past 64 KiB is taken, other routes keep their limit', async t => {
  const { store, key, channel, calls, logs } = setup(t);
  store.setAppDeviceStatus(DEVICE, 'active');
  const port = await channel.start();
  t.after(() => channel.close());
  const send = (method: string, path: string, value: unknown) => {
    const text = JSON.stringify(value);
    return call(port, method, path, signedHeaders(key, method, path, { device: DEVICE, timestamp: now, body: text }), text);
  };
  const big = { ...EDIT, body: '长'.repeat(100_000) };
  const saved = await send('PUT', '/api/research/ecc', big);
  assert.equal(saved.status, 200, saved.text);
  assert.equal(calls.at(-1)!.input, big.body);
  assert.equal((await send('PUT', '/api/research/ecc', { ...EDIT, body: '长'.repeat(400_000) })).status, 413);
  assert.equal((await send('POST', '/api/research', { question: '长'.repeat(30_000) })).status, 413);
  const listed = await call(port, 'GET', '/api/research', signedHeaders(key, 'GET', '/api/research', { device: DEVICE, timestamp: now }));
  assert.deepEqual([listed.status, (listed.json as any).reports.length], [200, 2]);
  const path = '/api/research/xuanxue-trading/publish';
  const published = await call(port, 'POST', path, signedHeaders(key, 'POST', path, { device: DEVICE, timestamp: now }));
  assert.deepEqual([published.status, published.json], [200, { ok: true, live: true }]);
  // Logged by route, not by slug.
  assert.ok(logs.some(line => line.includes('POST /api/research/:slug/publish 200')), logs.join('\n'));
  assert.ok(!logs.some(line => line.includes('xuanxue-trading/publish')), logs.join('\n'));
});

test('config.app.researchHome must be an absolute path', t => {
  const home = mkdtempSync(join(tmpdir(), 'pal-research-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = (researchHome: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hello'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
      agent: { kind: 'claude', runtime: 'hc', herdrSession: 'pal' }, app: { port: 8790, researchHome } }));
    return readConfig(home);
  };
  assert.equal(config('/Users/x/code/ai/sample-research-tool').app?.researchHome, '/Users/x/code/ai/sample-research-tool');
  assert.equal(config(undefined).app?.researchHome, undefined);
  for (const value of ['relative/dir', '', 1, ['/x'], '/x\0y']) assert.throws(() => config(value), /app\.researchHome/);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8').includes('researchHome'), true);
});
