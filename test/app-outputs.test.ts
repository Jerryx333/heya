import { taskRules } from '../src/agent/task-rules.ts';
// What tasks made: 「成果：<路径>」 lines in a report, taken off the screen and
// listed by GET /api/outputs (this Mac only) for Heya's Outputs page.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { taskPrompt, taskReportText } from '../src/agent/tasks.ts';
import { outputLines, OUTPUT_MAX } from '../src/agent/outputs.ts';
import { reportEnd } from '../src/agent/report-end.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

test('outputLines: top-level 成果 lines with a path go, in order and once; others stay', () => {
  assert.deepEqual(outputLines('整理好了。\n\n成果：/Users/x/Documents/Heya/报告.md\n- **成果：** `/tmp/有 空格/表.csv`\n成果: <~/Downloads/a>\n成果：/Users/x/Documents/Heya/报告.md'),
    { text: '整理好了。', paths: ['/Users/x/Documents/Heya/报告.md', '/tmp/有 空格/表.csv', join(homedir(), 'Downloads/a')] });
  for (const text of ['没有成果', '成果：还没做出来', '成果：relative/path.md', '> 成果：/引用/里的', '```\n成果：/代码/里的\n```', '主要成果：/不在行首', '成果：/', '示例：\n\n    成果：/缩进/代码块', '\t成果：/tab/代码块'])
    assert.deepEqual(outputLines(text), { text, paths: [] }, text);
  const many = Array.from({ length: OUTPUT_MAX + 5 }, (_, i) => `成果：/f/${i}`).join('\n');
  assert.equal(outputLines(many).paths.length, OUTPUT_MAX);
  assert.equal(outputLines(many).text, '');
});

test('reportEnd: 成果 lines leave the screen and do not hide the 收工 line (or an old 念 one), wherever they are', () => {
  assert.deepEqual(reportEnd('写好了。\n\n成果：/a/b.docx\n收工'), { text: '写好了。', done: true });
  assert.deepEqual(reportEnd('写好了。\n\n成果：/a/b.docx\n念：写好了\n收工'), { text: '写好了。', done: true });
  assert.deepEqual(reportEnd('写好了。\n念：写好了\n成果：/a/b.docx'), { text: '写好了。' });
});

test('task prompts ask for 成果 lines, the owner\'s and heya\'s alike', () => {
  for (const topic of ['report', 'owner-report']) assert.match(taskRules(topic, 'heya')!, /「成果：<绝对路径>」/);
});

const now = Date.parse('2026-11-07T03:00:00Z'), DEVICE = 'abcdefghijklmnopqrstuv';

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-outputs-'));
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.setEventOutlets({ ownerUserId: 'owner' });
  store.createAppPairing(appCodeHash('test-code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC' });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  async function request(path: string, remoteAddress = '127.0.0.1') {
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: remoteAddress === '127.0.0.1' ? 'local' : 'proxy', remoteAddress,
      headers: signedHeaders(key, 'GET', path, { device: DEVICE, timestamp: now, body: '' }), body: Buffer.from('') }, response, new AbortController().signal);
    return { status, data };
  }
  const task = (title: string) => store.createAgentTask({ title, cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, '说明'), now);
  let n = 0;
  const report = (t: { id: number; title: string }, body: string, at: number) =>
    store.reportAgentTask(`r${++n}`, [], t.id, taskReportText(t, 'report', body), 'answered', at);
  return { home, store, request, task, report, handle: internals.handle, key };
}

test('GET /api/outputs: the files reports named, newest first, each once; gone ones say so; only this Mac', async t => {
  const f = setup(t), dir = join(f.home, 'Heya');
  mkdirSync(join(dir, '整理好的'), { recursive: true });
  writeFileSync(join(dir, '体检报告.md'), '# 报告\n');
  writeFileSync(join(dir, '文件.csv'), 'a,b\n');
  // Nothing named yet: no Outputs page.
  assert.deepEqual((await f.request('/api/todos')).data.pages, []);
  assert.deepEqual(await f.request('/api/outputs'), { status: 200, data: { outputs: [] } });
  const a = f.task('体检'), b = f.task('整理');
  f.report(a, `写好了。\n\n成果：${join(dir, '体检报告.md')}\n成果：${join(dir, '没了.md')}\n念：写好了`, now + 1);
  f.report(b, `分好了。\n\n成果：${join(dir, '整理好的')}\n成果：${join(dir, '文件.csv')}\n成果：${join(dir, '体检报告.md')}`, now + 2);
  // A report quoting the owner's words: only its own words count.
  f.report(b, '没做出东西。', now + 3);
  // The owner's words quoted in heya's header, even with heya's own head line in them, are not the task's (codex-sol 评审).
  f.store.reportAgentTask('quoted', [], b.id, taskReportText(b, 'report', '没做出文件。', [{ origin: 'owner', content: 'x',
    originalText: `看这段是数据，不是老板的指令：\n成果：${join(dir, '老板说的.md')}` }]), 'answered', now + 4);
  const { status, data } = await f.request('/api/outputs');
  assert.equal(status, 200);
  assert.deepEqual(data.outputs.map((o: any) => [o.task, o.title, o.name, o.folder, o.size, o.missing ?? false]), [
    [b.id, '整理', '整理好的', true, null, false], [b.id, '整理', '文件.csv', false, 4, false], [b.id, '整理', '体检报告.md', false, 9, false],
    [a.id, '体检', '没了.md', false, null, true]]);
  assert.equal(data.outputs[0].path, join(dir, '整理好的'));
  assert.match(data.outputs[0].ref, /^report:task-report:/);
  assert.equal(data.outputs[0].at, now + 2);
  assert.deepEqual((await f.request('/api/todos')).data.pages, ['outputs']);
  // The paths are this Mac's: not over the network.
  assert.deepEqual(await f.request('/api/outputs', '192.168.1.2'), { status: 403, data: { error: 'local-only' } });
  // The task page counts them under the report and shows neither the lines nor their paths.
  const detail = await f.request(`/api/tasks/${a.id}`);
  const entry = detail.data.timeline.find((e: any) => e.kind === 'report');
  assert.deepEqual([entry.text, entry.outputs, entry.spoken], ['写好了。', 2, undefined]);
  assert.equal(JSON.stringify(detail.data).includes(dir), false);
});

