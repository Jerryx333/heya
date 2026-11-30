import { cutoverRecords } from './cutover-records.ts';
// Explicit, restartable activation; callers must stop legacy writers before invoking.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Store } from '../store/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { pickKey } from './catalog.ts';
import { historicalTaskLeads } from './historical-tasks.ts';
import { prepareAgents, type PreparedAgents } from './prepare.ts';
import { writePrivateTools, type ToolFile } from './private-tools.ts';
import { writeRuntimeTable } from './aiw-table.ts';
import type { MigrateInputs } from './migration-types.ts';
import { dropLegacyAgentTables } from '../store/agents.ts';

const KEY = 'agent-catalog-cutover-v1';
export function cutoverAgents(store: Store, inputs: MigrateInputs, shipped: ToolFile, checkpoint?: (stage: string) => void): void {
  if (!inputs.configPath) throw new Error('cutover-config-path-required');
  const path = realpathSync(inputs.configPath), home = dirname(inputs.configPath);
  const state = store.prepare('SELECT value FROM migration_state WHERE key=?').get(KEY)?.value;
  if (state === 'done') {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (raw.agentCatalogVersion !== 1 || raw.seats !== undefined || raw.seatRoles !== undefined) throw new Error('cutover-config-database-mismatch');
    return;
  }
  let prepared: PreparedAgents;
  const saved = store.prepare('SELECT value FROM migration_state WHERE key=?').get(`${KEY}:prepared`)?.value;
  if (saved) prepared = JSON.parse(String(saved));
  else {
    prepared = prepareAgents(store, inputs, shipped);
    const backup = join(home, 'backup/config.pre-agents.json');
    mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
    if (existsSync(backup) && readFileSync(backup, 'utf8') !== readFileSync(path, 'utf8')) renameSync(backup, `${backup}.${Date.now()}-${process.pid}`);
    if (!existsSync(backup)) writeFileSync(backup, readFileSync(path), { mode: 0o600, flag: 'wx' });
    const databaseBackup = join(home, 'backup/heya.pre-agents.db');
    if (existsSync(databaseBackup)) {
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(databaseBackup, { readOnly: true });
        if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok'
          || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_tasks'").get()) throw new Error('invalid');
      } catch { throw new Error('cutover-database-backup-invalid'); }
      finally { db?.close(); }
    }
    // No prepared transaction exists: refresh the backup for this attempt, retaining the old pair.
    const stamp = `${Date.now()}-${process.pid}`;
    const fresh = `${databaseBackup}.${stamp}.tmp`;
    store.backup(fresh);
    if (existsSync(databaseBackup)) renameSync(databaseBackup, `${databaseBackup}.${stamp}`);
    renameSync(fresh, databaseBackup);
    store.transaction(() => {
      const { report } = prepared;
      // Replace staged previews: until this transaction legacy storage was authoritative.
      store.prepare('DELETE FROM agent_choice').run(); store.prepare('DELETE FROM seat_alias').run();
      const put = store.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,0)');
      put.run('main', pickKey(report.team.main)); put.run('rev', '0');
      for (const [lane, plan] of Object.entries(report.team.hand)) put.run(`lane:${lane}`, JSON.stringify(plan));
      for (const [agent, def] of Object.entries(report.catalog)) for (const [account, a] of Object.entries(def.accounts)) {
        const m = a.models[0]; put.run(`default:${agent}/${account}`, `${encodeURIComponent(m.id)}${m.defaultEffort ? `@${m.defaultEffort}` : ''}`);
      }
      for (const a of report.aliases) store.prepare('INSERT INTO seat_alias(name,use,pick,ceiling) VALUES(?,?,?,?)').run(a.name, a.use, a.pickKey, a.ceiling ?? null);
      for (const p of report.pauses) store.prepare('INSERT OR REPLACE INTO pauses(target,since) VALUES(?,?)').run(p.target, p.since);
      for (const p of report.prefs) store.prepare('INSERT OR REPLACE INTO source_prefs(source,trusted) VALUES(?,?)').run(p.source, Number(p.trusted));
      for (const [id, lead] of historicalTaskLeads(store, report))
        store.prepare('UPDATE agent_tasks SET lead=? WHERE id=?').run(lead, id);
      cutoverRecords(store);
      store.prepare('INSERT OR REPLACE INTO migration_state(key,value) VALUES(?,?)').run(`${KEY}:prepared`, JSON.stringify(prepared));
      store.prepare('INSERT OR REPLACE INTO migration_state(key,value) VALUES(?,?)').run(KEY, 'db-done');
    });
  }
  checkpoint?.('db-done');
  const runtime = join(home, 'runtime'); mkdirSync(runtime, { recursive: true, mode: 0o700 });
  writePrivateTools(join(home, 'agent-tools.json'), prepared.templates);
  writeRuntimeTable(join(runtime, 'aiw-seats.json'), prepared.runtime);
  checkpoint?.('files-done');
  const { seats: _seats, seatRoles: _roles, ...raw } = JSON.parse(readFileSync(path, 'utf8'));
  atomicWritePrivate(path, `${JSON.stringify({ ...raw, agents: prepared.report.catalog, agentCatalogVersion: 1,
    aiwConfig: join(runtime, 'aiw-seats.json') }, null, 2)}\n`);
  checkpoint?.('config-done');
  store.prepare('UPDATE migration_state SET value=? WHERE key=?').run('done', KEY);
  // The upgrade chain has read everything it needs; the old tables are no longer written or read.
  dropLegacyAgentTables(store.db);
}
