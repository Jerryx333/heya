import { redact } from '../security/redact.ts';
import type { Store } from './index.ts';

// Work review days (review_days) and the owner's open items (open_items, `heya todo`), as Store's methods of the same names.
export type ReviewDay = { source: string; date: string; sessions: number; turns: number; digestBytes: number; archiveBytes: number;
  collectedAt: number; reviewedAt: number | null };
export type NewReviewDay = Omit<ReviewDay, 'collectedAt' | 'reviewedAt'>;
export type OpenItem = { id: number; title: string; detail: string; origin: string | null; createdAt: number; updatedAt: number;
  closedAt: number | null; closeNote: string | null };
// Validate before redaction, as for memory cards; errors never include the supplied text.
function todoText(value: string, field: string, max: number, oneLine = false, required = true): string {
  const text = value.trim();
  if ((required && !text) || text.length > max || text.includes('\0') || (oneLine && /[\r\n]/.test(text)))
    throw new Error(`todo: ${field} must be ${oneLine ? 'one line' : 'nonempty text'} of at most ${max} characters`);
  return redact(text);
}

export function recordReviewDays(store: Store, rows: readonly NewReviewDay[], now: number): void {
  // A savepoint also works when the caller opened a transaction directly on db.
  store.db.exec('SAVEPOINT review_days');
  try {
    const insert = store.prepare(`INSERT INTO review_days
      (source,date,sessions,turns,digestBytes,archiveBytes,collectedAt,reviewedAt) VALUES (?,?,?,?,?,?,?,NULL)
      ON CONFLICT(source,date) DO NOTHING`);
    for (const row of rows) insert.run(row.source, row.date, row.sessions, row.turns, row.digestBytes, row.archiveBytes, now);
    store.db.exec('RELEASE review_days');
  } catch (error) { store.db.exec('ROLLBACK TO review_days; RELEASE review_days'); throw error; }
}
export function reviewDays(store: Store, source?: string): ReviewDay[] {
  return (source === undefined
    ? store.prepare('SELECT * FROM review_days ORDER BY source,date').all()
    : store.prepare('SELECT * FROM review_days WHERE source=? ORDER BY source,date').all(source)) as ReviewDay[];
}
export function markReviewed(store: Store, source: string, date: string, now: number): boolean {
  return store.prepare('UPDATE review_days SET reviewedAt=? WHERE source=? AND date=? AND reviewedAt IS NULL')
    .run(now, source, date).changes === 1;
}
export function pendingReview(store: Store, today: string, limit = 8): ReviewDay[] {
  // UTC date arithmetic shifts calendar days without local timezone or DST offsets.
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 7);
  return store.prepare(`SELECT * FROM review_days WHERE date>=? AND date<? AND turns>0 AND reviewedAt IS NULL
    ORDER BY date,source LIMIT ?`).all(date.toISOString().slice(0, 10), today, limit) as ReviewDay[];
}
export function addOpenItem(store: Store, title: string, detail: string, origin: string | undefined, now: number): number {
  const heading = todoText(title, 'title', 200, true), body = todoText(detail, 'detail', 2000);
  const from = origin === undefined ? null : todoText(origin, 'origin', 200, true, false);
  return Number(store.prepare('INSERT INTO open_items(title,detail,origin,createdAt,updatedAt) VALUES (?,?,?,?,?)')
    .run(heading, body, from, now, now).lastInsertRowid);
}
export function openItems(store: Store, now: number): OpenItem[] {
  return store.prepare('SELECT * FROM open_items WHERE closedAt IS NULL OR closedAt>=? ORDER BY id')
    .all(now - 7 * 86_400_000) as OpenItem[];
}
// `title` replaces a heading that no longer matches what is left to do; omitted, the title stays.
export function updateOpenItem(store: Store, id: number, detail: string, now: number, title?: string): void {
  const body = todoText(detail, 'detail', 2000);
  const heading = title === undefined ? undefined : todoText(title, 'title', 200, true);
  const result = heading === undefined
    ? store.prepare('UPDATE open_items SET detail=?,updatedAt=? WHERE id=?').run(body, now, id)
    : store.prepare('UPDATE open_items SET title=?,detail=?,updatedAt=? WHERE id=?').run(heading, body, now, id);
  if (result.changes !== 1) throw new Error('todo: item not found');
}
export function closeOpenItem(store: Store, id: number, note: string, now: number): void {
  const basis = todoText(note, 'closeNote', 500);
  store.transaction(() => {
    const row = store.prepare('SELECT closedAt FROM open_items WHERE id=?').get(id);
    if (!row) throw new Error('todo: item not found');
    if (row.closedAt !== null) throw new Error('todo: item already closed');
    store.prepare('UPDATE open_items SET closedAt=?,closeNote=?,updatedAt=? WHERE id=?').run(now, basis, now, id);
  });
}
export function removeOpenItem(store: Store, id: number): void {
  if (store.prepare('DELETE FROM open_items WHERE id=?').run(id).changes !== 1) throw new Error('todo: item not found');
}
