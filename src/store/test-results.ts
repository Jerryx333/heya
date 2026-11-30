import type { DatabaseSync } from 'node:sqlite';
import type { GateFailure } from '../deploy/gate-failures.ts';

export function ensureTestResults(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS test_results (
    "commit" TEXT NOT NULL, gates TEXT NOT NULL, failures_json TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY ("commit", gates)
  )`);
}

export function testResult(db: DatabaseSync, commit: string, gates: string) {
  const row = db.prepare('SELECT failures_json FROM test_results WHERE "commit"=? AND gates=? AND at>?').get(commit, gates, Date.now() - 24 * 60 * 60 * 1000);
  return row ? JSON.parse(String(row.failures_json)) as GateFailure[][] : undefined;
}

export function saveTestResult(db: DatabaseSync, commit: string, gates: string, failures: GateFailure[][]) {
  db.prepare('INSERT OR REPLACE INTO test_results VALUES (?, ?, ?, ?)').run(commit, gates, JSON.stringify(failures), Date.now());
}
