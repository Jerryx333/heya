import { setAutopilotDefault } from '../src/agent/autopilot-default.ts';
import { startTask, type TaskStartDeps } from '../src/agent/tasks.ts';
import { reviewMarkerDir, scanAutopilotReviews, startAutopilotReviewCapture } from '../src/agent/autopilot-dispatch.ts';
import { pendingReviewCaptures, reviewSnapshot } from '../src/store/autopilot-dispatch.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { startAutopilotReporter } from '../src/channels/app/autopilot-routes.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { appCodeHash } from '../src/store/index.ts';
import { effectiveStoredDestination, taskDestinationRound } from '../src/store/task-destinations.ts';
import { call, deviceKey, signedHeaders, stream } from './app-helpers.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { appendFileSync, existsSync, lstatSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AgentHookServer, TASK_CLOSE_FROM_TASK, type AgentHookServerDeps } from '../src/agent/hook-server.ts';
import { repositoryId } from '../src/merge/identity.ts';
import { createVerifiedRepositoryCommand, gitPushNeedsApproval, type RepositoryRead } from '../src/agent/repository-guard.ts';
import { lang, setLang } from '../src/l10n/index.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import type { Provenance } from '../src/agent/provenance.ts';
import { taskStartArgs } from '../src/agent/task-start-args.ts';
import { createReviewModel } from '../src/core/review.ts';
import { autopilotGrant, type GrantInput } from '../src/agent/autopilot-policy.ts';
import { acceptanceFacts, judgeAcceptance, type AcceptanceFacts } from '../src/agent/autopilot-accept.ts';
import { taskColumn, type TaskFacts } from '../src/channels/app/task-columns.ts';
import { AutopilotReporter, type DailyReport } from '../src/channels/app/autopilot-report.ts';
import { Store } from '../src/store/index.ts';
import { autopilotEvents, autopilotGrants, autopilotOn, currentAutopilotVerdict, recordGrant, saveVerdict, setAutopilot } from '../src/store/autopilot.ts';
import { markTaskPlan, setTaskPlan } from '../src/store/task-plans.ts';
import { saveOrder } from '../src/store/task-orders.ts';
import { recordOrderRun, recordOrderResult } from '../src/store/task-order-runs.ts';
import { rememberSecret } from '../src/security/redact.ts';

const NOW = Date.parse('2026-11-27T12:00:00+07:00');
const SCHEDULE = 'heya schedule add --title 检查 --daily 08:00 看进度';
const ADD = { action: 'add', title: '检查', daily: '08:00', prompt: '看进度' };
function fixture(t: TestContext, options: Partial<AgentHookServerDeps> = {}) {
  const home = mkdtempSync('/tmp/heya-autopilot-'), store = new Store(join(home, 'heya.db'));
  let now = NOW, serial = 0;
  const aiwState = join(home, 'aiw'), aiwConfig = join(home, 'seats.json'), aiwPublicConfig = join(home, 'public.json');
  mkdirSync(join(aiwState, 'runs'), { recursive: true });
  writeFileSync(aiwConfig, JSON.stringify({ seats: {
    writer: { kind: 'cli', model: 'claude-sonnet' },
    reviewer: { kind: 'cli', model: 'gpt-test' },
    samevendor: { kind: 'cli', model: 'gpt-test' },
  }, fallback: {} }));
  writeFileSync(aiwPublicConfig, '{"seats":{},"fallback":{}}');
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const seatDefaults = { label: '测试座位', private: true, cost: 'free', canMain: false, canLead: false } as const;
  const server = new AgentHookServer({ store, now: () => now, ownerUserId: 'owner', destination: () => 'owner', log() {},
    aiwState, aiwConfig, aiwPublicConfig, seats: {
      writer: { ...seatDefaults, adapter: 'claude', model: 'claude-sonnet' }, reviewer: { ...seatDefaults, adapter: 'codex', model: 'gpt-test' },
      samevendor: { ...seatDefaults, adapter: 'codex', model: 'gpt-test' },
    }, seatRoles: { write: ['writer', 'samevendor'], review: ['reviewer'], draft: [] },
    guard: buildGuard({}, [
      { id: 'feishu-send', tool: '^Bash$', command: '^lark-cli.*\\+messages-send', label: '发送' },
      { id: 'pay', tool: '^Bash$', command: '^chrome-use click.*付款', label: '付款' },
    ], 60_000, { review: true, seats: true }), pollMs: 1, tasks: { defaultCwd: home, kinds: ['claude'], heyaHome: home, poke() {} }, ...options });
  function session(logical: string, kind: 'claude' | 'codex' = 'claude') {
    const token = generateAgentToken();
    const row = store.createAgentSession({ logical, kind, agentName: `heya-auto-${++serial}`, cwd: home, tokenHash: hashAgentToken(token) }, now);
    store.setAgentSessionStatus(row.id, 'active', now);
    const sid = `s-${serial}`;
    store.updateAgentSessionIds(row.id, { sessionId: sid });
    const rpc = (op: string, payload: Record<string, unknown>) => server.handle({ v: 1, op, token, payload }, new AbortController().signal);
    const bash = (command: string, call = `u-${++serial}`) => rpc('pretool', { session_id: sid, tool_name: 'Bash', tool_use_id: call,
      tool_input: { command }, cwd: home });
    const request = (content: string, provenance: Provenance, batchId?: string) => {
      const requestId = `request-${++serial}`;
      store.enqueueAgentRequest({ requestId, logical, destination: 'owner', replyTo: 'owner', content, origin: provenance.kind === 'owner' ? 'owner' : 'heya', provenance }, now);
      store.prepare("UPDATE agent_requests SET status='sent',batchId=?,sessionRow=? WHERE requestId=?").run(batchId ?? requestId, row.id, requestId);
      return requestId;
    };
    const owner = (content: string) => request(content, { kind: 'owner' });
    return { rpc, bash, owner, request, sid, token };
  }
  const makeTask = (enabled = false, parent?: number, locked = false, kind: 'claude' | 'codex' = 'claude') => {
    const task = store.createAgentTask({ title: '检查', cwd: home, kind, model: null, effort: null, outlet: 'owner', parent,
      ...(locked ? { lock: { makers: ['anthropic'] } } : {}) }, () => '检查', now);
    if (enabled) setAutopilot(store.db, task.id, true, 'owner', now);
    return { id: task.id, ...session(`task:${task.id}`, kind) };
  };
  async function card<T>(pending: Promise<T>, response: 'approve' | 'reject' = 'reject') {
    const query = store.prepare("SELECT id FROM approvals WHERE status='pending' ORDER BY rowid DESC LIMIT 1");
    let approval = query.get();
    for (let i = 0; !approval && i < 400; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      approval = query.get();
    }
    assert.ok(approval, '必须真的建审批卡');
    assert.ok(store.decideApproval(String(approval.id), response, 'owner', 'owner', now));
    return await pending;
  }
  return { store, home, aiwState, session, makeTask, card, server, now: (at: number) => { now = at; } };
}

