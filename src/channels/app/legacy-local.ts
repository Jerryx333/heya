import { isWindows } from '../../platform/os.ts';
import { legacyMigrated } from '../../store/app-local.ts';
import type { DatabaseSync } from 'node:sqlite';

export const LEGACY_LOCAL_TCP_UNTIL = '2026-12-31';
const DAY = 86_400_000;

export function legacyLocalPolicy(setting: string | undefined, log: (line: string) => void, windows = isWindows) {
  const deadline = Date.parse(LEGACY_LOCAL_TCP_UNTIL) + DAY;
  const requested = setting && setting !== 'off' ? Date.parse(setting) + DAY : deadline;
  const until = Math.min(deadline + 30 * DAY, requested);
  if (!windows && requested > until) log('app http: legacy local TCP deadline capped');
  return {
    date: new Date(until - DAY).toISOString().slice(0, 10),
    enabled: (db: DatabaseSync | undefined, now: number, persist = false) => setting !== 'off' && (windows || now < until
      && (setting !== undefined || !db || !legacyMigrated(db, now, persist))),
  };
}
