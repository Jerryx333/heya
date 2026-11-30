import type { DatabaseSync } from 'node:sqlite';

const CUTOVER = 'agent-catalog-cutover-v1';
const table = (db: DatabaseSync, name: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
const columns = (db: DatabaseSync, name: string) => new Set(db.prepare(`PRAGMA table_info(${name})`).all().map(row => String(row.name)));

export function agentsCutoverDone(db: DatabaseSync): boolean {
  return table(db, 'migration_state') && db.prepare('SELECT value FROM migration_state WHERE key=?').get(CUTOVER)?.value === 'done';
}

// Idempotent: old agent tables go only after the cutover that stopped writing them is done.
// A database still being migrated keeps them for the upgrade chain to read.
// Called by owner startup or explicit cutover, never ordinary CLI opening. One writer
// transaction prevents a half-applied cleanup from leaving ambiguous schema state.
// Store sets busy_timeout before this runs, so the loser waits for the other connection
// instead of failing its own start with SQLITE_BUSY.
export function dropLegacyAgentTables(db: DatabaseSync): void {
  if (!agentsCutoverDone(db)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DROP TABLE IF EXISTS seat_roles; DROP TABLE IF EXISTS seat_models;');
    if (table(db, 'team_policy')) {
      const present = columns(db, 'team_policy');
      for (const column of ['fallback', 'fallbackOwned', 'migrated']) if (present.has(column)) db.exec(`ALTER TABLE team_policy DROP COLUMN ${column}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Columns whose behavior is gone: the three-way cost/quality preference and the model
// strength it ranked by. Only the daemon owner drops them at startup; idempotent, and
// every other column's data stays as it was.
function dropRetiredColumns(db: DatabaseSync): void {
  if (table(db, 'team_policy') && columns(db, 'team_policy').has('preference')) db.exec('ALTER TABLE team_policy DROP COLUMN preference');
  if (table(db, 'task_order_runs') && columns(db, 'task_order_runs').has('strength')) db.exec('ALTER TABLE task_order_runs DROP COLUMN strength');
}

export function ensureAgents(db: DatabaseSync, owner = false): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_choice (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS seat_alias (name TEXT NOT NULL, use TEXT NOT NULL, pick TEXT NOT NULL,
      ceiling TEXT, PRIMARY KEY(name,use));
    CREATE TABLE IF NOT EXISTS migration_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  if (!db.prepare('PRAGMA table_info(agent_tasks)').all().some(row => row.name === 'lead')) db.exec('ALTER TABLE agent_tasks ADD COLUMN lead TEXT');
  if (owner) { dropRetiredColumns(db); dropLegacyAgentTables(db); }
}