test('自动驾驶 1/5 · 默认弹卡，签核开启后登记放行，关闭立即恢复，子任务不继承', { timeout: 8000 }, async t => {
  const f = fixture(t), ordinary = f.makeTask(); ordinary.owner('请检查');
  const blocked = await f.card(ordinary.bash(SCHEDULE));
  assert.equal(blocked.decision, 'deny');
  const main = f.session('main');
  const original = lang();
  t.after(() => setLang(original));
  const rule = buildGuard({}, [], 60_000).rules.find(rule => rule.id === 'autopilot-on')!;
  setLang('en');
  assert.equal(rule.label, 'Enable Task Autopilot');
  assert.match(rule.why!, /automatic acceptance/);
  setLang('zh-Hans');
  assert.equal(rule.label, '开启任务自动驾驶');
  main.owner('请开一个任务');
  const command = 'heya task start --autopilot --title 检查 检查工作';
  const payload = taskStartArgs(command.split(' ').slice(3), f.home)!;
  assert.equal((await main.rpc('task', payload)).ok, false);
  assert.equal((await f.card(main.bash(command), 'approve')).decision, 'allow');
  const opened = await main.rpc('task', payload);
  assert.equal(opened.ok, true);
  assert.equal(autopilotOn(f.store.db, Number(opened.id)), true);

  setAutopilot(f.store.db, ordinary.id, true, 'owner', NOW + 1);
  assert.equal((await ordinary.bash(SCHEDULE, 'schedule-on')).via, 'autopilot');
  assert.equal((await ordinary.rpc('schedule', ADD)).ok, true);
  assert.equal((await ordinary.rpc('schedule', ADD)).ok, false);
  assert.equal((await ordinary.bash(SCHEDULE, 'schedule-on')).via, 'autopilot');
  assert.equal(autopilotGrants(f.store.db, ordinary.id).length, 1);
  assert.equal((await ordinary.rpc('task', payload)).ok, false);
  assert.equal((await ordinary.bash(command)).decision, 'deny');
  const child = await ordinary.rpc('task', { action: 'start', title: '子任务', prompt: '查一下' });
  assert.equal(child.ok, true);
  assert.equal(autopilotOn(f.store.db, Number(child.id)), false);
  assert.equal((await ordinary.rpc('task', { action: 'autopilot', mode: 'off', reason: '先停' })).enabled, false);
  assert.equal((await f.card(ordinary.bash(SCHEDULE))).decision, 'deny');
  assert.equal(autopilotEvents(f.store.db, ordinary.id).length, 2);
});

test('总开关开启时，主会话按老板口语派任务会自动开启，显式参数仍需许可', async t => {
  const f = fixture(t), main = f.session('main'), parent = f.makeTask();
  setAutopilotDefault(f.home, true);
  const command = 'heya task start --title 检查 检查工作';
  const payload = taskStartArgs(command.split(' ').slice(3), f.home)!;
  const run = async (session: typeof main, expected: boolean) => {
    const started = await session.rpc('task', payload);
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(autopilotOn(f.store.db, Number(started.id)), expected);
  };
  await run(main, false);
  const owner = main.owner('帮我开个任务看看进度');
  await run(main, true);
  const explicit = command.replace('task start', 'task start --autopilot');
  assert.equal((await main.rpc('task', { ...payload, autopilot: true })).error, 'needs-approval');
  assert.equal((await f.card(main.bash(explicit))).decision, 'deny');

  const schedule = main.request('定时检查进度', { kind: 'schedule', job: 'check' }, owner);
  await run(main, false);
  f.store.transitionAgentRequests([owner, schedule], 'answered', undefined, NOW);
  const system = main.request('任务回报', { kind: 'task', task: parent.id, event: 'report' });
  await run(main, false);
  f.store.transitionAgentRequests([system], 'answered', undefined, NOW);
  const handoff = main.request('交接检查', { kind: 'handoff' });
  await run(main, false);
  f.store.transitionAgentRequests([handoff], 'answered', undefined, NOW);
  const clicked = main.owner(command);
  f.store.addHandoff(clicked, parent.id, command, NOW);
  await run(main, false);
  f.store.transitionAgentRequests([clicked], 'answered', undefined, NOW);

  parent.owner('帮我开个子任务');
  await run(parent, false);
  setAutopilotDefault(f.home, false);
  main.owner('再开个任务复查');
  await run(main, false);
});

test('总开关开启时，定时、系统、远端和锁定任务仍保持关闭', async t => {
  const f = fixture(t);
  setAutopilotDefault(f.home, true);
  const deps: TaskStartDeps = { store: f.store, defaultCwd: f.home, kinds: ['claude'], destination: () => 'owner', now: () => NOW, poke() {} };
  const owner = { ...deps, byOwner: true, via: 'app' } as const;
  const task = { title: '检查', prompt: '检查工作', dirFree: 'ro' };
  for (const [name, payload, options] of [
    ['schedule', task, deps],
    ['system', task, { ...deps, via: 'app' }],
    ['remote', { ...task, machine: 'peer:test' }, { ...owner, pin: () => ({ name: 'Test Mac' }) }],
    ['locked', { ...task, seat: 'lead', lock: { makers: ['anthropic'] } }, { ...owner, seats: {
      lead: { label: 'Lead', adapter: 'claude', maker: 'anthropic', model: 'claude-sonnet', private: true, canMain: false, canLead: true, cost: 'free' },
    } }],
  ] satisfies [string, Record<string, unknown>, TaskStartDeps][]) {
    const started = await startTask(payload, options);
    assert.ok('id' in started, `${name}: ${JSON.stringify(started)}`);
    assert.equal(autopilotOn(f.store.db, started.id), false, name);
  }
});

