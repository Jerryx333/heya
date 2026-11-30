import { safeguardedLogical } from './task-safeguards.ts';
import type { AgentRequest, AgentSession, Store } from './index.ts';

// Execution retries retain the requests (and their authorization), but never resend their text.
export const CONTINUE_PROMPT = '[heya 设置] 上一条回复因网络或服务端中断，没收完整。断前做完的步骤都在当前会话里，请从断处接着做，不要重做已完成的操作。';
export function ensureContinues(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS agent_continues (
    root TEXT PRIMARY KEY, sessionRow INTEGER NOT NULL, attempts INTEGER NOT NULL, dueAt INTEGER NOT NULL, createdAt INTEGER NOT NULL, sessionId TEXT);
    CREATE TABLE IF NOT EXISTS agent_continue_members (requestId TEXT PRIMARY KEY, root TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_continue_ends (sessionRow INTEGER NOT NULL, promptId TEXT NOT NULL,
      PRIMARY KEY(sessionRow,promptId));
    CREATE TABLE IF NOT EXISTS agent_continue_sent (root TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_continue_cancelled (root TEXT PRIMARY KEY, at INTEGER NOT NULL);`);
  if (!store.db.prepare('PRAGMA table_info(agent_continues)').all().some(row => row.name === 'sessionId')) store.db.exec('ALTER TABLE agent_continues ADD COLUMN sessionId TEXT');
  // Keep sent notes and end tombstones for history/replay, but retire execution membership
  // at terminal transitions, including SQL paths used by computer handoffs.
  // Delivery uncertainty may still recover through its marker, so retain its retry budget.
  store.db.exec(`DROP TRIGGER IF EXISTS agent_continue_settled;
    CREATE TRIGGER agent_continue_settled AFTER UPDATE OF status ON agent_requests
    WHEN NEW.status NOT IN ('queued','sending','sent') AND NOT (NEW.status='uncertain' AND COALESCE(NEW.uncertainReason,'')='delivery') BEGIN
      DELETE FROM agent_continue_members WHERE requestId=NEW.requestId;
      DELETE FROM agent_continues WHERE root NOT IN (SELECT root FROM agent_continue_members);
    END;
    DELETE FROM agent_continue_members WHERE requestId NOT IN (SELECT requestId FROM agent_requests WHERE status IN ('queued','sending','sent') OR (status='uncertain' AND uncertainReason='delivery'));
    DELETE FROM agent_continues WHERE root NOT IN (SELECT root FROM agent_continue_members);`);
}
export type Continuation = { root: string; sessionRow: number; attempts: number; dueAt: number; createdAt: number; sessionId: string | null };
export function continuation(store: Store, batch: readonly Pick<AgentRequest, 'requestId'>[]): Continuation | undefined {
  for (const request of batch) {
    const row = store.prepare(`SELECT c.* FROM agent_continues c JOIN agent_continue_members m ON m.root=c.root WHERE m.requestId=?`).get(request.requestId);
    if (row) return row as Continuation;
  }
  return undefined;
}
export function continuedEnd(store: Store, sessionRow: number, promptId: string): boolean {
  return !!promptId && store.prepare('SELECT 1 FROM agent_continue_ends WHERE sessionRow=? AND promptId=?').get(sessionRow, promptId) !== undefined;
}
// Called inside ingest's transaction: the receipt, count and queue move commit together.
export function queueContinuation(store: Store, session: AgentSession, batch: AgentRequest[], promptId: string, source: string, now: number, sessionId: string): boolean {
  if (safeguardedLogical(store.db, session.logical)) return false;
  const previous = continuation(store, batch);
  if ((previous?.attempts ?? 0) >= 2) return false;
  const root = previous?.root ?? batch[0]!.requestId, attempts = (previous?.attempts ?? 0) + 1;
  store.prepare(`INSERT INTO agent_continues(root,sessionRow,attempts,dueAt,createdAt,sessionId) VALUES (?,?,?,?,?,?)
    ON CONFLICT(root) DO UPDATE SET attempts=excluded.attempts,dueAt=excluded.dueAt`).run(root, session.id, attempts, now + 30_000 * 2 ** (attempts - 1), now, sessionId);
  for (const request of batch) store.prepare('INSERT OR IGNORE INTO agent_continue_members VALUES (?,?)').run(request.requestId, root);
  store.prepare('INSERT OR IGNORE INTO agent_continue_ends VALUES (?,?)').run(session.id, promptId);
  store.requeueAgentRequests(batch.map(r => r.requestId), now);
  store.prepare('INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
  return true;
}
export function continuationMembers(store: Store, batch: AgentRequest[], root: string): AgentRequest[] {
  return batch.filter(r => store.prepare('SELECT 1 FROM agent_continue_members WHERE root=? AND requestId=?').get(root, r.requestId) !== undefined);
}

// A page says continued only after the continuation's own submission is confirmed.
export function noteContinuationSent(store: Store, batch: AgentRequest[], now: number): void {
  const retry = continuation(store, batch);
  if (retry) store.prepare('INSERT OR IGNORE INTO agent_continue_sent VALUES (?,?)').run(retry.root, now);
}
