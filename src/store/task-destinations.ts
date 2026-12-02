import type { DatabaseSync } from 'node:sqlite';
import { pendingFamilyApproval } from './task-approval-evidence.ts';
import { ensureDestinationChanges } from './task-changes.ts';

// Where a task says it left this round (老板决定): done, ask, do or external. The task
// reports it with `heya task end …` in its own session; the row belongs to this task and to the
// turn it was said in (the request's rowid), so the owner's next words or any new turn make it
// stale. `external` counts only while the task still has an unfinished schedule, non-service background work or a pending family approval.
// A database from before the switch keeps its reports on the old rules: when this code first
// looks, it writes the moment down and reports older than it are judged as before.
export type TaskDestination = 'done' | 'ask' | 'do' | 'external';
export const TASK_DESTINATIONS: readonly TaskDestination[] = ['done', 'ask', 'do', 'external'];
export const TASK_DESTINATION_NOTE_MAX = 1000;

export type TaskDestinationRow = {
  taskId: number; destination: TaskDestination; note: string; item: string;
  // The request whose turn said it (agent_requests.rowid); 0 when the task has no request yet.
  round: number; requestId: string | null; at: number;
};

function tables(db: DatabaseSync, writing = false): void {
  // Recheck the schema: CREATE/ALTER may have succeeded inside a savepoint that was
  // later rolled back. A connection-level success cache would prevent the next write recovering.
  // A database opened read-only (the checkup's) cannot make them: the readers below then find nothing.
  try { db.exec(`CREATE TABLE IF NOT EXISTS agent_task_destinations (
      taskId INTEGER PRIMARY KEY,
      destination TEXT NOT NULL CHECK(destination IN ('done','ask','do','external')),
      note TEXT NOT NULL,
      item TEXT NOT NULL DEFAULT '',
      round INTEGER NOT NULL DEFAULT 0,
      requestId TEXT,
      at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_task_columns_switch (id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL);`);
    if (!(db.prepare('PRAGMA table_info(agent_task_destinations)').all() as { name: string }[]).some(c => c.name === 'item'))
      db.exec("ALTER TABLE agent_task_destinations ADD COLUMN item TEXT NOT NULL DEFAULT ''");
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_topic_routes'").get())
      db.exec(`CREATE TRIGGER IF NOT EXISTS task_topic_destination_insert AFTER INSERT ON agent_task_destinations
    WHEN NEW.destination IN ('ask','do') BEGIN
      UPDATE task_topic_routes SET eligible=0 WHERE taskId=NEW.taskId AND state='pending';
    END;
    CREATE TRIGGER IF NOT EXISTS task_topic_destination_update AFTER UPDATE ON agent_task_destinations
    WHEN NEW.destination IN ('ask','do') BEGIN
      UPDATE task_topic_routes SET eligible=0 WHERE taskId=NEW.taskId AND state='pending';
    END;`);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_task_changes'").get())
      ensureDestinationChanges(db);
  } catch (error) {
    if (writing) throw error;
    // A read-only or busy connection can still read an existing row.
  }
}

// The switch time: written the first time this code looks at heya.db. A report from
// before it is judged by the old rules (text recognition, and only an unfinished plan is asked).
// A database that cannot be written and has no switch time yet (the checkup reading one this code never ran
// on) has every report from before it: Infinity.
export function columnsSwitchedAt(db: DatabaseSync, now: number): number {
  try {
    tables(db);
    const row = db.prepare('SELECT at FROM agent_task_columns_switch WHERE id=1').get() as { at: number } | undefined;
    if (row) return Number(row.at);
    db.prepare('INSERT OR IGNORE INTO agent_task_columns_switch(id,at) VALUES (1,?)').run(now);
    return Number((db.prepare('SELECT at FROM agent_task_columns_switch WHERE id=1').get() as { at: number }).at);
  } catch { return Infinity; }
}
// Tests (and a comparison of a copy) set the switch point themselves.
export function setColumnsSwitchedAt(db: DatabaseSync, at: number): void {
  tables(db);
  db.prepare('INSERT INTO agent_task_columns_switch(id,at) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at').run(at);
}