test('自动驾驶 2 · 合入、发布、外发、付款、密码库、sudo、强推仍弹卡，后台关单硬拒绝', { timeout: 8000 }, async t => {
  let serviceRepository: string;
  const f = fixture(t, { mergeRepository: async () => serviceRepository, feishuSend: async () => assert.fail('外发不得进入原放行捷径') });
  const task = f.makeTask(true); task.owner('开始');
  const git = (...args: string[]) => assert.equal(spawnSync('git', args, { cwd: f.home }).status, 0);
  git('init', '-b', 'main');
  git('init', '--bare', '-b', 'main', 'remote.git');
  git('remote', 'add', 'origin', 'remote.git');
  git('init', '--bare', '-b', 'trunk', 'other.git');
  git('remote', 'add', 'other', 'other.git');
  serviceRepository = repositoryId(realpathSync(join(f.home, 'remote.git')));
  assert.equal((await task.rpc('pretool', { session_id: task.sid, tool_name: 'Bash', tool_use_id: 'wrapped-merge',
    cwd: f.home, unjudged: true, tool_input: { command: 'env heya merge' } })).decision, 'allow');
  for (const command of [
    'gh pr merge 2 -R owner/private --squash',
    'gh api repos/owner/private/pulls/2/merge -X PUT',
    'git -C . push origin HEAD:refs/heads/master',
    'git push origin HEAD:trunk',
    'git push other --all',
    'npm publish',
    'lark-cli im +messages-send --as user',
    'chrome-use click 付款',
    'security find-generic-password -w -s test',
    'sudo ls',
  ]) {
    const result = await f.card(task.bash(command));
    assert.equal(result.decision, 'deny', command);
  }
  for (const command of ['git push origin --delete main', 'git push origin main', 'git push origin HEAD:main', 'git push --force origin main', 'git push origin --all', 'git push origin HEAD:heads/main'])
    assert.match(String((await task.bash(command)).reason ?? ''), /改用 heya merge/);
  assert.equal((await f.card(task.bash('HEYA_LESSON_OK=merge-queue git push origin HEAD:main'))).decision, 'deny');
  const read = async (program: string, args: string[]) => {
    if (program === 'git') return 'https://github.com/test/repo.git';
    if (args.at(-1) === 'repos/test/repo') return JSON.stringify({ default_branch: 'default-custom' });
    const branch = args.at(-1)!.split('/').at(-1);
    return JSON.stringify({ name: branch, protected: branch === 'stable' });
  };
  for (const [ref, needsCard] of [['HEAD:default-custom', true], ['HEAD:heads/default-custom', true], ['HEAD:refs/heads/stable', true], ['HEAD:topic', false]] as const)
    assert.equal(await gitPushNeedsApproval(['git', 'push', 'origin', ref], f.home, true, read), needsCard);
  const close = await task.bash(`heya task close ${task.id} 完成`);
  assert.equal(close.reason, TASK_CLOSE_FROM_TASK);
  assert.equal(autopilotGrants(f.store.db, task.id).length, 0);
});

test('自动驾驶 2 · 伪造 aiw 运行目录和追加账本走硬名单审批', { timeout: 8000 }, async t => {
  const f = fixture(t), task = f.makeTask(true), ordinary = f.makeTask();
  task.owner('开始');
  const forged = join(f.aiwState, 'runs', 'forged');
  const ledger = join(f.aiwState, 'seat-ledger.jsonl'), alias = join(f.home, 'run-alias');
  symlinkSync(join(f.aiwState, 'runs'), alias);
  const call = (tool_name: string, tool_input: Record<string, unknown>) => ({ tool_name, tool_input, cwd: f.home });
  const inputs = [
    call('Bash', { command: `mkdir -p ${forged} && printf prompt > ${forged}/task.txt && printf row >> ${ledger}` }),
    call('Bash', { command: `printf row | tee -a ${ledger}` }),
    call('Bash', { command: `node -e "require('node:fs').appendFileSync('${ledger}', 'row')"` }),
    call('Bash', { command: `touch ${forged}/task.txt` }),
    call('Write', { file_path: join(forged, 'task.txt') }),
    call('Edit', { file_path: ledger }),
    call('Write', { file_path: join(alias, 'forged', 'task.txt') }),
    call('Bash', { command: 'touch aiw/runs/forged/task.txt' }),
  ];
  for (const [index, input] of inputs.entries()) {
    assert.equal((await task.rpc('progress', { session_id: task.sid, round_call: input })).autopilotAiwWrite, true);
    assert.equal((await ordinary.rpc('progress', { session_id: ordinary.sid, round_call: input })).autopilotAiwWrite, undefined);
    assert.equal((await f.card(task.rpc('pretool', { ...input, session_id: task.sid, tool_use_id: `aiw-write-${index}`, unjudged: true }))).decision, 'deny');
  }
  for (const command of [`cat ${ledger}`, `aiw rate ${forged} ok`])
    assert.equal((await task.rpc('progress', { session_id: task.sid, round_call: call('Bash', { command }) })).autopilotAiwWrite, undefined);
  assert.equal(autopilotGrants(f.store.db, task.id).length, 0);
});

test('自动驾驶 2 · 新分支推送核对保护规则，目标不明的推送弹卡', { timeout: 8000 }, async t => {
  const f = fixture(t), task = f.makeTask(true);
  task.owner('开始');
  for (const command of ['git push', 'git push origin'])
    assert.equal((await f.card(task.bash(command))).decision, 'deny');
  const needsCard = (branch: string, rules: unknown[], patterns: string[], status = 404) =>
    gitPushNeedsApproval(['git', 'push', 'origin', `HEAD:refs/heads/${branch}`], f.home, true, async (program, args) => {
      if (program === 'git') return 'https://github.com/test/repo.git';
      if (args.includes('graphql')) return JSON.stringify({ data: { repository: { branchProtectionRules: {
        nodes: patterns.map(pattern => ({ pattern })), pageInfo: { hasNextPage: false },
      } } } });
      if (args.at(-1) === 'repos/test/repo') return '{"default_branch":"default-custom"}';
      if (args.at(-1)?.includes('/rules/branches/')) return JSON.stringify(rules);
      throw Object.assign(new Error('gh failed'), { stderr: `gh: error (HTTP ${status})` });
    });
  assert.equal(await needsCard('feature/new', [], ['stable/*']), false);
  assert.equal(await needsCard('stable/new', [], ['stable/*']), true);
  assert.equal(await needsCard('feature/new', [{ type: 'creation' }], []), true);
  assert.equal(await needsCard('default-custom', [], []), true);
  assert.equal(await needsCard('main', [], []), true);
  assert.equal(await needsCard('feature/new', [], [], 403), true);
});

test('自动驾驶 2 · 私库新分支推送自动放行并记流水', { timeout: 8000 }, async t => {
  const readRepository: RepositoryRead = async (program, args) => {
    const query = [program, ...args].join(' ');
    if (query.startsWith('git config --get ')) throw Object.assign(new Error('Missing config key'), { code: 1 });
    switch (query) {
      case 'git symbolic-ref --short HEAD': return 'topic';
      case 'git remote': return 'origin';
      case 'git remote get-url --push --all origin': return 'https://github.com/test/repo.git';
      case 'gh api --hostname github.com user': return '{"login":"test"}';
      case 'gh api --hostname github.com repos/test/repo':
        return '{"default_branch":"main","private":true,"fork":false,"full_name":"test/repo","owner":{"type":"User","login":"test"}}';
      case 'gh api --hostname github.com repos/test/repo/branches/topic':
        throw Object.assign(new Error('Missing branch'), { stderr: 'gh: Branch not found (HTTP 404)' });
      case 'gh api --hostname github.com repos/test/repo/rules/branches/topic': return '[]';
      case 'gh api --hostname github.com graphql --input -':
        return '{"data":{"repository":{"branchProtectionRules":{"nodes":[],"pageInfo":{"hasNextPage":false}}}}}';
      default: assert.fail(`Unexpected repository query: ${query}`);
    }
  };
  const f = fixture(t, { githubLogin: 'test', readRepository, verifyRepositoryCommand: createVerifiedRepositoryCommand(readRepository) });
  const task = f.makeTask(true);
  task.owner('开始');
  const result = await task.bash('git push origin HEAD:refs/heads/topic');
  assert.equal(result.via, 'autopilot');
  assert.equal(autopilotGrants(f.store.db, task.id)[0]?.kind, 'repository-write-private');
});

