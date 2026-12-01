// a stand-in for a task on another computer is asked where it stopped from here, where its
// report is kept. The router used to return on the peer branch before the ask ran, so nothing asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { Store, type AgentTask } from '../src/store/index.ts';

test('a stand-in for another computer is asked where it stopped before it is forwarded', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-peer-halfway-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const forwarded: number[] = [], asked: number[] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 1_000, log: () => {},
    halfway: task => { asked.push(task.id); },
    herdr: { async prompt() {}, async getAgent() { return undefined; }, async sendKeys() {} } as never,
    sessions: { async ensure() { return { state: 'busy' } as never; } },
    away: {
      forward(task: AgentTask) { forwarded.push(task.id); },
      action() { return { status: 'idle' }; },
    } });
  const task = store.createAgentTask({ title: 'away', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1_000);
  store.setAgentTaskStatus(task.id, 'idle', 1_000);
  await router.pump();
  assert.deepEqual(asked, [task.id], 'the ask runs on the Mac that keeps the report');
  assert.ok(forwarded.includes(task.id), 'and the question still goes over');
  // A turn under way is not asked; only an idle stand-in is.
  store.setAgentTaskStatus(task.id, 'running', 1_000);
  await router.pump();
  assert.deepEqual(asked, [task.id]);
});

test('a forwarded background ask with no confirmation ages out', async t => {
  const { halfwayAskedAt } = await import('../src/channels/app/task-halfway.ts');
  const { recordForwarded } = await import('../src/computers/forwarded.ts');
  const { QUIET_STUCK_MS } = await import('../src/channels/app/task-columns.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-peer-ask-clock-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const at = 10_000;
  const task = store.createAgentTask({ title: 'away', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', at);
  const request = store.dispatchableAgentRequests(`task:${task.id}`)[0]!;
  store.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(request.requestId);
  halfwayAskedAt(store, task.id, at);
  store.prepare('INSERT INTO agent_task_halfway_asked VALUES (?,?,?)').run(task.id, request.requestId, at);
  recordForwarded(store.db, task.id, request.requestId, 'ask', at);
  assert.equal(halfwayAskedAt(store, task.id, at + QUIET_STUCK_MS - 1), 0);
  assert.equal(halfwayAskedAt(store, task.id, at + QUIET_STUCK_MS), at);
});

test('撤回的追问保留本段的一次额度，满 30 分钟升级', async () => {
  const { halfwayAskedAt, halfwayRequestOpen, halfwaySlotsUsed } = await import('../src/channels/app/task-halfway.ts');
  const { openTaskColumns, QUIET_STUCK_MS } = await import('../src/channels/app/task-columns.ts');
  const { columnsSwitchedAt } = await import('../src/store/task-destinations.ts');
  const store = new Store(':memory:');
  try {
    const at = 100_000;
    columnsSwitchedAt(store.db, at - 2);
    const { id } = store.createAgentTask({ title: 'away', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', at - 2);
    store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${id}`);
    store.setAgentTaskStatus(id, 'idle', at - 1);
    store.reportAgentTask('unclear', [], id, '停在这里', 'answered', at - 1);
    halfwayAskedAt(store, id, at);
    assert.ok(store.sendAgentTask(id, 'Heya 自动追问', at));
    const ref = `task:${id}:2`;
    store.prepare("UPDATE agent_requests SET status='withdrawn' WHERE requestId=?").run(ref);
    store.prepare('INSERT INTO agent_task_halfway_asked VALUES (?,?,?)').run(id, ref, at);
    store.setAgentTaskStatus(id, 'idle', at);
    assert.equal(halfwayRequestOpen(store, id), true);
    assert.deepEqual(openTaskColumns(store.db, at + QUIET_STUCK_MS - 1)[0]?.result, { column: 'waiting', reason: 'asking' });
    assert.deepEqual(openTaskColumns(store.db, at + QUIET_STUCK_MS)[0]?.result, { column: 'you', reason: 'halfway' });
    const { recordForwarded } = await import('../src/computers/forwarded.ts');
    recordForwarded(store.db, id, ref, 'ask', at);
    assert.equal(halfwaySlotsUsed(store, at), 0);
    assert.ok(store.sendAgentTask(id, '继续', at + QUIET_STUCK_MS + 1));
    assert.equal(halfwayRequestOpen(store, id), false);
  } finally { store.close(); }
});
