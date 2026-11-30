import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { bumpSettings, ensureSettingsRev } from '../store/settings-rev.ts';

// A CLI changed a setting outside heya.db's own writes (config.json, aiw's dispatch file,
// Heya's files): tell the daemon, which tells the App. restart: only the next
// start takes it; the daemon restarts once idle. Best effort: a heya never started has no
// heya.db yet, and its next start reads everything anew anyway.
export function settingsChanged(home: string, options: { restart?: boolean } = {}, now = Date.now()): void {
  const path = join(home, 'heya.db');
  if (!existsSync(path)) return;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { timeout: 5000 });
    ensureSettingsRev(db); bumpSettings(db, now, options);
  } catch { /* The App sees it at its next read. */ } finally { db?.close(); }
}