function postToolUse(home: string, token: string, payload: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const hook = spawn('bin/heya-hook', ['PostToolUse'], { env: {
      ...process.env, HEYA_NODE: process.execPath, HEYA_HOME: home, HEYA_AGENT_TOKEN: token,
    }, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    hook.stderr.on('data', chunk => { stderr += chunk; });
    hook.on('error', reject);
    hook.on('close', code => code === 0 ? resolve() : reject(new Error(`hook exit ${code}: ${stderr}`)));
    hook.stdin.end(JSON.stringify(payload));
  });
}

test('自动驾驶 3 · end 验收异常记录失败且保留任务去向', async t => {
  const f = fixture(t), task = f.makeTask(true);
  task.owner('开始');
  f.store.db.exec('DROP TABLE IF EXISTS autopilot_dispatches; CREATE TABLE autopilot_dispatches (broken INTEGER)');
  const log = t.mock.method(console, 'error', () => {});
  assert.equal((await task.rpc('task', { action: 'end', destination: 'done', note: '已回报' })).ok, true);
  assert.equal(effectiveStoredDestination(f.store.db, task.id, false)?.note, '已回报');
  assert.equal(currentAutopilotVerdict(f.store.db, task.id)?.passed, 0);
  assert.equal(currentAutopilotVerdict(f.store.db, task.id)?.missing, '["acceptance-error"]');
  assert.match(String(log.mock.calls[0]?.arguments[0]), /end acceptance failed/);
});

test('自动驾驶 2 · 锁定、隐私命中、高风险、复合命令和模型拒绝均不生成放行', { timeout: 8000 }, async t => {
  const model = createReviewModel({ provider: 'faux', tokensPerSecond: 0, responses: ['{"risk":"medium","decision":"deny","reason":"可能写入"}'] });
  const f = fixture(t, { review: { model, timeoutMs: 1000 } });
  const task = f.makeTask(true); task.owner('开始');
  const rejected = await f.card(task.bash('chrome-use click @e1'));
  assert.equal(rejected.decision, 'deny');
  const locked = f.makeTask(true, undefined, true); locked.owner('开始');
  const result = await locked.bash(SCHEDULE);
  assert.equal(result.decision, 'deny');
  const safe: GrantInput = { rules: ['schedule-add'], acts: [], personal: false, locked: false, highOrders: 0, review: false, reviewFailed: false, privateRepo: false, compound: false };
  assert.equal(autopilotGrant(safe).grant, true);
  for (const options of [{ personal: true }, { locked: true }, { highOrders: 1 }, { reviewFailed: true }, { compound: true }, { rules: ['schedule-add', 'custom'] }]) {
    assert.equal(autopilotGrant({ ...safe, ...options }).grant, false);
  }
  assert.equal(autopilotGrants(f.store.db, task.id).length, 0);
  assert.equal(autopilotGrants(f.store.db, locked.id).length, 0);
});

test('自动驾驶 3 · 每一项缺失都阻止验收，失败进等候且审批卡优先', () => {
  const accepted: AcceptanceFacts = { round: 1, steps: [{ n: 1, state: 'done', proof: 'check' }], codeChanged: true,
    evidencePage: '/tmp/证据/index.html', review: { passed: true, reviewerVendor: 'openai', executorVendors: ['anthropic'], afterLastWrite: true } };
  assert.deepEqual(judgeAcceptance(accepted), { passed: true });
  const check = (changes: Partial<AcceptanceFacts>, missing: string) =>
    assert.deepEqual(judgeAcceptance({ ...accepted, ...changes }), { passed: false, missing: [missing] });
  check({ steps: [] }, 'no-plan');
  check({ steps: [{ n: 1, state: 'open' }] }, 'open-step:1');
  check({ steps: [{ n: 1, state: 'done', proof: 'unverified' }] }, 'unverified-step:1');
  check({ evidencePage: undefined }, 'evidence');
  check({ review: { ...accepted.review, passed: false } }, 'no-review');
  check({ review: { ...accepted.review, executorVendors: ['anthropic', 'openai'] } }, 'review-not-independent');
  check({ review: { ...accepted.review, reviewerVendor: undefined } }, 'review-not-independent');
  check({ review: { ...accepted.review, afterLastWrite: false } }, 'review-stale');
  const columns: TaskFacts = { status: 'idle', card: false, reportAt: NOW, ownerSpokeSince: false, asks: false, does: false, incomplete: false,
    work: [], dirWait: false, scheduled: false, lastActivity: NOW, halfwayAsked: false, destination: 'done', executing: false, undelivered: false, legacy: false, now: NOW };
  assert.deepEqual(taskColumn(columns), { column: 'done', reason: 'done' });
  assert.deepEqual(taskColumn({ ...columns, autopilot: { current: true, verdict: { passed: true } } }), { column: 'done', reason: 'accepted' });
  const waiting: TaskFacts = { ...columns, autopilot: { current: true, verdict: { passed: false, missing: ['evidence'] } } };
  assert.deepEqual(taskColumn(waiting), { column: 'waiting', reason: 'autopilot-held' });
  assert.deepEqual(taskColumn({ ...columns, autopilot: { current: true }, lastEvent: 'error' }), { column: 'waiting', reason: 'autopilot-held' });
  const asking: TaskFacts = { ...columns, autopilot: { current: true }, destination: 'ask' };
  assert.deepEqual(taskColumn(asking), { column: 'you', reason: 'decide' });
  assert.deepEqual(taskColumn({ ...asking, destination: 'do' }), { column: 'you', reason: 'do' });
  assert.deepEqual(taskColumn({ ...asking, ownerSpokeSince: true }), { column: 'waiting', reason: 'autopilot-held' });
  assert.deepEqual(taskColumn({ ...asking, executing: true }), { column: 'running', reason: 'running' });
  assert.deepEqual(taskColumn({ ...waiting, card: true }), { column: 'you', reason: 'card' });
});

