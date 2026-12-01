import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AgentRouter } from '../src/agent/router.ts';
import { openTaskColumns } from '../src/channels/app/task-columns.ts';
import { DELIVERY_WAIT_MS } from '../src/computers/forwarded.ts';
import { Store, taskLogical } from '../src/store/index.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-redelivery-')), path = join(home, 'heya.db');
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  let store = new Store(path), now = 1_000_000, attempts = 0;
  const task = store.createAgentTask({ title: '排队任务', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '排队消息', now);
  const logical = taskLogical(task.id), request = store.queuedAgentRequests(logical)[0]!.requestId;
  const keys: string[][] = [];
  const startRouter = () => new AgentRouter({ home, store, ownerUserId: 'owner', now: () => now, log: () => {},
    herdr: { prompt: async () => {}, getAgent: async () => undefined, sendKeys: async (_name, pressed) => { keys.push(pressed); } },
    sessions: { ensure: async () => { attempts++; return { state: 'offline' }; } } });
  let router = startRouter();
  t.after(async () => {
    router.close(); await router.drain(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
  });
  return {
    task, logical, request, keys, now: () => now, attempts: () => attempts, advance: (ms: number) => { now += ms; },
    get store() { return store; }, get router() { return router; },
    restart() { router.close(); store.close(); store = new Store(path); router = startRouter(); },
    retriedAt: () => store.prepare('SELECT autoRetryAt FROM agent_requests WHERE requestId=?').get(request)?.autoRetryAt,
    column: () => openTaskColumns(store.db, now).find(row => row.id === task.id)?.result,
  };
}

test('空闲任务超时后放开队列，只重送一次，重启后仍从重送时刻计时', async t => {
  const f = fixture(t);
  f.store.setAgentTaskStatus(f.task.id, 'idle', f.now());
  f.store.holdAgentQueue(f.logical, f.now());
  assert.equal(f.retriedAt(), null);
  f.advance(DELIVERY_WAIT_MS - 1);
  await f.router.pump();
  assert.equal(f.attempts(), 0);
  f.advance(1);
  await f.router.pump();
  const retryAt = f.now();
  assert.equal(f.retriedAt(), retryAt);
  assert.equal(f.attempts(), 1);
  assert.equal(f.store.agentQueueHeld(f.logical), false);
  assert.deepEqual(f.column(), { column: 'waiting', reason: 'undelivered' });
  f.restart();
  f.store.setAgentTaskStatus(f.task.id, 'idle', f.now());
  f.advance(DELIVERY_WAIT_MS - 1);
  assert.deepEqual(f.column(), { column: 'waiting', reason: 'undelivered' });
  f.advance(1);
  await f.router.pump();
  assert.equal(f.retriedAt(), retryAt);
  assert.deepEqual(f.column(), { column: 'you', reason: 'undelivered' });
});

test('自动重送遇到 running、sending 或 sent 时既不放开队列也不打断', async t => {
  const f = fixture(t);
  f.store.holdAgentQueue(f.logical, f.now());
  f.store.enqueueAgentRequest({ requestId: 'active-turn', logical: f.logical, replyTo: f.logical, destination: 'app', content: '上一轮' }, f.now());
  f.advance(DELIVERY_WAIT_MS);
  assert.equal(await f.router.queueNow(f.request, true), undefined, 'running 状态自己就足以阻止重送');
  for (const status of ['sending', 'sent']) {
    f.store.setAgentTaskStatus(f.task.id, 'idle', f.now());
    f.store.prepare("UPDATE agent_requests SET status=?, batchId='active-batch' WHERE requestId=?").run(status, 'active-turn');
    assert.equal(await f.router.queueNow(f.request, true), undefined);
    assert.equal(f.store.agentRequest('active-turn')?.status, status);
    assert.equal(f.store.agentQueueHeld(f.logical), true);
  }
  assert.equal(f.retriedAt(), null);
  assert.deepEqual(f.keys, []);
});

test('旧数据库没有重送列时仍可读取分栏，打开后迁移并自动重送', async t => {
  const f = fixture(t);
  f.store.setAgentTaskStatus(f.task.id, 'idle', f.now());
  f.store.db.exec('ALTER TABLE agent_requests DROP COLUMN autoRetryAt');
  f.advance(DELIVERY_WAIT_MS);
  assert.deepEqual(f.column(), { column: 'you', reason: 'undelivered' });
  f.restart();
  await f.router.pump();
  assert.equal(f.retriedAt(), f.now());
  assert.deepEqual(f.column(), { column: 'waiting', reason: 'undelivered' });
});
