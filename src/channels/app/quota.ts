// Claude Code and Codex subscription quota for the App's seats (docs/app-api.md「额度」).
// heya keeps no quota of its own and never holds the credentials: it reads the
// caches other tools already keep (ccstatusline for Claude, a relay quota
// script for Codex, configured in app.quota) and, when one is old, runs that
// tool's own command so it fetches again. Only percentages and reset times
// leave this module: never an account name, a key or an error text.
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import type { QuotaConfig, QuotaSource } from '../../config/index.ts';
import { toolEnvironment } from '../../tools/index.ts';

export type QuotaWindow = { window: '5h' | 'week'; used: number; resetsAt: number | null };
export type QuotaJson = { name: 'claude' | 'codex'; at: number; windows: QuotaWindow[] };

// Older caches are not shown. Until 2026-11-07 this was 30 minutes (as in
// aiw's Codex bar), then 12 hours: Anthropic rate-limits
// ccstatusline for an hour at a time, and on 2026-11-08 it stayed limited from
// 07:52 into the night, so the Claude row went missing again. A weekly
// share is shown until its window resets (a passed reset reads as 0%), at most
// a week; the App marks one older than half an hour with the time it was read.
export const QUOTA_MAX_AGE = 7 * 86_400_000;
// A cache older than this is refreshed; ccstatusline fetches again after 180 s, the relay script after 120 s.
const REFRESH_AGE = 180_000;
// At most one start a minute per source; a run is killed after 30 s.
const REFRESH_GAP = 60_000;
const REFRESH_TIMEOUT = 30_000;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
export const percent = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : undefined;
const iso = (value: unknown): number | null => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
export const seconds = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null;

// A window whose reset has passed starts again from nothing.
export function window(name: QuotaWindow['window'], used: number | undefined, resetsAt: number | null, now: number): QuotaWindow[] {
  if (used === undefined) return [];
  return resetsAt !== null && resetsAt <= now ? [{ window: name, used: 0, resetsAt: null }] : [{ window: name, used, resetsAt }];
}

// The Usage page's windows ( ⑤a): the same, with the model a weekly share is for (null: all models).
export type UsageWindow = QuotaWindow & { model: string | null; remaining?: number };
export type UsageRead = { at: number; windows: UsageWindow[] };

function readCache(file: string, now: number): { at: number; cache: Record<string, unknown> } | undefined {
  let at: number, cache: Record<string, unknown> | undefined;
  try { at = statSync(file).mtimeMs; cache = object(JSON.parse(readFileSync(file, 'utf8'))); } catch { return undefined; }
  return cache && now - at <= QUOTA_MAX_AGE ? { at: Math.round(at), cache } : undefined;
}
// What ccstatusline's cache holds, field by field; a field missing or null gives no window.
const CCSTATUSLINE: ReadonlyArray<readonly [QuotaWindow['window'], string | null, string, string]> = [
  ['5h', null, 'sessionUsage', 'sessionResetAt'], ['week', null, 'weeklyUsage', 'weeklyResetAt'],
  ['week', 'Opus', 'weeklyOpusUsage', 'weeklyOpusResetAt'], ['week', 'Sonnet', 'weeklySonnetUsage', 'weeklySonnetResetAt'],
  ['week', 'Fable', 'fableUsage', 'fableResetAt']];
const withModel = (model: string | null) => (found: QuotaWindow): UsageWindow => ({ ...found, model });

// ccstatusline's ~/.cache/ccstatusline/usage.json, every window it has; it has no fetch time, so the file's is used.
export function claudeCacheWindows(file: string, now: number): UsageRead | undefined {
  const read = readCache(file, now);
  if (!read) return undefined;
  // A plan with no 5-hour limit still gets sessionUsage 0 from ccstatusline, with no reset time: no window
  // (Claude Code's own rate_limits said fiveHour null).
  const noSession = percent(read.cache.sessionUsage) === 0 && iso(read.cache.sessionResetAt) === null;
  const windows = CCSTATUSLINE.filter(([name]) => !(name === '5h' && noSession)).flatMap(([name, model, used, resets]) =>
    window(name, percent(read.cache[used]), iso(read.cache[resets]), now).map(withModel(model)));
  return windows.length ? { at: read.at, windows } : undefined;
}

// What bin/heya-statusline keeps from the rate_limits Claude Code gives heya's own sessions'
// status line: {week, fiveHour}, each {used, resetsAt (s)} or null; before  ⑤a
// the week alone, as {used, resetsAt}. Fetched at the file's time.
export function claudeLimitsWindows(file: string, now: number): UsageRead | undefined {
  const read = readCache(file, now);
  if (!read) return undefined;
  const legacy = 'used' in read.cache && !('week' in read.cache);
  const week = legacy ? read.cache : object(read.cache.week), five = legacy ? undefined : object(read.cache.fiveHour);
  const windows = [...window('5h', percent(five?.used), seconds(five?.resetsAt), now), ...window('week', percent(week?.used), seconds(week?.resetsAt), now)]
    .map(withModel(null));
  return windows.length ? { at: read.at, windows } : undefined;
}

