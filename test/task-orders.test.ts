import { test, type TestContext } from 'node:test';
import { execFile, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { setPrivacyMask } from '../src/security/outbound.ts';
import { reopenTask } from '../src/agent/reopen.ts';
import { setHandsoff } from '../src/agent/handsoff-flag.ts';
import { taskPrompt } from '../src/agent/tasks.ts';
import { taskTimeline } from '../src/channels/app/tasks.ts';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store/index.ts';
import { orderHighlights, taskOrderCommand, dispatchOrders } from '../src/agent/task-orders.ts';
import { orderArgs, taskOrders } from '../src/store/task-orders.ts';
import { orderRuns, recordOrderResult, recordOrderRun } from '../src/store/task-order-runs.ts';
import { taskDetail, taskPresentation } from '../src/channels/app/tasks.ts';
import { AgentHookServer, type AgentHookServerDeps } from '../src/agent/hook-server.ts';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { registerRoster } from '../src/team/context.ts';
import type { SeatTable } from '../src/config/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { defaultPolicy, writePolicy } from '../src/team/policy.ts';
import type { ProgressStep } from '../src/agent/progress.ts';

const NOW = Date.now();
const input = { action: 'order', doing: '修复排序', notDoing: '不改界面；只改 src/sort.ts', context: 'src/sort.ts 边界错误', acceptance: 'npm test -- test/sort.test.ts', risk: 'low' };
function fixture(t: TestContext, on = true, root = tmpdir()) {
  const home = mkdtempSync(join(root, 'heya-orders-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), token = 'd'.repeat(64);
  store.setEventOutlets({ ownerUserId: 'owner' });
  setHandsoff(home, on);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const task = store.createAgentTask({ title: '排序', cwd: home, kind: 'claude', model: 'opus', effort: null, outlet: 'owner', allow: JSON.stringify({ write: 'worker', review: 'worker', draft: null }) }, () => '说明', NOW);
  const row = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) }, NOW);
  store.updateAgentSessionIds(row.id, { sessionId: 'session' });
  const session = store.agentSession(row.id)!;
  const seats: SeatTable = Object.fromEntries(['worker', 'reviewer'].map(name => [name, { adapter: 'codex', label: name, model: 'gpt-6.1-sol', private: true, cost: 'paid', canMain: true, canLead: true }]));
  const aiwConfig = join(home, 'aiw.json'), aiwPublicConfig = join(home, 'public.json');
  writeFileSync(aiwConfig, JSON.stringify({ seats: { worker: { model: 'gpt-6.1-sol' }, reviewer: { model: 'gpt-6.1-sol' } }, fallback: {} }));
  writeFileSync(aiwPublicConfig, JSON.stringify({ seats: {}, fallback: {} }));
  registerRoster(store, { seats, aiwConfig });
  const steps: ProgressStep[] = [], logs: string[] = [];
  const deps: AgentHookServerDeps = { store, seats, aiwConfig, aiwPublicConfig, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => NOW, destination: () => 'owner', log: (line: string) => { logs.push(line); }, pollMs: 1,
    progress: (_logical: string, step: ProgressStep) => { steps.push(step); } };
  const server = new AgentHookServer(deps);
  const order = (fields: Record<string, unknown> = {}) => taskOrderCommand(store, session, { ...input, ...fields }, NOW);
  let serial = 0;
  const command = (command: string, target = server, auth = token, sessionId = 'session') => target.handle({ v: 1, op: 'pretool', token: auth, payload: { session_id: sessionId, tool_use_id: `dispatch-${++serial}`, tool_name: 'Bash', cwd: home,
    tool_input: { command } } }, AbortSignal.timeout(2000));
  const dispatch = (path: string, noFallback = true) => command(`aiw worker ${home} 30 ${path}${noFallback ? ' --no-fallback' : ''}`);
  // 推送类命令先核对目标仓库（git/gh 子进程）再建卡，负载高的门槛里要多等一会儿（#1383 部署 #51）。
  const pending = async () => { for (let n = 0; n < 500; n++) { const row = store.prepare("SELECT id FROM approvals WHERE status='pending'").get(); if (row) return String(row.id); await delay(10); } throw new Error('没有审批卡'); };
  return { home, store, task, session, server, deps, token, order, dispatch, command, pending, steps, logs };
}

test('工作单首次用才建表、多张、修改版本和路径、重新打开库仍可读', t => {
  const f = fixture(t);
  assert.deepEqual(taskOrders(f.store.db, f.task.id), []);
  assert.equal(f.store.prepare("SELECT name FROM sqlite_master WHERE name='task_orders'").get(), undefined);
  const first = f.order(), second = f.order({ doing: '补测试' });
  assert.equal(first.ok, true); assert.equal(second.ok, true); assert.notEqual(first.id, second.id);
  assert.match(readFileSync(String(first.path), 'utf8'), /验收命令和证据/);
  assert.match(readFileSync(String(first.path), 'utf8'), /src\/sort.ts/);
  const update = f.order({ id: first.id, doing: '调整边界', risk: 'high' });
  assert.equal(update.version, 2); assert.notEqual(update.path, first.path);
  assert.equal(taskOrders(f.store.db, f.task.id).length, 2);
  const again = new Store(join(f.home, 'heya.db'));
  try { assert.equal(taskOrders(again.db, f.task.id)[0]?.doing, '调整边界'); } finally { again.close(); }
  assert.ok(dispatchOrders(f.store, f.task.id, `aiw worker ${f.home} 30 ${first.path}`, f.home, true).error, '旧路径不能降低新版风险');
});

test('高风险工作单带反方审视一节，中低风险不带', t => {
  const f = fixture(t), section = '## 反方审视（评审时做）';
  const text = (result: Record<string, unknown>) => readFileSync(String(result.path), 'utf8');
  const low = f.order({ risk: 'low' }), medium = f.order({ risk: 'medium' }), high = f.order({ risk: 'high' });
  assert.ok(!text(low).includes('反方审视')); assert.ok(!text(medium).includes('反方审视'));
  const body = text(high);
  assert.ok(body.includes(section));
  assert.ok(body.indexOf(section) > body.indexOf('## 验收命令和证据'), '在验收命令和证据之后');
  assert.ok(body.indexOf(section) < body.indexOf('最后一行单独写「结果：成功」'), '在结果行之前');
  assert.match(body, /站在最强反对者的角度/);
  // 按生效风险算：high 下调成 medium 仍保留下限，正文继续带这一节。
  const lowered = f.order({ id: Number(high.id), risk: 'medium' });
  assert.equal(taskOrders(f.store.db, f.task.id).find(order => order.id === Number(high.id))?.risk, 'medium');
  assert.ok(text(lowered).includes(section));
});

