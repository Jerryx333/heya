import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HerdrAgent } from '../src/agent/herdr.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { checkTaskCwd, cwdProjects, guessTaskCwd, moveTaskCwd, type CwdHints } from '../src/agent/task-cwd.ts';
import { startTask, switchTaskSeat, taskData, type TaskStartDeps } from '../src/agent/tasks.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { Store, appCodeHash, taskLogical, type AgentSession } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

// a task nobody gave a directory works where what it says points, when heya is sure.
const NOW = 1_800_000_000_000;

// A fake owner's home with a few repositories, heya's state directory inside it.
function fixture(t: TestContext) {
  const owner = realpathSync(mkdtempSync(join(tmpdir(), 'heya-task-cwd-')));
  t.after(() => rmSync(owner, { recursive: true, force: true }));
  const repo = (path: string) => { mkdirSync(join(owner, path, '.git'), { recursive: true }); return join(owner, path); };
  const heya = repo('code/ai/heya'), aiw = repo('code/ai/aiw'), trading = repo('code/me/SampleMarket'), heyaPrivate = repo('code/ai/heya-example-plugin');
  mkdirSync(join(heya, 'src', 'agent'), { recursive: true });
  writeFileSync(join(heya, 'src', 'agent', 'tasks.ts'), '');
  mkdirSync(join(owner, 'Downloads'), { recursive: true });
  const heyaHome = join(owner, '.heya'), defaultCwd = join(heyaHome, 'agent', 'tasks');
  mkdirSync(defaultCwd, { recursive: true });
  const projects = [{ name: 'heya', path: heya }, { name: 'aiw', path: aiw }, { name: 'SampleMarket', path: trading }, { name: 'heya-example-plugin', path: heyaPrivate },
    // A folder that holds projects is none of them.
    { name: 'ai', path: join(owner, 'code', 'ai') }];
  const hints: CwdHints = { home: owner, heyaHome, defaultCwd, projects };
  return { owner, heya, aiw, trading, heyaPrivate, heyaHome, defaultCwd, hints };
}

test('guess: a path the task names gives its repository, ~ or absolute, file or folder', t => {
  const f = fixture(t);
  assert.deepEqual(guessTaskCwd('修一下开单', `改 ${f.heya}/src/agent/tasks.ts 里的 parseTaskStart`, f.hints), { cwd: f.heya, by: 'path' });
  assert.deepEqual(guessTaskCwd('修一下开单', '改 ~/code/ai/heya/src/agent/tasks.ts的 parseTaskStart', f.hints), { cwd: f.heya, by: 'path' }, 'Chinese right after the path');
  assert.deepEqual(guessTaskCwd('看看', '在 `~/code/ai/aiw` 里看看派单日志。', f.hints), { cwd: f.aiw, by: 'path' });
  assert.deepEqual(guessTaskCwd('look', 'see ~/code/ai/aiw. Then report.', f.hints), { cwd: f.aiw, by: 'path' }, 'a full stop after it');
  // A file not there yet stands for the directory it would be in.
  assert.deepEqual(guessTaskCwd('新文件', `新建 ${f.heya}/src/agent/task-new.ts`, f.hints), { cwd: f.heya, by: 'path' });
  // More mentions of one than of the other.
  assert.deepEqual(guessTaskCwd('改', `${f.heya}/a ${f.heya}/b，参考 ${f.aiw}/c`, f.hints), { cwd: f.heya, by: 'path' });
});

test('guess: a project the title names, as a word of its own', t => {
  const f = fixture(t);
  assert.deepEqual(guessTaskCwd('heya：开单自动识别目录', '使用已有约定', f.hints), { cwd: f.heya, by: 'name' });
  assert.deepEqual(guessTaskCwd('samplemarket 更新每日报告', '', f.hints), { cwd: f.trading, by: 'name' }, 'any case');
  assert.deepEqual(guessTaskCwd('heya-example-plugin 加一条守卫', '', f.hints), { cwd: f.heyaPrivate, by: 'name' }, 'not heya');
  // The title names one of two paths named as often.
  assert.deepEqual(guessTaskCwd('aiw 派单日志', `对照 ${f.heya}/x 和 ${f.aiw}/y`, f.hints), { cwd: f.aiw, by: 'name' });
});

