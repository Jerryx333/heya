// The team's writes: the App's /app/team routes and `heya team` change it through
// these, so both check the same way. `expected` is the version the caller saw — the App's
// page sends what it opened, and an older one is a conflict it refreshes on; 'latest' (the
// CLI) reads it inside the same transaction, so nothing written meanwhile is overwritten
// unseen. Errors are codes the route turns into 4xx: guard, rule, seats, revision, not-found.
import type { Store } from '../store/index.ts';
import { moveRule, policy, policyUpdatedAt, ruleById, ruleSeatsBlocked, saveRuleFromTask, upsertRule, writePolicy } from './policy.ts';
import { syncTeam } from './service.ts';
import { LANES, type GuardId, type Lane, type Policy, type Roster, type Rule } from './types.ts';

export type PolicyChange = { guard: GuardId; enabled: boolean };
export type Conflict<T> = { conflict: T };

export function changePolicy(store: Store, change: PolicyChange, expected: number | 'latest', now: number): (Policy & { updatedAt: number }) | Conflict<Policy & { updatedAt: number }> {
  const result = store.transaction(() => {
    if (expected !== 'latest' && expected !== policyUpdatedAt(store)) return { conflict: { ...policy(store), updatedAt: policyUpdatedAt(store) } };
    const next = policy(store);
    if (!Object.hasOwn(next.guards, String(change.guard)) || typeof change.enabled !== 'boolean') throw new Error('guard');
    next.guards[change.guard] = change.enabled;
    writePolicy(store, next, Math.max(now, policyUpdatedAt(store) + 1)); return { ...next, updatedAt: policyUpdatedAt(store) };
  });
  syncTeam(store);
  return result;
}

// One rule: a new one (no id), one changed or moved (id), or one deleted. kind/lane fall
// back on the rule's own; `before` moves it; fromTask saves it the way the task card does.
export type RuleChange = { id?: number; delete?: true; kind?: unknown; lane?: unknown; seats?: unknown; before?: unknown; fromTask?: number };
export function changeRule(store: Store, roster: Roster, change: RuleChange, expected: number | null | 'latest', now: number): Rule | { deleted: true } | Conflict<Rule> {
  if (expected !== 'latest' && expected !== null && (!Number.isSafeInteger(expected) || expected < 1)) throw new Error('revision');
  return store.transaction(() => {
    const current = policy(store), old = change.id === undefined ? undefined : ruleById(store, change.id);
    if (change.id !== undefined && !old) throw new Error('not-found');
    const revision = expected === 'latest' ? old?.revision ?? null : expected;
    if (old && old.revision !== revision) return { conflict: old };
    if (old && Object.hasOwn(change, 'before')) {
      if (change.before !== null && !Number.isSafeInteger(change.before)) throw new Error('rule');
      return moveRule(store, old.id, change.before as number | null, old.revision, now);
    }
    if (change.delete) {
      store.db.prepare('DELETE FROM team_rules WHERE id=?').run(old!.id); store.markSeatSwitched(now); return { deleted: true as const };
    }
    if (!Array.isArray(change.seats) || change.seats.some(name => typeof name !== 'string' || !roster.models.some(model => model.seat === name))) throw new Error('seats');
    const kind = change.kind ?? old?.kind, lane = change.lane ?? old?.lane;
    if (typeof kind !== 'string' || !LANES.includes(lane as Lane)) throw new Error('rule');
    if (ruleSeatsBlocked(roster, lane as Lane, change.seats as string[]) !== undefined) throw new Error('seats');
    // Addressing an ID cannot silently overwrite another rule with the same kind/lane.
    if (old && (old.kind !== kind.trim() || old.lane !== lane)) {
      const duplicate = current.rules.find(rule => rule.kind === kind.trim() && rule.lane === lane);
      if (duplicate) return { conflict: duplicate };
      store.db.prepare('UPDATE team_rules SET kind=?,lane=? WHERE id=?').run(kind.trim(), String(lane), old.id);
    }
    const seats = change.seats as string[];
    if (change.fromTask !== undefined) return saveRuleFromTask(store, { kind, lane: lane as Lane, seats, expectedRevision: revision, taskId: change.fromTask }, now);
    // A new rule from the CLI: one of this kind and lane already there is changed, not duplicated.
    const same = expected === 'latest' && !old ? current.rules.find(rule => rule.kind === kind.trim() && rule.lane === lane) : undefined;
    return upsertRule(store, { kind, lane: lane as Lane, seats, origin: 'typed' }, same ? same.revision : revision, now);
  });
}
