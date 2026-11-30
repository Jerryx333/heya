import { safeguardedLogical } from './task-safeguards.ts';
import { flushTaskTopics } from './task-topic-routes.ts';
import { continuation } from './agent-continues.ts';
import { randomUUID } from 'node:crypto';
import { finishHandoffs } from './handoff-results.ts';
import { legacyProvenance, neutralize, OWNER_TO_TASK, parseProvenance, type Provenance } from '../agent/provenance.ts';
import type { OutboundMessage } from '../channels/types.ts';
import { attachmentLine } from './app-attachments.ts';
import { NO_APPROVAL_DEADLINE, OWN_APPROVAL } from './approval.ts';
import type { AgentSession } from './agent-sessions.ts';
import { taskLogical } from './agent-tasks.ts';
import { restoreRequest } from './request-archive.ts';
import type { ConversationEvent, InboundData, Store } from './index.ts';

// interrupted: the owner's new message interrupted the turn (docs/design.md「防误操作」).
export type AgentRequestStatus = 'queued' | 'sending' | 'sent' | 'answered' | 'uncertain' | 'interrupted' | 'withdrawn';
// Why a request ended uncertain: only `delivery` (the submission was
// never confirmed) can come back through a delivery marker. The others are
// execution outcomes, interruptions, the owner stopping it, or a task closed
// under it — a late submission never turns those into a delivered turn.
export type AgentUncertainReason = 'delivery' | 'execution' | 'answer' | 'stopped' | 'interrupted' | 'abandoned' | 'other';
export type AgentRequest = {
  requestId: string; logical: string; destination: string; replyTo: string; content: string;
  origin?: 'heya' | 'owner'; originalText?: string | null; provenance?: string | null;
  status: AgentRequestStatus; batchId: string | null; sessionRow: number | null; promptId: string | null;
  uncertainReason?: AgentUncertainReason | null; uncertainSource?: string | null;
  createdAt: number; updatedAt: number;
};
// Without `provenance` the request's ID says where it came from (legacyProvenance);
// a stored row queued again carries its column's JSON.
// `quoted`: heya's lines on what the owner's Discord reply quotes (provenance.ts
// quoteLines), after the owner's words in the prompt, never in the chat's bubble.
export type NewAgentRequest = Pick<AgentRequest, 'requestId' | 'logical' | 'destination' | 'replyTo' | 'content'> & { quiet?: boolean; inbound?: InboundData; origin?: 'heya' | 'owner'; originalText?: string | null; provenance?: Provenance | string | null; quoted?: string };
// Where a stored request came from: recorded with it, or for older rows what its ID says.
export const requestProvenance = (request: Pick<AgentRequest, 'requestId' | 'logical' | 'replyTo' | 'origin' | 'provenance'>): Provenance | undefined =>
  parseProvenance(request.provenance) ?? legacyProvenance(request);
