import type { DatabaseSync } from 'node:sqlite';

export type AutopilotDispatch = {
  id: number; taskId: number; round: number; orderId: number; version: number; at: number; review: number;
  seat: string; seats: string; vendors: string; cwd: string; artifact: string | null;
};

const exists = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

export function saveAutopilotDispatch(db: DatabaseSync, call: string, entry: Omit<AutopilotDispatch, 'id'>): void {
  db.exec(`CREATE TABLE IF NOT EXISTS autopilot_dispatches (
    id INTEGER PRIMARY KEY, call TEXT UNIQUE NOT NULL, taskId INTEGER NOT NULL, round INTEGER NOT NULL, orderId INTEGER NOT NULL,
    version INTEGER NOT NULL, at INTEGER NOT NULL, review INTEGER NOT NULL, seat TEXT NOT NULL,
    seats TEXT NOT NULL, vendors TEXT NOT NULL, cwd TEXT NOT NULL, artifact TEXT)`);
  db.prepare(`INSERT OR IGNORE INTO autopilot_dispatches
    (call,taskId,round,orderId,version,at,review,seat,seats,vendors,cwd,artifact) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(call, entry.taskId, entry.round, entry.orderId, entry.version, entry.at, entry.review,
      entry.seat, entry.seats, entry.vendors, entry.cwd, entry.artifact);
}

export function autopilotDispatches(db: DatabaseSync, taskId: number, round: number, since: number): AutopilotDispatch[] {
  return Number.isFinite(since) && exists(db, 'autopilot_dispatches')
    ? db.prepare('SELECT * FROM autopilot_dispatches WHERE taskId=? AND round=? AND at>=? ORDER BY at,id').all(taskId, round, since) as AutopilotDispatch[] : [];
}

export type ReviewSnapshot = {
  run: string; startedAt: number; at: number; promptDigest: string; seat: string; actual: string;
  model: string; declared: string | null; ro: boolean; rc: number | null; kind: string; workdir: string | null;
};

export function reviewDispatchForCall(db: DatabaseSync, call: string): AutopilotDispatch | undefined {
  if (!exists(db, 'autopilot_dispatches')) return;
  return db.prepare('SELECT * FROM autopilot_dispatches WHERE call=? AND review=1 AND orderId>0').get(call) as AutopilotDispatch | undefined;
}

export function reviewPosttoolSeen(db: DatabaseSync, dispatchId: number): boolean {
  return exists(db, 'autopilot_review_snapshots')
    && !!db.prepare('SELECT 1 FROM autopilot_review_snapshots WHERE dispatchId=?').get(dispatchId);
}

type ReviewCaptureState = 'hook' | 'scan' | 'expired';
export type ReviewCapture = AutopilotDispatch & { state: ReviewCaptureState; tokenHash: string | null };

function reviewCaptureTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS autopilot_pending_reviews (
    dispatchId INTEGER PRIMARY KEY, state TEXT NOT NULL DEFAULT 'scan')`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('autopilot_pending_reviews') WHERE name='state'").get()) {
    db.exec("ALTER TABLE autopilot_pending_reviews ADD COLUMN state TEXT NOT NULL DEFAULT 'scan'");
  }
}

export function queueReviewCapture(db: DatabaseSync, dispatchId: number, state: 'hook' | 'scan'): void {
  reviewCaptureTable(db);
  db.prepare('INSERT OR IGNORE INTO autopilot_pending_reviews (dispatchId,state) VALUES (?,?)').run(dispatchId, state);
}

export function setReviewCaptureState(db: DatabaseSync, dispatchId: number, state: 'scan' | 'expired'): void {
  db.prepare("UPDATE autopilot_pending_reviews SET state=? WHERE dispatchId=? AND state<>'expired'").run(state, dispatchId);
}

export function pendingReviewCaptures(db: DatabaseSync, includeExpired = false): ReviewCapture[] {
  if (!exists(db, 'autopilot_pending_reviews')) return [];
  reviewCaptureTable(db);
  return db.prepare(`SELECT d.*, p.state, s.tokenHash FROM autopilot_pending_reviews p
    JOIN autopilot_dispatches d ON d.id=p.dispatchId
    LEFT JOIN agent_sessions s ON s.id=json_extract(d.call, '$[0]') AND s.status<>'ended' AND s.kind IN ('claude','codex')
    WHERE ? OR p.state<>'expired'`).all(Number(includeExpired)) as ReviewCapture[];
}

