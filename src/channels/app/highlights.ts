import { quietWatchReport, watchReportRuns } from '../../store/schedule-watch.ts';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { scheduleName } from '../../agent/provenance.ts';
import { localDate } from '../../review/parse.ts';
import { redact } from '../../security/redact.ts';
import { dismissedHighlights, dismissedReports, dismissHighlight, dismissReport, flagsProblem, routineJob } from '../../store/categories.ts';
import type { Store } from '../../store/index.ts';
import { reportEntryText } from './tasks.ts';
export { EVENT_CATEGORIES, flagsProblem, type EventCategory } from '../../store/categories.ts';

// Heya's 要事 page in place of the main chat ():
// 待处理 (alerts still standing, approvals and questions no task owns), today's digests,
// and the routine jobs' records, one line each. Built from the out events' `category`
// (src/store/categories.ts), and from the reports of task turns a
// schedule started, those that said they found a problem in 待处理
//; the full record is still GET /api/history.

const ALERT_HOURS = 24, RECORD_DAYS = 7, RECORD_LIMIT = 30, LINE_MAX = 120;
// Alerts about Claude itself: while the `alerts` frame has a Claude alert, that one stands for them.
const CLAUDE_ALERT = /^out:agent-notice:(?:login|claude-down|claude-token):/;
// Alerts that end only when the owner says so (or after a day): nothing later shows they were dealt with.
const STANDING_ALERT = /^out:(?:unanswered|review-stale|feishu-owner|local-alert):/;
const STALLED_TASK = /^out:agent-notice:stalled:/;

type Row = { id: number; key: string; text: string; data: string; createdAt: number };
type Statements = { since: StatementSync; replyAfter: StatementSync; taskAfter: StatementSync; inEvent: StatementSync; schedule: StatementSync; alert: StatementSync;
  reports: StatementSync; turnRequests: StatementSync; report: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    found = {
      since: db.prepare(`SELECT id,key,text,data,createdAt FROM conversation_events WHERE kind='out' AND createdAt>=? AND json_valid(data)
        AND json_extract(data,'$.category')=? ORDER BY id DESC`),
      // heya answered normally after it: whatever stood in its way is gone.
      replyAfter: db.prepare("SELECT 1 FROM conversation_events WHERE kind='out' AND id>? AND json_valid(data) AND json_extract(data,'$.type')='reply' LIMIT 1"),
      // The task's own report to the main session, not words sent to the task.
      taskAfter: db.prepare("SELECT 1 FROM agent_requests WHERE logical='main' AND substr(requestId,1,12)='task-report:' AND replyTo=? AND createdAt>? LIMIT 1"),
      inEvent: db.prepare("SELECT text FROM conversation_events WHERE key=? AND kind='in'"),
      schedule: db.prepare('SELECT title FROM agent_schedules WHERE id=?'),
      alert: db.prepare("SELECT 1 FROM conversation_events WHERE id=? AND kind='out' AND json_valid(data) AND json_extract(data,'$.category')='alert'"),
      report: db.prepare(`SELECT requestId,heya_request_content(requestId,content,archivedAt) AS content,json_extract(provenance,'$.task') AS task FROM agent_requests WHERE requestId=? AND logical='main'
        AND json_valid(provenance) AND json_extract(provenance,'$.kind')='task' AND json_extract(provenance,'$.event')='report'`),
      // A task turn's reports: the main session got them, the owner reads them in the task.
      // Every event of theirs: an error or a stop ends the turn too, only a report is shown.
      reports: db.prepare(`SELECT requestId,heya_request_content(requestId,content,archivedAt) AS content,createdAt,json_extract(provenance,'$.task') AS task,json_extract(provenance,'$.event') AS event
        FROM agent_requests WHERE logical='main' AND createdAt>=? AND substr(requestId,1,5)='task-' AND json_valid(provenance)
        AND json_extract(provenance,'$.kind')='task' ORDER BY createdAt,rowid`),
      // The requests that turn answered: reportAgentTask ends them at the report's own time.
      turnRequests: db.prepare(`SELECT requestId FROM agent_requests WHERE logical=? AND status IN ('answered','uncertain') AND updatedAt=?
        ORDER BY createdAt,rowid`),
    };
    made.set(db, found);
  }
  return found;
}

