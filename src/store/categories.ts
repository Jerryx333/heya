import { quietWatchReport, watchResult } from './schedule-watch.ts';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

// What each message heya sends to the owner's main outlet is, for Heya's 要事 page
// (): the page shows alerts,
// approvals and questions no task owns, the daily digests and one-line records of
// routine jobs; receipts, chatter and copies of what a task shows stay in the full
// record. Written into the out event's data with the event (`category`), and worked
// out the same way for older events (`backfillCategories`).
export const EVENT_CATEGORIES = ['alert', 'approval', 'question', 'digest', 'record', 'receipt', 'chatter'] as const;
export type EventCategory = typeof EVENT_CATEGORIES[number];
export type CategoryInput = { source: string; type: string; content: string; card?: Record<string, unknown> | null; replyTo?: string | null };

// heya's notices that ask the owner to act (sign Claude in again, clear a dialog, look at a
// session that did not come up) or say the turn failed or broke off with its result unknown;
// and the owner's own background scripts' alerts (`heya alert`, src/store/local-alerts.ts).
const ALERT_SOURCE = /^(?:agent-notice:(?:login|claude-down|claude-token|blocked|stalled|endpoint|offline|restart-failed|interrupt-stuck|uncertain|interrupted)(?::|$)|agent-failure:|unanswered:|review-stale:|feishu-owner:|local-alert:)/;
// heya saying it did what the owner just asked (a command, an answer typed as text, /stop).
const RECEIPT_SOURCE = /^agent-notice:(?:stopped-by-owner|stopped|question-text|approval-text|task-reply|command|seat-failed|interrupted-esc)(?::|$)/;
// The owner's 「交给 heya」 in Heya (POST /api/messages with handoff), as the main session gets it.
const APP_HANDOFF = /^我在 Heya 点了任务 #\d+ 回报下的「交给 heya」/;

type Request = { requestId: string; replyTo: string; content: string; provenance: string | null };
type Statements = {
  batchOf: StatementSync; batch: StatementSync; question: StatementSync; schedule: StatementSync; outboxReply: StatementSync;
  previous: StatementSync; dismissed: StatementSync; dismiss: StatementSync; dismissedReports: StatementSync; dismissReport: StatementSync;
};
const made = new WeakMap<DatabaseSync, Statements>();
const recordJobs = new WeakMap<DatabaseSync, ReadonlySet<string>>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    // Its own table, made on first use: the store's schema and a code-only rollback stay as they are.
    db.exec('CREATE TABLE IF NOT EXISTS app_highlight_dismissals (eventId INTEGER PRIMARY KEY, dismissedAt INTEGER NOT NULL)');
    // The task runs' alerts  have no event: by their report's `ref`.
    db.exec('CREATE TABLE IF NOT EXISTS app_highlight_report_dismissals (ref TEXT PRIMARY KEY, dismissedAt INTEGER NOT NULL)');
    found = {
      batchOf: db.prepare("SELECT batchId FROM agent_requests WHERE requestId IN (?, 'discord:' || ?) AND batchId IS NOT NULL LIMIT 1"),
      batch: db.prepare('SELECT requestId,replyTo,heya_request_content(requestId,content,archivedAt) AS content,provenance FROM agent_requests WHERE batchId=? ORDER BY createdAt,rowid'),
      question: db.prepare('SELECT logical FROM agent_questions WHERE id=?'),
      schedule: db.prepare('SELECT title FROM agent_schedules WHERE id=?'),
      outboxReply: db.prepare('SELECT replyTo FROM outbox WHERE sourceReplyId=? ORDER BY chunk LIMIT 1'),
      previous: db.prepare(`SELECT data FROM conversation_events WHERE kind='out' AND substr(key,1,10)='out:agent:' AND key<>? AND id<? AND createdAt>=?
        AND json_valid(data) ORDER BY id DESC LIMIT 1`),
      dismissed: db.prepare('SELECT eventId FROM app_highlight_dismissals'),
      dismiss: db.prepare('INSERT OR IGNORE INTO app_highlight_dismissals(eventId,dismissedAt) VALUES (?,?)'),
      dismissedReports: db.prepare('SELECT ref FROM app_highlight_report_dismissals'),
      dismissReport: db.prepare('INSERT OR IGNORE INTO app_highlight_report_dismissals(ref,dismissedAt) VALUES (?,?)'),
    };
    made.set(db, found);
  }
  return found;
}

