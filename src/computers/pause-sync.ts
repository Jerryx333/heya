// The owner's on/off switches kept the same on each of the account's computers (// 「我们同账号的配置我推荐保持一致」). Every change of a switch, made by Heya, the CLI or received from
// another computer, is stamped here with a version (pause_clock); the daemon sends each computer that
// says it can take them (PAUSE_SYNC_FEATURE) the switches whose version it has not been sent
// (pause_sent), whatever wrote them and however long that computer was away. There a switch is applied
// only when that computer has the same tool, account or model (by id) and its own version is older:
// the later change wins, the same version going to the larger device id. Only the switch travels: no
// key, sign-in or account. `heya computer pauses push` stamps all of this computer's switches anew, so
// the others are set as this one (: example-mac-a's win).
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readCloudIdentity } from '../cloud/identity.ts';
import { parsePickKey, pickKey } from '../agents/catalog.ts';
import type { Catalog, Pick as AgentPick } from '../agents/types.ts';
import type { Store } from '../store/index.ts';
import { enqueue, type Envelope } from './outbox.ts';
import { accountNames, localAccount, refNames } from './account-refs.ts';

export const PAUSE_KIND = 'pause', PAUSE_SYNC_FEATURE = 'pause-sync-v1';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const; // parsePickKey's
const SYNCED = /^(agent|account|model):.+$/;
// origin '' is this computer; another's device id when the version came from there.
const SCHEMA = `CREATE TABLE IF NOT EXISTS pause_clock (target TEXT PRIMARY KEY, at INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS pause_sent2 (peer TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL, origin TEXT NOT NULL, id TEXT NOT NULL, acked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(peer, target));
  CREATE TABLE IF NOT EXISTS computer_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT NOT NULL, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, at INTEGER NOT NULL);`;
// pause_sent2: the version last put in the outbox for each computer, by envelope id, and whether it said it
// stored it. One not acked and no longer in the outbox (expired after KEEP_MS, or held back from a computer
// that stopped taking switches) is owed again.
// Every time, cheaply, as outbox.ts: a first use inside a transaction that rolled back took the tables with it.
const schema = (db: DatabaseSync): void => { db.exec(SCHEMA); };

type Clock = { at: number; origin: string };
function clock(db: DatabaseSync, target: string): Clock | undefined {
  schema(db);
  return db.prepare('SELECT at, origin FROM pause_clock WHERE target=?').get(target) as Clock | undefined;
}
function setClock(db: DatabaseSync, target: string, at: number, origin: string): void {
  schema(db);
  db.prepare('INSERT INTO pause_clock(target,at,origin) VALUES(?,?,?) ON CONFLICT(target) DO UPDATE SET at=excluded.at, origin=excluded.origin').run(target, at, origin);
}
// A local version: never older than now, always newer than any this computer has seen for the switch
// (a change made after one received from a computer whose clock runs ahead still wins there).
function nextVersion(db: DatabaseSync, target: string, now: number): number {
  return Math.max(now, (clock(db, target)?.at ?? 0) + 1);
}

// Whether this catalog has what a switch names: the tool, one of its accounts, or a model of one (any tier).
export function catalogHas(cat: Catalog | undefined, target: string): boolean {
  if (!cat) return false;
  const colon = target.indexOf(':'), kind = target.slice(0, colon), rest = target.slice(colon + 1);
  if (kind === 'agent') return Object.hasOwn(cat, rest);
  if (kind === 'account') {
    const slash = rest.indexOf('/');
    if (slash <= 0) return false;
    const agent = rest.slice(0, slash);
    return Object.hasOwn(cat, agent) && Object.hasOwn(cat[agent]!.accounts, rest.slice(slash + 1));
  }
  if (kind === 'model') {
    const p = parsePickKey(rest);
    if (!p || !Object.hasOwn(cat, p.agent) || !Object.hasOwn(cat[p.agent]!.accounts, p.account)) return false;
    return cat[p.agent]!.accounts[p.account]!.models.some(model => model.id === p.model);
  }
  return false;
}
// Every switch this catalog could have: tools, accounts, models, and each model's tiers.
export function catalogTargets(cat: Catalog | undefined): string[] {
  const out: string[] = [];
  for (const [agent, def] of Object.entries(cat ?? {})) {
    out.push(`agent:${agent}`);
    for (const [account, entry] of Object.entries(def.accounts)) {
      out.push(`account:${agent}/${account}`);
      for (const model of entry.models) {
        out.push(`model:${pickKey({ agent, account, model: model.id } as AgentPick)}`);
        // Every tier, whatever this side lists: the other may list more, and catalogHas takes any (review  v3, v4).
        for (const effort of EFFORTS) out.push(`model:${pickKey({ agent, account, model: model.id, effort } as AgentPick)}`);
      }
    }
  }
  return out;
}

