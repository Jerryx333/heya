import type { DatabaseSync } from 'node:sqlite';
import type { Store } from './index.ts';

export type TaskSafeguard = { explanation: string; source: string; cyber: boolean };
const generalSafeguardKey = (id: number): string => `task-general-safeguard:${id}`;

export function taskSafeguard(db: DatabaseSync, id: number): TaskSafeguard | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_safeguards' AND type='table'").get()) return;
  const row = db.prepare('SELECT explanation,source FROM task_safeguards WHERE taskId=?').get(id) as Omit<TaskSafeguard, 'cyber'> | undefined;
  if (!row) return;
  // Existing rows predate general refusals and represent cyber refusals.
  const general = db.prepare('SELECT value FROM metadata WHERE key=?').get(generalSafeguardKey(id));
  return { ...row, cyber: general?.value !== JSON.stringify(row.source) };
}

export function safeguardedLogical(db: DatabaseSync, logical: string): boolean {
  return logical.startsWith('task:') && !!taskSafeguard(db, Number(logical.slice(5)));
}

export function setTaskSafeguard(store: Store, id: number, explanation: string, source: string, cyber: boolean): void {
  store.db.exec('CREATE TABLE IF NOT EXISTS task_safeguards (taskId INTEGER PRIMARY KEY, explanation TEXT NOT NULL, source TEXT NOT NULL)');
  const inserted = store.prepare('INSERT OR IGNORE INTO task_safeguards VALUES (?,?,?)').run(id, explanation, source);
  if (inserted.changes && !cyber) store.metadata(generalSafeguardKey(id), source);
}

export function clearTaskSafeguard(store: Store, id: number): boolean {
  if (!taskSafeguard(store.db, id)) return false;
  store.prepare("UPDATE agent_sessions SET pendingAction='new' WHERE logical=? AND status IN ('starting','active')").run(`task:${id}`);
  store.prepare('DELETE FROM task_safeguards WHERE taskId=?').run(id);
  store.prepare('DELETE FROM metadata WHERE key=?').run(generalSafeguardKey(id));
  return true;
}

export const safeguardResumeKey = (requestId: string): string => `task-safeguard-resume:${requestId}`;

// Kept after the task-level refusal is cleared. Late hooks cannot rebind this row.
const invalidatedSessionKey = (id: number): string => `safeguarded-session:${id}`;
export function invalidatedSafeguardedSession(store: Store, id: number): boolean {
  return store.readMetadata(invalidatedSessionKey(id)) === true;
}
export function invalidateSafeguardedSession(store: Store, id: number): void {
  store.metadata(invalidatedSessionKey(id), true);
  store.forgetAgentSessionId(id);
  store.prepare("UPDATE agent_sessions SET pendingAction='new' WHERE id=?").run(id);
}
