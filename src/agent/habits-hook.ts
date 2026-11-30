import { dirname } from 'node:path';
import type { AgentHookServerDeps } from './hook-server.ts';
import { requestProvenance, type AgentSession } from '../store/index.ts';
import type { HookResponse } from './hook-socket.ts';
import { taskLock } from '../store/task-locks.ts';
import { applyHabits } from './habits-change.ts';

export function habitsContext(deps: AgentHookServerDeps, session: AgentSession): { batch: string; mixed: boolean } | undefined {
  const { store } = deps;
  const id = /^task:([1-9]\d*)$/.exec(session.logical)?.[1];
  const task = id ? store.agentTask(Number(id)) : undefined;
  const seat = session.seat ?? task?.seat ?? (session.logical === 'main' ? deps.tasks?.mainSeat : undefined);
  // Unknown seats fail closed too. Never accept source claims supplied by the CLI.
  const localMain = session.logical === 'main' && !seat && !Object.keys(deps.seats ?? {}).length;
  if ((session.logical !== 'main' && !task) || (!localMain && (!seat || deps.seats?.[seat]?.cost !== 'paid'))
    || (id && (taskLock(store.db, Number(id)) || store.hostedForOther(Number(id))))
    || store.openAgentInterrupt(session.logical)
    ) return;
  const requests = store.inFlightAgentRequests(session.logical);
  const owner = (request: typeof requests[number]) => session.logical === 'main' ? requestProvenance(request)?.kind === 'owner' : request.origin === 'owner' || request.originalText != null;
  if (!requests.some(owner)) return;
  return { batch: JSON.stringify(requests.map(r => [r.requestId, r.batchId])), mixed: requests.some(r => !owner(r)) };
}
export function habitsRequest(deps: AgentHookServerDeps, session: AgentSession, payload: Record<string, unknown>, base?: string): HookResponse {
  if (!habitsContext(deps, session)) return { ok: false, error: 'habits-denied' };
  const { store } = deps;
  const args = payload.args;
  if (!Array.isArray(args) || args.length !== 2 || !args.every(arg => typeof arg === 'string')
    || !['add', 'rm', 'set'].includes(args[0]) || (args[0] === 'set' && typeof payload.text !== 'string'))
    return { ok: false, error: 'habits-invalid' };
  try {
    applyHabits(dirname(store.attachmentsDir), args, { stdin: () => payload.text as string, out() {} }, base);
    return { ok: true };
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    return { ok: false, error: /^(habits-busy|habits-invalid|habit-not-found|habits-changed|invalid-habit)$/.test(code) ? code : 'habits-invalid' };
  }
}
