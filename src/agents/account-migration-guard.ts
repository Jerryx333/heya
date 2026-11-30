import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Run before config/key reads, and again under daemon ownership to close the lock race.
export function assertAccountMigrationComplete(home: string): void {
  if (existsSync(join(home, 'account-identity.pending.json'))) throw new Error('account-identity-migration-pending');
  const file = join(home, 'heya.db');
  if (!existsSync(file)) return;
  // A short wait as the store's own busy_timeout: at a start right after a crash or beside a writer this read
  // otherwise failed at once with「database is locked」and the daemon exited.
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='migration_state'").get()) return;
    if (db.prepare("SELECT value FROM migration_state WHERE key='account-identity-v1'").get()?.value === 'db-done') {
      throw new Error('account-identity-migration-pending');
    }
  } finally { db.close(); }
}
