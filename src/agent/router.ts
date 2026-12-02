import { ownerClose } from './task-owner-close.ts';
import { flushTaskTopics } from '../store/task-topic-routes.ts';
import { continueBatch, routerCompose, stoppedContinuationNotice } from './router-continue.ts';
import { allowRouterOutbound } from '../security/task-privacy.ts';
import { undoTask } from './task-undo.ts';
import { routerRebrief } from './router-rebrief.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { COMMAND, ROTATED } from './chat-commands.ts';
import { chatSeatCommand } from './seat-command.ts';
import { scheduleList } from './schedules.ts';
import { statSync } from 'node:fs';
import { SEAT_NAME, type SeatRoles, type SeatTable, defaultTimezone } from '../config/index.ts';
import { isOwnerMessage, type Handled } from '../channels/guard.ts';
import { APP_OUTLET, defaultOutlet, isOwnerPrivate, outletOf } from '../channels/outlet.ts';
import type { InboundMessage } from '../channels/types.ts';
import { parseApprovalText } from '../store/approval.ts';
import { taskLogical, type AgentInterrupt, type AgentRequest, type AgentSession, type AgentTask, type AgentUncertainReason, type Store, lockedTaskIds } from '../store/index.ts';
import { backgroundItems, holdsSession, sessionStillRunning, type ProcessRow } from './background.ts';
import { lostAgents, oldSessionWorks, TaskPopups } from './task-popups.ts';
import { HerdrError, type Herdr } from './herdr.ts';
import { restartMainLaunch, finishWindowsClaudeTurn } from './start-profile.ts';
import { buildBatchPrompt, ingestSpool, type ClaudeDeps } from './ingest.ts';
import { claudeDeps } from './main-backup-seat.ts'; import { settleTakeover, takeoverHolds } from './main-takeover.ts'; import { settleTaskStops, taskStopHolds } from './task-stop.ts'; import { taskStopDeps } from './task-stop-deps.ts';
import { FALLBACK_BUSY, tokenDaysLeft, tokenNotice, TOKEN_WARN_DAYS, type ClaudeFault, type ProbeResult, type TokenRecord } from './claude-auth.ts';
import { deliverWanted, HAND_OVER_MS, syncDeliverFlags } from './hook-deliver.ts';
import { DEFAULT_ROTATE, HANDOFF_OUTLET, HANDOFF_PROMPT, handoffRequestId, rotationReason, type RotateConfig } from './rotation.ts';
import type { AgentEndpointManager } from './endpoint.ts';
import type { AgentSessionManager, AgentSessionResult } from './session.ts';
import { startExitPass, StartExits } from './start-exit.ts'; import { recordStartExit } from '../store/start-exits.ts';
import { deliverComposed, startCarrier, supplementPromptEnter } from './send-batch.ts';
import { recoverStart, requeueCarried, startPromptSince, startPromptState, watchSendingBatch, type CarryDeps } from './start-batch.ts';
import { quoteLines, SCHEDULE_TAG, stamp } from './provenance.ts';
import { queueTaskRequestNow, releaseOverdueTaskQueue } from './task-redelivery.ts';
import { busyNotice, deferredSwitchNote, nextSeatOf, seatPaused, seatPausedNotice } from './task-waits.ts';
import { closeTurn, EFFORTS, isTaskLogical, MODEL_NAME, QUIET_REPLY, taskIdOf, taskList, taskReportText } from './tasks.ts';
import { invalidatedSafeguardedSession, taskSafeguard } from '../store/task-safeguards.ts';
import { appReopen, clearRebrief, pendingRebrief, reopenTask, type ReopenResult } from './reopen.ts';
import { tellSettledParent } from './settled.ts';
import { memoDispatchable, memoInFlight, memoOpenTasks, memoSession, memoTask } from '../store/task-memo.ts';
import { settleTurn, turnOutcome } from './transcript.ts'; import { unclaimableSentBatch, UPGRADE_BATCH_UNCLAIMED } from './delivery.ts';
import { routerStatusData, routerStatusText } from './router-status.ts';
import { OwedRestarts } from './owed-restart.ts'; import { TaskWarm, warmTask } from './task-warm.ts';
import { RESTART_DROPPED, StartWaits, StuckRestarts, SWITCH_STUCK } from './stuck-restart.ts';
import { fallbackHandoff, maskLocked } from './history.ts';
import type { StatusData } from './status-data.ts';
export type { StatusData };
import { lang, say } from '../l10n/index.ts';
export type AgentRouterDeps = {
  loadGate?: Pick<import('./load-gate.ts').LoadGate, 'overloaded'>;
  native?: import('./native/runtime.ts').NativeRuntime;
  home: string; store: Store; timezone?: string; locked?: () => boolean; // locked: Heya for friends without its account (cloud/lock.ts)
  herdr: Pick<Herdr, 'prompt' | 'getAgent'> & Partial<Pick<Herdr, 'sendKeys' | 'readAgent' | 'closeWorkspace' | 'paneTerminal'>>;
  sessions: Pick<AgentSessionManager, 'ensure'> & Partial<Pick<AgentSessionManager, 'restart' | 'launchChanged' | 'park' | 'end' | 'handleBlocked' | 'unblocked' | 'onQuotaMenu'>>;
  endpoints?: Pick<AgentEndpointManager, 'prepare' | 'release'>;
  ownerUserId: string; homeChannelId?: string;
  // Configured defaults, shown by /status; rotation thresholds.
  windows?: boolean; launchReloadPending?(): boolean; model?: string; effort?: string; rotate?: RotateConfig; seats?: SeatTable; seat?: string;
  // The configured dispatch order, and the seats the owner switched off, for the [heya 设置] line.
  seatRoles?: SeatRoles; disabledSeats?(): ReadonlySet<string>;
  // The owner's dispatch switch (aiw off); until in ms, null until turned back on.
  dispatchState?(): { off: boolean; until: number | null };
  sessionState?(state: { state: 'rotating'; reason: 'new' | 'context' | 'idle' } | { state: 'ready' }): void;
  dateOf?(ms: number): string;
  // Starts copying ended main sessions' transcripts (transcript-archive.ts); it handles its own errors.
  archiveTranscripts?(): void;
  // Every process (background.ts listProcesses): a task's process sleeps only once no shell runs under it.
  processes?(env?: boolean): Promise<ProcessRow[]>;
  // One task changes a work tree at a time (dir-lock.ts): others get worktrees of their own  or wait.
  // Tasks moved whole to another computer (computers/handoff.ts): no session here.
  away?: Pick<import('../computers/handoff.ts').Handoff, 'forward' | 'action'>;
  dirLock?: Pick<import('./dir-lock.ts').DirLock, 'wait' | 'idle' | 'go'>; worktrees?: Pick<import('./task-worktree.ts').TaskWorktrees, 'sweep'>; halfway?(task: AgentTask): void; // halfway: asks an idle task stopped halfway once (channels/app/task-halfway.ts)
  // Claude out of order: main's backups that could answer meanwhile, in order (seat names,  ④c1) and whether one is billed by use
  // (④c2: asked about first), a short Claude call that says whether it answers again, and the long-lived token's record and stamp.
  mainBackups?(): string[]; mainBackupMetered?(name: string): boolean; seatLogin?(pick: string): string | undefined; // seatLogin: the sign-in of a catalog pick, a seat's `source`
  accounts?: import('../config/accounts.ts').AccountTable; claudeProbe?(): Promise<ProbeResult>; claudeApi?: boolean; // Claude on agent.api: on no Claude account.
  tokenRecord?(): TokenRecord | undefined;
  tokenStamp?(): number | undefined;
  // Words to a task on another Mac, with the owner's attachments copied there and named by
  // their path there (remote-session.ts remoteAttachments); the words as they are otherwise.
  attachments?(logical: string, text: string): Promise<string>;
  // A task running on another Mac recovered a delivery misreport: send its correction back.
  deliveryRecovered?(taskId: number, sources: string[]): void;
  now(): number; log(line: string): void;
};
// While Claude is out of order it is tried again this often, and at once after a new token.
export const CLAUDE_PROBE_MS = 10 * 60_000;
const DAY = 86_400_000;
// A task whose session cannot start for this long is given up and reported; one
// that is up but busy is waited for, and the main session hears once after this long.
// A task waiting for its directory (dir-lock.ts) looks again this often when no event wakes it.
const TASK_START_LIMIT_MS = 10 * 60_000, DIR_RECHECK_MS = 5_000;
// A turn on another Mac that has been unreachable this long is given up (power cut, network, lid shut).
const MACHINE_DOWN_LIMIT_MS = 5 * 60_000;
// An idle task's process sleeps after this long without a turn (2026-10-30, to free memory; 2 h until).
export const TASK_SLEEP_MS = 30 * 60_000;
// A process that still had work running when it was due to sleep is looked at again after this.
export const SLEEP_RECHECK_MS = 60_000;
// A turn interrupted by the owner's new message (docs/design.md「防误操作」): a
// failed Esc is tried again every 2 s, and a second one goes 5 s after the
// first (never two in a row, which Claude reads as a double Esc). The turn is
// checked every second; 60 s after the first Esc (or the interrupt, while no
// Esc got through) the fallback trusts herdr's idle, and checks every 5 s.
const ESC_RETRY_MS = 2_000, ESC_AGAIN_MS = 5_000, INTERRUPT_CHECK_MS = 1_000, INTERRUPT_FALLBACK_MS = 60_000, INTERRUPT_SLOW_CHECK_MS = 5_000;
const INTERRUPT_STUCK = () => say().noticeInterruptStuck;
export class AgentRouter {
  private readonly deps: AgentRouterDeps;
  private pending: Promise<void> | undefined;
  private requested = false;
  // Per logical session: when ensure() last said not ready (and the session row it waited on to start), and the last sent-batch check.
  private readonly ensureNotReadyAt = new Map<string, { at: number; starting?: number }>();
  // One timer for the earliest wait that no event ends (a session not ready, an interrupt's check); the daemon's tick also pokes every second.
  private wake: { at: number; timer: ReturnType<typeof setTimeout> } | undefined;
  private closed = false;
  private readonly sentCheck = new Map<string, { batchId: string | null; at: number }>();
  // Per task: since when its session has not been ready for a queued batch.
  private readonly loadWaitSince = new Map<string, number>();
  private readonly notReadySince = new Map<string, number>(); private readonly starts = new StartWaits();
  // Starts whose agent exited at once, by task; also kept in the store for `heya doctor --heya`.
  private readonly exits: StartExits;
  // Per task on another Mac: since when that Mac has not answered while a turn was out.
  private readonly machineDownSince = new Map<string, number>();
  // Logical sessions whose last ensure() found them up but busy, and the busy notice each got.
  private readonly busy = new Set<string>();
  private readonly busyNoticed = new Map<string, string>();
  private readonly sendNow = new Set<string>(); // Tasks the owner pressed Send now on.
  private readonly popups = new TaskPopups(); // Task sessions up but stopped on a popup.
  private readonly warmed: TaskWarm; // Task sessions the owner's typing woke: kept WARM_MS, then asleep again (sleepIdle).
  private readonly owed = new OwedRestarts(); // Restarts a give-up could not do, their Mac away.
  // Restarts and ends before a turn that keep failing: tried every 30 s, not every pass; the main session's owner hears once.
  private readonly stuck = new StuckRestarts((logical, result) => this.event('restart', [], result, logical), (key, content) => this.notice(key, content));
  // Session row → the lastTurnAt it was put to sleep at; a later turn makes it eligible again.
  private readonly asleep = new Map<number, number>();
  // Session row → when a sleep check last found work still running, for which turn.
  private readonly awake = new Map<number, { at: number; turn: number }>();
  // The main session's interrupted batch: when Esc was last tried and the turn last checked.
  private interruptTimes = new Map<string, { batchId: string; triedAt: number; checkedAt: number }>();
  constructor(deps: AgentRouterDeps) { this.deps = deps; this.warmed = new TaskWarm(deps.store); this.exits = new StartExits(exit => recordStartExit(deps.store, exit)); }
  defaultDestination = (logical: string): string => {
    if (isTaskLogical(logical)) {
      const task = this.deps.store.agentTask(taskIdOf(logical));
      if (task) return task.outlet;
    }
    return logical === 'main' ? defaultOutlet(this.deps) : this.deps.ownerUserId;
  };
  // Where a question raised during the current turn goes: the outlet of the
  // batch being answered, or the default outlet for turns heya did not start.
  outlet = (logical: string): string => {
    const destination = this.deps.store.newestInFlightAgentRequests(logical).at(-1)?.destination;
    return destination === undefined || destination === HANDOFF_OUTLET ? this.defaultDestination(logical) : destination;
  };
  // In its own Discord outlet, a quoted reply deciding an approval, a quoted
  // reply to a pending question, or a plain message while exactly one question
  // waits is the answer, not a new message. An unquoted 「批准」 never decides an
  // approval; a quoted one that decided nothing answers no question either. In
  // the App only a card's own buttons and box decide or answer: its chat is a
  // new message, apart from heya's commands (owner decision 2026-10-22). A quoted
  // reply to heya's line about tasks answers no question: it goes to the task when
  // that is one still open (toTask), else it is a new message.
  // Returns what the message did, or false when it is a new message.
  // acceptMessage calls this inside its transaction, so every write here goes
  // through store methods that nest. Returning false must write nothing that
  // matters, as that is rolled back. The one write it may make, marking an
  // approval or a question already past its time as expired, can go: its waiting
  // hook marks it on its next poll, and deciding, answering and counts check expiresAt.
  answer(message: InboundMessage): Handled | false {
    const outlet = outletOf(message, this.deps);
    // The store compares the author with the owner's Discord ID; the App's verified requests count as the owner's.
    const owner = isOwnerMessage(message, this.deps.ownerUserId), author = owner ? this.deps.ownerUserId : message.authorId;
    if (this.rootBound(message) && owner && this.command(message, outlet)) return 'command';
    if (outlet === APP_OUTLET) return false;
    const decision = this.deps.store.decideApprovalByText(outlet, author, this.deps.ownerUserId, message.content,
      message.replyToId, this.deps.now());
    if (decision) {
      this.notice(`approval-text:${message.id}`, decision === 'approve' ? say().noticeApprovedByReply : say().noticeDeniedByReply, outlet);
      return 'approval';
    }
    const { store, ownerUserId, now } = this.deps;
    if (message.replyToId) {
      if (store.answerQuestionByReply(message.replyToId, outlet, author, ownerUserId, message.content, now())) return 'question';
      // Quoting heya's line about tasks binds the words to them: they go to the
      // task when it is one still open, else they are a new message (toTask).
      const quoted = this.rootBound(message) ? store.quotedMessage(message.replyToId, outlet) : undefined;
      if (quoted?.tasks.length) return owner && this.toTask(message, quoted, outlet) ? 'task' : false;
      // Quoting a message (an approval that expired or was handled, say) binds the
      // decision word to it: it is a new message, never the answer to another
      // question (owner decision 2026-10-22; only unquoted typing answers directly).
      // So does quoting a question whose turn was interrupted: that is answering
      // it again, which is a new message.
      if (parseApprovalText(message.content) || store.endedQuestionMessage(message.replyToId)) return false;
    }
    if (!store.answerQuestionByText(outlet, author, ownerUserId, message.content, now())) return false;
    this.notice(`question-text:${message.id}`, say().noticeAnsweredByReply, outlet);
    return 'question';
  }
  // The main session takes what comes from an outlet only the owner reads.
  rootBound(message: InboundMessage): boolean {
    return isOwnerPrivate(outletOf(message, this.deps), this.deps);
  }
  // The owner quoting, on Discord, heya's one line about a task's report talks to
  // that task, as its page in the App does:
  // the words go into it with heya's whole reply to quote, and a notice says so.
  // A line about several tasks, or a task no longer open, stays for the main
  // session. No secret check as the App's: Discord's words come masked (redactValue).
  private toTask(message: InboundMessage, quoted: { tasks: number[]; text: string; reply?: string }, outlet: string): boolean {
    const { store, now } = this.deps;
    const task = quoted.tasks.length === 1 ? store.agentTask(quoted.tasks[0]!) : undefined;
    if (!task || !store.sendAgentTask(task.id, message.content, now(), { requestId: message.requestId, text: message.content,
      quoted: quoteLines({ by: 'heya', text: quoted.reply ?? quoted.text }, true) })) return false;
    this.notice(`task-reply:${message.id}`, say().noticeTaskReply(task.id, task.title), outlet);
    return true;
  }
  // A message for the main session, in one transaction (acceptMessage's, when
  // called from there). While the main session's turn in flight waits on the
  // owner, an approval or a question of its own pending, the message
  // interrupts that turn (docs/design.md「防误操作」): only a batch whose prompt
  // reached the agent, and never a handoff. Without a turn in flight it simply
  // queues; so does a scheduled job (admitScheduled). A quoted reply on Discord
  // brings what it quotes, which the main session could not see.
  admit(message: InboundMessage): void {
    const { store, now } = this.deps;
    const outlet = outletOf(message, this.deps);
    const quoted = message.replyToId && outlet !== APP_OUTLET ? store.quotedMessage(message.replyToId, outlet) : undefined;
    const request = { requestId: message.requestId, logical: 'main', destination: outlet,
      replyTo: message.id, content: message.content, inbound: { quote: message.quote, attachments: message.attachments, deviceId: message.authorId },
      ...(quoted ? { quoted: quoteLines(quoted) } : {}) };
    store.transaction(() => {
      // The owner writing again ends a pause after ■ (docs/design.md「 实现方案」).
      store.releaseAgentQueue('main');
      const batch = store.newestInFlightAgentRequests('main');
      if (batch.length && batch.every(item => item.status === 'sent' && item.destination !== HANDOFF_OUTLET)
        && !store.agentRequest(request.requestId) && store.hasPendingAgentDecisions(now(), 'main'))
        store.interruptAgentTurn(request, batch[0].batchId!, now());
      else store.enqueueAgentRequest(request, now());
    });
  }
  // A scheduled job for the agent main session (submitSchedule's `core`). The
  // job's prompt gets the header of provenance.ts in place of submitSchedule's prefix.
  admitScheduled = async (message: InboundMessage, quiet = false): Promise<void> => {
    const job = message.requestId.slice('cron:'.length, message.requestId.lastIndexOf(':')), prefix = `${SCHEDULE_TAG}${job}] `;
    const prompt = message.content.startsWith(prefix) ? message.content.slice(prefix.length) : message.content;
    this.deps.store.enqueueAgentRequest({ requestId: message.requestId, logical: 'main',
      destination: this.deps.store.destination(message.requestId) ?? this.defaultDestination('main'),
      replyTo: message.id, content: stamp({ kind: 'schedule', job }, prompt), provenance: { kind: 'schedule', job }, quiet }, this.deps.now());
    this.poke();
  };
  // heya's own commands; everything else, including Claude's slash commands,
  // goes into the session unchanged. Commands needing herdr run in dispatch.
  private readonly actions: (() => Promise<void>)[] = [];
  private command(message: InboundMessage, outlet: string): boolean {
    const match = COMMAND.exec(message.content.trim());
    if (!match) return false;
    const name = (match[1] ?? match[2] ?? match[4]).toLowerCase(), argument = match[5];
    const { store, now } = this.deps;
    const reply = (content: string) => this.notice(`command:${message.id}`, content, outlet);
    const session = store.currentAgentSession('main');
    if (name === 'status') { reply(this.status()); return true; }
    if (name === 'tasks') {
      // Schedules still to come, plus those delivered or missed in the last 24 hours (like closed tasks).
      const schedules = store.agentSchedules().filter(row => (row.missedAt ?? row.doneAt) === null || (row.missedAt ?? row.doneAt)! >= now() - DAY);
      reply(taskList(store.agentTasksSince(now() - DAY), this.time)
        + (schedules.length ? '\n\n' + scheduleList(schedules, this.deps.timezone ?? defaultTimezone(), now(), store.agentScheduleRuns()) : ''));
      return true;
    }
    if (name === 'stop') {
      const id = match[3] === undefined ? undefined : Number(match[3]);
      this.actions.push(() => id === undefined ? this.stopTurn('main', reply, true) : this.stopTask(id, reply));
      return true;
    }
    if (name === 'seat') {
      reply(chatSeatCommand(store, this.deps.seats, this.deps.seat, session, argument, this.deps.disabledSeats?.() ?? new Set(), FALLBACK_BUSY())); return true;
    }
    if (!session) { reply(say().noticeNoSession); return true; }
    if (name === 'new') {
      if (session.pendingAction !== 'fallback') store.setAgentSessionOptions(session.id, { pendingAction: 'new' });
      reply(session.pendingAction === 'fallback' ? FALLBACK_BUSY() : say().noticeNewPending);
      return true;
    }
    const seat = this.currentSeat(session);
    if (argument && session.pendingSeat) { reply(say().noticeSeatSwitching(session.pendingSeat)); return true; }
    if (argument && (name === 'model' && seat?.endpoint || name === 'effort' && session.kind === 'native-api')) { reply(say().noticeConfiguredModel); return true; }
    const current = name === 'model' ? session.model ?? (seat ? seat.model : this.deps.model) : session.effort ?? (seat ? seat.effort : this.deps.effort);
    if (!argument) { reply(say().noticeOptionCurrent(name, current, session.kind, EFFORTS.join('|'))); return true; }
    if (name === 'model' && !MODEL_NAME.test(argument)) { reply(say().noticeInvalidModel); return true; }
    if (name === 'effort' && !EFFORTS.includes(argument.toLowerCase())) { reply(say().noticeEffortChoices(EFFORTS.join('、'))); return true; }
    const value = name === 'effort' ? argument.toLowerCase() : argument;
    store.setAgentSessionOptions(session.id, { [name]: value, ...(session.pendingAction === 'new' ? {} : { pendingAction: 'restart' as const }) });
    reply(say().noticeOptionChanged(name === 'model', value));
    return true;
  }
  private time = (ms: number | null) => ms === null ? '—'
    : new Date(ms).toLocaleString(lang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  private currentSeat(session: AgentSession | undefined) {
    const name = session?.seat ?? this.deps.seat;
    return session && !isTaskLogical(session.logical) && name ? this.deps.seats?.[name] : undefined;
  }
  private async finishLocalRotation(session: AgentSession): Promise<void> {
    const seat = this.currentSeat(session);
    if (seat?.endpoint && session.pendingSeat && session.pendingSeat !== (session.seat ?? this.deps.seat)) {
      await this.deps.sessions.ensure('main');
      // SessionManager.end releases the old endpoint only after its last user ends.
    }
  }
  private rotateConfig(session: AgentSession | undefined): RotateConfig {
    const rotate = this.deps.rotate ?? DEFAULT_ROTATE;
    const windowTokens = this.currentSeat(session)?.contextWindow;
    return windowTokens === undefined ? rotate : { ...rotate, windowTokens };
  }

  statusData(): StatusData { return routerStatusData(this.deps, this.time); }

  private status(): string { return routerStatusText(this.deps, this.time); }

  // Esc to a session's agent: false when herdr cannot send it.
  private async pressEsc(session: AgentSession): Promise<boolean> {
    if (!this.deps.herdr.sendKeys) return false;
    try { await this.deps.herdr.sendKeys(session.agentName, ['esc']); return true; }
    catch { return false; }
  }

  // /stop, and ■ in the App: interrupt the running turn, void what waits for
  // the owner, end the batch. It also ends an interrupt under way: the batch
  // ends uncertain. With `hold` the queue then waits for the owner (Send now,
  // or the owner writing again); a task goes back to idle, its session kept.
  // The main session tells the outlet; a task's ■ shows in the App only.
  private async stopTurn(logical: string, reply: (content: string) => void, hold: boolean): Promise<void> {
    const { store, now } = this.deps;
    const session = store.currentAgentSession(logical);
    const batch = store.newestInFlightAgentRequests(logical); // The turn actually running.
    if (this.deps.native?.owns(session)) await this.deps.native.stop(logical);
    // Esc first: voiding a wait first would let the hook deny and the agent carry on.
    if (batch.length && session && !this.deps.native?.owns(session) && this.deps.herdr.sendKeys && !await this.pressEsc(session)) {
      this.event('stop', batch, 'failed', logical);
      reply(say().noticeStopFailed);
      return;
    }
    const voided = store.voidAgentApprovals(logical) + store.voidAgentQuestions(logical);
    const task = isTaskLogical(logical) ? Number(logical.slice('task:'.length)) : undefined;
    if (batch.length) {
      const source = `agent-notice:stopped-by-owner:${batch[0].batchId}`;
      store.markAgentRequestsUncertain(batch.map(request => request.requestId), source, task !== undefined ? undefined
        : { to: this.outletOf(batch), content: say().noticeStopped, replyTo: source, chunk: 0, chunks: 1 }, now(), 'stopped');
      this.event('stop', batch, 'stopped', logical);
    } else reply((hold && stoppedContinuationNotice(this.deps, logical)) || (voided ? say().noticeCancelledPending : say().noticeNothingRunning));
    if (!hold) return;
    store.holdAgentQueue(logical, now());
    if (task !== undefined && store.agentTask(task)?.status === 'running') store.setAgentTaskStatus(task, 'idle', now());
  }
  // /stop <n>: end a task for good and tell the main session.
  private async stopTask(id: number, reply: (content: string) => void): Promise<void> {
    const { store, herdr, now } = this.deps, task = store.agentTask(id);
    if (!task || task.status === 'closed' || task.status === 'stopped') { reply(say().noticeTaskNotRunning(id)); return; }
    if (isPeerMachine(task.machine) && this.deps.away) { this.deps.away.action(task, 'stop'); reply(say().noticeTaskStopped(id)); return; } // On another computer: stopped there, as Heya's Stop does.
    const logical = taskLogical(id), session = store.currentAgentSession(logical), batch = store.newestInFlightAgentRequests(logical);
    // Report and mark stopping together before any await; subsequent follow-ups are refused.
    store.transaction(() => {
      flushTaskTopics(store, id, now());
      store.reportAgentTask(`task-stopped:${id}`, batch.map(request => request.requestId), id, taskReportText(task, 'stopped', ''), 'uncertain', now(), 'stopped', undefined, 'stopped');
      store.setAgentTaskStatus(id, 'stopping', now());
    });
    if (batch.length && session && herdr.sendKeys) {
      try { await herdr.sendKeys(session.agentName, ['esc']); } catch { this.event('stop', batch, 'keys-failed', logical); }
    }
    await this.closeTask(store.agentTask(id)!, 'stopped');
    reply(store.agentTask(id)!.status === 'stopped' ? say().noticeTaskStopped(id) : say().noticeTaskStopping(id));
  }

  // App actions run on the same queue as /stop, never beside a dispatch.
  // Nothing of the task runs here: no session, or one put to sleep after its work ended (the only kind computers/move.ts moves).
  asleepHere(id: number): boolean { const s = memoSession(this.deps.store, taskLogical(id)); return !s || (s.lastTurnAt !== null && this.asleep.get(s.id) === s.lastTurnAt); }
  taskAction(id: number, action: 'stop' | 'close' | 'interrupt' | 'reopen' | 'go' | 'warm', cascade = true, closeBlock?: () => string | undefined): Promise<{ status: string; error?: 'task-state'; resumed?: boolean; note?: string; waking?: boolean } | undefined> {
    if (action === 'close') return this.queued(() => { const note = closeBlock?.(); return note ? Promise.resolve({ status: 'idle', error: 'task-state' as const, note }) : ownerClose(this.deps, id, task => this.closeTask(task, 'closed'), cascade); });
    const moved = this.deps.away && this.deps.store.agentTask(id);
    if (moved && isPeerMachine(moved.machine) && action !== 'warm' && action !== 'go') return Promise.resolve(this.deps.away!.action(moved, action));
    if (action === 'reopen') return this.reopen(id, true).then(appReopen);
    if (action === 'warm') return this.queued(() => { const safeguard = taskSafeguard(this.deps.store.db, id); return safeguard ? { status: 'idle', error: 'task-state', note: say().taskSafeguardUserBlocked(safeguard.cyber) } : warmTask(this.deps, id, this.warmed); });
    const task = this.deps.store.agentTask(id);
    if (!task) return Promise.resolve(undefined);
    // The owner lets a task waiting for its directory go ahead (dir-lock.ts).
    if (action === 'go') return Promise.resolve(this.deps.dirLock?.go(id) ? (this.poke(), { status: task.status }) : { error: 'task-state' as const, status: task.status });
    if (action !== 'interrupt' && (action === 'stop' ? ['stopping', 'stopped'] : ['closing', 'closed']).includes(task.status))
      return Promise.resolve({ status: task.status });
    if (!['running', 'idle'].includes(task.status)) return Promise.resolve({ error: 'task-state', status: task.status });
    return this.queued(async () => {
      const { store, now } = this.deps, task = store.agentTask(id);
      if (!task) return undefined;
      const states = action === 'stop' ? ['stopping', 'stopped'] : [];
      if (states.includes(task.status)) return { status: task.status };
      if (!['running', 'idle'].includes(task.status)) return { error: 'task-state' as const, status: task.status };
      if (action === 'interrupt') await this.stopTurn(taskLogical(id), () => {}, true);
      else if (action === 'stop') await this.stopTask(id, () => {});
      return { status: store.agentTask(id)!.status };
    });
  }
  taskUndo(id: number, request: string, revision: string, confirmed: boolean, mode: 'step' | 'turn' = 'turn') { return this.queued(() => undoTask(this.deps.store, this.deps.sessions, id, request, revision, confirmed, this.deps.now, mode)); }
  // `heya task reopen` and Heya's Reopen (reopen.ts), on the same queue.
  reopen(id: number, byOwner: boolean): Promise<ReopenResult> {
    return this.queued(() => reopenTask(this.deps.store, this.deps.home, id, this.deps.seats, this.deps.disabledSeats?.() ?? new Set(), this.deps.now(), byOwner, why => this.event('task', [], why ? `reopened:${why}` : 'reopened', taskLogical(id)), session => this.stuck.endSession(this.deps.sessions, session, this.deps.now(), at => this.pokeIn(at - this.deps.now()))));
  }
  queueNow(requestId: string, automatic = false): Promise<{ logical: string } | undefined> {
    return this.queued(() => queueTaskRequestNow(this.deps, requestId, automatic, this.sendNow,
      logical => this.stopTurn(logical, () => {}, false)));
  }
  // On the action queue, never beside a dispatch; resolves with what it returns.
  private queued<T>(run: () => T | Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => { this.actions.push(async () => { try { resolve(await run()); } catch (error) { reject(error); } }); this.poke(); });
  }
  private async closeTask(task: AgentTask, status: 'closed' | 'stopped'): Promise<void> {
    const { store, now } = this.deps, logical = taskLogical(task.id);
    store.voidAgentApprovals(logical); store.voidAgentQuestions(logical);
    const session = store.currentAgentSession(logical);
    if (session && !await this.stuck.endSession(this.deps.sessions, session, this.deps.now(), at => this.pokeIn(at - this.deps.now()))) return;
    store.abandonAgentRequests(logical, now()); store.releaseAgentQueue(logical, now());
    this.notReadySince.delete(logical); this.machineDownSince.delete(logical);
    this.busy.delete(logical); this.busyNoticed.delete(logical); this.deps.dirLock?.idle(task.id);
    store.setAgentTaskStatus(task.id, status, now()); void this.deps.worktrees?.sweep(); // Its own worktree goes when clean and merged.
    this.event('task', [], status, logical);
  }