// Catalog ids are local names; credential points to the configured account. Provider sync owns
// claude/codex account disabled flags by uid + agent. Their model switches stay local: the same
// catalog name can refer to a different provider elsewhere. Other switches still sync by name.
type PauseAccounts = Record<string, { kind?: unknown; provider?: unknown; agent?: unknown }>;
function providerManaged(ctx: Pick<PauseSyncContext, 'catalog' | 'accounts'>, target: string): boolean {
  let agent: string, name: string;
  if (target.startsWith('model:')) {
    const pick = parsePickKey(target.slice('model:'.length));
    if (!pick) return false;
    agent = pick.agent; name = pick.account;
  } else if (target.startsWith('account:')) {
    const rest = target.slice('account:'.length), slash = rest.indexOf('/');
    if (slash <= 0) return false;
    agent = rest.slice(0, slash); name = rest.slice(slash + 1);
  } else return false;
  const credential = ctx.catalog?.[agent]?.accounts[name]?.credential;
  const account = credential ? ctx.accounts?.[credential] : undefined;
  return account?.kind === 'api' && typeof account.provider === 'string' && (account.agent === 'claude' || account.agent === 'codex');
}

// Called by setPause, inside its transaction, whoever turned the switch (Heya, the CLI): a new version here.
export function pauseChanged(store: Pick<Store, 'db'>, target: string, now: number): void {
  if (SYNCED.test(target)) setClock(store.db, target, nextVersion(store.db, target, now), '');
}

function write(store: Store, target: string, paused: boolean, at: number): boolean {
  const result = paused ? store.db.prepare('INSERT OR IGNORE INTO pauses VALUES(?,?)').run(target, at)
    : store.db.prepare('DELETE FROM pauses WHERE target=?').run(target);
  if (!result.changes) return false;
  if (paused) store.prepare("UPDATE task_topic_routes SET eligible=0 WHERE state='pending'").run();
  store.markSeatSwitched(Date.now());
  tableStale.add(store.db);
  return true;
}
// A switch changed from elsewhere leaves the dispatch table (aiw) as it was until it is written again: the
// daemon's timer does it (refreshTable), and keeps the mark when writing fails, to try again.
const tableStale = new WeakSet<DatabaseSync>();
// A setting from elsewhere that changed the team marks it too (settings/sync-items.ts): written on the timer, retried.
export function markTableStale(db: DatabaseSync): void { tableStale.add(db); }
export function refreshTable(store: Pick<Store, 'db'>, write: () => void): void {
  if (!tableStale.has(store.db)) return;
  write();
  tableStale.delete(store.db);
}

// A switch's account as this computer knows it (account-refs.ts): the sender's names for it in `refs`.
function targetAccount(target: string): { agent: string; account: string; rebuild: (account: string) => string } | undefined {
  if (target.startsWith('account:')) {
    const rest = target.slice('account:'.length), slash = rest.indexOf('/');
    if (slash <= 0) return undefined;
    const agent = rest.slice(0, slash);
    return { agent, account: rest.slice(slash + 1), rebuild: account => `account:${agent}/${account}` };
  }
  if (target.startsWith('model:')) {
    const p = parsePickKey(target.slice('model:'.length));
    return p ? { agent: p.agent, account: p.account, rebuild: account => `model:${pickKey({ ...p, account } as AgentPick)}` } : undefined;
  }
  return undefined;
}
export function localTarget(cat: Catalog | undefined, target: string, refs: unknown): string | undefined {
  const named = targetAccount(target);
  if (!named) return target;
  const account = localAccount(cat, named.agent, refNames(refs, named.agent, named.account));
  return account === undefined ? undefined : named.rebuild(account);
}
function targetRefs(cat: Catalog | undefined, target: string): Record<string, string[]> | undefined {
  const named = targetAccount(target), names = named && accountNames(cat, named.agent, named.account);
  return named && names && names.length > 1 ? { [`${named.agent}/${named.account}`]: names.slice(1) } : undefined;
}

