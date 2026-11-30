import { clearTaskSafeguard, invalidatedSafeguardedSession, taskSafeguard } from '../store/task-safeguards.ts';
import { taskSeatTarget } from './task-seat-target.ts';
import { taskLead } from '../agents/task-identity.ts';
import { admissionWords } from '../team/admission.ts';
import { say } from '../l10n/index.ts';
import { activeSeats } from '../agents/compat.ts';
import { pickKey } from '../agents/catalog.ts';
import { liveModels } from '../models/runtime.ts';
import { bindLocalTask, localRefusal } from '../models/task-local.ts';
import { callName } from './personal.ts';
import { taskPin } from '../store/task-pins.ts';
import { seatAdmission, defaultLead } from '../team/context.ts';
import { taskLock } from '../store/task-locks.ts';
import { statSync } from 'node:fs';
import type { SeatTable } from '../config/index.ts';
import { headerLine } from './provenance.ts';
import { taskLogical, type AgentSession, type AgentTask, type AgentTaskStatus, type Store } from '../store/index.ts';
import { rebaseSnapshot } from './changes.ts';
import { taskWorktree } from '../store/task-worktree.ts';
// Reopening a closed or stopped task (: 「已关闭/已停止的任务要能重新打开，
// 续上原来的会话和上下文」). An unavailable local seat may be replaced by the admitted default.
// The task is open again (idle) in the directory and on the Mac it had.
// Its last session comes back with --resume when that can work: a Claude session that talked,
// on a seat still there and on, not a local model, its transcript still on disk (this Mac). Else
// the next message starts a new session, told the task and what it did (router.ts rebrief).
// codex is not resumed here: the owner asked for Claude's --resume; codex's never was tried on a reopen.
export type ReopenWhy = 'no-session' | 'kind' | 'local-model' | 'seat' | 'transcript';
const WHY: Record<ReopenWhy, string> = {
  'no-session': '原来的会话还没开始对话',
  kind: '原来的会话不是 Claude Code',
  'local-model': '原来的会话跑在本地模型上',
  seat: '原来的座位现在用不了，或任务换过座位',
  transcript: '原来会话的记录文件不在了',
};
// What the owner (Heya) and the main session (`heya task reopen`) are told when it starts afresh.
export const reopenNote = (why: ReopenWhy): string =>
  say().taskReopenFresh(why);

// The next new conversation of a task must be told the task (taskRebrief): stored, so a daemon
// restart or a prompt that did not go in does not lose it; cleared once the batch went in (router.ts).
// `cause` is the sentence that opens the rebrief.
const prepared = new WeakSet<object>();
function rebriefTable(store: Pick<Store, 'db'>): void {
  if (prepared.has(store.db)) return;
  store.db.exec('CREATE TABLE IF NOT EXISTS agent_task_rebriefs (taskId INTEGER PRIMARY KEY, cause TEXT NOT NULL, createdAt INTEGER NOT NULL)');
  prepared.add(store.db);
}
export function markRebrief(store: Pick<Store, 'db'>, taskId: number, cause: string, now: number): void {
  rebriefTable(store);
  store.db.prepare('INSERT OR REPLACE INTO agent_task_rebriefs VALUES (?,?,?)').run(taskId, cause, now);
}
export function pendingRebrief(store: Pick<Store, 'db'>, taskId: number): string | undefined {
  rebriefTable(store);
  return (store.db.prepare('SELECT cause FROM agent_task_rebriefs WHERE taskId=?').get(taskId) as { cause: string } | undefined)?.cause;
}
export function clearRebrief(store: Pick<Store, 'db'>, taskId: number): void {
  rebriefTable(store);
  store.db.prepare('DELETE FROM agent_task_rebriefs WHERE taskId=?').run(taskId);
}
const reopenCause = (id: number, why: ReopenWhy) => `${callName()}重新打开了已关闭的任务 #${id}，原来的会话续不上（${WHY[why]}）`;

export type ReopenResult = { status: AgentTaskStatus; resumed?: boolean; why?: ReopenWhy; note?: string } | { error: 'not-found' } | { error: 'task-state'; status: AgentTaskStatus; note: string };