test('guess: vague, mixed or elsewhere stays in the shared task folder', t => {
  const f = fixture(t);
  for (const [title, prompt] of [
    ['查机票', '查 12 月 18 日雅加达飞广州的低价机票'],
    ['优化左侧栏回复后状态图标', ''],
    // A project the body names in passing is a tool, not the place: 「用 chrome-use 登录」.
    ['登录后台看订单', '用 heya 的浏览器和 aiw 派单看看'],
    // A path and the title disagree; two paths as often; two names.
    ['aiw 派单', `改 ${f.heya}/src/agent/tasks.ts`],
    ['对比', `${f.heya}/a 和 ${f.aiw}/b`],
    ['heya 和 aiw 对比', ''],
    // Two names as often do not let a path settle it (codex-sol 评审).
    ['heya aiw', `改 ${f.heya}/src/agent/tasks.ts`],
    // Not a repository, outside the home, a folder of projects, a word inside another.
    ['读报告', `读 ${f.owner}/Downloads/a.pdf`],
    ['看日志', '看 /var/log/system.log 和 /api/tasks/1/cwd'],
    ['整理', `整理 ${f.owner}/code/ai 下面的仓库`],
    ['paladin 是什么', ''],
  ]) assert.equal(guessTaskCwd(title, prompt, f.hints), undefined, `${title} ${prompt}`);
});

test('guess: never heya\'s state directory or the shared task folder', t => {
  const f = fixture(t);
  mkdirSync(join(f.heyaHome, 'agent', 'home', '.git'), { recursive: true });
  for (const prompt of [`看 ${f.heyaHome}/config.json`, `在 ${f.heyaHome}/agent/home 里改`, `${f.defaultCwd}/x`, '~/.heya/agent/home', '~/.claude/settings.json'])
    assert.equal(guessTaskCwd('改配置', prompt, f.hints), undefined, prompt);
  // A project card or task directory there is no project to guess.
  const hints = { ...f.hints, projects: [...f.hints.projects, { name: 'secret-home', path: join(f.heyaHome, 'agent', 'home') }] };
  assert.equal(guessTaskCwd('secret-home 改一下', '', hints), undefined);
  assert.deepEqual(checkTaskCwd(join(f.heyaHome, 'agent', 'home'), f.defaultCwd, f.heyaHome), { error: 'cwd-private' });
  // A card or task directory outside the home or hidden in it, or a symlink into one (codex-sol 评审).
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'heya-task-cwd-out-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, 'vault', '.git'), { recursive: true });
  mkdirSync(join(f.owner, '.claude', 'secret'), { recursive: true });
  symlinkSync(join(outside, 'vault'), join(f.owner, 'code', 'linked'));
  const odd = { ...f.hints, projects: [{ name: 'vault', path: join(outside, 'vault') }, { name: 'secret', path: join(f.owner, '.claude', 'secret') }, { name: 'linked', path: join(f.owner, 'code', 'linked') }] };
  for (const title of ['vault 修复', 'secret 修复', 'linked 修复']) assert.equal(guessTaskCwd(title, '', odd), undefined, title);
  assert.equal(guessTaskCwd('修', `改 ${f.owner}/code/linked/a.ts`, odd), undefined, 'a path through the symlink');
});

test('check: ~/… is under this Mac\'s home, as Heya on another Mac sends it', t => {
  const f = fixture(t);
  assert.deepEqual(checkTaskCwd('~/code/ai/heya', f.defaultCwd, f.heyaHome, f.owner), { cwd: f.heya });
  assert.deepEqual(checkTaskCwd('~/code/ai/nowhere', f.defaultCwd, f.heyaHome, f.owner), { error: 'cwd' });
  assert.deepEqual(checkTaskCwd('~/.heya/agent/home', f.defaultCwd, f.heyaHome, f.owner), { error: 'cwd' });
  mkdirSync(join(f.heyaHome, 'agent', 'home'), { recursive: true });
  assert.deepEqual(checkTaskCwd('~/.heya/agent/home', f.defaultCwd, f.heyaHome, f.owner), { error: 'cwd-private' });
  assert.deepEqual(checkTaskCwd('~other/code', f.defaultCwd, f.heyaHome, f.owner), { error: 'cwd' });
});

