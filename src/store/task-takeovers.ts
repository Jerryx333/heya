import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { say } from '../l10n/index.ts';

// When the owner typed straight into a task's terminal from Heya:
// only the device and how long, never what was typed. The task's timeline shows
// one line for each. Its own table, made on first use, as task-marks.ts.
type Statements = { start: StatementSync; end: StatementSync; list: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec(`CREATE TABLE IF NOT EXISTS app_task_takeovers (id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL,
      deviceId TEXT NOT NULL, startedAt INTEGER NOT NULL, endedAt INTEGER);
      CREATE INDEX IF NOT EXISTS app_task_takeovers_task ON app_task_takeovers(taskId, startedAt)`);
    found = {
      start: db.prepare('INSERT INTO app_task_takeovers(taskId,deviceId,startedAt) VALUES (?,?,?)'),
      end: db.prepare('UPDATE app_task_takeovers SET endedAt=? WHERE id=? AND endedAt IS NULL'),
      list: db.prepare('SELECT startedAt, endedAt FROM app_task_takeovers WHERE taskId=? ORDER BY startedAt'),
    };
    made.set(db, found);
  }
  return found;
}

export function startTakeover(db: DatabaseSync, taskId: number, deviceId: string, now = Date.now()): number {
  return Number(statements(db).start.run(taskId, deviceId, now).lastInsertRowid);
}
export function endTakeover(db: DatabaseSync, id: number, now = Date.now()): void { statements(db).end.run(now, id); }

export type Takeover = { startedAt: number; endedAt: number | null };
export function taskTakeovers(db: DatabaseSync, taskId: number): Takeover[] {
  return statements(db).list.all(taskId) as Takeover[];
}

// 「1 分 20 秒」; a takeover cut short by a restart has no end and says so.
export function takeoverText(takeover: Takeover): string {
  if (takeover.endedAt === null) return say().taskTakeoverNoEnd;
  const seconds = Math.max(1, Math.round((takeover.endedAt - takeover.startedAt) / 1000));
  return say().taskTakeoverDuration(seconds);
}