  private outletOf(batch: AgentRequest[]): string {
    const destination = batch.at(-1)?.destination;
    return destination === undefined || destination === HANDOFF_OUTLET ? this.defaultDestination(batch[0]?.logical ?? 'main') : destination;
  }

  private async maintain(): Promise<boolean> {
    const { store, sessions, now } = this.deps;
    const session = store.currentAgentSession('main');
    if (!session) return true;
    // Claude logged out or out of quota: it cannot write a handoff, so the new
    // session on the fallback seat gets what the transcript shows.
    if (session.pendingAction === 'fallback' && sessions.end) {
      const summary = fallbackHandoff(store.historySession(session.id) ?? session, maskLocked(store.openAgentTasks(), lockedTaskIds(store.db)), this.deps.timezone ?? defaultTimezone());
      if (summary) store.writeAgentHandoff('main', session.id, summary, now());
      await sessions.end(session);
      store.recordRotation(session.id, 'fallback', now());
      this.deps.archiveTranscripts?.();
      this.event('rotate', [], 'fallback');
      return true;
    }
    const handoff = store.agentRequest(handoffRequestId(session.id));
    if (handoff && (handoff.status === 'answered' || handoff.status === 'uncertain')) {
      if (!sessions.end) return false;
      // No summary came back: hand over what the transcript shows, marked as such.
      const fallback = handoff.status === 'uncertain'
        ? fallbackHandoff(store.historySession(session.id) ?? session, maskLocked(store.openAgentTasks(), lockedTaskIds(store.db)), this.deps.timezone ?? defaultTimezone()) : undefined;
      if (fallback) store.writeAgentHandoff('main', session.id, fallback, now());
      await sessions.end(session);
      store.recordRotation(session.id, handoff.replyTo, now());
      this.deps.archiveTranscripts?.();
      await this.finishLocalRotation(session);
      this.deps.sessionState?.({ state: 'ready' });
      const message = handoff.status === 'answered' ? ROTATED[handoff.replyTo]
        : fallback ? say().noticeFallbackHandoff : say().noticeNoHandoff;
      if (message) this.notice(`rotated:${session.id}`, message);
      this.event('rotate', [], handoff.replyTo);
      return true;
    }
    if (handoff) return true;
    if (store.hasPendingAgentDecisions(now(), 'main')) return true;
    const reason = rotationReason(session, this.rotateConfig(session), now(), this.deps.dateOf ?? (ms => new Date(ms).toDateString()));
    if (reason && (reason === 'new' || store.dispatchableAgentRequests('main').length)) {
      if (!sessions.end) return true;
      const target = session.pendingSeat ? this.deps.seats?.[session.pendingSeat] : undefined;
      if (target?.endpoint && this.deps.endpoints) {
        const result = await this.deps.endpoints.prepare(target);
        if (!result.ok) {
          store.dropAgentPendingSeat(session.id, session.pendingSeat!);
          this.notice(`seat-failed:${session.id}:${now()}`, say().noticeSeatFailed(result.reason, this.currentSeat(session)?.label ?? session.seat ?? this.deps.seat));
          return false;
        }
      }
      store.beginAppRotation(session.id, reason);
      this.deps.sessionState?.({ state: 'rotating', reason });
      // A session that never talked has nothing to hand off.
      if (session.sessionId === null) {
        await sessions.end(session);
        store.recordRotation(session.id, reason, now());
        await this.finishLocalRotation(session);
        this.deps.sessionState?.({ state: 'ready' });
        if (ROTATED[reason]) this.notice(`rotated:${session.id}`, say().noticeNewSession);
        return true;
      }
      store.enqueueAgentRequest({ requestId: handoffRequestId(session.id), logical: 'main', destination: HANDOFF_OUTLET,
        replyTo: reason, content: HANDOFF_PROMPT, provenance: { kind: 'handoff' } }, now());
      return true;
    }
    return restartMainLaunch(this.deps, session, this.stuck, {
      ingest: this.ingest, notice: this.notice, wake: at => this.pokeIn(at - now()),
      event: result => this.event('restart', [], result),
    });
  }

