import type { AgentSession, Store } from '../store/index.ts';
import { restartOwed, setRestartOwed } from '../store/owed-restarts.ts';
import { clearAgentPendingAction } from '../store/agent-sessions.ts';

// A turn on another Mac that stayed away is given up and its session restarted (closed). A restart
// that fails, that Mac still away, is owed: once it is back the old turn may still run there,
// and a session that works is waited for however long, so a send or a seat switch would wait
// for good. The owed restart comes first, an exception to that wait: the turn was given up already.
type Sessions = { restart?(session: AgentSession, options?: { release?: boolean }): Promise<boolean> };
export const OWED_RETRY_MS = 30_000;

export class OwedRestarts {
  // Session row → when its owed restart last failed; tried again OWED_RETRY_MS later.
  private readonly failedAt = new Map<number, number>();

  // The give-up's restart; false when it failed and is now owed.
  async giveUp(store: Store, sessions: Sessions, session: AgentSession, now: number): Promise<boolean> {
    if (!sessions.restart) return true;
    try { await sessions.restart(session, { release: true }); }
    catch { setRestartOwed(store.db, session.id, true, now); return false; }
    setRestartOwed(store.db, session.id, false, now);
    return true;
  }

  // Before a seat switch or a send: 'none' when nothing is owed, 'restarted' when it was done now
  // (its pending restart for new options too: the next start has them), else the time to try again.
  async settle(store: Store, sessions: Sessions, session: AgentSession, now: number): Promise<'none' | 'restarted' | number> {
    if (!sessions.restart || !restartOwed(store.db, session.id)) return 'none';
    const failedAt = this.failedAt.get(session.id);
    if (failedAt !== undefined && now - failedAt < OWED_RETRY_MS) return failedAt + OWED_RETRY_MS;
    try { await sessions.restart(session); }
    catch { this.failedAt.set(session.id, now); return now + OWED_RETRY_MS; }
    this.failedAt.delete(session.id);
    setRestartOwed(store.db, session.id, false, now);
    clearAgentPendingAction(store, session.id, 'restart');
    return 'restarted';
  }
}