export function taskDestinationRow(db: DatabaseSync, taskId: number): TaskDestinationRow | undefined {
  tables(db);
  let row: Omit<TaskDestinationRow, 'destination'> & { destination: string } | undefined;
  // No table yet on a database that cannot be written: nothing was ever reported there.
  try { row = db.prepare('SELECT * FROM agent_task_destinations WHERE taskId=?').get(taskId) as typeof row; } catch { return undefined; }
  if (!row || !TASK_DESTINATIONS.includes(row.destination as TaskDestination)) return undefined;
  return { ...row, item: row.item ?? '', destination: row.destination as TaskDestination, round: Number(row.round), at: Number(row.at) };
}

// The newest request of the task that a destination said in this turn belongs to. With `round`
// given (a report from another computer, whose refs name the requests it answered), use it.
export function taskDestinationRound(db: DatabaseSync, taskId: number, round?: number): { round: number; requestId: string | null } {
  if (round !== undefined && Number.isSafeInteger(round) && round >= 0) {
    const row = db.prepare('SELECT requestId FROM agent_requests WHERE rowid=? AND logical=?').get(round, `task:${taskId}`) as { requestId: string } | undefined;
    return { round, requestId: row?.requestId ?? null };
  }
  // The turn that says it is the one its requests went into (sending / sent). Words the owner added while it
  // runs are still queued: they are the next round, and must make this destination stale, not carry it ().
  // With none in a turn (a turn of its own), the newest request that is not waiting to start.
  const pick = (where: string) => db.prepare(`SELECT rowid AS round,requestId FROM agent_requests WHERE logical=? AND ${where} ORDER BY rowid DESC LIMIT 1`)
    .get(`task:${taskId}`) as { round: number; requestId: string } | undefined;
  const newest = pick("status IN ('sending','sent')") ?? pick("status NOT IN ('withdrawn','queued')");
  return newest ? { round: Number(newest.round), requestId: newest.requestId } : { round: 0, requestId: null };
}

// `heya task end …` from the task's own session (hook-server.ts): its own task only.
export function setTaskDestination(db: DatabaseSync, taskId: number, destination: TaskDestination, note: string,
  now = Date.now(), round?: number, item = ''): TaskDestinationRow {
  tables(db, true);
  const at = taskDestinationRound(db, taskId, round);
  db.prepare(`INSERT INTO agent_task_destinations(taskId,destination,note,item,round,requestId,at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(taskId) DO UPDATE SET destination=excluded.destination,note=excluded.note,item=excluded.item,round=excluded.round,requestId=excluded.requestId,at=excluded.at`)
    .run(taskId, destination, note, item, at.round, at.requestId, now);
  return { taskId, destination, note, item, round: at.round, requestId: at.requestId, at: now };
}

// The destination that still holds: the owner did not speak to the task since, no new turn
// started (no request newer than the one it was said in), and an `external` still has an
// unfinished schedule, non-service background work or a pending family approval.
export function effectiveStoredDestination(db: DatabaseSync, taskId: number, scheduled: boolean, background = false, now = Date.now()): TaskDestinationRow | undefined {
  return currentDestination(db, taskDestinationRow(db, taskId), scheduled, background, now);
}

export function currentDestination<T extends Pick<TaskDestinationRow, 'taskId' | 'destination' | 'round'>>(
  db: DatabaseSync, row: T | undefined, scheduled = false, background = false, now = Date.now()): T | undefined {
  if (!row) return;
  const newer = db.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND rowid>? LIMIT 1")
    .get(`task:${row.taskId}`, row.round);
  if (newer !== undefined) return;
  if (row.destination === 'external' && !scheduled && !background && !pendingFamilyApproval(db, row.taskId, now)) return;
  return row;
}
