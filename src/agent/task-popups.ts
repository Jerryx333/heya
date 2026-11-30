import type { AgentSession, AgentTask, Store } from '../store/index.ts';
import { memoSession } from '../store/task-memo.ts';
import { backgroundItems, holdsSession } from './background.ts';
import type { HerdrAgent } from './herdr.ts';
import { waitObservation } from './task-wait-observation.ts';

// A task session that is up but stopped on a popup of Claude's own.
// 's main thread had ended its turn with a background agent at work; one of the
// agent's commands raised Claude's「Do you want to proceed?」, which
// --dangerously-skip-permissions does not skip, and the agent waited on it. With no
// turn of heya's in flight nobody looked at the screen (the in-flight check is
// router.watch), so it sat there unseen for over an hour; then a follow-up found it
// blocked, counted that as the session failing to start, gave up after ten minutes
// and restarted it, and the agent died with the process. Twice.
// Now: a session that is up and blocked holds its queued messages without the start
// clock running (the popup notice already told the main session they wait), and one
// whose turn is over while background work, or a turn of its own, goes on is looked
// at every POPUP_CHECK_MS, so its popup reaches the main session at once.
export const POPUP_CHECK_MS = 30_000;

// The router's own dependencies, as much of them as this needs.
export type PopupDeps = {
  store: Store;
  now: () => number;
  log: (line: string) => void;
  herdr: { getAgent: (name: string) => Promise<HerdrAgent | undefined> };
  sessions: { handleBlocked?: (session: AgentSession) => Promise<boolean>; unblocked?: (sessionId: number) => void; onQuotaMenu?: (session: AgentSession) => Promise<boolean> };
};

export class TaskPopups {
  private readonly held = new Set<string>();
  private readonly checked = new Map<number, number>();
  private readonly permissionSwitchChecks = new Map<string, { sessionRow: number; at: number }>();

  // While a queued switch waits on a permission frame, keep checking the old
  // session even if the turn was started in its terminal and has no sent batch.
  permissionSwitchDelay(store: Store, session: AgentSession, now: number, busy = false): number {
    const { logical, id } = session;
    const check = this.permissionSwitchChecks.get(logical);
    if (!busy && check?.sessionRow !== id) return 0;
    if (waitObservation(store, logical)?.kind !== 'permission') {
      this.permissionSwitchChecks.delete(logical);
      return 0;
    }
    if (busy) {
      this.permissionSwitchChecks.set(logical, { sessionRow: id, at: now + POPUP_CHECK_MS });
      return POPUP_CHECK_MS;
    }
    return check?.sessionRow === id ? Math.max(0, check.at - now) : 0;
  }

  // What ensure() said for a queued message: a session that is active and blocked is
  // up, not failing to start; anything else lets the start clock run as before.
  hold(store: Store, logical: string, state: string): void {
    if (state === 'blocked' && store.currentAgentSession(logical)?.status === 'active') this.held.add(logical);
    else this.held.delete(logical);
  }

  holds(logical: string): boolean { return this.held.has(logical); }

  release(logical: string): void { this.held.delete(logical); this.permissionSwitchChecks.delete(logical); }

  // A local task with nothing of heya's in flight or queued: look at its screen when
  // work it left running, or a turn it opened itself, could be stopped on a popup.
  async check(deps: PopupDeps, task: AgentTask, logical: string): Promise<void> {
    const { store, now } = deps;
    const session = memoSession(store, logical);
    if (task.machine || !session || session.status !== 'active' || session.workspaceId === null) return;
    // A prompt after the last Stop: a turn of its own is open. Strictly after: a prompt and its
    // Stop taken in by the same ingest share a millisecond, and that turn is over.
    const ownTurn = session.promptAt !== null && (session.lastTurnAt === null || session.promptAt > session.lastTurnAt);
    if (!ownTurn && !backgroundItems(session.background, now())?.length) return;
    const at = this.checked.get(session.id);
    if (at !== undefined && now() - at < POPUP_CHECK_MS) return;
    this.checked.set(session.id, now());
    const agent = await deps.herdr.getAgent(session.agentName);
    if (!agent) return;
    // Off the popup: the next one is told again, as in router.watch, even while the owner decides.
    if (agent.agent_status !== 'blocked') { deps.sessions.unblocked?.(session.id); return; }
    // A hook waiting on the owner's card or question is not a popup.
    if (store.hasPendingAgentDecisions(now(), logical)) return;
    try { await deps.sessions.handleBlocked?.(session); }
    catch { deps.log(JSON.stringify({ event: 'task', logical, result: 'blocked-notice-failed' })); }
  }
}

// Before a task's switch to a new session (another seat, another directory): whether the old one still works, so
// the switch waits. Working, or with background work left by its last turn, it does; idle with none it does not.
// Stopped on a popup it is neither working nor ever idle (:  sat on Claude's quota menu, the owner moved it
// to another maker's seat, and the message that was to start there stayed queued for hours). So a popup is looked at:
// the quota menu with no background work ends as it is, nothing of its own can go on without quota; with background
// work the menu is closed (handleBlocked: Esc, and the notice) and the work waited for as ever; any other popup
// (a command to approve, a hook waiting on the owner's card) waits as before, told once.
// `running` is the router's look at what the session still runs (its last Stop's list, then the shells under its
// process: the menu comes up mid-turn, and a command that turn started is in no Stop yet); undefined when clear.
// When that cannot be told the session is not ended here: the menu is closed, and once idle it ends the usual way.
export async function oldSessionWorks(deps: PopupDeps, old: AgentSession, agent: HerdrAgent, running: () => Promise<string | undefined>): Promise<boolean> {
  const { store, now, sessions } = deps;
  const holds = backgroundItems(old.background, now())?.some(holdsSession) ?? false;
  if (agent.agent_status !== 'blocked') { sessions.unblocked?.(old.id); return holds || agent.agent_status !== 'idle' && agent.agent_status !== 'done'; }
  if (store.hasPendingAgentDecisions(now(), old.logical)) return true;
  if (!holds && await sessions.onQuotaMenu?.(old) && await running() === undefined) { deps.log(JSON.stringify({ event: 'switch', logical: old.logical, result: 'quota-menu' })); return false; }
  try { await sessions.handleBlocked?.(old); }
  catch { deps.log(JSON.stringify({ event: 'task', logical: old.logical, result: 'blocked-notice-failed' })); }
  return true;
}

// The agents a session restarted by heya had at work: they stop with its process.
export function lostAgents(session: AgentSession | undefined, now: number): string {
  const agents = backgroundItems(session?.background, now)?.filter(item => item.kind === 'agent') ?? [];
  if (!agents.length) return '';
  return `会话重启时，它在后台跑的 ${agents.length} 个助手（${agents.map(item => item.label).join('、')}）也跟着停了；下次续上会话时它会收到通知，可以让它接着做。`;
}
