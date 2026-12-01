import type { TaskSendGate } from './outbound.ts';
// Approval cards standing in for the computer a task runs on (handoff.ts): `peer:<device>:<task>:<card id>`.
import { NO_DEADLINE_ASK_FEATURE } from './compatibility.ts';
import { NO_APPROVAL_DEADLINE } from '../store/approval.ts';
import type { Store } from '../store/index.ts';
import { flushTaskTopics } from '../store/task-topic-routes.ts';
import { APP_OUTLET } from '../channels/outlet.ts';
import { PEER, peerMachine } from './machine.ts';
import { enqueue, type Envelope } from './outbox.ts';
import { taskLogical } from '../store/agent-tasks.ts';
import { redact } from '../security/redact.ts';
import type { AgentQuestion, AgentQuestionItem, QuestionAnswer } from '../store/approvals.ts';

export const askCall = (from: string, task: number, e: Envelope) => `${PEER}${from}:${task}:${String(e.approval)}`;
// Its host's expiry has passed: nothing to show or answer (an absent or bad time is not taken as passed).
export const askExpired = (e: Envelope, now: number) => e.expiresAt !== undefined && Number.isFinite(Number(e.expiresAt)) && Number(e.expiresAt) <= now;

// Older origins cap stand-ins at 24 hours. Send them a real deadline instead of the sentinel.
export function askDeadline(expiresAt: number, createdAt: number, features: readonly string[] | undefined, ttlMs = 3_600_000): number {
  return expiresAt === NO_APPROVAL_DEADLINE && !features?.includes(NO_DEADLINE_ASK_FEATURE)
    ? createdAt + Math.min(ttlMs, 24 * 3_600_000) : expiresAt;
}

// Shown in Heya on its task. createApproval holds its own transaction, so it runs before the inbox's; the same call id
// makes it once. Only the latest move's cards, and never past the host's own expiry (: an old or expired
// card reopened here, and held typed words back from the topic split).
export function askCard(store: Store, from: string, e: Envelope, now: number): void {
  const task = store.agentTask(e.task);
  if (!task || task.machine !== peerMachine(from) || typeof e.approval !== 'string' || !/^[0-9a-f]{32}$/.test(e.approval)) return;
  const away = store.prepare('SELECT epoch FROM computer_away WHERE task=?').get(task.id) as { epoch: number } | undefined;
  if (away && e.epoch !== away.epoch || askExpired(e, now)) return;
  // A bad `at` loses only the minute floor's base, never the host's expiry as the cap ( 复核).
  const at = Number(e.at ?? now), expires = Number(e.expiresAt);
  const ttl = Number.isFinite(expires) ? Math.min(24 * 3_600_000, Number.isFinite(at) ? Math.max(60_000, expires - at) : 24 * 3_600_000, expires - now) : NaN;
  store.createApproval(askCall(from, task.id, e), String(e.tool ?? 'tool'), {}, APP_OUTLET, Number.isFinite(ttl) ? ttl : 3_600_000, now, undefined,
    { ...(expires === NO_APPROVAL_DEADLINE ? { noDeadline: true } : {}), preview: String(e.preview ?? ''), ...(typeof e.summary === 'string' ? { summary: e.summary } : {}), ...(typeof e.why === 'string' ? { why: e.why } : {}),
      ...(typeof e.label === 'string' ? { label: e.label } : {}),
      ...(typeof e.command === 'string' ? { command: e.command } : {}), ...(typeof e.detail === 'string' ? { detail: e.detail } : {}) });
}

