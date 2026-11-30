// The hook server's two computer ops (hook-server.ts `computer`): `heya borrow` from a session
// of a task run here for another computer, `heya task move` from the main session only.
import type { AgentSession } from '../store/index.ts';
import type { Computers } from './index.ts';

export async function computerOp(computers: Pick<Computers, 'borrow' | 'mover'>, op: 'borrow' | 'move', session: AgentSession, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (op === 'borrow') {
    const task = /^task:([1-9]\d*)$/.exec(session.logical)?.[1];
    if (!task) return { ok: false, error: 'not-moved' };
    const r = await computers.borrow(Number(task), payload);
    return r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error, ...(r.allowed ? { allowed: [...r.allowed] } : {}) };
  }
  // Moving a task is the owner's word: said through the main session, or in a task's own turn the owner
  // wrote into (hook-server sets ownerAsked, by its scheduleRefusal, as for `heya task start`); a task never moves itself.
  const self = /^task:([1-9]\d*)$/.exec(session.logical)?.[1];
  if (session.logical !== 'main' && !(self && payload.ownerAsked === true)) return { ok: false, error: 'main-only' };
  const id = payload.id, to = payload.to;
  if (!Number.isSafeInteger(id) || typeof to !== 'string' || !to) return { ok: false, error: 'invalid' };
  if (self && Number(self) === id) return { ok: false, error: 'self' };
  return computers.mover.move(id as number, to, payload.confirm === true);
}