// A message's first line with words in it, without Markdown marks, at most 120 code points:
// a short title line (all bold, or a heading, without a sentence's marks) is skipped when more follows, and a line
// ending in a colon takes the next one after it (「今天记住了三条：」).
export function firstLine(text: string): string {
  const lines = text.split('\n').map(part => ({ raw: part.trim(), text: part.replace(/\*\*|__|`/g, '').replace(/^\s*(?:#{1,6}\s+|[-*]\s+|\d+\.\s+|>\s*)/, '').trim() }))
    .filter(line => line.text);
  const title = (line: { raw: string; text: string }) => (/^\*\*[^*]+\*\*$/.test(line.raw) || /^#{1,6}\s/.test(line.raw)) && Array.from(line.text).length <= 30 && !/[。！？；，]/.test(line.text);
  while (lines.length > 1 && title(lines[0]!)) lines.shift();
  let line = lines[0]?.text ?? '';
  if (/[：:]$/.test(line) && lines[1]) line = `${line} ${lines[1].text}`;
  const chars = Array.from(line);
  return chars.length > LINE_MAX ? `${chars.slice(0, LINE_MAX - 1).join('')}…` : line;
}

// A scheduled job's name: `names` (config app.highlights.names) by its config id or heya's
// title, else as the chat shows the request (`schedule` of its in event), else the title
// heya gave it, else the config job's id.
function jobTitle(db: DatabaseSync, job: string | undefined, names: Readonly<Record<string, string>>): string | undefined {
  if (!job) return undefined;
  const s = statements(db), cron = /^cron:([^:]+):/.exec(job)?.[1], later = /^later:(\d+):/.exec(job)?.[1];
  if (cron && names[cron]) return names[cron];
  const title = later ? (s.schedule.get(Number(later)) as { title: string } | undefined)?.title : undefined;
  if (title) return names[title] ?? title;
  const text = (s.inEvent.get(`in:${job}`) as { text: string } | undefined)?.text;
  return (text ? scheduleName(text) : undefined) ?? cron;
}

// A task's scheduled turn has no message of its own: `task` and `ref` (its report, as the task page names it) instead of `eventId`.
type Entry = { eventId?: number; createdAt: number; title?: string; line: string; text: string; task?: number; actions?: string[]; ref?: string };
// The newest message of each job run (a run that went on over several turns shows its last word).
function latestPerJob(db: DatabaseSync, rows: Row[], names: Readonly<Record<string, string>>): Entry[] {
  const seen = new Set<string>(), entries: Entry[] = [];
  for (const row of rows) {
    const job = (JSON.parse(row.data) as { job?: unknown }).job;
    const key = typeof job === 'string' ? job : `event:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = redact(row.text), title = jobTitle(db, typeof job === 'string' ? job : undefined, names);
    entries.push({ eventId: row.id, createdAt: row.createdAt, ...(title ? { title: redact(title) } : {}), line: firstLine(text), text });
  }
  return entries;
}

// The reports of task turns a schedule started since `from`: a schedule
// bound to a task runs there, and only its report tells what came of it. [digests, records].
// As the main session's: a turn with several jobs is a digest when one of them is (and named
// after it); a turn on no request (its subagents came back) goes on with the job before it,
// within 3 hours; each job run shows its last report, and is an alert when that report flags a problem.
type Run = { entry: Entry; routine: boolean; problem: boolean };
function scheduledTaskRuns(store: Store, from: number, names: Readonly<Record<string, string>>): Run[] {
  const s = statements(store.db), runs = new Map<string, Run>();
  const last = new Map<number, { job: string; routine: boolean; at: number }>();
  for (const row of s.reports.all(from) as { requestId: string; content: string; createdAt: number; task: unknown; event: unknown }[]) {
    if (!Number.isSafeInteger(row.task)) continue;
    const task = row.task as number, ids = (s.turnRequests.all(`task:${task}`, row.createdAt) as { requestId: string }[]).map(r => r.requestId);
    // A turn that failed or was stopped: nothing to show, and a turn after it is not the job's.
    if (row.event !== 'report') { if (ids.length) last.delete(task); continue; }
    const jobs = [...new Set([...ids.filter(id => /^(?:later|cron):/.test(id)), ...watchReportRuns(store.db, row.requestId)])], before = last.get(task);
    let run: { job: string; routine: boolean } | undefined;
    if (jobs.length) {
      const digest = jobs.find(id => !routineJob(store.db, id));
      run = { job: digest ?? jobs.at(-1)!, routine: digest === undefined };
    } else if (!ids.length && before && row.createdAt - before.at <= 3 * 3_600_000) run = before;
    if (!run) { last.delete(task); continue; }
    last.set(task, { ...run, at: row.createdAt });
    const text = reportEntryText(store, task, row), title = jobTitle(store.db, run.job, names);
    const entry = { createdAt: row.createdAt, ...(title ? { title: redact(title) } : {}), line: firstLine(text), text, task, ref: `report:${row.requestId}` };
    runs.set(`${task}:${run.job}`, { entry, routine: run.routine, problem: !quietWatchReport(store.db, row.requestId) && flagsProblem(text) });
  }
  return [...runs.values()];
}
const newestFirst = (a: Entry, b: Entry) => b.createdAt - a.createdAt;

export type HighlightsInput = { now: number; timezone: string; cards: { task?: number }[]; live: unknown[]; names?: Readonly<Record<string, string>> };
export function highlightsView(store: Store, input: HighlightsInput) {
  const { now, timezone } = input, db = store.db, s = statements(db), dismissed = dismissedHighlights(db), names = input.names ?? {};
  const claudeLive = input.live.some(alert => typeof alert === 'object' && alert !== null && /^claude-/.test(String((alert as { key?: unknown }).key)));
  const day = now - ALERT_HOURS * 3_600_000, jobOf = (row: Row) => { const job = (JSON.parse(row.data) as { job?: unknown }).job; return typeof job === 'string' ? job : undefined; };
  // A scheduled job's reply that flagged a problem: it stands until 知道了 or a day on, then goes where it would have gone.
  // Only a job run's last word counts: an earlier flagged turn of the same run does not stand.
  const jobAlerts = (s.since.all(now - RECORD_DAYS * 86_400_000, 'alert') as unknown as Row[]).filter(row => jobOf(row) !== undefined), last = new Map<string, number>();
  for (const category of ['alert', 'digest', 'record'])
    for (const row of s.since.all(now - RECORD_DAYS * 86_400_000, category) as unknown as Row[]) { const job = jobOf(row); if (job) last.set(job, Math.max(last.get(job) ?? 0, row.id)); }
  const standingJobs = new Set(jobAlerts.filter(row => row.createdAt >= day && !dismissed.has(row.id) && last.get(jobOf(row)!) === row.id).map(row => row.id));
  const alerts = (s.since.all(day, 'alert') as unknown as Row[]).filter(row => {
    if (dismissed.has(row.id)) return false;
    if (jobOf(row) !== undefined) return standingJobs.has(row.id);
    if (STANDING_ALERT.test(row.key)) return true;
    if (CLAUDE_ALERT.test(row.key) && claudeLive) return false;
    const task = STALLED_TASK.test(row.key) ? /任务 #(\d+)/.exec(row.text)?.[1] : undefined;
    return task ? s.taskAfter.get(`task:${task}`, row.createdAt) === undefined : s.replyAfter.get(row.id) === undefined;
  }).map(row => {
    const title = jobTitle(db, jobOf(row), names);
    const data = JSON.parse(row.data) as { task?: number; actions?: unknown[] };
    const linked = data.task ?? Number((/^(?:out:local-alert:task-safeguard-)(\d+):/.exec(row.key)
      ?? (STALLED_TASK.test(row.key) ? /任务 #(\d+)/.exec(row.text) : undefined))?.[1]);
    const task = Number.isSafeInteger(linked) && linked > 0 ? linked : undefined;
    const actions = task ? ['open-task'] : undefined;
    return { eventId: row.id, createdAt: row.createdAt, ...(task ? { task, actions } : {}), ...(title ? { title: redact(title) } : {}), line: firstLine(redact(row.text)), text: redact(row.text) } as Entry;
  });
  // A task's scheduled run that flagged a problem stands in 待处理 the same way.
  const runs = scheduledTaskRuns(store, now - RECORD_DAYS * 86_400_000, names), seen = dismissedReports(db);
  const standing = (run: Run) => run.problem && run.entry.createdAt >= day && !seen.has(run.entry.ref!);
  alerts.push(...runs.filter(standing).map(run => run.entry));
  alerts.sort(newestFirst);
  const later = runs.filter(run => !standing(run)), taskDigests = later.filter(run => !run.routine).map(run => run.entry), taskRecords = later.filter(run => run.routine).map(run => run.entry);
  // Each job run's last word, a flagged one among them; one standing in 待处理 is not shown twice.
  const jobRuns = (rows: Row[], routine: boolean) => latestPerJob(db, [...rows, ...jobAlerts.filter(row => routineJob(db, jobOf(row)!) === routine)]
    .sort((a, b) => b.id - a.id), names).filter(entry => !standingJobs.has(entry.eventId!));
  const today = localDate(now, timezone);
  const digests = [...jobRuns(s.since.all(now - 36 * 3_600_000, 'digest') as unknown as Row[], false), ...taskDigests]
    .filter(entry => localDate(entry.createdAt, timezone) === today).sort(newestFirst).reverse();
  const records = [...jobRuns(s.since.all(now - RECORD_DAYS * 86_400_000, 'record') as unknown as Row[], true), ...taskRecords]
    .sort(newestFirst).slice(0, RECORD_LIMIT);
  return { pending: { live: input.live, alerts, cards: input.cards.filter(card => card.task === undefined) }, digests, records };
}

// The owner marks an alert seen (POST /api/highlights/dismiss): `{eventId}` an alert message,
// or `{ref}` the report of a task's scheduled run that flagged a problem.
export function dismissAlert(store: Store, body: Record<string, unknown> | undefined, now: number): 'ok' | 'invalid' | 'not-found' {
  const keys = body ? Object.keys(body) : [], s = statements(store.db);
  if (keys.length !== 1) return 'invalid';
  if (keys[0] === 'eventId') {
    const id = body!.eventId;
    if (!Number.isSafeInteger(id) || Number(id) <= 0) return 'invalid';
    if (s.alert.get(id as number) === undefined) return 'not-found';
    dismissHighlight(store.db, id as number, now);
    return 'ok';
  }
  const ref = body!.ref;
  if (keys[0] !== 'ref' || typeof ref !== 'string' || !/^report:task-report:./.test(ref) || ref.length > 300) return 'invalid';
  const row = s.report.get(ref.slice('report:'.length)) as { requestId: string; content: string; task: unknown } | undefined;
  if (!row || !Number.isSafeInteger(row.task) || !flagsProblem(reportEntryText(store, row.task as number, row))) return 'not-found';
  dismissReport(store.db, ref, now);
  return 'ok';
}
