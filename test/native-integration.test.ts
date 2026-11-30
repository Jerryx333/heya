import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store/index.ts';
import { NativeRuntime } from '../src/agent/native/runtime.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { parseConfig } from '../src/config/index.ts';
import { taskPlan } from '../src/store/task-plans.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { dailyBackup } from '../src/backup/index.ts';
import { fallbackHandoff } from '../src/agent/history.ts';
import { remoteTask } from '../src/agent/remote-task.ts';
import type { TaskStartDeps } from '../src/agent/tasks.ts';

const config = () => parseConfig({ app: { port: 19234 }, model: { provider: 'faux', responses: ['unused'] },
  accounts: { official: { kind: 'native-api', label: '官方接口', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/usr/bin/false'] } },
  seats: { direct: { adapter: 'native-api', label: '直连', account: 'official', model: 'claude-opus-5-5', private: true, cost: 'paid' } }, agent: { seat: 'direct', runtime: 'hc' } });
async function until(check: () => Promise<boolean>) {
  const end = Date.now() + 10000;
  while (!await check()) { assert.ok(Date.now() < end, '验收超时'); await delay(20); }
}

test('native Bash reports a task plan through the authenticated hook socket', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-plan-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {},
    tasks: { defaultCwd: home, kinds: ['native-api'], poke: () => {} } });
  const listener = await listenHookSocket(home, () => {}, gate.handle);
  const native = await NativeRuntime.open({ home, store, config: config(), repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
    model: () => ({ provider: 'faux', tokensPerSecond: 10000, responses: [
      { toolCall: { name: 'Bash', arguments: { command: 'heya task plan "读取材料" "验证结果"' } } }, '进度已上报',
    ] }) });
  try {
    const task = store.createAgentTask({ title: '工具验收', cwd: home, kind: 'native-api', seat: 'direct', model: 'claude-opus-5-5', effort: null, outlet: 'app:owner' }, () => '登记计划');
    const logical = `task:${task.id}`;
    await native.ensure(logical); const session = store.currentAgentSession(logical)!;
    await native.send(session, store.queuedAgentRequests(logical), '登记计划');
    await until(async () => { await native.watch(logical); return store.agentRequest(`task:${task.id}:1`)?.status === 'answered'; });
    assert.deepEqual(taskPlan(store.db, task.id).map(step => step.text), ['读取材料', '验证结果']);
    assert.match(fallbackHandoff(store.historySession(session.id)!, [], 'UTC')!, /登记计划|进度已上报/);
  } finally {
    await native.close(); await listener.close(); store.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('daily native backup keeps live sessions running and restores all sessions paused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-backup-')), restored = join(home, 'restored');
  mkdirSync(restored); const store = new Store(join(home, 'heya.db')), cfg = config();
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {} });
  const deps = { home, store, config: cfg, repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
    model: () => ({ provider: 'faux' as const, responses: ['完成'], tokensPerSecond: 10000 }) };
  const native = await NativeRuntime.open(deps);
  let copy: Store | undefined, opened: NativeRuntime | undefined;
  try {
    await native.ensure('main'); const session = store.currentAgentSession('main')!;
    native.state.start(session.id, 'pending-effect', 'Bash', { command: 'unconfirmed' }, 0);
    await dailyBackup(home, { at: '00:00', keep: 2 }, 'UTC', new Date('2026-11-13T12:00:00Z'),
      { backup: async path => { store.backup(path); } }, store, () => {}, native);
    const backup = join(home, 'backups', '2026-11-13');
    for (const file of ['heya.db', 'agent-api.db']) writeFileSync(join(restored, file), gunzipSync(readFileSync(join(backup, file + '.gz'))));
    assert.equal(native.state.get(session.id)?.blocked, 0);
    assert.equal(native.state.calls(session.id)[0].status, 'started');
    copy = new Store(join(restored, 'heya.db'));
    opened = await NativeRuntime.open({ ...deps, home: restored, store: copy, model: () => { assert.fail('恢复的备份不应启动模型'); } });
    await opened.recover();
    assert.equal(opened.state.get(session.id)?.blocked, 1);
    assert.equal(opened.state.calls(session.id)[0].status, 'unknown');
  } finally { await opened?.close(); copy?.close(); await native.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('an explicit native kind never enters legacy automatic placement without a named seat', () => {
  let placed = false;
  const deps = { place: () => { placed = true; return 'peer:B'; } } as unknown as TaskStartDeps;
  assert.deepEqual(remoteTask({ kind: 'native-api', prompt: '开始' }, deps, []), { payload: { kind: 'native-api', prompt: '开始' } });
  assert.equal(placed, false);
  assert.deepEqual(remoteTask({ kind: 'native-api', machine: 'B' }, deps, []), { error: 'machine-account' });
});

test('native admission refuses locked or paused tasks before configuring a model', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-admit-')), store = new Store(join(home, 'heya.db')), cfg = config();
  const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {} });
  let configured = 0;
  const native = await NativeRuntime.open({ home, store, config: cfg, repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
    model: () => { configured++; return { provider: 'faux', responses: ['不应执行'], tokensPerSecond: 10000 }; } });
  try {
    const make = () => store.createAgentTask({ title: '入口验证', cwd: home, kind: 'native-api', seat: 'direct', model: 'claude-opus-5-5', effort: null, outlet: 'app:owner' }, () => '只给许可来源');
    const locked = make(); setTaskLock(store.db, locked.id, { makers: ['openai'] }, Date.now());
    assert.equal((await native.ensure(`task:${locked.id}`)).state, 'blocked');
    const paused = make(); store.prepare("INSERT INTO pauses(target,since) VALUES ('seat:direct',?)").run(Date.now());
    assert.equal((await native.ensure(`task:${paused.id}`)).state, 'blocked');
    assert.equal(configured, 0);
  } finally { await native.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});