test('工作单拒空字段、非法风险、跨任务修改；主聊天无权代填；CLI 参数校验', t => {
  const f = fixture(t);
  assert.equal(f.order({ risk: 'unknown' }).ok, false);
  assert.equal(f.order({ acceptance: '' }).ok, false);
  assert.equal(f.order({ id: 99 }).error, 'order-not-found');
  assert.equal(taskOrderCommand(f.store, { ...f.session, logical: 'main' }, input, NOW).error, 'not-task');
  const created = f.order();
  const other = f.store.createAgentTask({ title: '其他', cwd: f.home, kind: 'claude', model: 'opus', effort: null, outlet: 'owner' }, () => '说明', NOW);
  assert.equal(taskOrderCommand(f.store, { ...f.session, logical: `task:${other.id}` }, { ...input, id: created.id }, NOW).error, 'order-not-found');
  assert.ok(dispatchOrders(f.store, other.id, `aiw worker ${f.home} 30 ${created.path}`, f.home, true).error, '不能借用别的任务的工作单');
  assert.deepEqual(orderArgs([]), { action: 'order', list: true });
  assert.equal(orderArgs(['--do', 'a']), undefined);
  assert.equal(orderArgs(['--risk', 'high', '--risk', 'low']), undefined);
  assert.equal(orderArgs(['--do', 'a', '--not', 'b', '--where', 'c', '--accept', 'd', '--risk', 'medium'])?.risk, 'medium');
});

test('工作单文件、API 和数据库正文均不留下已知密钥', t => {
  const f = fixture(t), secret = 'fake-order-secret-949-127a'; rememberSecret(secret);
  const result = f.order({ context: `现状 ${secret}` });
  assert.equal(result.ok, true);
  assert.ok(!readFileSync(String(result.path), 'utf8').includes(secret));
  assert.ok(!JSON.stringify(taskOrders(f.store.db, f.task.id)).includes(secret));
  assert.ok(!JSON.stringify(taskDetail(f.store, f.task.id, undefined, NOW)).includes(secret));
});

test('任务帧与详情带工作单，文件路径不暴露；关闭开关仍可写工作单', async t => {
  const f = fixture(t, false);
  const answer = await f.server.handle({ v: 1, op: 'task', token: f.token, payload: input }, new AbortController().signal);
  assert.equal(answer.ok, true);
  const detail = taskDetail(f.store, f.task.id, undefined, NOW) as { task: { orders: Record<string, unknown>[] } };
  assert.equal(detail.task.orders[0]?.doing, input.doing);
  assert.equal(detail.task.orders[0]?.path, undefined);
  assert.equal((taskPresentation(f.store, f.task, NOW) as { orders: unknown[] }).orders.length, 1);
});

