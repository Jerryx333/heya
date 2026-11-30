import type { DatabaseSync, StatementSync } from 'node:sqlite';

// Task sessions a give-up could not restart, their Mac away: the restart is owed and
// done before anything else reaches the session, after a daemon restart too. Its own table,
// made on first use, so the store's schema and its code-only rollback stay as they are; not a
// pendingAction, which a seat switch overwrites. Statements once per connection (docs/spec.md「代码约定」).
type Statements = { one: StatementSync; owe: StatementSync; clear: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec('CREATE TABLE IF NOT EXISTS agent_owed_restarts (sessionRow INTEGER PRIMARY KEY, owedAt INTEGER NOT NULL)');
    found = {
      one: db.prepare('SELECT 1 FROM agent_owed_restarts WHERE sessionRow=?'),
      owe: db.prepare('INSERT OR IGNORE INTO agent_owed_restarts(sessionRow,owedAt) VALUES (?,?)'),
      clear: db.prepare('DELETE FROM agent_owed_restarts WHERE sessionRow=?'),
    };
    made.set(db, found);
  }
  return found;
}

export function restartOwed(db: DatabaseSync, sessionRow: number): boolean {
  return statements(db).one.get(sessionRow) !== undefined;
}

export function setRestartOwed(db: DatabaseSync, sessionRow: number, owed: boolean, now: number): void {
  const s = statements(db);
  if (owed) s.owe.run(sessionRow, now); else s.clear.run(sessionRow);
}
