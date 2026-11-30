import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeCore } from '../src/core/native/index.ts';
import { Store } from '../src/store/index.ts';
import { NativeState } from '../src/store/native-state.ts';
import { NativeRuntime } from '../src/agent/native/runtime.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { parseConfig } from '../src/config/index.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { taskHistory } from '../src/agent/history.ts';
import { switchTaskSeat } from '../src/agent/tasks.ts';
import { HANDOFF_OUTLET } from '../src/agent/rotation.ts';
import { closeTurn } from '../src/agent/tasks.ts';

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 5000;
  while (!await check()) { assert.ok(Date.now() < end, '等待结果超时'); await delay(10); }
}
const nativeConfig = () => parseConfig({ app: { port: 19234 }, model: { provider: 'faux', responses: ['unused'] },
  accounts: { official: { kind: 'native-api', label: '官方接口', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/usr/bin/false'] } },
  seats: { direct: { adapter: 'native-api', label: 'Claude API 直连', account: 'official', model: 'claude-opus-5-5', private: true, cost: 'paid' } },
  agent: { seat: 'direct', runtime: 'hc' },
});

test('real router handles native chat and task reports without starting or prompting any CLI', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-route-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), config = nativeConfig();
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {} });
  const native = await NativeRuntime.open({ home, store, config, repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
    model: () => ({ provider: 'faux', tokensPerSecond: 10000, responses: ['第一轮', '第二轮'] }) });
  const forbidden = async () => { assert.fail('原生入口启动了 CLI'); };
  const router = new AgentRouter({ home, store, native, seats: config.seats, seat: 'direct', now: Date.now, log: () => {}, ownerUserId: 'app:owner',
    herdr: { prompt: forbidden, getAgent: async name => native.status(name) }, sessions: { ensure: forbidden } });
  try {
    for (const [id, content] of [['one', '第一问'], ['two', '第二问']]) {
      router.admit({ id, requestId: `app:${id}`, authorId: 'app:owner', content, dm: true });
      await until(async () => { await router.pump(); return store.agentRequest(`app:${id}`)?.status === 'answered'; });
    }
    assert.equal(store.currentAgentSession('main')?.kind, 'native-api');
    const task = store.createAgentTask({ title: '原生任务', cwd: home, kind: 'native-api', model: 'claude-opus-5-5', effort: null, seat: 'direct', outlet: 'app:owner' }, () => '直接完成');
    await until(async () => { await router.pump(); return store.agentRequest(`task:${task.id}:1`)?.status === 'answered'; });
    assert.equal(store.agentTask(task.id)?.status, 'idle');
    assert.match(taskHistory(store, task.id, { timezone: 'UTC' }), /直接完成|第一轮/);
  } finally { router.close(); await router.drain(); await native.close(); store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; rmSync(home, { recursive: true, force: true }); }
});