test('登记的 Git 评审绑定来源提交；合入、推送和上线只提醒不拦截', async t => {
  const f = fixture(t, false, '/private/tmp'), dir = join(f.home, 'work tree');
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    '-c', 'user.name=Heya Test', '-c', 'user.email=heya@example.invalid', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (file: string, content: string, title: string) => {
    writeFileSync(join(dir, file), content); git('add', file); git('commit', '-m', title);
    return git('rev-parse', 'HEAD');
  };
  const artifact = (second: string, fifteenth: string) => Array.from({ length: 20 }, (_, index) =>
    index === 1 ? second : index === 14 ? fifteenth : String(index + 1)).join('\n') + '\n';
  git('init', '-b', 'main');
  git('init', '--bare', '-b', 'main', join(f.home, 'remote.git'));
  git('remote', 'add', 'origin', join(f.home, 'remote.git'));
  commit('artifact.txt', artifact('2', '15'), 'base');
  git('push', 'origin', 'main');
  git('switch', '-c', 'topic');
  const reviewed = commit('artifact.txt', artifact('2', 'X'), 'reviewed');
  git('branch', 'reviewed', reviewed);
  const order = f.order(), session = { session_id: 'session', tool_use_id: 'artifact', tool_name: 'Bash', cwd: f.home };
  const task = (payload: Record<string, unknown>) => f.server.handle({ v: 1, op: 'task', token: f.token, payload: { action: 'order', id: order.id, ...payload } }, AbortSignal.timeout(3000));
  const register = { registerRun: true, review: true, seat: 'reviewer', run: join(f.home, 'aiw-run'), dir };
  const progress = (command: string, extra = {}) => f.server.handle({ v: 1, op: 'progress', token: f.token,
    payload: { session_id: 'session', artifactCheck: true, round_call: { ...session, ...extra, tool_input: { command } } } }, AbortSignal.timeout(3000));
  const merge = (ref: string) => `git -C "${dir}" merge --ff-only ${ref}`;
  assert.equal((await task(register)).ok, true);
  const secret = 'heya-artifact-test-private-value';
  rememberSecret(secret);
  const current = commit('artifact.txt', artifact('2', 'Z'), `new artifact ${secret}`);
  assert.equal((await task(register)).ok, true);
  assert.equal((await task({ result: 'pass', criterion: '', review: true })).ok, true);
  assert.equal(orderRuns(f.store.db, Number(order.id))[0]?.artifactVersion, reviewed);
  assert.equal((await progress(merge('reviewed'))).artifactContext, undefined);
  assert.equal((await progress(merge('topic'), { agent_id: 'worker' })).artifactContext, undefined);
  for (const command of [merge('topic'), `cd "${dir}" && heya merge topic --from 1 --no-wait --json`, `git -C "${dir}" push`, `cd "${dir}" && ./deploy.sh`, `git -C "${dir}" cherry-pick -x topic`]) {
    const answer = await progress(command);
    assert.equal(answer.decision, undefined);
    assert.match(String(answer.artifactContext), new RegExp(`评审过的不是这一版：评审 ${reviewed.slice(0, 12)}，现在 ${current.slice(0, 12)}.*多出 1 个提交`));
    assert.match(String(answer.artifactContext), /new artifact/);
    assert.ok(!String(answer.artifactContext).includes(secret));
  }
  const bins = join(f.home, 'bin'); mkdirSync(bins);
  writeFileSync(join(bins, 'heya'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeGuard(f.home, f.deps.guard);
  const socket = await listenHookSocket(f.home, () => {}, f.server.handle);
  try {
    const hook = async (command: string) => new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, ['src/agent/hook-cli.ts', 'PreToolUse'], {
        env: { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: f.token, PATH: `${bins}:${process.env.PATH}` },
      }, (error, stdout) => error ? reject(new Error('hook process failed')) : resolve(stdout));
      child.stdin!.end(JSON.stringify({ ...session, shellPath: join(f.home, 'missing'), tool_input: { command } }));
    });
    const merging = hook(`cd "${dir}" && heya merge topic`);
    const approvalId = await f.pending();
    assert.match(f.store.approvalMessage(approvalId) ?? '', /评审过的不是这一版/);
    assert.ok(f.store.decideApproval(approvalId, 'reject', 'owner', 'owner', NOW));
    assert.equal(JSON.parse(await merging).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(await hook(merge('reviewed')), '');
    const { hookSpecificOutput } = JSON.parse(await hook(merge('topic')));
    assert.match(hookSpecificOutput.additionalContext, /评审过的不是这一版/);
    assert.equal(hookSpecificOutput.permissionDecision, undefined);
  } finally { await socket.close(); }
  writeFileSync(join(bins, 'gh'), `#!/bin/sh\n[ "$*" = 'pr view --json headRefOid --jq .headRefOid --repo example/repo -- 123' ] || exit 1\nprintf '%s\\n' '${current}'\n`, { mode: 0o700 });
  const path = process.env.PATH;
  try {
    process.env.PATH = `${bins}:${path}`;
    assert.match(String((await progress(`cd "${dir}" && gh -R example/repo pr merge 123 --squash`)).artifactContext), /评审过的不是这一版/);
  } finally { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
  const listed = await task({ list: true, id: undefined });
  assert.match(JSON.stringify(listed), new RegExp(reviewed));
  const shown = JSON.stringify(taskDetail(f.store, f.task.id, undefined, NOW));
  assert.ok(shown.includes(`"artifactVersion":"${reviewed.slice(0, 12)}"`));
  assert.ok(!shown.includes('aiw-run'));

  git('switch', 'main'); commit('unrelated.txt', 'unrelated', 'advance main');
  git('switch', '-c', 'rebased'); git('cherry-pick', reviewed);
  assert.notEqual(git('rev-parse', 'HEAD'), reviewed);
  assert.equal((await progress(merge('rebased'))).artifactContext, undefined);
  git('switch', 'main'); commit('artifact.txt', artifact('Y', '15'), 'change another line on main');
  git('switch', 'rebased'); git('rebase', 'main');
  assert.equal((await progress(merge('rebased'))).artifactContext, undefined);
  const changed = commit('artifact.txt', artifact('Y', 'Z'), 'change rebased artifact');
  assert.match(String((await progress(merge('rebased'))).artifactContext),
    new RegExp(`评审过的不是这一版：评审 ${reviewed.slice(0, 12)}，现在 ${changed.slice(0, 12)}`));
  git('switch', 'main'); git('branch', 'old-main', 'HEAD');
  const execution = f.order({ doing: '另一张工作单' });
  const executionOrder = taskOrders(f.store.db, f.task.id).find(row => row.id === execution.id)!;
  recordOrderRun(f.store.db, executionOrder, { seat: 'worker', maker: null, run: join(f.home, 'execution'), review: false, cwd: dir }, NOW);
  recordOrderResult(f.store.db, executionOrder, 'pass', '');
  assert.match(String((await progress(merge('old-main'))).artifactContext), new RegExp(reviewed.slice(0, 12)));
});

test('非 Git 目录登记摘要；忽略派单文件，缺目录仍登记原因', async t => {
  const f = fixture(t, false, '/private/tmp'), order = f.order();
  const register = (name: string, dir?: string) => f.server.handle({ v: 1, op: 'task', token: f.token, payload: {
    action: 'order', id: order.id, registerRun: true, seat: 'worker', run: join(f.home, name), ...(dir ? { dir } : {}),
  } }, AbortSignal.timeout(3000));
  writeFileSync(join(f.home, 'artifact.txt'), 'first artifact');
  assert.equal((await register('default-cwd')).ok, true);
  const dir = join(f.home, 'artifacts'); mkdirSync(dir);
  writeFileSync(join(dir, 'result.txt'), 'result');
  assert.equal((await register('first', dir)).ok, true);
  writeFileSync(join(dir, '.heya-order-123'), 'ignored');
  mkdirSync(join(dir, 'node_modules')); writeFileSync(join(dir, 'node_modules', 'ignored'), 'ignored');
  assert.equal((await register('second', dir)).ok, true);
  writeFileSync(join(dir, 'result.txt'), 'different result');
  assert.equal((await register('third', dir)).ok, true);
  assert.equal((await register('missing', join(dir, 'missing'))).ok, true);
  const [fallback, first, second, third, missing] = orderRuns(f.store.db, Number(order.id));
  assert.match(fallback!.artifactVersion!, /^sha256:[a-f0-9]{64}$/);
  assert.match(first!.artifactVersion!, /^sha256:[a-f0-9]{64}$/);
  assert.equal(first!.artifactVersion, second!.artifactVersion);
  assert.notEqual(second!.artifactVersion, third!.artifactVersion);
  assert.equal(missing!.artifactVersion, '无法绑定');
  assert.match(missing!.artifactReason!, /目录/);
});

test('任务详情工作单带座位显示名、运行状态和评审结果', t => {
  const f = fixture(t);
  // 名录里 flash 座位的显示名是 DeepSeek Flash，和内部座位名不同。
  const seats: SeatTable = Object.fromEntries(['worker', 'reviewer', 'flash'].map(name => [name, {
    adapter: 'codex', label: name === 'flash' ? 'DeepSeek Flash' : name, model: 'gpt-6.1-sol',
    private: false, cost: 'paid', canMain: true, canLead: true }]));
  registerRoster(f.store, { seats });
  f.order();
  const created = taskOrders(f.store.db, f.task.id)[0]!;
  const detail = () => (taskDetail(f.store, f.task.id, undefined, NOW) as { task: { orders: Record<string, unknown>[] } }).task.orders;
  // 没派过：waiting，无座位无评审。
  assert.equal(detail()[0]?.status, 'waiting');
  assert.equal(detail()[0]?.seat, undefined);
  assert.equal(detail()[0]?.review, undefined);
  // 登记一次非评审运行但未出结果：running，座位显示名取名录 label。
  recordOrderRun(f.store.db, created, { seat: 'flash', maker: 'deepseek', run: `${f.home}/runs/1`, review: false }, NOW);
  assert.equal(detail()[0]?.status, 'running');
  assert.equal(detail()[0]?.seat, 'DeepSeek Flash');
  assert.equal(detail()[0]?.review, undefined);
  // 评审通过只写 review，不改执行状态。
  recordOrderRun(f.store.db, created, { seat: 'flash', maker: 'deepseek', run: `${f.home}/runs/2`, review: true }, NOW);
  recordOrderResult(f.store.db, created, 'pass', '', true);
  assert.equal(detail()[0]?.review, 'pass');
  assert.equal(detail()[0]?.status, 'running');
  // 最近一次非评审运行 fail。
  recordOrderResult(f.store.db, created, 'fail', '排序边界没过', false);
  assert.equal(detail()[0]?.status, 'fail');
  assert.equal(detail()[0]?.review, 'pass');
  // 名录里查不到的座位省略 seat，状态仍正确。
  f.order({ doing: '未知座位' });
  const other = taskOrders(f.store.db, f.task.id).find(order => order.doing === '未知座位')!;
  recordOrderRun(f.store.db, other, { seat: 'ghost', maker: null, run: `${f.home}/runs/3`, review: false }, NOW);
  recordOrderResult(f.store.db, other, 'pass', '', false);
  const ghost = detail().find(order => order.doing === '未知座位')!;
  assert.equal(ghost.status, 'pass');
  assert.equal(ghost.seat, undefined);
  // 列表摘要不带这三个新字段。
  const listed = (taskPresentation(f.store, f.task, NOW) as { orders: Record<string, unknown>[] }).orders;
  assert.equal(listed[0]?.status, undefined);
  assert.equal(listed[0]?.seat, undefined);
});

test('低风险工作单直接通过；高风险派单先有审批卡，批准才放行', async t => {
  const f = fixture(t);
  assert.equal((await f.dispatch(relative(f.home, String(f.order().path)))).decision, 'allow', '说明文件相对当前目录解析');
  const high = f.order({ risk: 'high' });
  let finished = false;
  const result = f.dispatch(String(high.path)).then(answer => { finished = true; return answer; });
  const id = await f.pending(); assert.equal(finished, false);
  const event = f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'approval').at(-1)!;
  const card = JSON.stringify(event), approval = event.data!.approval as Record<string, unknown>;
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  const answer = await result;
  assert.match(card, /高风险工作单/); assert.match(card, /修复排序/); assert.match(card, /不改界面/);
  assert.equal(answer.decision, 'allow');
  // 卡上只说要点，工作单头、从哪下手、验收和批准沿用那段都不再上卡；App 的 detail 就是这几行。
  assert.equal(approval.detail, `派给 worker · 目录 ${f.home}\n做什么：修复排序\n不做什么：不改界面；只改 src/sort.ts`);
  assert.equal(approval.summary, undefined, '卡片摘要不重复「做什么」');
  assert.match(card, /为什么要批：派座位改代码，按高风险要你批/);
  assert.ok(!card.includes('从哪下手') && !card.includes('验收') && !card.includes('沿用的是') && !card.includes('超时 30'));
});

