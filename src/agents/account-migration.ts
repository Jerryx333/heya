// One-shot offline migration. Planning reads only; callers back up before applying.
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Config } from '../config/index.ts';
import type { Catalog, Pick } from './types.ts';
import type { ToolFile } from './private-tools.ts';
import { dedupeAccounts } from './account-dedupe.ts';
import { resolveAccountPick } from './account-identity.ts';
import { migrateIdentityState, validateIdentityMigration } from './account-migration-state.ts';
import { parsePickKey, pickKey, validateCatalog } from './catalog.ts';

export type IdentityMigration = { source?: string; files?: { config: string; tools: string }; config: Record<string, unknown>; tools: ToolFile; changes: string[]; warnings: string[];
  aliases: { name: string; use: string; pick: string; ceiling: string | null }[];
  choices: { key: string; value: string; rev: number }[]; retired: string[];
  pauses: { target: string; since: number }[]; prefs: { source: string; trusted: number }[] };
const comparable = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).filter(([k, value]) => k !== 'ro_only' && value !== undefined));
function sourceSnapshot(db: DatabaseSync): string {
  const tables = ['seat_alias', 'agent_choice', 'pauses', 'source_prefs', 'migration_state'];
  const rows = tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  rows.push(db.prepare('SELECT seat,lead FROM agent_tasks ORDER BY id').all());
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
export function planAccountMigration(raw: Record<string, unknown>, inputTools: ToolFile, db: DatabaseSync): IdentityMigration {
  const source = sourceSnapshot(db);
  if (raw.agentCatalogVersion !== 1 || !raw.agents) throw new Error('account-identity-requires-active-catalog');
  const config = structuredClone(raw), tools = structuredClone(inputTools), cat = validateCatalog(raw.agents, raw.accounts as Config['accounts']);
  const aliases = db.prepare('SELECT name,use,pick,ceiling FROM seat_alias ORDER BY name,use').all() as IdentityMigration['aliases'];
  const choices = db.prepare('SELECT key,value,rev FROM agent_choice ORDER BY key').all() as IdentityMigration['choices'];
  const changes: string[] = [], warnings: string[] = [], retired: string[] = [];
  const taskSeats = new Set<string>();
  // Historical rows stay untouched; only their names protect dangling aliases.
  for (const row of db.prepare('SELECT seat,lead FROM agent_tasks').all()) for (const value of [row.seat, row.lead]) {
    if (typeof value === 'string') taskSeats.add(value);
  }
  // These named experiments are explicitly retired by; their generated IDs vary per Mac.
  const trials = new Set(aliases.filter(a => ['codex-sol-cm', 'codex-sol-ctl'].includes(a.name))
    .flatMap(a => { const p = parsePickKey(a.pick); return p ? [`${p.agent}/${p.account}`] : []; }));
  for (const [agent, def] of Object.entries(cat)) for (const [id, a] of Object.entries(def.accounts)) {
    if (trials.has(`${agent}/${id}`)) { delete def.accounts[id]; retired.push(`${agent}/${id}`); changes.push(`retire ${agent}/${id}`); continue; }
    const template = a.run?.template ?? def.template ?? (def.runner === 'claude' ? 'claude-code' : def.runner);
    const recipe = tools.tools[template];
    if (!recipe) continue;
    const standard = Object.entries(tools.tools).find(([name, row]) => !name.startsWith('private-')
      && isDeepStrictEqual(comparable(row), comparable(recipe.ro_only === true && isDeepStrictEqual(recipe.argv_rw, row.argv_ro) ? { ...recipe, argv_rw: row.argv_rw } : recipe)))?.[0];
    if (standard && standard !== template) {
      if (recipe.ro_only === true) for (const row of aliases) {
        const p = parsePickKey(row.pick);
        if (p?.agent !== agent || p.account !== id || row.ceiling === 'text') continue;
        if (['change', 'check', 'research'].includes(row.use)) row.ceiling = 'ro';
        else if (row.use === '*') for (const use of ['change', 'check', 'research']) {
          if (!aliases.some(a => a.name === row.name && a.use === use)) aliases.push({ ...row, use, ceiling: 'ro' });
        }
      }
      a.run = { ...a.run, template: standard }; changes.push(`template ${agent}/${id} -> ${standard}`);
    }
  }
  config.agents = dedupeAccounts(cat, raw.accounts as Config['accounts']);
  const next = config.agents as Catalog;
  for (const [agent, def] of Object.entries(next)) for (const [id, a] of Object.entries(def.accounts)) {
    if (!isDeepStrictEqual(a, (raw.agents as Catalog)[agent]?.accounts[id])) changes.push(`account ${agent}/${id} (${a.aliases?.join(', ') ?? 'canonical'}; ${a.cost})`);
  }
  const convert = (key: string) => { const p = parsePickKey(key); return p ? pickKey(resolveAccountPick(next, p)) : key; };
  const activeAliases = aliases.filter(row => {
    const before = row.pick; row.pick = convert(before);
    const target = parsePickKey(row.pick);
    if (target && !next[target.agent]?.accounts[target.account]) {
      if (taskSeats.has(row.name)) {
        warnings.push(`warning: keep alias ${row.name} [${row.use}]: target account missing; referenced by task`);
        return true;
      }
      changes.push(`remove alias ${row.name} [${row.use}]: target account missing`);
      return false;
    }
    if (row.pick !== before) changes.push(`alias ${row.name} [${row.use}] -> ${row.pick}`);
    return true;
  });
  const convertValue = (value: unknown): unknown => {
    if (typeof value === 'string') return convert(value);
    if (Array.isArray(value)) return value.map(convertValue);
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      if (typeof obj.agent === 'string' && typeof obj.account === 'string' && typeof obj.model === 'string') return resolveAccountPick(next, obj as Pick);
      return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, convertValue(v)]));
    }
    return value;
  };
  const newChoices = new Map<string, IdentityMigration['choices'][number]>();
  for (const row of choices) {
    let key = row.key, value = row.value;
    if (key.startsWith('default:')) {
      const source = key.slice(8); if (trials.has(source)) continue;
      const p = parsePickKey(`${source}:${value}`); if (p) {
        const resolved = resolveAccountPick(next, p); key = `default:${resolved.agent}/${resolved.account}`;
      }
    } else if (key === 'main:backups' || key.startsWith('lane:') || key.startsWith('legacy:')) value = JSON.stringify(convertValue(JSON.parse(value)));
    else value = convert(value);
    if (key !== row.key || value !== row.value) changes.push(`choice ${row.key} -> ${key}`);
    // Keep the canonical connection's default rather than whichever old alias sorts last.
    if (!newChoices.has(key) || key === row.key) newChoices.set(key, { key, value, rev: row.rev });
  }
  // Remove only redundant readonly recipes. Trial recipes and directories remain for rollback.
  const used = new Set(Object.values(next).flatMap(def => [def.template, ...Object.values(def.accounts).map(a => a.run?.template)]));
  for (const [name, recipe] of Object.entries(tools.tools)) if (name.startsWith('private-') && !used.has(name)
    && Object.entries(tools.tools).some(([id, row]) => !id.startsWith('private-') && isDeepStrictEqual(comparable(row), comparable(recipe.ro_only === true && isDeepStrictEqual(recipe.argv_rw, row.argv_ro) ? { ...recipe, argv_rw: row.argv_rw } : recipe)))) {
    delete tools.tools[name]; changes.push(`remove redundant template ${name}`);
  }
  const state = migrateIdentityState(db, raw.agents as Catalog, next, changes, warnings);
  const plan = { source, config, tools, aliases: activeAliases, choices: [...newChoices.values()], changes, warnings, retired, ...state };
  validateIdentityMigration(db, plan);
  if (source !== sourceSnapshot(db)) throw new Error('account-identity-source-changed');
  return plan;
}
export function applyAccountMigration(db: DatabaseSync, plan: IdentityMigration, checkFiles?: () => void): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!plan.source || plan.source !== sourceSnapshot(db)) throw new Error('account-identity-source-changed');
    checkFiles?.();
    db.exec('DELETE FROM seat_alias; DELETE FROM agent_choice;');
    const alias = db.prepare('INSERT INTO seat_alias(name,use,pick,ceiling) VALUES(?,?,?,?)');
    for (const row of plan.aliases) alias.run(row.name, row.use, row.pick, row.ceiling);
    const choice = db.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,?)');
    for (const row of plan.choices) choice.run(row.key, row.value, row.rev);
    db.exec('DELETE FROM pauses; DELETE FROM source_prefs;');
    const pause = db.prepare('INSERT INTO pauses(target,since) VALUES(?,?)');
    for (const row of plan.pauses) pause.run(row.target, row.since);
    const pref = db.prepare('INSERT INTO source_prefs(source,trusted) VALUES(?,?)');
    for (const row of plan.prefs) pref.run(row.source, row.trusted);
    // Retired names remain visibly disabled in the generated runtime, never rebound to the subscription.
    const saved = db.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-cutover-v1:prepared'").get()?.value;
    if (saved && plan.retired.length) {
      const prepared = JSON.parse(String(saved));
      for (const row of Object.values(prepared.runtime?.seats ?? {}) as Record<string, unknown>[]) {
        const p = typeof row.agent_pick === 'string' ? parsePickKey(row.agent_pick) : null;
        if (p && plan.retired.includes(`${p.agent}/${p.account}`)) { row.disabled = true; delete row.agent_pick; }
      }
      db.prepare("UPDATE migration_state SET value=? WHERE key='agent-catalog-cutover-v1:prepared'").run(JSON.stringify(prepared));
    }
    db.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('account-identity-v1','db-done')").run();
    db.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('account-identity-v1:source',?)").run(plan.source);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