export type PauseSyncContext = { self: string; catalog: Catalog | undefined; accounts?: PauseAccounts; log?: (line: string) => void };
// One switch from another computer (inside the inbox's transaction). Anything not understood or not
// here is dropped (acked). `origin` is the computer the version was made on (`from` when it says none).
export function applyPause(store: Store, from: string, e: Envelope, ctx: PauseSyncContext): void {
  const { at } = e, origin = typeof e.origin === 'string' && e.origin ? e.origin : from;
  if (typeof e.target !== 'string' || !SYNCED.test(e.target) || typeof e.paused !== 'boolean' || !Number.isSafeInteger(at) || origin === ctx.self) return;
  // The same account under another id here (account-refs.ts).
  const target = localTarget(ctx.catalog, e.target, e.refs);
  if (target === undefined || !catalogHas(ctx.catalog, target) || providerManaged(ctx, target)) return;
  const mine = clock(store.db, target);
  if (mine && (mine.at > (at as number) || mine.at === at && (mine.origin || ctx.self) >= origin)) return; // the later wins
  setClock(store.db, target, at as number, origin);
  if (write(store, target, e.paused, at as number)) ctx.log?.(`computers: switch ${target} ${e.paused ? 'off' : 'on'} from ${from}`);
}

// What each computer that takes them has not been sent yet, into the outbox: on the daemon's timer.
// Owed: a version other than the one last put in the outbox for it, or that one neither acked nor still
// there. Never back to the computer a version came from. Only switches this catalog has.
export function sendOwedPauses(store: Pick<Store, 'db' | 'transaction'>, peers: readonly string[], ctx: PauseSyncContext, now: number): number {
  let sent = 0;
  store.transaction(() => {
    schema(store.db);
    const paused = new Set((store.db.prepare('SELECT target FROM pauses').all() as { target: string }[]).map(row => row.target));
    const owed = store.db.prepare(`SELECT c.target, c.at, c.origin FROM pause_clock c LEFT JOIN pause_sent2 s ON s.peer=? AND s.target=c.target
      WHERE c.origin<>? AND (s.peer IS NULL OR c.at<>s.at OR c.origin<>s.origin
        OR (s.acked=0 AND NOT EXISTS (SELECT 1 FROM computer_outbox o WHERE o.peer=s.peer AND o.id=s.id))) ORDER BY c.at`);
    const mark = store.db.prepare(`INSERT INTO pause_sent2(peer,target,at,origin,id,acked) VALUES(?,?,?,?,?,0)
      ON CONFLICT(peer,target) DO UPDATE SET at=excluded.at, origin=excluded.origin, id=excluded.id, acked=0`);
    const refs = (target: string) => { const names = targetRefs(ctx.catalog, target); return names && { refs: names }; };
    for (const peer of peers) {
      let handled = 0;
      for (const row of owed.all(peer, peer) as { target: string; at: number; origin: string }[]) {
        // Not delivered: keep this version owed if the account later leaves provider management.
        // Exclude these before the batch limit so they cannot starve ordinary switches.
        if (providerManaged(ctx, row.target)) continue;
        if (handled++ >= 500) break;
        let id = '';
        if (catalogHas(ctx.catalog, row.target)) {
          id = enqueue(store.db, peer, { task: 0, epoch: 0, kind: PAUSE_KIND, target: row.target, paused: paused.has(row.target), at: row.at, origin: row.origin || ctx.self, ...(refs(row.target) ?? {}) }, now);
          sent++;
        }
        mark.run(peer, row.target, row.at, row.origin, id);
        if (!id) store.db.prepare('UPDATE pause_sent2 SET acked=1 WHERE peer=? AND target=?').run(peer, row.target); // nothing to send
      }
    }
  });
  return sent;
}
// The switches the other computer says it took as switches (its inbox answer's `pauses`): only those count
// as there; one acked without being named (an older heya) is owed again (review  v5).
export function pausesAcked(db: DatabaseSync, peer: string, ids: readonly string[]): void {
  if (!ids.length) return;
  schema(db);
  const ack = db.prepare('UPDATE pause_sent2 SET acked=1 WHERE peer=? AND id=?');
  for (const id of ids) ack.run(peer, id);
}
// Switch envelopes for a computer that does not say it takes them (now): taken out of the batch and the
// outbox without sending, owed again once it does (so an older heya never acks one away unread).
export function holdPauses(db: DatabaseSync, peer: string, envelopes: Envelope[], takes: boolean, ctx?: PauseSyncContext): Envelope[] {
  // An account may have been adopted after this envelope was queued, even while opening the session.
  const held = envelopes.filter(e => e.kind === PAUSE_KIND && (!takes ||
    (ctx && typeof e.target === 'string' && providerManaged(ctx, e.target))));
  if (!held.length) return envelopes;
  schema(db);
  for (const e of held) db.prepare('DELETE FROM computer_outbox WHERE peer=? AND id=?').run(peer, e.id);
  const ids = new Set(held.map(e => e.id));
  return envelopes.filter(e => !ids.has(e.id));
}