test('projects: cards and task directories that are still there, each once', t => {
  const f = fixture(t);
  const store = { projects: () => [{ path: '~/code/ai/heya', name: 'heya' }, { path: join(f.owner, 'gone'), name: 'gone' }],
    agentTaskDirs: () => [f.aiw, f.heya, join(f.owner, 'nowhere')] } as unknown as Parameters<typeof cwdProjects>[0];
  assert.deepEqual(cwdProjects(store, f.owner), [{ name: 'heya', path: f.heya }, { name: 'aiw', path: f.aiw }]);
});

// startTask with the daemon's inference on: the main session's `heya task start` and Heya's New task.
function starter(t: TestContext, f: ReturnType<typeof fixture>) {
  const store = new Store(join(f.heyaHome, 'heya.db'));
  t.after(() => store.close());
  store.setProject(f.heya, 'heya', 'heya', '', NOW);
  const deps: TaskStartDeps = { store, defaultCwd: f.defaultCwd, kinds: ['claude', 'codex'], heyaHome: f.heyaHome, destination: () => 'app', now: () => NOW,
    poke: () => {}, inferCwd: { home: f.owner }, machine: name => name === 'mac-b' ? { home: '/Users/b' } : undefined };
  return { store, deps };
}

test('start: no directory given, the task starts where it points and says the directory was guessed', async t => {
  const f = fixture(t), { store, deps } = starter(t, f);
  const started = await startTask({ title: '开单自动识别目录', prompt: `改 ${f.heya}/src/agent/tasks.ts` }, deps);
  assert.ok('id' in started);
  const task = store.agentTask(started.id)!;
  assert.deepEqual([task.cwd, task.cwdAuto], [f.heya, 'path']);
  assert.equal(taskData([task])[0]!.cwdAuto, 'path');
  // The repository's spec is named in the prompt, as for one given.
  mkdirSync(join(f.heya, 'docs'), { recursive: true });
  writeFileSync(join(f.heya, 'docs', 'spec.md'), '# spec');
  const named = await startTask({ title: 'heya：再开一单', prompt: '照旧' }, deps);
  assert.ok('id' in named);
  assert.deepEqual([store.agentTask(named.id)!.cwd, store.agentTask(named.id)!.cwdAuto], [f.heya, 'name']);
  assert.match(store.queuedAgentRequests(taskLogical(named.id))[0]!.content, new RegExp(`规格在 \`${join(f.heya, 'docs', 'spec.md')}\``));
  // Heya's New task: no title, the first line stands in.
  const app = await startTask({ prompt: 'heya 的任务页加一个按钮' }, { ...deps, untitled: true, byOwner: true, via: 'app' });
  assert.ok('id' in app);
  assert.deepEqual([store.agentTask(app.id)!.cwd, store.agentTask(app.id)!.cwdAuto], [f.heya, 'name']);
});

test('start: a directory given is used as given; vague, private or another Mac keeps the old rules', async t => {
  const f = fixture(t), { store, deps } = starter(t, f);
  const given = await startTask({ title: 'heya 开单', prompt: `改 ${f.heya}/src/agent/tasks.ts`, cwd: f.aiw }, deps);
  assert.ok('id' in given);
  assert.deepEqual([store.agentTask(given.id)!.cwd, store.agentTask(given.id)!.cwdAuto], [f.aiw, null]);
  const vague = await startTask({ title: '查机票', prompt: '查雅加达飞广州的低价机票' }, deps);
  assert.ok('id' in vague);
  assert.deepEqual([store.agentTask(vague.id)!.cwd, store.agentTask(vague.id)!.cwdAuto], [f.defaultCwd, null]);
  const secret = await startTask({ title: '改配置', prompt: `看 ${f.heyaHome}/config.json` }, deps);
  assert.ok('id' in secret);
  assert.equal(store.agentTask(secret.id)!.cwd, f.defaultCwd);
  // Another Mac over SSH: no new task goes there, so nothing is guessed for it either.
  assert.deepEqual(await startTask({ title: 'heya 开单', prompt: `改 ${f.heya}/x`, machine: 'mac-b' }, deps), { error: 'machine-ssh' });
  // Without the daemon's switch (feishu handoffs, tests): nothing guessed.
  const off = await startTask({ title: 'heya 开单', prompt: `改 ${f.heya}/x` }, { ...deps, inferCwd: undefined });
  assert.ok('id' in off);
  assert.equal(store.agentTask(off.id)!.cwd, f.defaultCwd);
});

