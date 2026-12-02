import { configuredMergeRepository } from '../merge/origin.ts';
import { mergeGuardMatch } from './shadow-act.ts';
import { taskDefaultPush } from './merge-guard.ts';
import { permitMerge, prepareMergeApproval, verifyMergeReceipt } from './merge-permit.ts';
import { grantMerge } from '../merge/approval.ts';
import { bashRetryArgs, retryPrompt } from './approval-retry.ts';
import { rotatedPrefix } from '../store/approval-rotation.ts';
import { auditAutopilotDispatch, autopilotAiwWrite, captureAutopilotReview, startAutopilotReviewCapture } from './autopilot-dispatch.ts';
import { AutopilotStartPermits, activeAutopilotGrant, autopilotCall, autopilotPrivateBranch, autopilotTaskOperation, autopilotStartCommand, ownerAskedForAutopilot, ownerTaskStartWords, reportAutopilotPlan, closeSuperseded } from './autopilot-hook.ts';
import { autopilotOn, recordGrant } from '../store/autopilot.ts';
import { invalidatedSafeguardedSession } from '../store/task-safeguards.ts';
import { closeMessage, closeRejected, closeExpired, type CloseRequest } from './task-close-message.ts';
import { markOwnerCloseFamily, openDescendants } from './task-owner-close.ts';
import { deleteReviewPrompt, deleteReviewLabel, DELETE_POLICY } from './delete-review.ts';
import { mergeRoundTools, roundCheckOp, roundStopReason } from './round-checks.ts';
import { noteUnscanned } from '../security/privacy-state.ts';
import { permissionRequest, waitForInterrupt } from './hook-permission.ts';
import { checkHandsoff, handsoffActive } from './handsoff.ts';
import { SwitchPermits, switchCommand } from './switch-control.ts';
import { taskOrderCommand, dispatchOrders, ordersUnchanged, orderHighlights, reuseOrderApprovals } from './task-orders.ts';
import { noteReadonlySkip, readOnlyDispatch } from './order-readonly.ts';
import { bindOrderApproval, grantOrderApproval } from '../store/task-order-approvals.ts';
import { effectiveOrderRisk } from '../store/task-orders.ts';
import { taskPickCommand } from '../team/task-pick.ts';
import { repairOrderAttachments } from './order-attachment-repair.ts';
import { verifiedRepositoryCommand, type RepositoryRead } from './repository-guard.ts';
import { approvalWhy, cardSummary } from './hook-card-text.ts';
export { approvalWhy, cardSummary, WHY_LIMIT } from './hook-card-text.ts';
import { APPROVAL_EXPIRED, INTERRUPTED, INVALID, SCAN_FAILED, DISPATCH_CHANGED } from './hook-messages.ts';
export { APPROVAL_EXPIRED, INTERRUPTED, QUESTION_INVALID, SCAN_FAILED, DISPATCH_CHANGED } from './hook-messages.ts';
import { habitsCommand } from './habits-command.ts';
import { HabitsPermits } from './habits-permits.ts';
import { callName } from './personal.ts';
import { admitDispatch, dispatchLockSeats, scanAdmittedDispatch, type DispatchAdmission } from './hook-dispatch.ts';
import { triageTaskEvent } from '../store/triage.ts';
import { taskOwnerDispatch } from '../store/task-owner-dispatch.ts';
import { dispatchRefusal } from './dispatch-refusal.ts';
import { artifactReviewContext, withArtifactReview } from './artifact-review.ts';
import { say } from '../l10n/index.ts';
import { seatAdmission } from '../team/context.ts';
import type { SeatTable, SeatRoles } from '../config/index.ts';
import { dispatchDirectoryHolder } from './dispatch-directory.ts';
import { defaultTimezone } from '../config/index.ts';
import type { LedgerAnswer, LedgerOp } from '../computers/ledger.ts';
import { safeguardReply, taskSend } from './task-send.ts';
import { hostedTaskCall, ledgerResponse, openTaskOf, runLedger, SCHEDULE_LIMIT, scheduleOp, type Permit } from './hook-ledger.ts';
import { isResetRule, ownWorktreeReset, ownedWorktrees, privateBranchPush } from './owned-steps.ts';
import { parseScheduleAdd, scheduleArgs, scheduleCause, scheduleDigest, scheduleMessage, scheduleRefused, scheduleRuleText, type ScheduleAdd } from './schedules.ts';
import { APP_OUTLET, channelOf, defaultOutlet, isOwnerPrivate } from '../channels/outlet.ts';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { redact, rememberSecret } from '../security/redact.ts';
import { requestProvenance, taskLogical, type AgentSession, type AgentTask, type Store } from '../store/index.ts';
import { argsDigest, NO_APPROVAL_DEADLINE, type Approval } from '../store/approval.ts';
import { approvalCard } from './approval-card.ts';
import { claudeTaskPlanLeft } from '../store/task-plans.ts';
import { unregisteredAgyTool, browserReview, matchGuard, OWNER_REJECTED, OWNER_SILENT, ruleEffect, ruleWhy, scheduleAddCommand, taskCloseCommand, type GuardFile, type GuardRule } from './guard.ts';
import type { ReviewModel } from '../core/review.ts';
import { FEISHU_SEND_RULE, feishuWaitHook, type FeishuSendCheck, type FeishuSendContext, type FeishuWaitPrepare } from '../feishu/guard.ts';
import { reviewLabel, reviewOperation, reviewPrompt } from './review.ts';
import { dispatchSpec, dispatchWorkdirs, personalLabel, readFlow, specMissing, type DispatchScan, type FlowRead } from './dispatch-scan.ts';
import { findingKinds, findingsText, scanText, type Finding } from '../security/scan.ts';
export { OWNER_SILENT, ruleEffect };
import type { HookRequest, HookResponse } from './hook-socket.ts';
import { hashAgentToken } from './token.ts';
import { deliverHook } from './hook-deliver-server.ts';
import { prepareOutbound, privacyEnabled } from '../security/outbound.ts';
import { progressSummary, shownTool, plainLine, type ProgressStep } from './progress.ts';
import { reopenNote, type ReopenResult } from './reopen.ts';
import { lockedToolRefusal, LOCKED_TITLE } from './task-lock.ts';
import { lockedTaskIds, taskLock } from '../store/task-locks.ts';
import { allowNotice, allowSeats, defaultTaskAllow, parseAllow, reportSessionTier, reportTaskEnd, startTask, type TaskAllow, isTaskLogical, PROMPT_LIMIT, relayPreview, relayPrompt, taskIdOf, titleOk, WEB_ON_TEXT } from './tasks.ts';
const MOVED_OUT = new Set(['close', 'reopen', 'allow']);
export type AgentHookServerDeps = {
  triagePropose?(session: Pick<AgentSession, 'logical'>, payload: Record<string, unknown>): Promise<HookResponse>;
  seats?: SeatTable; seatRoles?: SeatRoles;
  aiwState?: string; aiwConfig?: string; aiwPublicConfig?: string; aiwBin?: string; remoteSession?(logical: string): boolean;
  // Seats the owner switched off (aiw's local override): never dispatched to, never on a task's list.
  disabledSeats?(): ReadonlySet<string>;
  // The owner turned dispatch off (aiw off): new tasks get no seats unless their --allow names some.
  dispatchOff?(): boolean;
  // config.privacy: the owner's words to look for, and values never to stop for.
  privacy?: { words: readonly string[]; allow: readonly string[] };
  store: Store; ownerUserId: string; timezone?: string; guard: GuardFile; githubLogin?: string; homeChannelId?: string;
  // Questions go to the outlet of the turn that asks them; approvals too
  // when only the owner reads that outlet (isOwnerPrivate), otherwise the owner DM.
  // A task opened in Heya asks in Heya while it is open there (appOnline), else as above.
  destination(logical: string): string;
  appOnline?(): boolean;
  mergeRepository?(): Promise<string>;
  verifyRepositoryCommand?: typeof verifiedRepositoryCommand; readRepository?: RepositoryRead;
  // `heya borrow` (a task run here for another computer) and `heya task move` (the main session): computers/.
  computer?(op: 'borrow' | 'move', session: AgentSession, payload: Record<string, unknown>): Promise<HookResponse>;
  // A task run here for another computer: its task starts, words to other tasks and schedules are that computer's (computers/ledger.ts).
  ledger?(task: number, call: LedgerOp): Promise<LedgerAnswer>;
  // The rules a task run here for another computer brought along: judged with this heya's own, either asking asks.
  policy?(logical: string): GuardRule[] | undefined;
  // Progress display: what the agent is doing now (best effort, never blocks a decision).
  progress?(logical: string, step: ProgressStep): void;
  now(): number; log(line: string): void;
  pollMs?: number;
  review?: { model: ReviewModel; timeoutMs: number };
  feishuSend?: FeishuSendCheck; feishuWait?: FeishuWaitPrepare;
  // How long a hook is held once the owner's new message interrupts its turn:
  // from the first Esc, or from the interrupt while no Esc got through (15 s).
  interruptHoldMs?: number;
  // `heya task`: where tasks start by default, which agent kinds can run, and a wake-up for the router.
  tasks?: { peerClose?: boolean; classifier?: import('../team/classify.ts').Classifier; defaultCwd: string; kinds: readonly string[]; heyaHome?: string; poke(): void; mainSeat?: string; machine?(name: string): { home: string } | undefined; inferCwd?: { home: string }; pin?: import('./tasks.ts').TaskStartDeps['pin']; peerNamed?: import('./tasks.ts').TaskStartDeps['peerNamed'] };
  // Takes in the hook events spooled so far, as the router does, before a hand-over.
  ingest?(): void;
  // `heya task reopen`: the router opens a closed task again.
  reopen?(id: number): Promise<ReopenResult>;
};
// `heya task close` asks the owner first (owner decision 2026-10-22). These are
// refused at once, without an approval: the owner is not bothered.
export const TASK_CLOSE_FROM_TASK = '后台任务不能关任务，需要的话写进报告。';
export const TASK_CLOSE_SHAPE = '关任务要单独写成一条命令：heya task close <编号> <一句理由>，不要和别的命令连在一起；这条没有执行。';
// An approved close leaves a one-time permit for the CLI's close that follows.
const CLOSE_PERMIT_MS = 120_000;
type Deny = { decision: 'deny'; reason: string };
const deny = (reason: string): Deny => ({ decision: 'deny', reason });

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export class AgentHookServer {
  private readonly deps: AgentHookServerDeps;
  private readonly autopilotStarts = new AutopilotStartPermits();
  private readonly schedulePermits = new Map<string, Permit>();
  private readonly closePermits = new Map<string, number>();
  private readonly habits: HabitsPermits;
  private readonly switches: SwitchPermits;
  constructor(deps: AgentHookServerDeps, stop?: AbortSignal) { this.deps = deps; this.habits = new HabitsPermits(deps); this.switches = new SwitchPermits(deps.store, deps.now); if (stop) startAutopilotReviewCapture(deps, stop); }

  // In-process native calls use the same full gate, including dispatch/privacy/lock/peer checks.
  async authorizeNative(session: AgentSession, call: string, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<HookResponse> {
    if (signal.aborted || session.kind !== 'native-api' || this.deps.store.agentSession(session.id)?.status !== 'active') return deny(INVALID);
    const response = await this.pretool(session, { session_id: session.sessionId, tool_use_id: call, tool_name: tool,
      tool_input: input, cwd: session.cwd }, signal, true);
    this.step(session.logical, { summary: shownTool(tool, input) });
    return withArtifactReview(response, response.decision === 'allow' ? await artifactReviewContext(this.deps.store, session, { tool_name: tool, tool_input: input }, signal) : undefined);
  }
  handle = async (request: HookRequest, signal: AbortSignal): Promise<HookResponse> => {
    let result = 'invalid', session: AgentSession | undefined;
    try {
      rememberSecret(request.token);
      if (request.op === 'merge.receipt') return verifyMergeReceipt(this.deps, request.payload);
      if (request.op === 'merge.permit') return await permitMerge(this.deps, session = this.tokenSession(request), request.payload, signal);
      session = ['attach', 'task', 'schedule', 'borrow', 'move', 'habits', 'switch', 'triage.propose'].includes(request.op) ? this.tokenSession(request) : this.session(request);
      if (!session) { result = 'unknown-token'; return deny(INVALID); }
      if (request.op === 'triage.propose') {
        const hosted = this.hostedTask(session), response = hosted === undefined ? await this.deps.triagePropose?.(session, request.payload) ?? { ok: false, error: 'triage-disabled' } : ledgerResponse(await this.deps.ledger!(hosted, { op: 'triage.propose', payload: request.payload }));
        result = response.ok ? 'triage:ok' : String(response.error);
        return response;
      }
      if (request.op === 'switch') { const response = this.switches.consume(session, request.payload); result = response.ok ? 'switch:ok' : String(response.error); return response; }
      // A task run here for another computer: its schedules, starts and words go to that one's ledger (hook-ledger.ts); the rest is refused.
      if (isTaskLogical(session.logical) && request.op === 'task' && MOVED_OUT.has(String(request.payload?.action)) && this.deps.store.hostedForOther(taskIdOf(session.logical))) { result = 'moved-here'; return { ok: false, error: 'moved-here' }; }
      if (request.op === 'habits') { const response = this.habits.consume(session, request.payload); result = response.ok ? 'ok' : String(response.error); return response; }
      if (request.op === 'attach') {
        const response = this.attach(session, request.payload);
        result = response.ok ? 'queued' : String(response.error);
        return response;
      }
      if (request.op === 'schedule') {
        const response = await this.schedule(session, request.payload);
        result = response.ok ? 'schedule:ok' : String(response.error);
        return response;
      }
      if (request.op === 'task') {
        const response = request.payload?.action === 'reopen' ? await this.reopen(session, request.payload) : await this.task(session, request.payload);
        result = response.ok ? `task:${String(request.payload.action)}` : String(response.error);
        return response;
      }
      if (request.op === 'borrow' || request.op === 'move') {
        const response = this.deps.computer ? await this.deps.computer(request.op, session, { ...request.payload, ...(request.op === 'move' && this.scheduleRefusal(session, true) === undefined ? { ownerAsked: true } : {}) }) : { ok: false, error: 'not-moved' };
        result = response.ok ? `${request.op}:ok` : `${request.op}:${String(response.error)}`;
        return response;
      }
      const round = roundCheckOp(this.deps.store, session, request.op, request.payload); if (round) return round;
      if (request.op === 'pretool') {
        const response = await this.pretool(session, request.payload, signal);
        result = String(response.decision === 'allow' ? 'allowed' : response.result ?? 'denied');
        if (response.decision !== 'deny' || (response.result !== 'replayed' && !String(response.result).startsWith('dispatch-'))) delete response.result;
        return withArtifactReview(dispatchRefusal(response), response.decision === 'allow' ? await artifactReviewContext(this.deps.store, session, request.payload, signal) : undefined);
      }
      if (request.op === 'posttool') { captureAutopilotReview(this.deps, session, request.payload); result = 'noted'; return {}; }
      if (request.op === 'deliver') {
        const response = deliverHook(this.deps, session, request.payload, signal);
        result = String(response.result);
        delete response.result;
        return response;
      }
      if (request.op === 'planleft') { mergeRoundTools(this.deps.store, session, request.payload.round_tools); const reason = roundStopReason(this.deps.store, session, request.payload); const left = claudeTaskPlanLeft(this.deps.store.db, session); result = `planleft:${left.length}`; return { left, ...(reason ? { reason } : {}) }; } // 收工 Stop, #782
      if (request.op === 'progress') {
        // The hook sends only a one-line summary (describeTool) and the kind and words it is made of, never
        // the tool input in progress storage. Readonly and artifact checks inspect round_call transiently.
        const summary = progressSummary(request.payload);
        if (summary.trim()) this.step(session.logical, { summary: redact(summary).replace(/[\r\n]/g, ' ').slice(0, 200) });
        result = 'noted'; return withArtifactReview(object(request.payload.round_call) && autopilotAiwWrite(this.deps, session, request.payload.round_call) ? { autopilotAiwWrite: true } : {}, request.payload.artifactCheck === true && object(request.payload.round_call) ? await artifactReviewContext(this.deps.store, session, request.payload.round_call, signal) : undefined);
      }
      if (request.op === 'permission') {
        const response = await permissionRequest(this.deps, session, request.payload, signal, step => this.step(session!.logical, step), batchId => waitForInterrupt(this.deps, batchId, signal));
        result = String(response.result);
        delete response.result;
        return response;
      }
      return deny(INVALID);
    } finally {
      try { this.deps.log(JSON.stringify({ event: `hook:${redact(request.op).slice(0, 20)}`, logical: session?.logical, result })); }
      catch { /* Logging must not change the decision. */ }
    }
  };

  private step(logical: string, step: ProgressStep): void {
    try { this.deps.progress?.(logical, step); }
    catch { /* Progress display must not affect a hook decision. */ }
  }

  // The token proves the caller is a hook of a heya session; the event's
  // session_id must belong to that same session once it is known.
  private tokenSession(request: HookRequest): AgentSession | undefined {
    if (!/^[a-f0-9]{64}$/.test(request.token)) return;
    const session = this.deps.store.agentSessionByTokenHash(hashAgentToken(request.token));
    return session && session.status !== 'ended'
      && (!isTaskLogical(session.logical) || !invalidatedSafeguardedSession(this.deps.store, session.id)) ? session : undefined;
  }
  private session(request: HookRequest): AgentSession | undefined {
    const session = this.tokenSession(request);
    if (!session) return;
    const sessionId = request.payload.session_id;
    if (typeof sessionId !== 'string' || !sessionId) return;
    if (session.sessionId !== null && session.sessionId !== sessionId) return;
    return session;
  }

  // An image for the owner, sent to this turn's outlet if only the owner reads
  // it. Errors are fixed text: no paths, no file contents.
  private attach(session: AgentSession, payload: Record<string, unknown>): HookResponse {
    const { store, now } = this.deps;
    // A task reports to the main session; only the main session shows things to the owner.
    if (isTaskLogical(session.logical)) return { ok: false, error: 'not-main' };
    const file = payload.file, caption = payload.caption ?? '';
    if (typeof file !== 'string' || !file.startsWith('/') || typeof caption !== 'string') return { ok: false, error: 'invalid' };
    if (caption.length > 1000) return { ok: false, error: 'caption-too-long' };
    const to = this.deps.destination(session.logical);
    if (!isOwnerPrivate(to, this.deps)) return { ok: false, error: 'outlet-not-private' };
    try {
      const id = store.enqueueImage(`agent-image:${randomBytes(8).toString('hex')}`, to, file, redact(caption), now());
      return { ok: true, id };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      return { ok: false, error: /^Image larger/.test(message) ? 'too-large' : /^Not a /.test(message) ? 'not-an-image'
        : /^Image is not a regular/.test(message) ? 'not-a-file' : 'unreadable' };
    }
  }

  private schedule(session: AgentSession, payload: Record<string, unknown>): Promise<HookResponse> {
    return scheduleOp({ store: this.deps.store, now: this.deps.now, timezone: this.deps.timezone, outlet: defaultOutlet(this.deps), permits: this.schedulePermits,
      refusal: (s, may) => this.scheduleRefusal(s, may), hosted: this.hostedTask(session), ledger: this.deps.ledger }, session, payload);
  }
  private scheduleRefusal(session: AgentSession, taskMay: boolean): 'not-main' | 'not-asked' | undefined {
    if (session.logical === 'main') return;
    if (!taskMay || !isTaskLogical(session.logical)) return 'not-main';
    return this.deps.store.inFlightAgentRequests(session.logical).some(request => request.origin === 'owner' || request.originalText != null) ? undefined : 'not-asked';
  }
  private permitSchedule(session: AgentSession, add: ScheduleAdd, cause: { ownerWords: string | null }, resumedApproval = false): void {
    for (const [key, permit] of this.schedulePermits) if (permit.expiresAt <= this.deps.now()) this.schedulePermits.delete(key); this.schedulePermits.set(`${session.id}:${scheduleDigest(add)}`, { expiresAt: this.deps.now() + CLOSE_PERMIT_MS, ownerWords: cause.ownerWords, resumedApproval });
  }
  private scheduleRequest(session: AgentSession, input: Record<string, unknown>, resumedApproval = false): ScheduleAdd | Deny & { result: string } {
    const refused = this.scheduleRefusal(session, true);
    if (refused === 'not-main') return { ...deny(`只有主会话和${callName()}开的任务能排定时事项，这条没有执行。`), result: refused };
    if (refused && !resumedApproval) return { ...deny(`${callName()}这一轮没在这个任务里发话，任务不能自己排定时事项；这条没有执行。`), result: refused };
    const args = typeof input.command === 'string' ? scheduleAddCommand(input.command) : undefined;
    const payload = args && scheduleArgs(args);
    if (!payload) return { ...deny('排定时事项要单独写成一条命令：heya schedule add --title <标题> --at|--daily|--weekdays|--weekly <时间>|--after <任务编号> <要做的事>，不要和别的命令连在一起；这条没有执行。'), result: 'schedule-add-shape' };
    const add = parseScheduleAdd(payload, this.deps.timezone ?? defaultTimezone(), this.deps.now(), openTaskOf(this.deps.store, this.hostedTask(session)));
    if ('error' in add) return { ...deny(`定时事项参数无效（${add.error}），这条没有执行。`), result: add.error };
    if (this.deps.store.activeAgentScheduleCount() >= SCHEDULE_LIMIT) return { ...deny(`定时事项已满 ${SCHEDULE_LIMIT} 条（too-many），这条没有执行。`), result: 'too-many' };
    return add;
  }

  // `heya task …` from the main session's Bash. Errors are fixed codes.
  private async task(session: AgentSession, payload: Record<string, unknown>): Promise<HookResponse> {
    const { store, now } = this.deps, tasks = this.deps.tasks;
    if (payload.action === 'pick' || payload.action === 'order' && (payload.registerRun === true || payload.result !== undefined)) return taskPickCommand(this.deps, session, payload);
    if (payload.action === 'order' || payload.action === 'self') return taskOrderCommand(store, session, payload, now());
    if (payload.action === 'tier') return reportSessionTier(store, session.logical, payload, now(), session.cwd); // 档位
    if (!tasks) return { ok: false, error: 'unavailable' };
    // A task the App started names itself, once; nothing else can rename a task.
    if (payload.action === 'title') {
      if (!isTaskLogical(session.logical)) return { ok: false, error: 'not-task' };
      if (!titleOk(payload.title)) return { ok: false, error: 'title' };
      const id = taskIdOf(session.logical);
      return store.nameAgentTask(id, redact(payload.title.trim()), now()) ? { ok: true, id } : { ok: false, error: 'named' };
    }
    // The task turns on the web-publishing tool for itself: its session restarts with it
    // before the follow-up queued here, which tells it to go on with what it was doing.
    if (payload.action === 'web') {
      if (!isTaskLogical(session.logical)) return { ok: false, error: 'not-task' };
      const id = taskIdOf(session.logical);
      if (!store.enableAgentTaskWeb(id, now())) return { ok: false, error: store.agentTask(id)?.web ? 'web-on' : 'closed' };
      if (session.pendingAction !== 'new') store.setAgentSessionOptions(session.id, { pendingAction: 'restart' });
      store.sendAgentTask(id, relayPrompt(id, WEB_ON_TEXT), now());
      this.step(session.logical, { summary: say().taskStepWebEnabled });
      tasks.poke();
      return { ok: true, id };
    }
    if (payload.action === 'plan') { // The task's plan, its own only; Heya reads it with the list.
      const done = isTaskLogical(session.logical) ? reportAutopilotPlan(store, session, payload, now()) : { ok: false as const, error: 'not-task' };
      if (done.ok) this.step(session.logical, { summary: say().taskStepPlan(done.done, done.total) });
      return done;
    }
    if (payload.action === 'autopilot') return autopilotTaskOperation(store, session, payload, now(), this.deps.log);
    if (payload.action === 'start' && payload.autopilot === true
      && (session.logical !== 'main' || !this.autopilotStarts.consume(session, payload, this.switches.turn(session), now()))) return { ok: false, error: 'needs-approval' };
    if (payload.action === 'end') return reportTaskEnd(store, session.logical, payload, now());
    const action = payload.action;
    // Starts still need this turn's owner words; sends may be autonomous.
    if (session.logical !== 'main') {
      if ((action !== 'start' && action !== 'send') || !isTaskLogical(session.logical)) return { ok: false, error: 'not-main' };
      if (taskLock(store.db, taskIdOf(session.logical))) return { ok: false, error: 'locked' }; // Its content stays in it.
      const own = taskIdOf(session.logical);
      const asked = store.inFlightAgentRequests(session.logical).filter(request => request.origin === 'owner' || request.originalText != null);
      if (!asked.length && action === 'start') return { ok: false, error: 'not-asked' };
      if (this.hostedTask(session) !== undefined) {
        const call = hostedTaskCall(action, payload);
        const response = call ? ledgerResponse(await this.deps.ledger!(own, call)) : { ok: false, error: 'id' };
        if (response.ok && action === 'start') this.step(session.logical, { summary: say().taskStepStarted(String(response.id)) });
        return response;
      }
      if (action === 'start') {
        const started = await this.startTask(payload, tasks, () => store.agentTask(own)?.outlet ?? this.deps.destination('main'), own);
        if (started.ok) this.step(session.logical, { summary: say().taskStepStarted(String(started.id)) });
        return started;
      }
      return taskSend(store, own, payload, asked.at(-1)?.requestId, now(),
        (cause, head) => this.relay(session.logical, payload, cause, head));
    }
    const turn = store.inFlightAgentRequests('main');
    // What heya sends a task shows where the owner asked for it.
    const cause = turn.findLast(request => requestProvenance(request)?.kind === 'owner')?.requestId;
    const send = (message: Record<string, unknown>, ref = cause) => safeguardReply(store, message.id) ?? (typeof message.id === 'number' && taskLock(store.db, message.id) ? { ok: false, error: 'locked' } : this.relay('main', message, ref));
    if (action === 'requeue-expired') return (await import('./task-requeue-expired.ts')).requeueExpired(store, payload.send === true, cause ?? turn.at(-1)?.requestId, (id, text, ref) => send({ id, text }, ref).ok === true, now());
    if (action === 'list') {
      const locks = lockedTaskIds(store.db); // A locked task shows by number and state only.
      return { ok: true, tasks: store.agentTasksSince(now() - 86_400_000).map(task => locks.has(task.id) ? { id: task.id, title: LOCKED_TITLE, status: task.status } : ({ id: task.id, title: task.title, status: task.status,
        kind: task.kind, seat: task.seat, cwd: task.cwd, ...(task.machine ? { machine: task.machine } : {}), createdAt: new Date(task.createdAt).toISOString(), updatedAt: new Date(task.updatedAt).toISOString() })) };
    }
    if (action === 'start') return this.startTask(payload, tasks, () => this.deps.destination('main'), undefined, ownerTaskStartWords(store) !== undefined);
    if (action === 'send') return send(payload);
    const id = payload.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'id' };
    const task = store.agentTask(id);
    if (!task) return { ok: false, error: 'no-task' };
    if (action !== 'close' && taskLock(store.db, id)) return { ok: false, error: 'locked' };
    if (action === 'allow') {
      // Only with a seat table; seats switched off in aiw stay off (aiw refuses them anyway).
      if (!this.deps.seats) return { ok: false, error: 'allow' };
      const current: TaskAllow = task.allow ? JSON.parse(task.allow) as TaskAllow : defaultTaskAllow(store.seatRoles(this.deps.seatRoles), this.deps.disabledSeats?.());
      const allow = parseAllow(payload.allow, current, this.deps.seats, this.deps.disabledSeats?.(), handsoffActive(store, id));
      if ('error' in allow) return { ok: false, ...allow };
      if (Object.values(allow).flatMap(allowSeats).some(name => !seatAdmission(store, this.deps.seats, this.deps.disabledSeats?.() ?? new Set(), name, undefined, true).ok)) return { ok: false, error: 'seat-disabled' };
      if (!store.setAgentTaskAllow(id, JSON.stringify(allow), now())) return { ok: false, error: 'closed' };
      store.sendAgentTask(id, relayPrompt(id, allowNotice(allow)), now(), undefined, { note: 'allow', ...(cause ? { cause } : {}) });
      this.step('main', { summary: say().taskStepAllowChanged(id), relay: true });
      tasks.poke();
      return { ok: true, id, allow };
    }
    if (action === 'close') {
      if (task.status !== 'running' && task.status !== 'idle' && (!['closed', 'stopped', 'stopping', 'closing'].includes(task.status) || !openDescendants(store, id, !!tasks.peerClose).length)) return { ok: false, error: 'closed' };
      // Only after the owner approved this close in the guard hook; the permit is used once.
      if (!this.takeClosePermit(session.id, id)) return { ok: false, error: 'needs-approval' };
      markOwnerCloseFamily(store, task, now(), !!this.deps.tasks?.peerClose);
      tasks.poke();
      return { ok: true, id };
    }
    return { ok: false, error: 'invalid' };
  }

  // `heya task reopen <id> [words]`: the main session's, as start and send; its words
  // follow as a `task send` would.
  private async reopen(session: AgentSession, payload: Record<string, unknown>): Promise<HookResponse> {
    const { store } = this.deps, id = payload.id, text = payload.text;
    if (session.logical !== 'main') return { ok: false, error: 'not-main' };
    if (!this.deps.reopen) return { ok: false, error: 'unavailable' };
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'id' };
    if (text !== undefined && (typeof text !== 'string' || !text.trim() || text.length > PROMPT_LIMIT)) return { ok: false, error: 'prompt' };
    const task = store.agentTask(id);
    if (!task) return { ok: false, error: 'no-task' };
    if (typeof text === 'string' && task.seat && this.deps.seats?.[task.seat]?.private === false) {
      const refused = this.scanTaskText(task.seat, text);
      if (refused) return refused;
    }
    const result = await this.deps.reopen(id);
    if ('error' in result) return { ok: false, error: result.error === 'not-found' ? 'no-task' : 'task-state', ...('note' in result && result.note ? { note: result.note } : {}) };
    this.step('main', { summary: say().taskStepReopened(id), relay: true });
    const answer: HookResponse = { ok: true, id, status: result.status, ...(result.resumed === undefined ? {} : { resumed: result.resumed }),
      ...(result.note ? { note: result.note } : result.why ? { note: reopenNote(result.why) } : {}) };
    if (typeof text !== 'string') return answer;
    const sent = this.relay('main', { id, text }, store.inFlightAgentRequests('main').findLast(request => requestProvenance(request)?.kind === 'owner')?.requestId);
    return sent.ok ? answer : sent;
  }

  // `heya task send`: words for task `payload.id`, as a request of its own, from
  // the main session or  from a task in a turn on the owner's words there.
  private hostedTask(session: AgentSession): number | undefined {
    return isTaskLogical(session.logical) && this.deps.ledger && this.deps.store.hostedForOther(taskIdOf(session.logical)) ? taskIdOf(session.logical) : undefined;
  }
  // What a task of this computer's that another runs asks of its ledger (hook-ledger.ts runLedger).
  ledgerRun(task: number, cause: string | null, call: LedgerOp): Promise<LedgerAnswer> {
    return runLedger({ store: this.deps.store, now: this.deps.now, timezone: this.deps.timezone, outlet: defaultOutlet(this.deps), triagePropose: this.deps.triagePropose,
      ...(this.deps.tasks ? { start: (payload, parent) => this.startTask(payload, this.deps.tasks!, () => this.deps.store.agentTask(parent)?.outlet ?? this.deps.destination('main'), parent) } : {}),
      relay: (from, payload, cause, head) => this.relay(from, payload, cause, head) }, task, cause, call);
  }

  private relay(from: string, payload: Record<string, unknown>, cause: string | undefined, head = ''): HookResponse {
    const { store, now } = this.deps;
    const id = payload.id, text = payload.text;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return { ok: false, error: 'id' };
    const task = store.agentTask(id);
    if (!task) return { ok: false, error: 'no-task' };
    if (typeof text !== 'string' || !text.trim() || text.length > PROMPT_LIMIT) return { ok: false, error: 'prompt' };
    const refused = task.seat && this.deps.seats?.[task.seat]?.private === false ? this.scanTaskText(task.seat, text) : undefined;
    if (refused) return refused;
    if (!store.sendAgentTask(id, relayPrompt(id, head + text), now(), undefined, cause ? { cause } : {})) return { ok: false, error: 'closed' };
    // No approval needed, but the owner sees it among this turn's steps.
    this.step(from, { summary: say().taskStepRelayed(id, plainLine(relayPreview(text))), relay: true });
    this.deps.tasks?.poke();
    return { ok: true, id };
  }
  // A write dispatch into a directory an open task works in (either inside the
  // other) would race that task's own edits; the shared default task directory
  // does not count. The calling task's own directory is its to give out.
  private busyDir(session: AgentSession, command: string, cwd: unknown, own: AgentTask | undefined): string | undefined {
    const writers = new Set<string>(this.deps.store.seatRoles(this.deps.seatRoles).write);
    if (own?.allow) allowSeats((JSON.parse(own.allow) as TaskAllow).write).forEach(name => writers.add(name));
    const ownerDispatch = own !== undefined && taskOwnerDispatch(this.deps.store, own.id);
    const dirs = dispatchWorkdirs(command, cwd, seat => ownerDispatch || writers.has(seat));
    if (!dirs.length) return;
    const task = dispatchDirectoryHolder(this.deps.store, dirs, own?.id, this.deps.tasks?.defaultCwd);
    if (task) return `任务 #${task.id}（${plainLine(task.title)}）正在 ${task.cwd} 里干活，同一个目录不要再派会改文件的单，两边会互相覆盖；`
      + `要改这里就用 \`heya task send ${task.id} -\` 交给那个任务，或等它关了再派；只读的单加 --ro。这条没有执行。`;
    return;
  }

  // A dispatch's files, read before it goes to a seat that may not take private
  // content; one line of metadata in the log for each look (never a value).
  private scanDispatch(session: AgentSession, command: unknown, cwd: unknown, seats: readonly string[], flow?: FlowRead, admitted?: DispatchAdmission, orderBound = false): DispatchScan {
    let scan: DispatchScan;
    try {
      const table = this.deps.seats;
      scan = typeof command === 'string' && table ? scanAdmittedDispatch(command, cwd, table, { ...this.deps.privacy, orderBound, maskSecrets: privacyEnabled(this.deps.store) }, flow, admitted)
        : { action: 'deny', result: 'dispatch-error', reason: SCAN_FAILED, seats: [...seats], files: 0, findings: [] };
    } catch { scan = { action: 'deny', result: 'dispatch-error', reason: SCAN_FAILED, seats: [...seats], files: 0, findings: [] }; }
    if (scan.action !== 'none') this.logScan(session.logical, scan.seats, scan.files, scan.action === 'deny' ? scan.result : scan.action, scan.findings);
    if ('digest' in scan && scan.unscanned?.length) noteUnscanned(this.deps.store, session.logical, `dispatch:${session.id}:${scan.digest}`, scan.unscanned, this.deps.now());
    return scan;
  }
  private async startTask(payload: Record<string, unknown>, tasks: NonNullable<AgentHookServerDeps['tasks']>, destination: () => string, parent?: number, autopilotDefaultEligible = false): Promise<HookResponse> {
    const { store, now } = this.deps;
    const seat = typeof payload.seat === 'string' ? this.deps.seats?.[payload.seat] : undefined;
    const refused = seat?.private === false ? this.scanTaskText(payload.seat as string, payload.prompt) : undefined;
    if (refused) return refused;
    const result = await startTask(payload, { ...tasks, store, now, seats: this.deps.seats, seatRoles: this.deps.seatRoles, disabledSeats: this.deps.disabledSeats, dispatchOff: this.deps.dispatchOff,
      destination, autopilotAuthorized: !parent && payload.autopilot === true, autopilotDefaultEligible, ...(parent ? { parent } : {}) });
    return { ok: !('error' in result), ...result };
  }

  // A task led by such a seat gets its prompt and what is relayed to it the same
  // way, but there is no approval on this path: personal data is refused too.
  private scanTaskText(seat: string, text: unknown): HookResponse | undefined {
    if (typeof text !== 'string') return;
    let findings: Finding[];
    try { findings = scanText(prepareOutbound(text, { source: seat }, { ...this.deps.privacy, enabled: privacyEnabled(this.deps.store) }).text, this.deps.privacy ?? {}); }
    catch { this.logScan('main', [seat], 1, 'task-error', []); return { ok: false, error: 'prompt-check' }; }
    const secrets = findings.filter(f => f.category === 'secret');
    const result = secrets.length ? 'task-secret' : findings.length ? 'task-personal' : 'task-pass';
    this.logScan('main', [seat], 1, result, findings);
    if (secrets.length) return { ok: false, error: 'prompt-secret', found: findingsText(secrets) };
    if (findings.length) return { ok: false, error: 'prompt-personal', found: findingsText(findings) };
  }
  private logScan(logical: string, seats: readonly string[], files: number, result: string, findings: readonly Finding[]): void {
    try { this.deps.log(JSON.stringify({ event: 'dispatch-scan', logical, seats, files, result, kinds: findingKinds(findings) })); }
    catch { /* Logging never changes the decision. */ }
  }

  // A guarded owner close, including cleanup of descendants of an ended task.
  private closeRequest(session: AgentSession, input: Record<string, unknown>): CloseRequest | Deny & { result: string } {
    if (isTaskLogical(session.logical)) return { ...deny(TASK_CLOSE_FROM_TASK), result: 'not-main' };
    const parsed = typeof input.command === 'string' ? taskCloseCommand(input.command) : undefined;
    if (!parsed) return { ...deny(TASK_CLOSE_SHAPE), result: 'task-close-shape' };
    const task = this.deps.store.agentTask(parsed.id);
    if (!task) return { ...deny(`没有任务 #${parsed.id}，这条没有执行。`), result: 'no-task' };
    if (task.status !== 'running' && task.status !== 'idle' && (!['closed', 'stopped', 'stopping', 'closing'].includes(task.status) || !openDescendants(this.deps.store, task.id, !!this.deps.tasks?.peerClose).length)) return { ...deny(`任务 #${parsed.id} 已经关闭或停止，这条没有执行。`), result: 'closed' };
    return { id: parsed.id, title: task.title, reason: parsed.reason, status: task.status, ended: !['running', 'idle'].includes(task.status), children: openDescendants(this.deps.store, task.id, !!this.deps.tasks?.peerClose) };
  }
  private permitClose(sessionRow: number, taskId: number): void {
    const now = this.deps.now();
    for (const [key, expiresAt] of this.closePermits) if (expiresAt <= now) this.closePermits.delete(key);
    this.closePermits.set(`${sessionRow}:${taskId}`, now + CLOSE_PERMIT_MS);
  }
  private takeClosePermit(sessionRow: number, taskId: number): boolean {
    const key = `${sessionRow}:${taskId}`, expiresAt = this.closePermits.get(key);
    this.closePermits.delete(key);
    return expiresAt !== undefined && expiresAt > this.deps.now();
  }

  private async pretool(session: AgentSession, payload: Record<string, unknown>, signal: AbortSignal, native = false): Promise<HookResponse> {
    const { store, ownerUserId, guard: own, now } = this.deps, extra = this.deps.policy?.(session.logical);
    const tool = payload.tool_name, toolUseId = payload.tool_use_id, input = payload.tool_input;
    if (typeof tool !== 'string' || !tool || typeof toolUseId !== 'string' || !toolUseId || !object(input)) return { ...deny(INVALID), result: 'invalid' };
    if (tool === 'Bash' && habitsCommand(input.command)) { const habit = await this.habits.pretool(session, payload, signal); if (habit) return habit; }
    const guard = { ...own, rules: [...own.rules.filter(rule => rule.builtin !== 'repository-write' && rule.builtin !== 'release' && (rule.builtin !== 'github-write' || isTaskLogical(session.logical) && triageTaskEvent(store, taskIdOf(session.logical)))), ...(extra ?? []).filter(rule => rule.builtin !== 'github-write' || rule.triageTask), ...own.rules.filter(rule => rule.builtin === 'release' || rule.builtin === 'repository-write')] };
    const dispatch = matchGuard({ ...guard, rules: guard.rules.filter(rule => rule.id === 'aiw-seat') }, tool, input);
    // A locked task: its own seats only, and nothing that hands its content elsewhere.
    const lock = isTaskLogical(session.logical) ? taskLock(store.db, taskIdOf(session.logical)) : undefined;
    const lockSeatNames = lock && dispatchLockSeats(this.deps, taskIdOf(session.logical), lock);
    const locked = lock && lockedToolRefusal(lock, lockSeatNames!, tool, input);
    if (locked) return { ...deny(locked), result: 'locked' };
    const toggle = switchCommand(payload), switchTurn = toggle ? this.switches.turn(session) : '';
    const handsoff = !toggle && checkHandsoff(this.deps, session, payload);
    if (handsoff) return deny(handsoff);
    const orderCheck = dispatch && isTaskLogical(session.logical) && typeof input.command === 'string'
      ? dispatchOrders(store, taskIdOf(session.logical), input.command, typeof payload.cwd === 'string' ? payload.cwd : session.cwd, handsoffActive(store, taskIdOf(session.logical))) : { orders: [] };
    if (orderCheck.error) return deny(orderCheck.error);
    //: a read-only review does not need (or bind) the high-risk work order approval.
    const highRisk = orderCheck.orders.filter(order => effectiveOrderRisk(order) === 'high');
    const readonlySkip = highRisk.length > 0 && typeof input.command === 'string' ? readOnlyDispatch(store, input.command, this.deps) : undefined;
    const highOrders = readonlySkip ? [] : highRisk;
    let scan: DispatchScan | undefined, checkedFlow: string | undefined, admitted: DispatchAdmission | undefined;
    if (this.deps.seats && dispatch?.seats) {
      const task = isTaskLogical(session.logical) ? store.agentTask(taskIdOf(session.logical)) : undefined;
      const flow = dispatch.flow ? readFlow(String(input.command), payload.cwd) : undefined;
      if (flow && 'reason' in flow) return { ...deny(flow.reason), result: 'dispatch-flow' };
      if (flow) checkedFlow = JSON.stringify(flow.texts);
      const admission = admitDispatch(this.deps, session, String(input.command), dispatch.seats, flow, task, lock, lockSeatNames, typeof payload.cwd === 'string' ? payload.cwd : session.cwd);
      if ('reason' in admission) return { ...deny(admission.reason), result: admission.result ?? 'dispatch-admission', ...(admission.repair ? { repair: admission.repair } : {}) };
      admitted = admission;
      const busy = typeof input.command === 'string' ? this.busyDir(session, input.command, payload.cwd, task) : undefined;
      if (busy) return { ...deny(busy), result: 'dispatch-busy' };
      const attachmentRepair = task && repairOrderAttachments(store, task.id, String(input.command), typeof payload.cwd === 'string' ? payload.cwd : session.cwd);
      if (attachmentRepair) return attachmentRepair;
      scan = this.scanDispatch(session, input.command, payload.cwd, dispatch.seats, flow, admitted, orderCheck.orders.length > 0);
      if (scan.action === 'deny') return { ...deny(scan.reason), result: scan.result };
      if (flow && privacyEnabled(store)) {
        const maskedFlow = readFlow(String(input.command), payload.cwd);
        if (!maskedFlow || 'reason' in maskedFlow) return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
        checkedFlow = JSON.stringify(maskedFlow.texts);
      }
      let spec: string | undefined;
      try { spec = typeof input.command === 'string' ? dispatchSpec(input.command, payload.cwd) : undefined; } catch { /* Only a hint. */ }
      if (spec) return { ...deny(specMissing(spec)), result: 'dispatch-spec' };
    }
    if (readonlySkip) noteReadonlySkip(summary => this.step(session.logical, { summary }), this.deps.log,
      session.logical, taskIdOf(session.logical), highRisk[0]!.id, readonlySkip.seat);
    const personal = scan?.action === 'approve' ? scan : undefined;
    const taskId = isTaskLogical(session.logical) ? taskIdOf(session.logical) : undefined;
    const cwd = typeof input.workdir === 'string' ? input.workdir : typeof payload.cwd === 'string' ? payload.cwd : session.cwd;
    const home = this.deps.tasks?.heyaHome;
    const pendingPush = tool !== 'Bash' || taskId === undefined ? undefined : taskDefaultPush(tool, input, cwd, async () =>
      this.deps.mergeRepository ? this.deps.mergeRepository() : home ? configuredMergeRepository(home) : undefined, this.deps.readRepository);
    const push = pendingPush && await pendingPush;
    if (push?.reason !== undefined) return deny(push.reason);
    const mergeCall = mergeGuardMatch(tool, input), match = unregisteredAgyTool(tool) ?? mergeCall ?? matchGuard({ ...guard, rules: guard.rules.filter(rule => rule.id !== 'aiw-seat') }, tool, input)
      ?? (push ? { id: 'repository-write', label: say().approvalRepositoryWriteLabel } : toggle ? { id: 'switch-change', label: `改变${toggle.name === 'handsoff' ? '主导不动手' : '隐私遮罩'}` } : undefined);
    const merge = match?.id === 'merge-submit' ? await prepareMergeApproval(mergeCall?.command, cwd, typeof payload.shellPath === 'string' ? payload.shellPath : undefined, taskId, signal) : undefined;
    if (merge?.reason !== undefined) return deny(merge.reason);
    const auto = !push && !merge && taskId !== undefined && autopilotOn(store.db, taskId) ? await autopilotCall(guard, tool, input, cwd, autopilotAiwWrite(this.deps, session, { tool_name: tool, tool_input: input, cwd }), payload.gitSshOverride === true, this.deps.readRepository) : undefined;
    const allowDispatch = (details: HookResponse = {}): HookResponse => {
      auditAutopilotDispatch(this.deps, session, String(payload.session_id), toolUseId, now(), String(input.command), typeof payload.cwd === 'string' ? payload.cwd : session.cwd, admitted);
      return { ...details, decision: 'allow' };
    };
    const startAuto = match?.id === 'autopilot-on' ? autopilotStartCommand(tool, input.command, cwd) : undefined;
    if (match?.id === 'autopilot-on' && (session.logical !== 'main' || !startAuto)) return { ...deny('只有老板能开启自动驾驶'), result: 'autopilot-owner' };
    if (!auto?.hard && toggle && match?.id === 'switch-change' && this.switches.ownerApproved(session, toggle)) return this.switches.permit(session, toggle, switchTurn, 'owner');
    const review = !match && !personal && !highOrders.length && browserReview(guard, tool, input, typeof payload.cwd === 'string' ? payload.cwd : session.cwd);
    if (!auto?.hard && !match && !review && !personal && !highOrders.length && (payload.unjudged === true || payload.handsoff === true || dispatch || native || payload.review === true || ((lock || extra) && payload.locked === true))) {
      if (payload.unjudged === true) this.step(session.logical, { summary: shownTool(tool, input) });
      return allowDispatch();
    }
    if (!push && !auto?.hard && !auto?.newPush && match?.id === 'repository-write' && !personal && !highOrders.length && !this.deps.remoteSession?.(session.logical) && await (this.deps.verifyRepositoryCommand ?? verifiedRepositoryCommand)(input.command, typeof input.workdir === 'string' ? input.workdir : typeof payload.cwd === 'string' ? payload.cwd : session.cwd, this.deps.githubLogin, payload.gitSshOverride === true)) return allowDispatch({ verifiedRepository: true });
    if (!push && !auto && !personal && !lock && !highOrders.length && !review && taskId !== undefined && !this.deps.remoteSession?.(session.logical) && (isResetRule(match?.id) ? await ownWorktreeReset(guard, tool, input, cwd, ownedWorktrees(store.db, taskId, store.agentTask(taskId)?.cwd ?? '')) : match?.id === 'repository-write' && await privateBranchPush(guard, tool, input, cwd, this.deps.githubLogin, payload.gitSshOverride === true))) return allowDispatch(); // #1422 owned-steps.ts
    // Bind the approval to this exact hook call; the digest binds the arguments.
    const outlet = this.deps.destination(session.logical), taskVia = taskId === undefined ? undefined : store.agentTask(taskId)?.via;
    const deferred = !native && (outlet === APP_OUTLET || !!lock || taskVia === 'app' || taskVia === 'peer');
    const prefix = `agent:${session.id}:${payload.session_id as string}:`;
    const binding = `${createHash('sha256').update(JSON.stringify([cwd, payload.cwd ?? session.cwd, payload.gitSshOverride === true, ...(merge ? [merge.binding] : [])])).digest('hex')}:`;
    const retryPrefix = prefix + 'retry:' + binding, movedPrefix = rotatedPrefix(session.id) + binding;
    const retryArgs = deferred && tool === 'Bash' ? bashRetryArgs(input) : input, digest = argsDigest(retryArgs), legacyDigest = argsDigest(input);
    const callId = `${deferred ? retryPrefix : prefix}${toolUseId}`, usedKey = `approval-retry-used:${prefix}${toolUseId}`;
    const waiting = () => ({ ...deny('已交老板审批。本次工具调用已拒绝，请先结束本轮，不要换写法或工具绕过。老板决定后，系统会叫醒你；批准后请原样重试。'), result: 'pending' });
    const original = store.approvalForCall(retryPrefix + toolUseId) ?? store.approvalForCall(movedPrefix + toolUseId);
    // A reconnect can repeat the delivery of the original hook request. It
    // must still get a denial, and must never consume the owner's grant.
    if (original?.expiresAt === NO_APPROVAL_DEADLINE && original.tool === tool && [digest, legacyDigest].includes(original.argsDigest)
      && (original.status === 'pending' || original.status === 'approved')) return waiting();
    if (original || store.readMetadata(usedKey) || store.approvalForCall(`${prefix}${toolUseId}`)) return { ...deny(INVALID), result: 'replayed' };
    const retry = () => !native ? store.prepare("SELECT * FROM approvals WHERE (instr(callId,?)=1 OR instr(callId,?)=1) AND tool=? AND argsDigest IN (?,?) AND expiresAt=? AND status IN ('pending','approved') ORDER BY createdAt,id LIMIT 1")
      .get(retryPrefix, movedPrefix, tool, digest, legacyDigest, NO_APPROVAL_DEADLINE) as Approval | undefined : undefined;
    let existing = retry();
    const close = match?.id === 'task-close' ? this.closeRequest(session, input) : undefined;
    if (close && 'decision' in close) return close;
    const resumedSchedule = existing?.status === 'approved'
      ? (store.readMetadata(`approval-retry:${existing.id}`) as { schedule?: { ownerWords: string | null } } | undefined)?.schedule
      : undefined;
    const schedule = match?.id === 'schedule-add' ? this.scheduleRequest(session, input, resumedSchedule !== undefined) : undefined;
    if (schedule && 'decision' in schedule) return schedule;
    const cause = schedule ? scheduleCause(store, session.logical) : undefined;
    if (!existing && schedule && cause!.ownerWords !== null && !auto && !personal && !lock && !highOrders.length) { this.permitSchedule(session, schedule, cause!); return allowDispatch(); }
    // The owner clicked 「交给 heya」 under a task's report for this very command (handoff.ts):
    // that click is the approval, once, in the turn it started.
    const handed = !merge && !push && !auto?.hard && !startAuto && !unregisteredAgyTool(tool) && session.logical === 'main' && typeof input.command === 'string'
      ? store.useHandoff(store.inFlightAgentRequests('main').map(request => request.requestId), input.command.trim(), now()) : undefined;
    if (handed !== undefined && !highOrders.length) {
      if (toggle) return this.switches.permit(session, toggle, switchTurn, 'handoff');
      if (close) this.permitClose(session.id, close.id);
      if (schedule) this.permitSchedule(session, schedule, cause!);
      this.step(session.logical, { summary: say().taskStepHandoff(handed, shownTool(tool, input)) });
      return { decision: 'allow', via: 'app' };
    }
    const scanned = personal ? personalLabel(personal.seats, personal.findings) : auto?.rules.includes('aiw-state-write') ? '改写 aiw 状态目录' : undefined;
    let label = match && scanned ? `${match.label}；${scanned}` : match?.label ?? scanned
      ?? (review === 'delete' || review === 'both' ? say().approvalProgramDelete : review === 'script' ? say().approvalBrowserScript : review === 'review' ? (lock ? say().approvalLockedReview : say().approvalReviewFailed) : say().approvalGuardLabel);
    // Keep the old interruption path for a turn still held by a synchronous card.
    const open = store.openAgentInterrupt(session.logical);
    if (open) return await waitForInterrupt(this.deps, open.batchId, signal);
    if (existing?.status === 'pending') return waiting();
    if (startAuto && !signal.aborted && ownerAskedForAutopilot(store, startAuto, cwd)) {
      this.autopilotStarts.grant(session, startAuto, this.switches.turn(session), now());
      return { decision: 'allow' };
    }
    if (!auto?.hard && !signal.aborted && !match && !personal && highOrders.length && !browserReview(guard, tool, input, typeof payload.cwd === 'string' ? payload.cwd : session.cwd)
      && reuseOrderApprovals(store, orderCheck.orders, callId, now(), String(input.command))) return allowDispatch();
    let feishuWhy: string | undefined, deleteWhy: string | undefined;
    const feishuContext: FeishuSendContext = { cwd: typeof input.workdir === 'string' ? input.workdir : typeof payload.cwd === 'string' ? payload.cwd : session.cwd };
    const prepareWait = () => tool === 'Bash' && typeof input.command === 'string' && isTaskLogical(session.logical) && this.deps.feishuWait
      ? feishuWaitHook(this.deps.feishuWait, input.command, feishuContext, taskIdOf(session.logical), summary => this.step(session.logical, { summary }), this.deps.log, signal) : undefined;
    if (!existing && !auto?.hard && match?.id === FEISHU_SEND_RULE && !personal && !lock && !highOrders.length && this.deps.feishuSend && typeof input.command === 'string'
      && !matchGuard({ ...guard, rules: guard.rules.filter(rule => rule.id !== 'aiw-seat' && rule.id !== FEISHU_SEND_RULE) }, tool, input)) {
      const checkedAt = now();
      const result = await this.deps.feishuSend(input.command, session.logical, signal, feishuContext);
      let interrupted = store.openAgentInterrupt(session.logical) ?? store.agentInterruptSince(session.logical, checkedAt);
      const commit = result?.ok && !signal.aborted && !interrupted ? await prepareWait() : undefined;
      if (signal.aborted) return { ...deny(INVALID), result: 'disconnected' };
      interrupted ??= store.openAgentInterrupt(session.logical) ?? store.agentInterruptSince(session.logical, checkedAt);
      if (interrupted) return await waitForInterrupt(this.deps, interrupted.batchId, signal);
      if (result?.ok) {
        this.step(session.logical, { summary: result.summary ?? say().taskStepProjectSend(shownTool(tool, input)) });
        commit?.();
        return allowDispatch({ reviewed: true });
      }
      if (result) { label = `${label}；${result.why}`; feishuWhy = say().approvalFeishuHeld(result.why); }
    }
    let reviewPassed = false;
    if (!existing && !auto?.hard && (review === 'review' || review === 'delete') && !lock) {
      const started = Date.now(), reviewAt = now();
      const result = this.deps.review ? await reviewOperation(this.deps.review.model, this.deps.review.timeoutMs,
        () => review === 'delete' ? deleteReviewPrompt(store, session, input.command as string, typeof payload.cwd === 'string' ? payload.cwd : session.cwd) : reviewPrompt(store, session, input.command as string, now()), review !== 'delete' && isTaskLogical(session.logical), signal, review === 'delete' ? DELETE_POLICY : undefined) : { failed: 'error' as const };
      try { this.deps.log(JSON.stringify({ event: review === 'delete' ? 'delete-review' : 'browser-review', logical: session.logical,
        ...('failed' in result ? { failed: result.failed } : { risk: result.risk, decision: result.decision }), elapsedMs: Date.now() - started })); }
      catch { /* Logging never changes the decision. */ }
      if (signal.aborted) return { ...deny(INVALID), result: 'disconnected' };
      // A new owner message may arrive while the review is awaiting the model.
      const interrupted = store.openAgentInterrupt(session.logical) ?? store.agentInterruptSince(session.logical, reviewAt);
      if (interrupted) return await waitForInterrupt(this.deps, interrupted.batchId, signal);
      if (!('failed' in result) && result.decision === 'allow') {
        if (!auto || taskId === undefined || !autopilotOn(store.db, taskId)) {
          this.step(session.logical, { summary: say().taskStepReviewed(shownTool(tool, input)) });
          return allowDispatch({ reviewed: true });
        }
        reviewPassed = review === 'review' && result.risk === 'low';
      }
      if (review === 'delete') deleteWhy = deleteReviewLabel(result); else label = reviewLabel(result);
    }
    if (!existing && auto && taskId !== undefined) {
      const verifyAt = now(), privateRepo = await autopilotPrivateBranch(auto, cwd, !personal && !lock && !highOrders.length && !this.deps.remoteSession?.(session.logical), this.deps.githubLogin, this.deps.verifyRepositoryCommand);
      const interrupted = store.openAgentInterrupt(session.logical) ?? store.agentInterruptSince(session.logical, verifyAt);
      if (interrupted) return await waitForInterrupt(this.deps, interrupted.batchId, signal);
      const grant = activeAutopilotGrant(store, taskId, signal, auto, review, reviewPassed, !!personal, !!lock, highOrders.length, privateRepo);
      if (grant) {
        recordGrant(store.db, { taskId, at: now(), kind: grant.kind, rule: auto.rules[0] ?? 'browser-read', summary: cardSummary(tool, input), callId });
        if (schedule) this.permitSchedule(session, schedule, cause!);
        return allowDispatch({ via: 'autopilot' });
      }
    }
    if (highOrders.length) label = '高风险工作单：' + highOrders.map(order => '#' + order.id).join('、');
    const minutes = deferred ? undefined : Math.max(1, Math.round(guard.ttlMs / 60_000));
    // A locked task's cards stay in Heya, even while it is away: never Discord.
    const heya = lock !== undefined || (taskVia === 'app' && this.deps.appOnline?.() === true);
    const to = heya ? APP_OUTLET : isOwnerPrivate(outlet, this.deps) ? outlet : ownerUserId;
    const rule = guard.rules.find(rule => rule.id === match?.id);
    const card = approvalCard(tool, input, rule?.input, { deletionHit: review === 'delete' || review === 'both', cwd: typeof payload.cwd === 'string' ? payload.cwd : undefined });
    // Both apps draw `detail` inline with no expand: keep the full four sections off it.
    if (highOrders.length) { card.body = orderHighlights(highOrders, typeof input.command === 'string' ? input.command : ''); card.detail = card.body; }
    if (merge) card.detail = card.body = [merge.detail, await artifactReviewContext(store, session, payload, signal, merge.artifact), highOrders.length ? card.body : ''].filter(Boolean).join('\n');
    // Why in plain words: Discord names the rule and the App card is headed by it, so start at what the step does; work orders say the consequence and skip the summary that would repeat 做什么.
    const fallbackWhy = highOrders.length ? say().approvalOrderWhy : match?.id === 'unparseable' ? say().approvalUnparseable : undefined;
    const reason = (text: (rule: GuardRule) => string) => approvalWhy(rule ? [text(rule), feishuWhy].filter(Boolean).join('；')
      : deleteWhy ?? (review === 'both' ? say().approvalProgramDeleteWithBrowser : fallbackWhy), personal !== undefined, review === 'both' ? 'delete' : review || undefined, label);
    const why = reason(ruleWhy), appWhy = reason(ruleEffect);
    if (signal.aborted) return { ...deny(INVALID), result: 'disconnected' };
    existing ??= retry();
    if (existing?.status === 'pending') return waiting();
    const context = deferred || existing ? argsDigest({ checkedFlow: checkedFlow ?? null, admission: admitted?.digest ?? null, lock: lock ?? null,
      rule: match?.id ?? null, orders: orderCheck.orders.map(order => [order.id, order.version]), scan: scan?.action === 'pass' || scan?.action === 'approve' ? scan.digest : null, close: close?.children.map(child => child.id) ?? null }) : undefined;
    if (existing && (store.readMetadata(`approval-retry:${existing.id}`) as { context?: string } | undefined)?.context !== context) {
      store.voidApproval(existing.id, now());
      return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
    }
    const approval = existing ?? store.createApproval(callId, tool, input, to, guard.ttlMs, now(), () => {
      if (close) return closeMessage(close, minutes, why);
      if (schedule) return scheduleMessage(schedule, cause!, this.deps.timezone ?? defaultTimezone(), now(), minutes, why, isTaskLogical(session.logical) ? `任务 #${taskIdOf(session.logical)}` : 'heya');
      const who = isTaskLogical(session.logical) ? `任务 #${taskIdOf(session.logical)} ` : 'heya ';
      const head = card.title ? `${who.trimEnd()}：${card.title}` : `${who}请求执行（${label}）：`;
      const footer = `${minutes === undefined ? '审批不过期。' : `${minutes} 分钟内有效，过期自动拒绝。`}点按钮，或引用回复这条消息写「批准」/「拒绝，理由」。`;
      return `${head}\n${card.deletes ? card.deletes + '\n' : ''}为什么要批：${why}\n${card.body}\n${footer}`;
    }, { ...(schedule ? { summary: `${redact(schedule.title)} · ${scheduleRuleText(schedule.rule)}`, label, why: appWhy, splitMessage: true }
      : close ? { summary: say().approvalCloseSummary(close.id), why: appWhy } : { ...(highOrders.length ? {} : { summary: cardSummary(tool, input) }), label, why: appWhy }),
      ...(deferred ? { retry: { logical: session.logical, destination: outlet, context, ...(schedule ? { schedule: { ownerWords: cause!.ownerWords } } : {}), digest, command: retryPrompt(tool, input, cwd) } } : {}), preview: card.preview, detail: card.detail, ...(highOrders.length ? { splitMessage: true } : {}) });
    if (!existing) {
      bindOrderApproval(store.db, highOrders, approval.id);
      this.step(session.logical, { summary: schedule ? say().taskStepWaitSchedule : close ? say().taskStepWaitClose(close.id) : say().taskStepWaitTool(shownTool(tool, input)), approvalId: approval.id });
      if (deferred) return waiting();
    }
    const preparedWait = prepareWait();
    const expired = schedule ? scheduleRefused(true) : close ? closeExpired(close) : APPROVAL_EXPIRED;
    try {
      for (;;) {
        if (signal.aborted) { store.voidApproval(approval.id); return { ...deny(INVALID), result: 'disconnected' }; }
        const row = store.approval(approval.id);
        if (!row) return { ...deny(INVALID), result: 'missing' };
        // The task got new work after this close was asked for: the card no longer
        // says what the owner would be approving, so it goes, approved or not.
        if (close && (row.status === 'pending' || row.status === 'approved') && store.agentRequestSince(taskLogical(close.id), row.createdAt)) {
          store.voidApproval(approval.id, now());
          return { ...deny(closeSuperseded(close.id)), result: 'superseded' };
        }
        if (row.status === 'approved') {
          const consume = () => store.useApproval(approval.callId, tool, row.argsDigest === digest ? retryArgs : input, now());
          if (!(existing ? store.transaction(() => {
            if (store.readMetadata(usedKey) || !consume()) return false;
            store.metadata(usedKey, approval.id);
            return true;
          }) : consume())) return { ...deny(expired), result: 'expired' };
          const commit = preparedWait ? await preparedWait : undefined;
          if (preparedWait && (signal.aborted || (commit && (store.openAgentInterrupt(session.logical) ?? store.agentInterruptSince(session.logical, row.createdAt))))) {
            store.voidApproval(approval.id); return signal.aborted ? { ...deny(INVALID), result: 'disconnected' } : { ...deny(INTERRUPTED), result: 'interrupted' };
          }
          if (isTaskLogical(session.logical) && handsoffActive(store, taskIdOf(session.logical)) && !ordersUnchanged(store, orderCheck.orders)) return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
          if (checkedFlow !== undefined) {
            const again = readFlow(String(input.command), payload.cwd);
            if (!again || 'reason' in again || JSON.stringify(again.texts) !== checkedFlow) return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
          }
          if (admitted && dispatch?.seats) {
            const currentLock = isTaskLogical(session.logical) ? taskLock(store.db, taskIdOf(session.logical)) : undefined;
            const currentLocked = currentLock && dispatchLockSeats(this.deps, taskIdOf(session.logical), currentLock);
            const task = isTaskLogical(session.logical) ? store.agentTask(taskIdOf(session.logical)) : undefined;
            const again = admitDispatch(this.deps, session, String(input.command), dispatch.seats,
              dispatch.flow ? readFlow(String(input.command), payload.cwd) : undefined, task, currentLock, currentLocked, typeof payload.cwd === 'string' ? payload.cwd : session.cwd);
            if ('reason' in again || again.digest !== admitted.digest || JSON.stringify(currentLock) !== JSON.stringify(lock)) return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
            admitted = again;
          }
          if (scan?.action === 'pass' || scan?.action === 'approve') {
            const again = this.scanDispatch(session, input.command, payload.cwd, scan.seats, dispatch?.flow ? readFlow(String(input.command), payload.cwd) : undefined, admitted, orderCheck.orders.length > 0);
            if (again.action !== 'approve' && again.action !== 'pass' || again.digest !== scan.digest) return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
          }
          if (highOrders.length && isTaskLogical(session.logical) && handsoffActive(store, taskIdOf(session.logical))
            && !store.transaction(() => grantOrderApproval(store.db, approval.id, highOrders))) return { ...deny(DISPATCH_CHANGED), result: 'dispatch-changed' };
          if (startAuto) this.autopilotStarts.grant(session, startAuto, this.switches.turn(session), now());
          if (close) this.permitClose(session.id, close.id);
          if (schedule) this.permitSchedule(session, schedule, resumedSchedule ?? cause!, !!resumedSchedule);
          const via = store.approvalVia(approval.id);
          if (toggle) return this.switches.permit(session, toggle, switchTurn, via === 'app' || via === 'discord' ? via : channelOf(to));
          if (merge) grantMerge(store, session.id, merge.binding, merge.task, now());
          commit?.();
          return allowDispatch({ via: via === 'app' || via === 'discord' ? via : channelOf(to) });
        }
        if (existing) return { ...deny(INVALID), result: 'replayed' };
        if (row.status === 'rejected') {
          const reason = store.approvalReason(approval.id);
          if (schedule) return { ...deny(scheduleRefused(false, reason)), result: 'rejected' };
          if (close) return { ...deny(closeRejected(close, reason)), result: 'rejected' };
          return { ...deny(reason ? `${OWNER_REJECTED}。${callName()}的理由（${callName()}的原话，按它调整做法）：${reason}` : OWNER_REJECTED), result: 'rejected' };
        }
        if (row.status !== 'pending') {
          const interrupt = store.agentInterruptSince(session.logical, row.createdAt);
          if (!interrupt) return { ...deny(expired), result: 'expired' };
          return await waitForInterrupt(this.deps, interrupt.batchId, signal);
        }
        if (row.expiresAt <= now()) { store.expireApproval(approval.id, now()); continue; }
        try { await delay(this.deps.pollMs ?? 250, undefined, { signal }); }
        catch { /* Aborted: handled at the top of the loop. */ }
      }
    } catch (error) {
      try { store.voidApproval(approval.id); } catch { /* The store may be closing. */ }
      throw error;
    }
  }
}
