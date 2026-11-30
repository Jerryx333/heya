import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Store } from '../store/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { catalogCapabilities, parsePickKey, pickKey, validateCatalog } from './catalog.ts';
import { defaultTeam, lanes } from './team.ts';
import { migrationCatalog } from './migration-catalog.ts';
import { readJson } from './aiw-input.ts';
import type { MigrateInputs, MigrationReport, Alias, LegacyConfig } from './migration-types.ts';
import { emptySeatRoles } from '../config/index.ts';
import type { Pick, Use } from './types.ts';
import { legacySeatRoles, legacyTeamMigrated } from './migration-tables.ts';
import { resolveName } from './aliases.ts';
export type { MigrateInputs, MigrationReport } from './migration-types.ts';

const stateKey = 'agent-catalog-v1';
const savedKey = `${stateKey}:report`;
const getState = (store: Store, key: string) => store.prepare('SELECT value FROM migration_state WHERE key=?').get(key)?.value as string | undefined;
function sourceConfig(inputs: MigrateInputs): LegacyConfig {
  if (inputs.legacyConfig) return inputs.legacyConfig;
  const backup = inputs.backupPath ?? (inputs.configPath ? join(dirname(inputs.configPath), 'backup/config.pre-agents.json') : undefined);
  if (inputs.config.agents && backup && existsSync(backup)) return readJson(backup) as LegacyConfig;
  return inputs.config;
}
function compute(store: Store, inputs: MigrateInputs): MigrationReport {
  const config = sourceConfig(inputs), result = migrationCatalog(store, config, inputs.aiw);
  const { catalog, aliases, differences, sources } = result, unresolved = result.missing;
  validateCatalog(catalog, config.accounts);
  const find = (name: string, use: Use): Alias | undefined => {
    const a = aliases.find(a => a.name === name && a.use === use) ?? aliases.find(a => a.name === name && a.use === '*');
    if (!a) unresolved.add(name); return a;
  };
  const mainName = config.agent?.seat ?? config.agent?.account;
  const mainAlias = mainName ? find(mainName, 'main') : undefined;
  const team = mainAlias ? { main: parsePickKey(mainAlias.pickKey)!, mainBackups: [], hand: {} as MigrationReport['team']['hand'], rev: 0 } : defaultTeam(catalog, 'catalog');
  if (mainName) { const a = find(mainName, 'main'); if (a) team.main = parsePickKey(a.pickKey)!; }
  const roles = legacySeatRoles(store, config.seatRoles ?? emptySeatRoles());
  for (const [old, lane] of [['write', 'change'], ['review', 'check'], ['draft', 'research']] as const) {
    const picks = roles[old].flatMap(name => { const a = find(name, lane); return a ? [parsePickKey(a.pickKey)!] : []; });
    team.hand[lane] = { primary: picks.length ? { kind: 'pick', pick: picks[0] } : { kind: 'self' }, backups: picks.slice(1) };
  }
  const names = new Set(inputs.historicalNames ?? []);
  for (const row of store.prepare('SELECT DISTINCT seat FROM agent_tasks WHERE seat IS NOT NULL UNION SELECT DISTINCT seat FROM agent_sessions WHERE seat IS NOT NULL').all()) names.add(String(row.seat));
  for (const row of store.prepare('SELECT seats FROM team_rules').all()) for (const name of JSON.parse(String(row.seats)) as string[]) names.add(name);
  for (const table of ['team_swaps', 'team_offer_dismissed', 'team_task_offers']) for (const row of store.prepare(`SELECT DISTINCT seat FROM ${table}`).all()) names.add(String(row.seat));
  // A name in history is known if any use of it maps; it need not have been a coding seat (opencode only drafts).
  for (const name of names) if (!parsePickKey(name) && !aliases.some(a => a.name === name)) unresolved.add(name);
  const pauses: MigrationReport['pauses'] = [];
  const pause = (from: string, target: string, since: number) => { if (!pauses.some(p => p.target === target)) pauses.push({ from, target, since }); };
  const pauseSeat = (name: string, from: string, since: number) => {
    const matches = aliases.filter(a => a.name === name);
    if (!matches.length) unresolved.add(name);
    // A legacy seat pause always stays model/effort scoped, even if it currently is
    // the sole model in an account. Adding a model later must not broaden it.
    for (const a of matches) pause(from, `model:${a.pickKey}`, since);
  };
  for (const row of store.prepare('SELECT target,since FROM pauses ORDER BY target').all()) {
    const from = String(row.target), since = Number(row.since);
    if (from.startsWith('seat:')) pauseSeat(from.slice(5), from, since);
    else if (from.startsWith('source:')) for (const account of sources.get(from.slice(7)) ?? []) pause(from, `account:${account}`, since);
  }
  if (config.aiwConfig && existsSync(`${config.aiwConfig}.off`) && !legacyTeamMigrated(store)) {
    const off = readJson(`${config.aiwConfig}.off`).off;
    if (Array.isArray(off)) for (const name of off) if (typeof name === 'string') pauseSeat(name, `seat:${name}`, 0);
  }
  for (const [name, row] of Object.entries(inputs.aiw.seats)) if (row.disabled) pauseSeat(name, `seat:${name}`, 0);
  for (const [name, cred] of Object.entries(config.accounts ?? {})) if (cred.disabled) for (const account of sources.get(`account:${name}`) ?? []) pause(`source:account:${name}`, `account:${account}`, 0);
  const prefs: MigrationReport['prefs'] = [];
  for (const row of store.prepare('SELECT source,trusted FROM source_prefs ORDER BY source').all()) {
    for (const source of sources.get(String(row.source)) ?? []) prefs.push({ from: String(row.source), source, trusted: row.trusted === 1 });
  }
  // A name one side defines without a model (heya's opencode) is still resolved when the other side maps it.
  return { catalog, aliases, team, pauses, prefs, unresolved: [...unresolved].filter(name => !aliases.some(a => a.name === name)).sort(), differences };
}
function writeConfig(inputs: MigrateInputs, report: MigrationReport): void {
  if (!inputs.configPath) throw new Error('Migration write requires configPath');
  const backup = inputs.backupPath ?? join(dirname(inputs.configPath), 'backup/config.pre-agents.json');
  const before = readFileSync(inputs.configPath, 'utf8'), current = readJson(inputs.configPath);
  mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
  if (!existsSync(backup)) writeFileSync(backup, before, { flag: 'wx', mode: 0o600 });
  // Step 1 is additive. Removing legacy seats belongs to the later cutover.
  atomicWritePrivate(inputs.configPath, `${JSON.stringify({ ...current, agents: current.agents ?? report.catalog }, null, 2)}\n`);
}
export function migrate(store: Store, inputs: MigrateInputs, options: { dryRun: boolean; afterDb?: () => void } = { dryRun: true }): MigrationReport {
  if (options.dryRun) return compute(store, inputs);
  if (!inputs.configPath) throw new Error('Migration write requires configPath');
  const report = store.transaction(() => {
    const saved = getState(store, savedKey);
    if (saved) {
      const report = JSON.parse(saved) as MigrationReport, readonly = new Set<string>();
      for (const alias of report.aliases) {
        const row = inputs.aiw.seats[alias.name];
        if (row && (row.kind === 'agent_use' || Array.isArray(row.argv_ro) && row.argv_ro.length)) readonly.add(alias.pickKey);
      }
      const disabled = new Set<string>();
      for (const [agent, def] of Object.entries(report.catalog)) for (const [account, a] of Object.entries(def.accounts)) {
        if (a.credential && inputs.config.accounts?.[a.credential]?.disabled) disabled.add(`${agent}/${account}`);
      }
      catalogCapabilities(report.catalog, { readonly, disabled });
      return report;
    }
    const report = compute(store, inputs);
    const insert = store.prepare('INSERT OR IGNORE INTO agent_choice(key,value,rev) VALUES(?,?,0)');
    insert.run('main', pickKey(report.team.main)); insert.run('rev', '0');
    for (const lane of lanes) insert.run(`lane:${lane}`, JSON.stringify(report.team.hand[lane]));
    for (const [agent, def] of Object.entries(report.catalog)) for (const [account, a] of Object.entries(def.accounts)) {
      const m = a.models[0]; insert.run(`default:${agent}/${account}`, `${encodeURIComponent(m.id)}${m.defaultEffort ? `@${m.defaultEffort}` : ''}`);
    }
    for (const a of report.aliases) store.prepare('INSERT OR IGNORE INTO seat_alias(name,use,pick,ceiling) VALUES(?,?,?,?)').run(a.name, a.use, a.pickKey, a.ceiling ?? null);
    for (const p of report.pauses) store.prepare('INSERT OR IGNORE INTO pauses(target,since) VALUES(?,?)').run(p.target, p.since);
    for (const p of report.prefs) store.prepare('INSERT OR IGNORE INTO source_prefs(source,trusted) VALUES(?,?)').run(p.source, Number(p.trusted));
    // Converted rule/offer snapshots are staged under new choice keys. Rewriting
    // the live old tables here would alter dispatch before the authorized cutover.
    for (const table of ['team_rules', 'team_swaps', 'team_offer_dismissed', 'team_task_offers']) {
      for (const row of store.prepare(`SELECT * FROM ${table}`).all()) {
        const use = ({ write: 'change', review: 'check', draft: 'research' } as const)[String(row.lane) as 'write' | 'review' | 'draft'];
        const convert = (name: string) => resolveName(store, name, use ?? 'change');
        const next = { ...row, lane: use ?? row.lane, ...(row.seats ? { seats: (JSON.parse(String(row.seats)) as string[]).map(name => { const a = convert(name); return a ? pickKey(a.pick) : name; }) } : {}),
          ...(row.seat ? { seat: (() => { const a = convert(String(row.seat)); return a ? pickKey(a.pick) : row.seat; })() } : {}) };
        insert.run(`legacy:${table}:${JSON.stringify([row.id ?? row.taskId ?? row.kind, row.lane, row.seat])}`, JSON.stringify(next));
      }
    }
    store.prepare('INSERT OR IGNORE INTO migration_state(key,value) VALUES(?,?)').run(savedKey, JSON.stringify(report));
    store.prepare('INSERT OR IGNORE INTO migration_state(key,value) VALUES(?,?)').run(stateKey, 'db-done');
    return report;
  });
  if (getState(store, stateKey) === 'done') return report;
  options.afterDb?.();
  writeConfig(inputs, report);
  store.transaction(() => { store.prepare('UPDATE migration_state SET value=? WHERE key=?').run('done', stateKey); });
  return report;
}
