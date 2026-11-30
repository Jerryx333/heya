import type { SeatTable } from '../config/index.ts';
import { taskLogical, type Store } from '../store/index.ts';
import { currentPausedSeats } from '../team/context.ts';
import type { Herdr } from './herdr.ts';
import type { AgentSessionManager } from './session.ts';

// Waking a task as the owner starts typing to it (): a task
// asleep (router.ts sleepIdle, 30 min without a turn, to free memory:) takes 2–4 s or more to come
// back with --resume, which the owner sat through after pressing Send. Heya asks when the task's box gets its
// first words; the process starts while they type, and the message goes in at once. Woken and not written to,
// it is kept WARM_MS, then sleeps again as before: memory is why it slept.
export const WARM_MS = 5 * 60_000;

// Session row → when the owner's typing woke it. In the database, its own table made on first use (as
// the warm state's): a daemon restart within WARM_MS must not put it straight back to sleep (codex-sol).
const made = new WeakSet<object>();
export class TaskWarm {
  private readonly store: Store;
  constructor(store: Store) { this.store = store; }
  private table(): void {
    if (made.has(this.store.db)) return;
    this.store.db.exec('CREATE TABLE IF NOT EXISTS agent_task_warm (sessionRow INTEGER PRIMARY KEY, at INTEGER NOT NULL)');
    made.add(this.store.db);
  }
  private at(row: number): number | undefined {
    this.table();
    return (this.store.db.prepare('SELECT at FROM agent_task_warm WHERE sessionRow=?').get(row) as { at: number } | undefined)?.at;
  }
  set(row: number, now: number): void { this.table(); this.store.db.prepare('INSERT OR REPLACE INTO agent_task_warm(sessionRow, at) VALUES (?, ?)').run(row, now); }
  // Within WARM_MS of the wake: not put to sleep, whatever its last turn.
  holds(row: number, now: number): boolean { const at = this.at(row); return at !== undefined && now - at < WARM_MS; }
  // Past it: one put to sleep before at this same last turn may sleep again.
  lapsed(row: number, now: number): boolean { const at = this.at(row); return at !== undefined && now - at >= WARM_MS; }
  delete(row: number): void { this.table(); this.store.db.prepare('DELETE FROM agent_task_warm WHERE sessionRow=?').run(row); }
}

type WarmDeps = { store: Store; herdr: Pick<Herdr, 'getAgent'>; sessions: Pick<AgentSessionManager, 'ensure'>; seats?: SeatTable; disabledSeats?(): ReadonlySet<string>; now(): number };

// Run on the router's action queue. waking: a start was asked for; false when there is nothing to wake (awake
// already, words already on their way, another Mac's task, a switch or restart due, its seat paused).
export async function warmTask(deps: WarmDeps, id: number, warm: TaskWarm): Promise<{ status: string; error?: 'task-state'; waking?: boolean } | undefined> {
  const { store, now } = deps, task = store.agentTask(id);
  if (!task) return undefined;
  if (!['running', 'idle'].includes(task.status)) return { error: 'task-state', status: task.status };
  const logical = taskLogical(id), session = store.currentAgentSession(logical);
  const idle = { status: task.status, waking: false };
  if (task.kind === 'native-api') return idle;
  // Words queued or in flight: dispatch starts it anyway. No session yet: its first words start it.
  if (task.machine || !session || session.pendingAction || store.inFlightAgentRequests(logical).length || store.queuedAgentRequests(logical).length) return idle;
  if (task.seat && currentPausedSeats(store, deps.seats, deps.disabledSeats?.()).has(task.seat)) return idle;
  if (session.workspaceId !== null && await deps.herdr.getAgent(session.agentName)) return idle;
  warm.set(session.id, now());
  const result = await deps.sessions.ensure(logical);
  return { status: task.status, waking: result.state === 'starting' || result.state === 'ready' };
}
