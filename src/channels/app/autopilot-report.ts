import type { DatabaseSync } from 'node:sqlite';
import { autopilotOn, claimReport, grantsBetween, priorReportCutoff, storedReport, verdictsBetween, type GrantRow } from '../../store/autopilot.ts';
import { taskLock } from '../../store/task-locks.ts';
import { localTime } from '../../schedule/index.ts';
import { digestBoundary } from './digest.ts';
import { openTaskColumns } from './task-columns.ts';
import { redactValue } from '../../security/redact.ts';

export type ReportItem = { taskId: number; title: string; why?: string; evidence?: string; round?: number; endedAt?: number };
export type DailyReport = {
  date: string;
  from: number;
  to: number;
  done: ReportItem[];
  granted: GrantRow[];
  held: ReportItem[];
  failed: ReportItem[];
};

export function buildDailyReport(db: DatabaseSync, from: number, to: number): DailyReport {
  const report: DailyReport = { date: new Date(to).toISOString().slice(0, 10), from, to,
    done: [], granted: grantsBetween(db, from, to), held: [], failed: [] };
  const title = (id: number) => taskLock(db, id) ? '锁定任务' : String(db.prepare('SELECT title FROM agent_tasks WHERE id=?').get(id)?.title ?? `#${id}`);
  for (const row of verdictsBetween(db, from, to)) {
    const item = { taskId: row.taskId, title: title(row.taskId), round: row.round, endedAt: row.at };
    if (row.passed) report.done.push({ ...item, ...(row.evidence && !taskLock(db, row.taskId) ? { evidence: row.evidence } : {}) });
    else report.failed.push({ ...item, why: (JSON.parse(row.missing) as string[]).join('、') });
  }
  const withVerdict = new Set([...report.done, ...report.failed].map(item => item.taskId));
  for (const column of openTaskColumns(db, to)) {
    if (column.at <= from || column.at > to || column.result.reason !== 'autopilot-held'
      || withVerdict.has(column.id) || !autopilotOn(db, column.id)) continue;
    const event = db.prepare(`SELECT json_extract(provenance,'$.event') AS event FROM agent_requests
      WHERE logical='main' AND replyTo=? AND json_valid(provenance) AND json_extract(provenance,'$.kind')='task'
      ORDER BY rowid DESC LIMIT 1`).get(`task:${column.id}`);
    const item = { taskId: column.id, title: title(column.id) };
    if (event?.event === 'error') report.failed.push({ ...item, why: '任务报错' });
    else {
      const reason = column.heldFor;
      const why = reason === 'undelivered' ? '消息未送达' : reason === 'long-command' ? '后台命令长时间无进展' :
        reason === 'halfway' ? '追问后未报去向' : reason === 'reopened' ? '重开后等继续' : '任务停在中途';
      report.held.push({ ...item, why });
    }
  }
  return redactValue(report);
}

type ReporterOptions = { db: DatabaseSync; timezone: string; reportAt?: string; now: () => number; send: (report: DailyReport) => void; log: (line: string) => void };

export class AutopilotReporter {
  private readonly options: ReporterOptions;

  constructor(options: ReporterOptions) { this.options = options; }

  async check(): Promise<void> {
    const { db, timezone, reportAt = '21:00', now, send, log } = this.options;
    try {
      const at = now();
      const { date } = localTime(new Date(at), timezone);
      const to = digestBoundary(date, reportAt, timezone);
      if (at < to || this.view(date)) return;
      const from = priorReportCutoff(db, date) ?? digestBoundary(date, '00:00', timezone) - 1;
      const report = { ...buildDailyReport(db, from, to), date };
      if (claimReport(db, date, to, report) && (report.done.length || report.granted.length || report.held.length || report.failed.length)) send(report);
    } catch { log('app: autopilot report failed'); }
  }

  view(date?: string): DailyReport | undefined {
    return storedReport(this.options.db, date) as DailyReport | undefined;
  }
}
