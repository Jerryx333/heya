import type { DatabaseSync } from 'node:sqlite';

// Restart requests: `heya daemon restart --if-idle` no longer restarts at once; it
// leaves a row here and the daemon restarts once for all of them (src/daemon/restart-queue.ts).
// doneAt: set by the daemon that started after the request, so the request's code is running.
// who: which task asked (the session of HEYA_AGENT_TOKEN), for the log line that says what a restart took in.
export interface RestartRequest { id: number; at: number; who: string | null; doneAt: number | null }

export function ensureRestartRequests(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS restart_requests (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT, doneAt INTEGER)');
}

export function addRestartRequest(db: DatabaseSync, at: number, who: string | null): number {
  ensureRestartRequests(db);
  return Number(db.prepare('INSERT INTO restart_requests(at,who) VALUES (?,?)').run(at, who).lastInsertRowid);
}

const row = (r: Record<string, unknown>): RestartRequest =>
  ({ id: Number(r.id), at: Number(r.at), who: r.who == null ? null : String(r.who), doneAt: r.doneAt == null ? null : Number(r.doneAt) });

export function openRestartRequests(db: DatabaseSync): RestartRequest[] {
  ensureRestartRequests(db);
  return db.prepare('SELECT id,at,who,doneAt FROM restart_requests WHERE doneAt IS NULL ORDER BY id').all().map(row);
}

export function restartRequest(db: DatabaseSync, id: number): RestartRequest | undefined {
  ensureRestartRequests(db);
  const found = db.prepare('SELECT id,at,who,doneAt FROM restart_requests WHERE id=?').get(id);
  return found ? row(found) : undefined;
}

// A daemon that just started runs the code of every request made before it started.
// Rows older than a week go, so the table stays small.
export function settleRestartRequests(db: DatabaseSync, startedAt: number, now: number): RestartRequest[] {
  ensureRestartRequests(db);
  // One statement marks and returns them, so the log names exactly the rows marked (codex-sol).
  const covered = db.prepare('UPDATE restart_requests SET doneAt=? WHERE doneAt IS NULL AND at<? RETURNING id,at,who,doneAt').all(now, startedAt).map(row).sort((a, b) => a.id - b.id);
  db.prepare('DELETE FROM restart_requests WHERE doneAt IS NOT NULL AND doneAt<?').run(now - 7 * 86_400_000);
  return covered;
}
