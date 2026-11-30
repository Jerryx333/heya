// 有停止条件的定时：结果与具体请求绑定；所有通知先持久化，由 App 投影。
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from './index.ts';
import { type AgentSchedule, SCHEDULE_LIMIT } from './schedules.ts';
import { redact } from '../security/redact.ts';
const DAY = 86_400_000;
export type WatchResult = 'unchanged' | 'changed' | 'found';
export function watchSchema(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(agent_schedules)').all().map(row => row.name);
  for (const [name, type] of [['watchUntil', 'TEXT'], ['watchDays', 'INTEGER'], ['watchExpiresAt', 'INTEGER'], ['watchQuestion', 'TEXT']])
    if (!columns.includes(name)) db.exec(`ALTER TABLE agent_schedules ADD COLUMN ${name} ${type}`);
  db.exec(`CREATE TABLE IF NOT EXISTS schedule_watch_results (
    run TEXT PRIMARY KEY, result TEXT NOT NULL, evidence TEXT NOT NULL, finishedAt INTEGER);
    CREATE TABLE IF NOT EXISTS schedule_watch_report_runs (report TEXT NOT NULL, run TEXT NOT NULL, PRIMARY KEY(report,run));
    CREATE TABLE IF NOT EXISTS schedule_watch_reports (report TEXT PRIMARY KEY, quiet INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS schedule_watch_notifications (
      key TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, createdAt INTEGER NOT NULL, notifiedAt INTEGER);
    CREATE INDEX IF NOT EXISTS schedule_watch_pending ON schedule_watch_notifications(createdAt) WHERE notifiedAt IS NULL;`);
}
export function watchResult(db: DatabaseSync, run: string): { result: WatchResult; evidence: string; finishedAt: number | null } | undefined {
  return db.prepare('SELECT result,evidence,finishedAt FROM schedule_watch_results WHERE run=?').get(run) as ReturnType<typeof watchResult>;
}
export function watchReportRuns(db: DatabaseSync, report: string): string[] {
  return db.prepare('SELECT run FROM schedule_watch_report_runs WHERE report=?').all(report).map(row => String(row.run));
}
export function quietWatchReport(db: DatabaseSync, report: string): boolean {
  return db.prepare('SELECT 1 FROM schedule_watch_reports WHERE report=? AND quiet=1').get(report) !== undefined;
}
function notify(store: Store, key: string, title: string, body: string, now: number): void {
  store.prepare('INSERT OR IGNORE INTO schedule_watch_notifications(key,title,body,createdAt) VALUES (?,?,?,?)')
    .run(key, redact(title), redact(body), now);
}
export function recordWatchResult(store: Store, logical: string, payload: Record<string, unknown>, remote = false): { ok: boolean; error?: string } {
  const { run, result, evidence } = payload;
  if (typeof run !== 'string' || !/^later:[1-9]\d*:\d{4}-\d{2}-\d{2}$/.test(run)
    || !['unchanged', 'changed', 'found'].includes(String(result)) || typeof evidence !== 'string'
    || !evidence.trim() || Array.from(evidence).length > 4000 || evidence.includes('\0')) return { ok: false, error: 'watch-result' };
  if (result === 'found' && !/https?:\/\/\S+|原文摘录[：:]\s*\S/.test(evidence)) return { ok: false, error: 'watch-evidence' };
  const request = store.agentRequest(run), id = Number(run.split(':')[1]);
  const schedule = store.prepare('SELECT watchUntil FROM agent_schedules WHERE id=?').get(id);
  // Remote requests are marked answered when forwarded; the authenticated ledger binds the task.
  const forwarded = remote && request?.logical === logical
    && store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_forwarded'").get()
    && store.prepare('SELECT 1 FROM computer_forwarded WHERE task=? AND requestId=? AND answeredAt IS NULL').get(Number(logical.slice(5)), run);
  if (!schedule?.watchUntil || !request || request.logical !== logical || !(remote ? forwarded : ['sending', 'sent'].includes(request.status)))
    return { ok: false, error: 'watch-run' };
  const previous = watchResult(store.db, run), safe = redact(evidence.trim());
  if (previous) return previous.result === result && previous.evidence === safe ? { ok: true } : { ok: false, error: 'watch-conflict' };
  store.prepare('INSERT INTO schedule_watch_results(run,result,evidence) VALUES (?,?,?)').run(run, String(result), safe);
  return { ok: true };
}
// Called within the same transaction as the reply, before category/digest projections.
export function finishWatchRuns(store: Store, ids: readonly string[], report: string, content: string, now: number): void {
  if (!ids.some(id => /^later:/.test(id))) return;
  // A legacy reply must still be delivered when its scheduling metadata is absent.
  // Category projection reports that fault through its existing fallback.
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_schedules'").get()) return;
  let unchanged = 0, watched = 0;
  for (const run of ids) {
    const match = /^later:(\d+):/.exec(run);
    if (!match) continue;
    const row = store.prepare('SELECT id,title,watchUntil,watchQuestion FROM agent_schedules WHERE id=?').get(Number(match[1]));
    if (!row?.watchUntil) continue;
    watched++;
    store.prepare('INSERT OR IGNORE INTO schedule_watch_report_runs(report,run) VALUES (?,?)').run(report, run);
    let result = watchResult(store.db, run);
    if (!result) {
      store.prepare("INSERT INTO schedule_watch_results(run,result,evidence) VALUES (?,'changed',?)").run(run, redact(content).slice(0, 4000) || '本轮没有报结果');
      result = watchResult(store.db, run)!;
    }
    if (result.result === 'unchanged') unchanged++;
    if (result.finishedAt !== null) continue;
    store.prepare('UPDATE schedule_watch_results SET finishedAt=? WHERE run=?').run(now, run);
    if (result.result === 'found') {
      store.prepare('UPDATE agent_schedules SET doneAt=? WHERE id=?').run(now, row.id);
      const question = typeof row.watchQuestion === 'string' ? store.agentQuestion(row.watchQuestion) : undefined;
      if (question?.status === 'pending') store.endQuestion(question, 'ended', 'system', now);
    }
    if (result.result !== 'unchanged') notify(store, run, `${row.title}：${result.result === 'found' ? '盯到了' : '有新情况'}`, result.evidence, now);
  }
  if (watched && watched === ids.length)
    store.prepare('INSERT OR IGNORE INTO schedule_watch_reports(report,quiet) VALUES (?,?)').run(report, unchanged === ids.length ? 1 : 0);
}
export function resumeWatch(store: Store, id: number, now: number): boolean {
  return store.transaction(() => {
    const row = store.prepare('SELECT watchQuestion FROM agent_schedules WHERE id=? AND watchUntil IS NOT NULL AND cancelledAt IS NULL').get(id);
    if (!row) return false;
    if (store.activeAgentScheduleCount() >= SCHEDULE_LIMIT && store.prepare('SELECT 1 FROM agent_schedules WHERE id=? AND doneAt IS NOT NULL').get(id)) return false;
    if (typeof row.watchQuestion === 'string') {
      const question = store.agentQuestion(row.watchQuestion);
      if (question?.status === 'pending') store.endQuestion(question, 'ended', 'system', now);
    }
    store.prepare('UPDATE agent_schedules SET doneAt=NULL,missedAt=NULL,watchQuestion=NULL,watchDays=30,watchExpiresAt=? WHERE id=?').run(now + 30 * DAY, id);
    return true;
  });
}
// The normal scheduler tick drives expiration; update its snapshot after each successful transaction.
export function watchTick(store: Store, now: number, rows: readonly AgentSchedule[]): void {
  for (const row of rows.filter(row => row.until && row.doneAt === null && (row.watchExpiresAt ?? Infinity) <= now)) {
    // callId is stable across a crash between creating the card and linking it.
    const callId = `watch:${row.id}:${row.watchExpiresAt}`;
    const existing = store.prepare('SELECT id FROM agent_questions WHERE callId=?').get(callId);
    const question = existing ? store.agentQuestion(String(existing.id))! : store.createAgentQuestion({ callId, logical: `watch:${row.id}`, destination: row.destination, kind: 'ask',
      questions: [{ question: `「${row.title}」到期还没盯到：${row.until}。要继续吗？`, multiSelect: false,
        options: [{ label: '再盯30天' }, { label: '不盯了' }] }] }, 3 * DAY, now);
    const updated = { ...row, watchQuestion: question.id as string | null };
    store.transaction(() => {
      store.prepare('UPDATE agent_schedules SET watchQuestion=? WHERE id=?').run(question.id, row.id);
      notify(store, callId, `${row.title}：要续盯吗？`, '到期还没盯到。请选择「再盯30天」或「不盯了」，3天没回就停。', question.createdAt);
      const answer = question.answers[0];
      if (question.status === 'answered' && (answer.selected.includes(0) || answer.text?.trim() === '再盯30天')) {
        updated.watchQuestion = null;
        updated.days = 30;
        updated.watchExpiresAt = (question.answeredAt ?? now) + 30 * DAY;
        store.prepare('UPDATE agent_schedules SET watchQuestion=NULL,watchDays=30,watchExpiresAt=? WHERE id=?').run(updated.watchExpiresAt, row.id);
      } else if (question.status !== 'pending' || question.expiresAt <= now) {
        if (question.status === 'pending') store.endQuestion(question, 'expired', 'timeout', now);
        store.prepare('UPDATE agent_schedules SET doneAt=? WHERE id=?').run(now, row.id);
        updated.doneAt = now;
      }
    });
    Object.assign(row, updated);
  }
}
