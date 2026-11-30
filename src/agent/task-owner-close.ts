// Owner Close ends the open family; automatic completion and Stop do not use this module.
import { taskLogical, type Store, type AgentTask } from '../store/index.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { headerLine } from './provenance.ts';
import type { AgentRouterDeps } from './router.ts';

export function openDescendants(store: Store, id: number, peers = true): AgentTask[] {
  const seen = new Set([id]), open: AgentTask[] = [];
  let level = [id];
  for (let depth = 0; depth < 11 && level.length; depth++) {
    const next: number[] = [];
    for (const parent of level) for (const child of store.childAgentTasks(parent)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id); next.push(child.id);
      if (child.status === 'running' || child.status === 'idle') open.push(child);
    }
    level = next;
  }
  return open.filter(task => peers || !isPeerMachine(task.machine));
}

function markOwnerClosing(store: Store, task: AgentTask, now: number): void {
  if (!store.hostedForOther(task.id)) store.enqueueAgentRequest({ requestId: `task-closed-by-owner:${task.id}`,
    logical: 'main', destination: task.outlet, replyTo: taskLogical(task.id),
    content: headerLine({ kind: 'task', task: task.id, event: 'closed' }, task.title),
    provenance: { kind: 'task', task: task.id, event: 'closed' } }, now);
  store.setAgentTaskStatus(task.id, 'closing', now);
}

// Peer children remain closing until dispatchTask sends away.action(child, 'close'),
// exactly like a peer task closed through the approved CLI entry point.
export function closeOpenDescendants(store: Store, id: number, now: number, peers = true): void {
  store.transaction(() => { for (const child of openDescendants(store, id, peers)) store.setAgentTaskStatus(child.id, 'closing', now); });
}

export function markOwnerCloseFamily(store: Store, task: AgentTask, now: number, peers = true): void {
  store.transaction(() => {
    closeOpenDescendants(store, task.id, now, peers);
    if (task.status === 'running' || task.status === 'idle') store.setAgentTaskStatus(task.id, 'closing', now);
  });
}

export async function ownerClose(deps: AgentRouterDeps, id: number, close: (task: AgentTask) => Promise<void>, cascade = true) {
  const { store, now } = deps, task = store.agentTask(id);
  if (!task) return undefined;
  const descendants = cascade ? openDescendants(store, id, !!deps.away) : [];
  if (!['running', 'idle', 'closing', 'closed'].includes(task.status) && !descendants.length)
    return { error: 'task-state' as const, status: task.status };
  store.transaction(() => {
    for (const child of descendants) store.setAgentTaskStatus(child.id, 'closing', now());
    if ((!isPeerMachine(task.machine) || !deps.away) && ['running', 'idle'].includes(task.status)) markOwnerClosing(store, task, now());
  });
  if (isPeerMachine(task.machine) && deps.away && ['running', 'idle', 'closing'].includes(task.status)) return deps.away.action(task, 'close');
  if (store.agentTask(id)!.status === 'closing') await close(store.agentTask(id)!);
  return { status: store.agentTask(id)!.status };
}