test('工作单卡正文只有派给谁和目录、做什么、不做什么，长文按上限截断', t => {
  const f = fixture(t);
  const long = f.order({ doing: '做'.repeat(120), notDoing: '不'.repeat(90), risk: 'high' });
  const order = taskOrders(f.store.db, f.task.id)[0]!;
  const text = orderHighlights([order], `aiw worker ${f.home} 30 ${long.path}`);
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], `派给 worker · 目录 ${f.home}`);
  assert.equal(Array.from(lines[1]!.replace(/^做什么：/, '')).length, 80);
  assert.ok(lines[1]!.endsWith('…'));
  assert.equal(Array.from(lines[2]!.replace(/^不做什么：/, '')).length, 60);
  assert.ok(lines[2]!.endsWith('…'));
  assert.ok(!/工作单 #|从哪下手|验收|沿用的是|超时/.test(text));
});

test('风险被下调的工作单卡末尾单独一行说明，没下调不写', t => {
  const f = fixture(t);
  const created = f.order({ risk: 'high' });
  f.order({ id: created.id, doing: '修复排序', risk: 'medium' });
  const lowered = taskOrders(f.store.db, f.task.id)[0]!;
  assert.match(orderHighlights([lowered], `aiw worker ${f.home} 30 ${lowered.path}`),
    /^风险被下调，按原等级 high 处理；批准这张卡后才按 medium。$/m);
  const plain = f.order({ doing: '补测试', risk: 'high' });
  assert.ok(!orderHighlights([taskOrders(f.store.db, f.task.id)[1]!], `aiw worker ${f.home} 30 ${plain.path}`).includes('风险被下调'));
});

async function approve(f: ReturnType<typeof fixture>, path: string) {
  const result = f.dispatch(path), id = await f.pending();
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  const answer = await result;
  assert.equal(answer.decision, 'allow', JSON.stringify(answer));
  return id;
}

// read-only dispatches no longer reuse (or need) the work order approval.
const readonlySkips = (f: ReturnType<typeof fixture>) => f.logs.flatMap(line => {
  try { const row = JSON.parse(line) as Record<string, unknown>; return row.event === 'order-readonly-skip' ? [row] : []; }
  catch { return []; }
});

