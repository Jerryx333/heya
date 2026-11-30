import { connectorForTemplate } from './connectors.ts';
import type { Store } from '../store/index.ts';
import { modelMaker } from '../team/roster.ts';
import { resolveAccountPick } from './account-identity.ts';
import { resolveName } from './aliases.ts';
import { transportName } from './aiw-table.ts';
import { parsePickKey } from './catalog.ts';
import type { Catalog, Pick, Use } from './types.ts';

// The one maker of a pick: the catalog's own word, else read off the model name. '@default' is
// evidence only on a subscription sign-in, whose tool default is that maker's own model (a ChatGPT sign-in
// runs OpenAI's, a Claude one Anthropic's); a relay's '@default' (even one migrated with a modelSource,
// review of: such an account is never cost 'subscription') or an empty model is no maker.
const SUBSCRIPTION_MAKER: Record<string, Record<string, string>> = { codex: { codex: 'openai' }, claude: { claude: 'anthropic' } };
export function pickMaker(cat: Catalog, pick: Pick): string | null {
  if (!pick.model.trim()) return null;
  const p = resolveAccountPick(cat, pick), def = cat[p.agent], account = def?.accounts?.[p.account];
  if (p.model === '@default' && connectorForTemplate(account?.run?.template ?? def?.template))
    return account?.models.find(m => m.id === p.model)?.maker ?? null;
  if (p.model === '@default') return def && account?.modelSource && account.cost === 'subscription' ? SUBSCRIPTION_MAKER[def.runner]?.[account.modelSource] ?? null : null;
  return account?.models.find(m => m.id === p.model)?.maker ?? modelMaker(p.model);
}

export function seatMaker(cat: Catalog, store: Store | undefined, seat: string | undefined, model: string | undefined,
  use: Use = 'change', rowPick?: unknown): string | null {
  if (seat) {
    const runtimePick = typeof rowPick === 'string' ? parsePickKey(rowPick) : null;
    const pick = runtimePick ?? (store
      ? resolveName(store, seat, use)?.pick ?? (use !== 'change' ? resolveName(store, seat, 'change')?.pick : undefined)
      : parsePickKey(seat));
    // The model actually run (the task's, the session's, the row's) is judged in its account's context;
    // with none ('' is a '@default' row) the pick's own model is (review of: a runtime pick never
    // hides the model the session switched to).
    const run = model?.trim() ? model : undefined;
    if (pick) return pickMaker(cat, run === undefined ? pick : { ...pick, model: run });
    if (seat.startsWith('agent-')) {
      for (const [agent, def] of Object.entries(cat)) for (const [account, a] of Object.entries(def.accounts)) {
        for (const m of a.models) for (const effort of [undefined, ...m.efforts ?? [], m.defaultEffort]) {
          const p = { agent, account, model: m.id, effort } as Pick;
          if ((['rw', 'ro', 'text'] as const).some(mode => transportName(p, mode) === seat)) return pickMaker(cat, p);
        }
      }
    }
  }
  return modelMaker(model);
}
