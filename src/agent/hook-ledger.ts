import { recordWatchResult, resumeWatch } from '../store/schedule-watch.ts';
// The hook server's schedules, and its ledger for tasks another computer runs (computers/ledger.ts):
// a task this computer runs for another sends its starts, words to other tasks and schedules there; a task of
// this computer's that another runs has them done here, as for its own session.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentSession, Store } from '../store/index.ts';
import { taskLogical, requestProvenance } from '../store/index.ts';
import { isTaskLogical } from './tasks.ts';
import { taskLock } from '../store/task-locks.ts';
import { SCHEDULE_LIMIT } from '../store/schedules.ts';
export { SCHEDULE_LIMIT };
import type { LedgerAnswer, LedgerOp } from '../computers/ledger.ts';
import { homeRelative } from '../computers/home-path.ts';
import { openTasks, parseScheduleAdd, scheduleDigest, scheduleList } from './schedules.ts';
import { defaultTimezone } from '../config/index.ts';
import { taskSend } from './task-send.ts';
import type { HookResponse } from './hook-socket.ts';

export type Permit = { expiresAt: number; ownerWords: string | null; resumedApproval?: boolean };
export type ScheduleCtx = {
  store: Store; now: () => number; timezone?: string; outlet: string; permits: Map<string, Permit>;
  refusal(session: AgentSession, taskMay: boolean): 'not-main' | 'not-asked' | undefined;
  // The task, when this computer runs it for another one; its ledger there.
  hosted?: number; ledger?: (task: number, call: LedgerOp) => Promise<LedgerAnswer>;
};

export const ledgerResponse = (answer: LedgerAnswer): HookResponse => answer.ok ? { ...answer.result, ok: true } : { ok: false, error: answer.error };
// 「--after <N>」 names a task of the ledger's: a hosted task's is checked there.
export const openTaskOf = (store: Store, hosted: number | undefined) => hosted !== undefined ? () => true : openTasks(store);

// `heya schedule …` from a session.
export async function scheduleOp(ctx: ScheduleCtx, session: AgentSession, payload: Record<string, unknown>): Promise<HookResponse> {
  const { store, now, hosted } = ctx, timezone = ctx.timezone ?? defaultTimezone();
  const toLedger = async (call: LedgerOp) => ledgerResponse(await ctx.ledger!(hosted!, call));
  if (payload.action === 'result') return hosted !== undefined
    ? toLedger({ op: 'schedule.result', payload }) : recordWatchResult(store, session.logical, payload);
  if (payload.action === 'resume') {
    if (session.logical === 'main' && !store.inFlightAgentRequests('main').some(request => requestProvenance(request)?.kind === 'owner')) return { ok: false, error: 'not-asked' };
    const refused = ctx.refusal(session, true);
    if (refused) return { ok: false, error: refused };
    if (typeof payload.id !== 'number' || !Number.isSafeInteger(payload.id) || payload.id < 1) return { ok: false, error: 'id' };
    if (hosted !== undefined) return toLedger({ op: 'schedule.resume', id: payload.id });
    if (isTaskLogical(session.logical) && !store.agentSchedules().some(row => row.id === payload.id && row.task === Number(session.logical.slice(5)))) return { ok: false, error: 'not-own' };
    return resumeWatch(store, payload.id, now()) ? { ok: true } : { ok: false, error: 'no-schedule' };
  }
  // A task the owner asked in this turn may list and add (老板 「以后这个不要我自己
  // 复制粘贴，改成我点击按钮就发过去」): adding still takes the owner's card. A task may cancel
  // the ones it set, in any turn; the rest stay heya's.
  const own = payload.action === 'cancel' && isTaskLogical(session.logical) ? Number(session.logical.slice(5)) : undefined;
  const refused = own === undefined ? ctx.refusal(session, payload.action !== 'cancel') : undefined;
  if (refused && (refused !== 'not-asked' || payload.action !== 'add')) return { ok: false, error: refused };
  const validId = typeof payload.id === 'number' && Number.isSafeInteger(payload.id) && payload.id > 0;
  if (hosted !== undefined && payload.action === 'list') return toLedger({ op: 'schedule.list' });
  if (hosted !== undefined && payload.action === 'cancel') return validId ? toLedger({ op: 'schedule.cancel', id: payload.id as number }) : { ok: false, error: 'id' };
  if (payload.action === 'list') return { ok: true, schedules: store.agentSchedules(), text: scheduleList(store.agentSchedules(), timezone, now(), store.agentScheduleRuns()) };
  if (payload.action === 'cancel') {
    if (!validId) return { ok: false, error: 'id' };
    if (store.cancelAgentSchedule(payload.id as number, now(), own)) return { ok: true, id: payload.id };
    return { ok: false, error: own !== undefined && store.agentSchedules().some(row => row.id === payload.id && row.doneAt === null) ? 'not-own' : 'no-schedule' };
  }
  if (payload.action !== 'add') return { ok: false, error: 'invalid' };
  const add = parseScheduleAdd(payload, timezone, now(), openTaskOf(store, hosted));
  if ('error' in add) return { ok: false, error: refused ?? add.error };
  const key = `${session.id}:${scheduleDigest(add)}`, permit = ctx.permits.get(key);
  ctx.permits.delete(key);
  if (refused && (!permit?.resumedApproval || permit.expiresAt <= now())) return { ok: false, error: refused };
  if (!permit || permit.expiresAt <= now()) return { ok: false, error: 'needs-approval' };
  // Approved here by the owner's card (it went to the owner's Heya there); kept there, on that computer's clock.
  if (hosted !== undefined) return toLedger({ op: 'schedule.add', payload, ownerWords: permit.ownerWords });
  const id = store.createAgentSchedule(add, permit.ownerWords, ctx.outlet, now(), isTaskLogical(session.logical) ? Number(session.logical.slice(5)) : null);
  return id === undefined ? { ok: false, error: 'too-many' } : { ok: true, id };
}

