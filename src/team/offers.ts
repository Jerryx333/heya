import type { AgentTask, Store } from '../store/index.ts';
import { policy, ruleSeatsBlocked, upsertRule } from './policy.ts';
import type { Lane, PickWhy, Roster, Rule } from './types.ts';

export type RuleOffer = { kind: string; lane: Lane; seat: string; label: string };
function savedOffer(store: Store, taskId: number): RuleOffer | undefined {
  const row = store.db.prepare('SELECT kind,lane,seat,label FROM team_task_offers WHERE taskId=?').get(taskId);
  return row ? { ...row } as RuleOffer : undefined;
}
function dismissed(store: Store, offer: RuleOffer): boolean {
  return !!store.db.prepare('SELECT 1 FROM team_offer_dismissed WHERE kind=? AND lane=? AND seat=?').get(offer.kind, offer.lane, offer.seat);
}
export function taskRuleOffer(store: Store, taskId: number): RuleOffer | undefined {
  const offer = savedOffer(store, taskId);
  if (!offer || dismissed(store, offer)) return;
  const rule = policy(store).rules.find(rule => rule.kind === offer.kind && rule.lane === offer.lane);
  return rule?.seats[0] === offer.seat ? undefined : offer;
}
// The existing task switch changes its lead, represented by “做这类活” (write).
// Only actual seat changes count; effort changes and retries do not.
export function noteTaskSwap(store: Store, task: Pick<AgentTask, 'id' | 'pick'>, lane: Lane, seat: string, label: string, now: number): void {
  store.transaction(() => {
    store.db.prepare('DELETE FROM team_task_offers WHERE taskId=?').run(task.id);
    const kind = task.pick ? (JSON.parse(task.pick) as PickWhy).kind : null;
    if (kind === null) return;
    store.db.prepare(`INSERT INTO team_swaps(kind,lane,seat,count,lastAt) VALUES(?,?,?,1,?)
      ON CONFLICT(kind,lane,seat) DO UPDATE SET count=count+1,lastAt=excluded.lastAt`).run(kind, lane, seat, now);
    const count = Number(store.db.prepare('SELECT count FROM team_swaps WHERE kind=? AND lane=? AND seat=?').get(kind, lane, seat)!.count);
    const offer = { kind, lane, seat, label };
    if (count < 2 || dismissed(store, offer) || policy(store).rules.some(rule => rule.kind === kind && rule.lane === lane && rule.seats[0] === seat)) return;
    store.db.prepare('INSERT INTO team_task_offers(taskId,kind,lane,seat,label) VALUES(?,?,?,?,?)').run(task.id, kind, lane, seat, label);
  });
}
function clearOffers(store: Store, offer: RuleOffer): void {
  store.db.prepare('DELETE FROM team_task_offers WHERE kind=? AND lane=? AND seat=?').run(offer.kind, offer.lane, offer.seat);
}
// `roster`: the offered AI must still take this work; older picks in the rule that no longer do are dropped.
export function acceptRuleOffer(store: Store, taskId: number, expectedRevision: number | null, now: number, roster?: Roster): Rule | { conflict: Rule } {
  return store.transaction(() => {
    const offer = savedOffer(store, taskId);
    if (!offer || dismissed(store, offer)) throw new Error('not-found');
    if (roster && ruleSeatsBlocked(roster, offer.lane, [offer.seat]) !== undefined) throw new Error('seats');
    const old = policy(store).rules.find(rule => rule.kind === offer.kind && rule.lane === offer.lane);
    const result = upsertRule(store, { kind: offer.kind, lane: offer.lane, origin: 'task',
      seats: [offer.seat, ...old?.seats.filter(seat => seat !== offer.seat && (!roster || ruleSeatsBlocked(roster, offer.lane, [seat]) === undefined)) ?? []] }, expectedRevision, now);
    if (!('conflict' in result)) clearOffers(store, offer);
    return result;
  });
}
export function dismissRuleOffer(store: Store, taskId: number, now: number): { ok: true } {
  return store.transaction(() => {
    if (!store.agentTask(taskId)) throw new Error('not-found');
    const offer = savedOffer(store, taskId);
    if (offer) {
      store.db.prepare('INSERT OR IGNORE INTO team_offer_dismissed(kind,lane,seat,at) VALUES(?,?,?,?)').run(offer.kind, offer.lane, offer.seat, now);
      clearOffers(store, offer);
    }
    return { ok: true };
  });
}