// A scheduled job's run found a problem for the owner: the run says so
// itself, its reply's (a task's: its report's) first line with words in it starting
// 「有问题：」, Markdown marks aside. Told with each job heya set (src/agent/schedules.ts
// TASK_JOB_NOTE); no guessing from other words.
const PROBLEM = /^有问题[：:]/;
const LINE_MARK = /^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/;
const bare = (line: string): string => { let rest = line.replace(/\*\*|__|`/g, '').trim(); while (LINE_MARK.test(rest)) rest = rest.replace(LINE_MARK, '').trim(); return rest; };
export const flagsProblem = (text: string): boolean => PROBLEM.test(text.split('\n').map(bare).find(Boolean) ?? '');

// Which scheduled jobs are routine (their result is one line in 记录) rather than a digest:
// config `app.highlights.records`, each a config schedule's id or the title of a schedule heya set.
export function setRecordJobs(db: DatabaseSync, jobs: readonly string[]): void {
  recordJobs.set(db, new Set(jobs));
}

const kindOf = (request: Request): string | undefined => {
  try { const value = request.provenance ? JSON.parse(request.provenance) as { kind?: unknown } : undefined; return typeof value?.kind === 'string' ? value.kind : undefined; } catch { return undefined; }
};
const scheduled = (request: Request) => /^(?:cron|later):/.test(request.requestId) || ['schedule', 'later'].includes(kindOf(request) ?? '');
const handoff = (request: Request) => /^handoff[:-]/.test(request.requestId) || kindOf(request) === 'handoff' || APP_HANDOFF.test(request.content);

// The requests a reply answers: its whole batch when the turn was the agent's, else
// the one request it names (the light mode's replies to scheduled jobs).
function requestsOf(db: DatabaseSync, replyTo: string): Request[] {
  const s = statements(db);
  const batch = (s.batchOf.get(replyTo, replyTo) as { batchId: string } | undefined)?.batchId;
  const rows = batch ? s.batch.all(batch) as unknown as Request[] : [];
  return rows.length ? rows : [{ requestId: replyTo, replyTo: '', content: '', provenance: null }];
}

// A scheduled job's own name: a config schedule's id, or the title of a schedule heya set.
function jobNames(db: DatabaseSync, requestId: string): string[] {
  const cron = /^cron:([^:]+):/.exec(requestId)?.[1];
  if (cron) return [cron];
  const later = /^later:(\d+):/.exec(requestId)?.[1];
  const title = later ? (statements(db).schedule.get(Number(later)) as { title: string } | undefined)?.title : undefined;
  return title ? [title, `#${later}`] : [];
}

// Whether a scheduled request is a routine job's (config `app.highlights.records`).
export const routineJob = (db: DatabaseSync, requestId: string): boolean =>
  watchResult(db, requestId)?.result === 'unchanged' || jobNames(db, requestId).some(name => (recordJobs.get(db) ?? new Set<string>()).has(name));

// The category and, for a scheduled job's result, which request it was (`job`: the
// 要事 page names the job from that request's in event).
// `before`: only events before this ID count as earlier (the backfill's order). It runs
// in the transaction that writes the message: a failure here never keeps the message
// from going out, it is only chatter then.
export function categorize(db: DatabaseSync, input: CategoryInput, createdAt = Date.now(), before = Number.MAX_SAFE_INTEGER): { category: EventCategory; job?: string; alertKind?: "claude" | "task-safeguard" | "local" } {
  try { return classify(db, input, createdAt, before); } catch { console.error('store: categorize failed'); return { category: 'chatter' }; }
}
function classify(db: DatabaseSync, input: CategoryInput, createdAt: number, before: number): { category: EventCategory; job?: string; alertKind?: "claude" | "task-safeguard" | "local" } {
  const { source, type, card } = input;
  if (quietWatchReport(db, source)) return { category: 'record', ...(input.replyTo ? { job: input.replyTo } : {}) };
  if (type === 'approval') return { category: record(card?.approval) && card.approval.task !== undefined ? 'chatter' : 'approval' };
  if (type === 'question') {
    const id = record(card?.question) ? card.question.id : undefined;
    const logical = typeof id === 'string' ? (statements(db).question.get(id) as { logical: string } | undefined)?.logical : undefined;
    return { category: logical && /^task:/.test(logical) ? 'chatter' : 'question' };
  }
  // A turn that broke off on task reports only: nothing for the owner to resend, they are read in the task.
  const broken = /^agent-notice:(?:uncertain|interrupted):(.+)$/.exec(source)?.[1];
  if (broken) {
    const requests = statements(db).batch.all(broken) as unknown as Request[];
    if (requests.length && requests.every(request => /^task:/.test(request.replyTo))) return { category: 'chatter' };
  }
  if (type === 'notice' && /^agent-notice:(?:login|claude-down):/.test(source)) return { category: 'alert', alertKind: 'claude' };
  if (type === 'notice' && /^local-alert:task-safeguard-\d+:/.test(source)) return { category: 'alert', alertKind: 'task-safeguard' };
  if (type === 'notice' && source.startsWith('local-alert:')) return { category: 'alert', alertKind: 'local' };
  if (ALERT_SOURCE.test(source)) return { category: 'alert' };
  if (RECEIPT_SOURCE.test(source)) return { category: 'receipt' };
  // A turn's reply (the agent's, or the light mode's to a scheduled job), or the
  // notice that closed a turn without one.
  if (/^(?:agent|assistant):/.test(source) && (type === 'reply' || type === 'notice')) {
    if (Array.isArray(card?.tasks) && card.tasks.length) return { category: 'chatter' };
    const replyTo = input.replyTo ?? undefined;
    // A turn on no request goes on with the one before it (its subagents came back:
    // 「等 5 个子代理读完摘要」, then the review's result), within 3 hours.
    if (replyTo === source) {
      const row = statements(db).previous.get(`out:${source}`, before, createdAt - 3 * 3_600_000) as { data: string } | undefined;
      const earlier = row ? JSON.parse(row.data) as { category?: unknown; job?: unknown } : undefined;
      if (!earlier || !['digest', 'record', 'alert'].includes(earlier.category as string) || typeof earlier.job !== 'string') return { category: 'chatter' };
      return { category: flagsProblem(input.content) ? 'alert' : routineJob(db, earlier.job) ? 'record' : 'digest', job: earlier.job };
    }
    const requests = replyTo ? requestsOf(db, replyTo) : [];
    if (!requests.length) return { category: card?.scheduled === true ? 'digest' : 'chatter' };
    if (requests.every(scheduled)) {
      // Routine only when every job in it is: a digest that came with a routine job is still a digest.
      const digest = requests.find(request => !routineJob(db, request.requestId)), job = (digest ?? requests.at(-1)!).requestId;
      // It flagged a problem: 待处理, back where it was once seen.
      return { category: flagsProblem(input.content) ? 'alert' : digest ? 'digest' : 'record', job };
    }
    if (requests.some(handoff)) return { category: 'receipt' };
  }
  return { category: 'chatter' };
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

// Older out events get their category the same way, once (the ones without one), in
// one transaction: by their type and where they came from; a reply whose outbox row
// is gone is a digest when it was flagged as one to scheduled jobs.
export function backfillCategories(db: DatabaseSync): number {
  const rows = db.prepare("SELECT id,key,text,data,createdAt FROM conversation_events WHERE kind='out' AND json_valid(data) AND json_extract(data,'$.category') IS NULL ORDER BY id").all() as { id: number; key: string; text: string; data: string; createdAt: number }[];
  if (!rows.length) return 0;
  const update = db.prepare('UPDATE conversation_events SET data=? WHERE id=?');
  const s = statements(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      const data = JSON.parse(row.data) as Record<string, unknown>;
      const source = row.key.replace(/^out:/, '');
      const replyTo = (s.outboxReply.get(source) as { replyTo: string } | undefined)?.replyTo ?? null;
      const found = categorize(db, { source, type: String(data.type ?? ''), content: row.text, card: data, replyTo }, row.createdAt, row.id);
      update.run(JSON.stringify({ ...data, ...found }), row.id);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return rows.length;
}

// The alerts the owner marked as seen on the 要事 page: gone from 待处理.
export function dismissedHighlights(db: DatabaseSync): Set<number> {
  return new Set((statements(db).dismissed.all() as { eventId: number }[]).map(row => row.eventId));
}
export function dismissHighlight(db: DatabaseSync, eventId: number, now = Date.now()): void {
  statements(db).dismiss.run(eventId, now);
}
export function dismissedReports(db: DatabaseSync): Set<string> {
  return new Set((statements(db).dismissedReports.all() as { ref: string }[]).map(row => row.ref));
}
export function dismissReport(db: DatabaseSync, ref: string, now = Date.now()): void {
  statements(db).dismissReport.run(ref, now);
}