test('自动驾驶 3 · PostToolUse 快照校验评审回执、覆盖每张写单，回报验收失败仍入库', { timeout: 8000 }, async t => {
  const f = fixture(t), db = f.store.db;
  const base = Date.now() - 60_000;
  f.now(base);
  const task = f.makeTask(true), request = task.owner('开始');
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=? AND status='queued'").run(`task:${task.id}`);
  setTaskPlan(db, task.id, ['跑检查'], base + 1);
  markTaskPlan(db, task.id, [1], true, base + 2, 'done', { kind: 'check', command: 'check', output: 'ok' });
  const cwd = join(realpathSync(f.home), '产物'), evidence = join(f.home, '证据');
  mkdirSync(cwd);
  mkdirSync(evidence);
  writeFileSync(join(cwd, 'code.txt'), '修改');
  const page = join(evidence, 'index.html'), text = `成果：${page}`;
  writeFileSync(page, '');
  const order = (name: string) => saveOrder(db, task.id,
    { doing: name, notDoing: '上线', context: '本地', acceptance: '检查', risk: 'low' }, undefined, base + 3, (id, version) => {
      const body = `# 工作单 ${id} · 任务 #${task.id} · v${version}\n\n${name}\n`;
      const path = join(f.home, `task-${task.id}-order-${id}-v${version}-abcd.md`);
      writeFileSync(path, body);
      return { path, body };
    });
  const first = order('检查甲'), second = order('检查乙');
  let callSerial = 0;
  const dispatch = async (item: typeof first, seat: string, at: number, review = false) => {
    f.now(at);
    const command = `aiw ${seat} '${cwd}' 30 '${item.path}' --no-fallback${review ? ' --ro' : ''}`;
    const call = `dispatch-${++callSerial}`;
    const result = await task.bash(command, call);
    assert.equal(result.decision, 'allow', JSON.stringify(result));
    const post = (output: string[], tool_use_id = call) => task.rpc('posttool', {
      session_id: task.sid, tool_use_id, tool_name: 'Bash', command, output,
    });
    return Object.assign(post, { command, call });
  };
  const full = (path: string) => [`[ai-worker] 全文：${path}/output.md`];
  const register = (item: typeof first, run: string, seat = 'reviewer') =>
    task.rpc('task', { action: 'order', id: item.id, registerRun: true, run, seat, review: true, dir: '/tmp' });
  let serial = 0;
  const run = (item: typeof first, extra: Record<string, unknown> = {}) => {
    const path = join(realpathSync(f.aiwState), 'runs', `run-${++serial}`);
    mkdirSync(path);
    writeFileSync(join(path, 'task.txt'), `今天是 2026-11-27（WIB +0700，本机时区）。测试\n\n${item.body}`);
    const realAt = lstatSync(path).birthtimeMs;
    const ts = new Date(realAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    appendFileSync(join(f.aiwState, 'seat-ledger.jsonl'), JSON.stringify({ ts, run_dir: path, seat: 'reviewer', actual: 'reviewer',
      model: 'gpt-test', ro: true, rc: 0, kind: 'ok', declared: 'success', ...extra }) + '\n');
    f.now(Math.ceil(realAt) + 10);
    return { path, realAt };
  };
  await dispatch(first, 'writer', base + 4);
  await dispatch(first, 'writer', base + 5, true); // 只读调查，本身不是评审
  const unrelated = run(first, { seat: 'writer', actual: 'writer' });
  assert.equal((await register(first, unrelated.path, 'writer')).error, 'review-unverified');
  const earlyReview = run(first);
  assert.equal((await register(first, unrelated.path)).error, 'review-unverified');
  assert.deepEqual(judgeAcceptance(acceptanceFacts(db, task.id, text)), { passed: false, missing: ['review-unverified', 'evidence'] });
  const early = await dispatch(first, 'reviewer', Math.ceil(earlyReview.realAt) + 1, true);
  await early(full(earlyReview.path));
  assert.equal((await register(first, earlyReview.path)).error, 'review-unverified', '派单前已创建的运行');
  const missing = await dispatch(first, 'reviewer', base + 6, true);
  const forged = run(first);
  await missing(['评审工具输出没有运行目录']);
  assert.equal((await register(first, forged.path)).error, 'review-unverified', '合法文件没有快照');
  await missing(full(forged.path));
  assert.equal((await register(first, forged.path)).error, 'review-unverified', '缺失输出的调用重放不能补绑');

  const badSeat = await dispatch(first, 'reviewer', base + 7, true);
  const mismatch = run(first, { actual: 'writer' });
  await badSeat(full(mismatch.path));
  assert.equal((await register(first, mismatch.path)).error, 'review-unverified');
  const failure = await dispatch(first, 'reviewer', base + 8, true);
  const failedReview = run(first, { declared: 'failure' });
  await failure(full(failedReview.path));
  assert.equal((await register(first, failedReview.path)).error, 'review-unverified', '评审拒绝，主导不能改报通过');
  const badDir = await dispatch(first, 'reviewer', base + 9, true);
  const wrongDir = run(first, { workdir: f.home });
  await badDir(full(wrongDir.path));
  assert.equal((await register(first, wrongDir.path)).error, 'review-unverified');
  const complete = await dispatch(first, 'reviewer', base + 10, true);
  const good = run(first, { workdir: cwd });
  await complete(full(good.path), 'different-call');
  assert.equal((await register(first, good.path)).error, 'review-unverified');
  const listener = await listenHookSocket(f.home, () => {}, f.server.handle);
  t.after(() => listener.close());
  await postToolUse(f.home, task.token, {
    session_id: task.sid, tool_use_id: complete.call, tool_name: 'Bash', tool_input: { command: complete.command },
    tool_response: { stdout: '评审输出', stderr: full(good.path).join('\n') },
  });
  const replacement = run(first);
  await complete(full(replacement.path));
  assert.equal((await register(first, replacement.path)).error, 'review-unverified', '同一派单只接受一次快照');
  writeFileSync(join(f.aiwState, 'seat-ledger.jsonl'), JSON.stringify({
    ts: new Date(Math.ceil(failedReview.realAt)).toISOString(), run_dir: failedReview.path, seat: 'reviewer', actual: 'reviewer',
    model: 'gpt-test', ro: true, rc: 0, kind: 'ok', declared: 'success',
  }) + '\n');
  writeFileSync(join(good.path, 'task.txt'), '完成后被改写');
  rmSync(good.path, { recursive: true });
  assert.equal((await register(first, failedReview.path)).error, 'review-unverified');
  const link = join(f.aiwState, 'runs', 'alias');
  symlinkSync(good.path, link);
  assert.equal((await register(first, link)).error, 'review-unverified');
  assert.equal((await register(first, '/no-such-review')).error, 'review-unverified');
  assert.equal((await register(second, good.path)).error, 'review-unverified');
  f.now(Math.ceil(good.realAt) + 10_000);
  assert.equal((await register(first, good.path)).ok, true);
  const rows = db.prepare('SELECT at,maker,workdir FROM task_order_runs WHERE review=1').all();
  assert.deepEqual(rows.map(row => [row.at, row.maker, row.workdir]), [[Math.ceil(good.realAt), 'openai', cwd]]);
  recordOrderResult(db, first, 'pass', '', true);
  assert.deepEqual(judgeAcceptance(acceptanceFacts(db, task.id, text)), { passed: false, missing: ['evidence'] });

  // 严格使用真实时间顺序，等待毫秒边界而不是伪造目录创建时间。
  await dispatch(second, 'writer', Math.ceil(good.realAt) + 1);
  assert.deepEqual(judgeAcceptance(acceptanceFacts(db, task.id, text)), { passed: false, missing: ['review-stale', 'review-unverified', 'evidence'] });
  writeFileSync(page, '证据');
  await new Promise(resolve => setTimeout(resolve, 10));
  const reviewAt = Date.now() - 1;
  const refresh = await dispatch(first, 'reviewer', reviewAt, true);
  const refreshed = run(first);
  await refresh([`[ai-worker] 实际执行方：reviewer（${refreshed.path}/provider）`]);
  assert.equal((await register(first, refreshed.path)).ok, true);
  recordOrderResult(db, first, 'pass', '', true);
  assert.deepEqual(judgeAcceptance(acceptanceFacts(db, task.id, text)), { passed: false, missing: ['review-unverified'] });
  const secondReview = await dispatch(second, 'reviewer', reviewAt, true);
  const other = run(second);
  await secondReview(full(other.path));
  assert.equal((await register(second, other.path)).ok, true);
  recordOrderResult(db, second, 'pass', '', true);
  assert.deepEqual(judgeAcceptance(acceptanceFacts(db, task.id, text)), { passed: true });

  assert.equal((await task.rpc('task', { action: 'end', destination: 'done' })).ok, true);
  assert.equal(currentAutopilotVerdict(db, task.id)?.passed, 0);
  f.store.reportAgentTask('report-1', [request], task.id, text, 'answered', Date.now() + 10);
  assert.equal(currentAutopilotVerdict(db, task.id)?.passed, 1);
  assert.notEqual(f.store.agentTask(task.id)?.status, 'closed');

  writeFileSync(join(cwd, 'code.txt'), '评审后修改');
  assert.equal(acceptanceFacts(db, task.id, text).review.afterLastWrite, false);
  writeFileSync(join(cwd, 'code.txt'), '修改');
  await dispatch(second, 'samevendor', Math.ceil(other.realAt) + 20);
  assert.deepEqual(acceptanceFacts(db, task.id, text).review.executorVendors.sort(), ['anthropic', 'openai']);
  assert.ok((judgeAcceptance(acceptanceFacts(db, task.id, text)) as { missing: string[] }).missing.includes('review-not-independent'));

  f.now(Date.now() + 1000);
  const next = task.owner('新一轮');
  assert.equal(currentAutopilotVerdict(db, task.id), undefined);
  assert.equal(acceptanceFacts(db, task.id, '').review.passed, false);
  assert.equal((await task.rpc('task', { action: 'end', destination: 'done' })).ok, true);
  db.exec('DROP TABLE autopilot_dispatches; CREATE TABLE autopilot_dispatches (broken INTEGER)');
  const log = t.mock.method(console, 'error', () => {});
  assert.equal(f.store.reportAgentTask('report-2', [next], task.id, text, 'answered', Date.now() + 2000), true);
  assert.equal(f.store.agentRequest(next)?.status, 'answered');
  assert.equal(currentAutopilotVerdict(db, task.id)?.passed, 0);
  assert.equal(currentAutopilotVerdict(db, task.id)?.missing, '["acceptance-error"]');
  assert.match(String(log.mock.calls[0]?.arguments[0]), /report acceptance failed/);
});

test('自动驾驶 4 · 日报跨午夜归结束日，空日不发，同日重启不重发', { timeout: 8000 }, async t => {
  const f = fixture(t), db = f.store.db;
  let now = Date.parse('2026-11-27T21:00:00+07:00');
  const sent: DailyReport[] = [];
  const make = () => new AutopilotReporter({ db, timezone: 'Asia/Jakarta', now: () => now, send: report => sent.push(report), log: line => assert.fail(line) });
  await make().check();
  assert.equal(sent.length, 0);
  assert.deepEqual(make().view()?.held, []);
  const task = f.makeTask(true);
  task.owner('开始');
  db.prepare("UPDATE agent_requests SET status='sent' WHERE logical=? AND status='queued'").run(`task:${task.id}`);
  const at = Date.parse('2026-11-28T00:05:00+07:00');
  saveVerdict(db, task.id, 1, at, { passed: true });
  rememberSecret('fake-autopilot-secret');
  recordGrant(db, { taskId: task.id, at, kind: 'schedule-add', rule: 'schedule-add', summary: '检查 fake-autopilot-secret', callId: 'u' });
  now = Date.parse('2026-11-28T21:00:00+07:00');
  await make().check();
  await make().check();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].date, '2026-11-28');
  assert.deepEqual(sent[0].done.map(item => item.taskId), [task.id]);
  assert.doesNotMatch(JSON.stringify(sent), /fake-autopilot-secret/);
});

