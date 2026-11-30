import { homedir, userInfo } from 'node:os';
import { redact } from '../security/redact.ts';
import type { Store } from './index.ts';

// Feedback the AI drafts for Heya for friends (decided): a friend says
// 「这个不好用」 or a task goes wrong, the agent runs `heya feedback draft`, and Heya shows
// the whole report on a card; only the friend's 「发给开发者」 sends it, through the
// relay's /v1/reports Heya already sends feedback to (decided). heya itself sends
// nothing: it keeps the draft here, scrubbed, until Heya says it went or was dropped.
// Only a daemon run from Heya's engine (the friends' build) has it: the CLI refuses
// elsewhere, the persona says nothing of it, and the owner's Heya shows no card.

export const WHAT_MAX = 2000, QUOTE_MAX = 1000;
// At most this many waiting on the friend at once, and made in an hour.
export const PENDING_MAX = 3, HOURLY_MAX = 6;
const KEEP_MS = 30 * 24 * 3_600_000, HOUR = 3_600_000;

export type FeedbackStatus = 'pending' | 'sent' | 'dismissed';
export type FeedbackDraft = { id: number; createdAt: number; text: string };
export type FeedbackInput = { what: string; quote?: string; task?: number };
export type FeedbackResult =
  | { status: 'drafted'; id: number; text: string }
  | { status: 'invalid'; reason: 'what' | 'quote' | 'task' }
  | { status: 'too-many'; reason: 'pending' | 'hourly' };

// Whether this heya is the friends' build: the daemon records the engine's commit it
// runs from (src/daemon/engine.ts), null on the owner's checkout.
export function feedbackEnabled(store: Pick<Store, 'readMetadata'>): boolean {
  const engine = store.readMetadata('engine');
  return typeof engine === 'string' && engine !== '';
}

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A mainland mobile number, and any run of 9 or more digits (accounts, cards, IDs), whatever
// is beside it: a full stop after a card number is no reason to keep it (codex-sol).
const MOBILE = /(?<!\d)1[3-9]\d{9}(?!\d)/g, DIGITS = /(?<!\d)\d{9,}(?!\d)/g;
const USERS = /\/Users\/[^/\s"'`]+/g;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// What of the agent's words may go: no secret heya knows the shape of, no home folder
// or user name, no e-mail, phone or account number. Line breaks stay.
export function scrubFeedback(text: string, home = homedir(), user = userName()): string {
  let out = redact(text.replace(/\r\n?/g, '\n').replace(CONTROL, ''));
  const base = home.replace(/\/+$/, '');
  if (base) out = out.split(base).join('~');
  out = out.replace(USERS, '~').replace(EMAIL, '<邮箱>').replace(MOBILE, '<手机号>').replace(DIGITS, '<号码>');
  // The account's short name, wherever it shows (a prompt, a host name): two letters
  // at least, as a word, so「at」in「that」stays.
  if (user && user.length >= 2) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escape(user)}(?![A-Za-z0-9])`, 'gi'), '<用户名>');
  return out.trim();
}

function userName(): string {
  try { return userInfo().username; } catch { return ''; }
}

const chars = (text: string) => Array.from(text).length;
const TASK_STATUS: Record<string, string> = { running: '在做', idle: '做完一轮', closing: '在关', stopping: '在停', closed: '已关闭', stopped: '已停止' };

function table(store: Store): void {
  // Its own table, made on first use: the store's schema and a code-only rollback stay as they are.
  store.db.exec(`CREATE TABLE IF NOT EXISTS feedback_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, createdAt INTEGER NOT NULL,
    text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', settledAt INTEGER)`);
}

// The report's words, as the card shows and the relay gets them (Heya adds its version,
// the system's and the end of its own log, each on the card too).
export function feedbackText(input: { what: string; quote?: string; task?: { id: number; title: string; status: string; error: boolean }; heya?: string }): string {
  const lines = ['这份反馈是 Heya 里的 AI 起草的，用户看过全文后点了发送。', '', '发生了什么：', input.what];
  if (input.quote) lines.push('', '用户原话：', `「${input.quote}」`);
  if (input.task) lines.push('', `相关任务：#${input.task.id} ${input.task.title}（${TASK_STATUS[input.task.status] ?? input.task.status}${input.task.error ? '，最近一轮出错' : ''}）`);
  if (input.heya) lines.push(`heya 版本：${input.heya}`);
  return lines.join('\n');
}

