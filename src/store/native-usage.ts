import type { DatabaseSync } from 'node:sqlite';
import type { ModelUsage } from '../agent/usage.ts';

// Optional table: old databases and CLI-only installations stay unchanged.
export function nativeUsage(db: DatabaseSync, session: number): { models: ModelUsage[]; unknown: boolean } | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_usage'").get()) return;
  const row = db.prepare('SELECT data,unknown FROM native_usage WHERE session=?').get(session) as { data: string; unknown: number } | undefined;
  if (!row) return;
  const buckets = JSON.parse(row.data) as Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
  return { models: Object.entries(buckets).map(([key, value]) => ({ model: key.slice(key.indexOf('/') + 1), input: value.input,
    output: value.output, cacheRead: value.cacheRead, cacheWrite: value.cacheWrite, activeMs: 0 })), unknown: row.unknown === 1 };
}