test('自动驾驶 4 · 平时任务回报不触发 Bark', { timeout: 8000 }, async t => {
  const f = fixture(t), task = f.makeTask(true);
  const notify = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }));
  const app = new AppChannel({ store: f.store,
    config: { port: 0, notify: { url: 'http://localhost/notify', source: 'heya', recipients: ['owner'] } },
    now: () => NOW, startedAt: NOW });
  t.after(() => app.close());
  await app.start();
  f.store.reportAgentTask('report', [], task.id, '要你定：是否继续？', 'answered', NOW + 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notify.mock.callCount(), 0);
});

test('自动驾驶 4/5 · Heya 连着也发日报，签名开关回显，批量关单跳过新消息', { timeout: 8000 }, async t => {
  const f = fixture(t), db = f.store.db, first = f.makeTask(true), second = f.makeTask(true);
  let now = NOW;
  const sent: unknown[] = [], closed: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(null, { status: 202 }); });
  const app = new AppChannel({ store: f.store, config: { port: 0, notify: { url: 'http://localhost/notify', source: 'heya', recipients: ['owner'] } },
    now: () => now, timezone: 'Asia/Jakarta', startedAt: NOW - 3_600_000,
    taskAction: async (id, action, cascade, closeBlock) => {
      assert.equal(action, 'close');
      assert.equal(cascade, false);
      const note = closeBlock?.();
      if (note) return { status: 'idle', error: 'task-state', note };
      closed.push(id);
      return { status: 'closed' };
    } });
  await app.start();
  t.after(() => app.close());
  const reporter = startAutopilotReporter(app, () => {});
  const key = deviceKey(), device = 'd'.repeat(22);
  f.store.createAppPairing(appCodeHash('autopilot-code'), NOW + 60_000, NOW);
  f.store.claimAppPairing(appCodeHash('autopilot-code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, NOW);
  f.store.setAppDeviceStatus(device, 'active');
  const sign = (method: string, path: string, body?: string) => signedHeaders(key, method, path, { device, timestamp: now, body });
  const events = await stream(app.port!, '/api/events', sign('GET', '/api/events'), { paused: true });
  t.after(() => events.close());
  assert.equal(events.status, 200);
  const set = `/api/tasks/${first.id}/autopilot`, off = JSON.stringify({ enabled: false });
  assert.notEqual((await call(app.port!, 'PUT', set, {}, off)).status, 200);
  assert.deepEqual((await call(app.port!, 'PUT', set, sign('PUT', set, off), off)).json, { enabled: false });
  const on = JSON.stringify({ enabled: true });
  assert.deepEqual((await call(app.port!, 'PUT', set, sign('PUT', set, on), on)).json, { enabled: true });
  for (const task of [first, second]) {
    const request = task.owner('开始');
    f.store.reportAgentTask(`report-${task.id}`, [request], task.id, '完成', 'answered', NOW + 5000);
    f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
    f.store.setAgentTaskStatus(task.id, 'idle', NOW + 5000);
    saveVerdict(db, task.id, taskDestinationRound(db, task.id).round, NOW + 5000, { passed: true });
  }
  now = Date.parse('2026-11-27T21:00:00+07:00');
  await reporter.check();
  assert.equal(sent.length, 1);
  assert.equal(events.closed, false);
  const path = '/api/autopilot/report';
  const report = (await call(app.port!, 'GET', path, sign('GET', path))).json as { report: DailyReport };
  assert.equal(report.report.done.length, 2);
  f.store.sendAgentTask(second.id, '再查一下', now);
  const body = JSON.stringify({ date: report.report.date, ids: [first.id, second.id] });
  const reply = await call(app.port!, 'POST', path, sign('POST', path, body), body);
  assert.equal(reply.status, 200);
  assert.deepEqual(closed, [first.id]);
  assert.match(reply.text, /新一轮/);
});