test('move: the owner changes the directory; the session ends before the next turn and the new one is told where', async t => {
  const f = fixture(t), { store, deps } = starter(t, f);
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = f.heyaHome;
  store.setEventOutlets({ ownerUserId: 'owner' });
  const prompts: string[] = [], ended: number[] = [], started: string[] = [];
  const ensure = async (logical: string) => {
    const session = store.currentAgentSession(logical) ?? (() => {
      const task = store.agentTask(Number(logical.slice(5)))!;
      started.push(task.cwd);
      return store.createAgentSession({ logical, seat: task.seat, kind: task.kind as 'claude' | 'codex', model: task.model, effort: task.effort,
        agentName: `heya-new-${randomUUID().slice(0, 8)}`, cwd: task.cwd, tokenHash: randomBytes(32).toString('hex') }, NOW);
    })();
    store.setAgentSessionStatus(session.id, 'active', NOW);
    return { state: 'ready' as const, session: store.agentSession(session.id)!, agentName: session.agentName };
  };
  const router = new AgentRouter({ home: f.heyaHome, store, ownerUserId: 'owner', now: () => NOW, log: () => {},
    herdr: { prompt: async (_name: string, text: string) => { prompts.push(text); }, getAgent: async () => ({ agent_status: 'idle' } as HerdrAgent), sendKeys: async () => {} },
    sessions: { ensure, end: async (session: AgentSession) => { ended.push(session.id); store.setAgentSessionStatus(session.id, 'ended', NOW); } } });
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => NOW, log: () => {}, taskAction: (id, action) => router.taskAction(id, action),
    taskStart: { defaultCwd: f.defaultCwd, kinds: ['claude', 'codex'], heyaHome: f.heyaHome, destination: () => 'app', poke: () => {} }, taskData: () => taskData(store.agentTasksSince(0)) });
  const key = deviceKey(), device = 't'.repeat(22);
  store.createAppPairing(appCodeHash('code'), NOW + 1000, NOW);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, NOW);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => NOW, startedAt: 0 });
  t.after(async () => { channel.stop(); await router.drain(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result: { status: number; body: unknown } | undefined;
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: NOW, body: text }) }, response, new AbortController().signal);
    return result!;
  };
  const turn = async () => { router.poke(); await router.drain(); };

  // heya guessed heya; the first turn ran there.
  const begun = await startTask({ title: 'heya：任务页按钮', prompt: '加一个按钮' }, deps);
  assert.ok('id' in begun);
  const id = begun.id;
  await turn();
  assert.deepEqual(started, [f.heya]);
  const first = store.currentAgentSession(taskLogical(id))!;
  const sent = store.inFlightAgentRequests(taskLogical(id)).map(r => r.requestId);
  store.transitionAgentRequests(sent, 'sent', undefined, NOW);
  store.transitionAgentRequests(sent, 'answered', undefined, NOW);
  type Detail = { task: { dir: string; cwd: string; cwdAuto?: string } };
  const before = (await call('GET', `/api/tasks/${id}`)).body as Detail;
  assert.deepEqual([before.task.dir, before.task.cwd, before.task.cwdAuto], ['heya', f.heya, 'name']);

  // Bad input, heya's state directory, a missing one: refused, nothing changes.
  for (const [body, error] of [[{ cwd: 'code/ai/aiw' }, 'cwd'], [{ cwd: join(f.owner, 'nowhere') }, 'cwd'], [{ cwd: f.heyaHome }, 'cwd-private'], [{ cwd: f.aiw, x: 1 }, 'invalid'], [{}, 'cwd']] as const)
    assert.deepEqual(await call('PUT', `/api/tasks/${id}/cwd`, body), { status: 400, body: { error } }, JSON.stringify(body));
  assert.deepEqual(await call('PUT', '/api/tasks/999/cwd', { cwd: f.aiw }), { status: 404, body: { error: 'not-found' } });
  // Keeping heya's guess: no longer a guess, the session stays.
  assert.deepEqual((await call('PUT', `/api/tasks/${id}/cwd`, { cwd: f.heya })).body, { cwd: f.heya, changed: true, restart: false });
  assert.deepEqual([store.agentTask(id)!.cwdAuto, store.agentSession(first.id)!.pendingAction], [null, null]);
  assert.deepEqual((await call('PUT', `/api/tasks/${id}/cwd`, { cwd: f.heya })).body, { cwd: f.heya, changed: false, restart: false });

  const moved = await call('PUT', `/api/tasks/${id}/cwd`, { cwd: f.aiw });
  assert.deepEqual(moved, { status: 200, body: { cwd: f.aiw, changed: true, restart: true } });
  assert.deepEqual([store.agentTask(id)!.cwd, store.agentTask(id)!.cwdAuto, store.agentSession(first.id)!.pendingAction], [f.aiw, null, 'new']);
  assert.ok(store.agentTaskSnapshot(id), 'a new baseline for the changes, over the old one');
  // A seat switch of the same kind after the move would resume the old session in the old directory: it does not (codex-sol 评审).
  const switched = switchTaskSeat(store, id, { seat: 'claude-b' }, { 'claude-a': { adapter: 'claude', label: 'A', model: 'a', private: true, cost: 'paid', canMain: true, canLead: true },
    'claude-b': { adapter: 'claude', label: 'B', model: 'b', private: true, cost: 'paid', canMain: true, canLead: true } });
  assert.ok(!('error' in switched) && switched.resume === false);
  assert.equal(store.agentSession(first.id)!.pendingAction, 'new');
  // Even if something set it to restart, a session in another directory never resumes.
  store.setAgentSessionOptions(first.id, { pendingAction: 'restart' });
  // Nothing queued: nothing ends yet; the next words start a session in the new directory.
  await turn();
  assert.deepEqual(ended, []);
  store.sendAgentTask(id, '接着做', NOW);
  // Its turn is over but a background agent still works there: it waits (codex-sol 复核).
  store.updateAgentSessionIds(first.id, { paneId: 'p', workspaceId: 'w', terminalId: 't' });
  store.setAgentBackground(first.id, JSON.stringify([{ id: 'ag1', kind: 'agent', label: '研究员', startedAt: NOW - 1000 }]));
  await turn();
  assert.deepEqual([ended, started], [[], [f.heya]]);
  store.setAgentBackground(first.id, null);
  await turn();
  assert.deepEqual([ended, started], [[first.id], [f.heya, f.aiw]]);
  assert.match(prompts.at(-1)!, /^\[heya 换了会话\] 用户给任务 #\d+ 换了模型或工作目录/);
  assert.ok(prompts.at(-1)!.includes(`现在的工作目录是 ${f.aiw}。`));
  assert.match(prompts.at(-1)!, /=== 新消息 ===[\s\S]*接着做/);
  // Closed: no move.
  store.setAgentTaskStatus(id, 'closed', NOW);
  const closed = moveTaskCwd(store, f.heyaHome, id, f.heya, f.defaultCwd, NOW);
  assert.equal('error' in closed && closed.error, 'task-state');
});