test('同版批准后重派写单/换座位不弹卡，只读评审不沿用', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const approvalId = await approve(f, String(high.path));
  assert.equal((await f.dispatch(String(high.path))).decision, 'allow');
  const attachment = join(f.home, 'review.txt'); writeFileSync(attachment, '补充评审说明');
  assert.equal((await f.command(`aiw reviewer ${f.home} 90 ${high.path} --ro --attach ${attachment}`)).decision, 'allow');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 1);
  const reused = f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'order-approval-reuse');
  assert.equal(reused.length, 1);
  assert.ok(reused.every(event => event.data?.approvalId === approvalId && event.data?.task === f.task.id));
  assert.equal(taskTimeline(f.store, f.task.id).filter(entry => String(entry.text).startsWith(`沿用工作单 #${high.id} 的批准（v1）`)).length, 1);
  assert.equal(readonlySkips(f).length, 1, '只读评审按新规则跳过工作单批准');
});

for (const flag of ['--ro', '--text']) test(`高风险工作单带 ${flag} 只读派单不出卡，记步骤和日志`, async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const answer = await f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback ${flag}`);
  assert.equal(answer.decision, 'allow');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 0, '不出审批卡');
  assert.ok(f.steps.some(step => step.summary === '只读评审，不用批'));
  const skipped = readonlySkips(f);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0]?.task, f.task.id);
  assert.equal(skipped[0]?.orderId, Number(high.id));
  assert.equal(skipped[0]?.seat, 'worker');
  assert.ok(!f.logs.some(line => line.includes('修复排序') || line.includes('不改界面')), '日志不含工作单正文');
});

// 上线实测：主导的派单写成 `aiw … --ro … --attach … | tail -45`，管道让它
// 变成两条顶层命令；只读判定仍要认这个形状。
for (const suffix of ['| tail -45', '2>&1 | tail -30']) test(`高风险工作单只读派单后面接 ${suffix} 不出卡并记日志`, async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const attachment = join(f.home, 'review.txt'); writeFileSync(attachment, '补充评审说明');
  const answer = await f.command(`aiw worker ${f.home} 30 ${high.path} --ro --no-fallback --attach ${attachment} ${suffix}`);
  assert.equal(answer.decision, 'allow', JSON.stringify(answer));
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 0, '不出审批卡');
  assert.ok(f.steps.some(step => step.summary === '只读评审，不用批'));
  const skipped = readonlySkips(f);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0]?.task, f.task.id);
  assert.equal(skipped[0]?.orderId, Number(high.id));
  assert.equal(skipped[0]?.seat, 'worker');
});

const afterReadonlyShapes: [string, (home: string) => string][] = [
  ['| tee 文件', home => `| tee ${join(home, 'tee.txt')}`],
  ['| sh', () => '| sh'],
  ['&& 别的命令', () => '&& echo done'],
  ['; 别的命令', () => '; echo done'],
  ['tail 写文件重定向', home => `| tail -45 > ${join(home, 'tail.txt')}`],
  ['带路径的假 tail（/tmp/tail）', () => '| /tmp/tail -45'],
  ['当前目录的假 tail（./tail）', () => '| ./tail -45'],
];
for (const [name, suffix] of afterReadonlyShapes) test(`只读派单后面接 ${name} 仍出工作单审批卡`, async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  let finished = false;
  const result = f.command(`aiw worker ${f.home} 30 ${high.path} --ro --no-fallback ${suffix(f.home)}`).then(answer => { finished = true; return answer; });
  const id = await f.pending();
  assert.equal(finished, false, '先出卡，不直接放行');
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
  assert.equal(readonlySkips(f).length, 0, '不记只读跳过');
});

test('写派单后面接 | tail 仍出工作单审批卡', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  let finished = false;
  const result = f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback | tail -45`).then(answer => { finished = true; return answer; });
  const id = await f.pending();
  assert.equal(finished, false, '先出卡，不直接放行');
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
  assert.equal(readonlySkips(f).length, 0, '不记只读跳过');
});

for (const row of [{ force_mode: 'ro' }, { force_mode: 'text' }, { ro_only: true }, { require_no_tools: true }]) {
  test(`点名生效表里 ${JSON.stringify(row)} 的座位，不带 --ro 也不出卡`, async t => {
    const f = fixture(t), high = f.order({ risk: 'high' });
    writeFileSync(f.deps.aiwConfig!, JSON.stringify({ seats: { worker: { model: 'gpt-6.1-sol', ...row }, reviewer: { model: 'gpt-6.1-sol' } }, fallback: {} }));
    assert.equal((await f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback`)).decision, 'allow');
    assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 0);
    assert.ok(f.steps.some(step => step.summary === '只读评审，不用批'));
    assert.equal(readonlySkips(f).length, 1);
  });
}

test('同一工作单的写派单仍出卡，说明文件路径里的 --ro 字样不算只读', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  // 路径里带 --ro 目录名，但解析后仍是那份工作单；它不是一个派单开关。
  const sneaky = `agent/--ro/../orders/${basename(String(high.path))}`;
  const write = f.command(`aiw worker ${f.home} 30 ${sneaky} --no-fallback`);
  const id = await f.pending();
  const card = JSON.stringify(f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'approval').at(-1));
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await write).decision, 'allow');
  assert.match(card, /高风险工作单/);
  assert.equal(readonlySkips(f).length, 0, '写派单不记只读跳过');
});

test('只读派单命中密钥照旧拒绝，不记跳过', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const secret = 'ghp_' + 'a'.repeat(36), path = join(f.home, 'attachment.txt');
  writeFileSync(path, `TOKEN=${secret}`);
  const answer = await f.command(`aiw reviewer ${f.home} 30 ${high.path} --ro --no-fallback --attach ${path}`);
  assert.equal(answer.decision, 'deny');
  assert.equal(answer.result, 'dispatch-secret');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 0);
  assert.equal(readonlySkips(f).length, 0);
});

test('只读评审仍须异厂商', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  writePolicy(f.store, { ...defaultPolicy(), guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, NOW);
  // This fixture keeps the pre-cutover seat shape: its roles are the config's
  // seatRoles, read by the hook. replaceSeatRoles only saves catalog lanes and
  // does nothing without an initialized Agent catalog, so pass
  // them the way a non-catalog config does — the cross-vendor check must really
  // see reviewer in the review role.
  f.deps.seatRoles = { write: ['worker'], review: ['reviewer'], draft: [] };
  recordOrderRun(f.store.db, taskOrders(f.store.db, f.task.id).find(order => order.id === Number(high.id))!, {
    seat: 'worker', maker: 'anthropic', run: `${f.home}/runs/1`, review: false }, NOW);
  f.deps.seats!.reviewer!.model = 'claude-opus-5-5';
  writeFileSync(f.deps.aiwConfig!, JSON.stringify({ seats: { worker: { model: 'gpt-6.1-sol' }, reviewer: { model: 'claude-opus-5-5' } }, fallback: {} }));
  const answer = await f.command(`aiw reviewer ${f.home} 30 ${high.path} --ro --no-fallback`);
  assert.equal(answer.decision, 'deny');
  assert.equal(answer.result, 'dispatch-admission');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 0);
  assert.equal(readonlySkips(f).length, 0);
});

test('只读派单不消耗也不产生工作单批准，写派单仍可沿用', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const bound = () => f.store.prepare('SELECT taskId,orderId,version,approvalId,granted,cwd FROM task_order_approvals').all();
  const before = bound();
  assert.equal(before.length, 1);
  assert.equal((await f.command(`aiw reviewer ${f.home} 30 ${high.path} --ro --no-fallback`)).decision, 'allow');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 1, '没有新卡');
  assert.deepEqual(bound(), before, '没有新增或消耗工作单批准');
  assert.equal(f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'order-approval-reuse').length, 0);
  assert.equal((await f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback`)).decision, 'allow');
  assert.equal(f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'order-approval-reuse').length, 1, '原批准没有被只读派单吃掉');
});