// All of this computer's switches the catalog has — on ones too — stamped anew, so each other computer is
// set as this one for what both have (`heya computer pauses push`). The daemon sends them on its timer.
export function stampAll(store: Pick<Store, 'db' | 'transaction'>, cat: Catalog | undefined, now: number, accounts?: PauseAccounts): { switches: number; off: number } {
  return store.transaction(() => {
    schema(store.db);
    const managed = (target: string) => providerManaged({ catalog: cat, accounts }, target);
    const paused = (store.db.prepare('SELECT target FROM pauses').all() as { target: string }[]).map(row => row.target).filter(t => SYNCED.test(t) && catalogHas(cat, t) && !managed(t));
    const targets = [...new Set([...catalogTargets(cat), ...paused])].filter(t => !managed(t));
    const top = (store.db.prepare('SELECT MAX(at) AS at FROM pause_clock').get() as { at: number | null }).at ?? 0;
    const at = Math.max(now, top + 1);
    for (const target of targets) setClock(store.db, target, at, '');
    return { switches: targets.length, off: paused.length };
  });
}

// This computer's device id, as the directory knows it ('' when it has no cloud identity).
export function selfDevice(home: string): string {
  try { return readCloudIdentity(join(home, 'cloud.json'))?.device ?? ''; } catch { return ''; }
}

// The daemon's context for the inbox (computers/index.ts); unbound, a switch from elsewhere is dropped.
const contexts = new WeakMap<DatabaseSync, () => PauseSyncContext>();
export function bindPauseSync(store: Pick<Store, 'db'>, context: () => PauseSyncContext): void { contexts.set(store.db, context); }
// The switch envelopes of an inbox batch, each applied in a transaction of its own and answered as taken;
// the rest go on to the outbox's receive. Not by the seen ids: a version is applied once anyway (the later
// wins), and an id an older heya stored without applying must still be applied after it is upgraded
// (review  v6). One that throws is not answered: the sender sends it again. Unbound: not taken.
export function takePauses(store: Store, from: string, envelopes: readonly Envelope[]): { stored: string[]; rest: Envelope[] } {
  const context = contexts.get(store.db), stored: string[] = [], rest: Envelope[] = [];
  let ctx: PauseSyncContext | undefined;
  if (context && envelopes.some(e => e?.kind === PAUSE_KIND && typeof e.id === 'string' && e.id)) {
    try { ctx = context(); } catch { /* Only switches wait for readable config; tasks continue. */ }
  }
  for (const e of envelopes) {
    if (e?.kind !== PAUSE_KIND || typeof e.id !== 'string' || !e.id) { rest.push(e); continue; }
    if (!ctx) continue;
    try { store.transaction(() => applyPause(store, from, e, ctx)); stored.push(e.id); } catch { /* sent again */ }
  }
  return { stored, rest };
}

// The outbox's send to a computer with switches checked twice: before opening the session and again once it
// is open, right before posting (it may have stopped saying it takes them meanwhile; review  v4).
export async function sendChecked<S>(db: DatabaseSync, peer: string, all: Envelope[], takes: () => boolean, open: () => Promise<S>,
  post: (session: S, envelopes: Envelope[]) => Promise<string[]>, context?: () => PauseSyncContext): Promise<string[]> {
  const ready = holdPauses(db, peer, all, takes());
  if (!ready.length) return [];
  const session = await open();
  let envelopes = holdPauses(db, peer, ready, takes());
  if (context && envelopes.some(e => e.kind === PAUSE_KIND)) {
    let ctx: PauseSyncContext;
    try { ctx = context(); } catch {
      // Keep switches queued for retry, without holding up unrelated task envelopes.
      const tasks = envelopes.filter(e => e.kind !== PAUSE_KIND);
      return tasks.length ? post(session, tasks) : [];
    }
    envelopes = holdPauses(db, peer, envelopes, true, ctx);
  }
  return envelopes.length ? post(session, envelopes) : [];
}