  // T4b wires the manager callback as (kind, content) =>
  // router.notice(`${kind}:${now()}`, content), after constructing both objects.
  notice = (key: string, content: string, destination?: string, task?: number): void => {
    const source = `agent-notice:${key}`;
    this.deps.store.enqueue(source, { to: destination ?? this.defaultDestination('main'),
      content, replyTo: source, chunk: 0, chunks: 1 }, task ? { task, actions: ['open-task'] } : undefined);
  };

  ingest = (): void => {
    ingestSpool(this.deps.home, this.deps.store, {
      windows: this.deps.windows, now: this.deps.now, log: this.deps.log, defaultDestination: this.defaultDestination, claude: this.claude, deliveryRecovered: this.deps.deliveryRecovered,
    });
  };

  // How a session on the owner's Claude account (not a local model's or a relay's seat) fares: ingest calls these.
  private get claude(): ClaudeDeps { return claudeDeps(this.deps); }
  private probing = false;
  private probedAt = -Infinity;
  private probedStamp: number | undefined;
  private tokenCheckedAt = -Infinity;
  // Tasks switched back from the fallback seat, whose next session is told why.
  private restored = new Set<number>();

  // While Claude is out of order, a short call now and then says whether it is back;
  // a new token (heya claude-token set) is tried at once.
  checkClaude(force = false): void {
    const { store, now } = this.deps;
    const alert = store.claudeAlert(), stamp = this.deps.tokenStamp?.();
    // The token as it was when Claude stopped: a newer one is tried at once.
    if (!alert) this.probedStamp = stamp;
    if (!alert || !this.deps.claudeProbe || this.probing) return;
    if (force ? now() - this.probedAt < 10_000 : now() - Math.max(this.probedAt, alert.updatedAt) < CLAUDE_PROBE_MS && stamp === this.probedStamp) return;
    this.probing = true;
    this.probedAt = now();
    this.probedStamp = stamp;
    void this.deps.claudeProbe().then(result => {
      if (this.closed) return;
      if (result === 'ok') { store.clearClaudeAlert(); this.event('claude', [], 'back'); }
      else if (result !== 'unknown') store.setClaudeAlert(result, alert.detail, now());
      this.event('claude', [], `probe:${result}`);
    }).catch(() => { this.event('claude', [], 'probe-failed'); })
      .finally(() => { this.probing = false; this.poke(); });
  }