// A move ends the cards of the computer it left ( 复核): their end and answer would reach the wrong move's host,
// and Heya would keep showing a card nothing answers. Ended as an 'ask-ended' ends one.
export function endStandInAsks(store: Store, task: number, now: number): void {
  const rows = store.prepare(`SELECT a.id, a.status FROM computer_asks k JOIN approvals a ON a.id=k.approval WHERE k.task=? AND k.answered=0 AND a.status='pending'`)
    .all(task) as { id: string; status: string }[];
  store.prepare('UPDATE computer_asks SET answered=1 WHERE task=? AND answered=0').run(task);
  // Its question stand-ins too.
  for (const row of store.prepare(`SELECT k.question FROM computer_questions k WHERE k.task=? AND k.answered=0`).all(task) as { question: string }[]) {
    store.prepare('UPDATE computer_questions SET answered=1 WHERE question=?').run(row.question);
    const question = store.agentQuestion(row.question);
    if (question?.status === 'pending') store.endQuestion(question, 'voided', 'system', now);
  }
  if (!rows.length) return;
  for (const row of rows) store.prepare("UPDATE approvals SET status='expired' WHERE id=?").run(row.id);
  store.endApprovals(rows, 'voided', 'system', now);
}

// Words still being judged when a task of the other computer is closed or stopped (, 复核): they go into
// the task as the original path would, then end as a local close leaves what was queued (abandonAgentRequests):
// kept on its page, not sent by a reopen.
export function settleTopicsAtClose(store: Store, task: number, now: number): void { flushTaskTopics(store, task, now, true); }

// ---- question cards  -------------------------------------------------------
// A task run on another computer asks the owner things too: a stopped task's card (agent/task-stop.ts), the AI's own
// questions and plans (AskUserQuestion, ExitPlanMode). They are agent_questions there, which only that computer's Heya
// would show; the owner's Heya talks to the computer the task started on. So, as approval cards do: the host sends
// each pending one (`question`), the origin shows a stand-in on its task (`peer:<device>:<task>:q:<its id>`), the
// owner's answer goes back (`question-answer`) and is answered there as if given there, which then does what it does
// (settleTaskStops for a stopped task, the waiting hook for the AI's). One ended on either side ends the other: there
// (`question-ended`), or here unanswered — expired, voided — (`question-dropped`, ended there as expired).
// A computer that hosts a task it moved on again relays both ways too: its stand-ins are its task's questions.

const QUESTION_ID = /^[0-9a-f]{32}$/;
export const questionCall = (from: string, task: number, remote: string) => `${PEER}${from}:${task}:q:${remote}`;
const text = (value: unknown, max: number): string | undefined => typeof value === 'string' && value.length <= max ? value : undefined;

