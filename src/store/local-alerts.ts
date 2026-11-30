import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { dismissHighlight, dismissedHighlights } from './categories.ts';
import { APP_OUTLET } from '../channels/outlet.ts';
import { redact } from '../security/redact.ts';
import type { Store } from './index.ts';

// Alerts from the owner's own background scripts on this Mac (launchd jobs, no agent
// session, no HEYA_AGENT_TOKEN), straight into 待处理 on Heya's 要事 page. `heya alert <key> <title> <body>` writes them into heya.db itself: no
// listener, no new port, nothing a LAN or tunnel client can reach. Who may write is who
// may write ~/.heya (0700): this Mac's same user, as with every other `heya` command that
// opens the store. The message goes out like heya's own notices (outbox → the owner's
// outlet); it is never a request to the main session, so no model is called.
// Its source `local-alert:<key>:<ms>` makes it an alert (categories.ts ALERT_SOURCE)
// that stands until 知道了 or a day on (highlights.ts STANDING_ALERT).

// The whole check is that only this user can write the state directory: refuse unless
// ~/.heya (HEYA_HOME) is a real directory this user owns with no group or other access,
// and heya.db, when there, is this user's too (codex-sol review of). Redaction is
// by shape plus what this process knows: the daemon's registered secrets (keychain,
// tokens) are not loaded here, as with every other `heya` command that writes the store.
export function privateHome(home: string, uid = process.getuid?.()): boolean {
  try {
    const dir = lstatSync(home);
    if (!dir.isDirectory() || uid === undefined || dir.uid !== uid || (dir.mode & 0o077) !== 0) return false;
    for (const name of ['heya.db', 'heya.db-wal', 'heya.db-shm']) {
      let file;
      try { file = lstatSync(join(home, name)); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; return false; }
      if (!file.isFile() || file.uid !== uid) return false;
    }
    return true;
  } catch { return false; }
}

export const LOCAL_ALERT_KEY = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const TITLE_MAX = 100, BODY_MAX = 2000;
// Per key: no new alert within 10 minutes of the last one (deduped or not), so a script
// stuck in a loop cannot flood; all keys together at most 20 an hour.
export const KEY_GAP_MS = 10 * 60_000, HOURLY_MAX = 20;
const STANDING_MS = 24 * 3_600_000, KEEP_MS = 7 * 24 * 3_600_000;

export type LocalAlertResult =
  | { status: 'queued'; source: string }
  // The same key still stands in 待处理 (not marked seen, within a day): one entry is enough.
  | { status: 'deduped'; eventId?: number }
  | { status: 'rate-limited'; reason: 'key' | 'hourly'; retryAfterMs: number }
  | { status: 'invalid'; reason: 'key' | 'title' | 'body' };

const chars = (text: string) => Array.from(text).length;
// Control characters other than the body's line breaks and tabs are refused, not stripped.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/;

export function checkLocalAlert(key: string, title: string, body: string): LocalAlertResult | undefined {
  if (!LOCAL_ALERT_KEY.test(key)) return { status: 'invalid', reason: 'key' };
  const t = title.trim();
  if (!t || chars(t) > TITLE_MAX || /[\n\r\t]/.test(t) || CONTROL.test(t)) return { status: 'invalid', reason: 'title' };
  const b = body.trim();
  if (!b || chars(b) > BODY_MAX || CONTROL.test(b)) return { status: 'invalid', reason: 'body' };
  return undefined;
}

type AlertInput = { key: string; title: string; body: string };
type AlertTable = 'local_alerts' | 'resource_alerts';

function table(store: Store, name: AlertTable): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS ${name} (source TEXT PRIMARY KEY, key TEXT NOT NULL, createdAt INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ${name}_key ON ${name}(key, createdAt)`);
}

// `outlet`: the owner's outlet heya's own notices go to (the App when configured, else
// the Discord home channel or DM); the store must record events on it (setEventOutlets).
export function enqueueLocalAlert(store: Store, input: AlertInput & { outlet: string; task?: number; actions?: string[] }, now = Date.now()): LocalAlertResult {
  return enqueueAlert(store, input, 'local_alerts', now, (source, content) =>
    store.enqueueNotice(source, { to: input.outlet, content, replyTo: source, chunk: 0, chunks: 1 }, now, { task: input.task, actions: input.actions }));
}

export function enqueueResourceAlert(store: Store, input: AlertInput, now: number): LocalAlertResult {
  return enqueueAlert(store, input, 'resource_alerts', now, (source, content) =>
    store.writeEvent(`out:${source}`, 'out', APP_OUTLET, null, redact(content), { type: 'notice', category: 'alert', highlightsOnly: true }, now));
}

export function resolveResourceAlerts(store: Store, keys: ReadonlySet<string>, now: number): void {
  table(store, 'resource_alerts');
  const events = store.prepare(`SELECT a.key,e.id FROM resource_alerts a JOIN conversation_events e ON e.key='out:' || a.source
    WHERE a.createdAt>?`).all(now - STANDING_MS);
  for (const event of events) {
    if (keys.has(String(event.key))) dismissHighlight(store.db, Number(event.id), now);
  }
}

function enqueueAlert(store: Store, input: AlertInput, name: AlertTable, now: number,
  write: (source: string, content: string) => void): LocalAlertResult {
  const invalid = checkLocalAlert(input.key, input.title, input.body);
  if (invalid) return invalid;
  table(store, name);
  return store.transaction((): LocalAlertResult => {
    const db = store.db;
    store.prepare(`DELETE FROM ${name} WHERE createdAt<?`).run(now - KEEP_MS);
    const last = store.prepare(`SELECT source,createdAt FROM ${name} WHERE key=? ORDER BY createdAt DESC LIMIT 1`).get(input.key) as { source: string; createdAt: number } | undefined;
    if (last && now - last.createdAt < STANDING_MS) {
      const event = db.prepare("SELECT id FROM conversation_events WHERE key=? AND kind='out'").get(`out:${last.source}`) as { id: number } | undefined;
      if (!event) return { status: 'deduped' };
      if (!dismissedHighlights(db).has(event.id)) return { status: 'deduped', eventId: event.id };
    }
    if (last && now - last.createdAt < KEY_GAP_MS) return { status: 'rate-limited', reason: 'key', retryAfterMs: last.createdAt + KEY_GAP_MS - now };
    const hour = store.prepare(`SELECT createdAt FROM ${name} WHERE createdAt>? ORDER BY createdAt LIMIT ?`).all(now - 3_600_000, HOURLY_MAX) as { createdAt: number }[];
    if (hour.length >= HOURLY_MAX) return { status: 'rate-limited', reason: 'hourly', retryAfterMs: hour[0]!.createdAt + 3_600_000 - now };
    // Two alerts of one key in the same millisecond cannot happen past the gap above.
    const source = `local-alert:${name === 'resource_alerts' ? 'resource:' : ''}${input.key}:${now}`;
    store.prepare(`INSERT INTO ${name}(source,key,createdAt) VALUES (?,?,?)`).run(source, input.key, now);
    write(source, `${input.title.trim()}\n\n${input.body.trim()}`);
    return { status: 'queued', source };
  });
}
