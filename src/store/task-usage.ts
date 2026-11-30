import type { DatabaseSync, StatementSync } from 'node:sqlite';

// The last usage heya read for each part of a task: a session of its own
// (`session:<row>`) or an aiw run it dispatched (`run:<run_dir>`), as JSON. Kept
// so a task still shows what it spent once Claude Code has cleaned its transcript
// away. Its own table, made on first use: the store's schema and a code-only
// rollback stay as they are, and nothing else is touched.
type Statements = { all: StatementSync; put: StatementSync; sessions: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec(`CREATE TABLE IF NOT EXISTS task_usage (task INTEGER NOT NULL, part TEXT NOT NULL, data TEXT NOT NULL,
      updatedAt INTEGER NOT NULL, PRIMARY KEY(task, part))`);
    found = {
      all: db.prepare('SELECT part, data FROM task_usage WHERE task=?'),
      put: db.prepare(`INSERT INTO task_usage(task,part,data,updatedAt) VALUES (?,?,?,?)
        ON CONFLICT(task,part) DO UPDATE SET data=excluded.data, updatedAt=excluded.updatedAt`),
      sessions: db.prepare('SELECT id, seat, model, sessionId, transcriptPath, contextTokens, lastTurnAt FROM agent_sessions WHERE logical=? ORDER BY id'),
    };
    made.set(db, found);
  }
  return found;
}

export type UsageSession = { id: number; seat: string | null; model: string | null; sessionId: string | null; transcriptPath: string | null;
  contextTokens: number | null; lastTurnAt: number | null };

export function usageSessions(db: DatabaseSync, logical: string): UsageSession[] {
  return statements(db).sessions.all(logical) as UsageSession[];
}

// part → its saved JSON.
export function savedTaskUsage(db: DatabaseSync, task: number): Map<string, string> {
  return new Map((statements(db).all.all(task) as { part: string; data: string }[]).map(row => [row.part, row.data]));
}

export function saveTaskUsage(db: DatabaseSync, task: number, part: string, data: string, now = Date.now()): void {
  statements(db).put.run(task, part, data, now);
}