// A draft from the agent's words: checked, scrubbed, kept for Heya's card.
export function draftFeedback(store: Store, input: FeedbackInput, now = Date.now(), scrub: (text: string) => string = scrubFeedback): FeedbackResult {
  const what = scrub(input.what ?? ''), quote = scrub(input.quote ?? '');
  if (!what || chars(what) > WHAT_MAX) return { status: 'invalid', reason: 'what' };
  if (chars(quote) > QUOTE_MAX) return { status: 'invalid', reason: 'quote' };
  let task: { id: number; title: string; status: string; error: boolean } | undefined;
  if (input.task !== undefined) {
    const row = Number.isSafeInteger(input.task) && input.task > 0 ? store.agentTask(input.task) : undefined;
    if (!row) return { status: 'invalid', reason: 'task' };
    // A turn that ended uncertain is the one the task's page shows as an error (tasks.ts closeTurn).
    const last = store.db.prepare("SELECT status FROM agent_requests WHERE logical=? AND status IN ('answered','uncertain') ORDER BY updatedAt DESC LIMIT 1")
      .get(`task:${row.id}`) as { status: string } | undefined;
    task = { id: row.id, title: scrub(row.title), status: row.status, error: last?.status === 'uncertain' };
  }
  const engine = store.readMetadata('engine');
  const text = feedbackText({ what, ...(quote ? { quote } : {}), ...(task ? { task } : {}), ...(typeof engine === 'string' && engine ? { heya: engine.slice(0, 7) } : {}) });
  table(store);
  return store.transaction((): FeedbackResult => {
    const db = store.db;
    db.prepare('DELETE FROM feedback_drafts WHERE createdAt<?').run(now - KEEP_MS);
    const pending = Number((db.prepare("SELECT count(*) AS n FROM feedback_drafts WHERE status='pending'").get() as { n: number }).n);
    if (pending >= PENDING_MAX) return { status: 'too-many', reason: 'pending' };
    const hourly = Number((db.prepare('SELECT count(*) AS n FROM feedback_drafts WHERE createdAt>?').get(now - HOUR) as { n: number }).n);
    if (hourly >= HOURLY_MAX) return { status: 'too-many', reason: 'hourly' };
    const id = Number(db.prepare('INSERT INTO feedback_drafts (createdAt, text) VALUES (?,?)').run(now, text).lastInsertRowid);
    return { status: 'drafted', id, text };
  });
}

// The drafts waiting on the friend, oldest first.
export function pendingFeedback(store: Store): FeedbackDraft[] {
  table(store);
  return (store.db.prepare("SELECT id, createdAt, text FROM feedback_drafts WHERE status='pending' ORDER BY id").all() as { id: number; createdAt: number; text: string }[])
    .map(row => ({ id: Number(row.id), createdAt: Number(row.createdAt), text: String(row.text) }));
}

// Heya's word on a draft: sent (the relay took it) or dismissed (不发). Once settled it
// stays so; the same word again is fine.
export function settleFeedback(store: Store, id: number, status: 'sent' | 'dismissed', now = Date.now()): 'ok' | 'not-found' | { conflict: FeedbackStatus } {
  table(store);
  return store.transaction(() => {
    const row = store.db.prepare('SELECT status FROM feedback_drafts WHERE id=?').get(id) as { status: FeedbackStatus } | undefined;
    if (!row) return 'not-found';
    if (row.status === status) return 'ok';
    if (row.status !== 'pending') return { conflict: row.status };
    store.db.prepare('UPDATE feedback_drafts SET status=?, settledAt=? WHERE id=?').run(status, now, id);
    return 'ok';
  });
}
