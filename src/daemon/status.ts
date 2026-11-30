import type { DeployBoot } from './deploy-restart.ts';
import { reviewStatus } from '../review/status.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { counts } from '../store/index.ts';
import { lockHeld } from './lock.ts';
import { restartStatus } from './restart-queue.ts';
import { backupDates } from '../backup/index.ts';
export function status(home: string) {
  const running = lockHeld(join(home, 'daemon.lock'));
  let pid: number | null = null, startedAt: string | null = null, engine: string | null = null, commit: string | null = null;
  let deployBoot: DeployBoot | null = null;
  let storage: unknown = { stateDb: null, heyaDb: null };
  let outbox = { pending: 0, sent: 0, unknown: 0, failed: 0 };
  let lastError: unknown = null;
  let discord: unknown = null;
  let review: unknown = null;
  // Batched restarts: requests waiting and when the next restart is due.
  let restart: { waiting: number; dueAt: string | null } = { waiting: 0, dueAt: null };
  const dates = backupDates(home);
  const backup = { last: dates.length ? join(home, 'backups', dates.at(-1)!) : null, at: '04:00' };
  if (existsSync(join(home, 'heya.db'))) {
    // Normal read-only WAL opens can create sidecars. Existing WAL + SHM must
    // still be read (e.g. after SIGKILL or while a management Store is open).
    // Otherwise immutable avoids creating them for an idle database.
    const path = join(home, 'heya.db');
    const hasWal = existsSync(path + '-wal') && existsSync(path + '-shm');
    const db = new DatabaseSync(running || hasWal ? path : `${pathToFileURL(path).href}?immutable=1`, { readOnly: true });
    try {
      review = reviewStatus(home, db);
      const identity = db.prepare("SELECT key,value FROM metadata WHERE key IN ('pid','startedAt','engine','sourceCommit','deployBoot')").all();
      for (const item of identity) {
        const value: unknown = JSON.parse(String(item.value));
        if (item.key === 'pid') pid = Number(value);
        else if (item.key === 'startedAt') startedAt = String(value);
        else if (item.key === 'deployBoot') deployBoot = value as DeployBoot;
        else if (item.key === 'sourceCommit') commit = typeof value === 'string' ? value : null;
        // The commit of the engine of Heya for friends the daemon runs from.
        else engine = typeof value === 'string' ? value : null;
      }
      const row = db.prepare("SELECT value FROM metadata WHERE key='storage'").get();
      if (row) storage = JSON.parse(String(row.value));
      outbox = counts(db);
      const error = db.prepare("SELECT value FROM metadata WHERE key='lastError'").get();
      if (error) lastError = JSON.parse(String(error.value));
      const backupAt = db.prepare("SELECT value FROM metadata WHERE key='backupAt'").get();
      if (backupAt) backup.at = String(JSON.parse(String(backupAt.value)));
      if (running) {
        const connection = db.prepare("SELECT value FROM metadata WHERE key='discord'").get();
        if (connection) discord = JSON.parse(String(connection.value));
      }
      if (running) restart = restartStatus(db, startedAt);
    } finally { db.close(); }
  }
  return { running, pid: running ? pid : null, startedAt: running ? startedAt : null, engine: running ? engine : null, commit: running ? commit : null, deployBoot, storage, outbox, lastError, backup, discord, review, restart };
}
