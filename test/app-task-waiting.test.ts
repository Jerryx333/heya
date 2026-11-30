import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, type AgentSchedule } from '../src/store/index.ts';
import { taskData } from '../src/agent/tasks.ts';
import { tasksJson } from '../src/channels/app/task-routes.ts';
import { waitingFor } from '../src/channels/app/task-waiting.ts';
import type { AppChannel } from '../src/channels/app/index.ts';

// 在等别的 says what for and when it looks again.
const HOUR = 3_600_000, NOW = Date.parse('2026-11-15T05:00:00Z');
const row = (id: number, task: number, rule: AgentSchedule['rule'], over: Partial<AgentSchedule> = {}): AgentSchedule =>
  ({ id, task, title: `定时 ${id}`, rule, prompt: 'P', ownerWords: null, destination: 'owner', createdAt: 0, cancelledAt: null, doneAt: null, missedAt: null, ...over });

test('the soonest open schedule of the task, with its time', () => {
  const rows = [row(1, 7, { daily: '20:00' }), row(2, 7, { at: '2026-11-15 09:00' }), row(3, 8, { at: '2026-11-15 06:00' }),
    row(4, 7, { at: '2026-11-15 06:00' }, { doneAt: 1 }), row(5, 7, { at: '2026-11-15 07:00' }, { cancelledAt: 1 })];
  assert.deepEqual(waitingFor(rows, [], 7, 'UTC', NOW), { title: '定时 2', at: NOW + 4 * HOUR });
  assert.equal(waitingFor(rows, [], 9, 'UTC', NOW), undefined);
});

test('a daily one that ran today comes tomorrow; one after a task names the task', () => {
  const daily = [row(1, 7, { daily: '06:00' })];
  assert.equal(waitingFor(daily, [], 7, 'UTC', NOW)?.at, NOW + HOUR);
  assert.equal(waitingFor(daily, [{ scheduleId: 1, date: '2026-11-15' }], 7, 'UTC', NOW)?.at, NOW + 25 * HOUR);
  assert.deepEqual(waitingFor([row(2, 7, { after: 876 })], [], 7, 'UTC', NOW), { title: '定时 2', after: 876 });
  assert.equal(waitingFor([row(2, 7, { after: 876 }), row(3, 7, { weekly: 'Mon 10:00' })], [], 7, 'UTC', NOW)?.title, '定时 3');
  assert.equal(waitingFor([row(4, 7, { weekly: 'mon 10:00' })], [], 7, 'UTC', NOW), undefined); // a bad rule is skipped, not thrown
});

test('the list sends waitingFor only for a task in 在等别的', t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const make = (title: string) => {
    const task = store.createAgentTask({ title, cwd: '/nonexistent', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '', NOW - HOUR);
    // Its first words went into a turn that ended: a request left queued for an hour is its own case.
    store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
    store.setAgentTaskStatus(task.id, 'idle', NOW - HOUR); return task.id;
  };
  const waits = make('等苹果回信'), plain = make('没排定时');
  store.createAgentSchedule({ title: '看苹果回信', rule: { at: '2026-11-16 10:00' }, prompt: 'P' }, null, 'owner', NOW - HOUR, waits);
  const app = { store, now: () => NOW, log: () => {}, options: { timezone: 'UTC', taskData: () => taskData(store.openAgentTasks(), () => null) } } as unknown as AppChannel;
  const rows = tasksJson(app).tasks as { id: number; column?: string; waitingFor?: unknown }[];
  const get = (id: number) => rows.find(item => item.id === id)!;
  assert.equal(get(waits).column, 'waiting');
  assert.deepEqual(get(waits).waitingFor, { title: '看苹果回信', at: Date.parse('2026-11-16T10:00:00Z') });
  assert.notEqual(get(plain).column, 'waiting');
  assert.equal(get(plain).waitingFor, undefined);
});
