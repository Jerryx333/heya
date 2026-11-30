import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { listenHookSocket, type HookRequest, type HookResponse } from '../src/agent/hook-socket.ts';
import { setShadow, shadowOn } from '../src/agent/shadow-flag.ts';
import { lightShadow, shadowed } from '../src/agent/shadow-hook.ts';
import { shadowCli, shadowSummary } from '../src/agent/shadow-report.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { Core } from '../src/core/index.ts';
import { commandTools } from '../src/core/tools.ts';
import { addShadowCall, shadowCallsSince, shadowTableExists } from '../src/store/shadow.ts';
import { Store } from '../src/store/index.ts';

// 派单新流程第一步：影子判断只记不拦。开关关着和现在完全一样；它出什么错都不影响工具执行。
const cli = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
const SECRET = 'SECRET-fake-shadow-command-value-93c2';

function fixture(t: TestContext) {
  const root = mkdtempSync('/tmp/heya-shadow-'), home = join(root, 'home');
  mkdirSync(join(home, 'agent'), { recursive: true });
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const guard = buildGuard({}, [], 60_000);
  writeGuard(home, guard);
  const logs: string[] = [];
  const session = (logical: string) => {
    const token = generateAgentToken();
    const row = store.createAgentSession({ logical, kind: 'claude', agentName: `heya-${logical.replace(/\W/g, '')}-x`, cwd: home, tokenHash: hashAgentToken(token) });
    store.updateAgentSessionIds(row.id, { sessionId: `sess-${row.id}` });
    return { token, id: row.id, sessionId: `sess-${row.id}`, logical };
  };
  const server = new AgentHookServer({ store, ownerUserId: '111', guard, now: () => Date.now(), log: line => logs.push(line), pollMs: 10, destination: () => '111' });
  // 钩子进程：真的 bin/heya-hook。
  const hook = (who: { token: string; sessionId: string }, event: string, input: Record<string, unknown>) => new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn(cli, [event], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, HEYA_HOME: home, HEYA_AGENT_TOKEN: who.token, TMPDIR: '/tmp/' } });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.end(JSON.stringify({ session_id: who.sessionId, hook_event_name: event, cwd: home, ...input }));
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  const rows = () => shadowCallsSince(store.db, 0);
  const say = (logical: string, text: string, inFlight = false) => {
    const requestId = `app:${Math.random().toString(36).slice(2)}`;
    store.enqueueAgentRequest({ requestId, logical, destination: '111', replyTo: requestId, content: text, origin: 'owner' });
    if (inFlight) store.db.prepare("UPDATE agent_requests SET status='sent',batchId='batch-1' WHERE requestId=?").run(requestId);
  };
  return { root, home, store, guard, logs, server, session, hook, rows, say };
}
const settle = async (check: () => boolean, show?: () => unknown) => { for (let n = 0; n < 200 && !check(); n++) await delay(10); assert.ok(check(), `没等到记录 ${JSON.stringify(show?.())}`); };