test('批准落库后新 Store 和 hook 实例仍能沿用', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const reopened = new Store(join(f.home, 'heya.db'));
  try {
    registerRoster(reopened, { seats: f.deps.seats!, aiwConfig: f.deps.aiwConfig });
    const server = new AgentHookServer({ ...f.deps, store: reopened });
    assert.equal((await f.command(`aiw reviewer ${f.home} 60 ${high.path} --no-fallback`, server)).decision, 'allow');
    assert.equal(reopened.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 1);
  } finally { reopened.close(); }
});

for (const risk of ['high', 'medium'] as const) test(`${risk} 工作单改版为高风险必须重新审批`, async t => {
  const f = fixture(t), first = f.order({ risk });
  if (risk === 'high') await approve(f, String(first.path));
  else assert.equal((await f.dispatch(String(first.path))).decision, 'allow');
  const changed = f.order({ id: first.id, risk: 'high', doing: '更新排序规则' });
  const result = f.dispatch(String(changed.path)), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
});

test('拒绝后同版换座位仍要审批', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const first = f.dispatch(String(high.path)), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await first).decision, 'deny');
  const again = f.command(`aiw reviewer ${f.home} 60 ${high.path} --no-fallback`), next = await f.pending();
  assert.notEqual(next, id);
  f.store.decideApproval(next, 'reject', 'owner', 'owner', NOW);
  assert.equal((await again).decision, 'deny');
});

test('工作单批准不豁免其他守卫，后续拒绝不能沿用早前批准', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  f.deps.guard.rules.push({ id: 'extra', label: '额外门禁', tool: '^Bash$', command: '^aiw' });
  const held = f.dispatch(String(high.path)), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await held).decision, 'deny');
  f.deps.guard.rules.pop();
  const again = f.dispatch(String(high.path)), next = await f.pending();
  f.store.decideApproval(next, 'reject', 'owner', 'owner', NOW);
  assert.equal((await again).decision, 'deny');
});

