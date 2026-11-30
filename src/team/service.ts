import { readAiwInput } from '../agents/aiw-input.ts';
import { resolveName } from '../agents/aliases.ts';
import { pickKey } from '../agents/catalog.ts';
import { refreshAgentRuntime } from '../agents/runtime.ts';
import { dirname } from 'node:path';
import { readConfig, type Config, type SeatRoles } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { seatsLog } from '../seats/aiw.ts';
import { registerRoster } from './context.ts';
import { policy, setPause, writePolicy } from './policy.ts';
import type { Roster } from './types.ts';

type TeamConfig = Pick<Config, 'seats' | 'seatRoles' | 'accounts' | 'aiwConfig' | 'plannedSeats' | 'agent' | 'privacy' | 'app' | 'agents' | 'agentCatalogVersion'>;
const writers = new WeakMap<Store, () => void>();
export function initializeTeam(store: Store, config: TeamConfig, now: number, repoRoot?: string, log: (line: string) => void = console.error): void {
  if (config.agentCatalogVersion !== 1) {
    // A config still before the cutover only ever gets here from a CLI or the App in tests;
    // the daemon upgrades it first. Register a roster in memory and write no old table.
    registerRoster(store, config); return;
  }
  if (config.aiwConfig) writers.set(store, () => refreshAgentRuntime(store, config as Config)); else writers.delete(store);
  registerRoster(store, config);
}
export function syncTeam(store: Store): void { writers.get(store)?.(); }
export function changePause(store: Store, roster: Roster, target: { source?: string; seat?: string }, paused: boolean, now: number): boolean {
  if (!!target.source === !!target.seat) throw new Error('pause');
  const model = roster.models.find(model => model.seat === target.seat);
  if (target.seat && !model || target.source && !roster.sources.some(source => source.id === target.source)) throw new Error('not-found');
  // An active catalog's sources are "<agent>/<account>"; a roster built from an old config
  // still uses "tool:<name>" / "account:<name>", whose pause keys stay as they were.
  const catalogSource = (source: string) => !source.includes(':');
  if (model && store.db.prepare('SELECT 1 FROM pauses WHERE target=?').get(`${catalogSource(model.source) ? 'account' : 'source'}:${model.source}`)) throw new Error('source-paused');
  let key = target.source ? `${catalogSource(target.source) ? 'account' : 'source'}:${target.source}` : `seat:${target.seat}`;
  if (target.seat) {
    let config: Config | undefined;
    try { config = readConfig(dirname(store.attachmentsDir)); } catch { config = undefined; }
    if (!config?.agents) { const changed = setPause(store, key, paused, now); seatsLog(dirname(store.attachmentsDir), { at: new Date(now).toISOString(), ...target, paused, changed }); syncTeam(store); return changed; }
    const row = readAiwInput(config).seats[target.seat];
    const pick = typeof row?.agent_pick === 'string' ? row.agent_pick : (() => { const p = resolveName(store, target.seat!, 'main'); return p && pickKey(p.pick); })();
    if (!pick) throw new Error('not-found');
    key = `model:${pick}`;
  }
  const changed = setPause(store, key, paused, now);
  seatsLog(dirname(store.attachmentsDir), { at: new Date(now).toISOString(), ...target, paused, changed });
  syncTeam(store); return changed;
}
export function changeFallback(store: Store, roles: SeatRoles, recommended: SeatRoles | undefined, now: number, sync = true): void {
  store.replaceSeatRoles(roles, now);
  const next = policy(store); next.fallback = roles;
  writePolicy(store, next, now);
  if (sync) syncTeam(store);
}
