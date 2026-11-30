import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../config/index.ts';
import { Store } from '../store/index.ts';
import { migrate, type MigrationReport } from './legacy.ts';
import { readAiwInput } from './aiw-input.ts';
import { parsePickKey } from './catalog.ts';
import type { Pick } from './types.ts';

export function formatMigration(report: MigrationReport): string {
  const label = (p: Pick) => {
    const a = report.catalog[p.agent], account = a.accounts[p.account];
    return `${a.label} · ${account.label} · ${p.model} · ${p.effort ?? '默认'}`;
  };
  const lines = report.aliases.map(a => `${a.name}${a.use === '*' ? '' : ` [${a.use}]`} → ${label(parsePickKey(a.pickKey)!)}${a.ceiling ? `（只读上限：${a.ceiling}）` : ''}`);
  lines.push('', '改后分工：', `主 Agent：${label(report.team.main)}`);
  for (const [lane, title] of [['change', '改东西'], ['check', '做完把关'], ['research', '查资料']] as const) {
    const plan = report.team.hand[lane];
    lines.push(`${title}：${plan.primary.kind === 'self' ? '主 Agent 自己做' : label(plan.primary.pick)}；备用：${plan.backups.map(label).join(' → ') || '无'}`);
  }
  lines.push('', `unresolved：${report.unresolved.join('、') || '无'}`, 'differences：');
  lines.push(...(report.differences.length ? report.differences.map(d => `${d.name}：heya ${d.heya.model ?? '未核实'} @${d.heya.effort ?? '默认'} / aiw ${d.aiw.model ?? '未核实'} @${d.aiw.effort ?? '默认'}`) : ['无']));
  return lines.join('\n');
}
// Snapshot existing rows into an in-memory Store: opening a preview must not run
// Store's schema/backfill writes against the live heya.db, including an old schema.
export function previewStore(path: string): Store {
  const store = new Store(':memory:');
  if (!existsSync(path)) return store;
  const source = new DatabaseSync(path, { readOnly: true });
  try {
    // The preview store keeps only the post-cutover schema; give it the pre-cutover
    // shape of the three old tables so the upgrade chain can read the source rows.
    for (const table of ['seat_models', 'seat_roles', 'team_policy']) {
      const sql = source.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)?.sql;
      if (typeof sql !== 'string') continue;
      store.db.exec(`DROP TABLE IF EXISTS ${table}`); store.db.exec(sql);
    }
    for (const table of ['seat_models', 'seat_roles', 'team_policy', 'team_rules', 'team_swaps', 'team_offer_dismissed', 'team_task_offers', 'pauses', 'source_prefs', 'agent_choice', 'seat_alias', 'migration_state']) {
      if (!source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
      const columns = new Set(store.db.prepare(`PRAGMA table_info(${table})`).all().map(r => String(r.name)));
      for (const row of source.prepare(`SELECT * FROM ${table}`).all()) {
        const keys = Object.keys(row).filter(k => columns.has(k));
        // team_task_offers refers to tasks; history is supplied separately to migrate.
        if (table === 'team_task_offers') continue;
        store.db.prepare(`INSERT OR REPLACE INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(k => row[k]));
      }
    }
  } catch (error) { store.close(); throw error; } finally { source.close(); }
  return store;
}
export function historicalNames(path: string): string[] {
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return ['agent_tasks', 'agent_sessions', 'team_task_offers'].flatMap(table => {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(r => r.name === 'seat')) return [];
      return db.prepare(`SELECT DISTINCT seat FROM ${table} WHERE seat IS NOT NULL`).all().map(r => String(r.seat));
    });
  } finally { db.close(); }
}
export function agentsCli(home: string, args: string[], out: (line: string) => void): number {
  const rest = [...args];
  if (rest.shift() !== 'migrate' || !rest.includes('--dry-run')) throw new Error('Usage: heya agents migrate --dry-run [--json] [--aiw-local <path>]');
  let json = false, dry = false, localPath: string | undefined;
  while (rest.length) {
    const flag = rest.shift();
    if (flag === '--json' && !json) json = true;
    else if (flag === '--dry-run' && !dry) dry = true;
    else if (flag === '--aiw-local' && !localPath && rest[0] && !rest[0].startsWith('--')) localPath = rest.shift();
    else throw new Error('Invalid agents migration arguments');
  }
  const config = readConfig(home), aiw = readAiwInput(config, { localPath }), path = join(home, 'heya.db'), store = previewStore(path);
  try {
    const report = migrate(store, { config, aiw, historicalNames: historicalNames(path), configPath: join(home, 'config.json') }, { dryRun: true });
    out(json ? JSON.stringify(report, null, 2) : formatMigration(report)); return 0;
  } finally { store.close(); }
}