  // Claude is back: what moved to the fallback seat goes back, each before its next turn.
  private restoreClaude(): void {
    const { store } = this.deps;
    if (store.claudeAlert()) return;
    for (const logical of store.agentFallbacks()) {
      const original = store.agentFallback(logical)!.original;
      // The backup it went to; a record from before  ④c1 went to the one configured seat, now main's first backup.
      const fallbackSeat = typeof original.to === 'string' ? original.to : this.deps.mainBackups?.()[0];
      const session = store.currentAgentSession(logical);
      if (isTaskLogical(logical)) {
        const task = store.agentTask(taskIdOf(logical));
        // Moved by the owner meanwhile: the owner's seat stays.
        if (task && (task.status === 'running' || task.status === 'idle') && task.seat === fallbackSeat) {
          const kind = original.kind === 'codex' || original.kind === 'agy' ? original.kind : 'claude';
          store.setAgentTaskOptions(task.id, { seat: typeof original.seat === 'string' ? original.seat : null, kind,
            model: typeof original.model === 'string' ? original.model : null, effort: typeof original.effort === 'string' ? original.effort : null });
          // Not started on the fallback seat yet: its Claude session stays, restarted for
          // the token it now reads (a logged-out process stays so).
          if (session) store.setAgentSessionOptions(session.id, { pendingAction: session.kind === kind ? 'restart' : 'new' });
          if (session && session.kind !== kind) this.restored.add(task.id);
        }
      } else {
        const seat = typeof original.seat === 'string' ? original.seat : this.deps.seat;
        if (session?.pendingAction === 'fallback') store.setAgentSessionOptions(session.id, { pendingSeat: null, pendingAction: 'restart' });
        // The fallback seat writes its handoff, and the next session is the Claude one again;
        // not when the owner moved it elsewhere meanwhile (/seat).
        else if (session && seat && session.seat === fallbackSeat && (session.pendingSeat === null || session.pendingSeat === fallbackSeat))
          store.setAgentSessionOptions(session.id, { pendingSeat: seat, pendingAction: 'new' });
        // Ended before the fallback session started (a restart in between): the next one
        // takes the ended row's pendingSeat, so that goes back.
        else if (!session && seat) {
          const latest = store.latestEndedAgentSession(logical), ended = latest && store.agentSession(latest.id);
          if (ended && ended.pendingSeat === fallbackSeat) store.setAgentSessionOptions(ended.id, { pendingSeat: seat });
        }
      }
      store.clearAgentFallback(logical);
      this.event('claude', [], 'restored', logical);
    }
  }

