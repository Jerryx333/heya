import { clearTaskSafeguard, safeguardResumeKey, taskSafeguard } from './task-safeguards.ts';
import type { Store } from './index.ts';
import { randomUUID } from 'node:crypto';
import { taskLock } from './task-locks.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { AttachmentError } from './app-attachments.ts';
import { localOnly } from '../security/task-privacy.ts';
import { privateTask } from '../security/privacy-state.ts';
import { privacyOptions } from '../team/context.ts';
import { scanText } from '../security/scan.ts';
import { reportParts } from '../agent/report-parts.ts';
import { toldChild } from '../agent/task-family.ts';

export type OwnerTaskMessage = {
  requestId: string; taskId: number; deviceId: string; text: string;
  source: 'composer' | 'action' | 'legacy';
  attachments?: string[]; reply?: string; quote?: string; quoted?: string;
};
export type TopicBypass = 'reply-or-action' | 'attachment-only' | 'slash-command' | 'continuation' | 'owner-wait' | 'locked'
  | 'paused' | 'private' | 'remote' | 'disabled' | 'missing-context' | 'unavailable';
export type TopicAttempt = { requestId: string; taskId: number; revision: number; deadlineAt: number; attemptId: string };
export type TopicResolution = { kind: 'original'; requestId: string }
  | { kind: 'child'; childId: number; firstRequestId: string } | { kind: 'withdrawn' };
type TopicRow = TopicAttempt & { seq: number; createdAt: number; input: string | null; eligible: number;
  state: 'pending' | 'original' | 'child' | 'withdrawn'; finalRequestId: string | null; childId: number | null };
export type TopicOptions = { enabled: boolean; available: boolean; pausedSeats?: ReadonlySet<string> };
// Queue endpoints accept positive safe integers. Keep inbox IDs in a dedicated range
// so a stale action cannot mistake a receipt for an agent_requests rowid.
const QUEUE_OFFSET = 2 ** 52;

