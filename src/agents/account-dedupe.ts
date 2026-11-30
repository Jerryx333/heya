import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../config/index.ts';
import type { AccountDef, Catalog, ModelDef } from './types.ts';
import { accountIdentity, identityCosts } from './account-identity.ts';

function mergeModels(target: ModelDef[], source: ModelDef[]): void {
  for (const model of source) {
    const old = target.find(m => m.id === model.id);
    if (!old) { target.push(structuredClone(model)); continue; }
    if (old.efforts?.length || model.efforts?.length) {
      const untiered = !old.efforts?.length || !model.efforts?.length;
      old.efforts = [...new Set([...(old.efforts ?? []), ...(model.efforts ?? []),
        ...old.defaultEffort ? [old.defaultEffort] : [], ...model.defaultEffort ? [model.defaultEffort] : []])];
      if (untiered || model.allowDefaultEffort) old.allowDefaultEffort = true;
    }
    if (!old.maker && model.maker) old.maker = model.maker;
  }
}
// The identity says who pays. Keep execution overrides only on the selected connection.
export function dedupeAccounts(catalog: Catalog, credentials?: Config['accounts']): Catalog {
  const cat = structuredClone(catalog), costs = identityCosts(cat, credentials);
  for (const [agent, def] of Object.entries(cat)) {
    const groups = new Map<string, [string, AccountDef][]>();
    for (const [id, a] of Object.entries(def.accounts)) {
      const identity = accountIdentity(agent, id, def, a, credentials);
      const group = groups.get(identity) ?? []; group.push([id, a]); groups.set(identity, group);
    }
    for (const [identity, group] of groups) {
      group.sort(([x, a], [y, b]) => Number(!!b.credential) - Number(!!a.credential)
        || (x < y ? -1 : x > y ? 1 : 0));
      const [id, first] = group[0]!;
      let kept = first;
      // A credential's stable name is preferred to a migration-generated connection ID.
      const credentialName = kept.credential;
      const canonical = credentialName && group.some(([name]) => name === credentialName) ? credentialName : id;
      kept = structuredClone(kept);
      if (group.some(([, a]) => a.keepWithoutCredential)) kept.keepWithoutCredential = true;
      const fallback = kept.credentialFallback ?? group.find(([, a]) => a.credentialFallback)?.[1].credentialFallback;
      if (fallback) kept.credentialFallback = structuredClone(fallback);
      for (const [name, account] of group) {
        mergeModels(kept.models, account.models);
        kept.aliases = [...new Set([...(kept.aliases ?? []), ...(account.aliases ?? []), ...(name === canonical ? [] : [name])])];
        delete def.accounts[name];
      }
      if (!kept.aliases?.length) delete kept.aliases;
      kept.cost = costs.get(identity)!;
      if (kept.credential && credentials?.[kept.credential]) kept.label = credentials[kept.credential].label;
      def.accounts[canonical] = kept;
    }
  }
  return isDeepStrictEqual(cat, catalog) ? catalog : cat;
}
