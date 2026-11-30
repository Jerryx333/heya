import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { taskLogical, type AgentTask } from '../store/index.ts';
import type { TaskEvent, TaskScreen } from '../agent/provenance.ts';
import { mirroredImage } from '../store/images.ts';
import { mirrorOutputs } from '../store/outputs.ts';
import { safeguardRefusal, stopForSafeguard } from '../agent/task-safeguards.ts';
import { answerReportedRequests } from './handoff-delivery.ts';
import type { HandoffDeps } from './handoff.ts';
import { enqueueTaskReply, type TaskSendGate } from './outbound.ts';
import { taskSafeguard, type TaskSafeguard } from '../store/task-safeguards.ts';
import { say } from '../l10n/index.ts';
import type { Store } from '../store/index.ts';
import type { Envelope } from './outbox.ts';
import { remoteReportHidden } from './task-undo.ts';

const TASK_EVENTS = new Set(['report', 'error', 'stopped', 'closed', 'reopened', 'blocked', 'busy', 'watch']);
// A report's own header and end mark name the task by the number it has where it ran; here it has another.
export function retag(text: string, remote: number, local: number): string {
  if (!Number.isSafeInteger(remote) || remote === local) return text;
  const lines = text.split('\n');
  lines[0] = lines[0]!.replace(`[heya 任务 #${remote} `, `[heya 任务 #${local} `).replace(`后台任务 #${remote}`, `后台任务 #${local}`);
  const end = `[heya 任务 #${remote} 报告结束]`;
  const at = lines.lastIndexOf(end);
  if (at > 0) lines[at] = `[heya 任务 #${local} 报告结束]`;
  return lines.join('\n').replace(`到「${end}」为止`, `到「[heya 任务 #${local} 报告结束]」为止`);
}
export function applyRemoteReport(deps: HandoffDeps, task: AgentTask, from: string, e: Envelope): void {
  const { store, now } = deps;
  const source = typeof e.source === 'string' && e.source.length > 0 ? e.source : `computer:${from}:${e.id}`;
  if (remoteReportHidden(store, task.id, source, Number(e.at ?? now()))) return;
  // The origin's requests this report answers, and the destination it carries.
  answerReportedRequests(store, task.id, { ...e, source }, now());
  if (e.event === 'error' && typeof e.safeguardExplanation === 'string') {
    stopForSafeguard(store, taskLogical(task.id), source, [], safeguardRefusal(e.safeguardCyber === false ? 'general' : 'cyber', e.safeguardExplanation)!, now());
    return;
  }
  for (const image of (Array.isArray(e.images) ? e.images : []) as { path: string; data: string }[]) {
    const file = typeof image?.path === 'string' && typeof image.data === 'string' ? mirroredImage(join(deps.heyaHome, 'agent'), task.machine!, image.path) : undefined;
    if (!file) continue;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 });
    } catch { deps.log(`computers: report image mirror failed for task ${task.id}`); }
  }
  mirrorOutputs(join(deps.heyaHome, 'agent'), task.machine!, deps.nameOf?.(from) ?? from, e.outputs, Number(e.at ?? now()), task.id, deps.log);
  for (const ref of (Array.isArray(e.done) ? e.done : []).slice(0, 200)) if (typeof ref === 'string') store.prepare('INSERT OR IGNORE INTO computer_done(task,ref) VALUES (?,?)').run(task.id, ref);
  const event = TASK_EVENTS.has(String(e.event)) ? e.event as TaskEvent : 'report';
  // Which screen a start stopped on, for the button under its notice here.
  const screen = event === 'blocked' && (e.screen === 'login' || e.screen === 'look') ? e.screen as TaskScreen : undefined;
  // The execution side's own source when it sent one: a delivery correction
  // names it, and only the report it became may be undone.
  store.reportAgentTask(source, [], task.id, retag(String(e.text ?? ''), Number(e.remote), task.id), e.status === 'uncertain' ? 'uncertain' : 'answered', now(), event, screen,
    e.delivery === true ? 'delivery' : 'other', e.startExit === true);
}

export function refuseForSafeguard(store: Store, gate: TaskSendGate, from: string, e: Pick<Envelope, 'task' | 'epoch'> & { ref?: unknown },
  safeguard: TaskSafeguard, now: number): void {
  enqueueTaskReply(store, gate, from, { task: e.task, epoch: e.epoch, kind: 'message-refused', ref: e.ref,
    safeguarded: true, safeguardSource: safeguard.source, safeguardExplanation: safeguard.explanation, safeguardCyber: safeguard.cyber }, now);
}

export function applyRemoteSafeguardRefusal({ store, now }: HandoffDeps, task: AgentTask, from: string, e: Envelope): void {
  const source = `computer:${from}:${e.id}`;
  if (typeof e.safeguardSource === 'string' && e.safeguardSource && typeof e.safeguardExplanation === 'string') {
    const refusal = safeguardRefusal(e.safeguardCyber === false ? 'general' : 'cyber', e.safeguardExplanation)!;
    stopForSafeguard(store, taskLogical(task.id), source, [], refusal, now(), undefined, e.safeguardSource);
    return;
  }
  if (!taskSafeguard(store.db, task.id))
    store.reportAgentTask(source, [], task.id, say().taskSafeguardRemoteRefused, 'uncertain', now(), 'error');
}

// A queued reopen can outlive the refusal it acknowledged.
export function staleSafeguardReopen(store: Store, gate: TaskSendGate, row: { task: number; safeguardSource: string | null }, now: number): boolean {
  const safeguard = taskSafeguard(store.db, row.task);
  if (!safeguard || row.safeguardSource === safeguard.source) return false;
  const hosted = store.prepare('SELECT origin,originTask,epoch FROM computer_hosted WHERE task=? AND epoch>=0').get(row.task);
  if (hosted) refuseForSafeguard(store, gate, String(hosted.origin), { task: Number(hosted.originTask), epoch: Number(hosted.epoch) }, safeguard, now);
  return true;
}
