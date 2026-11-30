// 供应商合并后，用目录别名保留历史任务与选择的模型引用。
import { resolveAccountPick } from '../agents/account-identity.ts';
import { parsePickKey, pickKey } from '../agents/catalog.ts';
import { migrateIdentityState } from '../agents/account-migration-state.ts';
import type { Store } from '../store/index.ts';
import type { Catalog, Pick } from '../agents/types.ts';
import type { Raw } from '../setup/account.ts';
import type { ProviderConfig } from '../config/providers.ts';

export function providerAccountLabel(provider: string, agent: string): string {
  const suffix = agent === 'claude' ? ' · Claude Code' : ' · Codex';
  return [...provider].slice(0, 40 - [...suffix].length).join('') + suffix;
}

export function mergeProviderBindings(raw: Raw, providers: Record<string, ProviderConfig>): boolean {
  const names = new Map<string, string>(), remap = new Map<string, string>();
  const credentials = raw.accounts ?? {};
  const catalog = raw.agentCatalogVersion === 1 ? raw.agents as Catalog : undefined;
  for (const [name, row] of Object.entries(credentials)) {
    if (row.kind !== 'api' || typeof row.provider !== 'string' || typeof row.agent !== 'string') continue;
    const provider = providers[row.provider];
    if (!provider) continue;
    const label = providerAccountLabel(provider.name, row.agent);
    const key = JSON.stringify([row.provider, row.agent, row.baseUrl, row.webSearch, row.free]);
    const keep = names.get(key);
    if (!keep) {
      if (row.label !== label) remap.set(name, name);
      names.set(key, name); row.label = label;
      continue;
    }
    credentials[keep]!.smallModel ??= row.smallModel;
    remap.set(name, keep);
    for (const def of Object.values(catalog ?? {})) {
      const entries = Object.entries(def.accounts);
      let canonical = entries.find(([, account]) => account.credential === keep);
      for (const [id, account] of entries.filter(([, account]) => account.credential === name)) {
        if (!canonical) { account.credential = keep; canonical = [id, account]; continue; }
        const target = canonical[1];
        target.aliases = [...new Set([...(target.aliases ?? []), id as NonNullable<typeof target.aliases>[number], ...(account.aliases ?? [])])];
        target.models = [...new Map([...account.models, ...target.models].map(model => [model.id, model])).values()];
        delete def.accounts[id];
      }
    }
    delete credentials[name];
  }
  for (const row of [raw.agent, ...Object.values(raw.seats ?? {})]) {
    if (row && typeof row.account === 'string' && remap.has(row.account)) row.account = remap.get(row.account);
  }
  return remap.size > 0;
}

export function updateProviderPicks(store: Store, catalog: Catalog): void {
  const resolve = (key: string): string => {
    const pick = parsePickKey(key);
    return pick ? pickKey(resolveAccountPick(catalog, pick)) : key;
  };
  const convert = (value: unknown): unknown => {
    if (typeof value === 'string') return resolve(value);
    if (Array.isArray(value)) return value.map(convert);
    if (!value || typeof value !== 'object') return value;
    const row = value as Record<string, unknown>;
    if (typeof row.agent === 'string' && typeof row.account === 'string' && typeof row.model === 'string')
      return resolveAccountPick(catalog, row as Pick);
    return Object.fromEntries(Object.entries(row).map(([key, item]) => [key, convert(item)]));
  };
  store.transaction(() => {
    for (const { key, value, rev } of store.prepare('SELECT key,value,rev FROM agent_choice').all()) {
      const name = String(key), saved = String(value);
      if (name.startsWith('default:')) {
        const found = parsePickKey(name.slice(8) + ':' + saved);
        if (!found) continue;
        const pick = resolveAccountPick(catalog, found), next = `default:${pick.agent}/${pick.account}`;
        if (next !== name) {
          store.prepare('INSERT OR IGNORE INTO agent_choice(key,value,rev) VALUES(?,?,?)').run(next, saved, rev!);
          store.prepare('DELETE FROM agent_choice WHERE key=?').run(name);
        }
        continue;
      }
      const next = name.startsWith('lane:') || name === 'main:backups' ? JSON.stringify(convert(JSON.parse(saved))) : name === 'main' ? resolve(saved) : saved;
      if (next !== saved) store.prepare('UPDATE agent_choice SET value=? WHERE key=?').run(next, name);
    }
    for (const { name, use, pick } of store.prepare('SELECT name,use,pick FROM seat_alias').all()) {
      const next = resolve(String(pick));
      if (next !== pick) store.prepare('UPDATE seat_alias SET pick=? WHERE name=? AND use=?').run(next, name!, use!);
    }
    for (const { id, seat, pendingSeat } of store.prepare('SELECT id,seat,pendingSeat FROM agent_sessions WHERE seat IS NOT NULL OR pendingSeat IS NOT NULL').all()) {
      const current = typeof seat === 'string' ? resolve(seat) : null;
      const pending = typeof pendingSeat === 'string' ? resolve(pendingSeat) : null;
      if (current !== seat || pending !== pendingSeat) store.prepare('UPDATE agent_sessions SET seat=?,pendingSeat=? WHERE id=?').run(current, pending, id!);
    }
    for (const { id, lead, allow } of store.prepare('SELECT id,lead,allow FROM agent_tasks WHERE lead IS NOT NULL OR allow IS NOT NULL').all()) {
      const nextLead = typeof lead === 'string' ? resolve(lead) : lead ?? null;
      const nextAllow = typeof allow === 'string' ? JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(allow)).map(([lane, value]) =>
        [lane, typeof value === 'string' ? value.split('+').map(resolve).join('+') : convert(value)]))) : allow ?? null;
      if (lead !== nextLead || allow !== nextAllow) store.prepare('UPDATE agent_tasks SET lead=?,allow=? WHERE id=?').run(nextLead, nextAllow, id!);
    }
    const state = migrateIdentityState(store.db, catalog, catalog, [], []);
    const currentPauses = new Map(store.prepare('SELECT target,since FROM pauses').all().map(row => [String(row.target), row.since]));
    const currentPrefs = new Map(store.prepare('SELECT source,trusted FROM source_prefs').all().map(row => [String(row.source), row.trusted]));
    for (const { target, since } of state.pauses) {
      if (currentPauses.get(target) !== since) store.prepare('INSERT OR REPLACE INTO pauses(target,since) VALUES(?,?)').run(target, since);
      currentPauses.delete(target);
    }
    for (const { source, trusted } of state.prefs) {
      if (currentPrefs.get(source) !== trusted) store.prepare('INSERT OR REPLACE INTO source_prefs(source,trusted) VALUES(?,?)').run(source, trusted);
      currentPrefs.delete(source);
    }
    for (const target of currentPauses.keys()) store.prepare('DELETE FROM pauses WHERE target=?').run(target);
    for (const source of currentPrefs.keys()) store.prepare('DELETE FROM source_prefs WHERE source=?').run(source);
  });
}
