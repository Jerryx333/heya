import { finishWatchRuns } from './schedule-watch.ts';
import type { DatabaseSync } from 'node:sqlite';
import { finishHandoffs } from './handoff-results.ts';
import type { OutboundAction, OutboundFile, OutboundMessage } from '../channels/types.ts';
import { chunkLimit, channelOf } from '../channels/outlet.ts';
import { redact, redactValue } from '../security/redact.ts';
import { split } from '../outbox/split.ts';
import type { OutboundType, Store } from './index.ts';

// The outbox (docs/design/core.md「出站（outbox）」): replies written before they are sent, their
// edits (outbox_edits), and the settled sources, as Store's methods of the same names.
export type Counts = Record<'pending' | 'sent' | 'unknown' | 'failed', number>;
export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'unknown' | 'failed' | 'dropped';
export type OutboxRow = OutboundMessage & { id: number; attempts: number; nextRetry: number; status: string; lastError: string | null };
// An edit of a sent (or still unsent) Discord message: a decided approval or
// question shown as what was asked plus the result, without buttons. Edits
// live in their own table, outbox_edits, so that code that predates them never
// sees one (see the table).
export type OutboxEditStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'dropped';
export type OutboxEdit = { id: number; targetId: number; to: string; content: string; status: OutboxEditStatus; attempts: number; nextRetry: number; lastError: string | null };
// What an edit needs to know of the outbox row it edits.
export type EditTarget = { id: number; status: OutboxStatus; platformId: string | null };
export function counts(db: DatabaseSync): Counts {
  const result: Counts = { pending: 0, sent: 0, unknown: 0, failed: 0 };
  for (const row of db.prepare('SELECT status, count(*) AS n FROM outbox GROUP BY status').all()) {
    if (row.status === 'sending') result.pending += Number(row.n);
    else if (Object.hasOwn(result, String(row.status))) result[row.status as keyof Counts] += Number(row.n);
  }
  // An edit that failed for good counts with the outbox's failures. A database
  // from before edits (status reads it as it is) has no table for them.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='outbox_edits'").get())
    result.failed += Number(db.prepare("SELECT count(*) AS n FROM outbox_edits WHERE status='failed'").get()!.n);
  return result;
}
// companion_requests is kept from the removed phone entry: its replies stay settled.
export function hasReply(store: Store, source: string): boolean {
  return store.prepare('SELECT 1 FROM companion_requests WHERE source=?').get(source) !== undefined
    || store.prepare('SELECT 1 FROM outbox WHERE sourceReplyId=? LIMIT 1').get(source) !== undefined
    || store.prepare('SELECT 1 FROM reply_tombstones WHERE sourceReplyId=?').get(source) !== undefined;
}
export function enqueue(store: Store, source: string, msg: OutboundMessage, fields?: Record<string, unknown>) {
  if (store.hasReply(source)) return;
  store.transaction(() => { if (!store.hasReply(source)) store.writeOutbox(source, msg, Date.now(), undefined, fields); });
}
// For a caller that opened the transaction directly on db (agent ingest).
export function enqueueNotice(store: Store, source: string, msg: OutboundMessage, now: number, fields?: Record<string, unknown>): void {
  if (!store.hasReply(source)) store.writeOutbox(source, msg, now, 'notice', fields);
}
// Ingest validates Stop ownership before passing request IDs.
// A savepoint lets it include session validation/backfill in the same transaction.
// Turns that end without a reply (StopFailure, idle without Stop) close the batch as uncertain.
// `about` marks a reply to task reports only: its event names the tasks (the
// App shows it in them), and a Discord outlet gets `delivered` in its place;
// or a reply to scheduled jobs only, which the App folds when long.
export function enqueueAgentReply(store: Store, source: string, msg: OutboundMessage, requestIds: string[], now = Date.now(),
  status: 'answered' | 'uncertain' = 'answered', about?: { tasks?: number[]; delivered?: string; scheduled?: true },
  reason: import('./agent-requests.ts').AgentUncertainReason = 'other'): boolean {
  store.db.exec('SAVEPOINT agent_reply');
  try {
    if (store.hasReply(source)) { store.db.exec('RELEASE agent_reply'); return false; }
    let startedAt = Infinity;
    for (const id of requestIds) {
      const request = store.agentRequest(id);
      if (!request || !['sending', 'sent'].includes(request.status)) throw new Error('Invalid agent reply request state');
      startedAt = Math.min(startedAt, request.updatedAt);
    }
    finishWatchRuns(store, requestIds, source, msg.content, now);
    // How long the turn took, from when the batch went in as the progress
    // line counts it: the App shows it over the reply.
    const took = status === 'answered' && Number.isFinite(startedAt) && now > startedAt ? { took: now - startedAt } : {};
    // A turn that ended without a reply closes with heya's own notice.
    store.writeOutbox(source, msg, now, status === 'answered' ? 'reply' : 'notice',
      { ...(about?.tasks?.length ? { tasks: about.tasks } : about?.scheduled ? { scheduled: true } : {}), ...took },
      channelOf(msg.to) === 'discord' ? about?.delivered : undefined);
    const update = store.prepare(`UPDATE agent_requests SET status=?,updatedAt=?,
      uncertainReason=CASE WHEN ?='uncertain' THEN ? ELSE NULL END, uncertainSource=CASE WHEN ?='uncertain' THEN ? ELSE NULL END WHERE requestId=?`);
    for (const id of requestIds) update.run(status, now, status, reason, status, source, id);
    finishHandoffs(store, requestIds, msg.content, now, status === 'uncertain' ? '主聊天未完成这次交接' : undefined);
    store.db.exec('RELEASE agent_reply');
    return true;
  } catch (error) { store.db.exec('ROLLBACK TO agent_reply; RELEASE agent_reply'); throw error; }
}
// Every caller holds a transaction, so the outbox rows and the event commit together.
// `type` is what the caller says this message is; without it, buttons make a
// question, files an image, anything else a notice.
// `delivered` is what the outlet gets in place of the content; the event keeps the content.
export function writeOutbox(store: Store, source: string, msg: OutboundMessage, createdAt: number, type?: OutboundType, card?: Record<string, unknown>, delivered?: string): void {
  let parts: string[];
  let hint: string | null = null;
  const content = redact(msg.content);
  // Each outlet takes its own length: Discord 2000 characters, the App a whole message.
  try { parts = split(delivered === undefined ? content : redact(delivered), chunkLimit(msg.to)); }
  catch (error) {
    hint = `Outbox preparation failed: ${redact(error instanceof Error ? error.message : String(error))}`;
    parts = [];
  }
  if (hint === null) {
    const insert = store.prepare('INSERT OR IGNORE INTO outbox(sourceReplyId,toUser,content,replyTo,chunk,chunks,createdAt,actions,attachments) VALUES (?,?,?,?,?,?,?,?,?)');
    // Buttons and attachments ride on the last chunk, below the whole text.
    const actions = msg.actions?.length ? JSON.stringify(msg.actions) : null;
    const files = msg.files?.length ? JSON.stringify(msg.files) : null;
    parts.forEach((part, chunk) => insert.run(source, msg.to, part, msg.replyTo, chunk, parts.length, createdAt,
      chunk === parts.length - 1 ? actions : null, chunk === parts.length - 1 ? files : null));
    store.writeOutEvent(source, msg.to, content, type ?? (msg.actions?.length ? 'question' : msg.files?.length ? 'image' : 'notice'), createdAt, card, msg.replyTo);
  } else {
    store.prepare("INSERT OR IGNORE INTO outbox(sourceReplyId,toUser,content,replyTo,chunk,chunks,status,lastError,createdAt) VALUES (?,?,?,?,0,1,'failed',?,?)")
      .run(source, msg.to, content, msg.replyTo, hint, createdAt);
    // A separate source lets the notification pass the failed reply.
    store.prepare("INSERT OR IGNORE INTO outbox(sourceReplyId,toUser,content,replyTo,chunk,chunks,createdAt) VALUES (?,?,?,?,0,1,?)")
      .run(JSON.stringify(['outbox-content-error', source]), msg.to, '这条回复无法发送（内容格式异常），已记录', msg.replyTo, createdAt);
    store.metadata('lastError', hint);
  }
}
export function due(store: Store, now: number): OutboxRow[] {
  const rows = store.prepare(`SELECT id,toUser AS "to",content,replyTo,chunk,chunks,status,attempts,nextRetry,lastError,approvalId,actions,attachments FROM outbox a
    WHERE status='pending' AND nextRetry<=? AND NOT EXISTS
    (SELECT 1 FROM outbox b WHERE b.toUser=a.toUser AND b.id<a.id AND
      ((b.status IN ('pending','sending') AND NOT EXISTS
        (SELECT 1 FROM outbox c WHERE c.sourceReplyId=b.sourceReplyId AND c.id<b.id AND c.status IN ('unknown','failed'))) OR
       (b.sourceReplyId=a.sourceReplyId AND b.status IN ('unknown','failed')))) ORDER BY +id`).all(now) as (OutboxRow & { actions: string | null; attachments: string | null })[];
  return rows.map(({ actions, attachments, ...row }) => ({ ...row,
    ...(actions ? { actions: JSON.parse(actions) as OutboundAction[] } : {}),
    ...(attachments ? { files: JSON.parse(attachments) as OutboundFile[] } : {}) }));
}
export function recordPlatformId(store: Store, id: number, platformId: string): void {
  store.prepare('UPDATE outbox SET platformId=? WHERE id=?').run(platformId, id);
}
// Edits whose turn has come: each waits only for the edit before it of the
// same message to end (a message's edits go out in order, say 「✅ 已批准」
// and then 「批准了，但…没有执行」) and for its message not to be mid-send.
// Nothing else waits for an edit, nor an edit for anything else.
export function dueEdits(store: Store, now: number): OutboxEdit[] {
  return store.prepare(`SELECT id,targetId,toUser AS "to",content,status,attempts,nextRetry,lastError FROM outbox_edits e
    WHERE status='pending' AND nextRetry<=?
      AND NOT EXISTS (SELECT 1 FROM outbox_edits p WHERE p.targetId=e.targetId AND p.id<e.id AND p.status IN ('pending','sending'))
      AND NOT EXISTS (SELECT 1 FROM outbox t WHERE t.id=e.targetId AND t.status='sending')
    ORDER BY +id`).all(now).map(row => ({ ...row }) as OutboxEdit);
}
// Every edit, oldest first.
export function edits(store: Store): OutboxEdit[] {
  return store.prepare('SELECT id,targetId,toUser AS "to",content,status,attempts,nextRetry,lastError FROM outbox_edits ORDER BY id').all()
    .map(row => ({ ...row }) as OutboxEdit);
}
// The outbox row an edit changes, as it stands now.
export function editTarget(store: Store, id: number): EditTarget | undefined {
  const row = store.prepare('SELECT id,status,platformId FROM outbox WHERE id=?').get(id);
  return row && { ...row } as EditTarget;
}
// The message never went out: it goes out decided instead, without buttons
// (an approval's come with its approval ID, which a decided approval no longer
// needs on the row), and the edit is done. False when the message is no
// longer pending; the edit is then left for its next turn.
export function editPending(store: Store, editId: number, targetId: number, content: string): boolean {
  return store.transaction(() => {
    if (store.prepare("UPDATE outbox SET content=?,actions=NULL,approvalId=NULL WHERE id=? AND status='pending'").run(content, targetId).changes !== 1) return false;
    store.prepare("UPDATE outbox_edits SET status='sent' WHERE id=? AND status='pending'").run(editId);
    return true;
  });
}
// An edit with no message to change (failed, unknown, dropped, gone, or sent without an ID).
export function dropEdit(store: Store, id: number, reason: string): void {
  store.prepare("UPDATE outbox_edits SET status='dropped',lastError=? WHERE id=? AND status='pending'").run(reason, id);
}
export function beginEdit(store: Store, id: number): boolean {
  return store.prepare("UPDATE outbox_edits SET status='sending',attempts=attempts+1 WHERE id=? AND status='pending'").run(id).changes === 1;
}
export function finishEdit(store: Store, id: number, status: OutboxEditStatus, attempts: number, nextRetry = 0, lastError: string | null = null): void {
  store.prepare("UPDATE outbox_edits SET status=?,attempts=?,nextRetry=?,lastError=? WHERE id=? AND status='sending'")
    .run(status, attempts, nextRetry, lastError === null ? null : redact(lastError), id);
}
// A committed autocommit UPDATE must finish before invoking the transport.
export function beginSend(store: Store, id: number): boolean {
  return store.prepare("UPDATE outbox SET status='sending',attempts=attempts+1 WHERE id=? AND status='pending'").run(id).changes === 1;
}
export function recoverSending(store: Store) {
  store.prepare("UPDATE outbox SET status='unknown',nextRetry=0,lastError=? WHERE status='sending'")
    .run('Outbox delivery uncertain after restart; automatic retry disabled');
  // Editing a message twice shows the same, so an edit cut short is simply tried again.
  store.db.exec("UPDATE outbox_edits SET status='pending',nextRetry=0 WHERE status='sending'");
}
export function list(store: Store): OutboxRow[] {
  const rows = store.prepare('SELECT id,toUser AS "to",content,replyTo,chunk,chunks,status,attempts,nextRetry,lastError,approvalId FROM outbox ORDER BY id').all() as OutboxRow[];
  return redactValue(rows.map(({ approvalId, ...row }) => approvalId ? { ...row, approvalId } : row));
}
export function resolve(store: Store, id: number, action: string) {
  if (!['retry', 'sent', 'drop'].includes(action)) throw new Error('Invalid outbox action: expected retry, sent or drop');
  const target = action === 'retry' ? 'pending' : action === 'drop' ? 'dropped' : 'sent';
  const result = store.prepare(`UPDATE outbox SET status=?,
    attempts=CASE WHEN ?='retry' THEN 0 ELSE attempts END,nextRetry=0,lastError=NULL
    WHERE id=? AND (status IN ('unknown','failed') OR (status='pending' AND ?='drop'))`)
    .run(target, action, id, action);
  if (result.changes !== 1) {
    const row = store.prepare('SELECT status FROM outbox WHERE id=?').get(id);
    if (!row) throw new Error('Outbox item not found');
    throw new Error(`Outbox resolve rejected: cannot ${action} item in ${row.status} state`);
  }
}
export function finishSend(store: Store, id: number, status: OutboxStatus, attempts: number, nextRetry = 0, lastError: string | null = null) {
  store.prepare("UPDATE outbox SET status=?,attempts=?,nextRetry=?,lastError=? WHERE id=? AND status='sending'")
    .run(status, attempts, nextRetry, lastError === null ? null : redact(lastError), id);
}
export function update(store: Store, id: number, status: string, attempts: number, nextRetry = 0, lastError: string | null = null) { store.prepare('UPDATE outbox SET status=?,attempts=?,nextRetry=?,lastError=? WHERE id=?').run(status, attempts, nextRetry, lastError === null ? null : redact(lastError), id); }
