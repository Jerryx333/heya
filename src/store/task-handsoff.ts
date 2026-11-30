import type { DatabaseSync } from 'node:sqlite';
import { redact } from '../security/redact.ts';

export type HandsOffReason = 'blocked' | 'owner' | 'no-other' | 'dispatch-failed' | 'self' | 'self-declared' | 'unknown' | 'error' | 'protected' | 'switch-on' | 'switch-off';
export type HandsOffEvent = { taskId: number; at: number; reason: HandsOffReason; detail: string };
const exists = (db: DatabaseSync, name: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function ensure(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS task_handsoff (taskId INTEGER PRIMARY KEY, selfReason TEXT);
    CREATE TABLE IF NOT EXISTS task_handsoff_events (id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS task_handsoff_events_time ON task_handsoff_events(at);
    CREATE INDEX IF NOT EXISTS task_handsoff_events_task ON task_handsoff_events(taskId,id)`);
}
export function enrollHandsoff(db: DatabaseSync, taskId: number): void {
  ensure(db); db.prepare('INSERT OR IGNORE INTO task_handsoff(taskId) VALUES (?)').run(taskId);
}
export function taskHandsoff(db: DatabaseSync, taskId: number): { selfReason: string | null } | undefined {
  return exists(db, 'task_handsoff') ? db.prepare('SELECT selfReason FROM task_handsoff WHERE taskId=?').get(taskId) as { selfReason: string | null } | undefined : undefined;
}
export function recordHandsoff(db: DatabaseSync, taskId: number, reason: HandsOffReason, detail = '', at = Date.now()): void {
  ensure(db); db.prepare('INSERT INTO task_handsoff_events(taskId,at,reason,detail) VALUES (?,?,?,?)').run(taskId, at, reason, redact(detail));
}
export function declareSelf(db: DatabaseSync, taskId: number, reason: unknown, at = Date.now()): boolean {
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000 || reason.includes('\0')) return false;
  if (!taskHandsoff(db, taskId)) return false;
  // Registered tasks may declare even while the global switch is off.
  ensure(db);
  db.prepare('UPDATE task_handsoff SET selfReason=? WHERE taskId=?').run(redact(reason.trim()), taskId);
  recordHandsoff(db, taskId, 'self-declared', reason.trim(), at);
  return true;
}
// Other global switch changes share the global audit log, but are not handsoff task notices/counts.
export function handsoffEvents(db: DatabaseSync, since = 0, taskId?: number): HandsOffEvent[] {
  if (!exists(db, 'task_handsoff_events')) return [];
  const rows = db.prepare(`SELECT taskId,at,reason,detail FROM task_handsoff_events WHERE at>=?${taskId === undefined ? '' : " AND (taskId=? OR (taskId=0 AND detail NOT LIKE 'privacyMask%' AND detail <> 'autopilotDefault'))"} ORDER BY id${taskId === undefined ? '' : ' DESC LIMIT 30'}`)
    .all(...(taskId === undefined ? [since] : [since, taskId])) as HandsOffEvent[];
  return taskId === undefined ? rows : rows.reverse();
}
export function handsoffCounts(db: DatabaseSync, since: number): Record<HandsOffReason, number> {
  const counts = { blocked: 0, owner: 0, 'no-other': 0, 'dispatch-failed': 0, self: 0, 'self-declared': 0, unknown: 0, error: 0, protected: 0, 'switch-on': 0, 'switch-off': 0 };
  if (exists(db, 'task_handsoff_events')) for (const row of db.prepare("SELECT reason,COUNT(*) AS n FROM task_handsoff_events WHERE at>=? AND (taskId<>0 OR detail NOT LIKE 'privacyMask%' AND detail <> 'autopilotDefault') GROUP BY reason").all(since)) {
    if (Object.hasOwn(counts, String(row.reason))) counts[row.reason as HandsOffReason] = Number(row.n);
  }
  return counts;
}