export function reviewCaptureState(db: DatabaseSync, dispatchId: number): ReviewCaptureState | undefined {
  if (!exists(db, 'autopilot_pending_reviews')) return;
  reviewCaptureTable(db);
  return db.prepare('SELECT state FROM autopilot_pending_reviews WHERE dispatchId=?').get(dispatchId)?.state as ReviewCaptureState | undefined;
}

export function finishReviewCapture(db: DatabaseSync, dispatch: AutopilotDispatch, snapshot?: ReviewSnapshot): void {
  saveReviewSnapshot(db, dispatch.id, dispatch.orderId, snapshot);
  db.prepare('DELETE FROM autopilot_pending_reviews WHERE dispatchId=?').run(dispatch.id);
}

export function saveReviewSnapshot(db: DatabaseSync, dispatchId: number, orderId: number, snapshot?: ReviewSnapshot): void {
  db.exec(`CREATE TABLE IF NOT EXISTS autopilot_review_snapshots (
    dispatchId INTEGER PRIMARY KEY, orderId INTEGER NOT NULL, run TEXT UNIQUE, facts TEXT)`);
  db.prepare('INSERT OR IGNORE INTO autopilot_review_snapshots VALUES (?,?,?,?)')
    .run(dispatchId, orderId, snapshot?.run ?? null, snapshot ? JSON.stringify(snapshot) : null);
  // A run already claimed by another dispatch still consumes this completion.
  db.prepare('INSERT OR IGNORE INTO autopilot_review_snapshots (dispatchId,orderId) VALUES (?,?)').run(dispatchId, orderId);
}

export function reviewSnapshot(db: DatabaseSync, orderId: number, run: string): (ReviewSnapshot & { dispatchId: number }) | undefined {
  if (!exists(db, 'autopilot_review_snapshots')) return;
  const row = db.prepare('SELECT dispatchId,facts FROM autopilot_review_snapshots WHERE orderId=? AND run=?').get(orderId, run);
  if (typeof row?.facts === 'string') return { ...JSON.parse(row.facts), dispatchId: row.dispatchId };
}

export function saveReviewBinding(db: DatabaseSync, dispatchId: number, orderId: number, run: string, startedAt: number): void {
  db.exec(`CREATE TABLE IF NOT EXISTS autopilot_review_runs (
    dispatchId INTEGER PRIMARY KEY, orderId INTEGER NOT NULL, run TEXT UNIQUE NOT NULL, startedAt INTEGER NOT NULL)`);
  db.prepare('INSERT OR IGNORE INTO autopilot_review_runs VALUES (?,?,?,?)').run(dispatchId, orderId, run, startedAt);
  const binding = reviewBinding(db, orderId, run);
  if (binding?.dispatchId !== dispatchId || binding.startedAt !== startedAt) throw new Error('review-unverified');
}

export function reviewBinding(db: DatabaseSync, orderId: number, run: string) {
  const snapshot = reviewSnapshot(db, orderId, run);
  if (!snapshot || !exists(db, 'autopilot_review_runs')) return;
  const binding = db.prepare('SELECT dispatchId,startedAt FROM autopilot_review_runs WHERE orderId=? AND run=?').get(orderId, run);
  if (binding?.dispatchId === snapshot.dispatchId && binding.startedAt === snapshot.startedAt) return snapshot;
}

export function noteReviewRejection(db: DatabaseSync, orderId: number, at: number): void {
  db.exec('CREATE TABLE IF NOT EXISTS autopilot_review_rejections (orderId INTEGER PRIMARY KEY, at INTEGER NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO autopilot_review_rejections VALUES (?,?)').run(orderId, at);
}

export function reviewRejected(db: DatabaseSync, orderId: number, since: number): boolean {
  return Number.isFinite(since) && exists(db, 'autopilot_review_rejections')
    && !!db.prepare('SELECT 1 FROM autopilot_review_rejections WHERE orderId=? AND at>=?').get(orderId, since);
}

export function autopilotRoundStart(db: DatabaseSync, taskId: number, round: number): number {
  const request = db.prepare('SELECT createdAt,batchId FROM agent_requests WHERE rowid=?').get(round);
  const first = typeof request?.batchId === 'string' ? db.prepare(`SELECT MIN(createdAt) AS at FROM agent_requests
    WHERE logical=? AND batchId=? AND rowid<=?`).get(`task:${taskId}`, request.batchId, round)?.at : undefined;
  return Number(first ?? request?.createdAt ?? Infinity);
}
