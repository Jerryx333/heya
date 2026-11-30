import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { readConfig, defaultTimezone } from '../config/index.ts';
import { localDate } from './parse.ts';
import { shiftDay } from './collect.ts';
export function reviewStatus(home: string, db: DatabaseSync, now = Date.now()) {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='review_days'").get()) return null;
  let config; try { config = readConfig(home); } catch { /* Use recorded sources if config is unavailable. */ }
  const today = localDate(now, config?.timezone ?? defaultTimezone());
  const meta = (key: string) => { const row = db.prepare('SELECT value FROM metadata WHERE key=?').get(key); return row ? JSON.parse(String(row.value)) : null; };
  const sources = config?.review?.sources ?? db.prepare('SELECT DISTINCT source FROM review_days ORDER BY source').all().map(r => ({ name: String(r.source), kind: null }));
  return { dir: join(home, 'review'), sources: sources.map(s => ({ name: s.name, kind: s.kind,
    latest: db.prepare('SELECT max(date) AS date FROM review_days WHERE source=?').get(s.name)?.date ?? null,
    pending: Number(db.prepare('SELECT count(*) AS n FROM review_days WHERE source=? AND date>=? AND date<? AND turns>0 AND reviewedAt IS NULL').get(s.name, shiftDay(today, -7), today)!.n),
    failure: meta(`reviewFailure:${s.name}`) })), mirror: config?.review?.mirror ? { ...config.review.mirror, mirroredAt: meta('reviewMirroredAt'), failure: meta('reviewMirrorFailure') } : null };
}
