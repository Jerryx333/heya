import { say } from '../l10n/index.ts';
import { LANES, type GuardId, type Lane, type ModelSeat, type Pick, type Policy, type Roster } from './types.ts';

// Only guards that still decide anything live here. private-to-trusted is retired: the policy
// may still carry the old key, but no candidate is filtered by it.
export const GUARDS: Partial<Record<GuardId, { label: string; allow(seat: ModelSeat, lane: Lane, ctx: { write: ModelSeat | null }): boolean }>> = {
  'cross-vendor-review': { label: '写的代码换一家公司的 AI 检查', allow: (seat, lane, ctx) => lane !== 'review'
    || !!ctx.write?.maker && !!seat.maker && seat.maker !== ctx.write.maker },
};

// One place decides who a piece of work may go to: the task's own list for that lane, then a
// matching dispatch rule, then the Agent page's lane order (agent_choice lane:change/check/research).
// An empty page order (including「主 Agent 自己做」) has no seats: the caller falls back to SELF_PICK.
export type LaneChoice = { seats: string[]; by: 'named' | 'rule' | 'page' | 'off'; ruleKind?: string };
export function resolveLane(input: { lane: Lane; kind: string | null; policy: Policy; explicit?: string[] | null; dispatchOff?: boolean }): LaneChoice {
  if (input.dispatchOff && input.explicit === undefined) return { seats: [], by: 'off' };
  if (input.explicit !== undefined) return { seats: input.explicit ? [...input.explicit] : [], by: 'named' };
  const rule = input.policy.rules.find(rule => rule.kind === input.kind && rule.lane === input.lane);
  if (rule) return { seats: [...rule.seats], by: 'rule', ruleKind: rule.kind };
  return { seats: [...input.policy.fallback[input.lane]], by: 'page' };
}

// A task's stored allow list as explicit input for resolveLane: a lane it names with seats wins,
// one it says is not used this time (stored as '', tasks.ts keepNone) has no seats and stops there;
// a lane it leaves empty (including the all-null list a hand-over task starts with) falls through
// to the rules and the Agent page. `pick` only runs for hand-over tasks, whose guard lets the
// selector choose rather than treating the opening list as a hard limit.
export function taskLaneChoice(input: { allow: string | null | undefined; lane: Lane; kind: string | null; policy: Policy; dispatchOff?: boolean }): LaneChoice {
  let explicit: string[] | undefined;
  if (input.allow) {
    try {
      const parsed = JSON.parse(input.allow) as Record<string, unknown>;
      const value = parsed && typeof parsed === 'object' ? parsed[input.lane] : undefined;
      if (value === '') return resolveLane({ lane: input.lane, kind: input.kind, policy: input.policy, explicit: null }); // 明说这次不用
      if (typeof value === 'string') explicit = value.split('+');
    } catch { /* A broken row is no list; the rules and the page still decide. */ }
  }
  return resolveLane({ lane: input.lane, kind: input.kind, policy: input.policy, explicit, ...(input.dispatchOff ? { dispatchOff: true } : {}) });
}

// The classified kind a task was given (heya's pick record), for matching a rule at dispatch time.
export function taskKind(pick: string | null | undefined): string | null {
  try {
    const value = pick ? JSON.parse(pick) as { kind?: unknown } : undefined;
    return typeof value?.kind === 'string' ? value.kind : null;
  } catch { return null; }
}

// writeSeat supplies the task lead when it writes itself, with no write dispatch slot.
export function pickTeam(input: { kind: string | null; policy: Policy; roster: Roster; named?: unknown; dispatchOff: boolean; writeSeat?: string }): Pick {
  const { kind, policy, roster } = input;
  const named = typeof input.named === 'object' && input.named !== null ? input.named as Record<string, unknown> : {};
  const result: Pick = { allow: { write: null, review: null, draft: null }, why: { kind, by: input.dispatchOff ? 'off' : 'auto',
    lanes: { write: { seat: null, reason: '' }, review: { seat: null, reason: '' }, draft: { seat: null, reason: '' } } } };
  let write: ModelSeat | null = roster.models.find(model => model.seat === input.writeSeat) ?? null;
  let writers = write ? [write] : [];
  for (const lane of LANES) {
    const explicit = Object.hasOwn(named, lane);
    const explicitSeats = explicit ? (typeof named[lane] === 'string' ? (named[lane] as string).split('+') : null) : undefined;
    const choice = resolveLane({ lane, kind, policy, explicit: explicitSeats, ...(input.dispatchOff ? { dispatchOff: true } : {}) });
    if (choice.by === 'off') { result.why.lanes[lane].reason = say().teamDispatchOff; continue; }
    const candidates = choice.seats;
    const context = { write };
    let blocked = '', paused = false;
    const accepted = candidates.map(name => roster.models.find(model => model.seat === name)).filter((model): model is ModelSeat => {
      if (!model) return false;
      if (model.dispatchNames && !model.dispatchNames[lane]) { blocked = say().teamRuleUnavailable; return false; }
      if (model.paused) { paused = true; return false; }
      const guard = (Object.keys(GUARDS) as GuardId[]).find(id => policy.guards[id] && GUARDS[id] &&
        (id === 'cross-vendor-review' && writers.length ? writers.some(writer => !GUARDS[id]!.allow(model, lane, { write: writer })) : !GUARDS[id]!.allow(model, lane, context)));
      if (guard) { blocked = say().teamNoReviewer; return false; }
      // A rule saved before  (or whose AI has since left the dispatch table) moves on to its next AI rather than naming one the work cannot reach.
      if (choice.by === 'rule' && (model.dispatchable === false || lane === 'write' && !model.canWrite)) { blocked = say().teamRuleUnavailable; return false; }
      return true;
    });
    // The lane's whole order is allowed (pick returns the first usable one and moves down it);
    // '+' joins the names in that order, as explicit multi-seat lists always did. The record
    // keeps the first name, which is what the App shows.
    const runnable = (model: ModelSeat) => model.dispatchNames?.[lane] ?? model.seat;
    const allowed = accepted.length ? accepted.map(runnable).join('+') : null, chosen = accepted[0] ? runnable(accepted[0]) : null;
    result.allow[lane] = allowed;
    if (lane === 'write' && accepted[0]) { write = accepted[0]; writers = explicit ? accepted : [write]; }
    // byDefault: the lane just followed the Agent page order, which Heya's team page leaves unmentioned.
    // byRule: the lane followed the owner's rule for this kind of work, which counts as a use of that rule.
    const said = !(!chosen && (blocked || paused)) && !explicit;
    const byDefault = said && (kind === null || choice.by !== 'rule'), byRule = said && kind !== null && choice.by === 'rule';
    const reason = !chosen && blocked ? blocked : !chosen && paused ? say().teamAllPaused : explicit ? say().teamNamed
      : kind === null ? say().teamDefaultUnknownKind : choice.by === 'rule' ? say().teamByRule(choice.ruleKind!) : say().teamDefault;
    result.why.lanes[lane] = { seat: chosen, reason, ...(byDefault ? { byDefault: true as const } : {}), ...(byRule ? { byRule: true as const } : {}) };
    if (explicit) result.why.by = 'named';
    else if (choice.by === 'rule' && result.why.by !== 'named') { result.why.by = 'rule'; result.why.rule ??= policy.rules.find(rule => rule.kind === kind && rule.lane === lane)?.id; }
  }
  return result;
}
