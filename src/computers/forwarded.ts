import { requestProvenance, type Store } from '../store/index.ts';
import { enqueue, outboxSending } from './outbox.ts';
import { peerMachine } from './machine.ts';
import type { TaskSendGate } from './outbound.ts';
import { canSendEnvelope, compatibility } from './compatibility.ts';
import type { HandoffDeps } from './handoff.ts';
import type { DatabaseSync } from 'node:sqlite';

// What the origin sent a computer for a task, and how far it got: queued in the
// outbox (待送达), stored by the other side (已送达, outbox.ts flush), a state snapshot says
// the task runs there (执行端确认在跑), or a report answered it (已答复). Before  a
// request was marked answered the moment its envelope was written, so it looked run at once.
export type ForwardedRow = { task: number; requestId: string; envelope: string; forwardedAt: number; lastRetryAt: number | null; autoRetryAt?: number | null; deliveredAt: number | null; startedAt: number | null; answeredAt: number | null; unsupportedAt: number | null };

const made = new WeakSet<DatabaseSync>();
export function forwardedTable(db: DatabaseSync): void {
  if (made.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS computer_forwarded (
    task INTEGER NOT NULL, requestId TEXT NOT NULL, envelope TEXT NOT NULL,
    forwardedAt INTEGER NOT NULL, deliveredAt INTEGER, startedAt INTEGER, answeredAt INTEGER, unsupportedAt INTEGER, lastRetryAt INTEGER, withdrawnAttachments TEXT, autoRetryAt INTEGER,
    PRIMARY KEY(task,requestId));`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_forwarded') WHERE name='unsupportedAt'").get())
    db.exec("ALTER TABLE computer_forwarded ADD COLUMN unsupportedAt INTEGER");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_forwarded') WHERE name='lastRetryAt'").get())
    db.exec("ALTER TABLE computer_forwarded ADD COLUMN lastRetryAt INTEGER");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_forwarded') WHERE name='withdrawnAttachments'").get())
    db.exec("ALTER TABLE computer_forwarded ADD COLUMN withdrawnAttachments TEXT");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_forwarded') WHERE name='autoRetryAt'").get())
    db.exec("ALTER TABLE computer_forwarded ADD COLUMN autoRetryAt INTEGER");
  made.add(db);
}

export function recordForwarded(db: DatabaseSync, task: number, requestId: string, envelope: string, now: number): void {
  forwardedTable(db);
  db.prepare(`INSERT INTO computer_forwarded(task,requestId,envelope,forwardedAt) VALUES (?,?,?,?)
    ON CONFLICT(task,requestId) DO UPDATE SET envelope=excluded.envelope,forwardedAt=excluded.forwardedAt,unsupportedAt=NULL,lastRetryAt=NULL`)
    .run(task, requestId, envelope, now);
}

// The other computer stored these envelopes (outbox flush's ack). Only ours have rows.
export function markForwardedDelivered(db: DatabaseSync, envelopeIds: readonly string[], now: number): void {
  if (!envelopeIds.length) return;
  forwardedTable(db);
  const update = db.prepare('UPDATE computer_forwarded SET deliveredAt=? WHERE envelope=? AND deliveredAt IS NULL');
  for (const id of envelopeIds) update.run(now, id);
}

// A state snapshot says the task runs on that computer: what was delivered before it is
// at work, not merely delivered. A report that already answered a row is left alone.
export function markForwardedStarted(db: DatabaseSync, task: number, now: number): void {
  forwardedTable(db);
  db.prepare('UPDATE computer_forwarded SET startedAt=? WHERE task=? AND deliveredAt IS NOT NULL AND startedAt IS NULL AND answeredAt IS NULL AND unsupportedAt IS NULL').run(now, task);
}

// New hosts name each request that actually reached its Claude/Codex turn.
export function applyForwardedRefs(db: DatabaseSync, task: number, started: unknown[], queued: unknown, ended: unknown, now: number): void {
  forwardedTable(db);
  const mark = db.prepare(`UPDATE computer_forwarded SET deliveredAt=COALESCE(deliveredAt,?), startedAt=?
    WHERE task=? AND requestId=? AND answeredAt IS NULL AND unsupportedAt IS NULL`);
  for (const ref of started.slice(0, 200)) if (typeof ref === 'string') mark.run(now, now, task, ref);
  if (Array.isArray(queued)) for (const ref of queued.slice(0, 200))
    if (typeof ref === 'string') mark.run(now, null, task, ref);
  if (Array.isArray(ended)) markForwardedAnswered(db, task, ended.slice(0, 200).filter(ref => typeof ref === 'string'), now);
}

// A report answered these requests (its `done` refs name the origin's requests).
export function markForwardedAnswered(db: DatabaseSync, task: number, requestIds: readonly string[], now: number): void {
  forwardedTable(db);
  const update = db.prepare(`UPDATE computer_forwarded SET answeredAt=?
    WHERE task=? AND requestId=? AND answeredAt IS NULL AND unsupportedAt IS NULL`);
  for (const id of requestIds) update.run(now, task, id);
}

export function forwardedRows(db: DatabaseSync, task: number): ForwardedRow[] {
  // A database that cannot be written and never had the table (the checkup's): nothing was sent from it.
  try { forwardedTable(db); } catch { /* Read-only checkup may still have the prior table. */ }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='computer_forwarded'").get()) return [];
  return (db.prepare('SELECT * FROM computer_forwarded WHERE task=? ORDER BY forwardedAt,rowid')
    .all(task) as ForwardedRow[]).map(row => ({ ...row, forwardedAt: Number(row.forwardedAt), deliveredAt: row.deliveredAt === null ? null : Number(row.deliveredAt),
      startedAt: row.startedAt === null ? null : Number(row.startedAt), answeredAt: row.answeredAt === null ? null : Number(row.answeredAt) }));
}

// Delivered there and neither started nor answered: for this long it still counts as a round on its way.
// Past it the task is the owner's (stuck: the other computer took the words and nothing came of them), and
// the row stops holding a halfway slot after SLOT_HOLD_MS (task-halfway.ts).
export const DELIVERY_WAIT_MS = 5 * 60_000;

// How far what was sent for a task has got, for the column rules and the settled check.
// `undeliveredAt`: when each request not yet stored by the other computer was handed to the outbox;
// `awaiting`: one was stored there, and no state snapshot or report has said anything of it yet;
// `started`: a state snapshot said the task runs there with one of them.
// `lostAt`: stored there, and DELIVERY_WAIT_MS on nothing has been heard of it (when the original request was queued).
export type ForwardedState = { undeliveredAt: number[]; awaiting: boolean; awaitingAt: number[]; started: boolean; lostAt: number[]; redelivering: boolean };
export function forwardedState(db: DatabaseSync, task: number, now: number): ForwardedState {
  const rows = forwardedRows(db, task).filter(row => row.answeredAt === null && row.unsupportedAt === null);
  const awaitingAt = rows.filter(row => row.deliveredAt !== null && row.startedAt === null && now - (row.autoRetryAt ?? row.forwardedAt) < DELIVERY_WAIT_MS).map(row => row.forwardedAt);
  return {
    undeliveredAt: rows.filter(row => row.deliveredAt === null).map(row => row.forwardedAt),
    awaiting: awaitingAt.length > 0, awaitingAt,
    redelivering: rows.some(row => row.startedAt === null && row.autoRetryAt != null && now - row.autoRetryAt < DELIVERY_WAIT_MS),
    started: rows.some(row => row.startedAt !== null),
    lostAt: rows.filter(row => row.deliveredAt !== null && row.startedAt === null && now - (row.autoRetryAt ?? row.forwardedAt) >= DELIVERY_WAIT_MS).map(row => row.autoRetryAt ?? row.forwardedAt),
  };
}
// Whether a round sent there is still on its way or at work (settled.ts).
export function forwardedPending(db: DatabaseSync, task: number, now: number): boolean {
  const state = forwardedState(db, task, now);
  return state.undeliveredAt.length > 0 || state.awaiting || state.started || state.lostAt.length > 0;
}
// The turn there ended (an idle state snapshot): what it had started is over, with or without a report.
export function markForwardedEnded(db: DatabaseSync, task: number, now: number): void {
  forwardedTable(db);
  db.prepare('UPDATE computer_forwarded SET answeredAt=? WHERE task=? AND startedAt IS NOT NULL AND answeredAt IS NULL AND unsupportedAt IS NULL').run(now, task);
}
// One request's row: what an ask sent there has come to (task-halfway.ts).
export function forwardedRow(db: DatabaseSync, task: number, requestId: string): ForwardedRow | undefined {
  return forwardedRows(db, task).find(row => row.requestId === requestId);
}
// The task came back (a refused move, a local rerun): nothing of the old delivery counts.
export function clearForwarded(db: DatabaseSync, task: number): void {
  forwardedTable(db);
  db.prepare('DELETE FROM computer_forwarded WHERE task=?').run(task);
}

// Shared by the action view and the mutation so a known dependency never offers Withdraw.
export function forwardedOutbox(db: DatabaseSync, id: string, task: number, machine: string | null) {
  if (outboxSending(db, id)) return undefined;
  const item = db.prepare("SELECT peer,json_extract(body,'$.kind') AS kind FROM computer_outbox WHERE id=?").get(id);
  if (!item || machine !== peerMachine(String(item.peer))) return undefined;
  const start = item.kind === 'start' || item.kind === 'start-exact';
  const dependent = start && !!db.prepare("SELECT 1 FROM computer_outbox WHERE id<>? AND peer=? AND json_extract(body,'$.task')=? LIMIT 1").get(id, item.peer!, task);
  return { start, dependent };
}

export function resolveForwarded(store: Store, id: string, action: 'retry' | 'drop', now: number, canQueue?: TaskSendGate) {
  const db = store.db;
  forwardedTable(db);
  return store.transaction(() => {
    const linked = db.prepare('SELECT task,requestId,deliveredAt,startedAt,answeredAt,unsupportedAt,withdrawnAttachments FROM computer_forwarded WHERE envelope=?')
      .get(id) as Pick<ForwardedRow, 'task' | 'requestId' | 'deliveredAt' | 'startedAt' | 'answeredAt' | 'unsupportedAt'> & { withdrawnAttachments: string | null } | undefined;
    if (!linked) return { status: 'not-found' } as const;
    const request = store.agentRequest(linked.requestId);
    if (!request || requestProvenance(request)?.kind !== 'owner') return { status: 'not-found' } as const;
    if (action === 'drop' && request.status === 'withdrawn')
      return { status: 'withdrawn', text: store.ownerRequestText(request), fields: store.attachmentFields(JSON.parse(linked.withdrawnAttachments ?? "[]") as string[], true) } as const;
    if (linked.answeredAt !== null || linked.unsupportedAt !== null || linked.startedAt !== null)
      return { status: 'sent' } as const;
    if (linked.deliveredAt !== null) {
      const machine = store.agentTask(linked.task)?.machine;
      const away = db.prepare('SELECT peer, epoch FROM computer_away WHERE task=?').get(linked.task);
      if (action !== 'retry' || !away || machine !== peerMachine(String(away.peer))) return { status: 'sent' } as const;
      const peer = String(away.peer), message = { task: linked.task, epoch: Number(away.epoch), kind: 'queue-now', ref: linked.requestId };
      if (!canQueue || !canQueue(peer, message)) return { status: 'computer-old' } as const;
      enqueue(db, peer, message, now);
      return { status: 'sending' } as const;
    }
    const item = forwardedOutbox(db, id, linked.task, store.agentTask(linked.task)?.machine ?? null);
    if (!item) return { status: 'sent' } as const;
    if (action === 'retry') {
      db.prepare('UPDATE computer_outbox SET at=? WHERE id=?').run(now, id);
      db.prepare('UPDATE computer_forwarded SET lastRetryAt=? WHERE envelope=?').run(now, id);
      return { status: 'sending' } as const;
    }
    // A follow-up cannot be delivered before the start envelope creates its remote task.
    if (item.dependent) return { status: 'dependent' } as const;
    if (item.start) db.prepare('DELETE FROM computer_away WHERE task=? AND remote IS NULL').run(linked.task);
    const ids = store.requestAttachmentIds(request.requestId);
    const text = store.ownerRequestText(request), fields = store.attachmentFields(ids, true);
    db.prepare('DELETE FROM computer_outbox WHERE id=?').run(id);
    db.prepare('UPDATE computer_forwarded SET answeredAt=?,withdrawnAttachments=? WHERE envelope=?').run(now, JSON.stringify(ids), id);
    db.prepare("UPDATE agent_requests SET status='queued' WHERE requestId=? AND status='answered'").run(request.requestId);
    if (store.withdrawAgentRequest(request.requestId, now) !== 'withdrawn') throw new Error('Forwarded withdrawal changed');
    if (forwardedPending(db, linked.task, now)) db.prepare("UPDATE agent_tasks SET status='running' WHERE id=? AND status='idle'").run(linked.task);
    return { status: 'withdrawn', text, fields } as const;
  });
}

// Only the executor can release a delivered message. Older peers implement
// manual queue-now, which can interrupt, so they must never receive this form.
export function redeliverForwarded(deps: Pick<HandoffDeps, 'store' | 'now' | 'peerStatus' | 'featuresOf' | 'judgeProtocol' | 'moving'>, canQueue: TaskSendGate): void {
  const { store } = deps, db = store.db, now = deps.now();
  forwardedTable(db);
  const candidates = store.prepare(`SELECT f.task, f.requestId, a.peer, a.epoch FROM computer_forwarded f
    JOIN computer_away a ON a.task=f.task JOIN agent_tasks t ON t.id=f.task AND t.machine='peer:'||a.peer
    WHERE t.status='idle' AND a.refused IS NULL AND f.deliveredAt IS NOT NULL AND f.startedAt IS NULL AND f.answeredAt IS NULL
      AND f.unsupportedAt IS NULL AND f.autoRetryAt IS NULL AND f.forwardedAt<=?
      AND NOT EXISTS (SELECT 1 FROM computer_forwarded active WHERE active.task=f.task
        AND active.startedAt IS NOT NULL AND active.answeredAt IS NULL AND active.unsupportedAt IS NULL)`)
    .all(now - DELIVERY_WAIT_MS) as { task: number; requestId: string; peer: string; epoch: number }[];
  for (const row of candidates) {
    if (deps.moving?.(row.task)) continue;
    const status = deps.peerStatus?.(row.peer);
    if (status && (deps.judgeProtocol ?? compatibility)(status) !== 'compatible') continue;
    const message = { task: row.task, epoch: row.epoch, kind: 'queue-now', ref: row.requestId, automatic: true };
    if (!canSendEnvelope(status ? status.features ?? [] : deps.featuresOf?.(row.peer), message)) continue;
    store.transaction(() => {
      if (!canQueue(row.peer, message)) return;
      if (!store.prepare('UPDATE computer_forwarded SET autoRetryAt=? WHERE task=? AND requestId=? AND autoRetryAt IS NULL')
        .run(now, row.task, row.requestId).changes) return;
      enqueue(db, row.peer, message, now);
    });
  }
}
