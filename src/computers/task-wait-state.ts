import type { DatabaseSync } from 'node:sqlite';
import { cleanWaitReason, type WaitReason } from '../agent/wait-reason.ts';
import { taskLogical, type AgentTask, type Store } from '../store/index.ts';
import { forwardedRows } from './forwarded.ts';
import { peerMachine } from './machine.ts';

const waitSchema = new WeakMap<Store, boolean>();

export function noteWaitSchemaReady(store: Store): void {
  waitSchema.set(store, true);
}

function hasWaitSchema(store: Store): boolean {
  const cached = waitSchema.get(store);
  if (cached !== undefined) return cached;
  const present = !!store.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='waitReason'").get();
  waitSchema.set(store, present);
  return present;
}

export function remoteWaitReason(store: Store, task: Pick<AgentTask, 'id' | 'machine'>, quiet: boolean, now: number, terminalOnly = false): WaitReason | undefined {
  if (!hasWaitSchema(store)) return;
  const reason = readRemoteWaitReason(store.db, task, now, terminalOnly);
  if (!reason || !quiet || reason.stale) return reason;
  store.prepare('UPDATE computer_task_steps SET waitStale=1 WHERE task=?').run(task.id);
  return { ...reason, stale: true };
}

export function remotePermissionInDb(db: DatabaseSync, task: Pick<AgentTask, 'id' | 'machine'>, now: number): boolean {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='waitReason'
    AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='computer_away')`).get()) return false;
  const wait = readRemoteWaitReason(db, task, now, true);
  return !!wait && !wait.stale;
}

function readRemoteWaitReason(db: DatabaseSync, task: Pick<AgentTask, 'id' | 'machine'>, now: number, terminalOnly: boolean): WaitReason | undefined {
  const row = db.prepare(`SELECT s.peer,s.waitReason,s.waitAt,s.waitStale,s.waitRound FROM computer_task_steps s
    JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch WHERE s.task=?`).get(task.id);
  if (!row || task.machine !== peerMachine(String(row.peer)) || typeof row.waitReason !== 'string') return;
  const reason = cleanWaitReason(JSON.parse(row.waitReason));
  const round = typeof row.waitRound === 'string' && waitRoundOf(JSON.parse(row.waitRound));
  const permission = reason?.kind === 'approval' && !!round;
  if (terminalOnly && !permission) return;
  // At the origin a forwarded request is already marked answered. Only the
  // executor's delivery evidence shows whether a newer request reached it.
  if (permission ? forwardedRows(db, task.id).some(request => request.forwardedAt > Number(row.waitAt)
    && (request.startedAt !== null || request.answeredAt !== null))
    : db.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND createdAt>? LIMIT 1")
      .get(taskLogical(task.id), Number(row.waitAt))) return;
  if (reason && round && (reason.kind === 'approval' || reason.kind === 'question')) {
    const prefix = `peer:${String(row.peer)}:${task.id}:`;
    const since = Number(row.waitAt);
    const approval = reason.kind === 'approval' && db.prepare(`SELECT 1 FROM approvals
      WHERE substr(callId,1,?)=? AND (decidedAt>=? OR expiresAt>=? AND expiresAt<=?) LIMIT 1`)
      .get(prefix.length, prefix, since, since, now);
    const question = db.prepare(`SELECT 1 FROM agent_questions WHERE logical=? AND substr(callId,1,?)=?
      AND kind=? AND (answeredAt>=? OR expiresAt>=? AND expiresAt<=?) LIMIT 1`)
      .get(taskLogical(task.id), prefix.length, prefix, reason.kind === 'approval' ? 'plan' : 'ask', since, since, now);
    if (approval || question) return;
  }
  return reason && (row.waitStale ? { ...reason, stale: true } : reason);
}

export function markPeerWaitStale(store: Store, peer: string): void {
  store.prepare('UPDATE computer_task_steps SET waitStale=1 WHERE peer=? AND waitReason IS NOT NULL AND waitStale=0').run(peer);
}

export function snapshotWaitReason(store: Store, task: number, peer: string, envelope: { [key: string]: unknown }): WaitReason | undefined {
  const reason = cleanWaitReason(envelope.waitReason);
  if (!reason) return;
  const round = waitRoundOf(envelope.waitRound);
  const permission = reason.kind === 'approval' && !!round;
  const refs = Array.isArray(envelope.waitRefs) ? envelope.waitRefs.slice(0, 200).filter((ref): ref is string => typeof ref === 'string') : [];
  if (refs.length) {
    const row = store.prepare(`SELECT MAX(rowid) AS round FROM agent_requests
      WHERE logical=? AND requestId IN (SELECT value FROM json_each(?))`).get(taskLogical(task), JSON.stringify(refs));
    if (row?.round == null) return;
    const newer = store.prepare("SELECT requestId FROM agent_requests WHERE logical=? AND status!='withdrawn' AND rowid>?")
      .all(taskLogical(task), Number(row.round));
    if (newer.length) {
      if (!permission) return;
      const newerIds = new Set(newer.map(request => request.requestId));
      const reached = [envelope.startedRefs, envelope.endedRefs].flatMap(value => Array.isArray(value) ? value.slice(0, 200) : []);
      // startedRefs and endedRefs carry new delivery evidence, and forwardedRows carries
      // evidence already applied at the origin. A withdrawal ends delivery without entering a turn.
      const withdrawn = new Set(Array.isArray(envelope.withdrawnRefs) ? envelope.withdrawnRefs.slice(0, 200) : []);
      const newerReached = (ref: unknown) => typeof ref === 'string' && newerIds.has(ref) && !withdrawn.has(ref);
      if (reached.some(newerReached) || forwardedRows(store.db, task).some(request => newerReached(request.requestId)
        && (request.startedAt !== null || request.answeredAt !== null))) return;
    }
  }
  if (round) {
    const saved = store.prepare('SELECT waitRound FROM computer_task_steps WHERE task=? AND peer=? AND epoch=?')
      .get(task, peer, Number(envelope.epoch));
    const previous = typeof saved?.waitRound === 'string' ? waitRoundOf(JSON.parse(saved.waitRound)) : undefined;
    if (previous && previous.sessionRow === round.sessionRow && previous.startGen === round.startGen
      && previous.turn !== undefined && round.turn !== undefined && round.turn < previous.turn) return;
  }
  return reason;
}

export function waitRoundOf(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const { sessionRow, startGen, turn, fallbackTurn } = value as Record<string, unknown>;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!valid(sessionRow) || !valid(startGen)) return;
  return { sessionRow, startGen, turn: valid(turn) ? turn : undefined, fallbackTurn: valid(fallbackTurn) ? fallbackTurn : undefined };
}



// A report that arrived after a complete snapshot is still history. On an older
// executor the report is the only evidence the origin has.
export function hasRemoteWaitSnapshot(store: Store, task: AgentTask, reportAt: number): boolean {
  if (!hasWaitSchema(store)) return false;
  return !!store.prepare(`SELECT 1 FROM computer_task_steps s
    JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch
    WHERE s.task=? AND s.waitAt IS NOT NULL AND s.waitAt<=? AND ?='peer:'||s.peer`).get(task.id, reportAt, task.machine ?? null);
}

export function clearRemoteWait(store: Store, task: number): void {
  if (hasWaitSchema(store))
    store.prepare('UPDATE computer_task_steps SET waitReason=NULL,waitRound=NULL,waitStale=0 WHERE task=?').run(task);
}