export function migrateTaskTopicRoutes(store: Store): void {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS task_topic_routes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, requestId TEXT NOT NULL UNIQUE, taskId INTEGER NOT NULL,
      createdAt INTEGER NOT NULL, deadlineAt INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
      attemptId TEXT NOT NULL, input TEXT, eligible INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','original','child','withdrawn')),
      finalRequestId TEXT, childId INTEGER
    );
    CREATE INDEX IF NOT EXISTS task_topic_task_order ON task_topic_routes(taskId, seq);
    CREATE UNIQUE INDEX IF NOT EXISTS task_topic_pending ON task_topic_routes(taskId) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS task_topic_children ON task_topic_routes(childId) WHERE childId IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS task_topic_changed AFTER UPDATE ON agent_tasks
    WHEN OLD.title IS NOT NEW.title OR OLD.cwd IS NOT NEW.cwd OR OLD.machine IS NOT NEW.machine
      OR OLD.seat IS NOT NEW.seat OR OLD.selection IS NOT NEW.selection OR OLD.kind IS NOT NEW.kind
      OR OLD.model IS NOT NEW.model OR OLD.effort IS NOT NEW.effort OR OLD.status IS NOT NEW.status
    BEGIN
      UPDATE task_topic_routes SET eligible=0 WHERE taskId=NEW.id AND state='pending';
    END;`);
}

export function topicMessage(store: Store, requestId: string): TopicRow | undefined {
  return store.prepare('SELECT * FROM task_topic_routes WHERE requestId=?').get(requestId) as TopicRow | undefined;
}
export function pendingTopics(store: Store, taskId?: number): TopicRow[] {
  return store.prepare(`SELECT * FROM task_topic_routes WHERE state='pending'${taskId === undefined ? '' : ' AND taskId=?'} ORDER BY seq`)
    .all(...(taskId === undefined ? [] : [taskId])) as TopicRow[];
}
export function topicQueueItems(store: Store, taskId: number) {
  return pendingTopics(store, taskId).map(row => ({ id: QUEUE_OFFSET + row.seq, clientId: row.requestId.slice(4),
    text: (JSON.parse(row.input!) as OwnerTaskMessage).text, createdAt: row.createdAt }));
}
export function isTopicChild(store: Store, childId: number): boolean {
  return !!store.prepare('SELECT 1 FROM task_topic_routes WHERE childId=?').get(childId);
}
export function invalidateTaskTopics(db: Store['db'], taskId: number): void {
  db.prepare("UPDATE task_topic_routes SET eligible=0 WHERE taskId=? AND state='pending'").run(taskId);
}

export function topicMaterial(store: Store, taskId: number) {
  const logical = `task:${taskId}`, first = store.agentRequest(`${logical}:1`);
  const reportId = store.latestAppTaskReport(taskId);
  const owner = store.prepare(`SELECT originalText FROM agent_requests WHERE logical=? AND origin='owner' AND status!='withdrawn'
    AND requestId NOT IN (SELECT requestId FROM task_undo_hidden) ORDER BY rowid DESC LIMIT 1`).get(logical);
  return { title: store.agentTask(taskId)?.title, taskStart: first?.originalText ?? first?.content,
    recentReport: reportId ? reportParts(taskId, store.agentRequest(reportId)?.content ?? '')[0] : undefined,
    recentOwnerTurn: typeof owner?.originalText === 'string' ? owner.originalText : undefined };
}

// An open card standing in for one on the computer the task runs on (computers/handoff.ts askCard).
// Its call ID is `peer:<device>:<task>:<card>`, so a range on callId finds this task's alone (: not a scan).
// Any of the task's open stand-in cards, as Heya's pending list shows them (a card of a computer it moved from too,
//  评审): computer_asks names their task; the current machine's prefix finds one made before its row.
function standInWaiting(store: Store, machine: string | null | undefined, taskId: number, now: number): boolean {
  let recorded = false;
  try {
    recorded = store.prepare("SELECT 1 FROM computer_asks k JOIN approvals a ON a.id=k.approval WHERE k.task=? AND a.status='pending' AND a.expiresAt>? LIMIT 1")
      .get(taskId, now) !== undefined;
  } catch { /* No computers table: no stand-ins. */ }
  if (recorded || !isPeerMachine(machine)) return recorded;
  const prefix = `${machine}:${taskId}:`;
  return store.prepare("SELECT 1 FROM approvals WHERE callId>=? AND callId<? AND status='pending' AND expiresAt>? LIMIT 1")
    .get(prefix, `${prefix}\uffff`, now) !== undefined;
}

export function readTopicGate(store: Store, m: OwnerTaskMessage, now: number, opts: TopicOptions = { enabled: false, available: false }):
  { kind: 'keep'; reason: TopicBypass } | { kind: 'eligible'; taskId: number; revision: number } {
  const keep = (reason: TopicBypass) => ({ kind: 'keep' as const, reason });
  if (m.source !== 'composer' || m.reply || m.quote || m.quoted) return keep('reply-or-action');
  // A screenshot with a line about something else is judged by its words (:  got 「垃圾读得慢」 with a
  // screenshot); a file alone says nothing to judge.
  if (m.attachments?.length && !m.text.trim()) return keep('attachment-only');
  if (m.text.startsWith('/')) return keep('slash-command');
  if (/^(?:继续|接着做|接着|continue|go on)[\s。！!，,.]*$/iu.test(m.text.trim())) return keep('continuation');
  if (!opts.enabled) return keep('disabled');
  const task = store.agentTask(m.taskId), logical = `task:${m.taskId}`;
  if (!task || !['idle', 'running'].includes(task.status)) return keep('unavailable');
  // Only an open question or approval card holds the words back: typed while one waits, they answer it. A report that
  // asked (要你定/要你做) does not: a task left asking for hours is where the owner comes back with something else
  //, and the classifier sees that report; 30 judgments on asks, every answer kept ( 实测).
  if (store.hasPendingAgentDecisions(now, logical, true) || standInWaiting(store, task.machine, m.taskId, now)) return keep('owner-wait');
  if (taskLock(store.db, m.taskId)) return keep('locked');
  if (store.agentQueueHeld(logical) || task.seat && opts.pausedSeats?.has(task.seat)) return keep('paused');
  // A task running on the owner's other computer is judged here like one of this Mac's ( 复查: 31 of 45 typed
  // messages went to such tasks). The owner can only be answering what Heya shows, and Heya shows this daemon's
  // copies: its reports and its stand-in cards (standInWaiting), a new card voiding the judgment (approvals.ts). A task
  // this Mac runs for the other computer is the other's to judge.
  if (task.machine && !isPeerMachine(task.machine) || store.hostedForOther(m.taskId)) return keep('remote');
  const privacy = privacyOptions(store);
  if (privateTask(store, m.taskId) || localOnly(task.cwd, privacy.localOnly)) return keep('private');
  if (!opts.available) return keep('unavailable');
  const material = topicMaterial(store, m.taskId);
  if (![material.taskStart, material.recentReport, material.recentOwnerTurn].some(Boolean)) return keep('missing-context');
  if ([m.text, ...Object.values(material)].some(value => value && scanText(value, { ...privacy, allow: [] }).length)) return keep('private');
  return { kind: 'eligible', taskId: m.taskId, revision: Number(store.prepare("SELECT COALESCE(MAX(seq),0) AS revision FROM task_topic_routes WHERE taskId=?").get(m.taskId)?.revision ?? 0) };
}

// From receipt to verdict, including the wait for a worker. The small model answers in 1.2–1.8s and now and then in 3s;
// at 2s a third of real messages timed out ( 实测), so they never split. classifyLabel caps a call at 5s anyway.
export const TOPIC_BUDGET_MS = 5000;

// Gives back the files a held receipt reserved. A withdrawal returns them as an ordinary one does (clock from upload);
// a child taking them over passes `now`, so a file reserved just inside its first day is not judged by upload age ( 复核).
export function releaseHeldAttachments(store: Store, requestId: string, handOverAt: number | null = null): void {
  store.prepare('UPDATE app_attachments SET usedBy=NULL,usedAt=? WHERE usedBy=?').run(handOverAt, requestId);
}

// `fresh`: the words are being accepted right now, so a bad file is the sender's 409, not a held file gone stale.
export function settleTopicOriginal(store: Store, row: TopicRow, now: number, fresh = false): Extract<TopicResolution, { kind: 'original' | 'withdrawn' }> {
  const m = JSON.parse(row.input!) as OwnerTaskMessage;
  // A task ended without passing setAgentTaskStatus (bindLocalTask's bare UPDATE) still has the words: they
  // go in and end as a close leaves queued words, shown on its page, not sent by a reopen. Only a task gone altogether
  // withdraws them; nothing throws, or restart recovery fails.
  const task = store.agentTask(m.taskId);
  if (!task) {
    store.prepare("UPDATE task_topic_routes SET state='withdrawn' WHERE seq=?").run(row.seq);
    releaseHeldAttachments(store, m.requestId);
    return { kind: 'withdrawn' };
  }
  if (task.status !== 'running' && task.status !== 'idle') {
    store.prepare("UPDATE task_topic_routes SET state='original',input=NULL,finalRequestId=requestId WHERE seq=?").run(row.seq);
    const request = (content: string, files?: string[]) => ({ requestId: m.requestId, logical: `task:${m.taskId}`, destination: task.outlet,
      replyTo: `task:${m.taskId}`, content, origin: 'owner' as const, originalText: m.text, provenance: { kind: 'owner' as const },
      inbound: { attachments: files ?? [], deviceId: m.deviceId } });
    try { store.transaction(() => store.enqueueAgentRequest(request(m.text, m.attachments), now)); }
    catch (error) {
      if (!(error instanceof AttachmentError)) throw error;
      releaseHeldAttachments(store, m.requestId);
      store.enqueueAgentRequest(request(`${m.text}\n（这条消息带的附件已失效，没能一起送到。）`), now);
    }
    // As a close leaves what was queued (abandonAgentRequests): on its page, not sent by a reopen.
    store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason='abandoned',uncertainSource=NULL,updatedAt=? WHERE requestId=? AND status='queued'")
      .run(now, m.requestId);
    return { kind: 'original', requestId: m.requestId };
  }
  // Clear the barrier first. sendAgentTask can enqueue another request on this same logical.
  store.prepare("UPDATE task_topic_routes SET state='original',input=NULL,finalRequestId=requestId WHERE seq=?").run(row.seq);
  let sent: boolean;
  try { sent = store.transaction(() => store.sendAgentTask(m.taskId, m.text, now, m)); }
  catch (error) {
    if (fresh || !(error instanceof AttachmentError)) throw error;
    // A file gone or expired while held (the daemon down a day): the words still go, saying so, and never stick here
    // or stop restart recovery.
    releaseHeldAttachments(store, m.requestId);
    const { attachments: _gone, ...words } = m;
    const text = `${m.text}\n（这条消息带的附件已失效，没能一起送到。）`;
    sent = store.sendAgentTask(m.taskId, text, now, { ...words, text });
  }
  if (!sent) throw new Error('Pending task message no longer has an open task');
  const child = store.agentTask(m.taskId);
  if (child?.parent) toldChild(store, child, m.text, now);
  return { kind: 'original', requestId: m.requestId };
}

// `abandon`: the task is closing on another computer, where no local close abandons its queue (router closeTask does
// here): the words go in and end as such a close leaves queued words, on its page, not sent by a reopen ( 复核).
export function flushTaskTopics(store: Store, taskId: number, now: number, abandon = false): void {
  const [row] = pendingTopics(store, taskId);
  if (!row) return;
  settleTopicOriginal(store, row, now);
  if (abandon) store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason='abandoned',uncertainSource=NULL,updatedAt=? WHERE requestId=? AND status='queued'")
    .run(now, row.requestId);
}

export function acceptOwnerTaskMessage(store: Store, m: OwnerTaskMessage, now: number, opts?: TopicOptions):
  { requestId: string; topic?: string } | { error: 'not-found' | 'task-state' | 'task-safeguarded' } {
  return store.transaction(() => {
    const { requestId, taskId } = m;
    if (topicMessage(store, requestId) || store.hasRequest(requestId) || store.agentRequest(requestId)) return { requestId };
    const task = store.agentTask(taskId);
    if (!task) return { error: 'not-found' };
    if (task.status !== 'running' && task.status !== 'idle') return { error: 'task-state' };
    const safeguard = taskSafeguard(store.db, taskId);
    if (safeguard) {
      if (m.source === 'action') return { error: 'task-safeguarded' };
      clearTaskSafeguard(store, taskId);
      if (isPeerMachine(task.machine)) store.metadata(safeguardResumeKey(requestId), safeguard.source);
    }
    const [previous] = pendingTopics(store, taskId);
    let gate: ReturnType<typeof readTopicGate> | undefined;
    if (!previous && !safeguard) {
      try { gate = readTopicGate(store, m, now, opts); }
      catch { /* Failed preparation conservatively uses the original queue. */ }
    }
    // Why it was or was not judged, for the log line only (never the words): 「这句为什么没分出去」 is answerable.
    const topic = previous ? 'behind-pending' : !gate ? 'gate-error' : gate.kind === 'eligible' ? 'judge' : gate.reason;
    const eligible = gate?.kind === 'eligible';
    // Held words still answer a bad file at once (409 attachment), and keep their files: reserved to this receipt, no
    // other message can use them meanwhile. The original queue uses them under the same ID; a child is handed them.
    if (eligible && m.attachments?.length) store.useAppAttachments(requestId, { attachments: m.attachments, deviceId: m.deviceId }, now);
    // The earlier receipt is settled before allocating the next admission or enqueueing it.
    if (previous) settleTopicOriginal(store, previous, now);
    store.prepare(`INSERT INTO task_topic_routes(requestId,taskId,createdAt,deadlineAt,revision,attemptId,input,eligible,state)
      VALUES (?,?,?,?,?,?,?,?,'pending')`).run(requestId, taskId, now, now + TOPIC_BUDGET_MS, gate?.kind === 'eligible' ? gate.revision : 0, randomUUID(), JSON.stringify(m), Number(eligible));
    if (!eligible) settleTopicOriginal(store, topicMessage(store, requestId)!, now, true);
    return { requestId, topic };
  });
}

export function topicQueueAction(store: Store, id: number, withdraw: boolean, now: number, canSend = true) {
  if (id <= QUEUE_OFFSET) return;
  return store.transaction(() => {
    const row = store.prepare('SELECT * FROM task_topic_routes WHERE seq=?').get(id - QUEUE_OFFSET) as TopicRow | undefined;
    if (!row || row.state === 'withdrawn') return { kind: 'missing' as const };
    if (row.state === 'child') return { kind: 'sent' as const };
    if (row.state === 'original') return { kind: 'original' as const, requestId: row.requestId };
    if (!withdraw && !canSend) return { kind: 'busy' as const };
    if (!withdraw) {
      const settled = settleTopicOriginal(store, row, now);
      return settled.kind === 'withdrawn' ? { kind: 'missing' as const } : settled;
    }
    const { text, attachments } = JSON.parse(row.input!) as OwnerTaskMessage;
    store.prepare("UPDATE task_topic_routes SET state='withdrawn',input=NULL WHERE seq=?").run(row.seq);
    releaseHeldAttachments(store, row.requestId);
    return { kind: 'withdrawn' as const, text, attachments: attachments ?? [] };
  });
}
