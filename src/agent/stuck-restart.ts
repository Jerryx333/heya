import { say } from '../l10n/index.ts';
import type { AgentRequest, AgentSession, AgentTask, Store } from '../store/index.ts';
import { taskReportText } from './tasks.ts';
import { lostAgents } from './task-popups.ts';
import { clearAgentPendingAction } from '../store/agent-sessions.ts';

// A restart or an end before the next turn that keeps failing: herdr down, another Mac
// away, a workspace that will not close. It threw on every pass, a second apart, its
// pendingAction stayed, and what was queued never went in, nobody told: a task's 10-minute start
// limit came after it. Now each is tried again RETRY_MS later; a restart for new options (model,
// effort, `heya task web`, a lost login) is dropped after TRIES failures and the queue goes to the
// session as it is; an end (a switch, a rotation) keeps being tried, the task under its start
// limit, the main session's owner told once.
type Sessions = { restart?(session: AgentSession): Promise<boolean> };
export const RETRY_MS = 30_000, TRIES = 3;
// What the owner hears: a restart for new options dropped (after 「任务 #N 的」 for a task), a task's
// switch given up at its start limit, the main session's upkeep failing TRIES times (it goes on trying).
export const RESTART_DROPPED = () => say().noticeRestartDropped;
export const SWITCH_STUCK = '任务要换新会话（换了座位或目录），旧会话 10 分钟都没关掉，这几条没有送到；任务还开着，再发一条会再试。';
const MAINTAIN_STUCK = () => say().noticeMaintainStuck;

// A task on this Mac whose session is not up at its start limit. It used to be given up: what was queued was
// marked not delivered and the owner was to send it again; 's first words, the task's whole brief, went that way,
// and the session that came up on a later「重开」knew nothing of the task. Now the queue is kept: the session is
// closed, so the next pass starts it in a new pane (a question its login shell asked once is often gone by then), and
// the task is told once for the message at the head of the queue, however many limits pass. What stops a start for
// good (its directory gone, its Mac away) is still given up, saying what was not delivered. Background agents its
// last Stop listed stop with the restart, as they did with the give-up's: said with it.
export const START_RETRY = '任务会话 10 分钟都没能启动，还在接着试；消息还排着，起来后会送进去，不用重发。';
const START_LIMIT_MS = 10 * 60_000;
type Herdr = { getAgent(name: string): Promise<{ agent_status?: string } | undefined> };
// Looked at on every pass that leaves the queue where it is, and judged by what the session row says in that pass,
// never by what an earlier pass saw (codex 评审, twice: the limit ran out while nothing was pumped, or the pass
// did not look at all, its seat paused; the session had come up meanwhile and was closed, its work with it).
// Told once the router's start clock is over (`over`) and the session is still not up. Restarted only when one and
// the same start (row and generation) has been seen not up for the whole limit: a start this pass began, or one the
// session manager keeps replacing itself, is left alone. A session that is up is not restarted while its agent says
// anything of its own (working, on a popup, idle under a paused seat); one that has said nothing all that time is.
export class StartWaits {
  private readonly seen = new Map<number, { session: number; gen: number; at: number }>();
  private readonly asked = new Map<number, { at: number; there: boolean }>();
  // A task on another Mac whose start limit ran out: is that Mac there to keep trying on? It is when its terminal
  // answers for the session (up or not, or with an error of its own: that is an answer too, codex 评审); with no
  // session row, or the link down or timed out, it is not, and the queue is given up as before (router.ts). Asked at
  // most every 30 s.: 's Mac answered all along, its login shell on a question;
  // the task heard「可能停电、断网或关机」and lost its first message.
  async there(herdr: Herdr, task: AgentTask, session: AgentSession | undefined, now: number): Promise<boolean> {
    if (!session) return false;
    const last = this.asked.get(task.id);
    if (last && now - last.at < RETRY_MS && now >= last.at) return last.there;
    let there = true;
    try { await herdr.getAgent(session.agentName); } catch (error) { there = !['machine_unavailable', 'timeout'].includes(String((error as { code?: unknown } | null)?.code)); }
    this.asked.set(task.id, { at: now, there });
    return there;
  }
  async look(deps: { store: Store; sessions: Sessions; herdr: Herdr }, task: AgentTask, queued: AgentRequest[], session: AgentSession | undefined, now: number, over: boolean, restart: boolean): Promise<string | undefined> {
    const { store, sessions } = deps;
    const tell = (): void => { store.reportAgentTask(`task-start-wait:${task.id}:${queued[0]!.requestId}`, [], task.id, taskReportText(task, 'blocked', START_RETRY + lostAgents(session, now)), 'answered', now, 'blocked'); };
    if (!session) { this.seen.delete(task.id); if (over) tell(); return undefined; }
    const seen = this.seen.get(task.id);
    if (seen?.session !== session.id || seen.gen !== session.startGen) { this.seen.set(task.id, { session: session.id, gen: session.startGen, at: now }); if (over && session.status === 'starting') tell(); return undefined; }
    if (!over || now - seen.at < START_LIMIT_MS) return undefined;
    if (session.status !== 'starting') {
      let status: string | undefined;
      // Its terminal cannot be asked: not restarted (it may be at work), but told, the queue not waiting unsaid (codex 评审).
      try { status = (await deps.herdr.getAgent(session.agentName))?.agent_status; } catch { seen.at = now; tell(); return 'start-wait'; }
      if (status !== undefined && status !== 'unknown') { seen.at = now; return undefined; }
    }
    tell();
    if (!restart || !sessions.restart) return 'start-wait';
    this.seen.delete(task.id);
    try { await sessions.restart(session); return 'start-retry'; } catch { return 'start-retry-failed'; }
  }
}