// A hosted task's `heya task start|send`, as its ledger takes it. A directory of this computer means nothing
// there: its place under home goes, that computer looks for its own copy. `--machine local` here means this
// computer, not that one: left out, the new task goes where this one runs unless it must not.
export function hostedTaskCall(action: 'start' | 'send', payload: Record<string, unknown>): LedgerOp | undefined {
  if (action === 'send') return typeof payload.id === 'number' ? { op: 'task.send', payload } : undefined;
  const { cwd, machine, ...rest } = payload;
  return { op: 'task.start', payload: { ...rest, ...(typeof cwd === 'string' ? homeRelative(cwd) : {}), ...(machine !== undefined && machine !== 'local' ? { machine } : {}) } };
}

export type LedgerRunCtx = {
  store: Store; now: () => number; timezone?: string; outlet: string;
  triagePropose?: (session: Pick<AgentSession, 'logical'>, payload: Record<string, unknown>) => Promise<HookResponse>;
  start?: (payload: Record<string, unknown>, parent: number) => Promise<HookResponse>;
  relay: (from: string, payload: Record<string, unknown>, cause: string | undefined, head: string) => HookResponse;
};

// At the computer a task started on: what a task it runs elsewhere asks of its ledger (computers/ledger.ts
// LedgerDesk, which checked the computer, the epoch and that `cause` is the owner's words to it). Done as
// for the task's own session here.
export async function runLedger(ctx: LedgerRunCtx, task: number, cause: string | null, call: LedgerOp): Promise<LedgerAnswer> {
  const { store, now } = ctx, timezone = ctx.timezone ?? defaultTimezone();
  const answer = (response: HookResponse): LedgerAnswer => response.ok ? { ok: true, result: Object.fromEntries(Object.entries(response).filter(([key]) => key !== 'ok')) }
    : { ok: false, error: String(response.error ?? 'failed') };
  if (call.op === 'triage.propose') return answer(await ctx.triagePropose?.({ logical: taskLogical(task) }, call.payload) ?? { ok: false, error: 'triage-disabled' });
  if (call.op === 'schedule.result') return answer(recordWatchResult(store, taskLogical(task), call.payload, true));
  if (call.op === 'schedule.resume') return answer(store.agentSchedules().some(row => row.id === call.id && row.task === task) && resumeWatch(store, call.id, now()) ? { ok: true } : { ok: false, error: 'not-own' });
  if (call.op === 'schedule.list') return answer({ ok: true, text: scheduleList(store.agentSchedules(), timezone, now(), store.agentScheduleRuns()) });
  if (call.op === 'schedule.cancel') return store.cancelAgentSchedule(call.id, now(), task) ? answer({ ok: true, id: call.id })
    : answer({ ok: false, error: store.agentSchedules().some(row => row.id === call.id && row.doneAt === null) ? 'not-own' : 'no-schedule' });
  if (call.op === 'schedule.add') {
    const add = parseScheduleAdd(call.payload, timezone, now(), openTasks(store));
    if ('error' in add) return answer({ ok: false, error: add.error });
    if (store.activeAgentScheduleCount() >= SCHEDULE_LIMIT) return answer({ ok: false, error: 'too-many' });
    const id = store.createAgentSchedule(add, call.ownerWords, ctx.outlet, now(), task);
    return answer(id === undefined ? { ok: false, error: 'too-many' } : { ok: true, id, watch: add.until !== undefined });
  }
  if (taskLock(store.db, task)) return answer({ ok: false, error: 'locked' });
  if (call.op === 'task.start') {
    if (!ctx.start) return answer({ ok: false, error: 'unavailable' });
    const { home, ...rest } = call.payload;
    const mine = typeof home === 'string' && home && !home.split('/').includes('..') ? join(homedir(), home) : undefined;
    return answer(await ctx.start({ ...rest, ...(mine && existsSync(mine) ? { cwd: mine } : {}) }, task));
  }
  return answer(taskSend(store, task, call.payload, cause ?? undefined, now(),
    (cause, head) => ctx.relay(taskLogical(task), call.payload, cause, head)));
}