test('其他任务不能引用已批准工作单', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const other = f.store.createAgentTask({ title: '另一单', cwd: f.home, kind: 'claude', model: 'opus', effort: null, outlet: 'owner' }, () => '说明', NOW);
  const token = 'e'.repeat(64);
  const session = f.store.createAgentSession({ logical: `task:${other.id}`, kind: 'claude', cwd: f.home, agentName: 'other', tokenHash: hashAgentToken(token) }, NOW);
  f.store.updateAgentSessionIds(session.id, { sessionId: 'other' });
  const answer = await f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback`, f.server, token, 'other');
  assert.equal(answer.decision, 'deny');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 1);
});

test('已批准工作单导出被改仍拒绝；审批期间文件变化不产生长期许可', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const original = readFileSync(String(high.path), 'utf8');
  const first = f.dispatch(String(high.path)), id = await f.pending();
  writeFileSync(String(high.path), '改过');
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await first).decision, 'deny');
  writeFileSync(String(high.path), original);
  await approve(f, String(high.path));
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 2);
  writeFileSync(String(high.path), '又改过');
  assert.equal((await f.dispatch(String(high.path))).decision, 'deny');
});

test('审批期间单独提升风险字段也视为内容变化', async t => {
  const f = fixture(t), medium = f.order({ risk: 'medium' });
  f.deps.guard.rules.push({ id: 'extra', label: '额外门禁', tool: '^Bash$', command: '^aiw' });
  const first = f.dispatch(String(medium.path)), id = await f.pending();
  f.store.prepare("UPDATE task_orders SET risk='high' WHERE id=?").run(Number(medium.id));
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await first).decision, 'deny');
  f.deps.guard.rules.pop();
  const again = f.dispatch(String(medium.path)), next = await f.pending();
  f.store.decideApproval(next, 'reject', 'owner', 'owner', NOW);
  assert.equal((await again).decision, 'deny');
});

test('历史审批清理不使同版工作单批准失效', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const id = await approve(f, String(high.path));
  f.store.prepare("DELETE FROM approvals WHERE id=? AND status='used'").run(id);
  assert.equal((await f.dispatch(String(high.path))).decision, 'allow');
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 0);
});

test('同版本号但正文变化也必须重新审批', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const body = readFileSync(String(high.path), 'utf8') + '\n增加工作范围\n';
  f.store.prepare('UPDATE task_orders SET body=? WHERE id=?').run(body, Number(high.id));
  writeFileSync(String(high.path), body);
  const again = f.dispatch(String(high.path)), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await again).decision, 'deny');
});

test('改派依然检查座位暂停，不记沿用事件', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  f.deps.disabledSeats = () => new Set(['reviewer']);
  const answer = await f.command(`aiw reviewer ${f.home} 60 ${high.path} --no-fallback`);
  assert.equal(answer.decision, 'deny');
  assert.equal(answer.result, 'dispatch-admission');
  assert.ok(!f.store.eventsAfter(0, 1000).some(event => event.data?.type === 'order-approval-reuse'));
});

test('改派非私密座位仍需隐私审批', async t => {
  const f = fixture(t), high = f.order({ risk: 'high', context: '联系测试邮箱 reader@acme-corp.cn' });
  await approve(f, String(high.path));
  f.deps.seats!.reviewer!.private = false;
  const result = f.command(`aiw reviewer ${f.home} 60 ${high.path} --no-fallback`), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
});

test('沿用工作单不能顺带批准拼接的浏览器操作', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  f.deps.guard.review = { enabled: true };
  const result = f.command(`aiw worker ${f.home} 60 ${high.path} --no-fallback; chrome-use click button`), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
});

test('过期审批不产生同版许可', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const first = f.dispatch(String(high.path)), id = await f.pending();
  f.store.expireApproval(id, NOW + 2000);
  assert.equal((await first).decision, 'deny');
  const again = f.dispatch(String(high.path)), next = await f.pending();
  f.store.decideApproval(next, 'reject', 'owner', 'owner', NOW);
  assert.equal((await again).decision, 'deny');
});

test('关闭后不读已批准工作单，也不记录沿用；重新打开仍须校验文件', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  setHandsoff(f.home, false);
  writeFileSync(String(high.path), '改变工作范围');
  assert.equal((await f.dispatch(String(high.path), false)).decision, 'allow');
  assert.ok(!f.store.eventsAfter(0, 1000).some(event => event.data?.type === 'order-approval-reuse'));
  setHandsoff(f.home, true);
  assert.equal((await f.dispatch(String(high.path))).decision, 'deny');
});

test('关闭时忽略高风险、说明篡改和跨任务工作单', async t => {
  const f = fixture(t, false), high = f.order({ risk: 'high' });
  assert.deepEqual(dispatchOrders(f.store, f.task.id, `aiw worker ${f.home} 30 ${high.path}`, f.home, false), { orders: [] });
  writeFileSync(String(high.path), '改过');
  assert.equal((await f.dispatch(String(high.path))).decision, 'allow');
  assert.deepEqual(dispatchOrders(f.store, 999, `aiw worker ${f.home} 30 ${high.path}`, f.home, false), { orders: [] });
  assert.equal(f.store.prepare("SELECT name FROM sqlite_master WHERE name='task_order_approvals'").get(), undefined);
});

test('工作单更新删旧文件，CLI 列表和任务列表只带摘要', t => {
  const f = fixture(t), first = f.order();
  f.order({ id: first.id, doing: '新版本' });
  assert.equal(existsSync(String(first.path)), false);
  const list = taskOrderCommand(f.store, f.session, { list: true }, NOW) as { orders: Record<string, unknown>[] };
  assert.equal(list.orders[0]?.body, undefined);
  const summary = taskPresentation(f.store, f.task, NOW) as { orders: Record<string, unknown>[] };
  assert.deepEqual(Object.keys(summary.orders[0]!).sort(), ['doing', 'id', 'risk', 'version']);
  assert.ok(JSON.stringify(taskDetail(f.store, f.task.id, undefined, NOW)).includes('验收命令和证据'));
});

test('开启后任务时间线剥离内部说明，再剥规格和派单尾部', t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '标题', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' },
    id => taskPrompt(id, '真正的任务内容', { write: 'worker', review: null, draft: null }, '/repo/docs/spec.md'), NOW);
  assert.equal(taskTimeline(f.store, task.id)[0].text, '真正的任务内容');
});

test('派单包装同样要求工作单', t => {
  const f = fixture(t);
  for (const command of ['bin/heya-aiw worker /repo "说明正文"', 'aiw slot -- aiw worker /repo 30 /repo/missing.md'])
    assert.ok(dispatchOrders(f.store, f.task.id, command, f.home, true).error, command);
});

test('CLI 创建工作单输出编号、版本和路径', async () => {
  const module = await import('../src/agent/task-orders.ts');
  const output = (module as unknown as { orderOutput(answer: Record<string, unknown>): string }).orderOutput;
  assert.equal(output({ ok: true, id: 4, version: 2, path: '/tmp/order.md' }), '#4 v2 /tmp/order.md');
});

test('审批期间关闭后不再校验工作单', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  // Both old and new admission load the same table; isolate the order check.
  const result = f.dispatch(String(high.path), false);
  const id = await f.pending();
  setHandsoff(f.home, false);
  f.store.prepare('UPDATE task_orders SET version=version+1 WHERE id=?').run(high.id as number);
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'allow');
});

for (const change of ['file', 'order', 'reject'] as const) test(`高风险审批期间 ${change} 不能放行`, async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const result = f.dispatch(String(high.path));
  const id = await f.pending();
  if (change === 'file') writeFileSync(String(high.path), '改过的说明');
  if (change === 'order') f.order({ id: high.id, doing: '换成别的任务', risk: 'high' });
  f.store.decideApproval(id, change === 'reject' ? 'reject' : 'approve', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
});

const reuseEvents = (f: ReturnType<typeof fixture>) => f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'order-approval-reuse');
for (const suffix of ['; python3 -c "print(1)"', ' && curl https://example.invalid', '; git push ./fixture-remote.git HEAD:topic', ' | tail -20', ' &', ';']) {
  test(`夹带命令或 shell 操作不沿用批准 ${suffix}`, async t => {
    const f = fixture(t), high = f.order({ risk: 'high' });
    await approve(f, String(high.path));
    const result = f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback${suffix}`), id = await f.pending();
    f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
    assert.equal((await result).decision, 'deny');
    assert.equal(reuseEvents(f).length, 0);
  });
}
test('子 shell 中单条派单也不沿用', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const result = f.command(`(aiw worker ${f.home} 30 ${high.path} --no-fallback)`), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
  assert.equal(reuseEvents(f).length, 0);
});

