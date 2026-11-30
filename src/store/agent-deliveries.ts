import type { DatabaseSync } from 'node:sqlite';
import type { AgentSession } from './agent-sessions.ts';
import type { AgentRequest } from './agent-requests.ts';
import { restoreRequest } from './request-archive.ts';
import type { Store } from './index.ts';

// Delivery receipts: what heya typed into a session's terminal,
// by the marker appended to that text. The marker travels back in the turn's
// UserPromptSubmit — the one submission a session makes of its own input — so the
// turn is claimed by the number heya put there, never by comparing the words.
// A receipt is written before anything is typed, with the requests, session row,
// start generation and protocol version; it outlives retries and requeues, so a
// late submission naming the old marker still finds these requests.

export const DELIVERY_PROTOCOL = 1;
// A marker the model can copy but cannot forge a receipt for: only a submission
// heya typed carries one, and only the session row/generation it was written for
// may claim it.
// Standalone markers count, including inside Claude Code's pasted wrapper.
// Codex can also glue the transport note to the marker during a Windows paste.
const SUBMITTED_MARKER = /(?:(?:^|\n)[ \t]*(?:<pasted_content id="[^"\s]{1,64}">\n[ \t]*)?|(?:^|\n)[ \t]*（下一行是传输记号，不用回应，也不要复述）[ \t]*)(\[heya-delivery:v1:[0-9a-f]{32}\])[ \t]*(?=\n|$)/g;

export function extractDeliveryMarkers(text: string): string[] {
  const found: string[] = [];
  for (const match of text.replace(/\r\n?/g, '\n').matchAll(SUBMITTED_MARKER)) if (!found.includes(match[1]!)) found.push(match[1]!);
  return found;
}

// What the owner may see: a marker the model repeated on a line of its own is
// dropped before a reply, a report or a handoff summary is stored.
const MARKER_ONLY = /^[ \t]*\[heya-delivery:v1:[0-9a-f]{32}\][ \t]*$/;
export const withoutDeliveryMarkers = (text: string): string =>
  text.split('\n').filter(line => !MARKER_ONLY.test(line)).join('\n');

export type DeliveryReceipt = {
  marker: string; protocol: number; logical: string; sessionRow: number; startGen: number;
  batchId: string; promptId: string | null; status: 'pending' | 'submitted'; createdAt: number; updatedAt: number;
};
export type BeginDelivery = { marker: string; protocol: number; logical: string; batchId: string; sessionRow: number; startGen: number };

export function ensureDeliveryTables(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_delivery_receipts (
      marker TEXT PRIMARY KEY, protocol INTEGER NOT NULL, logical TEXT NOT NULL, sessionRow INTEGER NOT NULL,
      startGen INTEGER NOT NULL, batchId TEXT NOT NULL, promptId TEXT, status TEXT NOT NULL CHECK(status IN ('pending','submitted')),
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
    DROP INDEX IF EXISTS agent_delivery_receipts_session;
    CREATE INDEX IF NOT EXISTS agent_delivery_receipts_batch ON agent_delivery_receipts(batchId);
    CREATE TABLE IF NOT EXISTS agent_delivery_requests (
      marker TEXT NOT NULL, requestId TEXT NOT NULL, PRIMARY KEY(marker, requestId));`);
}

// The requests go in flight and their receipt is stored in one transaction,
// before `herdr.prompt` is called: a submission that names the marker always
// finds what heya meant to send, also when heya dies between the two.
export function beginAgentDelivery(store: Store, requestIds: string[], input: BeginDelivery, now = Date.now()): void {
  if (new Set(requestIds).size !== requestIds.length) throw new Error('Duplicate agent request IDs');
  store.transaction(() => {
    const session = store.prepare("SELECT logical,startGen FROM agent_sessions WHERE id=? AND status!='ended'").get(input.sessionRow) as
      { logical: string; startGen: number } | undefined;
    if (!session || session.logical !== input.logical || session.startGen !== input.startGen) throw new Error('Agent batch session mismatch');
    const inFlight = store.inFlightAgentRequests(input.logical);
    if (inFlight.some(item => item.batchId !== input.batchId || item.sessionRow !== input.sessionRow))
      throw new Error('Agent logical session already has an in-flight batch');
    const update = store.prepare(`UPDATE agent_requests SET status='sending',batchId=?,sessionRow=?,promptId=NULL,
      uncertainReason=NULL,uncertainSource=NULL,updatedAt=? WHERE requestId=? AND status='queued'`);
    for (const id of requestIds) if (update.run(input.batchId, input.sessionRow, now, id).changes !== 1)
      throw new Error('Invalid agent request status transition');
    store.prepare(`INSERT INTO agent_delivery_receipts(marker,protocol,logical,sessionRow,startGen,batchId,promptId,status,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,NULL,'pending',?,?)`)
      .run(input.marker, input.protocol, input.logical, input.sessionRow, input.startGen, input.batchId, now, now);
    const link = store.prepare('INSERT INTO agent_delivery_requests(marker,requestId) VALUES (?,?)');
    for (const id of requestIds) link.run(input.marker, id);
  });
}

export function agentDeliveryReceipt(store: Store, marker: string): DeliveryReceipt | undefined {
  return store.prepare('SELECT * FROM agent_delivery_receipts WHERE marker=?').get(marker) as DeliveryReceipt | undefined;
}

// The markers of a batch, for reading its turn from a transcript when the hook
// gave no prompt/turn ID. Every attempt's marker is kept: a retry's text may be
// the one that went in.
export function agentDeliveryMarkers(store: Store, batchId: string): string[] {
  return (store.prepare('SELECT marker FROM agent_delivery_receipts WHERE batchId=? ORDER BY createdAt,rowid').all(batchId) as { marker: string }[])
    .map(row => row.marker);
}

const requestsOf = (store: Store, marker: string): AgentRequest[] =>
  (store.prepare('SELECT r.* FROM agent_requests r JOIN agent_delivery_requests d ON d.requestId=r.requestId WHERE d.marker=? ORDER BY r.rowid')
    .all(marker) as AgentRequest[]).map(row => restoreRequest(store.db, row));

// Receipts this session's generation may claim from a submitted prompt (a pure
// lookup: ownTurn asks before doing anything). A marker of another session row,
// another start generation or another protocol is not this session's, and only a
// pending receipt still stands for a batch: a submission already accounted for
// must never claim a later retry's requests.
export function claimableReceipts(store: Store, session: Pick<AgentSession, 'id' | 'logical' | 'startGen'>, markers: readonly string[]): DeliveryReceipt[] {
  const receipts: DeliveryReceipt[] = [];
  for (const marker of markers) {
    const receipt = agentDeliveryReceipt(store, marker);
    if (receipt && receipt.status === 'pending' && receipt.protocol === DELIVERY_PROTOCOL && receipt.logical === session.logical
      && receipt.sessionRow === session.id && receipt.startGen === session.startGen) receipts.push(receipt);
  }
  return receipts;
}

export type DeliveryClaim = {
  markers: string[]; submitted: number; claimed: number;
  // The oldest claimed request, for how long the owner waited.
  oldestCreatedAt?: number;
  // The requests this submission brought back from "submission unconfirmed": only
  // these may have a delivery misreport corrected.
  recovered: Pick<AgentRequest, 'requestId' | 'logical' | 'destination' | 'uncertainSource'>[];
};

// The submission names the marker(s): the matching batches' requests become
// `sent` with this turn's prompt/turn ID. Several markers in one submission are
// one turn (one batch, one promptId), so its Stop ends them all. A request that
// was reported uncertain because its submission was not confirmed is recovered
// only here — never by tool activity, an ID-less Stop or the model repeating a
// marker in its words.
export function claimAgentDeliveries(store: Store, session: Pick<AgentSession, 'id' | 'logical' | 'startGen'>, markers: readonly string[],
  promptId: string, now = Date.now()): DeliveryClaim {
  const claim: DeliveryClaim = { markers: [], submitted: 0, claimed: 0, recovered: [] };
  let oldest: number | undefined;
  const older = (request: AgentRequest) => { oldest = oldest === undefined ? request.createdAt : Math.min(oldest, request.createdAt); };
  if (!markers.length || !promptId) return claim;
  return store.transaction(() => {
    const matched = claimableReceipts(store, session, markers);
    if (!matched.length) return claim;
    claim.markers = matched.map(receipt => receipt.marker);
    // A closed or stopped task never comes back to life through a late submission.
    const task = /^task:([1-9]\d*)$/.exec(session.logical);
    const row = task ? store.agentTask(Number(task[1])) : undefined;
    const open = !task || (row !== undefined && (row.status === 'running' || row.status === 'idle'));
    const current = store.inFlightAgentRequests(session.logical)[0]?.batchId;
    const target = current !== undefined && matched.some(receipt => receipt.batchId === current) ? current
      : matched[matched.length - 1]!.batchId;
    // The receipt's own batch and pending status too: a batch requeued after a
    // failed send and typed again under a new marker is not the one this old
    // submission named, and a receipt already accounted for claims nothing.
    const sending = store.prepare(`UPDATE agent_requests SET status='sent',promptId=?,batchId=?,sessionRow=?,updatedAt=?
      WHERE requestId=? AND status='sending' AND sessionRow=? AND batchId=?
      AND EXISTS (SELECT 1 FROM agent_delivery_receipts d WHERE d.marker=? AND d.status='pending')`);
    const recovering = store.prepare(`UPDATE agent_requests SET status='sent',promptId=?,batchId=?,sessionRow=?,uncertainReason=NULL,uncertainSource=NULL,updatedAt=?
      WHERE requestId=? AND status='uncertain' AND uncertainReason='delivery' AND sessionRow=? AND batchId=?
      AND EXISTS (SELECT 1 FROM agent_delivery_receipts d WHERE d.marker=? AND d.status='pending')`);
    const seen = new Set<string>();
    for (const receipt of matched) {
      for (const request of requestsOf(store, receipt.marker)) {
        if (seen.has(request.requestId)) continue;
        seen.add(request.requestId);
        if (!open) continue;
        if (request.status === 'sending' && request.sessionRow === session.id) {
          if (sending.run(promptId, target, session.id, now, request.requestId, session.id, receipt.batchId, receipt.marker).changes === 1) { claim.claimed++; older(request); }
        } else if (request.status === 'uncertain' && request.uncertainReason === 'delivery' && request.sessionRow === session.id) {
          if (recovering.run(promptId, target, session.id, now, request.requestId, session.id, receipt.batchId, receipt.marker).changes === 1) {
            claim.claimed++;
            older(request);
            claim.recovered.push({ requestId: request.requestId, logical: request.logical, destination: request.destination,
              uncertainSource: request.uncertainSource ?? undefined });
          }
        }
      }
    }
    // Submitted even when a duplicate hook finds nothing to move: the marker was this session's.
    const mark = store.prepare("UPDATE agent_delivery_receipts SET status='submitted',promptId=?,updatedAt=? WHERE marker=? AND status='pending'");
    for (const receipt of matched) claim.submitted += Number(mark.run(promptId, now, receipt.marker).changes);
    if (oldest !== undefined) claim.oldestCreatedAt = oldest;
    return claim;
  });
}
