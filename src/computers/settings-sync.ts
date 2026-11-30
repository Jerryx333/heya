// The owner's settings kept the same on each of the account's computers (老板 「我是希望所有设置都可以多台
// 同步」; docs/design/computers.md 设置跨电脑同步). Unlike the switches (pause-sync.ts, stamped where they are
// written), a setting is watched: on the daemon's timer each item of the list (settings/sync-items.ts) is read,
// and a value other than the one last seen here gets a new local version (setting_clock). So a change is caught
// however it was made: Heya, the CLI, or the Mac writing its own files. A value never seen before is only noted
// (version 0, not sent): a computer upgraded later never overwrites the others with what it has; the first
// alignment is `heya computer settings push`. Sending, acks and holding back from a computer that does not say it
// takes them are the switches' (one more kind in the same outbox). There the later version wins; the value is
// written as that computer knows things (account-refs.ts), and what it does not have is left and noted
// (setting_skip), shown on its settings page.
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from '../store/index.ts';
import { enqueue, type Envelope } from './outbox.ts';
import { localAccount, refNames, type AccountRefs } from './account-refs.ts';

export const SETTING_KIND = 'setting', SETTINGS_SYNC_FEATURE = 'settings-sync-v1';
const KEY = /^[a-z][a-z0-9-]*(:[\w.@%/+-]{1,200}){0,2}$/;
const MAX_VALUE = 64 * 1024;

// An item as the list gives it: read here (undefined: nothing to sync on this computer), written from elsewhere.
// `write` returns what it left out because this computer does not have it (shown as 「没有 X」).
export type SyncWrite = { account: (agent: string, account: string) => string | undefined };
export type SyncItem = {
  key: string;
  read: () => unknown;
  write: (value: unknown, as: SyncWrite) => string[] | void;
  labels?: (value: unknown) => Record<string, string>;
  refs?: (value: unknown) => AccountRefs; // the names of each account the value names, for the other side
};
export type SyncItems = { list: () => SyncItem[]; get: (key: string) => SyncItem | undefined };
export type SettingsSyncContext = { self: string; items: SyncItems; log?: (line: string) => void };

const SCHEMA = `CREATE TABLE IF NOT EXISTS setting_clock (key TEXT PRIMARY KEY, at INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT '', seen TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS setting_sent (peer TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, origin TEXT NOT NULL, id TEXT NOT NULL, acked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(peer, key));
  CREATE TABLE IF NOT EXISTS setting_skip (key TEXT PRIMARY KEY, what TEXT NOT NULL, at INTEGER NOT NULL, origin TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS setting_skip_display (key TEXT PRIMARY KEY, labels TEXT NOT NULL, at INTEGER NOT NULL, origin TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS computer_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT NOT NULL, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, at INTEGER NOT NULL);`;
const schema = (db: DatabaseSync): void => { db.exec(SCHEMA); };

type Clock = { at: number; origin: string; seen: string };
function clock(db: DatabaseSync, key: string): Clock | undefined {
  return db.prepare('SELECT at, origin, seen FROM setting_clock WHERE key=?').get(key) as Clock | undefined;
}
function setClock(db: DatabaseSync, key: string, at: number, origin: string, seen: string): void {
  db.prepare(`INSERT INTO setting_clock(key,at,origin,seen) VALUES(?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET at=excluded.at, origin=excluded.origin, seen=excluded.seen`).run(key, at, origin, seen);
}
const BASELINE = '#baseline'; // a row of its own: the first look was made (never sent: version 0, not a key)
const nextVersion = (now: number, last: number) => Math.max(now, last + 1);
const shown = (value: unknown): string => JSON.stringify(value === undefined ? null : value);
function readItem(item: SyncItem, log?: (line: string) => void): string | undefined {
  try { const value = item.read(); return value === undefined ? undefined : shown(value); }
  catch (error) { log?.(`computers: setting ${item.key} unreadable: ${(error as Error).message}`); return undefined; }
}

// On the daemon's timer: each item read and compared with what was last seen here. Changed: a new local version,
// newer than any this computer has seen for it, and what was left out from elsewhere for it no longer stands.
export function observeSettings(store: Pick<Store, 'db' | 'transaction'>, ctx: SettingsSyncContext, now: number): number {
  let changed = 0;
  const values = ctx.items.list().map(item => [item.key, readItem(item, ctx.log)] as const);
  store.transaction(() => {
    schema(store.db);
    // The first look after installing notes what is there; an item appearing after it (a new rule) is a change.
    const first = !clock(store.db, BASELINE);
    if (first) setClock(store.db, BASELINE, 0, '', 'null');
    for (const [key, seen] of values) {
      if (seen === undefined) continue;
      const row = clock(store.db, key);
      if (!row && first) { setClock(store.db, key, 0, '', seen); continue; } // first sight: noted, not sent
      if (!row) { setClock(store.db, key, nextVersion(now, 0), '', seen); changed++; continue; }
      if (row.seen === seen) continue;
      setClock(store.db, key, nextVersion(now, row.at), '', seen);
      store.db.prepare('DELETE FROM setting_skip WHERE key=?').run(key);
      changed++;
    }
  });
  return changed;
}

