import { resolveAccountPick } from './account-identity.ts';
import type { Store } from '../store/index.ts';
import type { AccountDef, Catalog, Pick, Team, Lane, LanePlan, AgentId, AccountId, Effort } from './types.ts';
import { parsePickKey, pickKey, validPick } from './catalog.ts';

export const lanes: Lane[] = ['change', 'check', 'research'];
export class Conflict extends Error { readonly status = 409; constructor() { super('Conflict'); this.name = 'Conflict'; } }
// Which account leads when no main has been chosen (需求屏 8): subscriptions first, then local models
// (an account with an endpoint, the same test the roster uses for `local`), then other free or credits
// accounts, metered last. Within a class the catalog order (the order accounts were added) decides.
// Migration passes 'catalog' to keep the old first-in-catalog fallback, so a migrated main never moves.
const costRank = (a: AccountDef): number => a.cost === 'subscription' ? 0 : a.endpoint ? 1 : a.cost === 'metered' ? 3 : 2;
export function defaultTeam(cat: Catalog, order: 'cost' | 'catalog' = 'cost'): Team {
  const candidates: { pick: Pick; rank: number }[] = [];
  for (const [agent, def] of Object.entries(cat)) {
    if (def.runner === 'aiw') continue;
    for (const [account, a] of Object.entries(def.accounts)) {
      const m = a.models[0], main = { agent, account, model: m.id, ...(m.defaultEffort ? { effort: m.defaultEffort } : {}) } as Pick;
      if (!validPick(cat, main, 'main')) candidates.push({ pick: main, rank: order === 'cost' ? costRank(a) : 0 });
    }
  }
  // Array sort is stable: equal ranks keep catalog order.
  const main = candidates.sort((x, y) => x.rank - y.rank)[0]?.pick;
  if (!main) throw new Error('no-main-agent');
  return { main, mainBackups: [], hand: { change: { primary: { kind: 'self' }, backups: [] },
    check: { primary: { kind: 'self' }, backups: [] }, research: { primary: { kind: 'self' }, backups: [] } }, rev: 0 };
}
const value = (store: Store, key: string): string | undefined => store.prepare('SELECT value FROM agent_choice WHERE key=?').get(key)?.value as string | undefined;
// Whether the owner chose main (需求屏 8): a mark of its own, set only by a team write that names main
// (active-page.ts writeActiveTeam). Setup stores main too (initialize.ts), so a stored main says nothing about who
// chose it. Kept in metadata, not agent_choice, which setup, the identity migration and the model refresh read row
// by row. A store from before the mark has none: not chosen, so a main billed by use is said once, until chosen.
const MAIN_CHOSEN = 'agents:main-chosen';
export const mainChosen = (store: Store): boolean => { try { return store.readMetadata(MAIN_CHOSEN) === true; } catch { return false; } };
export const markMainChosen = (store: Store): void => { store.metadata(MAIN_CHOSEN, true); };
export function readTeam(store: Store, cat: Catalog): Team {
  const main = value(store, 'main');
  const team = main ? { main: parsePickKey(main)!, mainBackups: [] as Pick[], hand: {} as Team['hand'], rev: 0 } : defaultTeam(cat);
  if (!team.main) throw new Error('invalid-stored-main');
  for (const lane of lanes) {
    const plan = value(store, `lane:${lane}`);
    team.hand[lane] = plan ? JSON.parse(plan) : { primary: { kind: 'self' }, backups: [] };
  }
  // A store from before  ④c1 has main alone: no backups.
  const backups = value(store, 'main:backups');
  team.mainBackups = backups ? (JSON.parse(backups) as Pick[]).map(p => resolveAccountPick(cat, p)) : [];
  team.main = resolveAccountPick(cat, team.main);
  for (const plan of Object.values(team.hand)) {
    if (plan.primary.kind === 'pick') plan.primary.pick = resolveAccountPick(cat, plan.primary.pick);
    plan.backups = plan.backups.map(p => resolveAccountPick(cat, p));
  }
  team.rev = Number(value(store, 'rev') ?? 0);
  return team;
}
function put(store: Store, key: string, v: string, rev: number): void {
  store.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,rev=excluded.rev').run(key, v, rev);
}
export function reviseTeam(store: Store, team: Team): void {
  team.rev++;
  put(store, 'rev', String(team.rev), team.rev);
}
function checked(cat: Catalog, pick: Pick, use: 'main' | Lane): void {
  const reason = validPick(cat, pick, use); if (reason) throw new Error(reason);
}
function change(store: Store, cat: Catalog, rev: number, edit: (team: Team) => void): Team {
  return store.transaction(() => {
    const team = readTeam(store, cat);
    if (!Number.isSafeInteger(rev) || team.rev !== rev) throw new Conflict();
    edit(team); reviseTeam(store, team);
    put(store, 'main', pickKey(team.main), team.rev);
    put(store, 'main:backups', JSON.stringify(team.mainBackups), team.rev);
    for (const lane of lanes) put(store, `lane:${lane}`, JSON.stringify(team.hand[lane]), team.rev);
    return team;
  });
}
export function writeLane(store: Store, cat: Catalog, lane: Lane, plan: Partial<LanePlan>, rev: number): Team {
  if (!lanes.includes(lane)) throw new Error('invalid-lane');
  return change(store, cat, rev, team => {
    const next = { ...team.hand[lane], ...plan };
    if (!next.primary || !['self', 'pick'].includes(next.primary.kind) || !Array.isArray(next.backups)) throw new Error('invalid-plan');
    checked(cat, next.primary.kind === 'self' ? team.main : next.primary.pick, lane);
    for (const p of next.backups) checked(cat, p, lane);
    team.hand[lane] = next;
  });
}
export function writeMain(store: Store, cat: Catalog, pick: Pick, rev: number): Team {
  return change(store, cat, rev, team => { checked(cat, pick, 'main'); team.main = pick; });
}
export function writeDefault(store: Store, cat: Catalog, agent: AgentId, account: AccountId, model: string, effort?: Effort): void {
  checked(cat, { agent, account, model, effort }, cat[agent]?.runner === 'native-api' ? 'main' : 'change');
  store.transaction(() => {
    const rev = Number(value(store, 'rev') ?? 0) + 1;
    put(store, `default:${agent}/${account}`, `${encodeURIComponent(model)}${effort ? `@${effort}` : ''}`, rev);
    put(store, 'rev', String(rev), rev);
  });
}
