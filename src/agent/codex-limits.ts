// ChatGPT subscription limits of each sign-in ( ⑤a, the Usage page): every turn of a
// Codex session heya runs ends with a Stop, and the rollout's `token_count` events carry
// `rate_limits` (codex 0.170: {limit_id, limit_name, primary, secondary, plan_type, …}, each
// window {used_percent, window_minutes, resets_at (s)}). The last one in the tail is kept
// for the sign-in the rollout lies under (CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl).
// Only sessions heya runs are read: never the owner's own terminal sessions in that home.
// Anything unreadable is skipped without a word; the turn's ingest goes on as before.
import { realpathSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { transcriptTail } from './rotation.ts';
import { saveCodexQuota, type CodexQuota, type CodexWindow } from '../store/codex-quota.ts';

const ROLLOUT = /^(\/.+)\/sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[^/]+\.jsonl$/;
// The default bucket: Codex's own name for it, or none (older codex). Another bucket
// (limit_id other than codex: a limit of some models of its own) is skipped.
const DEFAULT_BUCKET = new Set([undefined, null, 'codex']);
const PLANS: Record<string, string> = { free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

// 300 minutes is the 5-hour window, 10080 the week; within a tenth of either counts as it,
// any other length is no window the page shows.
export function codexWindowName(minutes: unknown): CodexWindow['window'] | undefined {
  const value = finite(minutes);
  if (value === undefined) return undefined;
  if (Math.abs(value - 300) <= 30) return '5h';
  if (Math.abs(value - 10_080) <= 1_008) return 'week';
  return undefined;
}

function windows(limits: Record<string, unknown>, at: number): CodexWindow[] {
  const out: CodexWindow[] = [];
  for (const key of ['primary', 'secondary']) {
    const entry = object(limits[key]), name = codexWindowName(entry?.window_minutes), used = finite(entry?.used_percent);
    if (!entry || !name || used === undefined || out.some(found => found.window === name)) continue;
    const resets = finite(entry.resets_at), relative = finite(entry.resets_in_seconds);
    const resetsAt = resets !== undefined && resets > 0 ? Math.round(resets * 1000) : relative !== undefined && relative >= 0 ? at + Math.round(relative * 1000) : null;
    out.push({ window: name, used: Math.min(100, Math.max(0, Math.round(used))), resetsAt });
  }
  return out.sort((a, b) => (a.window === '5h' ? 0 : 1) - (b.window === '5h' ? 0 : 1));
}

// The sign-in's limits as the rollout's last default-bucket reading with a window gives them.
// tail: the rollout's tail when already read (ingest reads it once for this and the context in use).
export function codexLimits(path: unknown, now: number, tailBytes = 1024 * 1024, tail?: string[]): CodexQuota | undefined {
  if (typeof path !== 'string') return undefined;
  const rollout = ROLLOUT.exec(path);
  if (!rollout) return undefined;
  const lines = tail ?? transcriptTail(path, tailBytes);
  if (!lines) return undefined;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].includes('"rate_limits"')) continue;
    let entry: Record<string, unknown> | undefined;
    try { entry = object(JSON.parse(lines[index])); } catch { continue; }
    const payload = object(entry?.payload), limits = object(payload?.rate_limits);
    if (entry?.type !== 'event_msg' || payload?.type !== 'token_count' || !limits || !DEFAULT_BUCKET.has(limits.limit_id as string | null | undefined)) continue;
    const stamp = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    const at = Number.isFinite(stamp) ? stamp : now;
    const found = windows(limits, at);
    if (!found.length) continue;
    let home = rollout[1]!;
    try { home = realpathSync(home); } catch { /* Kept as written. */ }
    return { home, at, plan: typeof limits.plan_type === 'string' ? PLANS[limits.plan_type] ?? null : null, windows: found };
  }
  return undefined;
}

export function recordCodexLimits(db: DatabaseSync, path: unknown, now: number, tail?: string[]): void {
  try {
    const found = codexLimits(path, now, undefined, tail);
    if (found) saveCodexQuota(db, found);
  } catch { /* The Usage page goes without; the turn does not. */ }
}
