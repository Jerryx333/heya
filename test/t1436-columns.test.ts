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