  // The long-lived token runs out after a year: the owner hears 14 days before, and on its last day.
  private checkToken(): void {
    const { now } = this.deps;
    if (now() - this.tokenCheckedAt < 3_600_000) return;
    this.tokenCheckedAt = now();
    const record = this.deps.tokenRecord?.();
    if (!record) return;
    const left = tokenDaysLeft(record, now());
    if (left <= TOKEN_WARN_DAYS) this.notice(`claude-token:${record.expires}${left <= 1 ? ':last' : ''}`, tokenNotice(record, left));
  }

  pump(): Promise<void> {
    if (this.pending) { this.requested = true; return this.pending; }
    this.requested = false;
    // Install the guard before ingest/ensure can call back into the router.
    this.pending = Promise.resolve().then(async () => {
      try {
        for (;;) {
          await this.dispatch();
          if (!this.requested) break;
          this.requested = false;
        }
      } finally { this.pending = undefined; }
    });
    return this.pending;
  }

  poke(): void {
    if (!this.closed) void this.pump().catch(() => { this.event('poke', [], 'failed'); });
  }

  // No more pokes of its own; the caller drains what runs.
  close(): void {
    this.closed = true;
    if (this.wake) clearTimeout(this.wake.timer); this.wake = undefined;
  }

  private pokeIn(ms: number): void {
    if (this.closed) return;
    const delay = Math.max(0, ms), at = performance.now() + delay;
    if (this.wake && this.wake.at <= at) return;
    if (this.wake) clearTimeout(this.wake.timer);
    const timer = setTimeout(() => { this.wake = undefined; this.poke(); }, delay);
    timer.unref();
    this.wake = { at, timer };
  }

  async drain(): Promise<void> {
    // The pending promise includes any passes requested before dispatch finishes.
    try { await this.pending; } catch { /* Dispatch failure must not prevent shutdown. */ }
  }

  async recover(): Promise<void> {
    this.ingest();
    await this.deps.native?.recover();
    await this.recoverLogical('main');
    for (const task of this.deps.store.openAgentTasks()) if (!isPeerMachine(task.machine)) await this.recoverLogical(taskLogical(task.id));
  }

  private async recoverLogical(logical: string): Promise<void> {
    const { store, herdr, now } = this.deps;
    if (this.deps.native?.owns(store.currentAgentSession(logical))) return;
    // Store enforces at most one in-flight batch per logical session.
    const batch = store.inFlightAgentRequests(logical);
    const sending = batch.filter(request => request.status === 'sending');
    if (sending.length) await recoverStart({ store, sending, session: store.currentAgentSession(logical), now,
      over: () => now() - startPromptSince(store, sending) >= TASK_START_LIMIT_MS,
      requeue: certain => requeueCarried(this.carry(), sending, certain),
      uncertain: () => this.uncertain(sending, 'uncertain',
        `刚才重启时，这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：${this.preview(sending)}`, this.outletOf(batch)) });
    const sent = batch.filter(request => request.status === 'sent');
    if (!sent.length) return;
    const session = store.currentAgentSession(logical);
    // Lookup failures propagate: inability to check is not evidence of absence.
    // An interrupt under way goes on from what the store kept of it.
    if (session && await herdr.getAgent(session.agentName) !== undefined) return;
    if (this.reconcile(sent, 0)) return;
    // The owner's new message already ended this turn; the agent is gone too.
    if (store.agentInterrupt(sent[0].batchId!)) { this.interrupted(sent, 'gone'); return; }
    this.uncertain(sent, 'interrupted', 'heya 上一轮被中断，结果未知，没有自动重做', this.outletOf(batch));
  }

  private async dispatch(): Promise<void> {
    this.ingest(); if (this.deps.locked?.()) return;
    try { this.restoreClaude(); this.checkClaude(); this.checkToken(); settleTakeover(this.deps, session => this.claude.fallback(session)); settleTaskStops(taskStopDeps(this.deps)); } catch { this.event('claude', [], 'check-failed'); }
    for (let action = this.actions.shift(); action; action = this.actions.shift()) {
      try { await action(); } catch { this.event('command', [], 'failed'); }
    }
    // The main session's failure still fails this pass, but only after the tasks had theirs.
    let failure: { error: unknown } | undefined;
    try { await this.dispatchMain(); } catch (error) { failure = { error }; }
    for (const { id } of memoOpenTasks(this.deps.store)) {
      try { await this.dispatchTask(id); } catch { this.event('task', [], 'failed', taskLogical(id)); }
    }
    try { syncDeliverFlags(this.deps.home, deliverWanted(this.deps.store)); } catch { this.event('deliver', [], 'flags-failed'); }
    if (failure) throw failure.error;
  }

  private async dispatchMain(): Promise<void> {
    const { store } = this.deps;
    const inFlight = store.newestInFlightAgentRequests('main');
    if (inFlight.length) {
      const interrupt = store.agentInterrupt(inFlight[0].batchId!);
      // Once an interrupted turn is seen to end, its new message goes out in this same pass.
      if (!interrupt) { await this.watch(inFlight); return; }
      if (!await this.interrupting('main', inFlight, interrupt)) return;
    }
    this.sentCheck.delete('main'); if (takeoverHolds(store) || this.deps.launchReloadPending?.()) return;
    const kept = await this.stuck.maintain(store.currentAgentSession('main'), this.deps.now(), () => this.maintain());
    if (kept !== true) { if (typeof kept === 'number') this.pokeIn(kept - this.deps.now()); return; }
    let batch = store.dispatchableAgentRequests('main');
    // The handoff prompt goes alone, ahead of the owner's queued messages.
    const handoff = batch.find(request => request.destination === HANDOFF_OUTLET);
    if (handoff) batch = [handoff];
    // Task reports go in batches of their own, never mixed with the owner's words.
    // A batch holds one outlet only (docs/design.md「按出口拆批」): the turn's
    // questions, approvals and reply go to that outlet, so the next outlet's
    // messages wait for a turn of their own.
    const report = (request: AgentRequest) => request.requestId.startsWith('task-report:');
    const first = batch[0];
    if (first) batch = batch.slice(0, (i => i < 0 ? batch.length : i)(batch.findIndex(request =>
      report(request) !== report(first) || request.destination !== first.destination)));
    await this.send('main', batch);
  }

