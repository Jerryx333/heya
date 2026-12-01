import { DELIVERY_WAIT_MS } from '../computers/forwarded.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';
import { requestProvenance, taskLogical, type Store } from '../store/index.ts';
import { taskSafeguard } from '../store/task-safeguards.ts';

// Called on the router's action/dispatch queue. Claim and release together so a
// restart cannot spend a retry without also opening the queue.
export function releaseOverdueTaskQueue(store: Store, id: number, now: number, requestId?: string): boolean {
  const logical = taskLogical(id);
  if (requestId === undefined && !store.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status='queued' AND autoRetryAt IS NULL AND createdAt<=? LIMIT 1")
    .get(logical, now - DELIVERY_WAIT_MS)) return false;
  return store.transaction(() => {
    const task = store.agentTask(id);
    if (task?.status !== 'idle' || isPeerMachine(task.machine) || taskSafeguard(store.db, id)
      || store.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status IN ('sending','sent') LIMIT 1").get(logical)) return false;
    // A remote instruction has already waited on the origin's clock. Local
    // retries measure from admission here.
    const claimed = requestId !== undefined
      ? store.prepare("UPDATE agent_requests SET autoRetryAt=? WHERE logical=? AND requestId=? AND status='queued' AND autoRetryAt IS NULL").run(now, logical, requestId)
      : store.prepare("UPDATE agent_requests SET autoRetryAt=? WHERE logical=? AND status='queued' AND autoRetryAt IS NULL AND createdAt<=?").run(now, logical, now - DELIVERY_WAIT_MS);
    if (!claimed.changes) return false;
    store.releaseAgentQueue(logical, now);
    return true;
  });
}

// Manual Send now may interrupt. Automatic queue-now shares the router's
// dispatch queue but can release only an idle task with no in-flight batch.
export async function queueTaskRequestNow({ store, now }: { store: Store; now: () => number }, requestId: string,
  automatic: boolean, sendNow: Set<string>, interrupt: (logical: string) => Promise<void>): Promise<{ logical: string } | undefined> {
  const request = store.agentRequest(requestId);
  if (!request || request.status !== 'queued') return;
  const { logical } = request;
  if (automatic) {
    if (!isTaskLogical(logical) || !releaseOverdueTaskQueue(store, taskIdOf(logical), now(), requestId)) return;
  } else {
    if (requestProvenance(request)?.kind !== 'owner') return;
    store.releaseAgentQueue(logical, now());
  }
  if (isTaskLogical(logical)) sendNow.add(logical);
  if (!automatic && store.inFlightAgentRequests(logical).length) await interrupt(logical);
  return { logical };
}