export class StuckRestarts {
  // What for which session row (`restart:12`) → failures in a row and when the last was.
  private readonly failures = new Map<string, { count: number; at: number }>();

  private readonly event: (logical: string, result: string) => void;
  private readonly notice: (key: string, content: string) => void;
  constructor(event: (logical: string, result: string) => void, notice: (key: string, content: string) => void) { this.event = event; this.notice = notice; }

  // The pending restart: 'restarted' or 'unsupported' as before, 'dropped' after TRIES failures
  // (the owner is to hear, the session goes on with its old options), else when to try again.
  // pendingAction is cleared on all but the wait, while it still is 'restart': a /new sent meanwhile stays.
  async restart(store: Store, sessions: Sessions, session: AgentSession, now: number): Promise<'restarted' | 'unsupported' | 'dropped' | number> {
    const tried = await this.attempt(session, 'restart', now, () => sessions.restart!(session));
    if (typeof tried === 'number') return tried;
    clearAgentPendingAction(store, session.id, 'restart');
    return tried === 'failed' ? 'dropped' : tried.value ? 'restarted' : 'unsupported';
  }

  // A task's end before a switch, with the look at whether its session still works: what `run`
  // returns (true ended, false still working), else when to try again.
  async end(session: AgentSession, now: number, run: () => Promise<boolean>): Promise<boolean | number> {
    const tried = await this.attempt(session, 'end', now, run);
    return typeof tried === 'object' ? tried.value : typeof tried === 'number' ? tried : now + RETRY_MS;
  }

  // Closing and replacing a task both terminate its real session, including the terminal and runtime cleanup.
  async endSession(sessions: { end?(session: AgentSession): Promise<void> }, session: AgentSession, now: number,
    retryAt: (at: number) => void): Promise<boolean> {
    if (!sessions.end) return false;
    const ended = await this.end(session, now, async () => { await sessions.end!(session); return true; });
    if (typeof ended === 'number') retryAt(ended);
    return ended === true;
  }

  // The main session's upkeep between turns (rotation, fallback): what it returns, else when to try again.
  async maintain(session: AgentSession | undefined, now: number, run: () => Promise<boolean>): Promise<boolean | number> {
    if (!session) return run();
    const tried = await this.attempt(session, 'maintain', now, run, Infinity);
    return typeof tried === 'number' ? tried : tried === 'failed' ? now + RETRY_MS : tried.value;
  }

  // 'failed' when this was the last of `tries` failures in a row (counting starts again).
  private async attempt<T>(session: AgentSession, what: 'restart' | 'end' | 'maintain', now: number, run: () => Promise<T>,
    tries = what === 'restart' ? TRIES : Infinity): Promise<{ value: T } | 'failed' | number> {
    const key = `${what}:${session.id}`, last = this.failures.get(key);
    if (last && now - last.at < RETRY_MS) return last.at + RETRY_MS;
    try {
      const value = await run();
      this.failures.delete(key);
      return { value };
    } catch {
      const count = (last?.count ?? 0) + 1;
      this.event(session.logical, `${what}-failed:${count}`);
      if (what === 'maintain' && count === TRIES) this.notice(`maintain-failed:${session.id}`, MAINTAIN_STUCK());
      if (count >= tries) { this.failures.delete(key); return 'failed'; }
      this.failures.set(key, { count, at: now });
      return now + RETRY_MS;
    }
  }
}
