import { finishWatchRuns } from '../store/schedule-watch.ts';
import { taskReportId } from '../store/agent-tasks.ts';
import type { Envelope } from './outbox.ts';
import { applyForwardedRefs, forwardedTable, forwardedRows, markForwardedAnswered, markForwardedEnded, markForwardedStarted } from './forwarded.ts';
import { snapshotWaitReason } from './task-wait-state.ts';
import { saveTaskStep } from './task-progress.ts';
import { redact } from '../security/redact.ts';
import { taskLogical, type Store } from '../store/index.ts';
import { TASK_DESTINATION_NOTE_MAX, TASK_DESTINATIONS, type TaskDestination } from '../store/task-destinations.ts';

// Applying what a computer reports at the origin, kept out of handoff.ts (at its line
// limit): which of the origin's requests a report answers, the destination it carries, and
// what a state snapshot says about a task really running there.

// A report's `done` refs name the origin's own requests. Their rows are answered here (they stop
// looking on their way and free a halfway slot), and the destination that came with the report is
// stored with the turn it belongs to, so it goes stale exactly as one reported here would.
// Returns that turn's row; a self-wakeup continues the latest answered turn (0 if none).
export function answerReportedRequests(store: Store, taskId: number, e: Envelope, now: number): number | undefined {
  let answered = (Array.isArray(e.done) ? e.done : []).filter((ref): ref is string => typeof ref === 'string');
  // An older computer that names no ref (its start was heya's, not the owner's): the report still
  // concludes one turn, so the oldest forwarded request is answered, not left looking in flight.
  if (!answered.length) {
    // Only the start: a later message always carries its ref, and a turn the task there began on its own (a
    // schedule) must not answer what the owner has just sent ().
    const start = forwardedRows(store.db, taskId).find(row => row.answeredAt === null && row.unsupportedAt === null && row.requestId === `${taskLogical(taskId)}:1`);
    if (start) answered = [start.requestId];
  }
  const marks = answered.map(() => '?').join(',');
  const rows = answered.length ? store.prepare(`SELECT rowid AS round FROM agent_requests WHERE logical=? AND requestId IN (${marks})`)
    .all(taskLogical(taskId), ...answered) as { round: number }[] : [];
  // No refs after the start was answered: background/scheduled work continues the last
  // answered turn. Never adopt a newer in-flight owner message as this report's turn.
  if (!answered.length) forwardedTable(store.db);
  const lastAnswered = !answered.length ? store.prepare(`SELECT r.rowid AS round FROM agent_requests r
    WHERE r.logical=? AND r.status='answered'
      AND NOT EXISTS (SELECT 1 FROM computer_forwarded f
        WHERE f.task=? AND f.requestId=r.requestId AND f.answeredAt IS NULL)
    ORDER BY r.rowid DESC LIMIT 1`).get(taskLogical(taskId), taskId) as { round: number } | undefined : undefined;
  const round = answered.length ? (rows.length ? Math.max(...rows.map(row => Number(row.round))) : undefined)
    : Number(lastAnswered?.round ?? 0);
  const own = answered.filter(id => store.agentRequest(id)?.logical === taskLogical(taskId));
  const source = typeof e.source === 'string' && e.source ? e.source : `computer:${e.from}:${e.id}`;
  finishWatchRuns(store, own, taskReportId(source), String(e.text ?? ''), now);
  markForwardedAnswered(store.db, taskId, answered, now);
  const said = e.destination as { value?: unknown; note?: unknown; item?: unknown } | undefined;
  if (said && TASK_DESTINATIONS.includes(said.value as TaskDestination)) {
    const note = typeof said.note === 'string' ? Array.from(redact(said.note).trim()).slice(0, TASK_DESTINATION_NOTE_MAX).join('') : '';
    const item = typeof said.item === 'string' ? Array.from(redact(said.item).trim()).slice(0, TASK_DESTINATION_NOTE_MAX).join('') : '';
    store.setTaskDestination(taskId, said.value as TaskDestination, note, now, round, item);
  }
  return round;
}

// A state snapshot from the computer running the task: its step and background, the schedule
// flag (an external destination counts only while it has one), and that what was delivered is
// at work when it says running.
export function applyStateSnapshot(store: Store, taskId: number, from: string, e: Envelope, now: number): void {
  const live = e.status === 'running' || e.status === 'idle';
  saveTaskStep(store, taskId, from, Number(e.epoch), e.status === 'running' ? e.step : null, live ? e.background : null, now,
    typeof e.scheduled === 'boolean' ? e.scheduled : null, 'waitReason' in e ? (live ? snapshotWaitReason(store, taskId, from, e) ?? null : null) : undefined, e.waitRound);
  if (live && Array.isArray(e.startedRefs)) applyForwardedRefs(store.db, taskId, e.startedRefs, e.queuedRefs, e.endedRefs, now);
  else if (e.status === 'running') markForwardedStarted(store.db, taskId, now);
  else if (e.status === 'idle') markForwardedEnded(store.db, taskId, now);
}