test('自动驾驶后台评审 · PostToolUse 持久登记，到账本后可登记并通过验收', async t => {
  const f = await backgroundReviewFixture(t);
  await f.launch({ backgroundTaskId: 'a123' });
  const run = f.run();
  f.scan();
  assert.equal(pendingReviewCaptures(f.db).length, 1);
  assert.equal(reviewSnapshot(f.db, f.order.id, run.path), undefined);
  run.complete();
  // Registration can arrive before the next 30-second tick.
  assert.equal((await f.register(run.path)).ok, true);
  assert.equal(pendingReviewCaptures(f.db).length, 0);
  assert.equal(existsSync(f.marker), false);
  recordOrderResult(f.db, f.order, 'pass', '', true);
  assert.deepEqual(judgeAcceptance(acceptanceFacts(f.db, f.task.id, f.text)), { passed: true });
});

test('自动驾驶后台评审 · 同座位同正文的两个候选存在时拒绝绑定，即使其中一个尚无账本', async t => {
  const f = await backgroundReviewFixture(t);
  await f.launch({ stdout: 'Command running in background with ID: a123' });
  assert.equal(pendingReviewCaptures(f.db).length, 1);
  const first = f.run(), second = f.run();
  first.complete();
  f.scan();
  assert.equal(pendingReviewCaptures(f.db).length, 0);
  assert.equal(reviewSnapshot(f.db, f.order.id, first.path), undefined);
  rmSync(first.path, { recursive: true });
  second.complete();
  await f.launch('Command running in background with ID: a123');
  assert.equal((await f.register(second.path)).error, 'review-unverified');
});

test('自动驾驶后台评审 · 从准入起三小时清除标记，登记时可补捕获已完成的唯一运行', async t => {
  const f = await backgroundReviewFixture(t);
  await f.launch('Command running in background with ID: a123');
  assert.equal(existsSync(f.marker), true);
  const run = f.run();
  f.advance(f.admittedAt + 3 * 60 * 60 * 1000);
  f.scan();
  assert.equal(pendingReviewCaptures(f.db).length, 0);
  assert.equal(existsSync(f.marker), false);
  assert.equal((await f.register(run.path)).error, 'review-unverified');
  run.complete(null);
  assert.equal((await f.register(run.path)).error, 'review-unverified');
  run.complete();
  f.scan();
  assert.equal(reviewSnapshot(f.db, f.order.id, run.path), undefined);
  assert.equal((await f.register(run.path)).ok, true);
  const second = f.run();
  second.complete();
  assert.equal((await f.register(second.path)).error, 'review-unverified');
});

test('自动驾驶后台评审 · 过期后登记仍拒绝两个候选，包括尚无账本的候选', async t => {
  const f = await backgroundReviewFixture(t);
  await f.launch({ backgroundTaskId: 'a123' });
  const first = f.run(), second = f.run();
  f.advance(f.admittedAt + 3 * 60 * 60 * 1000);
  f.scan();
  first.complete();
  assert.equal((await f.register(first.path)).error, 'review-unverified');
  rmSync(second.path, { recursive: true });
  assert.equal((await f.register(first.path)).error, 'review-unverified');
});

test('自动驾驶前台评审 · Codex 的字符串 tool_response 直接捕获并清除标记', async t => {
  const f = await backgroundReviewFixture(t, true, 'codex');
  const run = f.run();
  run.complete();
  assert.equal(existsSync(f.marker), true);
  await f.launch(`[ai-worker] 全文：${run.path}/output.md`);
  assert.ok(reviewSnapshot(f.db, f.order.id, run.path));
  assert.equal(existsSync(f.marker), false);
});

test('自动驾驶后台评审 · Codex 前台派单无需 PostToolUse 即可扫描登记', async t => {
  const f = await backgroundReviewFixture(t, true, 'codex');
  assert.equal(pendingReviewCaptures(f.db).length, 1);
  const run = f.run();
  run.complete();
  f.scan();
  assert.ok(reviewSnapshot(f.db, f.order.id, run.path));
  assert.equal((await f.register(run.path)).ok, true);
});

