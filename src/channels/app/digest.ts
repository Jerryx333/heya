import { say } from '../../l10n/index.ts';
import { localTime, timeReached } from '../../schedule/index.ts';
import { redact } from '../../security/redact.ts';
import type { NotifyConfig } from '../../config/index.ts';
import type { Store } from '../../store/index.ts';
import type { OwnerSessions } from './owner-sessions.ts';
import { notifyDigest } from './notify.ts';

// Resolve a local calendar boundary using the zone's offset at that boundary,
// rather than subtracting elapsed hours (which fails across clock changes).
export function digestBoundary(date: string, slot: string, timezone: string): number {
  const target = Date.parse(`${date}T${slot}:00Z`);
  let instant = target;
  for (let i = 0; i < 4; i++) {
    const local = localTime(new Date(instant), timezone);
    const delta = target - Date.parse(`${local.date}T${local.time}Z`);
    if (!delta) break;
    instant += delta;
  }
  return instant;
}

type DigestOptions = { store: Store; config: NotifyConfig; timezone: string; now: () => number;
  reader: OwnerSessions; connected: () => boolean; stopped: () => boolean; log: (line: string) => void };

export class AppDigest {
  private busy = false;
  private options: DigestOptions;
  constructor(options: DigestOptions) { this.options = options; }

  // The App's digest page: the latest slot that has passed today (or the one asked for), worked out now, not stored.
  async view(slotAsked?: string): Promise<{ date: string; slot: string; from: number; to: number; summary: string;
    reports: string[]; completed: string[]; waiting: number; unreachable: string[] } | undefined> {
    const { store, config, timezone, now, reader } = this.options;
    const at = now(), local = localTime(new Date(at), timezone), slots = [...(config.digest ?? [])].sort();
    const passed = slots.filter(slot => timeReached(local.time, slot));
    const slot = slotAsked ?? passed.at(-1);
    if (!slot || !passed.includes(slot)) return;
    const index = slots.indexOf(slot), start = slots[index - 1] ?? '00:00';
    const from = digestBoundary(local.date, start, timezone), to = digestBoundary(local.date, slot, timezone);
    const snapshot = await reader.digestSince(from);
    const reports = store.appDigestReports(from, to).map(redact);
    const completed = [...new Map(snapshot.completed.filter(row => row.since <= to).map(row => [row.id, row])).values()].map(row => redact(row.repo));
    const waiting = store.appPending(at).filter(row => !row.answered).length + snapshot.sessions.filter(row => row.state === 'waiting').length;
    const period = start < '12:00' ? say().digestMorning : start < '18:00' ? say().digestAfternoon : say().digestToday;
    const parts = [...reports.length ? [say().digestReports(reports.length)] : [], ...completed.length ? [say().digestCompleted(completed.length)] : [],
      ...waiting ? [say().digestWaiting(waiting)] : [], ...snapshot.unreachable.map(host => say().digestUnreachable(host))];
    return { date: local.date, slot, from, to, summary: parts.length ? say().digestSummary(period, parts) : say().digestQuiet(period),
      reports, completed, waiting, unreachable: snapshot.unreachable };
  }

  async check(startup = false): Promise<void> {
    if (this.busy || this.options.stopped()) return;
    this.busy = true;
    const { store, config, timezone, now, reader, connected, stopped, log } = this.options;
    try {
      const at = now(), local = localTime(new Date(at), timezone), slots = [...(config.digest ?? [])].sort();
      for (const [index, slot] of slots.entries()) {
        if (stopped()) return;
        if (!timeReached(local.time, slot) || !store.claimAppDigest(local.date, slot)) continue;
        // Claim before any await: skips and failed sends are final as well.
        if ((startup && at - digestBoundary(local.date, slot, timezone) >= 30 * 60_000) || connected() || stopped()) continue;
        const since = digestBoundary(local.date, slots[index - 1] ?? '00:00', timezone);
        const snapshot = await reader.digestSince(since);
        if (stopped() || connected()) continue;
        const reports = store.appDigestReports(since, at);
        const completed = [...new Map(snapshot.completed.filter(row => row.since <= at).map(row => [row.id, row])).values()];
        const waiting = store.appPending(at).filter(row => !row.answered).length + snapshot.sessions.filter(row => row.state === 'waiting').length;
        if (!reports.length && !completed.length && !waiting && !snapshot.unreachable.length) continue;
        const names = (values: string[]) => values.length ? `（${values.slice(0, 3).map(redact).join('、')}${values.length > 3 ? '…' : ''}）` : '';
        // Name the period by its start: the noon digest covers the morning.
        const start = slots[index - 1] ?? '00:00';
        const period = start < '12:00' ? say().digestMorning : start < '18:00' ? say().digestAfternoon : say().digestToday;
        // Only the parts that are not zero, e.g. 「上午 heya 任务回报 2 件（…），Mac 会话做完 3 件（…），1 件等你」.
        const parts = [
          ...reports.length ? [say().digestNamedReports(reports.length, names(reports))] : [],
          ...completed.length ? [say().digestNamedCompleted(completed.length, names(completed.map(row => row.repo)))] : [],
          ...waiting ? [say().digestWaiting(waiting)] : [],
          ...snapshot.unreachable.map(host => say().digestUnreachable(host)),
        ];
        const summary = say().digestSummary(period, parts);
        notifyDigest(config, { date: local.date, slot, now: at, summary }, log);
      }
    } catch { log('app: digest failed'); }
    finally { this.busy = false; }
  }
}

export async function digestRequest(digest: AppDigest | undefined, request: import('./http.ts').AppRequest, response: import('./http.ts').AppResponse): Promise<void> {
  const slot = request.query.get('slot') ?? undefined;
  if (slot !== undefined && !/^\d{2}:\d{2}$/.test(slot)) { response.error(400, 'invalid'); return; }
  const view = await digest?.view(slot).catch(() => undefined);
  if (!view) { response.error(404, 'not-found'); return; }
  response.json(200, view);
}
