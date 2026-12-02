import { nextSchedule, scheduleInstant } from '../../agent/schedules.ts';
import { localTime } from '../../schedule/index.ts';
import { say } from '../../l10n/index.ts';
import type { AgentSchedule, Store } from '../../store/index.ts';

// What a task in 在等别的 waits for: the schedule it set, when that comes next
// (`at`, ms) or the task it waits to finish (`after`). The soonest of its open schedules; one with a time comes first.
export type WaitingFor = { title: string; at?: number; after?: number };

export function waitingFor(rows: readonly AgentSchedule[], runs: readonly { scheduleId: number; date: string }[], task: number, timezone: string, now: number): WaitingFor | undefined {
  const today = localTime(new Date(now), timezone).date;
  let best: WaitingFor | undefined;
  for (const row of rows) {
    if (row.task !== task || row.doneAt !== null || row.cancelledAt !== null) continue;
    if ('after' in row.rule) { best ??= { title: row.title, after: row.rule.after }; continue; }
    const ranToday = runs.some(run => run.scheduleId === row.id && run.date === today);
    let at: number | undefined;
    try { at = scheduleInstant(nextSchedule(row.rule, timezone, now, ranToday), timezone); } catch { continue; } // a bad rule: no time, the list still comes
    if (at !== undefined && (best?.at === undefined || at < best.at)) best = { title: row.title, at };
  }
  return best;
}

// A row in 在等别的 with no schedule to name: Heya is asking it where it stopped, or what was said to it
// has not reached its session or the other computer yet. The apps write a title with no time as it is.
export function waitingNote(reason: string): WaitingFor | undefined {
  if (reason === 'approval-reported') return { title: say().taskWaitingApprovalReported };
  return reason === 'asking' ? { title: say().taskWaitingAsking } : reason === 'undelivered' ? { title: say().taskWaitingUndelivered } : undefined;
}

// Read once per list: the schedules and their runs, for every row in 在等别的.
export function waitingLookup(store: Store, timezone: string, now: number): (task: number) => WaitingFor | undefined {
  let rows: AgentSchedule[] | undefined, runs: { scheduleId: number; date: string }[] | undefined;
  return task => waitingFor(rows ??= store.agentSchedules(), runs ??= store.agentScheduleRuns(), task, timezone, now);
}