test('开关关着：钩子发的请求、后台的答复和现在完全一样，不建表', async t => {
  const f = fixture(t), main = f.session('main');
  const seen: HookRequest[] = [];
  const inner = async (request: HookRequest, signal: AbortSignal): Promise<HookResponse> => { seen.push(request); return f.server.handle(request, signal); };
  const listener = await listenHookSocket(f.home, () => {}, shadowed(inner, { home: f.home, store: f.store, now: () => Date.now(), log: line => f.logs.push(line) }));
  t.after(() => listener.close().catch(() => {}));
  assert.equal(shadowOn(f.home), false);
  const edit = await f.hook(main, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_1', tool_input: { file_path: '/repo/src/a.ts', old_string: 'a', new_string: SECRET } });
  assert.deepEqual([edit.code, edit.stdout, edit.stderr], [0, '', '']);
  await f.hook(main, 'PostToolUseFailure', { tool_name: 'Edit', tool_use_id: 'toolu_1', tool_input: {} });
  // 只有原来那一条进度请求，载荷里只有原来那几项：round_call 是 #1087（dc71f464）给每条进度请求都加的，
  // 和影子开关无关；开关关着时不带 shadow。
  assert.deepEqual(seen.map(request => request.op), ['progress']);
  assert.deepEqual(Object.keys(seen[0]!.payload).sort(), ['kind', 'round_call', 'session_id', 'summary', 'words']);
  assert.ok(!('shadow' in seen[0]!.payload), '开关关着不带影子记录');
  // 这一层不认识的操作照旧交给原入口（原入口拒掉）；答复就是原入口给的那个对象。
  const answer = { decision: 'allow', marker: 1 }, request = { v: 1 as const, op: 'pretool', token: main.token, payload: { shadow: { id: 'x', tool: 'Bash', acts: ['push'] } } };
  const passed: HookRequest[] = [];
  const wrapped = shadowed(async got => { passed.push(got); return answer; }, { home: f.home, store: f.store, now: () => Date.now(), log: () => { throw new Error('不该写日志'); } });
  assert.equal(await wrapped(request, new AbortController().signal), answer);
  assert.equal(passed[0], request);
  const failed = { v: 1 as const, op: 'shadow', token: main.token, payload: { failed: 'toolu_1' } };
  assert.equal(await wrapped(failed, new AbortController().signal), answer);
  assert.equal(passed[1], failed);
  await delay(30);
  assert.equal(shadowTableExists(f.store.db), false);
  assert.deepEqual(f.rows(), []);
});

test('开关开着：整条链路记得下来，工具调用的答复不变，不存命令原文', async t => {
  const f = fixture(t), main = f.session('main');
  const { id } = f.store.createAgentTask({ title: '改登录页', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'channel:999' }, n => `做任务 #${n}`);
  const task = f.session(`task:${id}`);
  const listener = await listenHookSocket(f.home, () => {}, shadowed(f.server.handle, { home: f.home, store: f.store, now: () => Date.now(), log: line => f.logs.push(line) }));
  t.after(() => listener.close().catch(() => {}));
  setShadow(f.home, true);
  // 主导自己改代码 → 该派出去。答复和关着时一样：什么都不输出，照常执行。
  const edit = await f.hook(task, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_1', tool_input: { file_path: '/repo/src/a.ts', old_string: 'a', new_string: SECRET } });
  assert.deepEqual([edit.code, edit.stdout, edit.stderr], [0, '', '']);
  await settle(() => f.rows().length === 1);
  // 主导的子代理改 → 算执行，照常；主导改笔记 → 照常。
  await f.hook(task, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_2', agent_id: 'agent-1', tool_input: { file_path: '/repo/src/b.ts' } });
  await f.hook(task, 'PreToolUse', { tool_name: 'Write', tool_use_id: 'toolu_3', tool_input: { file_path: '/tmp/x/brief.md', content: SECRET } });
  // 合入前没派过评审 → 该有评审；跑完报失败的标出来。
  await f.hook(task, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_4', tool_input: { command: `git merge --ff-only fix # ${SECRET}`, description: '合入修复分支' } });
  await f.hook(task, 'PostToolUseFailure', { tool_name: 'Bash', tool_use_id: 'toolu_4', tool_input: {} });
  // 老板在这一单里说了「你自己改」「发给他」之后：不拦，记老板已说。
  f.say(task.logical, '这个小地方你自己改就行，改完把结果发给他');
  await f.hook(task, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_5', tool_input: { file_path: '/repo/src/a.ts' } });
  await f.hook(task, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_6', tool_input: { command: 'mail-use send --to a@example.com' } });
  // 主聊天里对外发，老板没说过 → 该等老板。
  await f.hook(main, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_7', tool_input: { command: 'gh issue comment 3 --body hi' } });
  await settle(() => f.rows().length === 7 && f.rows()[3]!.failed, () => [f.rows().map(row => [row.toolUseId, row.acts, row.failed]), f.logs]);
  assert.deepEqual(f.rows().map(row => [row.logical, row.who, row.via, row.acts, row.verdict, row.said, row.exempt, row.failed]), [
    [task.logical, 'lead', 'task', 'edit', 'delegate', '', false, false],
    [task.logical, 'executor', 'subagent', 'edit', 'ok', '', false, false],
    [task.logical, 'lead', 'task', 'edit', 'ok', '', true, false],
    [task.logical, 'lead', 'task', 'merge', 'review', '', false, true],
    [task.logical, 'lead', 'task', 'edit', 'ok', 'named', false, false],
    [task.logical, 'lead', 'task', 'send', 'ok', 'named', false, false],
    ['main', 'lead', 'main', 'send', 'owner', '', false, false],
  ]);
  assert.equal(f.rows()[0]!.taskId, id);
  // 摘要只有 AI 写的用途说明或文件名；没写说明的命令不留正文（评审 1）。
  assert.deepEqual(f.rows().map(row => row.summary), ['a.ts', 'b.ts', 'brief.md', '合入修复分支', 'a.ts', '', '']);
  assert.ok(!JSON.stringify(f.rows()).includes(SECRET));
  assert.ok(!f.logs.join('\n').includes('shadow-error'));

  // 汇总：数得出该派出去、该评审、会多问老板几次；失败的那次合入不算。
  const summary = shadowSummary(f.store, f.home, { now: Date.now(), days: 7 });
  assert.equal(summary.on, true);
  assert.deepEqual([summary.calls, summary.failed, summary.denied, summary.tasks], [7, 1, 0, 1]);
  assert.deepEqual([summary.verdicts.delegate!.calls, summary.verdicts.review!.calls, summary.verdicts.owner!.calls, summary.verdicts.ok!.calls], [1, 0, 1, 4]);
  assert.deepEqual([summary.acts.edit, summary.editsExempt, summary.acts.merge, summary.acts.send, summary.said.named], [4, 1, 0, 2, 2]);
  assert.deepEqual(summary.who, { lead: 5, executor: 1, reviewer: 0 });
  const text = shadowCli(['summary'], f.home, undefined);
  assert.match(text, /该派出去（主导自己在改）：1 次/);
  assert.match(text, /该等老板[^\n]*：1 次/);
  assert.deepEqual(JSON.parse(shadowCli(['summary', '--json', '--days', '3'], f.home, undefined)).verdicts.delegate, { calls: 1, tasks: 1 });
  // 逐条记录任务会话看不了，老板能看；关掉以后不再记，删表只有老板在关着时能做。
  assert.throws(() => shadowCli(['list'], f.home, task.token), /只有老板和主聊天能看/);
  assert.match(shadowCli(['list', '--verdict', 'delegate'], f.home, undefined), new RegExp(`#${id} · 主导 · 改文件 · 该派出去`));
  assert.throws(() => shadowCli(['drop'], f.home, undefined), /先 heya shadow off/);
  assert.match(shadowCli(['off'], f.home, undefined), /已关闭/);
  await f.hook(task, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_8', tool_input: { file_path: '/repo/src/a.ts' } });
  await delay(50);
  assert.equal(f.rows().length, 7);
  assert.throws(() => shadowCli(['drop'], f.home, task.token), /只有老板自己能做/);
  assert.match(shadowCli(['drop'], f.home, undefined), /共 7 条/);
  assert.equal(shadowTableExists(f.store.db), false);
  assert.throws(() => shadowCli(['summary', '--days', '0'], f.home, undefined), /^Error: shadow: 用法/);
});

test('派评审以后再合入算有评审；守卫拒掉的记成没执行；审批卡上批了的记老板批了', async t => {
  const f = fixture(t), main = f.session('main');
  const record: { later: (() => void)[] } = { later: [] };
  let answer: HookResponse = { decision: 'allow' };
  const wrapped = shadowed(async () => answer, { home: f.home, store: f.store, seatRoles: { write: ['gpt'], review: ['codex-sol'], draft: [] }, now: () => 1000, log: line => f.logs.push(line), later: work => record.later.push(work) });
  setShadow(f.home, true);
  const call = async (op: string, shadow: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const response = await wrapped({ v: 1, op, token: main.token, payload: { session_id: main.sessionId, tool_name: 'Bash', tool_input: { command: 'x' }, summary: '执行：x', shadow, ...extra } }, new AbortController().signal);
    // 落库排在答复之后。
    assert.equal(response, answer);
    record.later.splice(0).forEach(work => work());
  };
  await call('progress', { id: 't1', tool: 'Bash', acts: ['merge'] });
  // 派给评审座位（没写只读也算评审）；被守卫拒掉的派单不算派过。
  answer = { decision: 'deny', reason: '座位停用' };
  await call('pretool', { id: 't2', tool: 'Bash', acts: ['dispatch'], target: 'executor', seats: ['codex-sol'] });
  await call('progress', { id: 't3', tool: 'Bash', acts: ['deploy'] });
  answer = { decision: 'allow' };
  await call('pretool', { id: 't4', tool: 'Bash', acts: ['dispatch'], target: 'executor', seats: ['codex-sol'] });
  await call('progress', { id: 't5', tool: 'Bash', acts: ['merge', 'push'] });
  answer = { decision: 'allow', via: 'app' };
  await call('pretool', { id: 't6', tool: 'Bash', acts: ['delete'] });
  // 载荷里没有影子判断那一段、或者不像样的，不记。
  await call('progress', 'nonsense' as never);
  await call('progress', { id: 't7', tool: 'Bash', acts: ['whatever'] });
  assert.deepEqual(f.rows().map(row => [row.toolUseId, row.act, row.target, row.verdict, row.said, row.ran]), [
    ['t1', 'merge', null, 'review', '', true],
    ['t2', 'dispatch', 'reviewer', 'ok', '', false],
    ['t3', 'deploy', null, 'review', '', true],
    ['t4', 'dispatch', 'reviewer', 'ok', '', true],
    ['t5', 'merge', null, 'ok', '', true],
    ['t6', 'delete', null, 'ok', 'approved', true],
  ]);
  assert.equal(f.rows()[4]!.acts, 'merge,push');
  // 派评审和推送写在同一条命令里：主类别是推送，也算派过评审（评审 7）。
  const other = f.session('task:77');
  const again = async (shadow: Record<string, unknown>) => { await wrapped({ v: 1, op: 'progress', token: other.token, payload: { session_id: other.sessionId, shadow } }, new AbortController().signal); record.later.splice(0).forEach(work => work()); };
  await again({ id: 'u1', tool: 'Bash', acts: ['push', 'dispatch'], target: 'reviewer', seats: ['codex-sol'] });
  await again({ id: 'u2', tool: 'Bash', acts: ['merge'] });
  assert.deepEqual(f.rows().filter(row => row.logical === 'task:77').map(row => [row.act, row.verdict]), [['push', 'review'], ['merge', 'ok']]);
  const summary = shadowSummary(f.store, f.home, { now: 2000, days: 1 });
  assert.deepEqual([summary.denied, summary.verdicts.review!.calls, summary.dispatch.reviewer, summary.said.approved], [1, 3, 2, 1]);
});

test('影子判断抛错：答复照旧，工具照常执行，只多一行日志', async t => {
  const f = fixture(t), main = f.session('main');
  setShadow(f.home, true);
  const answer = { decision: 'allow', marker: 2 };
  const request = (shadow: unknown): HookRequest => ({ v: 1, op: 'pretool', token: main.token, payload: { session_id: main.sessionId, tool_name: 'Bash', tool_input: { command: 'git push' }, shadow } });
  const signal = new AbortController().signal;
  // 落库时库坏了。
  const broken = new Proxy(f.store, { get: (target, key) => key === 'agentSessionByTokenHash' ? () => { throw new Error(`库坏了 ${SECRET}`); } : Reflect.get(target, key) });
  const sync = (work: () => void) => work();
  const one = shadowed(async () => answer, { home: f.home, store: broken, now: () => 1, log: line => f.logs.push(line), later: sync });
  assert.equal(await one(request({ id: 't1', tool: 'Bash', acts: ['push'] }), signal), answer);
  assert.equal(f.logs.filter(line => line.includes('shadow-error')).length, 1);
  // 表坏了：真的钩子服务照常答复。
  const brokenRoot = mkdtempSync('/tmp/heya-shadow-bad-'), badStore = new Store(join(brokenRoot, 'heya.db'));
  t.after(() => { badStore.close(); rmSync(brokenRoot, { recursive: true, force: true }); });
  badStore.db.exec('CREATE TABLE shadow_calls (id INTEGER)');
  const badToken = generateAgentToken();
  badStore.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-y', cwd: brokenRoot, tokenHash: hashAgentToken(badToken) });
  const bad = shadowed(async () => answer, { home: f.home, store: badStore, now: () => 1, log: line => f.logs.push(line), later: sync });
  assert.equal(await bad({ ...request({ id: 't0', tool: 'Bash', acts: ['push'] }), token: badToken }, signal), answer);
  assert.equal(f.logs.filter(line => line.includes('shadow-error')).length, 2);
  // 读载荷时就抛、排队时抛、连日志也抛。
  const trap = Object.defineProperty({}, 'id', { get() { throw new Error('读不了'); } });
  assert.equal(await one(request(trap), signal), answer);
  const two = shadowed(async () => answer, { home: f.home, store: f.store, now: () => { throw new Error('钟坏了'); }, log: () => { throw new Error('日志坏了'); }, later: () => { throw new Error('排不上'); } });
  assert.equal(await two(request({ id: 't2', tool: 'Bash', acts: ['push'] }), signal), answer);
  assert.deepEqual(await two({ v: 1, op: 'shadow', token: 'not-a-token', payload: null as never }, signal), {});
  assert.deepEqual(f.rows(), []);
  // 原入口自己抛的错照旧抛出去，不被这一层吞掉。
  const three = shadowed(async () => { throw new Error('原入口的错'); }, { home: f.home, store: f.store, now: () => 1, log: () => {}, later: sync });
  await assert.rejects(three(request({ id: 't3', tool: 'Bash', acts: ['push'] }), signal), /原入口的错/);
  assert.ok(!f.logs.join('\n').includes(SECRET));

  // 钩子进程这一头：标记文件在、后台不在（问不到）时，没拦的调用照常放行、不输出。
  const quiet = await f.hook(main, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'toolu_9', tool_input: { file_path: '/repo/src/a.ts' } });
  assert.deepEqual([quiet.code, quiet.stdout, quiet.stderr], [0, '', '']);
  const failure = await f.hook(main, 'PostToolUseFailure', { tool_name: 'Edit', tool_use_id: 'toolu_9', tool_input: {} });
  assert.deepEqual([failure.code, failure.stdout, failure.stderr], [0, '', '']);
});

test('轻量模式：开着时记一条，关着时不记；影子判断抛错不影响工具执行', async t => {
  const home = mkdtempSync('/tmp/heya-shadow-light-');
  const store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  t.after(async () => { await core?.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const tool = { description: 'offline harmless command', argv: [process.execPath, '-e', "console.log('ok')"], parameters: {}, required: [], level: 'write' as const, timeoutMs: 5000, maxOutputChars: 100 };
  // 关着：不记、不建表。
  const note = lightShadow(home, store, () => 5);
  note('call-1', 'local_write', tool, {}, true);
  assert.equal(shadowTableExists(store.db), false);
  setShadow(home, true);
  note('call-2', 'git_push', { ...tool, argv: ['/usr/bin/git', 'push'] }, {}, true);
  note('call-3', 'local_read', { ...tool, level: 'read' }, {}, true);
  assert.deepEqual(shadowCallsSince(store.db, 0).map(row => [row.logical, row.via, row.tool, row.act, row.verdict]), [['light', 'light', 'git_push', 'push', 'review'], ['light', 'light', 'local_read', 'other', 'ok']]);
  // 按真正执行的 argv 认：占位符换成参数以后才是 git push（评审 5）。
  const store5 = new Store(':memory:');
  t.after(() => store5.close());
  const action = { ...tool, argv: ['git', '{action}'], parameters: { action: { type: 'string' as const } }, required: ['action'] };
  lightShadow(home, store5, () => 5)('c5', 'git_action', action, { action: 'push' }, true);
  // 审批拦下的记成没执行，放行的要审批工具记老板批了（评审 6）。
  const danger = { ...tool, argv: ['git', 'push'], level: 'danger' as const };
  const extension = commandTools({ push: danger }, undefined, lightShadow(home, store5, () => 6)) as unknown as { hooks: { handlers: { beforeTool(call: unknown, api: unknown, context: unknown): Promise<unknown> } }[] };
  assert.deepEqual(await extension.hooks[0]!.handlers.beforeTool({ id: 'c6', name: 'push', arguments: {} }, {}, {}), { block: '审批不可用' });
  lightShadow(home, store5, () => 7)('c7', 'push', danger, {}, true);
  lightShadow(home, store5, () => 8)('c8', 'install', { ...tool, argv: ['bash', 'scripts/install.sh'] }, {}, true);
  assert.deepEqual(shadowCallsSince(store5.db, 0).map(row => [row.toolUseId, row.act, row.verdict, row.said, row.ran]),
    [['c5', 'push', 'review', '', true], ['c6', 'push', 'review', '', false], ['c7', 'push', 'review', 'approved', true], ['c8', 'deploy', 'review', '', true]]);
  // 真跑一轮：工具照常执行并回复，同时记下一条。
  core = await Core.open(join(home, 'state.db'), { provider: 'faux', tokensPerSecond: 0, responses: [{ toolCall: { name: 'local_write', arguments: {} } }, 'completed'] }, undefined, store, { local_write: tool });
  core.resume();
  await core.submit({ id: 'm1', authorId: '111', dm: true, channelId: undefined, content: 'go', requestId: 'discord:m1' });
  let reply: string | undefined;
  for (let n = 0; n < 250 && !reply; n++) { await core.reconcile(store, '111'); reply = store.list().find(row => row.replyTo === 'm1')?.content; if (!reply) await delay(20); }
  assert.equal(reply, 'completed');
  assert.equal(shadowCallsSince(store.db, 0).filter(row => row.tool === 'local_write').length, 1);
  assert.ok(existsSync(join(home, 'agent', 'shadow-on')));
});

test('轻量模式：影子判断的表坏了（每次记录都抛错），工具照常执行并回复', async t => {
  const home = mkdtempSync('/tmp/heya-shadow-broken-');
  const store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  t.after(async () => { await core?.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  // 一张列对不上的同名表：建索引就抛错。
  store.db.exec('CREATE TABLE shadow_calls (id INTEGER)');
  setShadow(home, true);
  const tool = { description: 'offline harmless command', argv: [process.execPath, '-e', "console.log('ok')"], parameters: {}, required: [], level: 'write' as const, timeoutMs: 5000, maxOutputChars: 100 };
  assert.throws(() => lightShadow(home, store)('c', 'local_write', tool, {}, true));
  core = await Core.open(join(home, 'state.db'), { provider: 'faux', tokensPerSecond: 0, responses: [{ toolCall: { name: 'local_write', arguments: {} } }, 'completed'] }, undefined, store, { local_write: tool });
  core.resume();
  await core.submit({ id: 'm1', authorId: '111', dm: true, channelId: undefined, content: 'go', requestId: 'discord:m1' });
  let reply: string | undefined;
  for (let n = 0; n < 250 && !reply; n++) { await core.reconcile(store, '111'); reply = store.list().find(row => row.replyTo === 'm1')?.content; if (!reply) await delay(20); }
  assert.equal(reply, 'completed');
  assert.equal(Number((store.db.prepare('SELECT COUNT(*) AS n FROM shadow_calls').get() as { n: number }).n), 0);
});

test('两个基线：停下来问老板的次数和等待、一件改动从开口到做完的时长', async t => {
  const f = fixture(t), base = Date.now() - 3_600_000;
  const { id } = f.store.createAgentTask({ title: '改登录页', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'channel:999' }, n => `做任务 #${n}`);
  const logical = `task:${id}`;
  const owner = (name: string, text: string, at: number) => f.store.enqueueAgentRequest({ requestId: `app:${name}`, logical, destination: '111', replyTo: `app:${name}`, content: text, origin: 'owner' }, at);
  const report = (n: number, text: string, at: number) => f.store.enqueueAgentRequest({ requestId: `task-report:${id}:${n}`, logical: 'main', destination: '111', replyTo: logical, content: text }, at);
  const change = (act: string, at: number, extra: Partial<Parameters<typeof addShadowCall>[1]> = {}) => addShadowCall(f.store.db, { at, logical, taskId: id, sessionRow: 1, toolUseId: `t${at}`, who: 'lead', via: 'task',
    tool: 'Bash', act, acts: act, verdict: 'ok', said: '', exempt: false, unknown: false, target: null, seats: null, ran: true, summary: '', ...extra });
  // 老板开口 → 改、合入 → 回报里问「要你定」（一件做完：60 秒）→ 两分钟后老板回话 → 又改了一处，还没回报。
  owner('a', '登录页的按钮歪了，修一下', base + 1000);
  change('other', base + 1500);
  change('edit', base + 2000);
  change('merge', base + 5000);
  report(1, '修好了。\n要你定：现在上线吗？推荐上，改动只有一行。', base + 61_000);
  owner('b', '上吧', base + 181_000);
  change('edit', base + 190_000);
  // 只改了笔记的一轮不算一件改动；没问老板的回报不算问。
  const other = f.store.createAgentTask({ title: '查资料', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'channel:999' }, n => `做任务 #${n}`).id;
  addShadowCall(f.store.db, { at: base + 3000, logical: `task:${other}`, taskId: other, sessionRow: 2, toolUseId: 'n1', who: 'lead', via: 'task', tool: 'Write', act: 'edit', acts: 'edit', verdict: 'ok', said: '', exempt: true, unknown: false, target: null, seats: null, ran: true, summary: '' });
  f.store.enqueueAgentRequest({ requestId: `task-report:${other}:1`, logical: 'main', destination: '111', replyTo: `task:${other}`, content: '查完了，结论在上面。' }, base + 9000);
  // 一张审批卡，批了。
  // 先按说明改完、回报了，老板后来才发话：之前那件改动的起点是第一条说明（评审 8）。
  const late = f.store.createAgentTask({ title: '代开的单', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'channel:999' }, n => `做任务 #${n}`).id;
  const first = Number((f.store.db.prepare('SELECT MIN(createdAt) AS at FROM agent_requests WHERE logical=?').get(`task:${late}`) as { at: number }).at);
  addShadowCall(f.store.db, { at: first + 1000, logical: `task:${late}`, taskId: late, sessionRow: 3, toolUseId: 'l1', who: 'lead', via: 'task', tool: 'Edit', act: 'edit', acts: 'edit', verdict: 'delegate', said: '', exempt: false, unknown: false, target: null, seats: null, ran: true, summary: '' });
  f.store.enqueueAgentRequest({ requestId: `task-report:${late}:1`, logical: 'main', destination: '111', replyTo: `task:${late}`, content: '改好了。' }, first + 31_000);
  f.store.enqueueAgentRequest({ requestId: 'app:late', logical: `task:${late}`, destination: '111', replyTo: 'app:late', content: '再看看别处', origin: 'owner' }, first + 90_000);
  const approval = f.store.createApproval('agent:1:s:toolu_1', 'Bash', { command: 'x' }, '111', 60_000);
  assert.equal(f.store.decideApproval(approval.id, 'approve', '111', '111'), true);
  const summary = shadowSummary(f.store, f.home, { now: Date.now(), days: 1 });
  assert.deepEqual(summary.changes, { count: 3, done: 2, medianMs: 45_500, maxMs: 60_000 });
  assert.deepEqual(summary.asks.reports, { count: 1, answered: 1, medianMs: 120_000, maxMs: 120_000 });
  assert.deepEqual([summary.asks.approvals.count, summary.asks.approvals.answered, summary.asks.questions.count], [1, 1, 0]);
  assert.equal(summary.on, false);
  const text = shadowCli(['summary', '--days', '1'], f.home, undefined);
  assert.match(text, /回报里写「要你定／问你」：1 次，回了 1 次，等待中位 2 分钟/);
  assert.match(text, /3 件，做完 2 件，中位 46 秒/);
});
