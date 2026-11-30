// What one computer owes another (docs/design/computers.md「存储」): events from where a
// task runs to where it started, the owner's input the other way. Written in the same
// transaction as the change it reports, sent in order, deleted only once the other side
// answers that it stored it; the other side drops ids it has seen. At least once, never
// lost across restarts, never applied twice. Its own tables, made on first use.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

export type Envelope = { id: string; task: number; epoch: number; kind: string; [field: string]: unknown };

type Statements = { add: StatementSync; due: StatementSync; done: StatementSync; seen: StatementSync; mark: StatementSync; prune: StatementSync; expire: StatementSync; peers: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
const SCHEMA = `CREATE TABLE IF NOT EXISTS computer_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT NOT NULL, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS computer_sent (peer TEXT NOT NULL, id TEXT NOT NULL, task INTEGER NOT NULL, epoch INTEGER NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, failed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(peer,id));
  CREATE INDEX IF NOT EXISTS computer_sent_at ON computer_sent(at);
  CREATE TABLE IF NOT EXISTS computer_seen (peer TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(peer, id));`;
function statements(db: DatabaseSync): Statements {
  // Every time, cheaply: a first use inside a transaction that rolled back took the tables with it.
  db.exec(SCHEMA);
  let found = made.get(db);
  if (!found) {
    found = {
      add: db.prepare('INSERT INTO computer_outbox(peer,id,body,at) VALUES (?,?,?,?)'),
      due: db.prepare('SELECT id, body FROM computer_outbox WHERE peer=? ORDER BY seq LIMIT ?'),
      done: db.prepare('DELETE FROM computer_outbox WHERE peer=? AND id=?'),
      seen: db.prepare('SELECT 1 FROM computer_seen WHERE peer=? AND id=?'),
      mark: db.prepare('INSERT OR IGNORE INTO computer_seen(peer,id,at) VALUES (?,?,?)'),
      prune: db.prepare('DELETE FROM computer_seen WHERE at<?'),
      expire: db.prepare('DELETE FROM computer_outbox WHERE at<? RETURNING peer, id'),
      peers: db.prepare('SELECT DISTINCT peer FROM computer_outbox'),
    };
    made.set(db, found);
  }
  return found;
}

export const newId = () => randomBytes(12).toString('base64url');

// Call inside the caller's transaction, next to the change it reports.
export function enqueue(db: DatabaseSync, peer: string, message: Omit<Envelope, 'id'> & { id?: string }, now: number): string {
  const id = message.id ?? newId();
  const body = JSON.stringify({ ...message, id });
  if (Buffer.byteLength(body) > BATCH_BYTES - 1024) throw new Error('envelope too large');
  statements(db).add.run(peer, id, body, now);
  if (message.kind !== 'unsupported') db.prepare('INSERT OR IGNORE INTO computer_sent(peer,id,task,epoch,kind,at) VALUES (?,?,?,?,?,?)')
    .run(peer, id, Number(message.task), Number(message.epoch), String(message.kind), now);
  return id;
}

// One request's worth: at most `limit` envelopes and `bytes` of UTF-8 (always at least one;
// enqueue takes none larger, fits() says so before). The relay carries 32 MiB a request.
export const BATCH_BYTES = 24 * 1024 * 1024;
// With the id enqueue adds (newId: 16 characters, `,"id":"…"` around it).
export const fits = (message: object) => Buffer.byteLength(JSON.stringify(message)) <= BATCH_BYTES - 1024 - 32;
// Kept unacked at most this long; the other side remembers ids longer (SEEN_MS), so a resend
// is never taken for new. A computer gone four weeks gets nothing older.
export const KEEP_MS = 28 * 86_400_000, SEEN_MS = 35 * 86_400_000;
// A question's end that came before its card (handoff-asks.ts, a tombstone) is kept while that card could still be
// taken: a sender resends it for KEEP_MS, a receiver takes an id it has not seen for SEEN_MS after; past the longer of
// the two neither happens, so the tombstone has nothing left to stop (Store.cleanup drops it then;  复评).
export const QUESTION_END_KEEP_MS = Math.max(KEEP_MS, SEEN_MS);
export function due(db: DatabaseSync, peer: string, limit = 50, bytes = BATCH_BYTES): Envelope[] {
  const out: Envelope[] = [];
  let size = 0;
  for (const row of statements(db).due.all(peer, limit) as { body: string }[]) {
    const length = Buffer.byteLength(row.body);
    if (out.length && size + length > bytes) break;
    size += length;
    out.push(JSON.parse(row.body) as Envelope);
  }
  return out;
}
const sending = new WeakMap<DatabaseSync, Set<string>>();
export function outboxSending(db: DatabaseSync, id: string): boolean {
  return sending.get(db)?.has(id) ?? false;
}

export function acked(db: DatabaseSync, peer: string, ids: readonly string[]): void {
  const s = statements(db);
  for (const id of ids) s.done.run(peer, id);
}
// Unsent envelopes of a task to a peer, of these kinds, dropped (a move takes them over).
export function dropOwed(db: DatabaseSync, peer: string, task: number, kinds: readonly string[]): void {
  statements(db);
  db.prepare(`DELETE FROM computer_outbox WHERE peer=? AND json_extract(body,'$.task')=? AND json_extract(body,'$.kind') IN (${kinds.map(() => '?').join(',')})`).run(peer, task, ...kinds);
}
// Whether an envelope from a peer was applied already (for work done before receive's transaction).
export function seen(db: DatabaseSync, peer: string, id: string): boolean { return statements(db).seen.get(peer, id) !== undefined; }
export function peersOwed(db: DatabaseSync): string[] {
  return (statements(db).peers.all() as { peer: string }[]).map(row => row.peer);
}

// The receiving side: applies each new envelope with `apply` in one transaction with
// remembering its id (`transaction` is Store.transaction, so the store's own methods
// join it), skips the seen, and answers which ids are now stored. An envelope `apply`
// throws on is not acked, nor anything after it of the same task: the sender sends them again,
// in order. Other tasks' envelopes go on (codex-sol: one stuck task must not hold the rest).
export function receive(db: DatabaseSync, transaction: <T>(fn: () => T) => T, peer: string, envelopes: readonly Envelope[], now: number,
  apply: (envelope: Envelope) => void): string[] {
  const s = statements(db);
  const stored: string[] = [];
  const held = new Set<unknown>();
  for (const envelope of envelopes) {
    if (typeof envelope?.id !== 'string' || !envelope.id || held.has(envelope.task)) continue;
    if (s.seen.get(peer, envelope.id)) { stored.push(envelope.id); continue; }
    try {
      transaction(() => { apply(envelope); s.mark.run(peer, envelope.id, now); });
      stored.push(envelope.id);
    } catch { held.add(envelope.task); }
  }
  // Ids outlive what a sender keeps unacked (KEEP_MS < SEEN_MS).
  s.prune.run(now - SEEN_MS);
  return stored;
}

// A send that keeps failing is said once per error and again every ten minutes (: a batch
// timing out on every five-second round left no trace while the owner's message sat unsent).
const sendErrors = new Map<string, { message: string; at: number }>();
function failed(peer: string, error: unknown, log: (line: string) => void, now: number): void {
  const message = error instanceof Error ? (error as Error & { code?: string }).code ?? error.message : String(error);
  const last = sendErrors.get(peer);
  if (last && last.message === message && now - last.at < 600_000) return;
  sendErrors.set(peer, { message, at: now });
  log(`computers: sending to ${peer} failed: ${message}`);
}

// Sends what is owed to each peer, in order, `send` answering the stored ids. One pass;
// the caller runs it on a timer and after enqueueing.
export async function flush(db: DatabaseSync, send: (peer: string, envelopes: Envelope[]) => Promise<string[]>, peers?: string[], now = Date.now(),
  log: (line: string) => void = line => console.error(line), onAcked?: (peer: string, ids: readonly string[]) => void): Promise<void> {
  const expired = statements(db).expire.all(now - KEEP_MS) as { peer: string; id: string }[];
  if (expired.length) log(`computers: dropped ${expired.length} envelopes unacked for ${KEEP_MS / 86_400_000} days`);
  db.prepare('DELETE FROM computer_sent WHERE at<?').run(now - SEEN_MS);
  peers ??= peersOwed(db);
  for (const peer of peers) {
    for (let round = 0; round < 20; round++) {
      const batch = due(db, peer);
      if (!batch.length) break;
      // Existing queues predate computer_sent. Associate them before the peer can return a receipt.
      const associate = db.prepare(`INSERT OR IGNORE INTO computer_sent(peer,id,task,epoch,kind,at)
        SELECT peer,id,?,?,?,at FROM computer_outbox WHERE peer=? AND id=?`);
      for (const e of batch) if (e.kind !== 'unsupported') associate.run(e.task, e.epoch, e.kind, peer, e.id);
      let stored: string[];
      const active = sending.get(db) ?? new Set<string>();
      sending.set(db, active);
      for (const item of batch) active.add(item.id);
      try { stored = await send(peer, batch); }
      catch (error) { failed(peer, error, log, now); break; }
      finally { for (const item of batch) active.delete(item.id); }
      sendErrors.delete(peer);
      acked(db, peer, stored);
      try { onAcked?.(peer, stored); } catch { /* Delivery tracking must not stop the outbox. */ }
      if (stored.length < batch.length) break;
    }
  }
}
