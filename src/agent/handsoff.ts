import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import type { SeatTable } from '../config/index.ts';
import { dispatchRoster } from '../team/context.ts';
import { seatAdmission } from '../team/context.ts';
import { policy } from '../team/policy.ts';
import { taskKind, taskLaneChoice } from '../team/pick.ts';
import { taskLock } from '../store/task-locks.ts';
import { recordHandsoff, taskHandsoff, type HandsOffReason } from '../store/task-handsoff.ts';
import { handsoffOn } from './handsoff-flag.ts';
import { ownerNamed, ownerSaid, shadowVerdict, shadowWire } from './shadow-act.ts';
import { inGitTree } from './shadow-flag.ts';
import { storeHome } from './task-orders.ts';
import { seatStatus } from '../channels/app/seat-status.ts';
import { aiwConfigPath } from '../team/context.ts';
import { readAiwTable } from './aiw-config.ts';
import { logHandsoff } from './handsoff-flag.ts';

export const HANDSOFF_DENY = '主导这次不能自己改：先 heya task order --do <做什么> --not <不做什么> --where <文件和现状> --accept <验收命令或证据> --risk low|medium|high，再 heya task pick --order <单号> 挑人（派到别的工作区先带 --dir <派单工作目录>），最后 aiw <别家座位> <目录> <超时> <工作单文件>。任务继续；派不出去时可 heya task self <原因> 接手，不必停下问老板。';
export type HandsOffDeps = { store: Store; seats?: SeatTable; disabledSeats?(): ReadonlySet<string>; dispatchOff?(): boolean;
  aiwState?: string; aiwConfig?: string; aiwPublicConfig?: string; aiwBin?: string; now(): number };
export function handsoffActive(store: Store, taskId: number): boolean {
  return handsoffOn(storeHome(store)) && taskHandsoff(store.db, taskId) !== undefined;
}

