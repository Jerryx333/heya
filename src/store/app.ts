import { autopilotOn } from './autopilot.ts';
import { quietWatchReport } from './schedule-watch.ts';
import { lockedTaskIds } from './task-locks.ts';
import { addColumn } from './columns.ts';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isOwnerPrivate } from '../channels/outlet.ts';
import { redact } from '../security/redact.ts';
import { say } from '../l10n/index.ts';
import { NO_APPROVAL_DEADLINE, type Approval } from './approval.ts';
import { requestProvenance, type AgentRequest } from './agent-requests.ts';
import { taskLogical } from './agent-tasks.ts';
import type { AgentQuestion, ApprovalOutcome, ConversationEvent, Store } from './index.ts';

// heya App devices (docs/design.md「自研 App 前端」). A device signs every request
// with its key; pending until the owner confirms its fingerprint in the terminal.
export type AppDeviceStatus = 'pending' | 'active' | 'revoked';
export type AppDevice = { id: string; name: string; publicKey: string; fingerprint: string; status: AppDeviceStatus; pairingId: number | null; createdAt: number; lastUsedAt: number | null; revokedAt: number | null };
// Only the hash of a pairing code is stored; the App sends the code itself.
export const appCodeHash = (code: string): string => createHash('sha256').update(code, 'utf8').digest('hex');
function eventPage(cursor: number, limit: number): void {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid conversation event page');
}
function eventRow(row: Record<string, unknown>): ConversationEvent {
  return { id: Number(row.id), kind: String(row.kind) as ConversationEvent['kind'], outlet: String(row.outlet),
    requestId: row.requestId === null ? null : String(row.requestId), text: String(row.text),
    data: row.data === null ? null : JSON.parse(String(row.data)) as Record<string, unknown>, createdAt: Number(row.createdAt) };
}
const deviceRow = (row: Record<string, unknown> | undefined): AppDevice | undefined => row && { ...row } as AppDevice;
// The App's side of the store: pairing and devices, what it saw, its conversation events, and the
// approvals and questions it shows, as Store's methods of the same names.
// A one-time pairing code (only its hash) for `heya app pair`; returns the pairing row ID.
export function createAppPairing(store: Store, codeHash: string, expiresAt: number, now = Date.now()): number {
  if (!/^[a-f0-9]{64}$/.test(codeHash)) throw new Error('Invalid app pairing code hash');
  return Number(store.prepare('INSERT INTO app_pairings(codeHash,expiresAt,createdAt) VALUES (?,?,?)').run(codeHash, expiresAt, now).lastInsertRowid);
}
export function appPairing(store: Store, id: number): { id: number; expiresAt: number; usedAt: number | null; deviceId: string | null; createdAt: number } | undefined {
  return store.prepare('SELECT id,expiresAt,usedAt,deviceId,createdAt FROM app_pairings WHERE id=?').get(id) as
    { id: number; expiresAt: number; usedAt: number | null; deviceId: string | null; createdAt: number } | undefined;
}
// The terminal gave up (Ctrl-C): an unused code stops working now.
export function endAppPairing(store: Store, id: number, now = Date.now()): void {
  store.prepare('UPDATE app_pairings SET expiresAt=MIN(expiresAt,?) WHERE id=? AND usedAt IS NULL').run(now, id);
}
// Atomically use an unused, unexpired code for a new pending device whose key no
// other device has used. Undefined, with nothing changed, when any of that fails.
export function claimAppPairing(store: Store, codeHash: string, device: { id: string; name: string; publicKey: string; fingerprint: string }, now = Date.now()): AppDevice | undefined {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const pairing = store.prepare('SELECT id FROM app_pairings WHERE codeHash=? AND usedAt IS NULL AND expiresAt>?').get(codeHash, now);
    if (!pairing || store.prepare('SELECT 1 FROM app_devices WHERE publicKey=?').get(device.publicKey)) {
      store.db.exec('ROLLBACK');
      return undefined;
    }
    const pairingId = Number(pairing.id);
    store.prepare('UPDATE app_pairings SET usedAt=?,deviceId=? WHERE id=?').run(now, device.id, pairingId);
    store.prepare(`INSERT INTO app_devices(id,name,publicKey,fingerprint,status,pairingId,createdAt)
      VALUES (?,?,?,?,'pending',?,?)`).run(device.id, device.name, device.publicKey, device.fingerprint, pairingId, now);
    const row = store.appDevice(device.id)!;
    store.db.exec('COMMIT');
    return row;
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
}
// The device this pairing's code was claimed for, and only that one: another
// device may still name the same pairing ID (a table made before AUTOINCREMENT).
export function appPairingDevice(store: Store, pairingId: number): AppDevice | undefined {
  return deviceRow(store.prepare('SELECT d.* FROM app_pairings p JOIN app_devices d ON d.id=p.deviceId WHERE p.id=?').get(pairingId));
}
export function appDevice(store: Store, id: string): AppDevice | undefined {
  return deviceRow(store.prepare('SELECT * FROM app_devices WHERE id=?').get(id));
}
export function ownerSessionSeen(store: Store, id: string): number | undefined {
  return (store.prepare('SELECT since FROM owner_session_seen WHERE id=?').get(id) as { since: number } | undefined)?.since;
}
export function seeOwnerSession(store: Store, id: string, since: number): void {
  store.prepare('INSERT INTO owner_session_seen(id,since) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET since=excluded.since').run(id, since);
}
export function claimAppDigest(store: Store, date: string, slot: string): boolean {
  return store.prepare('INSERT OR IGNORE INTO app_digests(date,slot) VALUES (?,?)').run(date, slot).changes === 1;
}
// These iterators are consumed synchronously without callbacks or await;
// nested lookups use different SQL, so no live iterator reuses its statement.
export function appDigestReports(store: Store, since: number, until: number): string[] {
  const titles: string[] = [];
  const locked = lockedTaskIds(store.db); // A push names a locked task by number only.
  const rows = store.prepare("SELECT * FROM agent_requests WHERE logical='main' AND createdAt>? AND createdAt<=? ORDER BY createdAt,rowid").iterate(since, until);
  for (const row of rows) {
    const provenance = requestProvenance(row as AgentRequest);
    if (provenance?.kind === 'task' && provenance.event === 'report' && !autopilotOn(store.db, provenance.task) && !quietWatchReport(store.db, String(row.requestId)))
      titles.push(locked.has(provenance.task) ? say().taskLockedNumbered(provenance.task) : store.agentTask(provenance.task)?.title ?? say().taskNumbered(provenance.task));
  }
  return titles;
}
export function latestAppTaskReport(store: Store, taskId: number): string | null {
  // The display timeline is capped at 50; owner/heya messages must not hide an older report.
  const requests = store.prepare("SELECT * FROM agent_requests WHERE logical='main' AND replyTo=? AND requestId NOT IN (SELECT requestId FROM task_undo_hidden) ORDER BY createdAt DESC,rowid DESC").iterate(taskLogical(taskId));
  for (const row of requests) {
    const request = row as AgentRequest;
    if (requestProvenance(request)?.kind === 'task') return request.requestId;
  }
  return null;
}
// When the owner opened the report Heya shows. Nothing reads the time now that a task no longer
// closes on its own; the column stays, its rows untouched. Added to older tables on
// first use, as app_task_seen is made by the Store's schema.
const seenAtMade = new WeakSet<DatabaseSync>();
function seenAtTable(db: DatabaseSync): void {
  if (seenAtMade.has(db)) return;
  if (!(db.prepare('PRAGMA table_info(app_task_seen)').all() as { name: string }[]).some(column => column.name === 'seenAt')) {
    addColumn(db, 'ALTER TABLE app_task_seen ADD COLUMN seenAt INTEGER');
  }
  seenAtMade.add(db);
}
export function appTaskSeen(store: Store, taskId: number): string | undefined {
  return (store.prepare('SELECT reportId FROM app_task_seen WHERE taskId=?').get(taskId) as { reportId: string } | undefined)?.reportId;
}
export function seeAppTask(store: Store, taskId: number, reportId: string, now = Date.now()): void {
  // A stale response from another window/device must never overwrite the latest read.
  if (store.latestAppTaskReport(taskId) !== reportId) return;
  seenAtTable(store.db);
  const row = store.prepare('SELECT reportId, seenAt FROM app_task_seen WHERE taskId=?').get(taskId) as
    { reportId: string; seenAt: number | null } | undefined;
  // Opening the same report again keeps the first read's clock; a report read before  had no
  // time, and gets one now.
  if (row?.reportId === reportId && row.seenAt !== null) return;
  store.prepare(`INSERT INTO app_task_seen(taskId,reportId,seenAt) VALUES (?,?,?)
    ON CONFLICT(taskId) DO UPDATE SET reportId=excluded.reportId, seenAt=excluded.seenAt`).run(taskId, reportId, now);
}
export function appDevices(store: Store): AppDevice[] {
  return store.prepare('SELECT * FROM app_devices ORDER BY createdAt, id').all().map(row => deviceRow(row)!);
}
// pending → active (the owner confirmed); pending or active → revoked. False when nothing changed.
export function setAppDeviceStatus(store: Store, id: string, status: 'active' | 'revoked', now = Date.now()): boolean {
  if (status === 'active') return store.prepare("UPDATE app_devices SET status='active' WHERE id=? AND status='pending'").run(id).changes === 1;
  if (status === 'revoked') return store.prepare("UPDATE app_devices SET status='revoked',revokedAt=? WHERE id=? AND status IN ('pending','active')")
    .run(now, id).changes === 1;
  throw new Error('Invalid app device status');
}
export function touchAppDevice(store: Store, id: string, now = Date.now()): void {
  store.prepare('UPDATE app_devices SET lastUsedAt=? WHERE id=?').run(now, id);
}
// Events after an ID, oldest first (SSE backlog).
export function eventsAfter(store: Store, afterId: number, limit: number): ConversationEvent[] {
  eventPage(afterId, limit);
  return store.prepare('SELECT * FROM conversation_events WHERE id>? ORDER BY id LIMIT ?').all(afterId, limit).map(eventRow);
}
// Events before an ID (or the newest), newest first (history pages).
export function eventsBefore(store: Store, beforeId: number | undefined, limit: number): ConversationEvent[] {
  eventPage(beforeId ?? 0, limit);
  return (beforeId === undefined ? store.prepare('SELECT * FROM conversation_events ORDER BY id DESC LIMIT ?').all(limit)
    : store.prepare('SELECT * FROM conversation_events WHERE id<? ORDER BY id DESC LIMIT ?').all(beforeId, limit)).map(eventRow);
}
// oldest: the smallest ID still kept (0 when none); watermark: the largest ID ever
// used, which never goes down when old events are cleaned (0 before the first).
export function eventBounds(store: Store): { oldest: number; watermark: number } {
  const row = store.prepare(`SELECT (SELECT MIN(id) FROM conversation_events) AS oldest,
    (SELECT seq FROM sqlite_sequence WHERE name='conversation_events') AS watermark`).get()!;
  return { oldest: Number(row.oldest ?? 0), watermark: Number(row.watermark ?? 0) };
}
export function appDecisionText(store: Store, target: 'approval' | 'question', id: string, index?: number): { text?: string } {
  const keys = target === 'approval'
    ? (['approved', 'rejected', 'expired', 'voided'] satisfies ApprovalOutcome[]).map(status => `decision:approval:${id}:${status}`)
    : [`decision:question:${id}:${index}:answered`, ...['expired', 'voided', 'ended'].map(status => `decision:question:${id}:all:${status}`)];
  const row = store.prepare(`SELECT text FROM conversation_events WHERE key IN (${keys.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`).get(...keys);
  return row ? { text: redact(String(row.text)) } : {};
}
// Rotation metadata lives separately, preserving positional session inserts on rollback.
export function beginAppRotation(store: Store, sessionId: number, reason: 'new' | 'context' | 'idle'): void {
  store.prepare('INSERT OR REPLACE INTO app_rotations VALUES (?,?)').run(sessionId, reason);
}
export function recordRotation(store: Store, oldSessionId: number, reason: string, now = Date.now()): void {
  store.prepare('INSERT OR IGNORE INTO app_rotations VALUES (?,?)').run(oldSessionId, reason);
  if (store.eventOutlets) store.writeEvent(`session:rotated:${oldSessionId}`, 'session', '', null, '', { reason }, now);
}
export function appRotationReason(store: Store, sessionId: number): unknown {
  return store.prepare('SELECT reason FROM app_rotations WHERE sessionId=?').get(sessionId)?.reason;
}
export function appApproval(store: Store, id: string): Approval | undefined {
  const target = store.decisionTarget(`approval:${id}`);
  return target && store.eventOutlets && isOwnerPrivate(target.toUser, store.eventOutlets) ? store.approval(id) : undefined;
}
export function appQuestion(store: Store, id: string): AgentQuestion | undefined {
  const question = store.agentQuestion(id);
  return question && store.eventOutlets && isOwnerPrivate(question.destination, store.eventOutlets) ? question : undefined;
}
export function decideAppApproval(store: Store, id: string, decision: 'approve' | 'reject', reason: string | undefined, now: number): string | undefined {
  return store.transaction(() => {
    if (!store.appApproval(id) || !store.eventOutlets) return;
    store.decideApproval(id, decision, store.eventOutlets.ownerUserId, store.eventOutlets.ownerUserId, now, reason, 'app');
    const row = store.approval(id)!;
    if (row.status === 'expired') {
      const event = store.prepare("SELECT json_extract(data,'$.status') AS status FROM conversation_events WHERE kind='decision' AND json_extract(data,'$.target')='approval' AND json_extract(data,'$.targetId')=? ORDER BY id DESC LIMIT 1").get(id);
      return String(event?.status ?? row.status);
    }
    return row.status;
  });
}
export function answerAppQuestion(store: Store, id: string, index: number, input: { selected?: number[]; text?: string; approve?: boolean }, now: number): boolean {
  if (!store.appQuestion(id)) return false;
  return !!store.answerQuestion(id, index, now, 'app', (_, question) => {
    const item = question.questions[index];
    if (!item) return;
    if (question.kind === 'plan') return typeof input.approve === 'boolean'
      ? { selected: [], done: true, decision: input.approve ? 'approve' : 'revise', ...(input.text === undefined ? {} : { text: redact(input.text) }) } : undefined;
    if (input.text !== undefined) return { selected: [], done: true, text: redact(input.text) };
    const selected = input.selected;
    if (!selected?.length || (!item.multiSelect && selected.length !== 1) || new Set(selected).size !== selected.length
      || selected.some(n => !Number.isSafeInteger(n) || n < 0 || n >= item.options.length)) return;
    return { selected: [...selected].sort((a, b) => a - b), done: true };
  });
}
export function appQuestionStatus(store: Store, id: string, index: number): string | undefined {
  const question = store.appQuestion(id);
  if (!question) return;
  if (question.answers[index]?.done) return 'answered';
  const ending = store.prepare("SELECT data FROM conversation_events WHERE kind='decision' AND json_extract(data,'$.targetId')=? AND json_extract(data,'$.index') IS NULL ORDER BY id DESC LIMIT 1").get(id);
  return ending ? JSON.parse(String(ending.data)).status : question.status;
}
export function appPending(store: Store, now = Date.now()): { target: 'approval' | 'question'; id: string; index?: number; outlet: string; createdAt: number; expiresAt?: number; eventId: number; approval?: unknown; question?: unknown; answered?: boolean; task?: number }[] {
  const find = store.prepare("SELECT * FROM conversation_events WHERE key=? AND kind='out'");
  const events: ConversationEvent[] = [];
  for (const row of store.prepare("SELECT id FROM approvals WHERE status='pending' AND expiresAt>?").all(now)) {
    const event = find.get(`out:approval:${row.id}`) as unknown as ConversationEvent | undefined;
    if (event) events.push(event);
  }
  for (const row of store.prepare("SELECT id,questions FROM agent_questions WHERE status='pending' AND expiresAt>?").all(now)) {
    const questions = JSON.parse(String(row.questions)) as unknown[];
    for (let index = 0; index < questions.length; index++) {
      const event = find.get(`out:question:${row.id}:${index}`) as unknown as ConversationEvent | undefined;
      if (event) events.push(event);
    }
  }
  const items: ReturnType<Store['appPending']> = [];
  for (const event of events) {
    if (!store.eventOutlets || !isOwnerPrivate(event.outlet, store.eventOutlets)) continue;
    const data = JSON.parse(String(event.data));
    const card = data.approval ?? data.question;
    if (!card) continue;
    const row = data.approval ? store.approval(card.id) : store.agentQuestion(card.id);
    if (!row || row.status !== 'pending' || row.expiresAt <= now) continue;
    // The task that asked, if one did.
    const task = data.approval ? store.taskOfCall((row as Approval).callId)
      : /^task:[1-9]\d*$/.test((row as AgentQuestion).logical) ? Number((row as AgentQuestion).logical.slice(5)) : undefined;
    items.push({ target: data.approval ? 'approval' : 'question', id: card.id, outlet: event.outlet,
      createdAt: row.createdAt, ...(row.expiresAt === NO_APPROVAL_DEADLINE ? {} : { expiresAt: row.expiresAt }), eventId: event.id,
      ...(data.approval ? { approval: card } : { index: card.index, question: card, answered: (row as AgentQuestion).answers[card.index].done }),
      ...(task === undefined ? {} : { task }) });
  }
  return items.sort((a, b) => Number(a.task !== undefined) - Number(b.task !== undefined) || a.createdAt - b.createdAt || a.eventId - b.eventId);
}
// Scoped metadata while the App hands a message to admission. The core's
// in event writes it in the same transaction as the request or command.
