// What went wrong when a task's turn failed, by the kind of account it ran on ( ⑥a, 需求屏 11、五节).
// Three answers: the login is gone ('auth'), the quota is used up ('quota'), or anything else ('other'). 'other'
// keeps the provider's own words and is never told to sign in again or to top up: not knowing is not a guess.
// Each kind of account says it its own way:
// - the owner's Claude subscription: claudeFault (claude-auth.ts), unchanged;
// - Codex: the rollout's `task_complete.error.codex_error_info` (Codex 0.165's names, read from its binary
//   2026-11-22: `unauthorized`, `usage_limit_exceeded`; a 429 after its retries and `rate_limit_exceeded` are a
//   moment's throttling, not a used-up quota);
// - an API key billed by use, or a relay (Claude Code with an endpoint): StopFailure's error type and words.
// A reset time is given only where one can be trusted: Codex's own reading of the same sign-in's windows.
import { claudeFault } from './claude-auth.ts';
import type { CodexQuota } from '../store/codex-quota.ts';

export type FaultKind = 'auth' | 'quota' | 'other';
export type FaultSource = 'claude' | 'codex' | 'agy' | 'api' | 'relay';
export type ProviderFault = { kind: FaultKind; source: FaultSource; resetAt?: number };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

// Codex's error names, as its rollout writes them: a string ("unauthorized") or an object keyed by the name.
export function codexErrorName(error: unknown): string | undefined {
  const info = object(error)?.codex_error_info;
  if (typeof info === 'string') return info;
  const keys = object(info) ? Object.keys(info as object) : [];
  return keys.length === 1 ? keys[0] : undefined;
}

export function codexFault(error: unknown): FaultKind {
  const name = codexErrorName(error);
  if (name === 'unauthorized') return 'auth';
  if (name === 'usage_limit_exceeded') return 'quota';
  return 'other';
}

// An API key or a relay, through Claude Code: its StopFailure's error type and the words Claude gives.
// A 429 here is the provider throttling, not a balance run out: 'other'. Words alone count only when
// they say it plainly (a status code or the provider's own phrase), so a stray "billing" in a reply does not.
const KEY_AUTH = /invalid (?:x-)?api[ -]?key|incorrect api key|\b401\b|unauthori[sz]ed|authentication[_ ]error/i;
const KEY_QUOTA = /insufficient (?:balance|credit|quota)|credit balance is too low|\b402\b|payment required|quota exceeded|余额不足|欠费/i;
export function keyFault(kind: string, detail: string): FaultKind {
  if (kind === 'authentication_failed' || KEY_AUTH.test(detail)) return 'auth';
  if (kind === 'billing_error' || KEY_QUOTA.test(detail)) return 'quota';
  return 'other';
}

// A Claude Code turn's fault: `account` says it ran on the owner's Claude subscription (main-backup-seat.ts),
// `relay` that its seat has an endpoint; otherwise it ran on an API key.
export function claudeCodeFault(kind: string, detail: string, where: { account: boolean; relay: boolean }): ProviderFault {
  if (where.account) return { kind: claudeFault(kind, detail) ?? 'other', source: 'claude' };
  return { kind: keyFault(kind, detail), source: where.relay ? 'relay' : 'api' };
}

// When a used-up Codex sign-in is good again: the latest reset of the windows it has used up, read by Codex
// itself (codex-limits.ts). None used up, or none with a time still ahead: unknown.
export function codexResetAt(quota: CodexQuota | undefined, now: number): number | undefined {
  const full = quota?.windows.filter(w => w.used >= 100 && w.resetsAt !== null && w.resetsAt > now) ?? [];
  return full.length ? Math.max(...full.map(w => w.resetsAt!)) : undefined;
}

export function codexTurnFault(error: unknown, quota: CodexQuota | undefined, now: number): ProviderFault {
  const kind = codexFault(error), resetAt = kind === 'quota' ? codexResetAt(quota, now) : undefined;
  return { kind, source: 'codex', ...(resetAt !== undefined ? { resetAt } : {}) };
}
