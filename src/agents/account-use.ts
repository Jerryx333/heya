// Deleting a credential must not orphan choices, aliases or resumable task identities.
import { resolveAccountPick } from './account-identity.ts';
import type { Store } from '../store/index.ts';
import type { Catalog } from './types.ts';
import { parsePickKey } from './catalog.ts';

export function accountReferences(store: Store, catalog: Catalog, credential: string): string[] {
  const sources = new Set(Object.entries(catalog).flatMap(([agent, def]) => Object.entries(def.accounts)
    .filter(([, a]) => a.credential === credential && !a.keepWithoutCredential).map(([id]) => `${agent}/${id}`)));
  return sourceReferences(store, catalog, sources);
}

export function sourceReferences(store: Store, catalog: Catalog, sources: ReadonlySet<string>): string[] {
  const matches = (key: string) => { const parsed = parsePickKey(key), p = parsed && resolveAccountPick(catalog, parsed); return !!p && sources.has(`${p.agent}/${p.account}`); };
  const used: string[] = [];
  for (const row of store.prepare("SELECT key,value FROM agent_choice WHERE key IN ('main','main:backups') OR key LIKE 'lane:%'").all()) {
    if (row.key === 'main') { if (matches(String(row.value))) used.push('main'); }
    else if (row.key === 'main:backups') { if ((JSON.parse(String(row.value)) as { agent: string; account: string }[]).some(p => sources.has(`${p.agent}/${p.account}`))) used.push('main:backups'); }
    else {
      const lane = JSON.parse(String(row.value));
      if ([...(lane.primary.kind === 'pick' ? [lane.primary.pick] : []), ...lane.backups].some(p => sources.has(`${p.agent}/${p.account}`))) used.push(String(row.key));
    }
  }
  for (const row of store.prepare('SELECT name,pick FROM seat_alias').all()) if (matches(String(row.pick))) used.push(String(row.name));
  for (const row of store.prepare('SELECT id,lead FROM agent_tasks WHERE lead IS NOT NULL').all()) if (matches(String(row.lead))) used.push(`task:${row.id}`);
  for (const row of store.prepare('SELECT id,seats FROM team_rules').all())
    if ((JSON.parse(String(row.seats)) as string[]).some(matches)) used.push(`rule:${row.id}`);
  for (const row of store.prepare('SELECT id,allow FROM agent_tasks WHERE allow IS NOT NULL').all()) {
    const names = Object.values(JSON.parse(String(row.allow))).flatMap(v => typeof v === 'string' ? v.split('+') : Array.isArray(v) ? v : []);
    if (names.some(n => typeof n === 'string' && matches(n))) used.push(`task:${row.id}`);
  }
  return [...new Set(used)];
}
