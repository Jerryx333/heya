import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter, type AgentRouterDeps } from '../src/agent/router.ts';
import { DEFAULT_ROTATE, HANDOFF_OUTLET } from '../src/agent/rotation.ts';
import { taskData, taskList } from '../src/agent/tasks.ts';
import { Store } from '../src/store/index.ts';

const NOW = 1_792_713_600_000, DAY = 86_400_000;
const time = (ms: number) => new Date(ms).toLocaleString('zh-CN', {
  hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const idle = '- 这一轮：空闲；排队 0 条；待批审批 0 个；待答提问 0 个';
function fixture(t: TestContext, options: Partial<AgentRouterDeps> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-status-data-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected agent call'); };
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => NOW, log() {},
    herdr: { prompt: unexpected, getAgent: unexpected }, sessions: { ensure: unexpected }, ...options });
  let serial = 0;
  const render = (command = '/status') => {
    const id = String(++serial);
    assert.equal(router.answer({ id, requestId: `discord:${id}`, authorId: 'owner', dm: true, content: command }), 'command');
    return store.db.prepare('SELECT content FROM outbox WHERE sourceReplyId=?').get(`agent-notice:command:${id}`)!.content;
  };
  const session = (kind = 'claude') => store.createAgentSession({ logical: 'main', kind, agentName: 'heya-main',
    cwd: home, tokenHash: '0'.repeat(64) }, NOW - 1000);
  const task = (title = '任务', cwd = '/work/project/', kind = 'claude', createdAt = NOW) =>
    store.createAgentTask({ title, cwd, kind, model: null, effort: null, outlet: 'owner' }, () => 'task prompt', createdAt);
  const read = () => {
    const before = store.db.prepare('SELECT total_changes() n').get()!.n;
    store.db.exec('PRAGMA query_only=ON');
    try { return router.statusData(); }
    finally {
      store.db.exec('PRAGMA query_only=OFF');
      assert.equal(store.db.prepare('SELECT total_changes() n').get()!.n, before);
    }
  };
  t.after(() => {
    store.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return { store, router, render, session, task, read };
}

const sessionLines = (kind: string, model: string, effort: string, active = false, context = '还没统计', last = '—', ratio = 60) => [
  '**heya 状态**', '- 座位：隐式座位', `- 模型：${model}（${kind}）；思考档位：${effort}`,
  `- 上下文：${context}，超过 ${ratio}% 会在下一条消息前换新会话`,
  `- 会话：${active ? '运行中' : '启动中'}，开始于 ${time(NOW - 1000)}，上一轮结束于 ${last}`,
];

test('statusData: no session and empty taskData preserve the empty command output', t => {
  const f = fixture(t);
  assert.deepEqual(f.read(), { session: null, turn: { inFlight: 0, queued: 0, approvals: 0, questions: 0 },
    tasks: { running: 0, idle: 0, total: 0 } });
  assert.equal(f.render(), ['**heya 状态**', '- 会话：还没有，发一条消息就会开一个', idle].join('\n'));
  assert.deepEqual(taskData([]), []);
  assert.equal(f.render('/tasks'), '现在没有任务会话（最近 24 小时也没有）。');
});

for (const kind of ['claude', 'codex']) test(`statusData: ${kind} starting with CLI defaults`, t => {
  const f = fixture(t); f.session(kind);
  assert.deepEqual(f.read().session, { seat: null, kind, model: null, effort: null, modelIsDefault: true, effortIsDefault: true,
    contextTokens: null, windowTokens: DEFAULT_ROTATE.windowTokens, contextRatio: DEFAULT_ROTATE.contextRatio,
    status: 'starting', createdAt: NOW - 1000, lastTurnAt: null, pendingAction: null });
  const fallback = `${kind === 'codex' ? 'codex' : 'Claude'} 默认`;
  assert.equal(f.render(), [...sessionLines(kind, fallback, fallback), idle].join('\n'));
});

test('statusData: resolves configured model and effort before CLI defaults', t => {
  const f = fixture(t, { model: 'configured-model', effort: 'high' }); f.session();
  const s = f.read().session!;
  assert.deepEqual([s.model, s.effort, s.modelIsDefault, s.effortIsDefault], ['configured-model', 'high', false, false]);
  assert.equal(f.render(), [...sessionLines('claude', 'configured-model', 'high'), idle].join('\n'));
});

for (const action of ['new', 'restart', 'fallback'] as const) test(`statusData: active overrides and pending ${action}`, t => {
  const f = fixture(t, { model: 'configured-model', effort: 'low', rotate: { ...DEFAULT_ROTATE, windowTokens: 100_000, contextRatio: 0.75 } });
  const session = f.session();
  f.store.setAgentSessionOptions(session.id, { model: 'session-model', effort: 'max', pendingAction: action });
  f.store.setAgentSessionStatus(session.id, 'active', NOW);
  f.store.recordAgentTurn(session.id, 12_500, NOW);
  assert.deepEqual(f.read().session, { seat: null, kind: 'claude', model: 'session-model', effort: 'max', modelIsDefault: false,
    effortIsDefault: false, contextTokens: 12_500, windowTokens: 100_000, contextRatio: 0.75, status: 'active',
    createdAt: NOW - 1000, lastTurnAt: NOW, pendingAction: action });
  assert.equal(f.render(), [...sessionLines('claude', 'session-model', 'max', true, '约 13k / 100k（13%）', time(NOW), 75),
    `- 等着执行：${action === 'new' ? '换新会话' : action === 'fallback' ? '换到备用座位' : '重启 heya（换模型或档位）'}`, idle].join('\n'));
});

test('statusData: counts main messages and decisions, excludes handoffs, expired and task decisions', t => {
  const f = fixture(t), session = f.session();
  for (const [id, destination] of [['one', 'owner'], ['two', 'owner'], ['handoff', HANDOFF_OUTLET], ['queued', 'owner']])
    f.store.enqueueAgentRequest({ requestId: id, logical: 'main', destination, replyTo: id, content: 'message' }, NOW);
  f.store.transitionAgentRequests(['one', 'two', 'handoff'], 'sending', { batchId: 'batch', sessionRow: session.id }, NOW);
  const running = f.task(), waiting = f.task(), closing = f.task();
  f.store.setAgentTaskStatus(waiting.id, 'idle', NOW);
  f.store.setAgentTaskStatus(closing.id, 'closing', NOW);
  const taskSession = f.store.createAgentSession({ logical: `task:${running.id}`, kind: 'claude', agentName: 'heya-task',
    cwd: '/', tokenHash: '1'.repeat(64) }, NOW);
  for (const [row, logical, ttl] of [[session.id, 'main', 1000], [session.id, 'main', 0], [taskSession.id, `task:${running.id}`, 1000]] as const) {
    f.store.createApproval(`agent:${row}:${ttl}`, 'Bash', {}, 'owner', ttl, NOW);
    f.store.createAgentQuestion({ callId: `${row}:${ttl}`, logical, destination: 'owner', kind: 'ask',
      questions: [{ question: '问题', options: [], multiSelect: false }] }, ttl, NOW);
  }
  assert.deepEqual(f.read().turn, { inFlight: 2, queued: 1, approvals: 1, questions: 1 });
  assert.deepEqual(f.read().tasks, { running: 1, idle: 1, total: 3 });
  assert.equal(f.render(), [...sessionLines('claude', 'Claude 默认', 'Claude 默认'),
    '- 这一轮：在跑（2 条消息）；排队 1 条；待批审批 1 个；待答提问 1 个',
    '- 任务会话：1 个在做，1 个待命；/tasks 看列表'].join('\n'));
});

test('statusData: tasks in transition still display the task count line', t => {
  const f = fixture(t), task = f.task(); f.store.setAgentTaskStatus(task.id, 'stopping', NOW);
  assert.deepEqual(f.read().tasks, { running: 0, idle: 0, total: 1 });
  assert.equal(f.render(), ['**heya 状态**', '- 会话：还没有，发一条消息就会开一个', idle,
    '- 任务会话：0 个在做，0 个待命；/tasks 看列表'].join('\n'));
});

test('taskData: keeps raw titles, timestamps, directory and /tasks ordering and 24h selection', t => {
  const f = fixture(t), title = '`*_~|<>原题';
  const running = f.task(title, '/work/project///', 'codex', NOW - 2 * DAY);
  const recent = f.task('最近关闭', '/', 'claude', NOW - DAY);
  const old = f.task('过期关闭');
  f.store.setAgentTaskStatus(recent.id, 'closed', NOW - DAY);
  f.store.setAgentTaskStatus(old.id, 'stopped', NOW - DAY - 1);
  const rows = f.store.agentTasksSince(NOW - DAY), before = JSON.stringify(rows);
  const expected = [{ id: running.id, title, status: 'running', createdAt: NOW - 2 * DAY, endedAt: null, dir: 'project', kind: 'codex', seat: null, model: null, effort: null },
    { id: recent.id, title: '最近关闭', status: 'closed', createdAt: NOW - DAY, endedAt: NOW - DAY, dir: '/', kind: 'claude', seat: null, model: null, effort: null }];
  f.store.db.exec('PRAGMA query_only=ON');
  try { assert.deepEqual(taskData(rows), expected); }
  finally { f.store.db.exec('PRAGMA query_only=OFF'); }
  assert.equal(JSON.stringify(rows), before);
  const output = ['**任务会话**',
    `- #${running.id} 原题 — 在做，开始于 ${time(NOW - 2 * DAY)}，目录 project，codex`,
    `- #${recent.id} 最近关闭 — 已关闭，开始于 ${time(NOW - DAY)}，目录 /`].join('\n');
  assert.equal(taskList(rows, time), output);
  assert.equal(f.render('/tasks'), output);
});