  private async dispatchTask(id: number): Promise<void> {
    const { store, sessions, now } = this.deps;
    const task = memoTask(store, id), logical = taskLogical(id);
    if (!task) { this.loadWaitSince.delete(logical); this.exits.clear(logical); return; }
    if (task.machine || !['running', 'idle'].includes(task.status)) this.loadWaitSince.delete(logical);
    if (isPeerMachine(task.machine)) {
      if (task.status === 'closing' || task.status === 'stopping') { this.deps.away?.action(task, task.status === 'closing' ? 'close' : 'stop'); return; } // `heya task close` here: said there as Heya's Close is, or it stayed closing
      if (taskSafeguard(store.db, id)) return; if (task.status === 'idle' && this.deps.away) this.deps.halfway?.(task); /* asked, then forwarded */ if (!this.deps.native || this.deps.native.allow(logical)) this.deps.away?.forward(task); return;
    }
    if (task.status === 'closing' || task.status === 'stopping') { await this.closeTask(task, task.status === 'closing' ? 'closed' : 'stopped'); return; }
    if (task.status !== 'running' && task.status !== 'idle') return;
    const blocked = store.currentAgentSession(logical);
    if (blocked?.pendingAction === 'restart' || taskStopHolds(store, id)) this.loadWaitSince.delete(logical);
    if (taskSafeguard(store.db, id) || blocked && invalidatedSafeguardedSession(store, blocked.id)) {
      if (blocked) await this.stuck.endSession(sessions, blocked, now(), at => this.pokeIn(at - now()));
      return;
    }
    const inFlight = memoInFlight(store, logical);
    const interrupt = inFlight.length ? store.agentInterrupt(inFlight[0].batchId!) : undefined; // The owner's words to a turn on its card.
    if (inFlight.length && !(interrupt ? await this.interrupting(logical, inFlight, interrupt) : void await this.watch(inFlight))) return;
    this.sentCheck.delete(logical);
    if (task.status === 'idle' && releaseOverdueTaskQueue(store, id, now())) this.sendNow.add(logical);
    const queued = memoDispatchable(store, logical);
    if (!queued.length) { this.loadWaitSince.delete(logical); this.sendNow.delete(logical); this.notReadySince.delete(logical); this.busy.delete(logical); this.popups.release(logical); this.busyNoticed.delete(logical); this.exits.clear(logical); this.deps.dirLock?.idle(id); }
    if (queued.length) {
      if (this.exits.waiting(logical, now())) return; // a start that exited at once waits out its backoff
      // Another task's turn changes this work tree (dir-lock.ts): wait, the start clock not running; no event says when an aiw dispatch ends, so look again soon.
      if (this.deps.dirLock?.wait(task)) { this.loadWaitSince.delete(logical); this.notReadySince.delete(logical); this.pokeIn(DIR_RECHECK_MS); return; }
      // The start clock runs only while the session cannot start: none yet, still starting, or on a popup at its start.
      // One that is up but busy, background agents still at work after its turn, is waited for however long: giving up there restarted it, and the agents died with it. So is one up but stopped on a popup.
      if (this.busy.has(logical) || this.popups.holds(logical) || taskStopHolds(store, taskIdOf(logical)) || seatPaused(store, nextSeatOf(store, logical, this.deps.seat), this.deps.seats, this.deps.disabledSeats?.())) this.notReadySince.delete(logical); // a paused seat before the limit is judged
      const since = this.notReadySince.get(logical) ?? now();
      this.notReadySince.set(logical, since);
      let session = store.currentAgentSession(logical);
      // A restart a give-up could not do, its Mac away, comes before a switch, a restart or a send; until done only the start clock runs (owed-restart.ts).
      const owed = session ? await this.owed.settle(store, sessions, session, now()) : 'none'; if (owed === 'restarted') { this.event('restart', queued, 'owed'); return; }
      // A seat or directory change waits for the old session's work to finish, then starts with the rebrief. Background agents would die with the old session.
      let deferred: string | undefined;
      if (owed === 'none' && session && (session.pendingAction === 'new' || !task.machine && session.cwd !== task.cwd) && sessions.end) {
        const delay = this.sendNow.has(logical) ? 0 : this.popups.permissionSwitchDelay(store, session, now());
        if (delay) { this.pokeIn(delay); return; }
        const old = session, ended = await this.stuck.end(old, now(), async () => {
          const agent = old.workspaceId === null || store.agentFallback(logical) ? undefined : await this.deps.herdr.getAgent(old.agentName);
          if (agent && await oldSessionWorks(this.deps, old, agent, () => sessionStillRunning(old, agent, now(), this.deps.processes))) return false; // See the quota menu handling. Claude without a login or quota can wait forever at its prompt with no work to lose.
          await sessions.end!(old); return true; });
        // The look and the end are tried every 30 s. Neither failure may hold off the start limit.
        // Clear any previous busy observation so only this attempt can hold the clock.
        this.busy.delete(logical);
        // Send now: the owner chose to send to the old session now.
        // The switch waits for a turn with no background work left.
        if (ended === false) {
          if (!this.sendNow.has(logical)) { this.busy.add(logical); const retry = this.popups.permissionSwitchDelay(store, session, now(), true); if (retry) this.pokeIn(retry); return; }
          deferred = deferredSwitchNote(!task.machine && session.cwd !== task.cwd ? task.cwd : undefined); this.event('switch', queued, 'deferred');
        } else if (ended !== true) { if (now() - since < TASK_START_LIMIT_MS) this.pokeIn(Math.min(ended, since + TASK_START_LIMIT_MS) - now()); else await this.giveUp(task, queued, SWITCH_STUCK, false); return; }
        else { this.event('switch', queued, 'new'); session = undefined; }
      }
      let missing = false; // A task without a session needs its directory to start. On another Mac, that Mac's hc checks the directory and refuses to start if it is missing.
      if (!session && !task.machine) try { missing = !statSync(task.cwd).isDirectory(); } catch { missing = true; }
      // Restart before the next turn when ingest asked for it (a lost login), or
      // the owner switched the task's model.
      if (owed === 'none' && !deferred && session?.pendingAction === 'restart' && sessions.restart) {
        const tried = await this.stuck.restart(store, sessions, session, now());
        if (typeof tried === 'number') { this.pokeIn(tried - now()); return; }
        if (tried === 'dropped') this.notice(`restart-failed:${session.id}`, say().noticeTaskRestartDropped(id, RESTART_DROPPED()));
        this.event('restart', queued, tried);
        if (tried === 'restarted') return;
      }
      // Only a send that can start a local process waits; owed/pending restarts retain their own clocks.
      const load = !missing && owed === 'none' && session?.pendingAction !== 'restart' && !task.machine && !this.deps.native?.handles(logical)
        && this.deps.loadGate && (!session || session.workspaceId === null || this.asleep.has(session.id) && !await this.deps.herdr.getAgent(session.agentName)) && this.deps.loadGate.overloaded();
      if (load && load.overloaded) {
        const began = this.loadWaitSince.get(logical);
        if (began === undefined) { this.loadWaitSince.set(logical, now()); this.event('task', queued, 'load-wait', logical); }
        if (began === undefined || now() - began < 15 * 60_000) { this.notReadySince.delete(logical); this.pokeIn(60_000); return; }
        this.event('task', queued, 'load-wait-expired', logical);
      }
      this.loadWaitSince.delete(logical);
      const over = now() - since >= TASK_START_LIMIT_MS;
      if (missing || over && task.machine && !await this.starts.there(this.deps.herdr, task, session, now())) {
        await this.giveUp(task, queued, missing ? '任务的工作目录不在了，任务会话没法启动。' : `任务会话 10 分钟都没能在 ${task.machine} 上启动（${task.machine} 可能停电、断网或关机），这几条没有送到；任务还开着，再发一条会重新启动会话。`, missing);
        return;
      }
      if (owed !== 'none' && !over) { this.pokeIn(owed - now()); return; }
      else if (owed === 'none') { if (await this.send(logical, queued, deferred) === 'gave-up') return; }
      if (store.inFlightAgentRequests(logical).length) { this.sendNow.delete(logical); this.notReadySince.delete(logical); }
      else if (this.busy.has(logical) && busyNotice(store, this.busyNoticed, task, queued, now(), TASK_START_LIMIT_MS)) this.event('task', queued, 'busy-noticed', logical);
      // Not in, here or on a Mac that answers: told at the limit, the queue kept; its session restarted only by what its row says in this pass, one start not up the whole limit (stuck-restart.ts StartWaits).
      else { const waited = await this.starts.look(this.deps, task, queued, store.currentAgentSession(logical), now(), over, owed === 'none'); if (waited) this.event('task', queued, waited, logical); }
      return;
    }
    this.notReadySince.delete(logical);
    await this.popups.check(this.deps, task, logical);
    if (task.status === 'idle') { this.deps.halfway?.(task); tellSettledParent(store, task, now()); await this.sleepIdle(logical); }
  }

  private async sleepIdle(logical: string): Promise<void> {
    const { store, sessions, now } = this.deps;
    const session = memoSession(store, logical);
    if (!session || session.workspaceId === null || session.lastTurnAt === null || !sessions.restart) return;
    if (this.warmed.holds(session.id, now()) || (this.asleep.get(session.id) === session.lastTurnAt && !this.warmed.lapsed(session.id, now())) || now() - session.lastTurnAt < TASK_SLEEP_MS) return;
    if (store.hasPendingAgentDecisions(now(), logical)) return;
    const awake = this.awake.get(session.id);
    if (awake?.turn === session.lastTurnAt && now() - awake.at < SLEEP_RECHECK_MS) return;
    const agent = await this.deps.herdr.getAgent(session.agentName);
    // No agent: the process is already gone, put to sleep before the daemon restarted
    // and the in-memory record of it lost. Nothing to close and no 'slept' to log
    // again, but it counts as parked, so a local model nobody runs still unloads.
    if (!agent) {
      this.awake.delete(session.id);
      this.asleep.set(session.id, session.lastTurnAt);
      try { await sessions.park?.(session); } catch { this.event('task', [], 'park-failed', logical); }
      return;
    }
    // Work left running after the turn would die with the process (: a
    // background loop waiting to check again later), and so would the agents that
    // keep it working: either keeps it awake, and so does not being able to tell.
    const running = agent.agent_status !== 'idle' && agent.agent_status !== 'done' ? agent.agent_status ?? 'unknown' : await sessionStillRunning(session, agent, now(), this.deps.processes);
    if (running) {
      if (awake?.turn !== session.lastTurnAt) this.event('task', [], `awake:${running}`, logical);
      this.awake.set(session.id, { at: now(), turn: session.lastTurnAt });
      return;
    }
    this.awake.delete(session.id); this.warmed.delete(session.id);
    this.asleep.set(session.id, session.lastTurnAt);
    try { await sessions.restart(session, { release: true }); this.event('task', [], 'slept', logical); }
    catch { this.event('task', [], 'sleep-failed', logical); }
  }

