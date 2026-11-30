import { dirname } from 'node:path';
import { readConfig } from '../config/index.ts';
// Keep task identity pinned; legacy seat is a read-only projection after activation.
import type { Store } from '../store/index.ts';
import type { AgentTask } from '../store/agent-tasks.ts';
import { parsePickKey, pickKey, validPick } from './catalog.ts';
import { resolveName } from './aliases.ts';
import type { Effort } from './types.ts';

export function taskLead(store: Store, input: { kind: string; seat?: string | null; model: string | null; effort: string | null }): string | null {
  // Explicit kind/model without a seat has always meant the tool's local login.
  // Ordinary new tasks already receive the main seat in withMainSeat before storage.
  if (!input.seat) return null;
  const name = input.seat;
  let cat;
  // A config still before the cutover has no catalog to pin against; its tasks are history.
  // An unreadable config never reaches a running daemon, so it pins nothing here either.
  try { cat = readConfig(dirname(store.attachmentsDir)).agents; } catch { return null; }
  if (!cat) return null;
  const resolved = resolveName(store, name, 'main');
  if (!resolved) throw new Error('task-agent-missing');
  if (cat[resolved.pick.agent]?.runner !== input.kind) throw new Error('task-agent-kind');
  const pick = { ...resolved.pick };
  if (input.model !== null) pick.model = input.model;
  if (input.effort !== null) pick.effort = input.effort as Effort;
  // No tier asked for: the chosen seat's own tier stays only where the new model takes it (a tierless model).
  else if (pick.effort && validPick(cat, pick, 'main') === 'invalid-effort') delete pick.effort;

  const key = pickKey(pick);
  if (!parsePickKey(key) || validPick(cat, pick, 'main')) throw new Error('task-agent-invalid');
  return key;
}
export function projectTask(store: Store, task: AgentTask): AgentTask {
  if (!task.lead && (!task.seat || !parsePickKey(task.seat))) return task;
  const stored = task.lead ?? task.seat;
  if (!stored) return task;
  const pick = resolveName(store, stored, 'main')?.pick;
  const lead = pick ? pickKey(pick) : stored;
  if (!pick) { if (!task.lead) return task; throw new Error('task-agent-invalid'); }
  return { ...task, lead, seat: lead, model: pick.model === '@default' ? null : pick.model, effort: pick.effort ?? null };
}
