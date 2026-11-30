import type { DatabaseSync } from 'node:sqlite';

// Heya's settings changed: one counter every settings write bumps in its own
// transaction — `heya team`/`heya ai`/… from a task as much as the App's own pages. The
// daemon reads it every half second and sends the App a `settings` frame when it moved,
// so a change made from the terminal shows at once. restartAt: a change only the next
// daemon start takes (an account, the small model), asked for by a CLI; the daemon
// restarts once idle the way a change on Heya's AI page does.
export function ensureSettingsRev(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS settings_rev (id INTEGER PRIMARY KEY CHECK(id=1), rev INTEGER NOT NULL, at INTEGER NOT NULL, restartAt INTEGER)');
}
export function bumpSettings(db: DatabaseSync, now: number, options: { restart?: boolean } = {}): void {
  db.prepare(`INSERT INTO settings_rev(id,rev,at,restartAt) VALUES (1,1,?,?) ON CONFLICT(id) DO UPDATE SET rev=rev+1,at=excluded.at,
    restartAt=COALESCE(excluded.restartAt,restartAt)`).run(now, options.restart ? now : null);
}
export function settingsRev(db: DatabaseSync): { rev: number; restartAt: number | null } {
  const row = db.prepare('SELECT rev,restartAt FROM settings_rev WHERE id=1').get();
  return { rev: Number(row?.rev ?? 0), restartAt: row?.restartAt == null ? null : Number(row.restartAt) };
}