// Same ledger fields as seat-status.ts: session identifies the task, ts is ISO,
// actual overrides seat. Only this task's last day, bounded tail, no err_tail read.
export function failedTaskSeats(store: Store, taskId: number, dir: string | undefined, now: number): Set<string> {
  return dispatchHealth(store, taskId, dir, now).failed;
}
export function unavailableTaskSeats(store: Store, taskId: number, dir: string | undefined, now: number): Set<string> {
  const health = dispatchHealth(store, taskId, dir, now);
  return new Set([...health.failed, ...health.unavailable]);
}
function dispatchHealth(store: Store, taskId: number, dir: string | undefined, now: number): { failed: Set<string>; unavailable: Set<string> } {
  const failed = new Set<string>(), unavailable = new Set<string>();
  if (!dir) return { failed, unavailable };
  const sessions = new Set((store.prepare('SELECT sessionId FROM agent_sessions WHERE logical=?').all(`task:${taskId}`) as { sessionId: string | null }[]).map(row => row.sessionId).filter(Boolean));
  const since = Math.max(store.agentTask(taskId)?.createdAt ?? now, now - 86_400_000);
  let fd: number | undefined;
  try {
    fd = openSync(join(dir, 'seat-ledger.jsonl'), 'r');
    const size = fstatSync(fd).size, length = Math.min(size, 256 * 1024), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    let text = buffer.toString('utf8');
    if (size > length) text = text.slice(text.indexOf('\n') + 1);
    const latest = new Map<string, { at: number; failed: boolean }>();
    const global = new Map<string, { at: number; kind: string }>();
    for (const line of text.split('\n')) {
      let row; try { row = JSON.parse(line); } catch { continue; }
      if (!row || row.host !== undefined && row.host !== hostname()) continue;
      const at = Date.parse(row.ts), seat = row.actual ?? row.seat;
      if (typeof seat !== 'string' || typeof row.kind !== 'string' || !Number.isFinite(at) || at < now - 86_400_000 || at > now) continue;
      if (at >= (global.get(seat)?.at ?? 0)) global.set(seat, { at, kind: row.kind });
      if (!sessions.has(row.session) || at < since || at < (latest.get(seat)?.at ?? 0)) continue;
      latest.set(seat, { at, failed: !['ok', 'interrupted', 'locked'].includes(row.kind) && (['quota', 'unavailable', 'skipped_breaker', 'auth', 'not_installed', 'transient', 'timeout', 'error', 'failed'].includes(row.kind) || typeof row.rc === 'number' && row.rc !== 0) });
    }
    for (const [seat, row] of latest) if (row.failed && !(global.get(seat)?.kind === 'ok' && global.get(seat)!.at >= row.at)) failed.add(seat);
    // Known quota/login/install failures describe the seat, even if another task
    // met them first. Generic errors elsewhere do not fail this task's dispatch.
    for (const [seat, row] of global) if (['quota', 'auth', 'unavailable', 'not_installed'].includes(row.kind)) unavailable.add(seat);
  } catch { /* Missing ledger means no proven failed dispatch; task self remains available. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return { failed, unavailable };
}

export function handsoffDecision(deps: HandsOffDeps, session: AgentSession, payload: Record<string, unknown>): HandsOffReason | undefined {
  try { return decideHandsoff(deps, session, payload); } catch { return 'error'; }
}
function decideHandsoff(deps: HandsOffDeps, session: AgentSession, payload: Record<string, unknown>): HandsOffReason | undefined {
  const taskMatch = /^task:([1-9]\d*)$/.exec(session.logical);
  const wire = shadowWire(payload, { switchCwd: session.cwd, inRepo: inGitTree, handsoffHome: storeHome(deps.store) });
  if (wire.protected) return 'protected';
  if (!taskMatch) return;
  if (!handsoffActive(deps.store, Number(taskMatch[1]))) return;
  if (wire.unknown && (wire.exempt || wire.versionOnly || !wire.acts.includes('edit'))) return 'unknown';
  if (wire.exempt || wire.versionOnly || !wire.acts.includes('edit')) return;
  const { store } = deps, taskId = Number(taskMatch[1]);
  const owner = (row: AgentRequest) => row.origin === 'owner' || row.originalText != null;
  const current = store.inFlightAgentRequests(session.logical).filter(owner);
  const last = current.length ? current : store.prepare("SELECT * FROM agent_requests WHERE logical=? AND (origin='owner' OR originalText IS NOT NULL) ORDER BY createdAt DESC, rowid DESC LIMIT 1").all(session.logical) as AgentRequest[];
  const latest = last.map(row => store.ownerRequestText(row));
  const said = ownerSaid(['edit'], latest, latest), named = ownerNamed(['edit'], latest);
  if (shadowVerdict({ who: 'lead', acts: ['edit'], exempt: false, said, named, reviewed: false }) !== 'delegate') return 'owner';
  if (taskHandsoff(store.db, taskId)?.selfReason) return 'self';
  const task = store.agentTask(taskId)!, disabled = deps.disabledSeats?.() ?? new Set<string>();
  const path = deps.aiwConfig ?? aiwConfigPath(store);
  const definitions = path ? readAiwTable(path, deps.aiwPublicConfig, deps.aiwBin).seats : {};
  const roster = dispatchRoster(store, deps.seats, disabled, definitions);
  const leadSeat = session.seat ?? task.seat;
  const lock = taskLock(store.db, taskId);
  const status = seatStatus({ seats: deps.seats ?? {}, roles: store.seatRoles(), tasks: [], aiwState: deps.aiwState, now: deps.now() });
  const { failed, unavailable } = dispatchHealth(store, taskId, deps.aiwState, deps.now());
  // Same selector as heya task pick: the change lane, a non-self pick that is usable right now.
  const dispatchOff = deps.dispatchOff?.() || status.dispatch.off;
  const choice = taskLaneChoice({ allow: task.allow, lane: 'write', kind: taskKind(task.pick), policy: policy(store), dispatchOff });
  // Dispatch off means heya forces no hand-off (a seat the task itself names may still be used),
  // so it must not block the lead on a seat it would only have picked by default: no-other.
  const candidates = (dispatchOff ? [] : choice.seats).flatMap(name => {
    const row = roster.models.find(model => model.seat === name || model.dispatchNames?.write === name);
    if (!row) return [];
    const rowName = row.dispatchNames?.write ?? row.seat, definition = definitions[rowName];
    const state = status.seats.find(item => item.name === rowName || item.name === row.seat);
    const usable = row.seat !== leadSeat && rowName !== leadSeat
      && row.canWrite && !row.readOnly && row.dispatchable !== false
      && !!definition && definition.disabled !== true && definition.disabled_by_user !== true && definition.ro_only !== true
      && definition.force_mode !== 'ro' && definition.force_mode !== 'text' && definition.require_no_tools !== true
      && !(definition.kind === 'agent_use' && definition.workspace !== true) && state?.state !== 'paused'
      && !unavailable.has(rowName) && !unavailable.has(row.seat)
      && !row.paused && row.state !== 'paused' && !disabled.has(rowName)
      && seatAdmission(store, deps.seats, disabled, rowName, lock, true, definitions).ok;
    return usable ? [row] : [];
  });
  if (!candidates.length) return 'no-other';
  if (failed.size && !candidates.some(row => !failed.has(row.seat) && !failed.has(row.dispatchNames?.write ?? row.seat))) return 'dispatch-failed';
  return 'blocked';
}
export function checkHandsoff(deps: HandsOffDeps, session: AgentSession, payload: Record<string, unknown>): string | undefined {
  const reason = handsoffDecision(deps, session, payload);
  if (!reason) return;
  const id = Number(session.logical.slice(5));
  try {
    if (!handsoffActive(deps.store, id)) {
      if (reason === 'protected') {
        recordHandsoff(deps.store.db, Number.isSafeInteger(id) ? id : 0, 'protected', '', deps.now());
        logHandsoff(storeHome(deps.store), 'protected');
      }
    } else {
      if (reason !== 'unknown' && reason !== 'error') {
        const wire = shadowWire(payload, { inRepo: inGitTree, handsoffHome: storeHome(deps.store) });
        if (wire.unknown) recordHandsoff(deps.store.db, id, 'unknown', '', deps.now());
      }
      recordHandsoff(deps.store.db, id, reason, reason === 'self' ? taskHandsoff(deps.store.db, id)?.selfReason ?? '' : '', deps.now());
    }
  } catch { /* A broken event store must not turn fail-open into denial. */ }
  return reason === 'protected' ? '不能直接改写开关或会话标记；开关请单独运行 heya handsoff on|off 或 heya privacy-mask on|off，等老板批准。' : reason === 'blocked' ? HANDSOFF_DENY : undefined;
}
