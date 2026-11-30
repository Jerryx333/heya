import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskAncestor } from '../src/agent/task-ancestor.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { Store } from '../src/store/index.ts';
import { setHandsoff, handsoffCli, handsoffOn } from '../src/agent/handsoff-flag.ts';
import { taskHandsoff, declareSelf, handsoffCounts, handsoffEvents, recordHandsoff } from '../src/store/task-handsoff.ts';

test('只有开启时新建的任务登记；关闭不追溯老任务；声明保留原因和次数', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-handsoff-')), store = new Store(join(home, 'heya.db'));
  try {
    const create = () => store.createAgentTask({ title: '测试', cwd: home, kind: 'claude', model: 'opus', effort: null, outlet: 'app' }, () => '原说明');
    const old = create();
    assert.equal(taskHandsoff(store.db, old.id), undefined);
    setHandsoff(home, true);
    const fresh = create();
    assert.ok(taskHandsoff(store.db, fresh.id));
    assert.equal(taskHandsoff(store.db, old.id), undefined);
    assert.equal(declareSelf(store.db, fresh.id, ''), false);
    assert.equal(declareSelf(store.db, fresh.id, '派单两次失败'), true);
    assert.equal(taskHandsoff(store.db, fresh.id)?.selfReason, '派单两次失败');
    assert.equal(handsoffCounts(store.db, 0)['self-declared'], 1);
    for (let n = 0; n < 35; n++) recordHandsoff(store.db, fresh.id, 'blocked', '', n + 1);
    assert.equal(handsoffEvents(store.db, 0, fresh.id).length, 30, '任务卡只带最近 30 条，汇总仍算全量');
    assert.equal(handsoffCounts(store.db, 0).blocked, 35);
    setHandsoff(home, false);
    assert.equal(taskHandsoff(store.db, create().id), undefined);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('任务进程不能切开关，每次开关变化留下事件', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-handsoff-')), store = new Store(join(home, 'heya.db'));
  const token = process.env.HEYA_AGENT_TOKEN;
  try {
    process.env.HEYA_AGENT_TOKEN = 'test-only';
    for (const value of ['on', 'off']) assert.throws(() => handsoffCli([value], home), /任务会话/);
    assert.doesNotThrow(() => handsoffCli(['status'], home));
    delete process.env.HEYA_AGENT_TOKEN;
    handsoffCli(['on'], home); handsoffCli(['on'], home); handsoffCli(['off'], home);
    assert.equal(handsoffOn(home), false);
    assert.deepEqual(handsoffEvents(store.db).map(e => e.reason), ['switch-on', 'switch-off']);
    assert.deepEqual(handsoffEvents(store.db, 0, 1).map(e => e.reason), ['switch-on', 'switch-off'], '任务详情也能看到总开关变化');
  } finally {
    if (token === undefined) delete process.env.HEYA_AGENT_TOKEN; else process.env.HEYA_AGENT_TOKEN = token;
    store.close(); rmSync(home, { recursive: true, force: true });
  }
});

test('第二轮 6：环境变量被剥掉时 CLI 仍检查祖先进程', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-handsoff-parent-'));
  const token = process.env.HEYA_AGENT_TOKEN;
  delete process.env.HEYA_AGENT_TOKEN;
  try {
    const cli = handsoffCli as (args: string[], home: string, ancestor: (home: string) => boolean) => string;
    assert.throws(() => cli(['on'], home, () => true), /任务会话/);
    assert.equal(handsoffOn(home), false);
  } finally {
    if (token !== undefined) process.env.HEYA_AGENT_TOKEN = token;
    rmSync(home, { recursive: true, force: true });
  }
});

test('祖先进程核验：中间包装无 token 仍找到任务和主聊天；已结束和不可读均不误判', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-parent-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const tokenHash = hashAgentToken('f'.repeat(64));
  const session = store.createAgentSession({ logical: 'task:1', kind: 'claude', cwd: home, agentName: 'test', tokenHash });
  const inspect = (pid: number) => pid === 100 ? { ppid: 99 } : { ppid: 1, tokenHash };
  assert.equal(taskAncestor(home, 100, inspect), true);
  store.prepare('UPDATE agent_sessions SET logical=? WHERE id=?').run('main', session.id);
  assert.equal(taskAncestor(home, 100, inspect), true);
  store.prepare('UPDATE agent_sessions SET logical=?,status=? WHERE id=?').run('task:1', 'ended', session.id);
  assert.equal(taskAncestor(home, 100, inspect), false);
  assert.equal(taskAncestor(home, 100, () => undefined), false);
  assert.equal(taskAncestor(home, 100, () => { throw new Error('ps unavailable'); }), false);
});
