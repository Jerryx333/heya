import { bindWaitCard } from './task-wait-cards.ts';
import { invalidateTaskTopics } from './task-topic-routes.ts';
import { ownerPattern } from '../agent/personal.ts';
import { say } from '../l10n/index.ts';
import { randomBytes } from 'node:crypto';
import { APP_OUTLET, channelOf, chunkLimit, isOwnerPrivate } from '../channels/outlet.ts';
import type { OutboundAction } from '../channels/types.ts';
import { split } from '../outbox/split.ts';
import { redact, redactValue } from '../security/redact.ts';
import { argsDigest, NO_APPROVAL_DEADLINE, OWN_APPROVAL, parseApprovalText, type Approval } from './approval.ts';
import { fullArgs } from './full-args.ts';
import type { Store } from './index.ts';
// How a decision came about: the owner on Discord (a button, a quoted reply or
// plain typing) or in the App, its time running out, or heya itself (the waiting
// hook went away, the daemon restarted, /stop).
export type DecisionVia = 'discord' | 'app' | 'timeout' | 'system';
// An approval's final result. voided: its hook stopped waiting (disconnected,
// timed out, restarted), or it was approved and never used.
export type ApprovalOutcome = 'approved' | 'rejected' | 'expired' | 'voided';
// answered: one item; expired, voided and ended: the whole question, for every
// item still open. ended: the owner's new message interrupted the turn that
// asked (docs/design.md「防误操作」); answering it again is a new message.
export type QuestionOutcome = 'answered' | 'expired' | 'voided' | 'ended';
// What the owner typed, in a result: one line of at most 200 code points.
const gist = (text: string): string => Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 200).join('');
// The line a decided approval shows, in its decision event and on its message.
export function approvalResult(status: ApprovalOutcome, reason?: string, wasApproved = false): string {
  if (status === 'approved') return say().approvalApproved;
  if (status === 'rejected') return reason && gist(reason) ? say().approvalDeniedReason(gist(reason)) : say().approvalDenied;
  if (wasApproved) return say().approvalNoLongerWaiting;
  return status === 'expired' ? say().approvalExpired : say().approvalUnanswered;
}
// The line a decided question shows; answer is the summary of an answered item.
export function questionResult(status: QuestionOutcome, answer = ''): string {
  return status === 'answered' ? say().questionAnswered(answer) : status === 'expired' ? say().questionExpired
    : status === 'ended' ? say().questionEndedReply : say().questionEnded;
}
// Discord's limit for one message.
const MESSAGE_LIMIT = 2000;
// A decided approval or question message: what was asked, a blank line, the
// result. The original is shortened so that the whole fits in one Discord
// message and the result is never cut. A button press shows this at once and
// the outbox edit of the message writes it again.
export function decidedMessage(original: string, result: string): string {
  const tail = `\n\n${redact(result)}`;
  let head = redact(original);
  if (head.length + tail.length > MESSAGE_LIMIT) {
    head = head.slice(0, Math.max(0, MESSAGE_LIMIT - tail.length - 1)).replace(/[\uD800-\uDBFF]$/, '');
    head += '…';
  }
  return `${head}${tail}`.slice(0, MESSAGE_LIMIT);
}
// A typed decision or answer came from the outlet it was typed in.
const typedVia = (outlet: string): DecisionVia => outlet === APP_OUTLET ? 'app' : 'discord';
export type QuestionOption = { label: string; description?: string; recommended?: true };
// For a plan, the single item's question holds the plan text and has no options.
export type AgentQuestionItem = { question: string; header?: string; options: QuestionOption[]; multiSelect: boolean };
export type QuestionAnswer = { selected: number[]; done: boolean; text?: string; decision?: 'approve' | 'revise' };
export type AgentQuestion = {
  id: string; callId: string; logical: string; destination: string; kind: 'ask' | 'plan';
  questions: AgentQuestionItem[]; answers: QuestionAnswer[]; status: 'pending' | 'answered' | 'expired' | 'ended';
  createdAt: number; expiresAt: number; answeredAt: number | null;
};
export type NewAgentQuestion = Pick<AgentQuestion, 'callId' | 'logical' | 'destination' | 'kind' | 'questions'> & { retryPrompt?: string };
const QUESTION_DONE = '已过期或已处理';
function questionContent(question: Pick<AgentQuestion, 'kind' | 'questions'>, index: number, minutes: number | undefined): string {
  const item = question.questions[index];
  if (question.kind === 'plan') return `heya 拟好了计划，等你批准（${minutes === undefined ? '不过期' : `${minutes} 分钟内有效`}）。也可以引用这条消息写下意见，让它继续规划。\n\n${item.question}`;
  const head = question.questions.length > 1 ? `heya 提问 ${index + 1}/${question.questions.length}` : 'heya 提问';
  const lines = [`${head}${item.header ? `（${item.header}）` : ''}：${item.question}`,
    ...item.options.map((option, n) => `${n + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}`)];
  const how = !item.options.length ? '请引用这条消息用文字回答' : item.multiSelect ? '可多选，选好后按「完成」；也可以引用这条消息用文字回答'
    : '点按钮选择，或引用这条消息用文字回答';
  return `${lines.join('\n')}\n（${how}，${minutes === undefined ? '不过期' : `${minutes} 分钟内有效`}）`;
}
function questionActions(question: Pick<AgentQuestion, 'id' | 'kind' | 'questions'>, index: number, selected: number[] = []): OutboundAction[] {
  const prefix = `q:${question.id}:${index}`;
  if (question.kind === 'plan') return [{ id: `${prefix}:approve`, label: '批准', style: 'success' }, { id: `${prefix}:revise`, label: '继续规划', style: 'secondary' }];
  const item = question.questions[index];
  return [...item.options.map((option, n): OutboundAction => ({ id: `${prefix}:${n}`,
    label: `${selected.includes(n) ? '✓ ' : ''}${option.label}`.slice(0, 80), style: selected.includes(n) ? 'primary' : 'secondary' })),
  ...(item.multiSelect && item.options.length ? [{ id: `${prefix}:done`, label: '完成', style: 'success' as const }] : [])];
}
// Approvals and the agents' questions (docs/design/core.md「审批」): creating, deciding, answering
// and ending them, with their decision events and message edits, as Store's methods of the same names.
// Inside the caller's transaction, once per change of an approval or question: the decision event, on an owner outlet only.
export function writeDecisionEvent(store: Store, key: string, outlet: string, text: string, data: Record<string, unknown>, now: number): void {
  if (store.eventOutlets && isOwnerPrivate(outlet, store.eventOutlets)) store.writeEvent(key, 'decision', outlet, null, redact(text), data, now);
}
// The row a decision changes: the last chunk of the message, which carries the buttons.
export function decisionTarget(store: Store, source: string): { id: number; sourceReplyId: string; toUser: string; content: string } | undefined {
  return store.prepare('SELECT id,sourceReplyId,toUser,content FROM outbox WHERE sourceReplyId=? ORDER BY chunk DESC LIMIT 1').get(source) as
    { id: number; sourceReplyId: string; toUser: string; content: string } | undefined;
}
// Inside the caller's transaction: a message on a Discord outlet becomes what
// was asked plus the result, without buttons, through an edit queued in
// outbox_edits (one message, no out event; its source makes a retry write
// nothing). The App draws its cards from the decision events instead.
// Returns the decided message.
export function queueEdit(store: Store, target: { id: number; sourceReplyId: string; toUser: string; content: string }, status: string, result: string, now: number): string {
  const content = decidedMessage(target.content, result);
  if (channelOf(target.toUser) !== 'discord') return content;
  store.prepare('INSERT OR IGNORE INTO outbox_edits(sourceReplyId,targetId,toUser,content,createdAt) VALUES (?,?,?,?,?)')
    .run(`edit:${target.sourceReplyId}:${status}`, target.id, target.toUser, content, now);
  return content;
}
// The message of an outbox source as its latest decision left it, if one did:
// what a late or repeated button press shows, the same as its edit.
export function decidedContent(store: Store, source: string): string | undefined {
  const row = store.prepare(`SELECT content FROM outbox_edits WHERE targetId=
    (SELECT id FROM outbox WHERE sourceReplyId=? ORDER BY chunk DESC LIMIT 1) ORDER BY id DESC LIMIT 1`).get(source);
  return row ? String(row.content) : undefined;
}
// Inside the caller's transaction, after an approval's status changed.
export function approvalDecided(store: Store, id: string, status: ApprovalOutcome, via: DecisionVia, now: number, wasApproved = false, reason?: string): void {
  // The message names the outlet; without one there is nothing to show.
  const target = store.decisionTarget(`approval:${id}`);
  if (!target) return;
  const text = approvalResult(status, reason, wasApproved);
  writeDecisionEvent(store, `decision:approval:${id}:${status}`, target.toUser, text, { target: 'approval', targetId: id, status, via }, now);
  queueEdit(store, target, status, text, now);
}
// pending or approved → expired, for the given rows (read in this transaction):
// past expiresAt that is the timeout, otherwise the hook is gone. An approved
// approval never used is voided either way.
export function endApprovals(store: Store, rows: { id: string; status: string }[], ending: 'expired' | 'voided', via: DecisionVia, now: number): void {
  for (const row of rows) approvalDecided(store, row.id, row.status === 'approved' ? 'voided' : ending, via, now, row.status === 'approved');
}
// The owner's answer to one item, as its result shows it: the chosen labels,
// the typed words, or what became of a plan.
export function answerSummary(store: Store, question: AgentQuestion, index: number): string {
  // What Heya shows keeps the words, not where a picture sent with them lies on the Mac.
  const answer = question.answers[index], item = question.questions[index], words = answer.text?.replace(new RegExp(`^\\[${ownerPattern()}发来的(?:图片|文件)\\] .*$`, 'gm'), '').trim();
  if (question.kind === 'plan') return answer.decision === 'approve' ? say().questionPlanApproved : say().questionPlanRevise(words && gist(words));
  if (words !== undefined) return gist(words);
  return answer.selected.map(n => item.options[n].label).join('、');
}
// Inside the caller's transaction, once an item is answered. Returns its decided message.
export function questionItemAnswered(store: Store, question: AgentQuestion, index: number, via: DecisionVia, now: number): string | undefined {
  const answer = answerSummary(store, question, index), text = questionResult('answered', answer);
  writeDecisionEvent(store, `decision:question:${question.id}:${index}:answered`, question.destination, text,
    { target: 'question', targetId: question.id, index, status: 'answered', via, answer: redact(answer) }, now);
  const target = store.decisionTarget(`question:${question.id}:${index}`);
  return target && queueEdit(store, target, 'answered', text, now);
}
// Inside the caller's transaction: a pending question ends unanswered. One
// event for the whole question; every item still open shows the result.
// expired and voided are kept as expired; ended (the turn was interrupted) as
// itself, so that it can be answered again as a new message. False when it
// was not pending.
export function endQuestion(store: Store, question: AgentQuestion, status: 'expired' | 'voided' | 'ended', via: DecisionVia, now: number): boolean {
  if (store.prepare("UPDATE agent_questions SET status=? WHERE id=? AND status='pending'")
    .run(status === 'ended' ? 'ended' : 'expired', question.id).changes !== 1) return false;
  const text = questionResult(status);
  writeDecisionEvent(store, `decision:question:${question.id}:all:${status}`, question.destination, text,
    { target: 'question', targetId: question.id, status, via }, now);
  question.answers.forEach((answer, index) => {
    const target = answer.done ? undefined : store.decisionTarget(`question:${question.id}:${index}`);
    if (target) queueEdit(store, target, status, text, now);
  });
  return true;
}
// The task whose session made an agent hook call (`agent:<session row>:…`), if any.
export function taskOfCall(store: Store, callId: string): number | undefined {
  // A card standing in for one on the computer a task moved to (computers/handoff.ts): `peer:<device>:<task>:<its id>`.
  const moved = /^peer:[^:]+:([1-9]\d*):/.exec(callId);
  if (moved) return Number(moved[1]);
  const triage = /^triage:([1-9]\d*):/.exec(callId);
  if (triage) return Number(triage[1]);
  const row = /^agent:(\d+):/.exec(callId);
  const task = row ? /^task:([1-9]\d*)$/.exec(store.agentSession(Number(row[1]))?.logical ?? '') : null;
  return task ? Number(task[1]) : undefined;
}
export function approval(store: Store, id: string): Approval | undefined { return store.prepare('SELECT * FROM approvals WHERE id=?').get(id) as Approval | undefined; }
export function approvalForCall(store: Store, callId: string): Approval | undefined { return store.prepare('SELECT * FROM approvals WHERE callId=?').get(callId) as Approval | undefined; }
// Approvals asked by a logical session's agents, oldest first (`heya history trace`).
export function approvalsOf(store: Store, logical: string): Approval[] {
  return store.prepare(`SELECT * FROM approvals WHERE callId LIKE 'agent:%' AND ${OWN_APPROVAL} ORDER BY createdAt`).all(logical) as Approval[];
}
type ApprovalDetails = {
  summary?: string; label?: string; why?: string; preview?: string; splitMessage?: boolean;
  command?: string; detail?: string; completeDetail?: boolean; noDeadline?: boolean;
  retry?: { digest?: string; logical: string; destination: string; command: string; context?: string; schedule?: { ownerWords: string | null } };
};

