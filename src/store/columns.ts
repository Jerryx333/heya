import type { DatabaseSync } from 'node:sqlite';

// A column added on first use. Two processes (the daemon and a CLI) may both find it missing in the
// PRAGMA check and both ALTER: the one that loses gets "duplicate column name", which is the column
// already being there — not a failure.
export function addColumn(db: DatabaseSync, sql: string): void {
  try { db.exec(sql); } catch (error) {
    if (!/duplicate column name/i.test((error as Error).message)) throw error;
  }
}
