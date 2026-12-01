import type { TaskSendGate } from './outbound.ts';
import type { Store } from '../store/index.ts';
import { refuseTaskPin } from '../store/task-pins.ts';
import { forwardedTable } from './forwarded.ts';
import { canSend, kindInfo } from './compatibility.ts';
import { acked, enqueue, SEEN_MS, type Envelope } from './outbox.ts';

export const compatibilitySource = 'computer-compatibility:';

export function receiveUnknown(store: Store, from: string, e: Envelope, now: number,
  features: readonly string[] | undefined, log: (line: string) => void, canQueue: TaskSendGate): void {
  log(JSON.stringify({ kind: e.kind.slice(0, 100), id: e.id.slice(0, 100), device: from.slice(0, 100), epoch: e.epoch }));
  if (canSend(features, 'unsupported') && canQueue(from, { ...e, kind: 'unsupported' })) enqueue(store.db, from, {
    task: e.task, epoch: e.epoch, kind: 'unsupported', originalId: e.id, originalKind: e.kind, reason: 'unknown-kind',
  }, now);
}

export function applyUnsupported(store: Store, peer: string, e: Envelope, now: number, log: (line: string) => void): void {
  if (e.reason !== 'unknown-kind' || typeof e.originalId !== 'string' || typeof e.originalKind !== 'string' || e.originalKind === 'unsupported') return;
  failEnvelope(store, peer, { id: e.originalId, kind: e.originalKind, task: e.task, epoch: e.epoch }, now, log);
}

function failEnvelope(store: Store, peer: string, e: Envelope, now: number, log: (line: string) => void): void {
  // A queue created by the previous daemon lacks the association until first sent here.
  store.prepare(`INSERT OR IGNORE INTO computer_sent(peer,id,task,epoch,kind,at)
    SELECT peer,id,json_extract(body,'$.task'),json_extract(body,'$.epoch'),json_extract(body,'$.kind'),at
    FROM computer_outbox WHERE peer=? AND id=? AND json_extract(body,'$.kind')<>'unsupported'`).run(peer, e.id);
  const original = store.prepare(`UPDATE computer_sent SET failed=1
    WHERE peer=? AND id=? AND kind=? AND task=? AND epoch=? AND failed=0 AND at>=? RETURNING id`)
    .get(peer, e.id, e.kind, e.task, e.epoch, now - SEEN_MS);
  if (!original) {
    if (e.kind === 'unsupported') acked(store.db, peer, [e.id]);
    return;
  }
  acked(store.db, peer, [e.id]);
  const info = kindInfo(e.kind);
  const message = `对方版本太旧，没能处理 ${info?.name ?? '这条跨电脑消息'}`;
  if (e.task === 0) {
    if (e.kind === 'pause') store.prepare('UPDATE pause_sent2 SET acked=2 WHERE peer=? AND id=?').run(peer, e.id);
    if (e.kind === 'setting') store.prepare('UPDATE setting_sent SET acked=2 WHERE peer=? AND id=?').run(peer, e.id);
    log(message);
    return;
  }
  const outgoing = info?.direction !== 'origin';
  const row = (outgoing
    ? store.prepare(`SELECT a.task FROM computer_away a JOIN agent_tasks t ON t.id=a.task
        WHERE a.peer=? AND a.task=? AND a.epoch=? AND t.machine='peer:'||a.peer AND a.refused IS NULL`).get(peer, e.task, e.epoch)
    : store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=? AND epoch=? AND epoch>=0').get(peer, e.task, e.epoch)) as { task: number } | undefined;
  const start = isStart(e);
  if (start) discardStartFollowers(store, peer, e, now);
  if (!row) return;
  forwardedTable(store.db);
  const failed = store.prepare('UPDATE computer_forwarded SET unsupportedAt=? WHERE task=? AND envelope=? RETURNING requestId').get(now, row.task, e.id);
  if (failed?.requestId) store.prepare('INSERT OR IGNORE INTO computer_done(task,ref) VALUES (?,?)').run(row.task, failed.requestId);
  if (start) stopUnsupportedStart(store, row.task, now);
  store.reportAgentTask(compatibilitySource + e.id, [], row.task, message, 'uncertain', now, 'error', undefined, 'other', false, true);
}

function stopUnsupportedStart(store: Store, task: number, now: number): void {
  store.prepare("UPDATE computer_away SET refused='computer-old' WHERE task=?").run(task);
  refuseTaskPin(store.db, task, 'computer-old', now);
  store.setAgentTaskStatus(task, 'stopped', now);
}

function validEnvelope(e: Envelope): boolean {
  return typeof e?.id === 'string' && e.id.length > 0 && typeof e.kind === 'string' && e.kind.length > 0 &&
    Number.isSafeInteger(e.task) && e.task >= 0 && Number.isSafeInteger(e.epoch) && e.epoch >= 0;
}

export function isStart(e: Envelope): boolean {
  return e.kind === 'start' || e.kind === 'start-exact';
}

function discardStartFollowers(store: Store, peer: string, e: Envelope, now?: number): void {
  const followers = store.prepare(`DELETE FROM computer_outbox
    WHERE peer=? AND json_extract(body,'$.task')=? AND json_extract(body,'$.epoch')=?
      AND json_extract(body,'$.kind') IN ('message','selection','action','answer','question-answer','question-dropped','abandon')
    RETURNING id`).all(peer, e.task, e.epoch);
  for (const { id } of followers) {
    store.prepare('UPDATE computer_sent SET failed=1 WHERE peer=? AND id=?').run(peer, id!);
    if (now !== undefined) {
      forwardedTable(store.db);
      const failed = store.prepare('UPDATE computer_forwarded SET unsupportedAt=? WHERE task=? AND envelope=? AND unsupportedAt IS NULL RETURNING requestId')
        .get(now, e.task, id!);
      if (failed?.requestId) store.prepare('INSERT OR IGNORE INTO computer_done(task,ref) VALUES (?,?)').run(e.task, failed.requestId);
    }
  }
}

export function rejectUnsent(store: Store, peer: string, e: Envelope, now: number, log: (line: string) => void,
  takeBack: (peer: string, e: Envelope) => void): void {
  if (e.kind === 'queue-now' && e.automatic === true) {
    acked(store.db, peer, [e.id]);
    return;
  }
  if (!isStart(e)) { failEnvelope(store, peer, e, now, log); return; }
  acked(store.db, peer, [e.id]);
  store.prepare('UPDATE computer_sent SET failed=1 WHERE peer=? AND id=?').run(peer, e.id);
  discardStartFollowers(store, peer, e);
  takeBack(peer, e);
}

export function partitionEnvelopes(envelopes: Envelope[]): [Envelope[], Envelope[]] {
  const valid: Envelope[] = [], invalid: Envelope[] = [];
  for (const e of envelopes) (validEnvelope(e) ? valid : invalid).push(e);
  return [valid, invalid];
}

export function logInvalidEnvelope(from: string, e: Envelope, log: (line: string) => void): boolean {
  if (validEnvelope(e)) return false;
  log(JSON.stringify({ event: 'computer-invalid-envelope', device: from.slice(0, 100), id: e.id.slice(0, 100),
    kind: typeof e.kind === 'string' ? e.kind.slice(0, 100) : undefined,
    epoch: Number.isSafeInteger(e.epoch) ? e.epoch : undefined }));
  return true;
}