export function createApproval(store: Store, callId: string, tool: string, args: Record<string, unknown>, owner: string, ttlMs: number, now = Date.now(),
  message?: (preview: string) => string, details?: ApprovalDetails): Approval {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const row = insertApproval(store, callId, tool, args, owner, ttlMs, now, message, details);
    store.db.exec('COMMIT');
    return row;
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
}
export function insertApproval(store: Store, callId: string, tool: string, args: Record<string, unknown>, owner: string, ttlMs: number, now = Date.now(),
  message?: (preview: string) => string, details?: ApprovalDetails): Approval {
  const digest = details?.retry?.digest ?? argsDigest(args);
  const short = (value: string, limit = 120) => Array.from(redact(value)).slice(0, limit).join('');
  // The App card never shows JSON: a light-mode call without a laid-out preview gets its
  // command by itself and one line per other argument.
  const light = details?.preview === undefined ? Object.entries(redactValue(args) as Record<string, unknown>) : [];
  const command = details?.command ?? light.find(([key, value]) => key === 'command' && typeof value === 'string')?.[1] as string | undefined;
  const rest = light.filter(([key]) => key !== 'command' || command === undefined).slice(0, 6)
    .map(([key, value]) => short(`${key}：${(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)).replace(/\s+/gu, ' ')}`));
  const detail = details?.detail ?? (rest.length ? rest.join('\n') : undefined);
  // The whole of what goes out (a mail's body, a post's text), so the owner can read all of it before approving.
  const full = fullArgs(redactValue(args) as Record<string, unknown>);
  let row = store.approvalForCall(callId);
  if (!row) {
    const id = randomBytes(16).toString('hex');
    const shown = redact(details?.preview ?? JSON.stringify(redactValue(args)));
    let preview = shown.slice(0, 500);
    if (/[\uD800-\uDBFF]$/.test(preview) && /[\uDC00-\uDFFF]/.test(shown[500] ?? '')) preview = preview.slice(0, -1);
    const expiresAt = details?.retry || details?.noDeadline ? NO_APPROVAL_DEADLINE : now + ttlMs;
    if (details?.retry) store.metadata(`approval-retry:${id}`, { ...details.retry, command: redact(details.retry.command) });
    store.prepare("INSERT INTO approvals VALUES (?,?,?,?,?,'pending',?,?,NULL,NULL)")
      .run(id, callId, tool, digest, preview, now, expiresAt);
    const content = message ? message(preview) : `审批请求：${tool}\n参数：${preview}\n${expiresAt === NO_APPROVAL_DEADLINE ? '审批不过期。' : `60 分钟内有效（当前有效期 ${ttlMs / 60000} 分钟）。`}批准请向 file inbox 写入一行：\n${JSON.stringify({ type: 'approval', approvalId: id, decision: 'approve', authorId: owner })}\n拒绝请将 decision 改为 reject。`;
    const text = redact(content);
    // Schedule cards can include 1500 action characters plus owner words.
    // Keep all text through the normal outlet splitter, buttons on the last chunk.
    const parts = details?.splitMessage ? split(text, chunkLimit(owner)) : [text];
    const insert = store.prepare('INSERT INTO outbox(sourceReplyId,toUser,content,replyTo,chunk,chunks,approvalId,createdAt) VALUES (?,?,?,?,?,?,?,?)');
    parts.forEach((part, index) => insert.run(`approval:${id}`, owner, part, `approval:${id}`, index, parts.length,
      index === parts.length - 1 ? id : null, now));
    const task = store.taskOfCall(callId);
    if (task !== undefined) {
      if (!details?.retry && callId.startsWith('agent:')) bindWaitCard(store, id, `task:${task}`);
      invalidateTaskTopics(store.db, task);
    }
    store.writeOutEvent(`approval:${id}`, owner, text, 'approval', now,
      { approval: { id, tool: redact(tool), preview,
        ...(details?.summary === undefined ? {} : { summary: short(details.summary) }),
        ...(details?.label === undefined ? {} : { label: short(details.label) }),
        ...(details?.why === undefined ? {} : { why: short(details.why, 200) }),
        ...(command === undefined ? {} : { command: short(command.trim(), 2000) }),
        // A full habits comparison can contain two 4000-point texts plus a prefix per line.
        ...(detail === undefined ? {} : { detail: short(detail, details?.completeDetail ? 24_010 : 1000) }), ...(full ? { full } : {}), ...(expiresAt === NO_APPROVAL_DEADLINE ? {} : { expiresAt }), ...(task === undefined ? {} : { task }) } });
    row = store.approval(id)!;
  }
  return row;
}
// Void a waiting approval whose caller is gone (hook disconnected or timed out).
export function voidApproval(store: Store, id: string, now = Date.now()): void {
  store.transaction(() => {
    const row = store.approval(id);
    if (!row || (row.status !== 'pending' && row.status !== 'approved')) return;
    store.prepare("UPDATE approvals SET status='expired' WHERE id=? AND status IN ('pending','approved')").run(id);
    store.endApprovals([row], 'voided', 'system', now);
  });
}
// Agent hook calls do not survive a daemon restart; their approvals must not either.
export function voidAgentApprovals(store: Store, logical?: string, now = Date.now()): number {
  const scope = `callId LIKE 'agent:%' AND status IN ('pending','approved')${logical === undefined ? ` AND expiresAt!=${NO_APPROVAL_DEADLINE}` : ` AND ${OWN_APPROVAL}`}`;
  const args = logical === undefined ? [] : [logical];
  return store.transaction(() => {
    const rows = store.prepare(`SELECT id,status FROM approvals WHERE ${scope} ORDER BY rowid`).all(...args) as { id: string; status: string }[];
    if (!rows.length) return 0;
    const changes = Number(store.prepare(`UPDATE approvals SET status='expired' WHERE ${scope}`).run(...args).changes);
    store.endApprovals(rows, 'voided', 'system', now);
    return changes;
  });
}
// Pending cards still need their original event and message for display and decisions.
export const pendingApprovalMessages = `
  SELECT 'approval:'||id AS source FROM approvals WHERE status='pending' AND expiresAt=${NO_APPROVAL_DEADLINE}
  UNION ALL
  SELECT sourceReplyId FROM outbox JOIN agent_questions q ON sourceReplyId GLOB 'question:'||q.id||':*'
    WHERE q.status='pending' AND q.expiresAt=${NO_APPROVAL_DEADLINE}`;

