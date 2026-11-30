// Locked tasks' locks (src/agent/task-lock.ts): a table of its own, made on first use.
// Written once, in the transaction that creates the task; triggers refuse UPDATE and DELETE,
// so no later code path loosens a lock by accident (anyone who can write heya.db still can:
// the same user, which lockNotice says).
import type { DatabaseSync } from 'node:sqlite';
import type { TaskLock } from '../agent/task-lock.ts';

const made = new WeakSet<DatabaseSync>();
// Readers never make the table (a read changes nothing, `heya reflect` checks): no table, no locked task.
function exists(db: DatabaseSync): boolean {
  if (made.has(db)) return true;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_locks'").get()) return false;
  made.add(db);
  return true;
}
function table(db: DatabaseSync): void {
  if (made.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS task_locks (taskId INTEGER PRIMARY KEY, makers TEXT NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS task_topic_locked AFTER INSERT ON task_locks BEGIN
      UPDATE task_topic_routes SET eligible=0 WHERE taskId=NEW.taskId AND state='pending';
    END;
    CREATE TRIGGER IF NOT EXISTS task_locks_no_update BEFORE UPDATE ON task_locks BEGIN SELECT RAISE(ABORT, 'task lock is fixed'); END;
    CREATE TRIGGER IF NOT EXISTS task_locks_no_delete BEFORE DELETE ON task_locks BEGIN SELECT RAISE(ABORT, 'task lock is fixed'); END;`);
  made.add(db);
}

export function setTaskLock(db: DatabaseSync, taskId: number, lock: TaskLock, now: number): void {
  table(db);
  if (!lock.makers.length) throw new Error('task lock without makers');
  db.prepare('INSERT INTO task_locks(taskId,makers,createdAt) VALUES (?,?,?)').run(taskId, JSON.stringify([...lock.makers]), now);
}
// A lock row that does not read as one still locks: with no makers, no seat is in it.
export function taskLock(db: DatabaseSync, taskId: number): TaskLock | undefined {
  if (!exists(db)) return undefined;
  const row = db.prepare('SELECT makers FROM task_locks WHERE taskId=?').get(taskId) as { makers: string } | undefined;
  if (!row) return undefined;
  try {
    const makers = JSON.parse(row.makers) as unknown;
    return { makers: Array.isArray(makers) ? makers.filter((maker): maker is string => typeof maker === 'string') : [] };
  } catch { return { makers: [] }; }
}
// Every locked task, closed ones too (the daily review and `heya history` keep leaving them out).
export function lockedTaskIds(db: DatabaseSync): Set<number> {
  if (!exists(db)) return new Set();
  return new Set((db.prepare('SELECT taskId FROM task_locks').all() as { taskId: number }[]).map(row => row.taskId));
}
// The transcripts of locked tasks' sessions (agent_sessions.transcriptPath), for the daily
// review to skip; with the session IDs, for files written before the path was known.
export function lockedTranscripts(db: DatabaseSync): { paths: Set<string>; sessionIds: Set<string> } {
  if (!exists(db)) return { paths: new Set(), sessionIds: new Set() };
  const rows = db.prepare(`SELECT s.transcriptPath, s.sessionId FROM agent_sessions s JOIN task_locks l ON s.logical = 'task:' || l.taskId`).all() as
    { transcriptPath: string | null; sessionId: string | null }[];
  return { paths: new Set(rows.flatMap(row => row.transcriptPath ? [row.transcriptPath] : [])), sessionIds: new Set(rows.flatMap(row => row.sessionId ? [row.sessionId] : [])) };
}