// What each computer that takes them has not been sent yet, into the outbox (as sendOwedPauses).
export function sendOwedSettings(store: Pick<Store, 'db' | 'transaction'>, peers: readonly string[], ctx: SettingsSyncContext, now: number): number {
  let sent = 0;
  store.transaction(() => {
    schema(store.db);
    const owed = store.db.prepare(`SELECT c.key, c.at, c.origin, c.seen FROM setting_clock c LEFT JOIN setting_sent s ON s.peer=? AND s.key=c.key
      WHERE c.at>0 AND c.origin<>? AND (s.peer IS NULL OR c.at<>s.at OR c.origin<>s.origin
        OR (s.acked=0 AND NOT EXISTS (SELECT 1 FROM computer_outbox o WHERE o.peer=s.peer AND o.id=s.id))) ORDER BY c.at LIMIT 200`);
    const mark = store.db.prepare(`INSERT INTO setting_sent(peer,key,at,origin,id,acked) VALUES(?,?,?,?,?,?)
      ON CONFLICT(peer,key) DO UPDATE SET at=excluded.at, origin=excluded.origin, id=excluded.id, acked=excluded.acked`);
    for (const peer of peers) {
      for (const row of owed.all(peer, peer) as (Clock & { key: string })[]) {
        const item = ctx.items.get(row.key);
        if (!item || row.seen.length > MAX_VALUE) { mark.run(peer, row.key, row.at, row.origin, '', 1); continue; }
        const value = JSON.parse(row.seen) as unknown;
        let refs: AccountRefs | undefined, labels: Record<string, string> | undefined;
        try { refs = item.refs?.(value); labels = item.labels?.(value); } catch { /* 旧端或不可读的目录可以继续同步。 */ }
        const id = enqueue(store.db, peer, { task: 0, epoch: 0, kind: SETTING_KIND, key: row.key, value, at: row.at, origin: row.origin || ctx.self, ...(refs && Object.keys(refs).length ? { refs } : {}), ...(labels && Object.keys(labels).length ? { labels } : {}) }, now);
        mark.run(peer, row.key, row.at, row.origin, id, 0);
        sent++;
      }
    }
  });
  return sent;
}

// One setting from another computer (in a transaction of its own). Anything not understood is dropped (acked).
export function applySetting(store: Pick<Store, 'db'>, from: string, e: Envelope, ctx: SettingsSyncContext): void {
  const { key, at } = e, origin = typeof e.origin === 'string' && e.origin ? e.origin : from;
  if (typeof key !== 'string' || !KEY.test(key) || !Number.isSafeInteger(at) || (at as number) <= 0 || origin === ctx.self || !Object.hasOwn(e, 'value')) return;
  const item = ctx.items.get(key);
  if (!item) return;
  schema(store.db);
  const mine = clock(store.db, key);
  if (mine && (mine.at > (at as number) || mine.at === at && (mine.origin || ctx.self) >= origin)) return; // the later wins
  let left: string[] = [];
  const as: SyncWrite = { account: (agent, account) => localAccount(catalogOf(ctx), agent, refNames(e.refs, agent, account)) };
  try { left = item.write(e.value, as) ?? []; }
  catch (error) { left = [`写不进（${(error as Error).message.slice(0, 120)}）`]; }
  // What is here now, as this computer reads it: never taken for a change made here and sent back.
  setClock(store.db, key, at as number, origin, readItem(item, ctx.log) ?? mine?.seen ?? shown(null));
  if (left.length) store.db.prepare('INSERT INTO setting_skip(key,what,at,origin) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET what=excluded.what, at=excluded.at, origin=excluded.origin')
    .run(key, [...new Set(left)].join('、'), at as number, origin);
  else store.db.prepare('DELETE FROM setting_skip WHERE key=?').run(key);
  store.db.prepare('DELETE FROM setting_skip_display WHERE key=?').run(key);
  if ((key === 'team:main' || key.startsWith('team:lane:')) && left.length && e.labels && typeof e.labels === 'object') {
    const labels = e.labels as Record<string, unknown>;
    const display = [...new Set(left.map(value => Object.hasOwn(labels, value) ? labels[value] : undefined)
      .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(value)))];
    if (display.length) store.db.prepare('INSERT INTO setting_skip_display(key,labels,at,origin) VALUES(?,?,?,?)').run(key, JSON.stringify(display), at as number, origin);
  }
  ctx.log?.(`computers: setting ${key} from ${from}${left.length ? `, left out: ${left.join(', ')}` : ''}`);
}
// The account lookup reads the catalog the items were built with (sync-items.ts sets it).
const catalogs = new WeakMap<SyncItems, () => import('../agents/types.ts').Catalog | undefined>();
export function bindCatalog(items: SyncItems, catalog: () => import('../agents/types.ts').Catalog | undefined): SyncItems { catalogs.set(items, catalog); return items; }
const catalogOf = (ctx: SettingsSyncContext) => catalogs.get(ctx.items)?.();

