import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from './index.ts';

export function migrateAppLocal(store: Store): void {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS app_local_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS app_local_devices (
      id TEXT PRIMARY KEY REFERENCES app_devices(id) ON DELETE CASCADE,
      socketAt INTEGER, tcpAt INTEGER
    );
  `);
}

export function localInstance(store: Store): string {
  const read = () => store.prepare("SELECT value FROM app_local_state WHERE key='instance'").get()?.value;
  const existing = read();
  if (typeof existing === 'string') return existing;
  store.prepare("INSERT OR IGNORE INTO app_local_state VALUES ('instance', ?)").run(randomBytes(32).toString('base64url'));
  return read() as string;
}

export function noteAppLocal(store: Store, id: string, kind: 'socket' | 'tcp', now: number): void {
  const column = kind === 'socket' ? 'socketAt' : 'tcpAt';
  store.prepare(`INSERT INTO app_local_devices(id, ${column})
    SELECT id, ? FROM app_devices WHERE id=? AND status='active'
    ON CONFLICT(id) DO UPDATE SET ${column}=max(coalesce(${column}, excluded.${column}), excluded.${column})`).run(now, id);
}

export const LEGACY_WINDOW_MS = 7 * 86_400_000;

export function recentLegacyDevices(db: DatabaseSync, now: number): string[] {
  return db.prepare(`SELECT name FROM app_devices JOIN app_local_devices USING(id)
    WHERE tcpAt > ? ORDER BY name, id`).all(now - LEGACY_WINDOW_MS).map(row => String(row.name));
}

export function legacySocketSeen(db: DatabaseSync): boolean {
  return !!db.prepare('SELECT 1 FROM app_local_devices WHERE socketAt IS NOT NULL LIMIT 1').get();
}

export function legacyMigrated(db: DatabaseSync, now: number, persist = false): boolean {
  if (db.prepare("SELECT 1 FROM app_local_state WHERE key='legacy-closed'").get()) return true;
  if (!legacySocketSeen(db)) return false;
  const remaining = db.prepare(`SELECT 1 FROM app_local_devices
    WHERE tcpAt > ? AND (socketAt IS NULL OR socketAt <= tcpAt) LIMIT 1`).get(now - LEGACY_WINDOW_MS);
  if (remaining) return false;
  if (persist) db.prepare("INSERT OR IGNORE INTO app_local_state VALUES ('legacy-closed', '1')").run();
  return true;
}