  // A Claude task can still look working at its input after a notification turn or while
  // background agents / commands run. A newer prompt takes away that evidence.
  private parked(logical: string): { state: 'ready'; session: AgentSession; agentName: string } | undefined {
    const session = isTaskLogical(logical) ? this.deps.store.currentAgentSession(logical) : undefined;
    if (!session || session.kind !== 'claude' || session.status !== 'active' || session.lastTurnAt === null
      || session.activePromptId || (session.taskNotificationEndedAt == null && session.promptAt !== null && session.promptAt >= session.lastTurnAt)) return undefined;
    if (session.taskNotificationEndedAt == null && !backgroundItems(session.background, this.deps.now())?.some(holdsSession)) return undefined;
    return { state: 'ready', session, agentName: session.agentName };
  }

  // A task that cannot start: tell the main session. Only a task whose directory is gone
  // is closed; a passing fault (login, load, a local model) must not end the task and
  // the owner's pending decisions with it, so its session is restarted on the next message.
  private async giveUp(task: AgentTask, queued: AgentRequest[], reason: string, close: boolean, startExit = false): Promise<void> {
    const { store, sessions, now } = this.deps;
    const session = close ? undefined : store.currentAgentSession(taskLogical(task.id));
    store.reportAgentTask(`task-failed:${task.id}:${queued[0].requestId}`, queued.map(request => request.requestId), task.id,
      taskReportText(task, 'error', reason + lostAgents(session, now()), queued), 'uncertain', now(), 'error', undefined, 'other', startExit);
    if (close) store.setAgentTaskStatus(task.id, 'closing', now());
    else {
      if (session && !await this.owed.giveUp(store, sessions, session, now())) this.event('task', queued, 'restart-failed', taskLogical(task.id));
    }
    this.notReadySince.delete(taskLogical(task.id));
    this.busy.delete(taskLogical(task.id)); this.popups.release(taskLogical(task.id)); this.deps.dirLock?.idle(task.id);
    this.event('task', queued, 'gave-up', taskLogical(task.id));
  }

  private async send(logical: string, batch: AgentRequest[], note?: string): Promise<'gave-up' | undefined> {
    const { store, sessions, herdr, now } = this.deps;
    if (!batch.length) return; if (this.deps.native && !this.deps.native.allow(logical)) { this.pokeIn(1000); return; }
    const continued = continueBatch(this.deps, logical, batch, ms => this.pokeIn(ms));
    if (!continued) return; batch = continued;
    const nextSeat = nextSeatOf(store, logical, this.deps.seat);
    if (isTaskLogical(logical) && taskStopHolds(store, taskIdOf(logical))) { this.notReadySince.delete(logical); return; } if (seatPaused(store, nextSeat, this.deps.seats, this.deps.disabledSeats?.())) { this.notReadySince.delete(logical); seatPausedNotice(store, logical, batch, nextSeat, now()); return; } // a stopped task or a paused seat waits, its start clock not running
    if (!await allowRouterOutbound(store, logical, batch, this.deps.seats, nextSeat, this.deps.disabledSeats?.() ?? new Set(), now(), () => sessions.ensure(logical))) { this.notReadySince.delete(logical); return; }
    const notReady = this.ensureNotReadyAt.get(logical), row = store.currentAgentSession(logical); // A start that has reported in since (SessionStart) goes at once.
    if (notReady && now() - notReady.at < 1000 && !(notReady.starting === row?.id && row?.status === 'active')) { this.pokeIn(notReady.at + 1000 - now()); return; }
    const compose = routerCompose(this.deps, logical, batch, note, nextSeat, (id, cause) => this.rebrief(id, cause));
    const carrier = startCarrier({ store, logical, now, compose, attachments: this.deps.attachments,
      event: (batch, result) => this.event('prompt', batch, result),
      refused: () => this.notReadySince.delete(logical), ingest: () => this.ingest() });
    let ready: AgentSessionResult;
    if (this.deps.native?.handles(logical)) ready = await this.deps.native.ensure(logical);
    else {
      try { ready = await sessions.ensure(logical, carrier.first); }
      // Only a start that certainly never ran it may take the batch back.
      catch (error) { if (!(error as { ran?: true } | null)?.ran) carrier.withdraw(); throw error; }
      // A dropped prompt or an at-once exit certainly did not submit (takeBack ingests first); a carried one has its rebrief behind it.
      if (carrier.carried() && (ready.firstDropped || ready.startFailed || ready.state === 'exited')) carrier.withdraw();
    }
    if (ready.state === 'busy') ready = this.parked(logical) ?? ready;
    if (ready.state === 'busy') this.busy.add(logical); else this.busy.delete(logical);
    if (isTaskLogical(logical)) this.popups.hold(store, logical, ready.state);
    if (ready.state === 'failed' && isTaskLogical(logical)) {
      const task = store.agentTask(taskIdOf(logical));
      if (task) { await this.giveUp(task, batch, '任务的本地模型准备失败，任务会话没法启动；任务还开着，再发一条会重试。', false); return 'gave-up'; }
      return;
    }
    // A task session whose agent exited at once: back off, or give this batch up.
    if (ready.state === 'exited' && isTaskLogical(logical)) {
      const task = store.agentTask(taskIdOf(logical));
      if (!task) return undefined;
      return await startExitPass({ store, exits: this.exits, logical, exitCode: ready.exitCode, now: now(),
        giveUp: async (content, startExit) => { await this.giveUp(task, batch, content, false, startExit === true); }, event: result => this.event('task', batch, result, logical), pokeIn: ms => this.pokeIn(ms) });
    }
    this.exits.clear(logical);
    if (ready.state !== 'ready') { const starting = store.currentAgentSession(logical); this.ensureNotReadyAt.set(logical, { at: now(), ...(starting?.status === 'starting' ? { starting: starting.id } : {}) }); this.pokeIn(1000); return; }
    this.ensureNotReadyAt.delete(logical);
    if (carrier.carried()) return;
    const composed = compose(ready.session);
    if (!composed.ok) { if (composed.why === 'refused') this.notReadySince.delete(logical); return; }
    await deliverComposed({ store, logical, now, herdr, log: this.deps.log, attachments: this.deps.attachments,
      event: (batch, result) => this.event('prompt', batch, result),
      uncertain: (batch, content) => this.uncertain(batch, 'uncertain', content), preview: batch => this.preview(batch),
      clearRebrief: id => clearRebrief(store, id), pokeIn: ms => this.pokeIn(ms),
      ...(this.deps.native ? { native: (session, batch, prompt) => this.deps.native!.send(session, batch, prompt) } : {}) },
    ready.session, ready.agentName, composed.composed, this.deps.windows);
  }

  private rebrief(id: number, cause?: string): string | undefined {
    return routerRebrief(this.deps, id, !this.deps.store.agentFallback(taskLogical(id)) && this.restored.delete(id), cause);
  }

  // What putting a carried batch back needs: its terminal, the hooks, the log.
  private carry(): CarryDeps {
    return { store: this.deps.store, herdr: this.deps.herdr, ingest: this.ingest, now: this.deps.now, event: (batch, result) => this.event('prompt', batch, result) };
  }

  private async watch(batch: AgentRequest[]): Promise<void> {
    if (this.deps.native?.owns(this.deps.store.currentAgentSession(batch[0].logical))) {
      await this.deps.native.watch(batch[0].logical); this.pokeIn(1000); return;
    }
    const { store, herdr, now } = this.deps;
    const logical = batch[0].logical;
    if (batch.every(request => request.status === 'sending')) {
      const session = store.currentAgentSession(logical);
      await watchSendingBatch({ store, logical, batch, session, now, state: startPromptState(store, batch, session),
        ensure: () => this.deps.sessions.ensure(logical), requeue: certain => requeueCarried(this.carry(), batch, certain),
        notice: text => this.notice(`start-expired:${session?.id}:${session?.startGen}`, text),
        enter: () => supplementPromptEnter({ store, herdr, now, log: this.deps.log, windows: this.deps.windows, event: (batch, result) => this.event('prompt', batch, result) }, batch),
        uncertain: () => this.uncertain(batch, 'uncertain', `这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：${this.preview(batch)}`),
        // This start's own clock, never the shared map an earlier start left.
        over: () => now() - startPromptSince(store, batch) >= TASK_START_LIMIT_MS,
        look: async over => {
          const task = isTaskLogical(logical) ? store.agentTask(taskIdOf(logical)) : undefined;
          const waited = task ? await this.starts.look(this.deps, task, batch, session!, now(), over, true) : undefined;
          if (waited) this.event('task', batch, waited, logical);
          return waited;
        } });
      return;
    }
    if (!batch.every(request => request.status === 'sent')) return;
    // A Stop handed this batch over in its additionalContext: a later hook of the agent's
    // main thread confirms it went on. Until HAND_OVER_MS pass nothing is judged; then an idle
    // agent did not take them up, and they go back to the queue for the terminal.
    const handedAt = isTaskLogical(logical) ? store.unconfirmedStopDelivery(batch[0].batchId!) : undefined;
    if (handedAt !== undefined && now() - handedAt < HAND_OVER_MS) { this.pokeIn(handedAt + HAND_OVER_MS - now()); return; }
    const check = this.sentCheck.get(logical);
    if (check?.batchId === batch[0].batchId && now() - check.at < 30_000) return;
    this.sentCheck.set(logical, { batchId: batch[0].batchId, at: now() });
    const session = store.currentAgentSession(logical);
    if (session && batch.every(request => request.sessionRow === session.id)) {
      let agent;
      try { agent = await herdr.getAgent(session.agentName); }
      catch (error) { this.event('watch', batch, 'failed'); await this.machineDown(logical, batch, error); return; }
      this.machineDownSince.delete(logical);
      // An idle agent with nothing waiting on the owner may have lost its Stop,
      // or been interrupted with Esc in the terminal (no hook fires for that).
      if (agent !== undefined) {
        // A popup of Claude's own mid-turn (no hook sees it) stops the turn silently;
        // one that waits on the owner's card or question is not one.
        if (agent.agent_status !== 'blocked') this.deps.sessions.unblocked?.(session.id);
        else if (!store.hasPendingAgentDecisions(now(), logical)) {
          try { await this.deps.sessions.handleBlocked?.(session); }
          catch { this.event('watch', batch, 'blocked-notice-failed'); }
        }
        if ((agent.agent_status === 'idle' || agent.agent_status === 'done') && !store.hasPendingAgentDecisions(now(), logical)) {
          if (handedAt !== undefined) {
            store.revertHookDelivery(batch[0].batchId!, now());
            this.sentCheck.delete(logical);
            this.event('deliver', batch, 'reverted');
            this.poke();
          } else if (unclaimableSentBatch(store, batch)) this.uncertain(batch, 'uncertain', UPGRADE_BATCH_UNCLAIMED, undefined, 'answer');
          else this.reconcile(batch);
        }
        return;
      }
    }
    if (handedAt !== undefined) { this.uncertain(batch, 'interrupted', 'heya 上一轮被中断，结果未知，没有自动重做'); return; }
    // The agent is gone: no Stop can follow, so a finished turn counts at once.
    if (this.reconcile(batch, 0)) return;
    this.uncertain(batch, 'interrupted', 'heya 上一轮被中断，结果未知，没有自动重做');
  }

