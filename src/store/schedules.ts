import type { ScheduleAdd, ScheduleRule } from '../agent/schedules.ts';
import { redact } from '../security/redact.ts';
import { taskSafeguard } from './task-safeguards.ts';
import { taskLogical } from './agent-tasks.ts';
import type { Store } from './index.ts';

// Schedules the agents set (agent_schedules, agent_schedule_runs) and the config's jobs' runs (schedule_runs),
// as Store's methods of the same names.
export type AgentSchedule = ScheduleAdd & { id: number; ownerWords: string | null; destination: string; task: number | null; createdAt: number; cancelledAt: number | null; doneAt: number | null; missedAt: number | null; watchExpiresAt?: number | null; watchQuestion?: string | null };

export function agentSchedules(store: Store): AgentSchedule[] {
  return (store.prepare('SELECT *,watchUntil AS until,watchDays AS days FROM agent_schedules WHERE cancelledAt IS NULL ORDER BY id').all() as unknown as (Omit<AgentSchedule, 'rule'> & { rule: string })[])
    .map(row => ({ ...row, rule: JSON.parse(row.rule) as ScheduleRule }));
}
export function agentScheduleRuns(store: Store): { scheduleId: number; date: string }[] {
  return store.prepare('SELECT scheduleId,date FROM agent_schedule_runs').all() as { scheduleId: number; date: string }[];
}
export function activeAgentScheduleCount(store: Store): number { return Number(store.prepare('SELECT count(*) AS n FROM agent_schedules WHERE cancelledAt IS NULL AND doneAt IS NULL').get()!.n); }
// Whether one task has an unfinished schedule of its own: settledView asks this per
// task instead of reading the whole table each pass.
export function agentTaskHasOpenSchedule(store: Store, taskId: number): boolean {
  return store.prepare('SELECT 1 FROM agent_schedules WHERE task=? AND cancelledAt IS NULL AND doneAt IS NULL LIMIT 1').get(taskId) !== undefined;
}
// Open schedules at most (was 20).
export const SCHEDULE_LIMIT = 50;
export function createAgentSchedule(store: Store, add: ScheduleAdd, ownerWords: string | null, destination: string, now: number, task: number | null = null): number | undefined {
  return store.transaction(() => {
    if (store.activeAgentScheduleCount() >= SCHEDULE_LIMIT) return;
    return Number(store.prepare('INSERT INTO agent_schedules(title,rule,prompt,ownerWords,destination,createdAt,task,watchUntil,watchDays,watchExpiresAt) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(redact(add.title), JSON.stringify(add.rule), redact(add.prompt), ownerWords === null ? null : redact(ownerWords), destination, now, task, add.until ? redact(add.until) : null, add.until ? add.days ?? 30 : null, add.until ? now + (add.days ?? 30) * 86_400_000 : null).lastInsertRowid);
  });
}
// `task`: only one that task set.
export function cancelAgentSchedule(store: Store, id: number, now: number, task?: number): boolean {
  return store.prepare(`UPDATE agent_schedules SET cancelledAt=? WHERE id=? AND cancelledAt IS NULL${task === undefined ? '' : ' AND task=?'}`)
    .run(now, id, ...(task === undefined ? [] : [task])).changes === 1;
}
export function missAgentSchedule(store: Store, id: number, now: number): void {
  store.prepare('UPDATE agent_schedules SET doneAt=?,missedAt=? WHERE id=? AND cancelledAt IS NULL AND doneAt IS NULL').run(now, now, id);
}
// `main`: what the main session gets instead when the schedule's task is no longer open.
export function deliverAgentSchedule(store: Store, id: number, date: string, content: string, now: number, main?: string): boolean {
  return store.transaction(() => {
    const row = store.prepare('SELECT * FROM agent_schedules WHERE id=? AND cancelledAt IS NULL AND doneAt IS NULL').get(id);
    if (!row || store.prepare('INSERT OR IGNORE INTO agent_schedule_runs(scheduleId,date) VALUES (?,?)').run(id, date).changes !== 1) return false;
    const requestId = `later:${id}:${date}`, destination = row.destination as string;
    // A task's own runs go to that task while it is open, else to the main session.
    const task = row.task == null ? undefined : store.agentTask(Number(row.task));
    const oneShot = Object.keys(JSON.parse(row.rule as string)).some(key => key === 'at' || key === 'after');
    if (task && taskSafeguard(store.db, task.id)) {
      if (oneShot) missAgentSchedule(store, id, now);
      return false;
    }
    if (task && (task.status === 'running' || task.status === 'idle')) {
      const logical = taskLogical(task.id), held = store.agentQueueHeld(logical);
      store.prepare(`UPDATE agent_tasks SET status=${held ? 'status' : "'running'"},turns=turns+1,updatedAt=? WHERE id=?`).run(now, task.id);
      store.enqueueAgentRequest({ requestId, logical, destination: task.outlet, replyTo: logical, content: redact(content), provenance: { kind: 'later', id } }, now);
    } else {
      store.recordDestination(requestId, destination);
      store.enqueueAgentRequest({ requestId, logical: 'main', destination, replyTo: requestId, content: redact(row.task == null ? content : main ?? content), provenance: { kind: 'later', id } }, now);
    }
    if (oneShot) store.prepare('UPDATE agent_schedules SET doneAt=? WHERE id=?').run(now, id);
    return true;
  });
}
export function scheduleRuns(store: Store): { jobId: string; date: string }[] {
  return store.prepare('SELECT jobId,date FROM schedule_runs').all() as { jobId: string; date: string }[];
}
export function claimSchedule(store: Store, jobId: string, date: string): boolean {
  return store.prepare('INSERT OR IGNORE INTO schedule_runs VALUES (?,?)').run(jobId, date).changes === 1;
}