test('自动驾驶后台评审 · 重启重新开库后续扫，跳过派单前创建的运行和错误座位或正文', async t => {
  const f = await backgroundReviewFixture(t);
  f.oldRun.complete();
  await f.launch({ backgroundTaskId: 'a123' });
  f.run('writer').complete();
  f.run('reviewer', '另一张工作单').complete();
  const run = f.run();
  assert.equal(pendingReviewCaptures(f.db).length, 1);
  rmSync(f.marker);
  const stale = join(reviewMarkerDir(f.home), 'a'.repeat(64));
  writeFileSync(stale, '');
  f.db.exec('ALTER TABLE autopilot_pending_reviews DROP COLUMN state');
  const reopened = new Store(join(f.home, 'heya.db'));
  const stop = new AbortController();
  try {
    const deps = { ...f.deps, store: reopened, log: (line: string) => assert.fail(line) };
    startAutopilotReviewCapture(deps, stop.signal);
    assert.equal(existsSync(f.marker), true);
    assert.equal(existsSync(stale), false);
    run.complete();
    scanAutopilotReviews(deps);
    assert.equal(existsSync(f.marker), false);
    assert.equal(pendingReviewCaptures(reopened.db).length, 0);
    assert.ok(reviewSnapshot(reopened.db, f.order.id, run.path));
  } finally {
    stop.abort();
    reopened.close();
  }
});

test('自动驾驶后台评审 · 普通任务和没有匹配准入的回调不登记', async t => {
  const ordinary = await backgroundReviewFixture(t, false);
  await ordinary.launch({ backgroundTaskId: 'a123' });
  assert.equal(pendingReviewCaptures(ordinary.db).length, 0);
  assert.equal(existsSync(ordinary.marker), false);
  // Exercise hook-cli even when the independent round-check filter starts Node.
  mkdirSync(join(ordinary.home, 'agent', 'round-checks'), { recursive: true });
  await ordinary.launch({ stdout: 'deploy' });
  assert.equal(ordinary.posttools(), 0);
  const enabled = await backgroundReviewFixture(t);
  await enabled.launch({ backgroundTaskId: 'a123' }, 'other-call');
  assert.equal(pendingReviewCaptures(enabled.db)[0]?.state, 'hook');
  const probe = join(enabled.home, 'probe-node');
  writeFileSync(probe, '#!/bin/sh\nexit 42\n', { mode: 0o700 });
  const env = { ...process.env, HEYA_HOME: enabled.home, HEYA_AGENT_TOKEN: ordinary.task.token, HEYA_NODE: probe };
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'aiw review /tmp 30 order.md' } });
  mkdirSync(join(enabled.home, 'agent', 'round-checks'), { recursive: true });
  assert.equal(spawnSync('bin/heya-hook', ['PostToolUse'], { env, input }).status, 0);
  assert.equal(spawnSync('bin/heya-hook', ['PostToolUse'], { env: { ...env, HEYA_AGENT_TOKEN: enabled.task.token }, input }).status, 42);
});

test('自动驾驶评审 · 任务关闭自动驾驶后立即清除待捕获标记', async t => {
  const f = await backgroundReviewFixture(t);
  assert.equal(existsSync(f.marker), true);
  assert.equal((await f.task.rpc('task', { action: 'autopilot', mode: 'off', reason: '暂停' })).ok, true);
  assert.equal(existsSync(f.marker), false);
  await f.launch({ backgroundTaskId: 'a123' });
  assert.equal(f.posttools(), 0);
});

async function backgroundReviewFixture(t: TestContext, enabled = true, kind: 'claude' | 'codex' = 'claude') {
  const f = fixture(t), { db } = f.store;
  let now = Date.now() - 1000, serial = 0;
  const advance = (at: number) => { now = Math.max(now, at); f.now(now); };
  advance(now);
  const task = f.makeTask(enabled, undefined, false, kind);
  task.owner('开始');
  setTaskPlan(db, task.id, ['跑检查'], now);
  markTaskPlan(db, task.id, [1], true, now, 'done', { kind: 'check', command: 'check', output: 'ok' });
  const cwd = join(realpathSync(f.home), 'work');
  const evidence = join(f.home, '证据');
  mkdirSync(cwd);
  mkdirSync(evidence);
  const page = join(evidence, 'index.html');
  writeFileSync(page, '验收证据');
  writeFileSync(join(cwd, 'code.txt'), '修改');
  const order = saveOrder(db, task.id,
    { doing: '检查', notDoing: '上线', context: '本地', acceptance: '检查', risk: 'low' }, undefined, now, (id, version) => {
      const body = `# 工作单 ${id} · 任务 #${task.id} · v${version}\n\n检查\n`;
      const path = join(f.home, `task-${task.id}-order-${id}-v${version}-abcd.md`);
      writeFileSync(path, body);
      return { path, body };
    });
  const run = (seat = 'reviewer', body = order.body) => {
    const path = join(realpathSync(f.aiwState), 'runs', `20261127-141725-${seat}-123-${(++serial).toString(16).padStart(8, '0')}`);
    mkdirSync(path);
    writeFileSync(join(path, 'task.txt'), `今天是 2026-11-27（WIB +0700，本机时区）。测试\n\n${body}`);
    const startedAt = lstatSync(path).birthtimeMs;
    advance(Math.ceil(startedAt));
    const complete = (rc: number | null = 0) => appendFileSync(join(f.aiwState, 'seat-ledger.jsonl'), JSON.stringify({
      ts: new Date(now).toISOString(), run_dir: path, seat, actual: seat, workdir: cwd,
      model: 'gpt-test', ro: true, rc, kind: 'ok', declared: 'success',
    }) + '\n');
    return { path, complete };
  };
  const cmd = (seat: string) => `aiw ${seat} '${cwd}' 30 '${order.path}' --no-fallback`;
  if (enabled) assert.equal((await task.bash(cmd('writer'), 'write')).decision, 'allow');
  const oldRun = run();
  const admittedAt = now;
  const command = cmd('reviewer') + ' --ro';
  assert.equal((await task.bash(command, 'review')).decision, 'allow');
  const marker = join(reviewMarkerDir(f.home), hashAgentToken(task.token));
  let posttools = 0;
  const listener = await listenHookSocket(f.home, () => {}, (request, signal) => {
    if (request.op === 'posttool') posttools++;
    return f.server.handle(request, signal);
  });
  t.after(() => listener.close());
  const launch = (response: unknown, id = 'review') => postToolUse(f.home, task.token, {
    session_id: task.sid, tool_use_id: id, tool_name: 'Bash',
    tool_input: { command }, tool_response: response,
  });
  const deps = { store: f.store, aiwState: f.aiwState, now: () => now };
  const register = (path: string) =>
    task.rpc('task', { action: 'order', id: order.id, registerRun: true, run: path, seat: 'reviewer', review: true });
  return { ...f, db, task, order, admittedAt, advance, marker, oldRun, run, launch, deps, register, posttools: () => posttools,
    scan: () => scanAutopilotReviews(deps), text: `成果：${page}` };
}