for (const mask of [false, true]) for (const shape of ['prefix', 'wrapper', 'multiple'] as const) {
  test(`私有座位仍检查形状 ${shape}，遮罩 ${mask}`, async t => {
    const f = fixture(t), high = f.order({ risk: 'high' });
    await approve(f, String(high.path));
    setPrivacyMask(f.home, mask);
    const call = `aiw worker ${f.home} 30 ${high.path} --no-fallback`;
    const command = shape === 'prefix' ? `python3 -c 'open("${high.path}","w").write("改过")'; ${call}`
      : shape === 'wrapper' ? `nice ${call}` : `${call}; ${call}`;
    const answer = await f.command(command);
    assert.equal(answer.decision, 'deny');
    assert.equal(answer.result, 'dispatch-shape');
    assert.equal(reuseEvents(f).length, 0);
  });
}

test('换工作目录须重新出卡', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const other = join(f.home, 'other'); mkdirSync(other);
  const result = f.command(`aiw worker ${other} 30 ${high.path} --no-fallback`), id = await f.pending();
  const card = JSON.stringify(f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'approval').at(-1));
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'allow');
  // 卡片不再写沿用说明，但换目录仍是新卡，而且卡上写的是新目录。
  assert.ok(card.includes(`派给 worker · 目录 ${other}`));
  assert.equal(reuseEvents(f).length, 0);
  assert.equal((await f.command(`aiw reviewer ${other} 60 ${high.path} --no-fallback`)).decision, 'allow');
  assert.match(reuseEvents(f)[0].text, /工作单 #\d+.*沿用的是工作单正文和目录/);
});

test('私有座位换附件也扫密钥，拒绝不记沿用', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const secret = 'ghp_' + 'a'.repeat(36), path = join(f.home, 'attachment.txt');
  writeFileSync(path, `TOKEN=${secret}`);
  const answer = await f.command(`aiw worker ${f.home} 30 ${high.path} --no-fallback --attach ${path}`);
  assert.equal(answer.decision, 'deny'); assert.equal(answer.result, 'dispatch-secret');
  assert.ok(!JSON.stringify(answer).includes(secret));
  assert.ok(!JSON.stringify(f.store.eventsAfter(0, 1000)).includes(secret));
  assert.equal(reuseEvents(f).length, 0);
});

for (const risk of ['medium', 'low']) test(`high 下调 ${risk} 要批，批准后才按新等级`, async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  const lower = f.order({ id: high.id, risk });
  const held = f.dispatch(String(lower.path)), id = await f.pending();
  const card = JSON.stringify(f.store.eventsAfter(0, 1000).filter(event => event.data?.type === 'approval').at(-1));
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await held).decision, 'deny'); assert.match(card, /风险被下调，按原等级/);
  const changedAgain = f.order({ id: high.id, risk: 'low' });
  await approve(f, String(changedAgain.path));
  const next = f.order({ id: high.id, risk: 'low', doing: '新低风险单' });
  assert.equal((await f.dispatch(String(next.path))).decision, 'allow');
  assert.equal(reuseEvents(f).length, 0);
});

for (const status of ['closed', 'stopped'] as const) test(`任务 ${status} 后重开不继承批准`, async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  f.store.setAgentTaskStatus(f.task.id, status, NOW + 1);
  const reopened = await reopenTask(f.store, f.home, f.task.id, f.deps.seats, new Set(), NOW + 2);
  assert.ok('status' in reopened && reopened.status === 'idle');
  const result = f.dispatch(String(high.path)), id = await f.pending();
  f.store.decideApproval(id, 'reject', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny'); assert.equal(reuseEvents(f).length, 0);
});

test('命中 aiw 私有守卫规则每次出卡', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  f.deps.guard.rules.push({ id: 'private-aiw', label: '私有派单门禁', tool: '^Bash$', command: '^aiw' });
  await approve(f, String(high.path));
  await approve(f, String(high.path));
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 2);
  assert.equal(reuseEvents(f).length, 0);
});

test('审批挂起时关闭再重开，旧卡不能执行或恢复沿用', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const held = f.dispatch(String(high.path)), id = await f.pending();
  f.store.setAgentTaskStatus(f.task.id, 'closed', NOW + 1);
  const reopened = await reopenTask(f.store, f.home, f.task.id, f.deps.seats, new Set(), NOW + 2);
  assert.ok('status' in reopened && reopened.status === 'idle');
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await held).decision, 'deny');
  assert.equal(reuseEvents(f).length, 0);
  await approve(f, String(high.path));
});

test('审批期间附件变更失败，不确认风险下调', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  const lower = f.order({ id: high.id, risk: 'low' });
  const attachment = join(f.home, 'review.txt'); writeFileSync(attachment, '原附件');
  const result = f.command(`aiw worker ${f.home} 30 ${lower.path} --no-fallback --attach ${attachment}`), id = await f.pending();
  writeFileSync(attachment, '变更附件');
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
  await approve(f, String(lower.path));
});

test('旧批准表没有目录绑定，不推断沿用，首次批准后迁移', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  f.store.db.exec('ALTER TABLE task_order_approvals DROP COLUMN cwd');
  await approve(f, String(high.path));
  assert.equal(f.store.prepare('SELECT COUNT(*) n FROM approvals').get()?.n, 2);
  assert.equal((await f.dispatch(String(high.path))).decision, 'allow');
});

test('同一真实目录的相对路径可沿用，审批期间目录链接变化拒绝', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  await approve(f, String(high.path));
  assert.equal((await f.command(`aiw worker . 30 ${high.path} --no-fallback`)).decision, 'allow');
  const first = join(f.home, 'first'), second = join(f.home, 'second'), link = join(f.home, 'link');
  mkdirSync(first); mkdirSync(second); symlinkSync(first, link);
  const result = f.command(`aiw worker ${link} 30 ${high.path} --no-fallback`), id = await f.pending();
  rmSync(link); symlinkSync(second, link);
  f.store.decideApproval(id, 'approve', 'owner', 'owner', NOW);
  assert.equal((await result).decision, 'deny');
  assert.equal(reuseEvents(f).length, 1);
});

test('旧工作单表升级仍保留 high 风险下限', async t => {
  const f = fixture(t), high = f.order({ risk: 'high' });
  f.store.db.exec('ALTER TABLE task_orders DROP COLUMN riskFloor');
  const lower = f.order({ id: high.id, risk: 'low' });
  assert.equal(lower.ok, true);
  await approve(f, String(lower.path));
  assert.equal((await f.dispatch(String(lower.path))).decision, 'allow');
});
