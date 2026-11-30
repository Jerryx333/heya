import type { AgentSession } from '../store/index.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';

import { taskOutboundText, allowTaskOutbound } from '../security/task-privacy.ts';
import { buildBatchPrompt } from './ingest.ts';
import { claudeStopRefusal } from './transcript.ts';
import { DELIVER_LIMIT, deliveryContext } from './hook-deliver.ts';
import type { AgentHookServerDeps } from './hook-server.ts';
import type { HookResponse } from './hook-socket.ts';

// A busy Claude task session's hook asks for what waits for it: a PostToolUse
// of its main thread, or its Stop. What is handed over is marked sent in the same
// transaction, and the hook gives it to the agent as additionalContext. A PostToolUse
// also confirms that the agent went on after a Stop's hand-over.
export function deliverHook(deps: AgentHookServerDeps, session: AgentSession, payload: Record<string, unknown>, signal: AbortSignal): HookResponse {
  const { store, now } = deps;
  const event = payload.event;
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure' && event !== 'Stop') return { result: 'invalid' };
  // A subagent's tool call, or one the owner interrupted: what it carried would be lost.
  if (payload.agent_id !== undefined || payload.is_interrupt === true) return { result: 'skipped' };
  const task = isTaskLogical(session.logical) ? store.agentTask(taskIdOf(session.logical)) : undefined;
  if (!task || task.machine || session.kind !== 'claude' || (task.status !== 'running' && task.status !== 'idle')) return { result: 'skipped' };
  // Hook events spooled so far go first: the asking Stop ends its turn there.
  try { deps.ingest?.(); } catch { return { result: 'ingest-failed' }; }
  if (signal.aborted) return { result: 'aborted' };
  if (event !== 'Stop') store.confirmHookDeliveries(session.id, now());
  const promptId = typeof payload.prompt_id === 'string' && payload.prompt_id ? payload.prompt_id : null;
  // A session about to restart (`heya task web`, a model switch) hands nothing over: it goes in after the restart.
  const current = store.agentSession(session.id), pending = current?.pendingAction;
  if (pending === 'restart' || pending === 'new') return { result: 'pending-restart' };
  const queued = store.queuedAgentRequests(session.logical);
  if (queued.length && claudeStopRefusal(payload, false, undefined, payload.transcript_path ?? current?.transcriptPath))
    return { result: 'safeguard-in-turn' };
  if (queued.length && !allowTaskOutbound(store, session.logical, queued, deps.seats, session.seat ?? undefined, deps.disabledSeats?.() ?? new Set(), now())) return { result: 'privacy-wait' };
  // Check and materialize before marking any request delivered, so a file
  // changed after admission cannot consume a message that was never sent.
  const safe = taskOutboundText(store, session.logical, buildBatchPrompt(queued));
  const requests = store.deliverAgentRequests(session, event === 'Stop' ? 'Stop' : 'PostToolUse', promptId, DELIVER_LIMIT, now());
  if (!requests.length) return { result: 'none' };
  return { context: deliveryContext(requests.length === queued.length ? safe : taskOutboundText(store, session.logical, buildBatchPrompt(requests))), result: `delivered:${event}:${requests.length}` };
}

