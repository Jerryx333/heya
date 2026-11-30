import { say } from '../l10n/index.ts';
import type { Store } from '../store/index.ts';

// A start that exits at once is tried again after 2 s, doubling to 60 s; five in a row give up.
export const EXIT_RETRY_MS = 2_000, EXIT_RETRY_MAX_MS = 60_000, EXIT_TRIES = 5;
export type StartExit = { at: number; code?: number };
const RECENT_MAX = 200;
export class StartExits {
  private readonly runs = new Map<string, { session: number | undefined; count: number; nextAt: number }>();
  private readonly recentExits: StartExit[] = [];
  private readonly record: ((exit: StartExit) => void) | undefined;
  // `record` keeps the exit somewhere a separate process can see it (store/start-exits.ts).
  constructor(record?: (exit: StartExit) => void) { this.record = record; }
  // Whether the wait after the last exit is still running: the tick every second must not start sooner.
  waiting(logical: string, now: number): boolean { const run = this.runs.get(logical); return run !== undefined && now < run.nextAt; }
  clear(logical: string): void { this.runs.delete(logical); }
  // The exits this process saw in the window, oldest first.
  recent(now: number, windowMs = 3_600_000): StartExit[] { return this.recentExits.filter(exit => exit.at >= now - windowMs); }
  // 'give-up' on the fifth exit in a row; else how long to wait first.
  next(logical: string, session: number | undefined, now: number, code?: number): 'give-up' | { count: number; wait: number } {
    const exit = { at: now, ...(code === undefined ? {} : { code }) };
    this.recentExits.push(exit);
    if (this.recentExits.length > RECENT_MAX) this.recentExits.splice(0, this.recentExits.length - RECENT_MAX);
    try { this.record?.(exit); } catch { /* The count still works without the record. */ }
    const last = this.runs.get(logical);
    const count = last !== undefined && last.session === session ? last.count + 1 : 1;
    if (count >= EXIT_TRIES) { this.runs.delete(logical); return 'give-up'; }
    const wait = Math.min(EXIT_RETRY_MS * 2 ** (count - 1), EXIT_RETRY_MAX_MS);
    this.runs.set(logical, { session, count, nextAt: now + wait });
    return { count, wait };
  }
}

// A task start whose agent exited at once: the fifth exit in a row gives the batch up
// with the code, and any other waits before trying again.
export async function startExitPass(deps: {
  store: Store; exits: StartExits; logical: string; exitCode?: number; now: number;
  // The second argument says this report is the give-up of an Agent that exits at
  // once, for the structured mark the App's buttons read.
  giveUp(content: string, startExit?: boolean): Promise<void>; event(result: string): void; pokeIn(ms: number): void;
}): Promise<'gave-up' | undefined> {
  const run = deps.exits.next(deps.logical, deps.store.currentAgentSession(deps.logical)?.id, deps.now, deps.exitCode);
  if (run === 'give-up') { await deps.giveUp(say().taskStartExits(deps.exitCode), true); return 'gave-up'; }
  deps.event(`start-exited:${run.count}`);
  deps.pokeIn(run.wait);
  return undefined;
}
