import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskColumn, deliveryFacts, type TaskFacts } from '../src/channels/app/task-columns.ts';
import { Store } from '../src/store/index.ts';

const H = 3_600_000;
const base = (now: number, extra: Partial<TaskFacts>): TaskFacts => ({ status: 'running', card: false, reportAt: 0, ownerSpokeSince: false, asks: false, does: false,
  incomplete: false, work: [], dirWait: false, scheduled: false, lastActivity: 0, halfwayAsked: false, executing: false, undelivered: false, legacy: false, now, ...extra });

test('executing turn, quiet 3h, with a stale background command', () => {
  const now = 10 * H;
  for (const age of [0.75 * H, 3 * H]) {
    const f = base(now, { executing: true, lastActivity: now - 3 * H, work: [{ startedAt: now - age, label: 'sleep' }] });
    assert.deepEqual(taskColumn(f), { column: 'you', reason: age === 3 * H ? 'long-command' : 'quiet-stuck' });
  }
  const g = base(now, { executing: true, lastActivity: now - 3 * H, work: [] });
  assert.deepEqual(taskColumn(g), { column: 'you', reason: 'quiet-stuck' });
});

test('owner message just queued on an idle task', () => {
  const root = mkdtempSync(join(tmpdir(), 'heya-columns-'));
  const store = new Store(join(root, 'heya.db'));
  try {
    const { id } = store.createAgentTask({ title: 't', cwd: root, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => `做任务 #${id}`);
    store.setAgentTaskStatus(id, 'idle', Date.now());
    for (const r of store.dispatchableAgentRequests(`task:${id}`)) store.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(r.requestId);
    const now = Date.now();
    assert.ok(store.sendAgentTask(id, '继续', now, { requestId: 'owner:x', text: '继续' }));
    const d = deliveryFacts(store.db, store.agentTask(id)!, now + 1000);
    assert.deepEqual(taskColumn(base(now + 1000, { status: 'idle', ...d })), { column: 'running', reason: 'running' });
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a fresh done supersedes older background snapshots but preserves newer work', () => {
  const now = 10 * H;
  const f = base(now, { status: 'idle', destination: 'done', doneAt: now - H, reportAt: now - H,
    work: [{ startedAt: now - 3 * H, activeAt: now - 2 * H }] });
  assert.deepEqual(taskColumn(f), { column: 'done', reason: 'done' });
  assert.deepEqual(taskColumn({ ...f, work: [...f.work, { startedAt: now - 1 }] }), { column: 'running', reason: 'background' });
  assert.deepEqual(taskColumn({ ...f, scheduled: true }), { column: 'waiting', reason: 'scheduled' });
});

test('presentation is constrained by the final column, including autopilot holds', async () => {
  const { taskColumnPresentation } = await import('../src/channels/app/task-columns.ts');
  assert.deepEqual(taskColumnPresentation({ column: 'waiting', reason: 'autopilot-held' }, true),
    { column: 'waiting', columnReason: 'autopilot-held', icon: 'clock', badge: 'autopilot-held' });
  assert.deepEqual(taskColumnPresentation({ column: 'running', reason: 'child' }, true),
    { column: 'running', columnReason: 'child', icon: 'spinner', badge: null });
  assert.equal(taskColumnPresentation({ column: 'done', reason: 'done' }).icon, 'check');
});

for (const transition of ['same epoch', 'new epoch', 'non-live snapshot'] as const)
test(`peer done compares local receipts per background item (${transition})`, async () => {
  const { applyStateSnapshot, answerReportedRequests } = await import('../src/computers/handoff-delivery.ts');
  const { ensureTaskSteps } = await import('../src/computers/task-progress.ts');
  const { taskBackgroundInDb } = await import('../src/agent/task-background.ts');
  const { currentBackground } = await import('../src/channels/app/task-columns.ts');
  const { taskDestinationRow } = await import('../src/store/task-destinations.ts');
  const { handoffTables } = await import('../src/computers/handoff-tables.ts');
  const store = new Store(':memory:');
  try {
    const now = 10 * H;
    const task = store.createAgentTask({ title: 'peer', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', now - 100);
    ensureTaskSteps(store);
    handoffTables(store);
    store.prepare('INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,?,?,?)').run(task.id, 'B', 1, now - 100);
    const legacy = { kind: 'command', label: '无活动时间', startedAt: now + H };
    const active = { kind: 'command', label: '有活动时间', startedAt: now - H, activeAt: now - 60_000 };
    let epoch = 1;
    const state = (at: number, background: unknown[], status = 'idle') => applyStateSnapshot(store, task.id, 'B',
      { epoch, status, background } as never, at);
    const facts = (at: number) => base(at, { status: 'idle', destination: 'done', doneAt: taskDestinationRow(store.db, task.id)?.at, remoteBackground: true,
      work: taskBackgroundInDb(store.db, { ...task, status: 'idle' }, at) });
    const current = (at: number) => currentBackground(facts(at)).map(item => item.label);
    state(now - 10, [active, legacy]);
    answerReportedRequests(store, task.id, { destination: { value: 'done' } } as never, now);
    if (transition === 'new epoch') {
      epoch++;
      store.prepare('UPDATE computer_away SET epoch=? WHERE task=?').run(epoch, task.id);
      assert.deepEqual(facts(now + 1).work, []);
    }
    if (transition === 'non-live snapshot') {
      state(now + 1, [legacy, active], 'closed');
      assert.deepEqual(facts(now + 1).work, []);
      state(now + 2, [], 'closed');
    }
    state(now + 10, [legacy, active]);
    assert.deepEqual(taskColumn(facts(now + 10)), { column: 'done', reason: 'done' });
    assert.deepEqual(current(now + 10), []);
    state(now + 15, [legacy, legacy, active]);
    assert.deepEqual(current(now + 15), [legacy.label]);
    state(now + 20, [legacy, { ...active, activeAt: active.activeAt + 1 }]);
    assert.deepEqual(current(now + 20), [active.label]);
    assert.deepEqual(taskColumn(facts(now + 20)), { column: 'running', reason: 'background' });
    state(now + 30, [active, { ...legacy, startedAt: legacy.startedAt + 1 }]);
    assert.deepEqual(current(now + 30), [active.label, legacy.label]);
    state(now + 40, []);
    state(now + 50, [active]);
    assert.deepEqual(current(now + 50), [active.label]);
  } finally { store.close(); }
});
