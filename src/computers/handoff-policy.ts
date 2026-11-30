// The origin's guard file a moved task carries with it (split out of handoff.ts).
import type { Store } from '../store/index.ts';
import { triageTaskEvent } from '../store/triage.ts';
import { parseGuard, type GuardFile } from '../agent/guard.ts';
import type { Envelope } from './outbox.ts';

// The origin's guard file for a start envelope; checked again where it lands (policyOf).
export function policyField(policy?: () => GuardFile | undefined, store?: Store, task?: number): { policy?: GuardFile } {
  try {
    const file = policy?.();
    if (!file) return {};
    const triage = store && task !== undefined && triageTaskEvent(store, task);
    return { policy: { ...file, rules: file.rules.flatMap(rule => rule.builtin !== 'github-write' ? [rule] : triage ? [{ ...rule, triageTask: true as const }] : []) } };
  } catch { return {}; }
}
// A start's rules, kept only when they parse as a guard file does (guard.ts parseGuard): else none.
export function policyOf(e: Envelope): string | null {
  const file = e.policy === undefined ? undefined : parseGuard(JSON.stringify(e.policy));
  return file ? JSON.stringify(file.rules) : null;
}
