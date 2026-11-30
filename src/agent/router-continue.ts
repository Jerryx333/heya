import { safeguardedLogical } from '../store/task-safeguards.ts';
import { finishWatchRuns } from '../store/schedule-watch.ts';
import { finishHandoffs } from '../store/handoff-results.ts';
import { say } from '../l10n/index.ts';
import { continuation, continuationMembers } from '../store/agent-continues.ts';
import { taskLock, type AgentRequest, type AgentSession } from '../store/index.ts';
import { closeTurn, isTaskLogical, taskIdOf } from './tasks.ts';
import { composeBatch } from './send-batch.ts';
import { attachRouterNotices } from './router-notices.ts';
import type { AgentRouterDeps } from './router.ts';

export function continueBatch(deps: AgentRouterDeps, logical: string, batch: AgentRequest[], pokeIn: (ms: number) => void): AgentRequest[] | undefined {
  const { store, now } = deps;
  if (safeguardedLogical(store.db, logical)) return;
  const retry = continuation(store, batch);
  if (retry) {
    const members = continuationMembers(store, batch, retry.root);
    const newerOwner = batch.some(r => !members.some(m => m.requestId === r.requestId) && (r.origin === 'owner' || r.originalText != null));
    const current = store.currentAgentSession(logical);
    if (newerOwner) {
      store.transaction(() => {
        for (const r of members) store.prepare("UPDATE agent_requests SET status='interrupted',updatedAt=? WHERE requestId=? AND status='queued'").run(now(), r.requestId);
        finishHandoffs(store, members.map(r => r.requestId), '', now(), '主聊天被新消息打断');
      });
      pokeIn(1); return;
    }
    if (!current || current.id !== retry.sessionRow || current.sessionId !== retry.sessionId || current.kind !== 'claude' || current.pendingAction
      || (isTaskLogical(logical) && taskLock(store.db, taskIdOf(logical)))) {
      const source = `agent-continue-cancelled:${retry.root}`, content = say().taskContinueCancelled;
      if (isTaskLogical(logical)) closeTurn(store, deps.home, members, logical, source, content, 'uncertain', now(), undefined, undefined, 'execution');
      else store.transaction(() => {
        const ids = members.map(r => r.requestId);
        finishWatchRuns(store, ids, source, content, now()); finishHandoffs(store, ids, content, now());
        for (const r of members) store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason='execution',uncertainSource=?,updatedAt=? WHERE requestId=? AND status='queued'").run(source, now(), r.requestId);
        store.enqueueNotice(source, { to: members.at(-1)!.destination, content, replyTo: source, chunk: 0, chunks: 1 }, now());
      });
      return;
    }
    if (retry.dueAt > now()) { pokeIn(retry.dueAt - now()); return; }
    batch = members;
  }
  return batch;
}

export function routerCompose(deps: AgentRouterDeps, logical: string, batch: AgentRequest[], note: string | undefined,
  nextSeat: string | undefined, rebrief: (id: number, cause?: string) => string | undefined) {
  return (session: AgentSession) => composeBatch({
    store: deps.store, now: deps.now, seats: deps.seats, disabledSeats: () => deps.disabledSeats?.() ?? new Set(),
    notices: (logical, session, batch) => attachRouterNotices(deps, logical, session, batch), rebrief,
  }, logical, batch, note, session, session.seat ?? nextSeat);
}

// Task interrupt has no reply outlet: preserve its cancellation in the task timeline.
export function stoppedContinuationNotice({ store, now }: AgentRouterDeps, logical: string): string | undefined {
  const retry = continuation(store, store.queuedAgentRequests(logical));
  if (!retry) return;
  const content = say().noticeContinueStopped;
  if (isTaskLogical(logical)) store.prepare('INSERT OR IGNORE INTO agent_continue_cancelled VALUES (?,?)').run(retry.root, now());
  return content;
}