// The owner's new message interrupting a turn of a logical session that waited
// on the owner, by the batch it interrupted: the request that interrupted it,
// when, and the Esc presses so far (the first one's time). open: the batch is
// still in flight, so the interrupt is under way.
export type AgentInterrupt = { batchId: string; logical: string; requestId: string; createdAt: number; keysAt: number | null; keys: number; open: boolean };
// Requests to the agents' sessions: the queue, batches and hook deliveries, quiet replies,
// interrupts and withdrawals, as Store's methods of the same names.
// A closed task's leftover requests will never run; a late Stop for them is only recorded.
export function abandonAgentRequests(store: Store, logical: string, now = Date.now()): number {
  return Number(store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason='abandoned',uncertainSource=NULL,updatedAt=? WHERE logical=? AND status IN ('queued','sending','sent')")
    .run(now, logical).changes);
}
// A turn that failed on Claude goes back to the queue, for the fallback seat to answer.
export function requeueAgentRequests(store: Store, requestIds: string[], now = Date.now()): void {
  const update = store.prepare("UPDATE agent_requests SET status='queued',batchId=NULL,sessionRow=NULL,promptId=NULL,uncertainReason=NULL,uncertainSource=NULL,updatedAt=? WHERE requestId=? AND status IN ('sending','sent')");
  for (const id of requestIds) update.run(now, id);
}
export function enqueueAgentRequest(store: Store, input: NewAgentRequest, now = Date.now()): void {
  // A savepoint: the request and its event commit together, inside a caller's transaction too.
  store.db.exec('SAVEPOINT agent_request');
  try {
    if (store.agentRequest(input.requestId)) { store.db.exec('RELEASE agent_request'); return; }
    if (input.logical.startsWith('task:')) flushTaskTopics(store, Number(input.logical.slice(5)), now);
    const files = store.useAppAttachments(input.requestId, input.inbound, now);
    const provenance = typeof input.provenance === 'object' && input.provenance !== null ? input.provenance
      : parseProvenance(input.provenance) ?? legacyProvenance(input);
    // The owner's words come from outside: a system header in them is only text.
    // Other requests arrive already stamped (src/agent/provenance.ts).
    const body = provenance?.kind !== 'owner' ? input.content
      : input.logical.startsWith('task:') ? `${OWNER_TO_TASK}\n${neutralize(input.content)}` : neutralize(input.content);
    // The owner's words, or a task the owner started (its first prompt keeps heya's header): which Heya
    // device sent them is recorded for `heya where`, never written into the prompt.
    const ownerWords = provenance?.kind === 'owner' || (provenance?.kind === 'dispatch' && provenance.event === 'start' && input.originalText != null);
    const device = ownerWords && input.inbound?.deviceId ? store.appDevice(input.inbound.deviceId) : undefined;
    if (device) store.noteOwnerDevice(device.id, device.name, store.devicePlace(device.id, now), now);
    const content = body + (input.quoted ? `\n\n${input.quoted}` : '') + (files.length ? '\n\n' + files.map(attachmentLine).join('\n') : '');
    // A task's report or notice is only recorded for the task's page: the main session
    // never takes it in, so it never waits there.
    const status = input.logical === 'main' && /^task:[1-9]\d*$/.test(input.replyTo) ? 'answered' : 'queued';
    const inserted = store.prepare(`INSERT INTO agent_requests(requestId,logical,destination,replyTo,content,status,createdAt,updatedAt,origin,originalText,provenance)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(requestId) DO NOTHING`)
      .run(input.requestId, input.logical, input.destination, input.replyTo, content, status, now, now, input.origin ?? 'heya', input.originalText ?? null,
        provenance === undefined ? null : JSON.stringify(provenance)).changes === 1;
    // The owner's words and scheduled jobs entering the main session; not task
    // reports or handoffs. acceptMessage keeps an in event of its own only for
    // a command or an answer, which never comes here.
    if (inserted && input.quiet === true) store.prepare('INSERT INTO quiet_requests(requestId) VALUES (?)').run(input.requestId);
    if (inserted && input.quiet !== true && input.logical === 'main') store.writeInEvent(input.requestId, input.destination, input.content, now, input.inbound, provenance);
    store.db.exec('RELEASE agent_request');
  } catch (error) { store.db.exec('ROLLBACK TO agent_request; RELEASE agent_request'); throw error; }
}
export function isQuietRequest(store: Store, requestId: string): boolean {
  return store.prepare('SELECT 1 FROM quiet_requests WHERE requestId=?').get(requestId) !== undefined;
}
export function settleQuietReply(store: Store, source: string, requestIds: string[], now = Date.now()): boolean {
  store.db.exec('SAVEPOINT quiet_reply');
  try {
    if (store.hasReply(source)) { store.db.exec('RELEASE quiet_reply'); return false; }
    for (const id of requestIds) {
      const request = store.agentRequest(id);
      if (!request || !['sending', 'sent'].includes(request.status)) throw new Error('Invalid agent reply request state');
    }
    store.prepare('INSERT INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
    const update = store.prepare("UPDATE agent_requests SET status='answered',updatedAt=? WHERE requestId=?");
    for (const id of requestIds) update.run(now, id);
    finishHandoffs(store, requestIds, '', now);
    store.db.exec('RELEASE quiet_reply');
    return true;
  } catch (error) { store.db.exec('ROLLBACK TO quiet_reply; RELEASE quiet_reply'); throw error; }
}
// Inside the caller's transaction (it nests): the owner's new message for a
// logical session whose turn in flight (batchId) waits on the owner
// interrupts that turn (docs/design.md「防误操作」). In this order: the message
// is queued, so its in event comes before the decisions below; what ran out of
// time ends as expired; the session's pending approvals are voided (one
// approved and not yet used stands: the first decision committed counts); its
// pending questions and plans end with the turn (`ended`); and the interrupt
// is recorded. The router then presses Esc and waits for the turn to end.
export function interruptAgentTurn(store: Store, input: NewAgentRequest, batchId: string, now = Date.now()): void {
  store.transaction(() => {
    store.enqueueAgentRequest(input, now);
    store.expireApprovals(now);
    const scope = `callId LIKE 'agent:%' AND status='pending' AND expiresAt!=${NO_APPROVAL_DEADLINE} AND ${OWN_APPROVAL}`;
    const rows = store.prepare(`SELECT id,status FROM approvals WHERE ${scope} ORDER BY rowid`).all(input.logical) as { id: string; status: string }[];
    store.prepare(`UPDATE approvals SET status='expired' WHERE ${scope}`).run(input.logical);
    store.endApprovals(rows, 'voided', 'system', now);
    for (const row of store.prepare(`SELECT id FROM agent_questions WHERE status='pending' AND expiresAt!=${NO_APPROVAL_DEADLINE} AND logical=? ORDER BY rowid`).all(input.logical)) {
      const question = store.agentQuestion(String(row.id))!;
      if (question.expiresAt <= now) store.endQuestion(question, 'expired', 'timeout', now);
      else store.endQuestion(question, 'ended', 'system', now);
    }
    store.prepare('INSERT OR IGNORE INTO agent_interrupts(batchId,logical,requestId,createdAt) VALUES (?,?,?,?)')
      .run(batchId, input.logical, input.requestId, now);
  });
}
export function interruptOf(store: Store, row: Record<string, unknown> | undefined): AgentInterrupt | undefined {
  return row && { batchId: String(row.batchId), logical: String(row.logical), requestId: String(row.requestId), createdAt: Number(row.createdAt),
    keysAt: row.keysAt === null ? null : Number(row.keysAt), keys: Number(row.keys), open: Number(row.open) === 1 };
}
// The interrupt of a batch, if one interrupted it.
export function agentInterrupt(store: Store, batchId: string): AgentInterrupt | undefined {
  return interruptOf(store, store.prepare(`SELECT *, EXISTS (SELECT 1 FROM agent_requests r WHERE r.batchId=i.batchId AND r.status IN ('sending','sent')) AS open
    FROM agent_interrupts i WHERE batchId=?`).get(batchId));
}
// The interrupt under way in a logical session: that of the turn actually running
// (the newest batch; a recovered late one may sit beside it).
export function openAgentInterrupt(store: Store, logical: string): AgentInterrupt | undefined {
  const batchId = store.newestInFlightAgentRequests(logical)[0]?.batchId;
  return batchId ? store.agentInterrupt(batchId) : undefined;
}
// The newest interrupt of a logical session made at or after `since`: what
// ended an approval or a question made then, if anything did.
export function agentInterruptSince(store: Store, logical: string, since: number): AgentInterrupt | undefined {
  const row = store.prepare('SELECT batchId FROM agent_interrupts WHERE logical=? AND createdAt>=? ORDER BY createdAt DESC, rowid DESC LIMIT 1').get(logical, since);
  return row ? store.agentInterrupt(String(row.batchId)) : undefined;
}
// An Esc reached the interrupted session; the first one's time is kept.
export function noteInterruptKeys(store: Store, batchId: string, now = Date.now()): void {
  store.prepare('UPDATE agent_interrupts SET keysAt=COALESCE(keysAt,?),keys=keys+1 WHERE batchId=?').run(now, batchId);
}
// Inside the caller's transaction, with savepoints only (ingest holds BEGIN
// IMMEDIATE): an interrupted turn ends. Its requests still in flight become
// `interrupted`; no reply and no notice is written. A reply the turn still
// had (its Stop, or what its transcript shows) is only recorded under its
// source, so neither it nor a replay is ever sent.
export function endInterruptedTurn(store: Store, requestIds: string[], source: string | undefined, now = Date.now()): void {
  store.db.exec('SAVEPOINT agent_interrupted');
  try {
    const update = store.prepare("UPDATE agent_requests SET status='interrupted',updatedAt=? WHERE requestId=? AND status IN ('sending','sent')");
    for (const id of requestIds) {
      if (update.run(now, id).changes) finishHandoffs(store, [id], '', now, '主聊天被新消息打断');
    }
    if (source !== undefined) store.prepare('INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
    store.db.exec('RELEASE agent_interrupted');
  } catch (error) { store.db.exec('ROLLBACK TO agent_interrupted; RELEASE agent_interrupted'); throw error; }
}
// Whether a turn of this prompt ID ended interrupted: its late Stop is only recorded.
export function interruptedAgentPrompt(store: Store, logical: string, promptId: string): boolean {
  return store.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND promptId=? AND status='interrupted' LIMIT 1").get(logical, promptId) !== undefined;
}
export function agentRequest(store: Store, requestId: string): AgentRequest | undefined {
  return restoreRequest(store.db, store.prepare('SELECT * FROM agent_requests WHERE requestId=?').get(requestId) as AgentRequest | undefined);
}
// heya's replies to this task's reports (enqueueAgentReply's `about`), oldest first, at most 50.
export function taskReplyEvents(store: Store, id: number): ConversationEvent[] {
  return (store.prepare(`SELECT * FROM conversation_events WHERE kind='out' AND json_valid(data)
    AND EXISTS (SELECT 1 FROM json_each(data,'$.tasks') WHERE value=?) ORDER BY id DESC LIMIT 50`).all(id) as Record<string, unknown>[])
    .reverse().map(row => ({ ...row, data: JSON.parse(String(row.data)) }) as ConversationEvent);
}
// heya's replies to one scheduled job (`cron:<job>:<date>`), newest day first,
// the last one of each day: the App's GitHub page. A
// reply answers its whole batch and replies to the batch's last request, which
// may be another job's, so the job's request finds it through its batch.
export function scheduleReplies(store: Store, job: string, limit: number): { date: string; text: string; createdAt: number }[] {
  const prefix = `cron:${job}:`;
  const rows = store.prepare(`SELECT substr(a.requestId,?) AS date, e.text, e.createdAt FROM agent_requests a
    JOIN agent_requests b ON b.batchId=a.batchId
    JOIN outbox o ON o.chunk=0 AND b.requestId IN (o.replyTo, 'discord:' || o.replyTo)
    JOIN conversation_events e ON e.key='out:' || o.sourceReplyId AND e.kind='out'
    WHERE substr(a.requestId,1,?)=? AND a.batchId IS NOT NULL AND json_valid(e.data) AND json_extract(e.data,'$.type')='reply'
    ORDER BY e.createdAt DESC, e.id DESC`).all(prefix.length + 1, prefix.length, prefix) as { date: string; text: string; createdAt: number }[];
  const seen = new Set<string>();
  return rows.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && !seen.has(row.date) && seen.add(row.date)).slice(0, limit).map(row => ({ ...row }));
}
// Whether words went to the task after `at`, or still wait to go in: a report
// before them no longer has the owner's turn.
export function taskWordsAfter(store: Store, id: number, at: number): boolean {
  return store.prepare(`SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn'
    AND (createdAt>? OR status IN ('queued','sending','sent')) LIMIT 1`).get(taskLogical(id), at) !== undefined;
}
// What the owner took back never went in, so it is not on the timeline;
// `row` is the request's `id` in the queue frame.
// The newest `limit` (-1 for all: Heya's search and an older entry it opens).
export function taskTimelineRequests(store: Store, id: number, limit = 50, includeUndone = false): (AgentRequest & { row: number })[] {
  return (store.prepare(`SELECT rowid AS row,* FROM agent_requests WHERE (logical=? OR (logical='main' AND replyTo=?)) AND status!='withdrawn'
    AND (? OR requestId NOT IN (SELECT requestId FROM task_undo_hidden))
    ORDER BY createdAt DESC,rowid DESC LIMIT ?`).all(taskLogical(id), taskLogical(id), includeUndone ? 1 : 0, limit) as (AgentRequest & { row: number })[]).reverse().map(row => restoreRequest(store.db, row));
}
export function queuedAgentRequests(store: Store, logical: string): AgentRequest[] {
  // rowid preserves admission order even when clocks move backwards or timestamps tie.
  return store.prepare("SELECT * FROM agent_requests WHERE logical=? AND status='queued' ORDER BY rowid").all(logical) as AgentRequest[];
}
// A held main session sends none of the owner's requests (task reports,
// schedules and handoffs go on); a held task sends nothing until released.
export function holdAgentQueue(store: Store, logical: string, now = Date.now()): void {
  store.transaction(() => {
    const ids = store.queuedAgentRequests(logical).filter(r => continuation(store, [r])).map(r => r.requestId);
    finishHandoffs(store, ids, '', now, '主聊天已停下');
    for (const id of ids) store.prepare("UPDATE agent_requests SET status='interrupted',updatedAt=? WHERE requestId=? AND status='queued'").run(now, id);
    if (logical.startsWith('task:')) flushTaskTopics(store, Number(logical.slice(5)), now);
    store.prepare('INSERT INTO agent_queue_holds(logical,since) VALUES (?,?) ON CONFLICT(logical) DO NOTHING').run(logical, now);
  });
}
// A task held with requests waiting was left idle: they run once released.
export function releaseAgentQueue(store: Store, logical: string, now = Date.now()): boolean {
  const released = store.prepare('DELETE FROM agent_queue_holds WHERE logical=?').run(logical).changes === 1;
  const task = /^task:([1-9]\d*)$/.exec(logical);
  if (released && task && store.queuedAgentRequests(logical).length)
    store.prepare("UPDATE agent_tasks SET status='running',updatedAt=? WHERE id=? AND status='idle'").run(now, Number(task[1]));
  return released;
}
export function agentQueueHeld(store: Store, logical: string): boolean {
  return store.prepare('SELECT 1 FROM agent_queue_holds WHERE logical=?').get(logical) !== undefined;
}
// The queue less what a hold keeps back: what dispatch may send.
export function dispatchableAgentRequests(store: Store, logical: string): AgentRequest[] {
  if (safeguardedLogical(store.db, logical)) return [];
  const queued = store.queuedAgentRequests(logical);
  if (!store.agentQueueHeld(logical)) return queued;
  return logical.startsWith('task:') ? [] : queued.filter(request => requestProvenance(request)?.kind !== 'owner');
}
// A request's rowid: the App's handle on a queued request, which never shows
// its ID (a Discord message ID stays inside heya).
export function agentRequestRowid(store: Store, requestId: string): number | undefined {
  const row = store.prepare('SELECT rowid AS row FROM agent_requests WHERE requestId=?').get(requestId);
  return row ? Number(row.row) : undefined;
}
export function agentRequestByRowid(store: Store, rowid: number): AgentRequest | undefined {
  return restoreRequest(store.db, store.prepare('SELECT * FROM agent_requests WHERE rowid=?').get(rowid) as AgentRequest | undefined);
}
// The App images a request holds, in the order they were used.
export function requestAttachmentIds(store: Store, requestId: string): string[] {
  return store.prepare('SELECT id FROM app_attachments WHERE usedBy=? ORDER BY usedAt,rowid').all(requestId).map(row => String(row.id));
}
// The chat bubble of a request of the owner's: its in event.
export function inEventOf(store: Store, requestId: string): { id: number; createdAt: number } | undefined {
  const row = store.prepare('SELECT id,createdAt FROM conversation_events WHERE key=?').get(`in:${requestId}`);
  return row ? { id: Number(row.id), createdAt: Number(row.createdAt) } : undefined;
}
// What the owner wrote, as the chat shows it: the in event's text for the main session.
export function ownerRequestText(store: Store, request: AgentRequest): string {
  if (request.originalText != null) return request.originalText;
  const row = store.prepare('SELECT text FROM conversation_events WHERE key=?').get(`in:${request.requestId}`);
  return row ? String(row.text) : request.content;
}
// Takes back a queued request of the owner's. The row stays (a task
// message's clientId still finds it), its images can be sent again, and the
// main session's chat gets a `withdrawn` event for the bubble.
export function withdrawAgentRequest(store: Store, requestId: string, now = Date.now()): 'withdrawn' | 'sent' | undefined {
  return store.transaction(() => {
    const request = store.agentRequest(requestId);
    if (!request || requestProvenance(request)?.kind !== 'owner') return undefined;
    // A retry of a withdrawal that went through gets the same answer.
    if (request.status === 'withdrawn') return 'withdrawn';
    if (request.status !== 'queued') return 'sent';
    store.prepare("UPDATE agent_requests SET status='withdrawn',updatedAt=? WHERE requestId=?").run(now, requestId);
    finishHandoffs(store, [requestId], '', now, '老板撤回了交接请求');
    store.prepare('UPDATE app_attachments SET usedBy=NULL,usedAt=NULL WHERE usedBy=?').run(requestId);
    const event = store.prepare('SELECT id,outlet FROM conversation_events WHERE key=?').get(`in:${requestId}`);
    if (event) store.writeEvent(`withdrawn:${requestId}`, 'withdrawn', String(event.outlet), requestId, '', { eventId: Number(event.id) }, now);
    const task = /^task:([1-9]\d*)$/.exec(request.logical);
    // A task whose last waiting follow-up went back waits again.
    if (task && !store.queuedAgentRequests(request.logical).length && !store.inFlightAgentRequests(request.logical).length)
      store.prepare("UPDATE agent_tasks SET status='idle',updatedAt=? WHERE id=? AND status='running'").run(now, Number(task[1]));
    return 'withdrawn';
  });
}
export function agentRequestsInBatch(store: Store, batchId: string): AgentRequest[] {
  return (store.prepare('SELECT * FROM agent_requests WHERE batchId=? ORDER BY rowid').all(batchId) as AgentRequest[]).map(row => restoreRequest(store.db, row));
}
// A request (the owner's or a relay) reached this logical session after `since`.
export function agentRequestSince(store: Store, logical: string, since: number): boolean {
  return store.prepare('SELECT 1 FROM agent_requests WHERE logical=? AND createdAt>? LIMIT 1').get(logical, since) !== undefined;
}
export function inFlightAgentRequests(store: Store, logical: string): AgentRequest[] {
  return store.prepare(`SELECT * FROM agent_requests WHERE logical=? AND status IN ('sending','sent') AND batchId=(
    SELECT batchId FROM agent_requests WHERE logical=? AND status IN ('sending','sent') ORDER BY rowid LIMIT 1)
    ORDER BY rowid`).all(logical, logical) as AgentRequest[];
}
// A batch handed to a busy session's own turn through a hook: heya typed no
// text and appended no delivery marker, so its requests name no marker of their
// own; the hook delivery is what identifies the batch. A turn end of that session
// settles it even when one side carries no prompt/turn ID, as it always has.
export function hookDeliveredBatch(store: Store, batchId: string): boolean {
  return store.prepare(`SELECT 1 FROM agent_hook_deliveries d JOIN agent_requests r ON r.requestId=d.requestId
    WHERE r.batchId=? LIMIT 1`).get(batchId) !== undefined;
}
// A recovered late batch may sit beside a newer one: a turn end
// names its own batch by the prompt/turn ID its submission recorded, and the
// newest batch is the turn actually running when the owner speaks.
const inFlightBatch = (store: Store, batchId: string): AgentRequest[] =>
  agentRequestsInBatch(store, batchId).filter(request => request.status === 'sending' || request.status === 'sent');
export function inFlightAgentRequestsFor(store: Store, logical: string, promptId: string | null): AgentRequest[] {
  if (!promptId) return store.inFlightAgentRequests(logical);
  const row = store.prepare(`SELECT batchId FROM agent_requests WHERE logical=? AND status IN ('sending','sent') AND promptId=?
    ORDER BY rowid LIMIT 1`).get(logical, promptId) as { batchId: string } | undefined;
  return row ? inFlightBatch(store, row.batchId) : store.inFlightAgentRequests(logical);
}
export function newestInFlightAgentRequests(store: Store, logical: string): AgentRequest[] {
  const row = store.prepare(`SELECT batchId FROM agent_requests WHERE logical=? AND status IN ('sending','sent') AND batchId IS NOT NULL
    ORDER BY rowid DESC LIMIT 1`).get(logical) as { batchId: string } | undefined;
  return row ? inFlightBatch(store, row.batchId) : [];
}
// What a busy task session is handed through a hook: its queue, less what a hook
// already had once, sent in the turn the hook reports. A turn heya sent takes them into
// its batch; a turn of the agent's own gets a batch of them. A Stop hands over only
// once it ended the batch in flight. Nothing while the batch in flight is unconfirmed
// (sending), belongs to another start or turn, or ends interrupted.
// At most `maxChars` of text, oldest first; a longer message waits for the terminal.
export function deliverAgentRequests(store: Store, session: Pick<AgentSession, 'id' | 'logical'>, event: string, promptId: string | null, maxChars: number, now = Date.now()): AgentRequest[] {
  return store.transaction(() => {
    // Continuations go through the terminal queue, with their own backoff and system text.
    if (continuation(store, store.queuedAgentRequests(session.logical))) return [];
    const inFlight = store.inFlightAgentRequests(session.logical), first = inFlight[0];
    if (first && (event === 'Stop' || !inFlight.every(request => request.status === 'sent' && request.sessionRow === session.id)
      || (promptId !== null && first.promptId !== null && first.promptId !== promptId) || store.agentInterrupt(first.batchId!))) return [];
    const handed = store.prepare('SELECT 1 FROM agent_hook_deliveries WHERE requestId=?');
    const queued: AgentRequest[] = [];
    let chars = 0;
    for (const request of store.dispatchableAgentRequests(session.logical)) {
      // Order holds: one handed earlier or too long stops the hand-over there.
      if (handed.get(request.requestId) !== undefined || (chars += request.content.length + 2) > maxChars) break;
      queued.push(request);
    }
    if (!queued.length) return [];
    const batchId = first?.batchId ?? randomUUID(), turn = first ? first.promptId : promptId;
    const update = store.prepare("UPDATE agent_requests SET status='sent',batchId=?,sessionRow=?,promptId=?,updatedAt=? WHERE requestId=? AND status='queued'");
    const record = store.prepare('INSERT INTO agent_hook_deliveries(requestId,sessionRow,event,deliveredAt) VALUES (?,?,?,?)');
    for (const request of queued) {
      if (update.run(batchId, session.id, turn, now, request.requestId).changes !== 1) throw new Error('Agent request changed while delivered');
      record.run(request.requestId, session.id, event, now);
    }
    return queued.map(request => ({ ...request, status: 'sent' as const, batchId, sessionRow: session.id, promptId: turn, updatedAt: now }));
  });
}
// A hook of the session's main thread came after its Stop handed requests over: it went on with them.
export function confirmHookDeliveries(store: Store, sessionRow: number, now = Date.now()): void {
  store.prepare('UPDATE agent_hook_deliveries SET confirmedAt=? WHERE sessionRow=? AND confirmedAt IS NULL AND revertedAt IS NULL').run(now, sessionRow);
}
// When a Stop handed this batch requests nobody has seen it take up; undefined when none.
export function unconfirmedStopDelivery(store: Store, batchId: string): number | undefined {
  const row = store.prepare(`SELECT max(d.deliveredAt) AS at FROM agent_hook_deliveries d JOIN agent_requests r ON r.requestId=d.requestId
    WHERE r.batchId=? AND r.status='sent' AND d.event='Stop' AND d.confirmedAt IS NULL AND d.revertedAt IS NULL`).get(batchId) as { at: number | null };
  return row.at ?? undefined;
}
// Whether a hook has something to hand this session (as deliverAgentRequests would),
// or a Stop's hand-over is still to be confirmed by the next hook.
export function agentHookPending(store: Store, session: Pick<AgentSession, 'id' | 'logical'>, maxChars: number): boolean {
  const next = store.dispatchableAgentRequests(session.logical)[0];
  if (next && next.content.length + 2 <= maxChars
    && store.prepare('SELECT 1 FROM agent_hook_deliveries WHERE requestId=?').get(next.requestId) === undefined) return true;
  const batch = store.inFlightAgentRequests(session.logical)[0]?.batchId;
  return batch != null && store.unconfirmedStopDelivery(batch) !== undefined;
}
// The agent did not go on after the Stop handed it this batch: back to the queue, for
// the terminal; a hook never hands these again.
export function revertHookDelivery(store: Store, batchId: string, now = Date.now()): AgentRequest[] {
  return store.transaction(() => {
    const requests = store.prepare(`SELECT r.* FROM agent_requests r JOIN agent_hook_deliveries d ON d.requestId=r.requestId
      WHERE r.batchId=? AND r.status='sent' AND d.event='Stop' AND d.confirmedAt IS NULL AND d.revertedAt IS NULL ORDER BY r.rowid`).all(batchId) as AgentRequest[];
    for (const request of requests) {
      store.prepare("UPDATE agent_requests SET status='queued',batchId=NULL,sessionRow=NULL,promptId=NULL,updatedAt=? WHERE requestId=?").run(now, request.requestId);
      store.prepare('UPDATE agent_hook_deliveries SET revertedAt=? WHERE requestId=?').run(now, request.requestId);
    }
    return requests;
  });
}
export function reviewOwnerRequests(store: Store, now: number): Pick<AgentRequest, 'content'>[] {
  return store.prepare(`SELECT content FROM agent_requests WHERE logical='main'
    AND (requestId LIKE 'discord:%' OR requestId LIKE 'app:%') AND createdAt>=? AND createdAt<=?
    ORDER BY createdAt DESC,rowid DESC LIMIT 6`).all(now - 2 * 60 * 60 * 1000, now).reverse() as Pick<AgentRequest, 'content'>[];
}
export function transitionAgentRequests(store: Store, requestIds: string[], status: AgentRequestStatus,
  batch?: { batchId: string; sessionRow: number }, now = Date.now()): void {
  if (new Set(requestIds).size !== requestIds.length) throw new Error('Duplicate agent request IDs');
  store.db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of requestIds) {
      const row = store.agentRequest(id);
      const allowed = row && ((row.status === 'queued' && status === 'sending')
        || (row.status === 'sending' && (status === 'queued' || status === 'sent' || status === 'uncertain'))
        || (row.status === 'sent' && (status === 'answered' || status === 'uncertain')));
      if (!allowed) throw new Error('Invalid agent request status transition');
      if (status === 'sending') {
        if (!batch || typeof batch.batchId !== 'string' || !batch.batchId.length || !Number.isSafeInteger(batch.sessionRow))
          throw new Error('Agent sending requires a batch and session');
        const session = store.prepare("SELECT logical FROM agent_sessions WHERE id=? AND status!='ended'").get(batch.sessionRow);
        if (!session || session.logical !== row.logical) throw new Error('Agent batch session mismatch');
        const inFlight = store.inFlightAgentRequests(row.logical);
        if (inFlight.some(item => item.batchId !== batch.batchId || item.sessionRow !== batch.sessionRow))
          throw new Error('Agent logical session already has an in-flight batch');
        store.prepare('UPDATE agent_requests SET status=?,batchId=?,sessionRow=?,updatedAt=? WHERE requestId=?')
          .run(status, batch.batchId, batch.sessionRow, now, id);
      } else {
        if (batch !== undefined) throw new Error('Agent batch can only be assigned when sending');
        // Only use sending → queued when herdr guarantees no text was sent.
        store.prepare(`UPDATE agent_requests SET status=?,updatedAt=?,
          batchId=CASE WHEN ?='queued' THEN NULL ELSE batchId END,
          sessionRow=CASE WHEN ?='queued' THEN NULL ELSE sessionRow END,
          uncertainReason=CASE WHEN ?='uncertain' THEN COALESCE(uncertainReason,'other') ELSE NULL END,
          uncertainSource=CASE WHEN ?='uncertain' THEN uncertainSource ELSE NULL END WHERE requestId=?`)
          .run(status, now, status, status, status, status, id);
      }
    }
    store.db.exec('COMMIT');
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
}
// Without `msg` nothing goes to the owner: the App's ■ on a task shows its own result.
export function markAgentRequestsUncertain(store: Store, requestIds: string[], source: string, msg: OutboundMessage | undefined, now = Date.now(),
  reason: AgentUncertainReason = 'other'): void {
  if (new Set(requestIds).size !== requestIds.length) throw new Error('Duplicate agent request IDs');
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const update = store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason=?,uncertainSource=?,updatedAt=? WHERE requestId=?");
    for (const id of requestIds) {
      const row = store.agentRequest(id);
      if (!row || !['sending', 'sent'].includes(row.status)) throw new Error('Invalid agent request status transition');
      update.run(reason, source, now, id);
    }
    if (msg && !store.hasReply(source)) store.writeOutbox(source, msg, now);
    finishHandoffs(store, requestIds, msg?.content ?? '', now, reason === 'stopped' ? '主聊天已停下' : '主聊天未完成这次交接');
    store.db.exec('COMMIT');
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
}
