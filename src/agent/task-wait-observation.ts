import { isPeerMachine } from '../computers/machine.ts';
import type { Store } from '../store/index.ts';
import type { BlockedKind, HerdrAgent } from './herdr.ts';

type Observation = { round: string; sessionRow: number; startGen: number; turn?: number; fallbackTurn?: number; kind: BlockedKind | 'stuck'; screen: boolean; sampledAt: number };
const observations = new WeakMap<Store, Map<string, Observation>>();
const fallback = new WeakMap<Store, Map<string, { sessionRow: number; startGen: number; round: string; turn: number }>>();
const nativeTurns = new WeakMap<Store, Map<string, { sessionRow: number; startGen: number; turn: number }>>();
const samples = new WeakMap<Store, Map<string, number>>();

function current(store: Store, logical: string) {
  if (!/^task:[1-9]\d*$/.test(logical)) return;
  const task = store.agentTask(Number(logical.slice(5))), session = store.currentAgentSession(logical);
  if (!task || !session || isPeerMachine(task.machine) || !['running', 'idle'].includes(task.status)) return;
  const batch = store.newestInFlightAgentRequests(logical)[0];
  const interrupt = store.agentInterruptSince(logical, session.createdAt)?.createdAt;
  if (batch && store.agentInterrupt(batch.batchId ?? '')?.open) return;
  return { session, round: JSON.stringify([session.id, session.startGen, session.promptAt, session.lastTurnAt,
    batch?.batchId, batch?.promptId, interrupt]), startedAt: Math.max(session.promptAt ?? 0, batch?.createdAt ?? 0) };
}

export function waitObservation(store: Store, logical: string): Observation | undefined {
  const saved = observations.get(store);
  const found = saved?.get(logical);
  if (!saved || !found) return;
  if (current(store, logical)?.round === found.round) return found;
  saved.delete(logical);
}

export function beginWaitSample(store: Store, name: string) {
  const row = store.prepare("SELECT logical FROM agent_sessions WHERE agentName=? AND status!='ended'").get(name);
  const logical = row?.logical;
  if (typeof logical !== 'string') return;
  const before = current(store, logical);
  if (!before || before.session.agentName !== name) return;
  const order = samples.get(store) ?? new Map<string, number>();
  const saved = observations.get(store) ?? new Map<string, Observation>();
  samples.set(store, order);
  observations.set(store, saved);
  const sampledAt = Date.now();
  const sample = (order.get(logical) ?? 0) + 1;
  order.set(logical, sample);
  return (agent: HerdrAgent | undefined, source: 'osc' | 'screen' = 'osc') => {
    if (order.get(logical) !== sample || current(store, logical)?.round !== before.round) return;
    const previous = saved.get(logical);
    if (agent?.agent_status === 'unknown') return;
    if (source === 'screen' && !agent && !previous?.screen) return;
    const { id: sessionRow, startGen } = before.session;
    if (agent?.turn !== undefined) {
      const turns = nativeTurns.get(store) ?? new Map();
      const latest = turns.get(logical);
      if (latest?.sessionRow === sessionRow && latest.startGen === startGen && agent.turn < latest.turn) return;
      turns.set(logical, { sessionRow, startGen, turn: agent.turn });
      nativeTurns.set(store, turns);
    }
    if (agent?.agent_status !== 'blocked') { saved.delete(logical); return; }
    const kind = agent.blockedKind ?? 'stuck', screen = source === 'screen';
    if (previous?.round === before.round && previous.turn === agent.turn && previous.kind === kind && previous.screen === screen) {
      previous.sampledAt = sampledAt;
      return;
    }
    let fallbackTurn: number | undefined;
    if (agent.turn === undefined) {
      const counters = fallback.get(store) ?? new Map();
      const prior = counters.get(logical);
      fallbackTurn = prior?.sessionRow === sessionRow && prior.startGen === startGen
        ? prior.turn + Number(prior.round !== before.round) : 1;
      counters.set(logical, { sessionRow, startGen, round: before.round, turn: fallbackTurn });
      fallback.set(store, counters);
    }
    saved.set(logical, { round: before.round, sessionRow, startGen, turn: agent.turn, fallbackTurn, kind, screen, sampledAt });
  };
}

export async function observeTerminal(store: Store, name: string, get: () => Promise<HerdrAgent | undefined>): Promise<HerdrAgent | undefined> {
  const sample = beginWaitSample(store, name);
  const agent = await get();
  sample?.(agent);
  return agent;
}

export function taskWaitStart(store: Store, logical: string): number {
  return current(store, logical)?.startedAt ?? 0;
}
