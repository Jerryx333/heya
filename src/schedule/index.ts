import type { ScheduleConfig } from '../config/index.ts';
import { defaultOutlet } from '../channels/outlet.ts';
import type { InboundMessage } from '../channels/types.ts';

export const SCHEDULE_PREFIX = '[定时任务 ';
export type Run = { jobId: string; date: string };
// Durable admission is the authority; the local record only avoids extra submissions.
export async function submitSchedule(job: ScheduleConfig, date: string, owner: string,
  core: { submit(message: InboundMessage): Promise<unknown> },
  store: { claimSchedule(jobId: string, date: string): boolean; recordDestination(requestId: string, destination: string): void },
  homeChannelId?: string) {
  const requestId = `cron:${job.id}:${date}`;
  store.recordDestination(requestId, defaultOutlet({ ownerUserId: owner, homeChannelId }));
  await core.submit({ id: requestId, requestId, authorId: owner, dm: true,
    content: `${SCHEDULE_PREFIX}${job.id}] ${job.prompt}` });
  store.claimSchedule(job.id, date);
}
export function localTime(now: Date, timezone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hourCycle: 'h23',
  }).formatToParts(now).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}`,
    weekday: parts.weekday };
}
export function timeReached(time: string, at: string): boolean {
  return time >= (at.length === 5 ? `${at}:00` : at);
}
export function dayMatches(days: ScheduleConfig['days'], local: ReturnType<typeof localTime>): boolean {
  if (days === 'daily') return true;
  if (days === 'weekdays') return !['Sat', 'Sun'].includes(local.weekday);
  // UTC midnights represent calendar dates here, not instants in the configured zone.
  const elapsedDays = (Date.parse(`${local.date}T00:00:00Z`) - Date.parse(`${days.from}T00:00:00Z`)) / 86_400_000;
  return elapsedDays >= 0 && elapsedDays % days.every === 0;
}
// Only the current calendar date is considered, irrespective of missing past records.
export function dueSchedules(jobs: readonly ScheduleConfig[], timezone: string, now: Date, runs: readonly Run[]): Run[] {
  const local = localTime(now, timezone);
  return jobs.filter(job => timeReached(local.time, job.at)
    && dayMatches(job.days, local)
    && !runs.some(run => run.jobId === job.id && run.date === local.date))
    .map(job => ({ jobId: job.id, date: local.date }));
}
