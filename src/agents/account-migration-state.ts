import type { DatabaseSync } from 'node:sqlite';
import type { Config } from '../config/index.ts';
import type { Catalog, Mode, Pick, Use } from './types.ts';
import type { IdentityMigration } from './account-migration.ts';
import type { AiwDefinition } from './aiw-input.ts';
import { resolveAccountPick } from './account-identity.ts';
import { parsePickKey, pickKey, validateCatalog } from './catalog.ts';
import { buildRuntimeTable } from './aiw-table.ts';

export function migrateIdentityState(db: DatabaseSync, before: Catalog, next: Catalog, changes: string[], warnings: string[]) {
  const source = (key: string): string => {
    const p = parsePickKey(`${key}:placeholder`);
    if (!p) return key;
    const resolved = resolveAccountPick(next, p);
    return `${resolved.agent}/${resolved.account}`;
  };
  const target = (key: string): string => {
    if (key.startsWith('account:')) return `account:${source(key.slice(8))}`;
    const p = key.startsWith('model:') && parsePickKey(key.slice(6));
    return p ? `model:${pickKey(resolveAccountPick(next, p))}` : key;
  };
  const pauses = db.prepare('SELECT target,since FROM pauses ORDER BY target').all() as IdentityMigration['pauses'];
  const prefs = db.prepare('SELECT source,trusted FROM source_prefs ORDER BY source').all() as IdentityMigration['prefs'];
  const paused = new Set(pauses.map(p => p.target)), states = new Map<string, boolean[]>();
  for (const [agent, def] of Object.entries(before)) for (const [account, a] of Object.entries(def.accounts)) {
    const keys = [`account:${agent}/${account}`, ...a.models.flatMap(m => [undefined, ...m.efforts ?? []].map(effort =>
      `model:${pickKey({ agent, account, model: m.id, effort } as Pick)}`))];
    for (const key of keys) { const k = target(key); states.set(k, [...states.get(k) ?? [], paused.has(key)]); }
  }
  for (const [key, values] of states) if (values.some(Boolean) && values.some(v => !v)) {
    warnings.push(`conflict: pause ${key}: paused and enabled accounts merged; keeping paused`);
  }
  const mergedPauses = new Map<string, IdentityMigration['pauses'][number]>();
  for (const row of pauses) {
    const key = target(row.target), old = mergedPauses.get(key);
    if (key !== row.target) changes.push(`pause ${row.target} -> ${key}`);
    mergedPauses.set(key, { target: key, since: Math.min(row.since, old?.since ?? row.since) });
  }
  const mergedPrefs = new Map<string, IdentityMigration['prefs'][number]>();
  for (const row of prefs) {
    const key = source(row.source), old = mergedPrefs.get(key);
    if (key !== row.source) changes.push(`preference ${row.source} -> ${key}`);
    if (old && old.trusted !== row.trusted) {
      warnings.push(`conflict: preference ${key}: trusted only if both allow it`);
    }
    mergedPrefs.set(key, { source: key, trusted: old ? Math.min(old.trusted, row.trusted) : row.trusted });
  }
  return { pauses: [...mergedPauses.values()], prefs: [...mergedPrefs.values()] };
}

// The planner and journal recovery validate the same complete table the daemon will build.
export function validateIdentityMigration(db: DatabaseSync, plan: IdentityMigration) {
  const accounts = plan.config.accounts as Config['accounts'];
  const cat = validateCatalog(plan.config.agents, accounts);
  const saved = db.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-cutover-v1:prepared'").get()?.value;
  const prepared = saved ? JSON.parse(String(saved)) : undefined;
  const retired: Record<string, AiwDefinition> = {};
  for (const [name, row] of Object.entries(prepared?.runtime?.seats ?? {}) as [string, AiwDefinition][]) {
    const p = typeof row.agent_pick === 'string' ? parsePickKey(row.agent_pick) : null;
    if (p && plan.retired.includes(`${p.agent}/${p.account}`)) retired[name] = { ...row, disabled: true, agent_pick: undefined };
    else if (!row.agent_pick && row.disabled === true) retired[name] = row;
  }
  return buildRuntimeTable(cat, plan.aliases.map(a => ({ name: a.name, use: a.use as Use | '*', pickKey: a.pick,
    ...(a.ceiling ? { ceiling: a.ceiling as Mode } : {}) })), plan.tools, accounts,
  new Set(plan.pauses.map(p => p.target)), prepared?.runtime ?? {}, retired);
}
