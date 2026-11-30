// Main's backups ( ④c1): who answers, in order, while main cannot. The old single
// `agent.fallbackSeat` in config.json moves into the list once, its value kept in `metadata`.
import { accountIdentity, resolveAccountPick } from './account-identity.ts';
import type { Config, Seat } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import type { Catalog, Pick } from './types.ts';
import { parsePickKey, pickKey, validPick } from './catalog.ts';
import { readTeam } from './team.ts';

export const FALLBACK_SEAT_MIGRATED = 'migrated:fallbackSeat';

// Paused as the team page pauses: the tool, its account, or the model with or without its effort.
export function pickPaused(store: Store, p: Pick): boolean {
  const paused = new Set(store.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
  return [`agent:${p.agent}`, `account:${p.agent}/${p.account}`, `model:${pickKey(p)}`, `model:${pickKey({ ...p, effort: undefined })}`].some(k => paused.has(k));
}

// The backups that could answer now, in order, as seat names (pick keys): still valid for main, not paused,
// and not on main's own account (the account that has just failed). The router takes the first it can run.
export function usableMainBackups(store: Store, cat: Catalog): string[] {
  const team = readTeam(store, cat), own = `${team.main.agent}/${team.main.account}`;
  return team.mainBackups.filter(p => `${p.agent}/${p.account}` !== own && !validPick(cat, p, 'main') && !pickPaused(store, p)).map(pickKey);
}

// The one place that says which backup may take over with nobody asked ( ④c2): until the owner
// says otherwise only a private one does; a non-private one is skipped, and the log says so. Heya's backup menu
// says the same of a non-private account.
export const takesOverUnasked = (seat: { private: Seat['private'] }): boolean => seat.private;
// The sign-in a seat runs on (account-identity.ts): two catalog accounts on one login are one 号.
// `pick`: a catalog pick key, as a seat's `source` names it (aliases read through once, by activeSeats, review  ⑦);
// undefined for anything else.
export function pickLogin(cat: Catalog, pick: string, credentials?: Config['accounts']): string | undefined {
  const p = parsePickKey(pick), resolved = p && resolveAccountPick(cat, p);
  const def = resolved ? cat[resolved.agent] : undefined, a = resolved ? def?.accounts[resolved.account] : undefined;
  return resolved && def && a ? accountIdentity(resolved.agent, resolved.account, def, a, credentials) : undefined;
}
// A backup billed by use (its account's cost is metered): Heya asks before it takes over.
export function pickMetered(cat: Catalog, name: string): boolean {
  const p = parsePickKey(name), pick = p && resolveAccountPick(cat, p);
  return !!pick && cat[pick.agent]?.accounts[pick.account]?.cost === 'metered';
}

// What the daemon hands the router, read at each use (the owner reorders them in Heya without a restart),
// and the name the red bar gives the one that would answer: one billed by use is skipped, as the notice skips
// it (agent/ingest.ts): it answers only after the owner's yes.
export const mainBackupSeats = (store: Store, config: { agents?: Config['agents'] }): string[] => config.agents ? usableMainBackups(store, config.agents) : [];
export const mainBackupLabel = (store: Store, config: { agents?: Config['agents']; seats?: Config['seats'] }): string | undefined =>
  mainBackupSeats(store, config).filter(name => !config.agents || !pickMetered(config.agents, name)).map(name => config.seats?.[name])
    .find(seat => (seat?.adapter === 'codex' || seat?.adapter === 'claude') && takesOverUnasked(seat))?.label;

// Once per database: the configured `agent.fallbackSeat` (a seat name, or already a pick key) goes first
// in main's backups, unless it is there already. The original string and when it moved are kept in
// metadata; after that the config value is never read again, also when it had none (the mark says so).
// A name that maps to nothing usable is logged and skipped, never an error (an old config must still start).
export const fallbackSeatMigrated = (store: Store): boolean => !!store.prepare('SELECT 1 FROM metadata WHERE key=?').get(FALLBACK_SEAT_MIGRATED);
export function migrateFallbackSeat(store: Store, cat: Catalog, configured: unknown, now = Date.now(), log: (line: string) => void = console.error): void {
  if (fallbackSeatMigrated(store)) return;
  if (typeof configured !== 'string' || !configured) {
    store.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run(FALLBACK_SEAT_MIGRATED, JSON.stringify({ value: typeof configured === 'string' ? configured : null, pick: null, at: now }));
    return;
  }
  store.transaction(() => {
    const alias = store.prepare("SELECT pick FROM seat_alias WHERE name=? AND use IN ('main','*') ORDER BY (use='main') DESC LIMIT 1").get(configured)?.pick;
    const parsed = parsePickKey(typeof alias === 'string' ? alias : configured), team = readTeam(store, cat);
    const pick = parsed && resolveAccountPick(cat, parsed);
    let moved: string | null = null;
    if (!pick || validPick(cat, pick, 'main')) log(`agent.fallbackSeat「${configured}」对不上名录里能做主 Agent 的 AI，没有迁进备用`);
    else if (pickKey(pick) === pickKey(team.main)) log(`agent.fallbackSeat「${configured}」就是主 Agent 首选，没有迁进备用`);
    else {
      moved = pickKey(pick);
      if (!team.mainBackups.some(p => pickKey(p) === moved)) {
        const rev = team.rev + 1, put = store.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,rev=excluded.rev');
        put.run('main:backups', JSON.stringify([pick, ...team.mainBackups]), rev);
        put.run('rev', String(rev), rev);
      }
    }
    store.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run(FALLBACK_SEAT_MIGRATED, JSON.stringify({ value: configured, pick: moved, at: now }));
  });
}