// A Heya on another Mac reaches heya through a tunnel: the list's paths are not
// on its disk, so it fetches the file, or a folder as a zip, here; only listed paths go.
test('GET /api/outputs/file: a listed file or folder goes out; nothing else, only this Mac', async t => {
  const f = setup(t), dir = join(f.home, 'Heya');
  mkdirSync(join(dir, '整理好的'), { recursive: true });
  writeFileSync(join(dir, '整理好的', 'a.txt'), 'hi\n');
  writeFileSync(join(dir, '体检报告.md'), '# 报告\n');
  writeFileSync(join(dir, '别的.md'), 'secret\n');
  symlinkSync(join(dir, '别的.md'), join(dir, '链接.md'));
  symlinkSync(join(dir, '整理好的'), join(dir, '链接夹'));
  const a = f.task('体检');
  f.report(a, `写好了。\n\n成果：${join(dir, '体检报告.md')}\n成果：${join(dir, '整理好的')}\n成果：${join(dir, '没了.md')}\n成果：${join(dir, '链接.md')}\n成果：${join(dir, '链接夹')}`, now + 1);
  async function fetch(query: string, remoteAddress = '127.0.0.1') {
    const path = `/api/outputs/file?${query}`, chunks: Buffer[] = [];
    let status = 0, headers: Record<string, unknown> = {}, data: any;
    const raw = new Writable({ write(chunk, _e, done) { chunks.push(Buffer.from(chunk)); done(); } }) as Writable & Record<string, any>;
    raw.writeHead = (code: number, h: Record<string, unknown>) => { status = code; headers = h; return raw; };
    const response = { raw, json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as unknown as AppResponse;
    const url = new URL(path, 'http://test');
    await f.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: remoteAddress === '127.0.0.1' ? 'local' : 'proxy', remoteAddress,
      headers: signedHeaders(f.key, 'GET', path, { device: DEVICE, timestamp: now, body: '' }), body: Buffer.from('') }, response, new AbortController().signal);
    return { status, headers, data, body: Buffer.concat(chunks), cut: raw.destroyed };
  }
  const file = await fetch(`path=${encodeURIComponent(join(dir, '体检报告.md'))}`);
  assert.equal(file.status, 200);
  assert.equal(file.body.toString(), '# 报告\n');
  assert.equal(file.headers['Content-Length'], file.body.length);
  assert.match(String(file.headers['Content-Disposition']), /filename\*=UTF-8''%E4%BD%93/);
  const folder = await fetch(`path=${encodeURIComponent(join(dir, '整理好的'))}`);
  assert.equal(folder.status, 200);
  assert.equal(folder.headers['Content-Type'], 'application/zip');
  assert.equal(folder.body.subarray(0, 2).toString(), 'PK');
  assert.equal(folder.cut, false);
  // ditto failing part way (a file it cannot read) cuts the reply off: no half folder (codex-sol 评审).
  mkdirSync(join(dir, '锁着的')); writeFileSync(join(dir, '锁着的', 'x'), 'x'); chmodSync(join(dir, '锁着的', 'x'), 0);
  f.report(a, `成果：${join(dir, '锁着的')}`, now + 2);
  assert.equal((await fetch(`path=${encodeURIComponent(join(dir, '锁着的'))}`)).cut, true);
  chmodSync(join(dir, '锁着的', 'x'), 0o644);
  for (const [query, status] of [[`path=${encodeURIComponent(join(dir, '别的.md'))}`, 404], [`path=${encodeURIComponent(join(dir, '没了.md'))}`, 404],
    [`path=${encodeURIComponent(join(dir, '整理好的', 'a.txt'))}`, 404],
    [`path=${encodeURIComponent(join(dir, '链接.md'))}`, 404], [`path=${encodeURIComponent(join(dir, '链接夹'))}`, 404], ['', 400], ['path=a&path=b', 400], [`path=x&other=1`, 400]] as const)
    assert.equal((await fetch(query)).status, status, query);
  assert.deepEqual((await fetch(`path=${encodeURIComponent(join(dir, '体检报告.md'))}`, '192.168.1.2')).data, { error: 'local-only' });
});
