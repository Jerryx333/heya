import type { Config } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { policy, policyUpdatedAt, writePolicy } from '../team/policy.ts';
import { loadCatalog, pickKey } from './catalog.ts';
import { pickMaker } from './maker.ts';
import { admit } from './mode.ts';
import { Conflict, readTeam, reviseTeam, writeLane } from './team.ts';
import type { Catalog, Pick, Team } from './types.ts';

const DISMISSED = 'agents:check-suggestion-dismissed';

export function suggestCheck(cat: Catalog, team: Team, guards: {
  pauses: ReadonlySet<string>;
  credentials?: readonly string[];
}, dismissed: ReadonlySet<string>): { pick: Pick; reason: 'different-maker' } | null {
  if (team.hand.check.primary.kind !== 'self') return null;
  const mainMaker = pickMaker(cat, team.main);
  if (!mainMaker) return null;
  let candidate: Pick | undefined;
  let latest = -1;
  for (const [agent, def] of Object.entries(cat)) {
    if (def.runner !== 'aiw' && def.runner !== 'claude' && def.runner !== 'codex') continue;
    for (const [account, a] of Object.entries(def.accounts)) {
      const order = a.credential ? guards.credentials?.indexOf(a.credential) ?? -1 : -1;
      if (order < latest) continue;
      for (const m of a.models) {
        const model = { agent, account, model: m.id } as Pick;
        const tiers = new Set([m.defaultEffort, ...m.efforts ?? []]);
        const pick = [...tiers].map(effort => effort ? { ...model, effort } : model).find(p =>
          !admit(cat, { pick: p, use: 'check', mode: 'ro', transport: '' },
            { crossVendor: true, writerMakers: [mainMaker], pauses: guards.pauses }));
        if (!pick || dismissed.has(pickKey(pick))) continue;
        candidate = pick;
        latest = order;
      }
    }
  }
  return candidate ? { pick: candidate, reason: 'different-maker' } : null;
}

function dismissedPicks(store: Store): Set<string> {
  const value = store.readMetadata(DISMISSED);
  return new Set(Array.isArray(value) ? value : []);
}

export function currentCheckSuggestion(store: Store, config: Config, cat: Catalog, team: Team) {
  const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
  return suggestCheck(cat, team, { pauses, credentials: Object.keys(config.accounts ?? {}) }, dismissedPicks(store));
}

export function answerCheckSuggestion(store: Store, config: Config, rev: number, accept: boolean, now: number, expected?: string | string[]): void {
  const cat = loadCatalog(config);
  if (!cat) throw new Conflict();
  store.transaction(() => {
    const team = readTeam(store, cat);
    if (rev !== team.rev) throw new Conflict();
    const suggestion = currentCheckSuggestion(store, config, cat, team);
    if (!suggestion || expected !== undefined && expected !== JSON.stringify(pickKey(suggestion.pick))) throw new Conflict();
    if (accept) {
      writeLane(store, cat, 'check', { primary: { kind: 'pick', pick: suggestion.pick } }, rev);
      const next = policy(store);
      next.guards['cross-vendor-review'] = true;
      writePolicy(store, next, Math.max(now, policyUpdatedAt(store) + 1));
    } else {
      store.metadata(DISMISSED, [...dismissedPicks(store), pickKey(suggestion.pick)]);
      reviseTeam(store, team);
    }
  });
}