export function settingsAcked(db: DatabaseSync, peer: string, ids: readonly string[]): void {
  if (!ids.length) return;
  schema(db);
  const ack = db.prepare('UPDATE setting_sent SET acked=1 WHERE peer=? AND id=?');
  for (const id of ids) ack.run(peer, id);
}
// Setting envelopes for a computer that does not say it takes them: out of the batch and the outbox, owed again later.
export function holdSettings(db: DatabaseSync, peer: string, envelopes: Envelope[], takes: boolean): Envelope[] {
  if (takes) return envelopes;
  const held = envelopes.filter(e => e.kind === SETTING_KIND);
  if (!held.length) return envelopes;
  schema(db);
  for (const e of held) db.prepare('DELETE FROM computer_outbox WHERE peer=? AND id=?').run(peer, e.id);
  return envelopes.filter(e => e.kind !== SETTING_KIND);
}

// Every item of this computer stamped anew, newer than any version here: the others are set as this one
// (`heya computer settings push`,: example-mac-a's win). The daemon sends them on its timer.
export function stampSettings(store: Pick<Store, 'db' | 'transaction'>, items: SyncItems, now: number, log?: (line: string) => void): number {
  const values = items.list().map(item => [item.key, readItem(item, log)] as const).filter((row): row is readonly [string, string] => row[1] !== undefined);
  return store.transaction(() => {
    schema(store.db);
    const top = (store.db.prepare('SELECT MAX(at) AS at FROM setting_clock').get() as { at: number | null }).at ?? 0, at = Math.max(now, top + 1);
    for (const [key, seen] of values) setClock(store.db, key, at, '', seen);
    store.db.prepare('DELETE FROM setting_skip').run();
    return values.length;
  });
}

// What was left out here, for the settings page: the item, what this computer does not have, and from where.
// Read only: a page that reads it writes nothing (no table yet: nothing left out).
export function settingSkips(db: DatabaseSync): { key: string; what: string; at: number; origin: string }[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='setting_skip'").get()) return [];
  return db.prepare('SELECT key, what, at, origin FROM setting_skip ORDER BY key').all() as { key: string; what: string; at: number; origin: string }[];
}

export function divisionSyncIssues(db: DatabaseSync): Array<{ origin: string; labels: string[] }> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='setting_skip_display'").get()) return [];
  const rows = db.prepare('SELECT d.origin, d.labels FROM setting_skip_display d JOIN setting_skip s USING(key,at,origin) ORDER BY d.key').all() as Array<{ origin: string; labels: string }>;
  return rows.map(({ origin, labels }) => ({ origin, labels: JSON.parse(labels) as string[] }));
}

const contexts = new WeakMap<DatabaseSync, () => SettingsSyncContext>();
export function bindSettingsSync(store: Pick<Store, 'db'>, context: () => SettingsSyncContext): void { contexts.set(store.db, context); }
// The setting envelopes of an inbox batch, each applied in a transaction of its own and answered as taken.
export function takeSettings(store: Pick<Store, 'db' | 'transaction'>, from: string, envelopes: readonly Envelope[]): { stored: string[]; rest: Envelope[] } {
  const context = contexts.get(store.db), stored: string[] = [], rest: Envelope[] = [];
  let ctx: SettingsSyncContext | undefined;
  if (context && envelopes.some(e => e?.kind === SETTING_KIND)) { try { ctx = context(); } catch { /* sent again */ } }
  for (const e of envelopes) {
    if (e?.kind !== SETTING_KIND || typeof e.id !== 'string' || !e.id) { rest.push(e); continue; }
    if (!ctx) continue;
    try { store.transaction(() => applySetting(store, from, e, ctx)); stored.push(e.id); } catch { /* sent again */ }
  }
  return { stored, rest };
}
