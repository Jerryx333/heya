import type { Store } from '../store/index.ts';
import { taskLock } from '../store/task-locks.ts';
import { privacyEnabled } from './outbound.ts';
import { randomUUID } from 'node:crypto';

function schema(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS privacy_tasks (task INTEGER PRIMARY KEY, private INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS privacy_sources (source TEXT PRIMARY KEY, noPrivate INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS privacy_consents (source TEXT PRIMARY KEY, callId TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0);`);
}
export function markPrivateTask(store: Store, task: number): void {
  schema(store);
  store.db.exec(`CREATE TRIGGER IF NOT EXISTS task_topic_private AFTER INSERT ON privacy_tasks BEGIN
    UPDATE task_topic_routes SET eligible=0 WHERE taskId=NEW.task AND state='pending';
  END;`);
  store.db.prepare('INSERT OR REPLACE INTO privacy_tasks VALUES (?,1)').run(task);
}
export function privateTask(store: Store, task: number): boolean {
  if (taskLock(store.db, task)) return true;
  schema(store); return !!store.db.prepare('SELECT 1 FROM privacy_tasks WHERE task=?').get(task);
}
// Reuse normal approval cards and decisions. Persist acceptance independently of
// the originating task so a later task/restart does not ask again.
export function freeSourceConsent(store: Store, source: string, destination: string, now: number): boolean {
  if (!privacyEnabled(store)) return true;
  schema(store);
  const row = store.db.prepare('SELECT * FROM privacy_consents WHERE source=?').get(source);
  if (row?.accepted === 1) return true;
  let callId = row ? String(row.callId) : `privacy-free:${source}`;
  let approval = store.approvalForCall(callId);
  if (approval?.status === 'approved' || approval?.status === 'used') {
    store.db.prepare('INSERT INTO privacy_consents(source,callId,accepted) VALUES (?,?,1) ON CONFLICT(source) DO UPDATE SET accepted=1').run(source, callId); return true;
  }
  if (approval?.status === 'expired' || approval?.status === 'pending' && approval.expiresAt <= now) {
    callId = `privacy-free:${source}:${now}`; approval = undefined;
    store.db.prepare('UPDATE privacy_consents SET callId=? WHERE source=?').run(callId, source);
  }
  if (!approval) {
    store.db.prepare('INSERT OR IGNORE INTO privacy_consents(source,callId) VALUES (?,?)').run(source, callId);
    const notice = '使用 Heya 提供的免费来源时，内容会经过第三方。密钥会先遮住。同意后此来源不再询问。';
    store.createApproval(callId, 'privacy-free', { source, notice }, destination, 7 * 86400_000, now,
      () => notice, { summary: '免费来源首次说明', label: notice });
  }
  return false;
}

export function resetFreeSourceConsent(store: Store, source: string): void {
  schema(store);
  // A fresh call id prevents an old approved/rejected card from restoring the decision.
  store.db.prepare('INSERT OR REPLACE INTO privacy_consents(source,callId,accepted) VALUES (?,?,0)')
    .run(source, `privacy-free:${source}:${randomUUID()}`);
}
export function hasFreeSourceConsent(store: Store, source: string): boolean {
  schema(store);
  const row = store.db.prepare('SELECT callId,accepted FROM privacy_consents WHERE source=?').get(source);
  return !!row && (row.accepted === 1 || ['approved', 'used'].includes(store.approvalForCall(String(row.callId))?.status ?? ''));
}
export function freeSourceRejected(store: Store, source: string): boolean {
  schema(store);
  const row = store.db.prepare('SELECT callId,accepted FROM privacy_consents WHERE source=?').get(source);
  return row?.accepted !== 1 && !!row && store.approvalForCall(String(row.callId))?.status === 'rejected';
}

// Only this explicit choice excludes a source; legacy trusted/private defaults do not.
export function sourceNoPrivate(store: Store, source: string): boolean {
  if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='privacy_sources'").get()) return false;
  return store.db.prepare('SELECT noPrivate FROM privacy_sources WHERE source=?').get(source)?.noPrivate === 1;
}
export function setSourceNoPrivate(store: Store, source: string, noPrivate: boolean): void {
  schema(store); store.db.prepare('INSERT OR REPLACE INTO privacy_sources VALUES (?,?)').run(source, Number(noPrivate));
}
export function noteUnscanned(store: Store, logical: string, key: string, names: string[], now: number): void {
  const task = /^task:\d+$/.test(logical) ? store.agentTask(Number(logical.slice(5))) : undefined;
  for (const name of new Set(names)) store.writeEvent(`privacy-attachment:${key}:${name}`, 'out', task?.outlet ?? logical, null,
    `附件未扫描：${name}`, { type: 'privacy-attachment', ...(task ? { task: task.id } : {}) }, now);
}