export function pruneApprovals(store: Store, cutoff: number): void {
  store.prepare(`DELETE FROM approvals WHERE status!='pending' AND (CASE WHEN expiresAt=${NO_APPROVAL_DEADLINE} THEN COALESCE(decidedAt,createdAt) ELSE createdAt END)<?`).run(cutoff);
  store.prepare(`DELETE FROM agent_questions WHERE status!='pending' AND expiresAt=?
    AND callId LIKE 'agent:%' AND COALESCE(answeredAt,createdAt)<?`).run(NO_APPROVAL_DEADLINE, cutoff);
  store.db.exec(`DELETE FROM metadata WHERE
    key GLOB 'approval-retry:*' AND substr(key,16) NOT IN (SELECT id FROM approvals)
    OR key GLOB 'approval-retry-used:*' AND NOT EXISTS (SELECT 1 FROM approvals WHERE id=json_extract(metadata.value,'$'))
    OR key GLOB 'permission-used:*' AND substr(key,17) NOT IN (SELECT id FROM agent_questions)
    OR key GLOB 'permission-retry:*' AND substr(key,18) NOT IN (SELECT id FROM agent_questions)`);
}

export function expireApprovals(store: Store, now = Date.now()) {
  const due = "status IN ('pending','approved') AND expiresAt<=?";
  // Every use checks first; most find nothing to expire and write nothing.
  if (!store.prepare(`SELECT 1 FROM approvals WHERE ${due} LIMIT 1`).get(now)) return;
  store.transaction(() => {
    const rows = store.prepare(`SELECT id,status FROM approvals WHERE ${due} ORDER BY rowid`).all(now) as { id: string; status: string }[];
    store.prepare(`UPDATE approvals SET status='expired' WHERE ${due}`).run(now);
    store.endApprovals(rows, 'expired', 'timeout', now);
  });
}
export function expireApproval(store: Store, id: string, now = Date.now()) {
  store.transaction(() => {
    const row = store.approval(id);
    if (!row || (row.status !== 'pending' && row.status !== 'approved') || row.expiresAt > now) return;
    store.prepare("UPDATE approvals SET status='expired' WHERE id=? AND status IN ('pending','approved') AND expiresAt<=?").run(id, now);
    store.endApprovals([row], 'expired', 'timeout', now);
  });
}
// via: where the owner decided (a Discord button by default; the App's card in phase 2).
export function decideApproval(store: Store, id: unknown, decision: unknown, author: unknown, owner: string, now = Date.now(), reason?: string, via: DecisionVia = 'discord'): boolean {
  if (author !== owner || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || (decision !== 'approve' && decision !== 'reject')) return false;
  return store.transaction(() => {
    const row = store.approval(id);
    if (row && row.expiresAt <= now) store.expireApproval(id, now);
    const changed = store.prepare("UPDATE approvals SET status=?,decidedAt=?,decidedBy=? WHERE id=? AND status='pending' AND expiresAt>?")
      .run(decision === 'approve' ? 'approved' : 'rejected', now, owner, id, now).changes === 1;
    if (changed && decision === 'approve' && row?.tool === 'privacy-free'
      && store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='privacy_consents'").get())
      store.prepare('UPDATE privacy_consents SET accepted=1 WHERE callId=?').run(row.callId);
    const why = decision === 'reject' && reason ? redact(reason) : undefined;
    if (changed && why) store.prepare('INSERT OR REPLACE INTO approval_reasons VALUES (?,?)').run(id, why);
    if (changed) {
      approvalDecided(store, id, decision === 'approve' ? 'approved' : 'rejected', via, now, false, why);
      const retry = row?.expiresAt === NO_APPROVAL_DEADLINE
        ? store.readMetadata(`approval-retry:${id}`) as { logical: string; destination: string; command: string } | undefined
        : undefined;
      if (retry) store.enqueueAgentRequest({ requestId: `approval-retry:${id}`, logical: retry.logical, destination: retry.destination,
        replyTo: retry.logical, content: `[heya 审批结果] ${decision === 'approve' ? '老板已批准，请原样重新执行' : '老板拒绝了'}：${retry.command}${why ? `\n拒绝理由：${why}` : ''}` }, now);
    }
    return changed;
  });
}
// Where the owner decided this approval, once decided.
export function approvalVia(store: Store, id: string): DecisionVia | undefined {
  const row = store.prepare("SELECT json_extract(data,'$.via') via FROM conversation_events WHERE kind='decision' AND json_extract(data,'$.target')='approval' AND json_extract(data,'$.targetId')=? ORDER BY id DESC LIMIT 1").get(id);
  return row?.via == null ? undefined : String(row.via) as DecisionVia;
}
export function approvalReason(store: Store, id: string): string | undefined {
  const row = store.prepare('SELECT reason FROM approval_reasons WHERE id=?').get(id);
  return row ? String(row.reason) : undefined;
}
// The approval message as sent, so a decided message can still show what was asked.
export function approvalMessage(store: Store, id: string): string | undefined {
  const rows = store.prepare('SELECT content FROM outbox WHERE sourceReplyId=? ORDER BY chunk').all(`approval:${id}`);
  return rows.length ? rows.map(row => String(row.content)).join('') : undefined;
}
// A typed decision counts only as a quoted reply to the approval message, in
// the outlet that shows it (owner decision 2026-10-22): a bare 「批准」 is a
// new message even when exactly one approval waits there.
// via: the outlet's own (the App's for `app`, otherwise Discord) unless given.
export function decideApprovalByText(store: Store, outlet: string, author: string, owner: string, text: string, replyToId?: string, now = Date.now(),
  via: DecisionVia = typedVia(outlet)): 'approve' | 'reject' | undefined {
  const parsed = author === owner ? parseApprovalText(text) : undefined;
  if (!parsed || !replyToId) return;
  const ids = store.prepare('SELECT approvalId FROM outbox WHERE platformId=? AND toUser=? AND approvalId IS NOT NULL LIMIT 1')
    .all(replyToId, outlet).map(row => String(row.approvalId));
  return ids.length === 1 && store.decideApproval(ids[0], parsed.decision, author, owner, now, parsed.reason, via) ? parsed.decision : undefined;
}
export function useApproval(store: Store, callId: string, tool: string, args: Record<string, unknown>, now = Date.now()): boolean {
  store.expireApprovals(now);
  return store.prepare("UPDATE approvals SET status='used' WHERE callId=? AND tool=? AND argsDigest=? AND status='approved' AND expiresAt>?")
    .run(callId, tool, argsDigest(args), now).changes === 1;
}
export function agentQuestion(store: Store, id: string): AgentQuestion | undefined {
  const row = store.prepare('SELECT * FROM agent_questions WHERE id=?').get(id) as Record<string, unknown> | undefined;
  if (!row) return;
  return { ...row, questions: JSON.parse(String(row.questions)), answers: JSON.parse(String(row.answers)) } as AgentQuestion;
}
// One outbox message per question, so a quoted reply maps to exactly one of them.
export function createAgentQuestion(store: Store, input: NewAgentQuestion, ttlMs: number | undefined, now = Date.now()): AgentQuestion {
  const id = randomBytes(16).toString('hex'), minutes = ttlMs === undefined ? undefined : Math.max(1, Math.round(ttlMs / 60_000));
  const expiresAt = ttlMs === undefined ? NO_APPROVAL_DEADLINE : now + ttlMs;
  const questions = redactValue(input.questions);
  // Its own transaction, or a savepoint in a caller's (a stand-in made with its mapping, computers/handoff-asks.ts).
  store.transaction(() => {
    store.prepare("INSERT INTO agent_questions VALUES (?,?,?,?,?,?,?,'pending',?,?,NULL)").run(id, input.callId, input.logical,
      input.destination, input.kind, JSON.stringify(questions), JSON.stringify(questions.map(() => ({ selected: [], done: false }))), now, expiresAt);
    if (input.retryPrompt !== undefined) store.metadata(`permission-retry:${id}`, input.retryPrompt);
    if (ttlMs !== undefined && input.callId.startsWith('agent:')) bindWaitCard(store, id, input.logical);
    if (input.logical.startsWith('task:')) invalidateTaskTopics(store.db, Number(input.logical.slice(5)));
    const question = { id, kind: input.kind, questions };
    questions.forEach((item, index) => {
      const source = `question:${id}:${index}`;
      // One out event per item; the App draws each one's card from it.
      store.writeOutbox(source, { to: input.destination, content: questionContent(question, index, minutes), replyTo: source,
        chunk: 0, chunks: 1, actions: questionActions(question, index) }, now, 'question',
        { question: { id, index, kind: input.kind, item, ...(ttlMs === undefined ? {} : { expiresAt }) } });
    });
  });
  return store.agentQuestion(id)!;
}
// One item's answer, in a transaction: an item it completes gets its decision
// event and edit (message: its decided message). A question past its time
// expires instead, and nothing is answered.
export function answerQuestion(store: Store, id: string, index: number, now: number, via: DecisionVia,
  update: (answer: QuestionAnswer, question: AgentQuestion) => QuestionAnswer | undefined): { question: AgentQuestion; message?: string } | undefined {
  return store.transaction(() => {
    let question = store.agentQuestion(id);
    if (question?.status === 'pending' && question.expiresAt <= now) {
      store.endQuestion(question, 'expired', 'timeout', now);
      question = undefined;
    }
    const answer = question?.status === 'pending' && index < question.answers.length && !question.answers[index].done
      ? update(question.answers[index], question) : undefined;
    if (!question || !answer) return;
    question.answers[index] = answer;
    const done = question.answers.every(item => item.done);
    store.prepare(`UPDATE agent_questions SET answers=?,status=?,answeredAt=? WHERE id=?`)
      .run(JSON.stringify(question.answers), done ? 'answered' : 'pending', done ? now : null, id);
    if (done) {
      question.status = 'answered'; question.answeredAt = now;
      if (question.expiresAt === NO_APPROVAL_DEADLINE) {
        const plan = question.kind === 'plan', approval = question.answers[0].decision === 'approve';
        const content = plan ? (approval ? '老板已批准，请原样重新提交 ExitPlanMode。' : '老板拒绝了：ExitPlanMode。请继续规划。')
          : '老板已回答，请原样重新调用 AskUserQuestion 读取回答。';
        const retry = store.readMetadata(`permission-retry:${id}`) ?? (plan
          ? `ExitPlanMode ${JSON.stringify({ plan: question.questions[0]?.question })}`
          : `AskUserQuestion ${JSON.stringify({ questions: question.questions })}`);
        store.enqueueAgentRequest({ requestId: `permission-answer:${id}`, logical: question.logical, destination: question.destination,
          replyTo: question.logical, content: `[heya 审批结果] ${content}${!plan || approval ? `\n请逐字重试以下参数：${retry}` : ''}${plan && !approval && answer.text ? `\n意见：${redact(answer.text)}` : ''}` }, now);
        if (plan && !approval) store.metadata(`permission-used:${id}`, true);
      }
    }
    return { question, ...(answer.done ? { message: questionItemAnswered(store, question, index, via, now) } : {}) };
  });
}
// A button press. Returns the edited message, or undefined for a foreign action.
// An answered item shows the same message as its outbox edit.
export function questionAction(store: Store, actionId: unknown, author: unknown, owner: string, now = Date.now(), via: DecisionVia = 'discord'): { content: string; actions: OutboundAction[] } | undefined {
  const match = typeof actionId === 'string' ? /^q:([a-f0-9]{32}):(\d):(\d|done|approve|revise)$/.exec(actionId) : null;
  if (!match || author !== owner) return;
  const [, id, indexText, choice] = match, index = Number(indexText);
  const row = store.prepare("SELECT content FROM outbox WHERE sourceReplyId=? ORDER BY chunk DESC LIMIT 1").get(`question:${id}:${index}`);
  if (!row) return;
  const base = String(row.content);
  const current = store.agentQuestion(id);
  if (choice === 'done' && current?.status === 'pending' && current.expiresAt > now && current.kind === 'ask'
    && current.questions[index]?.multiSelect && !current.answers[index].done && !current.answers[index].selected.length)
    // Nothing selected yet: keep the buttons so the owner can still choose.
    return { content: `${base}\n\n请至少选一项，再按「完成」`, actions: questionActions(current, index) };
  const answered = store.answerQuestion(id, index, now, via, (answer, current) => {
    const item = current.questions[index];
    if (current.kind === 'plan') return choice === 'approve' || choice === 'revise' ? { selected: [], done: true, decision: choice } : undefined;
    if (choice === 'done') return item.multiSelect && answer.selected.length ? { ...answer, done: true } : undefined;
    const option = Number(choice);
    if (!Number.isInteger(option) || option >= item.options.length) return;
    if (!item.multiSelect) return { selected: [option], done: true };
    const selected = answer.selected.includes(option) ? answer.selected.filter(n => n !== option) : [...answer.selected, option].sort();
    return { selected, done: false };
  });
  // Pressed late or twice: what was decided, as its edit shows it; only a
  // message from before decisions were kept falls back to a plain line.
  if (!answered) return { content: store.decidedContent(`question:${id}:${index}`) ?? `${base}\n\n${QUESTION_DONE}`, actions: [] };
  const { question, message } = answered, answer = question.answers[index], item = question.questions[index];
  if (!answer.done) {
    const labels = answer.selected.map(n => item.options[n].label).join('、');
    return { content: `${base}\n\n当前已选：${labels || '（无）'}`, actions: questionActions(question, index, answer.selected) };
  }
  return { content: message ?? decidedMessage(base, questionResult('answered', answerSummary(store, question, index))), actions: [] };
}
// A quoted reply in the question's own outlet answers it with text.
export function answerQuestionByReply(store: Store, platformId: string, outlet: string, author: string, owner: string, text: string, now = Date.now(),
  via: DecisionVia = typedVia(outlet)): boolean {
  if (author !== owner || !text.trim()) return false;
  const row = store.prepare("SELECT sourceReplyId FROM outbox WHERE platformId=? AND sourceReplyId LIKE 'question:%' LIMIT 1").get(platformId);
  const match = row ? /^question:([a-f0-9]{32}):(\d)$/.exec(String(row.sourceReplyId)) : null;
  if (!match || store.agentQuestion(match[1])?.destination !== outlet) return false;
  return store.answerQuestion(match[1], Number(match[2]), now, via, (_, question) => question.kind === 'plan'
    ? { selected: [], done: true, decision: 'revise', text: redact(text) } : { selected: [], done: true, text: redact(text) }) !== undefined;
}
// A plain message answers the question when exactly one unanswered item waits in
// that outlet (owner decision 2026-10-21); a plan takes 批准-words as approval,
// anything else as revision notes. While an approval waits in that outlet, an
// approve or reject word answers no question either: a decision is bound to one
// request, never guessed from free text (owner decision 2026-10-22).
export function answerQuestionByText(store: Store, outlet: string, author: string, owner: string, text: string, now = Date.now(), via: DecisionVia = typedVia(outlet)): boolean {
  if (author !== owner || !text.trim()) return false;
  const decision = parseApprovalText(text)?.decision;
  if (decision && store.prepare("SELECT 1 FROM approvals a JOIN outbox o ON o.approvalId=a.id WHERE o.toUser=? AND a.status='pending' AND a.expiresAt>? LIMIT 1")
    .get(outlet, now)) return false;
  const waiting: { id: string; index: number }[] = [];
  for (const row of store.prepare("SELECT id FROM agent_questions WHERE destination=? AND status='pending' AND expiresAt>?").all(outlet, now)) {
    const question = store.agentQuestion(String(row.id))!;
    question.answers.forEach((answer, index) => { if (!answer.done) waiting.push({ id: question.id, index }); });
  }
  if (waiting.length !== 1) return false;
  const { id, index } = waiting[0];
  return store.answerQuestion(id, index, now, via, (_, question) => question.kind === 'plan'
    ? (decision === 'approve' ? { selected: [], done: true, decision: 'approve' }
      : { selected: [], done: true, decision: 'revise', text: redact(text) })
    : { selected: [], done: true, text: redact(text) }) !== undefined;
}
export function expireAgentQuestion(store: Store, id: string, now = Date.now()): void {
  store.transaction(() => {
    const question = store.agentQuestion(id);
    if (question?.status === 'pending' && question.expiresAt <= now) store.endQuestion(question, 'expired', 'timeout', now);
  });
}
// The hook waiting for it is gone.
export function voidAgentQuestion(store: Store, id: string, now = Date.now()): void {
  store.transaction(() => {
    const question = store.agentQuestion(id);
    if (question?.status === 'pending') store.endQuestion(question, 'voided', 'system', now);
  });
}
// Not a watch's question, nor Heya's own about main's backup taking over (agent/main-takeover.ts) or a stopped task
// (agent/task-stop.ts): no hook waits on those.
export function voidAgentQuestions(store: Store, logical?: string, now = Date.now()): number {
  return store.transaction(() => {
    const ids = store.prepare(`SELECT id FROM agent_questions WHERE status='pending' AND callId NOT LIKE 'watch:%' AND callId NOT LIKE 'takeover:%' AND callId NOT LIKE 'task-stop:%'${logical === undefined ? ` AND expiresAt!=${NO_APPROVAL_DEADLINE}` : ' AND logical=?'} ORDER BY rowid`)
      .all(...(logical === undefined ? [] : [logical])).map(row => String(row.id));
    return ids.filter(id => store.endQuestion(store.agentQuestion(id)!, 'voided', 'system', now)).length;
  });
}
// A question that ended with its interrupted turn can be answered again (as a
// new message the App writes) while the session that asked it lives: the
// same session row, which /model and /effort keep and /new or a rotation
// ends. Read from committed state, so of answering, interrupting and changing
// sessions, whichever commits first counts.
export function questionReanswerable(store: Store, id: string): boolean {
  return store.prepare(`SELECT 1 FROM agent_questions q JOIN agent_sessions s
    ON s.id=CAST(substr(q.callId,7,instr(substr(q.callId,7),':')-1) AS INTEGER)
    WHERE q.id=? AND q.status='ended' AND q.callId LIKE 'agent:%' AND s.status!='ended'`).get(id) !== undefined;
}
// Whether a platform message shows a question whose turn was interrupted:
// quoting it answers nothing, not even another question; it is a new message.
export function endedQuestionMessage(store: Store, platformId: string): boolean {
  const row = store.prepare("SELECT sourceReplyId FROM outbox WHERE platformId=? AND sourceReplyId LIKE 'question:%' LIMIT 1").get(platformId);
  const match = row ? /^question:([a-f0-9]{32}):\d$/.exec(String(row.sourceReplyId)) : null;
  return match !== null && store.agentQuestion(match[1])?.status === 'ended';
}
// The message a quoted reply in a Discord outlet quotes, by its platform ID: one
// of heya's, as that outlet shows it (its last edit that went out, say a decided
// approval), with the tasks it is the reply to (its out event's `tasks`) and that
// whole reply; or one of the owner's own, as written.
export function quotedMessage(store: Store, platformId: string, outlet: string): { by: 'heya' | 'owner'; text: string; tasks: number[]; reply?: string } | undefined {
  const row = store.prepare('SELECT id,sourceReplyId,content FROM outbox WHERE platformId=? AND toUser=? ORDER BY id LIMIT 1').get(platformId, outlet);
  if (!row) {
    const own = store.prepare("SELECT text FROM conversation_events WHERE key=? AND kind='in' AND outlet=?").get(`in:discord:${platformId}`, outlet);
    return own ? { by: 'owner', text: String(own.text), tasks: [] } : undefined;
  }
  const edit = store.prepare("SELECT content FROM outbox_edits WHERE targetId=? AND status='sent' ORDER BY id DESC LIMIT 1").get(row.id);
  const event = store.prepare("SELECT text,data FROM conversation_events WHERE key=? AND kind='out' AND json_valid(data)").get(`out:${String(row.sourceReplyId)}`);
  const named: unknown = event ? (JSON.parse(String(event.data)) as Record<string, unknown>).tasks : undefined;
  const tasks = Array.isArray(named) ? named.filter((id): id is number => Number.isSafeInteger(id)) : [];
  return { by: 'heya', text: redact(String((edit ?? row).content)), tasks, ...(tasks.length ? { reply: String(event!.text) } : {}) };
}