// The seats keep the weekly share of all models only.
function weekOnly(read: UsageRead | undefined): QuotaJson | undefined {
  const week = read?.windows.find(found => found.window === 'week' && found.model === null);
  return read && week ? { name: 'claude', at: read.at, windows: [{ window: 'week', used: week.used, resetsAt: week.resetsAt }] } : undefined;
}
export const claudeQuota = (file: string, now: number): QuotaJson | undefined => weekOnly(claudeCacheWindows(file, now));
export const claudeLimits = (file: string, now: number): QuotaJson | undefined => weekOnly(claudeLimitsWindows(file, now));

// Both Claude sources for the Usage page: a window both have comes from the newer one; the
// row's time is that of the oldest source it used.
const ORDER = ['5h|', 'week|', 'week|Opus', 'week|Sonnet', 'week|Fable'];
// cacheAt: when ccstatusline's own cache was read (its refresh goes by that alone).
export function claudeUsage(file: string | undefined, limits: string | undefined, now: number): UsageRead & { cacheAt: number | undefined } | undefined {
  const cache = file ? claudeCacheWindows(file, now) : undefined;
  const reads = [cache, limits ? claudeLimitsWindows(limits, now) : undefined]
    .filter((read): read is UsageRead => read !== undefined).sort((a, b) => a.at - b.at);
  const chosen = new Map<string, { at: number; found: UsageWindow }>();
  for (const read of reads) for (const found of read.windows) chosen.set(`${found.window}|${found.model ?? ''}`, { at: read.at, found });
  if (!chosen.size) return undefined;
  const rank = (key: string) => ORDER.indexOf(key) < 0 ? ORDER.length : ORDER.indexOf(key);
  return { at: Math.min(...[...chosen.values()].map(entry => entry.at)), cacheAt: cache?.at,
    windows: [...chosen.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([, entry]) => entry.found) };
}

// The relay quota script's cache: one item per upstream account
// behind the key; the busiest one is what runs out first.
export function codexQuota(file: string, now: number): QuotaJson | undefined {
  let cache: Record<string, unknown> | undefined;
  try { cache = object(JSON.parse(readFileSync(file, 'utf8'))); } catch { return undefined; }
  const at = seconds(cache?.fetched_at);
  if (at === null || now - at > QUOTA_MAX_AGE || !Array.isArray(cache!.items)) return undefined;
  let week: QuotaWindow | undefined;
  for (const item of cache!.items) {
    const data = object(object(item)?.seven_day), used = percent(data?.utilization);
    const [found] = window('week', used, seconds(data?.resets_at), now);
    if (found && (!week || found.used > week.used)) week = found;
  }
  return week ? { name: 'codex', at, windows: [week] } : undefined;
}

export type QuotaRun = (argv: string[]) => void;

// The tool's own command, stdin `{}` (ccstatusline reads a status line input),
// output discarded, run from / so ccstatusline finds no repository; it writes its cache itself.
export const runRefresh: QuotaRun = argv => {
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd: '/', env: toolEnvironment(), shell: false, stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), REFRESH_TIMEOUT);
    timer.unref();
    child.on('error', () => clearTimeout(timer));
    child.on('close', () => clearTimeout(timer));
    child.stdin.on('error', () => { /* It may not read stdin. */ });
    child.stdin.end('{}');
  } catch { /* Shown as no quota until a refresh works. */ }
};

export class Quota {
  private readonly started = new Map<string, number>();
  private readonly config: QuotaConfig;
  private readonly run: QuotaRun;
  private readonly limits: string | undefined;
  // limits: bin/heya-statusline's file, read beside ccstatusline's; the newer one is shown.
  constructor(config: QuotaConfig, run: QuotaRun = runRefresh, limits?: string) {
    this.config = config;
    this.run = run;
    this.limits = limits;
  }
  read(now: number): QuotaJson[] {
    const out: QuotaJson[] = [];
    for (const [name, read] of [['claude', claudeQuota], ['codex', codexQuota]] as const) {
      const source = this.config[name];
      if (!source) continue;
      let quota = read(source.file, now);
      // Fresh limits from heya's own sessions need no ccstatusline request, which Anthropic rate-limits.
      const limits = name === 'claude' && this.limits ? claudeLimits(this.limits, now) : undefined;
      if (limits && (!quota || limits.at > quota.at)) quota = limits;
      this.refresh(name, source, quota?.at, now);
      if (quota) out.push(quota);
    }
    return out;
  }
  // The Usage page's Claude row ( ⑤a): every window. ccstatusline is refreshed by its own
  // cache's age, not the newer of the two: heya's sessions keep the limits file
  // fresh, but the per-model weekly shares come from ccstatusline alone.
  claudeUsage(now: number): UsageRead | undefined {
    const source = this.config.claude, usage = claudeUsage(source?.file, this.limits, now);
    if (source) this.refresh('claude', source, usage?.cacheAt, now);
    return usage && { at: usage.at, windows: usage.windows };
  }
  private refresh(name: string, source: QuotaSource, at: number | undefined, now: number) {
    if (!source.refresh || (at !== undefined && now - at < REFRESH_AGE)) return;
    const last = this.started.get(name);
    if (last !== undefined && now >= last && now - last < REFRESH_GAP) return;
    this.started.set(name, now);
    this.run(source.refresh);
  }
}
