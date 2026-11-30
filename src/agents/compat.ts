// Read-only adapter for session APIs: choices come from the catalog/database, never old seat tables.
import { resolveAccountPick } from './account-identity.ts';
import { resolveName } from './aliases.ts';
import type { Config, Seat, SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { parsePickKey, pickKey } from './catalog.ts';
import { readTeam } from './team.ts';
import { fallbackSeatMigrated, migrateFallbackSeat } from './main-backups.ts';
export { mainBackupLabel, mainBackupSeats, pickLogin, pickMetered } from './main-backups.ts';
import { transportName } from './aiw-table.ts';
import { agentLabel } from './accounts.ts';
import { accountNames, knownModelNames, pickLabel, type KnownNames } from './pick-label.ts';
import type { Catalog, Pick } from './types.ts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// `known`: the catalog's model names (knownModelNames), worked out once by a caller naming many picks.
export function pickSeat(cat: Catalog, p: Pick, known: KnownNames = knownModelNames(cat)): Seat | undefined {
  p = resolveAccountPick(cat, p);
  const def = cat[p.agent], a = def?.accounts[p.account], m = a?.models.find(m => m.id === p.model);
  if (!def || !a || !m) return;
  return { adapter: def.runner, label: pickLabel(agentLabel(def), accountNames(agentLabel(def), a.label, a.models.map(o => o.label), known), m.label), private: a.private, cost: a.cost === 'free' ? 'free' : 'paid',
    canMain: def.runner !== 'aiw', canLead: def.runner !== 'aiw', ...(p.model === '@default' ? {} : { model: p.model }),
    ...(p.effort ? { effort: p.effort } : {}), ...(a.credential ? { account: a.credential } : {}), ...(a.endpoint ? { endpoint: a.endpoint } : {}),
    ...(m.maker ? { maker: m.maker } : {}), models: a.models, source: pickKey(p) };
}
export function activeSeats(store: Store, cat: Catalog): SeatTable {
  const seats: SeatTable = Object.create(null), known = knownModelNames(cat);
  for (const [agent, def] of Object.entries(cat)) for (const [account, a] of Object.entries(def.accounts)) for (const m of a.models) {
    for (const effort of new Set([...(m.efforts ?? []), ...(!m.efforts?.length ? [m.defaultEffort] : []), ...(m.allowDefaultEffort ? [undefined] : [])])) {
      const p = { agent, account, model: m.id, ...(effort ? { effort } : {}) } as Pick;
      const seat = pickSeat(cat, p, known)!; seats[pickKey(p)] = seat;
      for (const old of a.aliases ?? []) seats[pickKey({ ...p, account: old as Pick['account'] })] = seat;
      if (def.runner !== 'native-api' && def.runner !== 'agy') for (const mode of ['rw', 'ro', 'text'] as const) seats[transportName(p, mode)] = seat;
    }
  }
  for (const row of store.prepare("SELECT name,pick,ceiling FROM seat_alias WHERE use IN ('main','*') ORDER BY (use='main')").all()) {
    const p = parsePickKey(String(row.pick)), seat = p && pickSeat(cat, p, known);
    if (seat) seats[String(row.name)] = { ...seat, ...(row.ceiling && row.ceiling !== 'rw' ? { canMain: false, canLead: false } : {}) };
  }
  for (const row of store.prepare('SELECT COALESCE(lead,seat) AS lead FROM agent_tasks WHERE COALESCE(lead,seat) IS NOT NULL').all()) {
    const p = parsePickKey(String(row.lead)), seat = p && pickSeat(cat, p, known);
    if (seat) seats[String(row.lead)] = seat;
  }
  return seats;
}
// Windows chat can survive a daemon restart in hc. Retarget the next session
// through the normal handoff, including when only an ended row is left.
export function alignWindowsMainSession(store: Store, selected: string, kind: NonNullable<Config['agent']>['kind'], revision?: string): void {
  const session = store.latestAgentSession('main');
  if (!session || store.agentFallback('main') || session.pendingAction || session.pendingSeat !== null
    || store.inFlightAgentRequests('main').length) return;
  if (revision !== undefined && !store.prepare("SELECT 1 FROM agent_choice WHERE key='main' AND value=? AND rev=?").get(selected, revision)) return;
  const resolved = session.seat && resolveName(store, session.seat, 'main');
  const current = resolved ? pickKey(resolved.pick) : session.seat ?? selected;
  if (session.kind === kind && current === selected) return;
  store.setAgentSessionOptions(session.id, { pendingSeat: selected, ...(session.status === 'ended' ? {} : { pendingAction: 'new' }) });
}

export function bindActiveConfig(store: Store, config: Config, windows = false): void {
  if (config.agentCatalogVersion !== 1 || !config.agents || !config.agent) return;
  const team = readTeam(store, config.agents), seats = activeSeats(store, config.agents), selected = pickSeat(config.agents, team.main);
  if (!selected || selected.adapter === 'aiw') throw new Error('active-main-invalid');
  if (config.seats) { for (const name of Object.keys(config.seats)) delete config.seats[name]; Object.assign(config.seats, seats); }
  else config.seats = seats;
  const mainSeat = pickKey(team.main);
  config.agent = { ...config.agent, seat: mainSeat, kind: selected.adapter, model: selected.model, effort: selected.effort, account: selected.account };
  if (windows) alignWindowsMainSession(store, mainSeat, selected.adapter);
  // The deprecated agent.fallbackSeat is read once, to move into main's backups ( ④c1); the router reads the list.
  if (!fallbackSeatMigrated(store)) {
    const raw = JSON.parse(readFileSync(join(dirname(store.attachmentsDir), 'config.json'), 'utf8'));
    migrateFallbackSeat(store, config.agents, raw.agent?.fallbackSeat);
  }
  delete config.agent.fallbackSeat;
  config.seatRoles = { write: [], review: [], draft: [] };
  for (const [role, lane] of [['write', 'change'], ['review', 'check'], ['draft', 'research']] as const) {
    const plan = team.hand[lane];
    config.seatRoles[role] = [...(plan.primary.kind === 'pick' ? [pickKey(plan.primary.pick)] : []), ...plan.backups.map(pickKey)];
  }
}
