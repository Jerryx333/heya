import type { DatabaseSync } from 'node:sqlite';
import type { AgyBucket } from '../agent/runners/agy-quota.ts';

export function ensureAgyQuota(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agy_quota (
    account TEXT NOT NULL, bucket TEXT NOT NULL, window TEXT NOT NULL, remaining REAL NOT NULL,
    reset_at INTEGER, fetched_at INTEGER NOT NULL, PRIMARY KEY(account, bucket)
  )`);
}
export function saveAgyQuota(db: DatabaseSync, account: string, at: number, buckets: AgyBucket[]): void {
  const save = db.prepare(`INSERT INTO agy_quota (account,bucket,window,remaining,reset_at,fetched_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(account,bucket) DO UPDATE SET window=excluded.window,remaining=excluded.remaining,reset_at=excluded.reset_at,fetched_at=excluded.fetched_at
    WHERE excluded.fetched_at >= agy_quota.fetched_at`);
  for (const bucket of buckets) save.run(account, bucket.id, bucket.window, bucket.remaining, bucket.resetAt, at);
}
export function agyQuotas(db: DatabaseSync, account: string): { bucket: string; window: 'weekly' | '5h'; remaining: number; reset_at: number | null; fetched_at: number }[] {
  return db.prepare('SELECT bucket,window,remaining,reset_at,fetched_at FROM agy_quota WHERE account=? ORDER BY bucket').all(account) as ReturnType<typeof agyQuotas>;
}
