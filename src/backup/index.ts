import { privateFiles } from '../platform/index.ts';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { join } from 'node:path';
import type { Store } from '../store/index.ts';
import { localTime, timeReached } from '../schedule/index.ts';
import { rotateLogs } from '../daemon/logs.ts';
import { archiveRequests, backupRequestArchive } from '../store/request-archive.ts';

export function backupDates(home: string): string[] {
  const root = join(home, 'backups');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()
    && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)
    && ['.db.gz', '.db'].some(suffix => ['state', 'heya'].every(name =>
      existsSync(join(root, entry.name, name + suffix)))))
    .map(entry => entry.name).sort();
}
export async function dailyBackup(home: string, config: { at: string; everyDays?: number; keep: number; keepManual?: number }, timezone: string,
  now: Date, core: { backup(path: string): Promise<void> }, store: Store,
  log: (message: string) => void = console.error, native?: { backup(path: string, applicationSnapshot?: string): Promise<void> }): Promise<void> {
  const local = localTime(now, timezone);
  if (!timeReached(local.time, config.at)) return;
  const root = join(home, 'backups'), target = join(root, local.date), temp = target + '.tmp';
  try {
    mkdirSync(root, { recursive: true });
    // Remove crash leftovers even when the next backup is not due yet.
    for (const entry of readdirSync(root)) {
      if (/^\d{4}-\d{2}-\d{2}\.tmp$/.test(entry)) rmSync(join(root, entry), { recursive: true, force: true });
    }
    const last = backupDates(home).at(-1);
    // UTC midnights represent local calendar dates, avoiding DST-length days.
    const elapsedDays = last === undefined ? Infinity
      : (Date.parse(`${local.date}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000;
    if (elapsedDays >= (config.everyDays ?? 1)) {
      mkdirSync(temp);
      await core.backup(join(temp, 'state.db'));
      // Snapshot application intent first. Durable history may be newer, never older than its mapping.
      // Recovery treats incomplete intents as unknown instead of replaying them.
      store.backup(join(temp, 'heya.db'));
      for (const name of ['config.json', 'agent-tools.json']) if (existsSync(join(home, name))) {
        copyFileSync(join(home, name), join(temp, name)); privateFiles.protect(join(temp, name), 0o600);
      }
      if (existsSync(join(home, 'agent-api.db'))) {
        if (!native) throw new Error('Native backup unavailable');
        await native.backup(join(temp, 'agent-api.db'), join(temp, 'heya.db'));
      }
      // Old request text lives in heya-archive.db; restored beside heya.db.
      const archived = backupRequestArchive(home, join(temp, 'heya-archive.db'));
      for (const name of ['state.db', 'heya.db', ...existsSync(join(temp, 'agent-api.db')) ? ['agent-api.db'] : [], ...archived ? ['heya-archive.db'] : []]) {
        const path = join(temp, name);
        await pipeline(createReadStream(path), createGzip({ level: 9 }), createWriteStream(path + '.gz'));
        rmSync(path);
      }
      renameSync(temp, target);
    }
    for (const date of backupDates(home).slice(0, -config.keep)) rmSync(join(root, date), { recursive: true });
  } catch {
    // Fixed text avoids disclosing provider keys or untrusted filesystem error details.
    log('Daily backup failed');
  } finally {
    try {
      // Retry on every tick after at, including days when a daily backup is not due.
      const manual = readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !/^\d{4}-\d{2}-\d{2}(?:\.tmp)?$/.test(entry.name))
        .map(entry => ({ name: entry.name, mtime: statSync(join(root, entry.name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
      for (const entry of manual.slice(config.keepManual ?? 3)) rmSync(join(root, entry.name), { recursive: true });
    } catch { log('Manual backup cleanup failed'); }
    try { rotateLogs(home); } catch { log('Log rotation failed'); }
    try {
      if (store.readMetadata('tidyDate') !== local.date) {
        tidyHome(home, store, now.getTime());
        store.metadata('tidyDate', local.date);
      }
    } catch { log('Home tidy failed'); }
    try {
      if (store.readMetadata('cleanupDate') !== local.date) {
        store.cleanup(now.getTime(), local.date);
        store.metadata('cleanupDate', local.date);
      }
    } catch { log('Daily cleanup failed'); }
    // After the backup, so the day's backup still holds the text in heya.db too.
    try {
      if (store.readMetadata('archiveDate') !== local.date) {
        archiveRequests(store.db, now.getTime());
        store.metadata('archiveDate', local.date);
      }
    } catch { log('Request archive failed'); }
  }
}

const CONFIG_COPY = /^config\.(json\.)?(bak|before)/;
const KEEP_CONFIG_COPIES = 5, SETTINGS_GRACE_MS = 7 * 86_400_000;

// Leftovers in HEYA_HOME. A session's Claude settings file is rewritten on every
// start, so one whose session ended over a week ago is dead weight. The root keeps
// the newest hand-made config copies; older ones move to config-history/, never deleted.
export function tidyHome(home: string, store: Pick<Store, 'agentSession'>, now: number): void {
  const agent = join(home, 'agent');
  if (existsSync(agent)) for (const name of readdirSync(agent)) {
    const id = /^claude-settings-([1-9]\d*)\.json$/.exec(name)?.[1];
    const session = id === undefined ? undefined : store.agentSession(Number(id));
    if (session?.status === 'ended' && (session.endedAt ?? now) < now - SETTINGS_GRACE_MS) rmSync(join(agent, name), { force: true });
  }
  const copies = readdirSync(home, { withFileTypes: true }).filter(entry => entry.isFile() && CONFIG_COPY.test(entry.name))
    .map(entry => ({ name: entry.name, mtime: statSync(join(home, entry.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? 1 : -1));
  if (copies.length <= KEEP_CONFIG_COPIES) return;
  const history = join(home, 'config-history');
  mkdirSync(history, { recursive: true, mode: 0o700 });
  for (const copy of copies.slice(KEEP_CONFIG_COPIES)) renameSync(join(home, copy.name), join(history, copy.name));
}