test('move: a task on another Mac stays put', async t => {
  const f = fixture(t), { store, deps } = starter(t, f);
  // One running there since before #164 (no new task goes over SSH).
  const remote = store.createAgentTask({ title: '远程', cwd: '/Users/b/.heya-remote/tasks', kind: 'claude', model: null, effort: null, outlet: 'owner', machine: 'mac-b' }, () => '跑一下', NOW);
  assert.deepEqual(moveTaskCwd(store, f.heyaHome, remote.id, f.aiw, f.defaultCwd, NOW), { error: 'task-machine' });
});

test('move: Send now goes in to the session a background command still holds; the switch waits for a turn with nothing running', async t => {
  const f = fixture(t), { store, deps } = starter(t, f);
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = f.heyaHome;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  store.setEventOutlets({ ownerUserId: 'owner' });
  const prompts: string[] = [], ended: number[] = [], started: string[] = [], restarted: number[] = [];
  const ensure = async (logical: string) => {
    const session = store.currentAgentSession(logical) ?? (() => {
      const task = store.agentTask(Number(logical.slice(5)))!;
      started.push(task.cwd);
      return store.createAgentSession({ logical, seat: task.seat, kind: task.kind as 'claude' | 'codex', model: task.model, effort: task.effort,
        agentName: `heya-new-${randomUUID().slice(0, 8)}`, cwd: task.cwd, tokenHash: randomBytes(32).toString('hex') }, NOW);
    })();
    store.setAgentSessionStatus(session.id, 'active', NOW);
    return { state: 'ready' as const, session: store.agentSession(session.id)!, agentName: session.agentName };
  };
  const router = new AgentRouter({ home: f.heyaHome, store, ownerUserId: 'owner', now: () => NOW, log: () => {},
    herdr: { prompt: async (_name: string, text: string) => { prompts.push(text); }, getAgent: async () => ({ agent_status: 'done' } as HerdrAgent), sendKeys: async () => {} },
    sessions: { ensure, end: async (session: AgentSession) => { ended.push(session.id); store.setAgentSessionStatus(session.id, 'ended', NOW); },
      restart: async (session: AgentSession) => { restarted.push(session.id); store.setAgentSessionOptions(session.id, { pendingAction: null }); return true; } } });
  t.after(() => router.drain());
  const turn = async () => { router.poke(); await router.drain(); };
  const answer = () => { const sent = store.inFlightAgentRequests(taskLogical(id)).map(r => r.requestId);
    store.transitionAgentRequests(sent, 'sent', undefined, NOW); store.transitionAgentRequests(sent, 'answered', undefined, NOW); return sent.length; };

  const begun = await startTask({ title: 'heya：任务页按钮', prompt: '加一个按钮' }, deps);
  assert.ok('id' in begun);
  const id = begun.id;
  await turn();
  const first = store.currentAgentSession(taskLogical(id))!;
  assert.equal(answer(), 1);
  store.updateAgentSessionIds(first.id, { paneId: 'p', workspaceId: 'w', terminalId: 't' });
  store.setAgentBackground(first.id, JSON.stringify([{ id: 'b1', kind: 'command', label: '重传安装包', startedAt: NOW - 1000 }]));
  assert.ok(!('error' in moveTaskCwd(store, f.heyaHome, id, f.aiw, f.defaultCwd, NOW)));
  // Marked to restart as well (a seat switch that could resume, codex-sol 评审): a restart would kill the command just the same.
  store.setAgentSessionOptions(first.id, { pendingAction: 'restart' });
  store.sendAgentTask(id, '还在下载什么？', NOW, { requestId: 'app:q1', text: '还在下载什么？' });
  // Without Send now it waits for the command, as before.
  await turn();
  assert.deepEqual([ended, started, store.agentRequest('app:q1')!.status], [[], [f.heya], 'queued']);
  // Send now: in to the session as it is, told why; nothing ends, the command keeps running.
  assert.deepEqual(await router.queueNow('app:q1'), { logical: taskLogical(id) });
  await turn();
  assert.deepEqual([ended, restarted, started, store.agentRequest('app:q1')!.status], [[], [], [f.heya], 'sending']);
  assert.match(prompts.at(-1)!, /用户点了立即发送。这个会话还有后台的活没跑完，所以没换到新的工作目录 .*aiw，消息先发到这里/);
  assert.match(prompts.at(-1)!, /还在下载什么？/);
  assert.equal(answer(), 1);
  // The next words without Send now wait again while the command runs; once it is done the switch happens.
  store.sendAgentTask(id, '接着做', NOW, { requestId: 'app:q2', text: '接着做' });
  await turn();
  assert.deepEqual([ended, store.agentRequest('app:q2')!.status], [[], 'queued']);
  store.setAgentBackground(first.id, null);
  await turn();
  assert.deepEqual([ended, started], [[first.id], [f.heya, f.aiw]]);
  assert.match(prompts.at(-1)!, /^\[heya 换了会话\]/);
  assert.doesNotMatch(prompts.at(-1)!, /立即发送/);
});
