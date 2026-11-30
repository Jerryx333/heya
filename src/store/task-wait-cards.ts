import { taskLogical } from './agent-tasks.ts';
import type { Store } from './index.ts';

type CardScope = { sessionRow: number; startGen: number; promptAt: number | null; batchId: string | null };
const key = (id: string) => `task-wait-card:${id}`;
function scope(store: Store, logical: string): CardScope | undefined {
  const session = store.currentAgentSession(logical);
  if (!session) return;
  return { sessionRow: session.id, startGen: session.startGen, promptAt: session.promptAt,
    batchId: store.newestInFlightAgentRequests(logical)[0]?.batchId ?? null };
}

export function bindWaitCard(store: Store, id: string, logical: string): void {
  if (!logical.startsWith('task:')) return;
  const owner = scope(store, logical);
  if (owner) store.metadata(key(id), owner);
}

export function waitCardInScope(store: Store, id: string, task: number, live = true): boolean {
  const before = store.readMetadata(key(id)) as CardScope | undefined;
  if (!before) return true;
  const now = scope(store, taskLogical(task));
  return !!now && now.sessionRow === before.sessionRow && now.startGen === before.startGen && now.promptAt === before.promptAt
    && (now.batchId === before.batchId || !live && !now.batchId);
}