  // A turn of a task on another Mac that stays unreachable is given up, the task kept (interrupted ones too).
  private async machineDown(logical: string, batch: AgentRequest[], error: unknown): Promise<void> {
    const { store, now } = this.deps, task = isTaskLogical(logical) ? store.agentTask(taskIdOf(logical)) : undefined;
    if (!task?.machine || !(error instanceof HerdrError) || error.code !== 'machine_unavailable') return;
    const since = this.machineDownSince.get(logical) ?? now();
    this.machineDownSince.set(logical, since);
    if (now() - since < MACHINE_DOWN_LIMIT_MS) return;
    this.machineDownSince.delete(logical); this.interruptTimes.delete(logical);
    await this.giveUp(task, batch, `${task.machine} 连不上了（可能停电、断网或合上了盖子），这个任务断在半路，这一轮的结果拿不回来；任务还开着，${task.machine} 回来后再发一条会接着做，急的话可以让 heya 在本机重开。`, false);
  }
  // The owner's new message interrupted this turn (docs/design.md「防误操作」).
  // Esc first, as /stop does: the voided approvals and ended questions are
  // already written, but their hooks are held and give the agent nothing until
  // Esc ends them or the hold runs out. Then the turn must be seen to end: its
  // transcript shows an interruption or an end, or the agent is gone (a Stop,
  // a StopFailure or an idle_prompt of this prompt ends it in ingest). Herdr's
  // idle alone is not trusted while hooks may be held; past the fallback it
  // is, and until then the owner hears once why the new message waits.
  // True once the turn has ended interrupted.
  private async interrupting(logical: string, batch: AgentRequest[], interrupt: AgentInterrupt): Promise<boolean> {
    const { store, herdr, now } = this.deps, batchId = batch[0].batchId!;
    const session = store.currentAgentSession(logical);
    if (this.deps.native?.owns(session)) { await this.deps.native.stop(logical); return this.interrupted(batch, 'native-stopped'); }
    if (!session || !batch.every(request => request.sessionRow === session.id)) return this.interrupted(batch, 'gone');
    let times = this.interruptTimes.get(logical);
    if (times?.batchId !== batchId) this.interruptTimes.set(logical, times = { batchId, triedAt: -Infinity, checkedAt: -Infinity });
    if (interrupt.keys === 0 && herdr.sendKeys && now() - times.triedAt >= ESC_RETRY_MS) {
      times.triedAt = now();
      const pressed = await this.pressEsc(session);
      if (pressed) store.noteInterruptKeys(batchId, now());
      this.event('interrupt', batch, pressed ? 'keys' : 'keys-failed');
      interrupt = store.agentInterrupt(batchId) ?? interrupt;
    }
    const fallback = now() - (interrupt.keysAt ?? interrupt.createdAt) >= INTERRUPT_FALLBACK_MS;
    const every = fallback ? INTERRUPT_SLOW_CHECK_MS : INTERRUPT_CHECK_MS;
    if (now() - times.checkedAt < every) { this.pokeIn(times.checkedAt + every - now()); return false; }
    times.checkedAt = now();
    // Whatever this check finds, the next one comes on time (no hook marks an Esc taking effect).
    this.pokeIn(every);
    if (session.kind !== 'agy' && this.reconcile(batch, 0)) { this.interruptTimes.delete(logical); return true; }
    let agent;
    try { agent = await herdr.getAgent(session.agentName); }
    catch (error) { this.event('interrupt', batch, 'watch-failed'); await this.machineDown(logical, batch, error); return false; }
    this.machineDownSince.delete(logical);
    if (agent === undefined) return this.interrupted(batch, 'gone');
    if (session.kind === 'agy' && (agent.agent_status === 'idle' || agent.agent_status === 'done') && this.reconcile(batch, 0)) { this.interruptTimes.delete(logical); return true; }
    if (fallback) {
      // Long past the hold, no hook waits on heya any more: idle means the turn is over.
      if (agent.agent_status === 'idle' || agent.agent_status === 'done') return this.interrupted(batch, 'unconfirmed');
      if (logical === 'main') this.notice(`interrupt-stuck:${batchId}`, INTERRUPT_STUCK(), this.outletOf(batch));
    } else if (interrupt.keys === 1 && herdr.sendKeys && interrupt.keysAt !== null && now() - interrupt.keysAt >= ESC_AGAIN_MS
      && now() - times.triedAt >= ESC_RETRY_MS) {
      times.triedAt = now();
      const pressed = await this.pressEsc(session);
      if (pressed) store.noteInterruptKeys(batchId, now());
      this.event('interrupt', batch, pressed ? 'keys-again' : 'keys-failed');
    }
    return false;
  }

  // An interrupted turn ends without a reply or a notice: Discord's approval
  // and question messages already show what became of them.
  private interrupted(batch: AgentRequest[], result: string): true {
    finishWindowsClaudeTurn(this.deps, batch[0]);
    this.deps.store.endInterruptedTurn(batch.map(request => request.requestId), undefined, this.deps.now());
    this.interruptTimes.delete(batch[0].logical);
    this.event('interrupt', batch, result);
    return true;
  }
  // Settle a sent batch from its session's transcript; false when the outcome is unknown.
  private reconcile(batch: AgentRequest[], minAgeMs?: number): boolean {
    const { store, now } = this.deps;
    const session = batch[0].sessionRow === null ? undefined : store.agentSession(batch[0].sessionRow);
    if (!session) return false;
    try {
      const batchId = batch[0].batchId;
      const outcome = turnOutcome(session.transcriptPath, { promptId: batch[0].promptId, prompt: buildBatchPrompt(batch),
        ...(batchId ? { deliveries: store.agentDeliveryMarkers(batchId) } : {}) }, now(), minAgeMs);
      if (!settleTurn(store, this.deps.home, session, batch, outcome, now())) return false;
      finishWindowsClaudeTurn(this.deps, batch[0]);
      this.event('watch', batch, outcome.state);
      return true;
    } catch {
      this.event('watch', batch, 'reconcile-failed');
      return false;
    }
  }

  private preview(batch: AgentRequest[]): string {
    return batch.map(request => request.content.slice(0, 40)).join('；');
  }

  private uncertain(batch: AgentRequest[], kind: 'uncertain' | 'interrupted', content: string, destination = this.outletOf(batch),
    reason: AgentUncertainReason = kind === 'interrupted' ? 'interrupted' : 'delivery'): void {
    const logical = batch[0].logical;
    // A failed handoff is reported when the session rotates, not as a message to resend.
    if (batch.every(request => request.destination === HANDOFF_OUTLET)) {
      this.deps.store.transitionAgentRequests(batch.map(request => request.requestId), 'uncertain', undefined, this.deps.now());
      this.event('prompt', batch, kind);
      return;
    }
    const source = `agent-notice:${kind}:${batch[0].batchId}`;
    // Only "the submission was not confirmed" may come back through a marker.
    // A task's failure is reported to the main session, not to the owner.
    if (isTaskLogical(logical)) closeTurn(this.deps.store, this.deps.home, batch, logical, source, content, 'uncertain', this.deps.now(),
      undefined, undefined, reason);
    // Task reports have nothing for the owner to resend: they are read in the task.
    else this.deps.store.markAgentRequestsUncertain(batch.map(request => request.requestId), source,
      { to: destination, content, replyTo: source, chunk: 0, chunks: 1 }, this.deps.now(), reason);
    this.event('prompt', batch, kind);
  }

  private event(event: string, batch: AgentRequest[], result: string, logical = batch[0]?.logical ?? 'main'): void {
    try {
      this.deps.log(JSON.stringify({ event, logical, count: batch.length,
        length: buildBatchPrompt(batch).length, result }));
    } catch { /* Logging must not affect dispatch or a wake-up callback. */ }
  }
}