const missing = (path: string): boolean => {
  try { statSync(path); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
};

// The session a closed task resumes, or why it cannot.
export function reopenPlan(store: Pick<Store, 'latestAgentSession'>, task: AgentTask, seats: SeatTable | undefined,
  disabled: ReadonlySet<string>, changedSeat = false): { session: AgentSession } | { why: ReopenWhy } {
  if (changedSeat) return { why: 'seat' };
  const last = store.latestAgentSession(taskLogical(task.id));
  if (!last || last.status !== 'ended' || last.sessionId === null) return { why: 'no-session' };
  if (last.kind !== 'claude' || task.kind !== 'claude') return { why: 'kind' };
  if (last.seat !== task.seat || (task.seat !== null && (!seats || !Object.hasOwn(seats, task.seat) || disabled.has(task.seat)))) return { why: 'seat' };
  if (task.seat !== null && seats?.[task.seat]?.endpoint) return { why: 'local-model' };
  // On another Mac the transcript is that Mac's: the start there finds out.
  if (!task.machine && last.transcriptPath !== null && missing(last.transcriptPath)) return { why: 'transcript' };
  return { session: last };
}

// The table is the computers' (handoff-tables.ts): a store that never handed off has none.
function retiredCopy(store: Store, id: number): boolean {
  try { return !!store.prepare('SELECT 1 FROM computer_retired WHERE task=?').get(id); } catch { return false; }
}

// Open the task again; with a plan's session, that session too, as it was before it ended but
// with no pane: the next ensure() starts it in a new one with --resume and a new token.
// Runs on the router's action queue, so no dispatch of this task runs beside it.
// The owner's reopen (Heya) is told to the main session, as a close there is.
export async function reopenTask(store: Store, home: string, id: number, seats: SeatTable | undefined, disabled: ReadonlySet<string>, now: number, byOwner = false,
  logged: (why: ReopenWhy | undefined) => void = () => {},
  endSession: (session: AgentSession) => Promise<boolean> = async () => false): Promise<ReopenResult> {
  let task = store.agentTask(id);
  if (!task) return { error: 'not-found' };
  const safeguarded = taskSafeguard(store.db, id);
  if (safeguarded && !byOwner) return { error: 'task-state', status: task.status, note: say().taskSafeguardMain };
  if (safeguarded && (task.status === 'running' || task.status === 'idle')) clearTaskSafeguard(store, id);
  if (task.status === 'running' || task.status === 'idle') return { status: task.status };
  if (task.status !== 'closed' && task.status !== 'stopped') return { error: 'task-state', status: task.status, note: say().taskReopenBusy };
  // The computer the owner named did not take it: reopened, it would run here instead. A new task picks again.
  const pin = taskPin(store.db, id);
  if (pin?.refused) return { error: 'task-state', status: task.status, note: say().taskReopenPinned(pin.name) };
  // A copy the task left for another computer (handoff.ts retire): the task lives on there, this one stays closed.
  if (retiredCopy(store, id)) return { error: 'task-state', status: task.status, note: say().taskReopenRetired };
  let localWhy: string | undefined;
  if (!task.machine && task.selection) {
    localWhy = localRefusal(store, task, home);
    // Missing model/tier can use the default. Invalid contracts, billing and lock refusals still fail closed.
    if (localWhy && localWhy !== 'model-missing' && localWhy !== 'effort-unsupported')
      return { error: 'task-state', status: task.status, note: say().taskLocalCannotReopen(localWhy) };
    if (!localWhy) {
      if (!bindLocalTask(store, task, home, now)) return { error: 'task-state', status: 'stopped',
        note: say().taskLocalCannotReopen(localRefusal(store, task, home) ?? 'invalid') };
      task = store.agentTask(id)!;
    }
    seats = { ...seats, ...activeSeats(store, liveModels(store, home).catalog) };
  }
  const lead = task.seat ?? defaultLead(store);
  const lock = taskLock(store.db, id);
  let replacement: string | undefined, note: string | undefined, original: string | undefined;
  const refused = (message: string): ReopenResult => ({ error: 'task-state', status: task.status, note: message });
  const fallbackRefused = (reason: string): ReopenResult => refused(say().taskReopenRefused(original!,
    say().taskReopenDefault(replacement ? seats?.[replacement]?.label : undefined, reason)));
  let reason = localWhy ? say().taskReopenReason(localWhy) : undefined;
  if (lead && !localWhy) {
    const admitted = seatAdmission(store, seats, disabled, lead, lock);
    if (!admitted.ok) reason = admissionWords(admitted.code);
  }
  if (reason) {
    original = say().taskReopenOriginal(task.seat ? seats?.[task.seat]?.label : undefined, reason);
    // A remote proxy never chooses a replacement. The same default is checked and described only once.
    if (task.machine || safeguarded) return refused(say().taskReopenRefused(original));
    const fallback = defaultLead(store);
    if (!fallback) return refused(say().taskReopenRefused(original, say().taskReopenNoDefault));
    if (fallback === lead) return refused(say().taskReopenRefused(say().taskReopenDefault(seats?.[fallback]?.label, reason)));
    replacement = fallback;
    const target = taskSeatTarget(store, task, fallback, seats, disabled);
    if ('error' in target) return fallbackRefused((target.reason === 'missing' || target.reason === 'paused' || target.reason === 'locked')
      ? admissionWords(target.reason) : say().taskReopenReason(target.reason));
    note = say().taskReopenChanged(original, target.seat.label);
  }
  // Exact-model tasks must keep their model contract consistent with the new seat, including metered consent.
  let selection: string | undefined;
  if (replacement && task.selection) {
    const target = seats?.[replacement]?.source ?? replacement;
    const binding = liveModels(store, home).bindings.find(binding => pickKey(binding.pick) === target);
    if (!binding) return fallbackRefused(say().taskReopenReason('model-missing'));
    selection = JSON.stringify(binding.selection);
    const why = localRefusal(store, { ...task, selection }, home);
    if (why !== undefined) return fallbackRefused(say().taskReopenReason(why));
  }
  const seat = replacement ? seats?.[replacement] : undefined;
  const options = replacement ? { seat: replacement, kind: seat!.adapter, model: seat!.model ?? null, effort: seat!.effort ?? null } : undefined;
  // Validate before ending a live session; the write below still catches configuration changes and rolls back.
  if (options) {
    try { taskLead(store, options); }
    catch (error) {
      if (error instanceof Error && error.message.startsWith('task-agent-')) return fallbackRefused(say().taskReopenReason('save-failed'));
      throw error;
    }
  }
  // Its own worktree went when it closed (task-worktree.ts): back to the directory it came from.
  const worktree = !task.machine && missing(task.cwd) ? taskWorktree(store.db, id) : undefined, back = worktree?.removedAt != null ? worktree.cwd : undefined;
  const current = store.currentAgentSession(taskLogical(id));
  if (current && replacement && !await endSession(current)) return fallbackRefused(say().taskReopenReason('end-failed'));
  const plan = safeguarded ? { why: 'no-session' as const } : current && !replacement && !invalidatedSafeguardedSession(store, current.id) ? { session: current } : reopenPlan(store, task, seats, disabled, !!replacement);
  try { store.transaction(() => {
    if (safeguarded) clearTaskSafeguard(store, id);
    store.db.prepare("UPDATE agent_tasks SET status='idle', closedAt=NULL, updatedAt=? WHERE id=? AND status IN ('closed','stopped')").run(now, id);
    if (replacement) {
      store.setAgentTaskOptions(id, options!);
      if (selection) store.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(selection, id);
    }
    if (back) store.db.prepare('UPDATE agent_tasks SET cwd=? WHERE id=?').run(back, id);
    if ('session' in plan && !current) store.db.prepare(`UPDATE agent_sessions SET status='starting', endedAt=NULL, paneId=NULL, workspaceId=NULL,
      terminalId=NULL, pendingAction=NULL, pendingSeat=NULL, background=NULL WHERE id=? AND status='ended'`).run(plan.session.id);
    if ('why' in plan) markRebrief(store, id, reopenCause(id, plan.why), now); else clearRebrief(store, id);
    if (byOwner) store.enqueueAgentRequest({ requestId: `task-reopened-by-owner:${id}:${now}`, logical: 'main', destination: task.outlet, replyTo: taskLogical(id),
      content: headerLine({ kind: 'task', task: id, event: 'reopened' }, task.title), provenance: { kind: 'task', task: id, event: 'reopened' } }, now);
  }); } catch (error) {
    if (replacement && error instanceof Error && error.message.startsWith('task-agent-')) return fallbackRefused(say().taskReopenReason('save-failed'));
    throw error;
  }
  // Its change baseline went a day after it closed (changes.ts cleanupSnapshots): reported changes count from now.
  if (!task.machine) rebaseSnapshot(store, home, task, now);
  logged('why' in plan ? plan.why : undefined);
  return 'session' in plan ? { status: 'idle', resumed: true } : { status: 'idle', resumed: false, why: plan.why, ...(note ? { note } : {}) };
}
// What Heya's Reopen answers (docs/app-api.md); undefined: no such task (404).
export function appReopen(result: ReopenResult): { status: AgentTaskStatus; resumed?: boolean; note?: string; error?: 'task-state' } | undefined {
  if ('error' in result) return result.error === 'not-found' ? undefined : result;
  const note = result.note ?? (result.why ? reopenNote(result.why) : undefined);
  return { status: result.status, ...(result.resumed === undefined ? {} : { resumed: result.resumed }), ...(note ? { note } : {}) };
}
