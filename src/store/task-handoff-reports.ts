import type { DatabaseSync, StatementSync } from 'node:sqlite';

type Statements = { get: StatementSync; put: StatementSync };
const cache = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let s = cache.get(db);
  if (!s) {
    db.exec('CREATE TABLE IF NOT EXISTS task_handoff_reports (ref TEXT PRIMARY KEY, requestId TEXT NOT NULL)');
    s = { get: db.prepare('SELECT requestId FROM task_handoff_reports WHERE ref=?'),
      put: db.prepare('INSERT INTO task_handoff_reports(ref,requestId) VALUES (?,?)') };
    cache.set(db, s);
  }
  return s;
}
export function handoffRequest(db: DatabaseSync, ref: string): string | undefined {
  return (statements(db).get.get(ref) as { requestId: string } | undefined)?.requestId;
}
export function rememberHandoff(db: DatabaseSync, ref: string, requestId: string): void {
  statements(db).put.run(ref, requestId);
}
