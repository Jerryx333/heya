// What a hosted task's state snapshot says it waits on, with the round it belongs to
// and the origin requests it answers, so the origin can drop a late one.
import { taskBackgroundInDb } from '../agent/task-background.ts';
import { taskPlan } from '../store/task-plans.ts';
import { cleanBackground, cleanTaskStep, type TaskStep } from './task-progress.ts';
import type { Store } from '../store/index.ts';
import { hostedWaitReason } from '../channels/app/task-wait-reason.ts';
import { waitObservation } from '../agent/task-wait-observation.ts';
import { taskLogical } from '../store/agent-tasks.ts';

export function hostedWaitFields(store: Store, taskId: number, live: boolean, step: Parameters<typeof hostedWaitReason>[4], name: string, now: number) {
  const task = store.agentTask(taskId);
  const waitReason = live && task ? hostedWaitReason(store, task, now, name, step) : undefined;
  const observed = waitReason && waitObservation(store, taskLogical(taskId));
  const waitRound = observed ? { sessionRow: observed.sessionRow, startGen: observed.startGen, turn: observed.turn, fallbackTurn: observed.turn === undefined ? observed.fallbackTurn : undefined } : undefined;
  const waitRefs = waitReason ? store.prepare(`SELECT h.ref FROM computer_heard h JOIN agent_requests r ON r.requestId=h.request
    WHERE h.task=? AND r.status IN ('sending','sent') ORDER BY r.rowid DESC LIMIT 200`).all(taskId).map(ref => ref.ref) : undefined;
  return { waitReason: waitReason ?? null, waitRound, waitRefs };
}

export function hostedTaskState(store: Store, row: { task: number; status: string; title: string; titlePending: number | null },
  taskStep: ((logical: string) => TaskStep | null) | undefined, name: string, now: number) {
  const live = row.status === 'running' || row.status === 'idle';
  const background = live ? cleanBackground(taskBackgroundInDb(store.db, { id: row.task, status: row.status }, now), now) ?? [] : [];
  const step = row.status === 'running' ? cleanTaskStep(taskStep?.(taskLogical(row.task))) : null;
  const refs = live ? store.prepare(`SELECT h.ref, r.status FROM computer_heard h JOIN agent_requests r ON r.requestId=h.request
    WHERE h.task=? AND r.status IN ('queued','sending','sent') ORDER BY r.rowid LIMIT 200`).all(row.task) : [];
  const startedRefs = refs.filter(ref => ref.status === 'sent').map(ref => ref.ref);
  const queuedRefs = refs.filter(ref => ref.status === 'queued' || ref.status === 'sending').map(ref => ref.ref);
  const ended = live ? store.prepare(`SELECT h.ref, r.status FROM computer_heard h JOIN agent_requests r ON r.requestId=h.request
    WHERE h.task=? AND r.status IN ('answered','uncertain','interrupted','withdrawn') ORDER BY r.updatedAt DESC, r.rowid DESC LIMIT 200`)
    .all(row.task) : [];
  const endedRefs = ended.map(ref => ref.ref);
  const withdrawnRefs = ended.filter(ref => ref.status === 'withdrawn').map(ref => ref.ref);
  return { status: row.status, step, startedRefs, queuedRefs, endedRefs, ...(withdrawnRefs.length ? { withdrawnRefs } : {}), ...hostedWaitFields(store, row.task, live, step, name, now),
    background, plan: taskPlan(store.db, row.task), scheduled: store.agentTaskHasOpenSchedule(row.task),
    ...(row.titlePending ? {} : { title: row.title }) };
}
