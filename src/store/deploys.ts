import type { DatabaseSync } from 'node:sqlite';

export type DeployStatus = 'queued' | 'checking' | 'running' | 'done' | 'partial' | 'failed' | 'rolledback' | 'refused';
export type DeployOptions = { heya: 'auto' | 'always' | 'skip'; ios: 'auto' | 'always' | 'skip'; now: boolean; rollback?: boolean; allowSchema?: boolean; migrate?: string };
export type DeployRow = {
  id: number; origin: string; ref: string; target: string | null; subject: string | null;
  options: string; status: DeployStatus; startedAt: number | null; finishedAt: number | null;
  summary: string | null; error: string | null;
};
export type HostRow = { host: string; prevCommit: string; npmCi?: number; restartRequestId?: number; dueAt?: number;
  target?: string; release?: string | null; releaseDigest?: string | null; healed?: string | null; adopted?: number; daemonStartedAt?: string | null; daemonCommit?: string | null; status: string };
export type AppRow = { kind: 'heya' | 'ios'; host: string; device: string; commit: string | null; status: string; at: number; detail?: string };

export function ensureDeploys(db: DatabaseSync) {
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS deploys (id INTEGER PRIMARY KEY AUTOINCREMENT, requestedAt INTEGER NOT NULL, requestedBy TEXT,
      origin TEXT NOT NULL, ref TEXT NOT NULL, target TEXT, subject TEXT, options TEXT NOT NULL, status TEXT NOT NULL,
      startedAt INTEGER, finishedAt INTEGER, error TEXT, summary TEXT);
    CREATE TABLE IF NOT EXISTS deploy_steps (deployId INTEGER, seq INTEGER, host TEXT, step TEXT,
      startedAt INTEGER, finishedAt INTEGER, ok INTEGER, detail TEXT, PRIMARY KEY(deployId, seq));
    CREATE TABLE IF NOT EXISTS deploy_hosts (deployId INTEGER, host TEXT, prevCommit TEXT, npmCi INTEGER,
      restartRequestId INTEGER, dueAt INTEGER, daemonStartedAt TEXT, daemonCommit TEXT, status TEXT, PRIMARY KEY(deployId, host));
    CREATE TABLE IF NOT EXISTS deploy_apps (deployId INTEGER, kind TEXT, host TEXT, device TEXT,
      "commit" TEXT, status TEXT, at INTEGER, detail TEXT, PRIMARY KEY(deployId, kind, host, device));
    CREATE TABLE IF NOT EXISTS deploy_checks ("commit" TEXT NOT NULL, gates TEXT NOT NULL, node TEXT NOT NULL,
      ok INTEGER NOT NULL, startedAt INTEGER, finishedAt INTEGER, log TEXT, PRIMARY KEY("commit", gates));
    CREATE UNIQUE INDEX IF NOT EXISTS deploy_active ON deploys ((1)) WHERE status IN ('checking','running');`);
  // Release facts live in their own table: a rolled-back pre-release orchestrator still inserts nine positional
  // values into deploy_hosts, so that table's shape must never change.
  db.exec(`CREATE TABLE IF NOT EXISTS deploy_releases (deployId INTEGER, host TEXT, release TEXT, releaseDigest TEXT,
    healed TEXT, adopted INTEGER, PRIMARY KEY(deployId, host))`);
}

export function addDeploy(db: DatabaseSync, origin: string, ref: string, options: DeployOptions, requestedBy = '终端') {
  return Number(db.prepare("INSERT INTO deploys(requestedAt,requestedBy,origin,ref,options,status) VALUES(?,?,?,?,?,'queued')")
    .run(Date.now(), requestedBy, origin, ref, JSON.stringify(options)).lastInsertRowid);
}

export function setStep(db: DatabaseSync, id: number, seq: number, host: string, step: string, started: number, finished?: number, ok?: boolean, detail?: string) {
  db.prepare('INSERT OR REPLACE INTO deploy_steps VALUES(?,?,?,?,?,?,?,?)').run(id, seq, host, step, started, finished ?? null, ok === undefined ? null : Number(ok), detail ?? null);
}

export function setHost(db: DatabaseSync, id: number, row: HostRow) {
  db.prepare('INSERT OR REPLACE INTO deploy_hosts VALUES(?,?,?,?,?,?,?,?,?)').run(id, row.host, row.prevCommit, row.npmCi ?? null,
    row.restartRequestId ?? null, row.dueAt ?? null, row.daemonStartedAt ?? null, row.daemonCommit ?? null, row.status);
  if (row.release != null || row.releaseDigest != null || row.healed != null || row.adopted != null) {
    db.prepare('INSERT OR REPLACE INTO deploy_releases VALUES(?,?,?,?,?,?)').run(id, row.host, row.release ?? null,
      row.releaseDigest ?? null, row.healed ?? null, row.adopted ?? null);
  } else db.prepare('DELETE FROM deploy_releases WHERE deployId=? AND host=?').run(id, row.host);
}

export function setApp(db: DatabaseSync, id: number, row: AppRow) {
  db.prepare('INSERT OR REPLACE INTO deploy_apps VALUES(?,?,?,?,?,?,?,?)').run(id, row.kind, row.host, row.device, row.commit, row.status, row.at, row.detail ?? null);
}

export function deploy(db: DatabaseSync, id?: number) {
  const row = (id === undefined ? db.prepare('SELECT * FROM deploys ORDER BY id DESC LIMIT 1').get()
    : db.prepare('SELECT * FROM deploys WHERE id=?').get(id)) as DeployRow | undefined;
  if (!row) return undefined;
  return { ...row,
    steps: db.prepare('SELECT * FROM deploy_steps WHERE deployId=? ORDER BY seq').all(row.id),
    hosts: db.prepare(`SELECT h.*, r.release, r.releaseDigest, r.healed, r.adopted FROM deploy_hosts h
      LEFT JOIN deploy_releases r ON r.deployId=h.deployId AND r.host=h.host WHERE h.deployId=? ORDER BY h.host`).all(row.id) as unknown as HostRow[],
    apps: db.prepare('SELECT * FROM deploy_apps WHERE deployId=? ORDER BY kind,host,device').all(row.id) as unknown as AppRow[] };
}

export function lastGood(db: DatabaseSync, host: string) {
  return db.prepare(`SELECT h.daemonCommit, h.prevCommit, r.releaseDigest, CASE WHEN d.status='rolledback' OR h.status='healed' THEN h.prevCommit ELSE d.target END AS target, h.status
    FROM deploy_hosts h JOIN deploys d ON d.id=h.deployId LEFT JOIN deploy_releases r ON r.deployId=h.deployId AND r.host=h.host
    WHERE h.host=? AND ((d.status IN ('done','partial','rolledback') AND h.status IN ('done','rolledback'))
    OR (d.status IN ('partial','rolledback') AND h.status='pending') OR h.status='healed') ORDER BY d.id DESC LIMIT 1`).get(host) as
    (Pick<HostRow, 'prevCommit' | 'status' | 'releaseDigest'> & { daemonCommit: string; target: string }) | undefined;
}

export function previousTarget(db: DatabaseSync) {
  return db.prepare(`SELECT min(h.prevCommit) AS commitSha FROM deploy_hosts h JOIN deploys d ON d.id=h.deployId
    WHERE d.status IN ('done','partial') GROUP BY d.id
    HAVING count(*)=2 AND sum(h.status IN ('done','pending'))=2 AND count(DISTINCT h.prevCommit)=1
      AND min(h.prevCommit) <> d.target ORDER BY d.id DESC LIMIT 1`).get()?.commitSha as string | undefined;
}

export function pruneDeploys(db: DatabaseSync, now: number) {
  const cutoff = now - 90 * 86400_000;
  const old = db.prepare(`SELECT id FROM deploys WHERE finishedAt<? AND id NOT IN (
    SELECT max(h.deployId) FROM deploy_hosts h JOIN deploys d ON h.deployId=d.id
    WHERE d.status IN ('done','partial','rolledback') AND h.status IN ('done','pending','rolledback') GROUP BY h.host)`).all(cutoff);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { id } of old) for (const table of ['deploy_steps', 'deploy_hosts', 'deploy_releases', 'deploy_apps', 'deploys']) {
      db.prepare(`DELETE FROM ${table} WHERE ${table === 'deploys' ? 'id' : 'deployId'}=?`).run(id);
    }
    db.prepare('DELETE FROM deploy_checks WHERE finishedAt<?').run(cutoff);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return old.map(row => Number(row.id));
}