test('unknown remains blocked across a seat change, rejected recovery and a new owner attempt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-recover-')), store = new Store(join(home, 'heya.db')), config = nativeConfig();
  config.seats!.cli = { adapter: 'claude', label: '旧入口', cost: 'paid', private: true, canMain: true, canLead: true };
  let now = Date.now();
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: () => now, log: () => {} });
  const native = await NativeRuntime.open({ home, store, config, repoRoot: process.cwd(), now: () => now, log: () => {}, gate: () => gate,
    model: () => ({ provider: 'faux', responses: ['完成'], tokensPerSecond: 10000 }) });
  try {
    const task = store.createAgentTask({ title: '恢复确认', cwd: home, kind: 'native-api', model: 'claude-opus-5-5', effort: null, seat: 'direct', outlet: 'app:owner' }, () => '开始');
    const logical = `task:${task.id}`, ready = await native.ensure(logical); assert.equal(ready.state, 'ready');
    const session = store.currentAgentSession(logical)!;
    native.state.start(session.id, 'uncertain', 'Bash', { command: 'count' }, 0); native.state.recover();
    assert.equal('error' in switchTaskSeat(store, task.id, { seat: 'cli' }, config.seats), false);
    assert.equal(native.allow(logical), false);
    const pending = store.prepare("SELECT id FROM approvals WHERE status='pending'").get()!;
    assert.ok(pending); assert.equal(native.state.get(session.id)?.blocked, 1);
    assert.match(store.approval(String(pending.id))!.preview, /count/);
    store.decideApproval(String(pending.id), 'reject', 'app:owner', 'app:owner', now);
    assert.equal(native.allow(logical), false);
    assert.equal(store.queuedAgentRequests(logical).length, 0);
    now += 1000;
    store.enqueueAgentRequest({ requestId: 'retry-confirm', logical, destination: 'app:owner', replyTo: 'retry', content: '已核实，再确认', provenance: { kind: 'owner' } }, now);
    assert.equal(native.allow(logical), false);
    const again = store.prepare("SELECT id FROM approvals WHERE status='pending'").get()!;
    assert.notEqual(again.id, pending.id);
    store.decideApproval(String(again.id), 'approve', 'app:owner', 'app:owner', now);
    assert.equal(native.allow(logical), true);
    assert.equal(native.state.calls(session.id)[0].status, 'resolved');
    assert.equal(native.state.get(session.id)?.blocked, 0);
  } finally { await native.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('sending request survives reopen with its stable batch and missing history is refused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-sending-')), store = new Store(join(home, 'heya.db')), config = nativeConfig();
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {} });
  const deps = { home, store, config, repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
    model: () => ({ provider: 'faux' as const, responses: ['恢复后完成'], tokensPerSecond: 10000 }) };
  let native = await NativeRuntime.open(deps);
  try {
    await native.ensure('main'); const session = store.currentAgentSession('main')!;
    store.enqueueAgentRequest({ requestId: 'stable', logical: 'main', destination: 'app:owner', replyTo: 'stable', content: '开始' });
    native.state.batch('stable-batch', session.id, '开始');
    store.transitionAgentRequests(['stable'], 'sending', { batchId: 'stable-batch', sessionRow: session.id });
    await native.close(); native = await NativeRuntime.open(deps); await native.recover();
    await until(async () => { await native.watch('main'); return store.agentRequest('stable')?.status === 'answered'; });
    assert.equal(store.agentRequest('stable')?.batchId, 'stable-batch');
    await native.close(); rmSync(join(home, 'agent-api.db'));
    await assert.rejects(NativeRuntime.open(deps), /执行历史缺失/);
  } finally { await native.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('chat changes engines only after the previous engine completes its handoff', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-switch-')), store = new Store(join(home, 'heya.db')), config = nativeConfig();
  config.seats!.cli = { adapter: 'claude', label: '旧入口', cost: 'paid', private: true, canMain: true, canLead: true };
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {} });
  const native = await NativeRuntime.open({ home, store, config, repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
    model: () => ({ provider: 'faux', responses: ['直连回答', '直连交接内容'], tokensPerSecond: 10000 }) });
  const first = store.createAgentSession({ logical: 'main', kind: 'claude', seat: 'cli', cwd: home, agentName: 'old-cli', tokenHash: 'f'.repeat(64) });
  store.updateAgentSessionIds(first.id, { sessionId: 'cli-first' }); store.setAgentSessionStatus(first.id, 'active');
  store.setAgentSessionOptions(first.id, { pendingSeat: 'direct', pendingAction: 'new' });
  let cliPrompts = 0, starts = 0;
  const sessions = {
    ensure: async () => {
      let session = store.currentAgentSession('main');
      if (!session) {
        starts++;
        session = store.createAgentSession({ logical: 'main', kind: 'claude', seat: 'cli', cwd: home, agentName: 'new-cli', tokenHash: 'e'.repeat(64) });
        store.updateAgentSessionIds(session.id, { sessionId: 'cli-second' }); store.setAgentSessionStatus(session.id, 'active');
      }
      assert.equal(session.kind, 'claude');
      return { state: 'ready' as const, session, agentName: session.agentName };
    },
    end: async (session: import('../src/store/index.ts').AgentSession) => {
      if (native.owns(session)) await native.end(session); else store.setAgentSessionStatus(session.id, 'ended');
    },
  };
  const router = new AgentRouter({ home, store, native, sessions, seats: config.seats, seat: 'direct', now: Date.now, log: () => {}, ownerUserId: 'app:owner',
    herdr: { getAgent: async name => native.status(name) ?? { agent_status: 'idle' }, prompt: async () => {
      cliPrompts++; const batch = store.inFlightAgentRequests('main'), session = store.currentAgentSession('main')!;
      store.transitionAgentRequests(batch.map(row => row.requestId), 'sent');
      if (batch.every(row => row.destination === HANDOFF_OUTLET)) store.completeAgentHandoff(`cli:${cliPrompts}`, batch.map(row => row.requestId), 'main', session.id, '旧入口交接内容');
      else closeTurn(store, home, batch, 'main', `cli:${cliPrompts}`, '旧入口回答', 'answered', Date.now());
    } } });
  try {
    router.admit({ id: 'switch-in', requestId: 'app:switch-in', authorId: 'app:owner', content: '开始', dm: true });
    await until(async () => { await router.pump(); return store.agentRequest('app:switch-in')?.status === 'answered'; });
    assert.equal(cliPrompts, 1); assert.equal(starts, 0);
    const current = store.currentAgentSession('main')!; assert.equal(current.kind, 'native-api');
    assert.equal(store.latestAgentHandoff('main'), '旧入口交接内容');
    store.setAgentSessionOptions(current.id, { pendingSeat: 'cli', pendingAction: 'new' });
    router.admit({ id: 'switch-out', requestId: 'app:switch-out', authorId: 'app:owner', content: '继续', dm: true });
    await until(async () => { await router.pump(); return store.agentRequest('app:switch-out')?.status === 'answered'; });
    assert.equal(store.currentAgentSession('main')?.kind, 'claude'); assert.equal(starts, 1);
    assert.equal(store.latestAgentHandoff('main'), '直连交接内容'); assert.equal(cliPrompts, 2);
  } finally { router.close(); await router.drain(); await native.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('native API preserves multi-turn context and executes a side effect once', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-'));
  const store = new Store(join(home, 'heya.db'));
  const state = new NativeState(store);
  const session = store.createAgentSession({ logical: 'main', kind: 'native-api', agentName: 'native-test', cwd: home, tokenHash: 'a'.repeat(64) });
  state.create(session.id, 'test');
  const core = await NativeCore.open(join(home, 'agent-api.db'), {
    state, session: id => store.agentSession(id)!, authorize: async () => ({ decision: 'allow' }),
    environment: () => ({ PATH: '/usr/bin:/bin' }),
  });
  try {
    await core.configure(session.id, { provider: 'faux', tokensPerSecond: 10000, responses: [
      { toolCall: { name: 'Write', arguments: { file_path: join(home, 'result.txt'), content: '一次', expected_sha256: 'missing' } } },
      '已经写入', '记得前一轮',
    ] }, '用中文回复');
    await core.submit(session.id, 'first', '写文件');
    await core.idle(session.id);
    assert.equal(readFileSync(join(home, 'result.txt'), 'utf8'), '一次');
    assert.equal((await core.result(session.id, 'first'))?.text, '已经写入');
    await core.submit(session.id, 'first', '写文件');
    await core.idle(session.id);
    assert.equal(state.calls(session.id).length, 1);
    await core.submit(session.id, 'second', '还记得吗');
    await core.idle(session.id);
    assert.equal((await core.result(session.id, 'second'))?.text, '记得前一轮');
  } finally { await core.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('an unknown side effect blocks all new call IDs and ordinary continue', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-'));
  const store = new Store(join(home, 'heya.db'));
  try {
    const state = new NativeState(store);
    state.create(1, 'test');
    state.start(1, 'first', 'Bash', { command: 'count' }, 0);
    state.recover();
    assert.equal(state.get(1)?.blocked, 1);
    assert.throws(() => state.start(1, 'another-id', 'Bash', { command: 'count' }, 0));
    assert.equal(state.calls(1)[0].status, 'unknown');
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('native approvals preserve allow, reject and expiry before side effects', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-gate-')), store = new Store(join(home, 'heya.db'));
  const session = store.createAgentSession({ logical: 'main', kind: 'native-api', agentName: 'native-gate', cwd: home, tokenHash: 'b'.repeat(64) });
  store.updateAgentSessionIds(session.id, { sessionId: 'native-gate' }); store.setAgentSessionStatus(session.id, 'active');
  const state = new NativeState(store); state.create(session.id, 'test');
  const gate = new AgentHookServer({ store, ownerUserId: 'owner', destination: () => 'owner', now: Date.now, log: () => {}, pollMs: 5,
    guard: buildGuard({}, [{ tool: '^Write$', input: '.', label: '写文件需确认' }], 500) });
  const core = await NativeCore.open(join(home, 'agent-api.db'), { state, session: id => store.agentSession(id)!, environment: () => ({}),
    authorize: (id, call, name, args, signal) => gate.authorizeNative(store.agentSession(id)!, call, name, args, signal) });
  try {
    await core.configure(session.id, { provider: 'faux', tokensPerSecond: 10000, responses: [
      { toolCall: { name: 'Write', arguments: { file_path: 'denied', content: 'no', expected_sha256: 'missing' } } }, '拒绝已收到',
      { toolCall: { name: 'Write', arguments: { file_path: 'expired', content: 'no', expected_sha256: 'missing' } } }, '过期已收到',
      { toolCall: { name: 'Write', arguments: { file_path: 'allowed', content: 'yes', expected_sha256: 'missing' } } }, '批准后完成',
    ] }, '等批准');
    await core.submit(session.id, 'deny', '写');
    await until(() => !!store.prepare("SELECT 1 FROM approvals WHERE status='pending'").get());
    const row = store.prepare("SELECT id FROM approvals WHERE status='pending'").get()!;
    assert.equal(store.decideApproval(String(row.id), 'reject', 'owner', 'owner'), true);
    await core.idle(session.id); assert.equal(existsSync(join(home, 'denied')), false);
    await core.submit(session.id, 'expiry', '写'); await core.idle(session.id);
    assert.equal(existsSync(join(home, 'expired')), false);
    assert.equal(state.calls(session.id).length, 0);
    assert.equal(store.prepare("SELECT count(*) n FROM approvals WHERE status='expired'").get()!.n, 1);
    await core.submit(session.id, 'allow', '写');
    await until(() => !!store.prepare("SELECT 1 FROM approvals WHERE status='pending'").get());
    const allowed = store.prepare("SELECT id FROM approvals WHERE status='pending'").get()!;
    assert.equal(existsSync(join(home, 'allowed')), false);
    assert.equal(store.decideApproval(String(allowed.id), 'approve', 'owner', 'owner'), true);
    await core.idle(session.id);
    assert.equal(readFileSync(join(home, 'allowed'), 'utf8'), 'yes');
  } finally { await core.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('request-hook failure cannot reach the provider and unknown command cannot report success', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-boundary-')), store = new Store(join(home, 'heya.db'));
  const state = new NativeState(store);
  const session = store.createAgentSession({ logical: 'main', kind: 'native-api', agentName: 'boundary', cwd: home, tokenHash: 'a'.repeat(64) });
  state.create(session.id, 'test');
  const core = await NativeCore.open(join(home, 'agent-api.db'), { state, session: id => store.agentSession(id)!, authorize: async () => ({ decision: 'allow' }), environment: () => ({ PATH: '/usr/bin:/bin' }) });
  try {
    await core.configure(session.id, { provider: 'faux', tokensPerSecond: 10000, responses: [
      // 1.5 s lets the first write land even on a loaded machine; the 5 s sleep keeps the second one out of reach.
      { toolCall: { name: 'Bash', arguments: { command: 'printf x > counter; sleep 5; printf y >> counter', timeout: 1500 } } }, '不得报告成功',
    ] }, '中文');
    await core.submit(session.id, 'timeout', '开始'); await core.idle(session.id);
    assert.equal(readFileSync(join(home, 'counter'), 'utf8'), 'x');
    assert.equal(state.get(session.id)?.blocked, 1);
    assert.equal((await core.result(session.id, 'timeout'))?.ok, false);
    assert.equal(store.prepare('SELECT count(*) n FROM native_requests').get()!.n, 1);
    state.resolve(session.id);
    state.request = () => { throw new Error('故障注入'); };
    await core.submit(session.id, 'hook', '继续'); await core.idle(session.id);
    assert.equal((await core.result(session.id, 'hook'))?.ok, false);
    assert.equal(state.get(session.id)?.blocked, 1);
  } finally { await core.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('SIGKILL after side effect leaves unknown and the command supervisor prevents later effects', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-crash-'));
  const entry = join(home, 'crash.mjs'), coreURL = new URL('../src/core/native/index.ts', import.meta.url).href;
  const storeURL = new URL('../src/store/index.ts', import.meta.url).href, stateURL = new URL('../src/store/native-state.ts', import.meta.url).href;
  writeFileSync(entry, `import { NativeCore } from ${JSON.stringify(coreURL)};
import { Store } from ${JSON.stringify(storeURL)}; import { NativeState } from ${JSON.stringify(stateURL)};
const store = new Store(${JSON.stringify(join(home, 'heya.db'))}), state = new NativeState(store);
const session = store.createAgentSession({logical:'main',kind:'native-api',agentName:'crash',cwd:${JSON.stringify(home)},tokenHash:'${'b'.repeat(64)}'});
state.create(session.id,'test');
const core=await NativeCore.open(${JSON.stringify(join(home, 'agent-api.db'))},{state,session:id=>store.agentSession(id),authorize:async()=>({decision:'allow'}),environment:()=>({PATH:'/usr/bin:/bin'})});
await core.configure(session.id,{provider:'faux',tokensPerSecond:10000,responses:[{toolCall:{name:'Bash',arguments:{command:'printf x > counter; sleep 2; printf y >> counter'}}},'不得执行']},'中文');
await core.submit(session.id,'crash','开始'); await core.idle(session.id);`);
  const child = spawn(process.execPath, [entry], { stdio: 'ignore' });
  let store: Store | undefined, core: NativeCore | undefined;
  try {
    await until(() => existsSync(join(home, 'counter')));
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
    store = new Store(join(home, 'heya.db')); const state = new NativeState(store), session = store.currentAgentSession('main')!;
    core = await NativeCore.open(join(home, 'agent-api.db'), { state, session: id => store!.agentSession(id)!, authorize: async () => ({ decision: 'allow' }), environment: () => ({ PATH: '/usr/bin:/bin' }) });
    assert.equal(state.get(session.id)?.blocked, 1); await core.recover();
    await delay(2200);
    assert.equal(readFileSync(join(home, 'counter'), 'utf8'), 'x');
    assert.equal((await core.result(session.id, 'crash'))?.ok, false);
    assert.equal(state.calls(session.id)[0].status, 'unknown');
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await core?.close(); store?.close(); rmSync(home, { recursive: true, force: true }); }
});

test('native restart keeps history and completed tools are not repeated', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-restart-')), store = new Store(join(home, 'heya.db'));
  const session = store.createAgentSession({ logical: 'main', kind: 'native-api', agentName: 'native-restart', cwd: home, tokenHash: 'c'.repeat(64) });
  const state = new NativeState(store); state.create(session.id, 'test');
  const deps = { state, session: (id: number) => store.agentSession(id)!, authorize: async () => ({ decision: 'allow' }), environment: () => ({ PATH: '/usr/bin:/bin' }) };
  const config = { provider: 'faux' as const, tokensPerSecond: 10000, responses: [
    { toolCall: { name: 'Bash', arguments: { command: 'printf x >> counter' } } }, '完成一次', '仍记得',
  ] };
  let core = await NativeCore.open(join(home, 'agent-api.db'), deps);
  try {
    await core.configure(session.id, config, '中文'); await core.submit(session.id, 'first', '开始'); await core.idle(session.id);
    await core.close(); core = await NativeCore.open(join(home, 'agent-api.db'), deps);
    assert.equal(state.get(session.id)?.blocked, 0);
    await core.configure(session.id, config, '中文'); await core.recover();
    await core.submit(session.id, 'first', '开始'); await core.idle(session.id);
    assert.equal(readFileSync(join(home, 'counter'), 'utf8'), 'x');
    await core.submit(session.id, 'second', '继续'); await core.idle(session.id);
    assert.equal((await core.result(session.id, 'second'))?.text, '仍记得');
  } finally { await core.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('stopping an executing command blocks continuation and kills its process group', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-stop-')), store = new Store(join(home, 'heya.db'));
  const session = store.createAgentSession({ logical: 'main', kind: 'native-api', agentName: 'native-stop', cwd: home, tokenHash: 'd'.repeat(64) });
  const state = new NativeState(store); state.create(session.id, 'test');
  const core = await NativeCore.open(join(home, 'agent-api.db'), { state, session: id => store.agentSession(id)!, authorize: async () => ({ decision: 'allow' }), environment: () => ({ PATH: '/usr/bin:/bin' }) });
  try {
    await core.configure(session.id, { provider: 'faux', tokensPerSecond: 10000, responses: [
      { toolCall: { name: 'Bash', arguments: { command: 'printf x > counter; sleep 5; printf y >> counter' } } }, '不应运行',
    ] }, '中文');
    await core.submit(session.id, 'stop', '开始'); await until(() => existsSync(join(home, 'counter')));
    await core.stop(session.id);
    assert.equal(readFileSync(join(home, 'counter'), 'utf8'), 'x');
    assert.equal(state.get(session.id)?.blocked, 1);
    await assert.rejects(core.submit(session.id, 'continue', '继续'), /未知|停止/);
  } finally { await core.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});
