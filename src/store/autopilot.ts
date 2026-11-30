import type { DatabaseSync } from 'node:sqlite';
import { redact } from '../security/redact.ts';
import type { Verdict } from '../agent/autopilot-accept.ts';
import type { GrantKind } from '../agent/autopilot-policy.ts';

export type AutopilotActor = 'owner' | 'task';
export type AutopilotEvent = { taskId: number; at: number; enabled: boolean; by: AutopilotActor };
export type GrantRow = {
  id: number;
  taskId: number;
  at: number;
  kind: GrantKind;
  rule: string;
  summary: string;
  callId: string;
};

const existence = new WeakMap<DatabaseSync, ReturnType<DatabaseSync['prepare']>>();
function hasTables(db: DatabaseSync): boolean {
  let query = existence.get(db);
  if (!query) {
    query = db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_autopilot' AND type='table'");
    existence.set(db, query);
  }
  return !!query.get();
}

const initialized = new WeakSet<DatabaseSync>();
function tables(db: DatabaseSync): void {
  // Task creation can roll back its transaction, including DDL.
  if (initialized.has(db) && hasTables(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS task_autopilot (taskId INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, changedAt INTEGER NOT NULL, by TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_autopilot_events (id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL, at INTEGER NOT NULL, enabled INTEGER NOT NULL, by TEXT NOT NULL, reason TEXT);
    CREATE TABLE IF NOT EXISTS autopilot_grants (id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, rule TEXT NOT NULL, summary TEXT NOT NULL, callId TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS autopilot_verdicts (taskId INTEGER NOT NULL, round INTEGER NOT NULL, at INTEGER NOT NULL, passed INTEGER NOT NULL, missing TEXT NOT NULL, evidence TEXT, final INTEGER NOT NULL, PRIMARY KEY(taskId,round));
    CREATE TABLE IF NOT EXISTS autopilot_writes (taskId INTEGER NOT NULL, round INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(taskId,round));
    CREATE TABLE IF NOT EXISTS autopilot_drops (taskId INTEGER NOT NULL, planAt INTEGER NOT NULL, step INTEGER NOT NULL, PRIMARY KEY(taskId,planAt,step));
    CREATE TABLE IF NOT EXISTS autopilot_reports (date TEXT PRIMARY KEY, cutoff INTEGER NOT NULL, report TEXT NOT NULL)`);
  initialized.add(db);
}

export function setAutopilot(db: DatabaseSync, taskId: number, on: boolean, by: AutopilotActor, at: number, reason?: string): void {
  if (on && by !== 'owner') throw new Error('autopilot-owner');
  tables(db);
  db.exec('SAVEPOINT autopilot_switch');
  try {
    const result = db.prepare(`INSERT INTO task_autopilot VALUES (?,?,?,?)
      ON CONFLICT(taskId) DO UPDATE SET enabled=excluded.enabled, changedAt=excluded.changedAt, by=excluded.by
      WHERE task_autopilot.enabled<>excluded.enabled`).run(taskId, Number(on), at, by);
    if (result.changes) db.prepare('INSERT INTO task_autopilot_events(taskId,at,enabled,by,reason) VALUES (?,?,?,?,?)')
      .run(taskId, at, Number(on), by, reason ? redact(reason).slice(0, 1000) : null);
    db.exec('RELEASE autopilot_switch');
  } catch (error) {
    db.exec('ROLLBACK TO autopilot_switch; RELEASE autopilot_switch');
    throw error;
  }
}

export function autopilotOn(db: DatabaseSync, taskId: number): boolean {
  if (!hasTables(db)) return false;
  return db.prepare('SELECT enabled FROM task_autopilot WHERE taskId=?').get(taskId)?.enabled === 1;
}

export function autopilotEvents(db: DatabaseSync, taskId: number): AutopilotEvent[] {
  if (!hasTables(db)) return [];
  const rows = db.prepare('SELECT taskId,at,enabled,by,reason FROM task_autopilot_events WHERE taskId=? ORDER BY id').all(taskId) as unknown as AutopilotEvent[];
  return rows.map(row => ({ ...row, enabled: Boolean(row.enabled) }));
}

export function recordGrant(db: DatabaseSync, grant: Omit<GrantRow, 'id'>): void {
  tables(db);
  db.prepare('INSERT INTO autopilot_grants(taskId,at,kind,rule,summary,callId) VALUES (?,?,?,?,?,?) ON CONFLICT(callId) DO NOTHING')
    .run(grant.taskId, grant.at, grant.kind, grant.rule, redact(grant.summary), grant.callId);
}

export function autopilotGrants(db: DatabaseSync, taskId: number): GrantRow[] {
  if (!hasTables(db)) return [];
  return db.prepare('SELECT * FROM autopilot_grants WHERE taskId=? ORDER BY id DESC').all(taskId) as GrantRow[];
}

export function saveVerdict(db: DatabaseSync, taskId: number, round: number, at: number, verdict: Verdict, evidence?: string, final = true): void {
  tables(db);
  db.prepare(`INSERT INTO autopilot_verdicts VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(taskId,round) DO UPDATE SET at=excluded.at, passed=excluded.passed, missing=excluded.missing, evidence=excluded.evidence, final=excluded.final`)
    .run(taskId, round, at, Number(verdict.passed), JSON.stringify(verdict.passed ? [] : verdict.missing), evidence ?? null, Number(final));
}

export type VerdictRow = { taskId: number; round: number; at: number; passed: number; missing: string; evidence: string | null };
export function currentAutopilotVerdict(db: DatabaseSync, taskId: number): VerdictRow | undefined {
  if (!hasTables(db)) return undefined;
  return db.prepare(`SELECT * FROM autopilot_verdicts v WHERE taskId=? AND NOT EXISTS (
    SELECT 1 FROM agent_requests r WHERE r.logical='task:'||v.taskId AND r.rowid>v.round AND r.status!='withdrawn')
    ORDER BY round DESC LIMIT 1`).get(taskId) as VerdictRow | undefined;
}

export function grantsBetween(db: DatabaseSync, from: number, to: number): GrantRow[] {
  if (!hasTables(db)) return [];
  return db.prepare('SELECT * FROM autopilot_grants WHERE at>? AND at<=? ORDER BY id').all(from, to) as GrantRow[];
}

export function verdictsBetween(db: DatabaseSync, from: number, to: number): VerdictRow[] {
  if (!hasTables(db)) return [];
  return db.prepare('SELECT * FROM autopilot_verdicts WHERE final=1 AND at>? AND at<=? ORDER BY at,round').all(from, to) as VerdictRow[];
}

export function priorReportCutoff(db: DatabaseSync, date: string): number | undefined {
  if (!hasTables(db)) return undefined;
  const row = db.prepare('SELECT cutoff FROM autopilot_reports WHERE date<? ORDER BY date DESC LIMIT 1').get(date);
  return row ? Number(row.cutoff) : undefined;
}

export function claimReport(db: DatabaseSync, date: string, cutoff: number, report: unknown): boolean {
  tables(db);
  return db.prepare('INSERT OR IGNORE INTO autopilot_reports VALUES (?,?,?)').run(date, cutoff, JSON.stringify(report)).changes === 1;
}

export function storedReport(db: DatabaseSync, date?: string): unknown {
  if (!hasTables(db)) return undefined;
  const row = date ? db.prepare('SELECT report FROM autopilot_reports WHERE date=?').get(date)
    : db.prepare('SELECT report FROM autopilot_reports ORDER BY date DESC LIMIT 1').get();
  return row ? JSON.parse(String(row.report)) : undefined;
}

export function noteAutopilotWrite(db: DatabaseSync, taskId: number, round: number, at: number): void {
  tables(db);
  db.prepare(`INSERT INTO autopilot_writes VALUES (?,?,?)
    ON CONFLICT(taskId,round) DO UPDATE SET at=MAX(at,excluded.at)`).run(taskId, round, at);
}

export function lastAutopilotWrite(db: DatabaseSync, taskId: number, round: number): number {
  if (!hasTables(db)) return 0;
  return Number(db.prepare('SELECT at FROM autopilot_writes WHERE taskId=? AND round=?').get(taskId, round)?.at ?? 0);
}

export function approveAutopilotDrops(db: DatabaseSync, taskId: number, planAt: number, steps: readonly number[]): void {
  tables(db);
  const insert = db.prepare('INSERT OR IGNORE INTO autopilot_drops VALUES (?,?,?)');
  for (const step of steps) insert.run(taskId, planAt, step);
}

export function approvedAutopilotDrops(db: DatabaseSync, taskId: number, planAt: number): Set<number> {
  if (!hasTables(db)) return new Set();
  return new Set(db.prepare('SELECT step FROM autopilot_drops WHERE taskId=? AND planAt=?').all(taskId, planAt).map(row => Number(row.step)));
}
