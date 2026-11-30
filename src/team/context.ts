import { bindActiveConfig } from '../agents/compat.ts';
import type { Catalog } from '../agents/types.ts';
import { seatStatus } from '../channels/app/seat-status.ts';
import type { Config, SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { scanText, type ScanOptions } from '../security/scan.ts';
import { admitAi, pausedSeats } from './admission.ts';
import { aiwDefinitions, buildRoster, rosterForSeats } from './roster.ts';
import type { Roster } from './types.ts';
import { activeRoster } from '../agents/roster.ts';

// Context lives with a Store connection, never a global HEYA_HOME/config singleton.
const active = new WeakSet<Store>();
const catalogConfigs = new WeakMap<Store, Config>();
export function refreshActiveCatalog(store: Store, catalog: Catalog): void {
  const config = catalogConfigs.get(store); if (!config) return;
  config.agents = catalog; bindActiveConfig(store, config); registerRoster(store, config);
}
const contexts = new WeakMap<Store, () => Roster>();
const identities = new WeakMap<Store, Parameters<typeof pausedSeats>[1]>();
const defaults = new WeakMap<Store, string>();
const scans = new WeakMap<Store, ScanOptions>();
const aiwTables = new WeakMap<Store, string>();
export function aiwConfigPath(store: Store): string | undefined { return aiwTables.get(store); }
export function privacyOptions(store: Store): ScanOptions { return scans.get(store) ?? {}; }
export function defaultLead(store: Store): string | undefined { return defaults.get(store); }
export function registerRoster(store: Store, config: Pick<Config, 'seats' | 'accounts' | 'aiwConfig' | 'agent' | 'privacy' | 'seatRoles' | 'app' | 'agents' | 'agentCatalogVersion'>): void {
  scans.set(store, config.privacy ?? {});
  if (config.aiwConfig) aiwTables.set(store, config.aiwConfig); else aiwTables.delete(store);
  if (config.agentCatalogVersion === 1 && config.agents) {
    active.add(store);
    catalogConfigs.set(store, config as Config);
    contexts.set(store, () => activeRoster(store, config as Config));
    identities.set(store, { models: activeRoster(store, config as Config).models.map(({ seat, source }) => ({ seat, source })) });
    if (config.agent?.seat) defaults.set(store, config.agent.seat);
    return;
  }
  active.delete(store);
  catalogConfigs.delete(store);
  // Seat/source identity changes with configuration, not with per-turn status or usage.
  identities.set(store, { models: buildRoster(store, config).models.map(({ seat, source }) => ({ seat, source })) });
  contexts.set(store, () => buildRoster(store, config, seatStatus({ seats: config.seats ?? {}, roles: store.seatRoles(config.seatRoles),
    now: Date.now(), tasks: store.openAgentTasks(), aiwState: config.app?.aiwState }).seats));
  const lead = config.agent?.seat ?? config.agent?.account; if (lead) defaults.set(store, lead);
}
// The active catalog config, for the App's 号 list (/app/ais accounts); undefined before the catalog.
export function activeCatalogConfig(store: Store): Config | undefined { return catalogConfigs.get(store); }
export function hasRoster(store: Store): boolean { return contexts.has(store); }
export function currentPausedSeats(store: Store, seats?: SeatTable, disabled: ReadonlySet<string> = new Set()): Set<string> {
  const roster = identities.get(store) ?? { models: Object.entries(seats ?? {}).map(([seat, config]) => ({ seat,
    source: config.account ? `account:${config.account}` : `tool:${config.adapter === 'aiw' ? seat : config.adapter}` })) };
  return new Set([...pausedSeats(store, roster), ...(active.has(store) ? contexts.get(store)!().models.filter(m => m.paused).map(m => m.seat) : []), ...disabled]);
}
export function currentRoster(store: Store, seats?: SeatTable, disabled: ReadonlySet<string> = new Set()): Roster {
  const roster = contexts.get(store)?.() ?? rosterForSeats(store, seats, disabled);
  for (const model of roster.models) if (disabled.has(model.seat)) { model.paused = true; model.state = 'paused'; }
  return roster;
}
// The task picker, run registration and handsoff guard share the effective
// dispatch table, including named receivers absent from heya's main/lead roster.
export function dispatchRoster(store: Store, seats: SeatTable | undefined, disabled: ReadonlySet<string>, definitions: ReturnType<typeof aiwDefinitions>): Roster {
  const roster = currentRoster(store, seats, disabled);
  for (const [name, definition] of Object.entries(definitions)) {
    if (roster.models.some(row => row.seat === name || Object.values(row.dispatchNames ?? {}).includes(name))) continue;
    const extra = buildRoster(store, { seats: { [name]: { adapter: 'aiw', label: name, cost: 'paid', private: false, canMain: false, canLead: false } } }, [], [], { [name]: definition });
    for (const model of extra.models) if (disabled.has(model.seat)) { model.paused = true; model.state = 'paused'; }
    roster.models.push(...extra.models);
    roster.sources.push(...extra.sources.filter(source => !roster.sources.some(known => known.id === source.id)));
  }
  return roster;
}
export function privateWork(prompt: unknown, marked: unknown, attachments = false, options: ScanOptions = {}): boolean {
  if (marked === true || attachments || typeof prompt !== 'string' || !prompt.trim()) return true;
  try { return scanText(prompt, options).length > 0; } catch { return true; }
}
// A seat only the aiw table defines (no heya seat entry, e.g. deepseek-flash) is still a seat a task
// may dispatch to by name — dispatch only, never a lead/reopen/main chat ( refused it as 「没有这个 AI」): admission adds it for this check alone,
// so pauses, locks and privacy still apply, while auto-picking and the team page keep to heya's seats.
function withAiwSeat(store: Store, roster: Roster, seat: string, disabled: ReadonlySet<string> = new Set(), effective?: ReturnType<typeof aiwDefinitions>): Roster {
  if (roster.models.some(model => model.seat === seat)) return roster;
  const path = aiwTables.get(store), definitions = effective ?? aiwDefinitions(path); if (!Object.hasOwn(definitions, seat)) return roster;
  const extra = buildRoster(store, { aiwConfig: path, seats: { [seat]: { adapter: 'aiw', label: seat, cost: 'paid', private: false, canMain: false, canLead: false } } }, [], [], definitions);
  for (const model of extra.models) { model.dispatchable = false; if (disabled.has(model.seat)) { model.paused = true; model.state = 'paused'; } }
  return { sources: [...roster.sources, ...extra.sources.filter(source => !roster.sources.some(known => known.id === source.id))], models: [...roster.models, ...extra.models] };
}
export function seatAdmission(store: Store, seats: SeatTable | undefined, disabled: ReadonlySet<string>, seat: string,
  lock?: unknown, dispatch = false, effective?: ReturnType<typeof aiwDefinitions>): ReturnType<typeof admitAi> {
  const roster = dispatch ? withAiwSeat(store, currentRoster(store, seats, disabled), seat, disabled, effective) : currentRoster(store, seats, disabled);
  if (lock) for (const model of roster.models) model.maker = seats?.[model.seat]?.maker ?? null;
  return admitAi(seat, { store, roster, lock });
}