export function questionTables(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS computer_questioned (question TEXT PRIMARY KEY, task INTEGER NOT NULL, at INTEGER NOT NULL, ended INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS computer_questions (question TEXT PRIMARY KEY, peer TEXT NOT NULL, remote TEXT NOT NULL, task INTEGER NOT NULL, answered INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS computer_questions_remote ON computer_questions(peer, remote, task);
    CREATE TABLE IF NOT EXISTS computer_question_ends (peer TEXT NOT NULL, remote TEXT NOT NULL, task INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(peer, remote, task));`);
}

// What the host sent, as questions of this heya's shape; undefined when anything is off (nothing is shown then).
function cleanQuestions(raw: unknown): AgentQuestionItem[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > 9) return;
  const out: AgentQuestionItem[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    const question = text(item?.question, 8000), header = item?.header === undefined ? undefined : text(item.header, 200);
    if (!question || (item.header !== undefined && header === undefined) || typeof item.multiSelect !== 'boolean' || !Array.isArray(item.options) || item.options.length > 20) return;
    const options = [];
    for (const option of item.options as Record<string, unknown>[]) {
      const label = text(option?.label, 500), description = option?.description === undefined ? undefined : text(option.description, 2000);
      if (label === undefined || (option.description !== undefined && description === undefined)) return;
      options.push({ label, ...(description === undefined ? {} : { description }) });
    }
    out.push({ question, ...(header === undefined ? {} : { header }), multiSelect: item.multiSelect, options });
  }
  return out;
}

// Origin, in the inbox's transaction: a stand-in and its mapping, together (: made apart, a mapping that
// failed left a card no answer or move could reach). Only for the latest move (checked by the caller), never past the
// host's own expiry, never once its end came first (a tombstone), once by its call id.
export function questionAtOrigin(store: Store, from: string, task: number, e: Envelope, now: number): void {
  const remote = String(e.question ?? '');
  if (!QUESTION_ID.test(remote)) return;
  if (e.kind === 'question') {
    if ((e.qkind !== 'ask' && e.qkind !== 'plan') || askExpired(e, now)) return;
    if (store.prepare('SELECT 1 FROM computer_question_ends WHERE peer=? AND remote=? AND task=?').get(from, remote, task)) return;
    const questions = cleanQuestions(e.questions), callId = questionCall(from, task, remote);
    if (!questions || store.prepare('SELECT 1 FROM agent_questions WHERE callId=?').get(callId)) return;
    const at = Number(e.at ?? now), expires = Number(e.expiresAt);
    const ttl = Number.isFinite(expires) ? Math.min(24 * 3_600_000, Number.isFinite(at) ? Math.max(60_000, expires - at) : 24 * 3_600_000, expires - now) : NaN;
    const made = store.createAgentQuestion({ callId, logical: taskLogical(task), destination: APP_OUTLET, kind: e.qkind, questions }, Number.isFinite(ttl) ? ttl : 3_600_000, now);
    store.prepare('INSERT INTO computer_questions(question,peer,remote,task) VALUES (?,?,?,?)').run(made.id, from, remote, task);
    return;
  }
  // Ended there: its stand-in goes; ended before it came (a resend crossing the end), a tombstone keeps it from coming.
  const row = store.prepare('SELECT question FROM computer_questions WHERE peer=? AND remote=? AND task=?').get(from, remote, task) as { question: string } | undefined;
  if (!row) { store.prepare('INSERT OR IGNORE INTO computer_question_ends(peer,remote,task,at) VALUES (?,?,?,?)').run(from, remote, task, now); return; }
  store.prepare('UPDATE computer_questions SET answered=1 WHERE question=?').run(row.question);
  const question = store.agentQuestion(row.question);
  if (question?.status === 'pending') store.endQuestion(question, 'voided', 'system', now);
}

// Origin, each round: stand-ins that ended here go back — answered: the answer; expired or voided unanswered: that it
// ended (: either side ending ends the other).
export function answerStandInQuestions(store: Store, now: number, canQueue: TaskSendGate): void {
  const rows = store.prepare(`SELECT k.question, k.peer, k.remote, k.task, q.status, q.answers, COALESCE(w.epoch, 0) AS epoch FROM computer_questions k
    JOIN agent_questions q ON q.id=k.question LEFT JOIN computer_away w ON w.task=k.task WHERE k.answered=0 AND q.status!='pending'`)
    .all() as { question: string; peer: string; remote: string; task: number; status: string; answers: string; epoch: number }[];
  for (const row of rows) store.transaction(() => {
    if (!canQueue(row.peer, { task: row.task, epoch: row.epoch, kind: row.status === 'answered' ? 'question-answer' : 'question-dropped' })) return;
    if (row.status === 'answered') enqueue(store.db, row.peer, { task: row.task, epoch: row.epoch, kind: 'question-answer', question: row.remote, answers: JSON.parse(row.answers) }, now);
    else enqueue(store.db, row.peer, { task: row.task, epoch: row.epoch, kind: 'question-dropped', question: row.remote }, now);
    store.prepare('UPDATE computer_questions SET answered=1 WHERE question=?').run(row.question);
  });
}

// Host, each round: the pending questions of tasks hosted here go to their origin, once; those that ended here
// (answered either side, expired, voided) end the stand-in there.
export function sweepHostedQuestions(store: Store, now: number, canQueue: TaskSendGate): void {
  const fresh = store.prepare(`SELECT q.id, q.kind, q.questions, q.createdAt, q.expiresAt, h.task, h.origin, h.originTask, h.epoch FROM agent_questions q
    JOIN computer_hosted h ON q.logical='task:' || h.task WHERE h.epoch>=0 AND q.status='pending' AND q.expiresAt>?
    AND NOT EXISTS (SELECT 1 FROM computer_questioned k WHERE k.question=q.id)`).all(now) as { id: string; kind: string; questions: string; createdAt: number; expiresAt: number; task: number; origin: string; originTask: number; epoch: number }[];
  for (const row of fresh) store.transaction(() => {
    if (!canQueue(row.origin, { task: row.originTask, epoch: row.epoch, kind: 'question' })) return;
    enqueue(store.db, row.origin, { task: row.originTask, epoch: row.epoch, kind: 'question', question: row.id, qkind: row.kind, questions: JSON.parse(row.questions), at: row.createdAt, expiresAt: row.expiresAt }, now);
    store.prepare('INSERT INTO computer_questioned(question,task,at) VALUES (?,?,?)').run(row.id, row.task, now);
  });
  const ended = store.prepare(`SELECT k.question, h.origin, h.originTask, h.epoch FROM computer_questioned k JOIN computer_hosted h ON h.task=k.task
    JOIN agent_questions q ON q.id=k.question WHERE k.ended=0 AND q.status!='pending' AND h.epoch>=0`).all() as { question: string; origin: string; originTask: number; epoch: number }[];
  for (const row of ended) store.transaction(() => {
    if (!canQueue(row.origin, { task: row.originTask, epoch: row.epoch, kind: 'question-ended' })) return;
    enqueue(store.db, row.origin, { task: row.originTask, epoch: row.epoch, kind: 'question-ended', question: row.question }, now);
    store.prepare('UPDATE computer_questioned SET ended=1 WHERE question=?').run(row.question);
  });
}

// What the owner chose, as answers this question can take; undefined when anything is off.
function cleanAnswers(raw: unknown, question: AgentQuestion): (QuestionAnswer | undefined)[] | undefined {
  if (!Array.isArray(raw) || raw.length !== question.questions.length) return;
  const out: (QuestionAnswer | undefined)[] = [];
  for (const [index, answer] of (raw as Record<string, unknown>[]).entries()) {
    if (answer?.done !== true) { out.push(undefined); continue; }
    const count = question.questions[index]!.options.length, selected = answer.selected;
    if (!Array.isArray(selected) || selected.length > count || new Set(selected).size !== selected.length
      || !selected.every(i => Number.isSafeInteger(i) && i >= 0 && i < count)) return;
    if (!question.questions[index]!.multiSelect && selected.length > 1) return;
    const said = answer.text === undefined ? undefined : text(answer.text, 8000);
    if (answer.text !== undefined && said === undefined) return;
    const decision = answer.decision;
    if (decision !== undefined && (question.kind !== 'plan' || (decision !== 'approve' && decision !== 'revise'))) return;
    out.push({ selected: selected as number[], done: true, ...(said === undefined ? {} : { text: redact(said) }), ...(decision === undefined ? {} : { decision }) });
  }
  return out;
}

// Host, in the inbox's transaction: the owner's answer to a question of this task that went to the origin from here
// (computer_questioned), answered as Heya here would. A question no longer open takes nothing.
// A stand-in that ended there unanswered (expired, voided: `question-dropped`) ends it here as expired, which its own
// flow takes as no answer (a stopped task: dropped, the owner told so).
export function questionAnswerAtHost(store: Store, task: number, e: Envelope, now: number): void {
  const id = String(e.question ?? '');
  if (!store.prepare('SELECT 1 FROM computer_questioned WHERE question=? AND task=?').get(id, task)) return;
  const question = store.agentQuestion(id);
  if (question?.status !== 'pending' || question.logical !== taskLogical(task)) return;
  if (e.kind === 'question-dropped') { store.endQuestion(question, 'expired', 'system', now); return; }
  const answers = cleanAnswers(e.answers, question);
  answers?.forEach((answer, index) => { if (answer) store.answerQuestion(id, index, now, 'app', () => answer); });
}
