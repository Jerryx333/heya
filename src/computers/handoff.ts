import { clearTaskSafeguard, safeguardResumeKey, taskSafeguard } from '../store/task-safeguards.ts';
import { applyRemoteReport, applyRemoteSafeguardRefusal, refuseForSafeguard } from './handoff-report.ts';
export { retag } from './handoff-report.ts';
import { enqueueTaskReply, taskSendGate, type TaskSendGate } from './outbound.ts';
import { handsoffOn } from '../agent/handsoff-flag.ts';
import { verifiedPromptAllow } from '../team/prompt-seats.ts';
import type { TaskAllow } from '../agent/tasks.ts';
import { hostPrompt, inboxFiles, repoSyncFields, validRepoSyncPeers, withFiles } from './handoff-prompt.ts';
export { inboxFiles } from './handoff-prompt.ts';
import { askCall, askCard, askDeadline, askExpired, settleTopicsAtClose, questionTables, questionAtOrigin, answerStandInQuestions, sweepHostedQuestions, questionAnswerAtHost } from './handoff-asks.ts';
import { BackgroundStateGate } from './handoff-liveness.ts';
import { undoTables, applyUndoEnvelope } from './task-undo.ts';
import { resolveName } from '../agents/aliases.ts';
import { outgoingSeat, legacySelectionKey } from './seat-identity.ts';
import { privateTask } from '../security/privacy-state.ts';
import { bindLocalTask, taskMeteredOk } from '../models/task-local.ts';
import { say } from '../l10n/index.ts';
import { liveModels } from '../models/runtime.ts';
import { choiceKey, parseSelection, selectionKey } from '../models/identity.ts';
import type { Selection } from '../models/types.ts';
import { privateWork, privacyOptions } from '../team/context.ts';
import { resolveSelection } from '../models/bindings.ts';
import { taskOutboundText } from '../security/task-privacy.ts';
// A task moved whole to another computer (docs/design/computers.md「整单搬家」).
//
// Where it started (the origin) keeps a stand-in row: an ordinary task whose `machine`
// is `peer:<device>`. The router never starts a session for it (router.ts hands it here);
// what the owner sends it goes out as envelopes, and what comes back lands through the
// store's own paths — reports by reportAgentTask, plans by setTaskPlan, approval cards by
// createApproval — so Heya shows it like any task.
//
// Where it runs (the host) it is an ordinary task of that heya, started from the origin's
// first request (with local dispatch advice), run by that
// heya's own router, guard and seats. Its reports, plan, status and approval cards go back.
//
// Every message rides outbox.ts: written with the change, at least once, applied once.
import { refuseTaskPin, taskPin } from '../store/task-pins.ts';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { homedir } from 'node:os';
import type { Store } from '../store/index.ts';
import { nativeTaskPinned } from '../store/native-state.ts';
import { taskLogical, type AgentTask } from '../store/agent-tasks.ts';
import { homeRelative } from './home-path.ts';
import { tellParent } from '../agent/task-family.ts';
import { markTaskOwnerDispatch, taskOwnerDispatch } from '../store/task-owner-dispatch.ts';
import { reportImages, reportOutputs } from './report-outputs.ts';
import { mirrorTaskPlan } from '../store/task-plans.ts';
import { APP_OUTLET } from '../channels/outlet.ts';
import { redact } from '../security/redact.ts';
import type { TaskEvent, TaskScreen } from '../agent/provenance.ts';
import type { GuardFile, GuardRule } from '../agent/guard.ts';
import { policyField, policyOf } from './handoff-policy.ts';
import { takeSynced as takePauses } from './sync-take.ts';
import { canSend, compatibility, kindInfo } from './compatibility.ts';
import { applyUnsupported, receiveUnknown, partitionEnvelopes, logInvalidEnvelope } from './unsupported.ts';
import { dropOwed, enqueue, fits, flush, receive, seen, type Envelope } from './outbox.ts';
import { clearForwarded, markForwardedAnswered, markForwardedDelivered, recordForwarded, redeliverForwarded, resolveForwarded } from './forwarded.ts';
import { QUIET_MS } from './where.ts';
import { runHostedActions } from './handoff-actions.ts';
import { hostedTaskState } from './hosted-wait.ts';
import { applyStateSnapshot } from './handoff-delivery.ts';
import { handoffTables } from './handoff-tables.ts';
import { effectiveStoredDestination } from '../store/task-destinations.ts';
import { pickKey } from '../agents/catalog.ts';
import { applySelectionRefused, storedSelection } from './selection-refused.ts';
import { applyOwnerWrite, ownerWritten } from './owner-writes.ts';
import { resumePrompt } from './move.ts';
import { ensureTaskSteps, remoteTaskStep, type TaskStep } from './task-progress.ts';
import { taskBackgroundInDb } from '../agent/task-background.ts';
import { deliveryReportIds, revokeDeliveryMisreport } from '../agent/delivery.ts';
import type { PeerReply } from './routes.ts';

import { isPeerMachine, PEER, peerMachine, peerOf } from './machine.ts';
import { heyaBin, repoSyncBin } from '../agent/tasks.ts';
export { isPeerMachine, peerMachine, peerOf };


export type HandoffDeps = {
  store: Store;
  heyaHome: string;
  home?: string; // File export boundary; defaults to the OS user's home.
  now: () => number;
  // Sends envelopes to a computer; answers the ids it stored (peer.ts session, POST /api/computer/inbox).
  send: (peer: string, envelopes: Envelope[]) => Promise<string[]>;
  // Host side: where a task from another computer works, and how the router hears of new work.
  taskDir: () => string;
  poke: () => void;
  taskAction: (id: number, action: 'stop' | 'close' | 'reopen' | 'interrupt', cascade: boolean) => Promise<unknown>;
  queueNow?: (requestId: string, automatic?: boolean) => Promise<unknown>;
  outlet: () => string;
  kinds: readonly string[];
  log: (line: string) => void;
  // Read lazily: the progress collector is created after the computers layer.
  featuresOf?: (peer: string) => readonly string[] | undefined;
  judgeProtocol?: typeof compatibility;
  peerStatus?: (peer: string) => import('./types.ts').ComputerStatus | undefined;
  status?: () => import('./types.ts').ComputerStatus;
  taskStep?: (logical: string) => TaskStep | null;
  // Apply through the same admission/session-switch path as the task model menu.
  switchSeat?: (id: number, input: { seat: unknown; model?: unknown; effort?: unknown }) => { error: string } | { changed: boolean };
  // A computer's name as the owner knows it (the directory), for the words a task reads.
  nameOf?: (device: string) => string | undefined;
  // A task the owner is moving (move.ts): what is queued for it waits instead of going out.
  moving?: (task: number) => boolean;
  // This heya's guard file (its live guard.json), sent with each task it moves: both rule sets judge it there.
  policy?: () => GuardFile | undefined;
};

export { policyField } from './handoff-policy.ts';

export class Handoff {
  private readonly deps: HandoffDeps;
  private readonly canQueue: TaskSendGate;
  private readonly activityGate = new BackgroundStateGate();
  private flushing?: Promise<void>;
  private readonly startTries = new Map<string, number>();
  // Start envelopes naming an Agent this computer has no account for and will not put on its main (startHosted): refused at once.
  private readonly unmatched = new Map<string, string>();
  constructor(deps: HandoffDeps) {
    this.deps = deps;
    this.canQueue = taskSendGate(deps.store, deps.peerStatus ?? (() => undefined), deps.now, peer => deps.featuresOf?.(peer), deps.judgeProtocol);
    handoffTables(deps.store); questionTables(deps.store); ensureTaskSteps(deps.store); undoTables(deps.store);
    // A restart says every hosted task's state once more: a pair that fell out of step before
    //  (the origin's stand-in still running, the snapshot here sent and recorded as idle) is put
    // right by the first sweep, not only when the next message, action or report comes.
    deps.store.prepare('UPDATE computer_hosted SET sent=NULL WHERE epoch>=0').run();
  }

  taskStep(logical: string): TaskStep | null { return remoteTaskStep(this.deps.store, logical); }

  // ---- origin --------------------------------------------------------------------

  // The router's turn for a stand-in task: what the owner queued goes to the computer
  // running it. The requests are done here once written to the outbox; the answer comes
  // back as a report.
  forward(task: AgentTask): void {
    const { store, now } = this.deps;
    if (taskSafeguard(store.db, task.id)) return;
    if (!task.selection && nativeTaskPinned(store, task)) return;
    if (!isPeerMachine(task.machine) || this.deps.moving?.(task.id)) return;
    const peer = peerOf(task.machine);
    const seat = outgoingSeat(store, task.seat, task.id);
    const queued = store.queuedAgentRequests(taskLogical(task.id));
    if (!queued.length) return;
    const status = this.deps.peerStatus?.(peer), features = status ? status.features ?? [] : this.deps.featuresOf?.(peer);
    const away = store.prepare('SELECT epoch, remote FROM computer_away WHERE task=?').get(task.id) as { epoch: number; remote: number | null } | undefined;
    if (!away && task.selection && features !== undefined && (!status || (this.deps.judgeProtocol ?? compatibility)(status) === 'compatible') && !canSend(features, 'start-exact')) {
      this.takeBack(task, 'computer-old'); return;
    }
    const initial = `${taskLogical(task.id)}:1`;
    const needsStart = !away && (queued[0]?.requestId === initial || store.agentRequest(initial)?.status === 'withdrawn');
    store.transaction(() => {
      for (const [index, request] of queued.entries()) {
        const first = index === 0 && needsStart;
        if (!this.canQueue(peer, { task: task.id, epoch: away?.epoch ?? 0, kind: first ? task.selection ? 'start-exact' : 'start' : 'message',
          selection: task.selection ? JSON.parse(task.selection) : undefined })) return;
        const content = taskOutboundText(store, taskLogical(task.id), request.content, task.seat ?? undefined);
        if (first) {
          store.prepare('INSERT OR IGNORE INTO computer_away(task,peer,epoch,at,selection) VALUES (?,?,0,?,?)').run(task.id, peer, now(), task.selection ?? null);
          const start = { task: task.id, epoch: 0, kind: task.selection ? 'start-exact' : 'start', ...(task.selection ? { selection: JSON.parse(task.selection), privateWork: privateTask(store, task.id) || privateWork(request.originalText ?? content, false, false, privacyOptions(store)), meteredOk: taskMeteredOk(store, task.id) } : {}), title: task.title, kindOf: task.kind, model: task.model, effort: task.effort,
            seat: seat, allow: task.allow, ownerDispatch: taskOwnerDispatch(store, task.id), prompt: content, inbox: store.inboxDir, files: inboxFiles(store.inboxDir, content),
            heyaBin, repoSync: repoSyncBin, ...repoSyncFields(content, this.deps.heyaHome, peer, this.deps.nameOf?.(peer)), ...homeRelative(task.cwd), ...policyField(this.deps.policy, store, task.id), titlePending: !!task.titlePending,
            // The owner's own first words (the App's new task): there, the task may act on them as on later ones (ledger.ts cause).
            ...(request.origin === 'owner' || request.originalText != null ? { owner: true } : {}),
            ref: request.requestId, originalText: request.originalText == null ? null : taskOutboundText(store, taskLogical(task.id), request.originalText) };
          const envelope = enqueue(store.db, peer, fits(start) ? start : { ...start, files: [] }, now());
          recordForwarded(store.db, task.id, request.requestId, envelope, request.createdAt);
        } else {
          const resumeKey = safeguardResumeKey(request.requestId);
          const safeguardSource = store.readMetadata(resumeKey);
          const message = { ...(typeof safeguardSource === 'string' ? { safeguardSource } : {}), task: task.id, epoch: away?.epoch ?? 0, kind: 'message', ref: request.requestId, text: content, owner: request.origin === 'owner', ownerDispatch: taskOwnerDispatch(store, task.id), inbox: store.inboxDir,
            ...(request.origin === 'owner' && request.originalText != null ? { originalText: taskOutboundText(store, taskLogical(task.id), request.originalText) } : {}),
            ...(task.selection ? { selection: JSON.parse(task.selection) } : task.seat ? { selection: { seat: seat, model: task.model, effort: task.effort } } : {}), files: inboxFiles(store.inboxDir, content) };
          const envelope = enqueue(store.db, peer, fits(message) ? message : { ...message, files: [] }, now());
          recordForwarded(store.db, task.id, request.requestId, envelope, request.createdAt);
          if (safeguardSource !== undefined) store.prepare('DELETE FROM metadata WHERE key=?').run(resumeKey);
        }
        // Its lifecycle here is as before; how far it got there is computer_forwarded's.
        store.prepare("UPDATE agent_requests SET status='answered', updatedAt=? WHERE requestId=? AND status='queued'").run(now(), request.requestId);
      }
      store.prepare("UPDATE agent_tasks SET status='running', updatedAt=? WHERE id=? AND status IN ('idle','running')").run(now(), task.id);
    });
    this.kick();
  }

  // The owner changed a stand-in's exact model in Heya: heard there now, not only with the next message (a start
  // not sent yet carries it). `meteredOk`: a yes for this switch alone; an older computer ignores it and refuses.
  select(task: AgentTask, selection: Selection, meteredOk = false): void {
    const { store, now } = this.deps;
    if (!isPeerMachine(task.machine) || this.deps.moving?.(task.id)) return;
    const away = store.prepare('SELECT epoch, selection FROM computer_away WHERE task=?').get(task.id) as { epoch: number; selection: string | null } | undefined;
    if (!away || !this.canQueue(peerOf(task.machine!), { task: task.id, epoch: away.epoch, kind: 'selection' })) return;
    store.transaction(() => {
      // What it ran before this choice, for a refusal from a computer that cannot say what it runs.
      store.prepare('UPDATE computer_away SET prev_selection=?, selection=? WHERE task=?').run(away.selection, JSON.stringify(selection), task.id);
      enqueue(store.db, peerOf(task.machine!), { task: task.id, epoch: away.epoch, kind: 'selection', selection, ...(meteredOk ? { meteredOk: true } : {}) }, now());
    });
    this.kick();
  }

  // Stop, close, interrupt, reopen of a stand-in: said to the computer running it; the
  // stand-in follows what it reports back.
  action(task: AgentTask, action: 'stop' | 'close' | 'reopen' | 'interrupt'): { status: string } {
    const { store, now } = this.deps;
    const away = store.prepare('SELECT epoch FROM computer_away WHERE task=?').get(task.id) as { epoch: number } | undefined;
    if (!this.canQueue(peerOf(task.machine!), { task: task.id, epoch: away?.epoch ?? 0, kind: 'action' })) return { status: task.status };
    store.transaction(() => {
      // Words still being judged go first, as they would on this Mac's own tasks.
      if (action === 'close' || action === 'stop') settleTopicsAtClose(store, task.id, now());
      const safeguard = action === 'reopen' ? taskSafeguard(store.db, task.id) : undefined;
      enqueue(store.db, peerOf(task.machine!), { task: task.id, epoch: away?.epoch ?? 0, kind: 'action', action,
        ...(safeguard ? { safeguardSource: safeguard.source } : {}) }, now());
      store.prepare('UPDATE computer_task_steps SET waitReason=NULL WHERE task=?').run(task.id);
      // Closing is the owner's to see at once; the host's word confirms it.
      if (action === 'close' || action === 'stop') store.prepare('UPDATE agent_tasks SET status=?, updatedAt=?, closedAt=? WHERE id=?')
        .run(action === 'close' ? 'closed' : 'stopped', now(), now(), task.id);
      if ((action === 'close' || action === 'stop') && task.parent) tellParent(store, task, action === 'close' ? 'closed' : 'stopped', '', now());
      if (action === 'reopen') clearTaskSafeguard(store, task.id);
      if (action === 'reopen') store.prepare("UPDATE agent_tasks SET status='idle', closedAt=NULL, updatedAt=? WHERE id=?").run(now(), task.id);
    });
    this.kick();
    return { status: store.agentTask(task.id)?.status ?? task.status };
  }

  // Decided approval cards that stand in for another computer's: their answer goes back.
  private answerAsks(): void {
    const { store, now } = this.deps;
    const rows = store.prepare(`SELECT k.approval, k.peer, k.remote, k.task, a.status, COALESCE(w.epoch, 0) AS epoch FROM computer_asks k JOIN approvals a ON a.id=k.approval
      LEFT JOIN computer_away w ON w.task=k.task WHERE k.answered=0 AND a.status IN ('approved','rejected','expired')`).all() as { approval: string; peer: string; remote: string; task: number; status: string; epoch: number }[];
    for (const row of rows) store.transaction(() => {
      if (!this.canQueue(row.peer, { task: row.task, epoch: row.epoch, kind: 'answer' })) return;
      enqueue(store.db, row.peer, { task: row.task, epoch: row.epoch, kind: 'answer', approval: row.remote, decision: row.status === 'approved' ? 'approve' : 'reject' }, now());
      store.prepare('UPDATE computer_asks SET answered=1 WHERE approval=?').run(row.approval);
    });
  }

  // What a host sent about a stand-in.
  private applyAtOrigin(from: string, e: Envelope): void {
    const { store, now } = this.deps;
    const task = store.agentTask(e.task);
    // Only the computer it went to speaks for a stand-in, and only for the latest move (move.ts).
    if (!task || task.machine !== peerMachine(from)) return;
    const away = store.prepare('SELECT epoch, refused FROM computer_away WHERE task=?').get(task.id) as { epoch: number; refused: string | null } | undefined;
    if (away?.refused === 'computer-old') return;
    if (away && e.epoch !== away.epoch) return;
    if (e.kind === 'started') store.prepare('UPDATE computer_away SET remote=? WHERE task=?').run(Number(e.remote), task.id);
    else if (e.kind === 'refused') this.takeBack(task, String(e.reason ?? 'refused'));
    else if (e.kind === 'message-refused') {
      if (typeof e.ref === 'string') {
        store.prepare('INSERT OR IGNORE INTO computer_done(task,ref) VALUES (?,?)').run(task.id, e.ref);
        // Explicitly failed: it frees a halfway slot and stops counting as undelivered.
        markForwardedAnswered(store.db, task.id, [e.ref], now());
      }
      if (e.safeguarded === true) { applyRemoteSafeguardRefusal(this.deps, task, from, e); return; }
      if (taskSafeguard(store.db, task.id)) return;
      store.reportAgentTask(`computer:${from}:${e.id}`, [], task.id, '任务在那台电脑上已经关闭，这条消息没有执行。点重新打开后再发送。', 'uncertain', now(), 'error');
    }
    else if (e.kind === 'selection-refused') applySelectionRefused(store, task, from, e, now());
    else if (e.kind === 'undo') applyUndoEnvelope(store, e, now());
    else if (e.kind === 'report') applyRemoteReport(this.deps, task, from, e);
    else if (e.kind === 'state') {
      // In order only: a state sent before a later one never undoes it.
      const seq = Number(e.seq), last = (store.prepare('SELECT stateSeq FROM computer_away WHERE task=?').get(task.id) as { stateSeq: number } | undefined)?.stateSeq ?? 0;
      if (!Number.isSafeInteger(seq) || seq <= last) return;
      store.prepare('UPDATE computer_away SET stateSeq=? WHERE task=?').run(seq, task.id);
      // A turn that ended there may still have commands and agents running: they show here as on
      // a task that ran here. Only running and idle snapshots carry them.
      applyStateSnapshot(store, task.id, from, e, now());
      if (Array.isArray(e.plan) && e.plan.length) mirrorTaskPlan(store.db, task.id, e.plan, now());
      if (task.titlePending && typeof e.title === 'string' && e.title.trim() && e.title.length <= 200)
        store.prepare('UPDATE agent_tasks SET title=?, titlePending=NULL WHERE id=? AND titlePending=1').run(redact(e.title.trim()), task.id);
      const status = String(e.status ?? '');
      // Closed or stopped here by the owner stays so until reopened here (action 'reopen').
      const ownerEnded = (task.status === 'closed' || task.status === 'stopped') && (status === 'running' || status === 'idle');
      // Words still being judged here go in first, as words sent just before would: kept in the timeline.
      if ((status === 'closed' || status === 'stopped') && status !== task.status && !ownerEnded) settleTopicsAtClose(store, task.id, now());
      if (['running', 'idle', 'closed', 'stopped'].includes(status) && status !== task.status && !ownerEnded)
        store.prepare('UPDATE agent_tasks SET status=?, updatedAt=?, closedAt=? WHERE id=?').run(status, now(), status === 'closed' || status === 'stopped' ? now() : null, task.id);
      // A task another started, ended there: the one that started it hears (task-family.ts; once, 收工 told it already).
      if ((status === 'closed' || status === 'stopped') && status !== task.status && !ownerEnded && task.parent) tellParent(store, { ...task, status }, status, '', now());
    } else if (e.kind === 'delivery-corrected') {
      // The computer running the task recovered a delivery misreport. Its
      // correction is applied here only after this task's machine and epoch were
      // checked above, and only to the report its sources name: a replay or a
      // later error is never hit. Without sources (an older peer) the old
      // "latest report is a delivery error" rule stands. It never reopens a
      // stopped or closed task.
      const sources = Array.isArray(e.sources) ? e.sources.filter((source): source is string => typeof source === 'string' && source.length > 0) : [];
      revokeDeliveryMisreport(store, task.id, sources.length ? deliveryReportIds(sources) : undefined, now());
    } else if (e.kind === 'owner-write' && e.what === 'decision') applyOwnerWrite(store, from, e, now());
    else if (e.kind === 'owner-write' && e.what === 'memory' && !ownerWritten(store, from, e)) throw new Error('memory card missing');
    else if (e.kind === 'ask-ended') {
      const card = store.prepare('SELECT approval FROM computer_asks WHERE peer=? AND remote=? AND task=?').get(from, String(e.approval), task.id) as { approval: string } | undefined;
      if (!card) return;
      store.prepare('UPDATE computer_asks SET answered=1 WHERE approval=?').run(card.approval);
      const rows = store.prepare("SELECT id, status FROM approvals WHERE id=? AND status='pending'").all(card.approval) as { id: string; status: string }[];
      if (rows.length) { store.prepare("UPDATE approvals SET status='expired' WHERE id=?").run(card.approval); store.endApprovals(rows, 'voided', 'system', now()); }
    } else if (e.kind === 'question' || e.kind === 'question-ended') { questionAtOrigin(store, from, task.id, e, now());
    } else if (e.kind === 'ask') {
      // The card itself was made before this transaction (askCard).
      const card = store.approvalForCall(askCall(from, task.id, e));
      // Not made (askCard failed or refused it): sent again, never acked without its card.
      if (!card) { if (/^[0-9a-f]{32}$/.test(String(e.approval)) && !askExpired(e, now())) throw new Error('approval card missing'); return; }
      store.prepare('INSERT OR IGNORE INTO computer_asks(approval,peer,remote,task) VALUES (?,?,?,?)').run(card.id, from, String(e.approval), task.id);
    }
  }

  // A host refused the task (full, too old): it runs here after all, from its first words.
  takeBackUnsentStart(peer: string, e: Envelope): void {
    const { store } = this.deps, task = store.agentTask(e.task);
    const away = store.prepare('SELECT epoch, remote, refused FROM computer_away WHERE task=?').get(e.task);
    if (task?.machine === peerMachine(peer) && away?.epoch === e.epoch && away.remote === null && away.refused === null)
      this.takeBack(task, 'computer-old');
  }

  private takeBack(task: AgentTask, reason: string): void {
    const { store, now } = this.deps;
    const away = store.prepare('SELECT epoch, COALESCE(since, at) AS at FROM computer_away WHERE task=?').get(task.id) as { epoch: number; at: number } | undefined, epoch = away?.epoch ?? 0;
    clearForwarded(store.db, task.id);
    store.prepare("UPDATE agent_tasks SET machine=NULL, status=CASE WHEN status='running' THEN 'idle' ELSE status END, updatedAt=? WHERE id=?").run(now(), task.id);
    // The owner named that computer: its first words do not run here instead. It stops, saying why.
    if (task.selection || epoch === 0 && taskPin(store.db, task.id)) {
      store.prepare('UPDATE computer_away SET refused=? WHERE task=?').run(reason, task.id);
      refuseTaskPin(store.db, task.id, reason, now());
      if (task.selection) store.reportAgentTask(`exact-refused:${task.id}:${epoch}`, [], task.id, say().taskExactRefused(this.deps.nameOf?.(peerOf(task.machine!)) ?? peerOf(task.machine!), reason), 'uncertain', now(), 'error');
      if (task.selection) {
        bindLocalTask(store, store.agentTask(task.id)!, this.deps.heyaHome, now(), true);
        store.setAgentTaskStatus(task.id, 'stopped', now());
      }
      this.deps.log(`computers: task ${task.id} refused by ${peerOf(task.machine!)} (${reason}); the owner named it, so it stops`);
      void this.deps.taskAction(task.id, 'stop', true).catch(error => this.deps.log(`computers: task ${task.id} stop failed: ${(error as Error).message}`));
      this.deps.poke();
      return;
    }
    // Its first start, or a move that carried its first words whole (move.ts toPeer,: consumed then, never run
    // here): its words go again, here, whole. Else a move: from the resume point, as a move back would.
    const first = store.agentRequest(`${taskLogical(task.id)}:1`);
    if (epoch === 0 || (away && first?.status === 'answered' && first.updatedAt >= away.at)) store.prepare("UPDATE agent_requests SET status='queued', updatedAt=? WHERE logical=? AND status='answered' AND requestId NOT LIKE 'task-report:%'").run(now(), taskLogical(task.id));
    else store.sendAgentTask(task.id, resumePrompt(store, store.agentTask(task.id)!, this.deps.nameOf?.(peerOf(task.machine!)) ?? peerOf(task.machine!).slice(0, 8), away?.at), now());
    store.prepare('UPDATE computer_away SET refused=? WHERE task=?').run(reason, task.id);
    this.deps.log(`computers: task ${task.id} refused by ${peerOf(task.machine!)} (${reason}); runs here`);
    this.deps.poke();
  }

  // ---- host ----------------------------------------------------------------------

  private hosted(origin: string, originTask: number): { task: number; epoch: number } | undefined {
    return this.deps.store.prepare('SELECT task, epoch FROM computer_hosted WHERE origin=? AND originTask=? AND epoch>=0').get(origin, originTask) as { task: number; epoch: number } | undefined;
  }

  // A copy the task left (move.ts): closed here, kept as hosted (so this main session hears
  // nothing of it) under no task of the origin's, and what it says goes nowhere.
  private retire(task: number, barrier?: number, queueClose = true): void {
    const { store } = this.deps;
    const row = store.prepare('SELECT origin, originTask, epoch FROM computer_hosted WHERE task=? AND epoch>=0').get(task) as { origin: string; originTask: number; epoch: number } | undefined;
    if (row) {
      store.prepare('INSERT OR REPLACE INTO computer_retired(task,origin,originTask) VALUES (?,?,?)').run(task, row.origin, row.originTask);
      this.bar(row.origin, row.originTask, barrier ?? row.epoch + 1);
    }
    store.prepare('UPDATE computer_hosted SET epoch=-1, originTask=-task WHERE task=?').run(task);
    const status = store.agentTask(task)?.status;
    if (queueClose && (status === 'running' || status === 'idle')) store.prepare('INSERT INTO computer_actions(task,action) VALUES (?,?)').run(task, 'close');
    this.kick();
  }

  // Copies of an origin's task below this epoch never start or speak again (stop, abandon).
  private bar(origin: string, originTask: number, epoch: number): void {
    this.deps.store.prepare(`INSERT INTO computer_barriers(origin,originTask,epoch) VALUES (?,?,?)
      ON CONFLICT(origin, originTask) DO UPDATE SET epoch=MAX(epoch, excluded.epoch)`).run(origin, originTask, epoch);
  }
  private barrier(origin: string, originTask: number): number {
    return (this.deps.store.prepare('SELECT epoch FROM computer_barriers WHERE origin=? AND originTask=?').get(origin, originTask) as { epoch: number } | undefined)?.epoch ?? 0;
  }

  // The hook server's `policy`: the rules a hosted task brought along.
  policyFor(logical: string): GuardRule[] | undefined {
    const task = /^task:([1-9]\d*)$/.exec(logical)?.[1];
    if (!task) return undefined;
    const row = this.deps.store.prepare('SELECT policy FROM computer_hosted WHERE task=?').get(Number(task)) as { policy: string | null } | undefined;
    // One taken before the rules came along (review P7-2): judged by this computer's alone, as it was, not a card for every call.
    if (row && !row.policy) return [];
    try { return row?.policy ? JSON.parse(row.policy) as GuardRule[] : undefined; } catch { return []; }
  }

  // POST /api/computer/stop: close every copy of the task below `epoch`, for a move (move.ts).
  // True only once each such copy here is closed; a copy that never came is barred from starting.
  async stop(from: string, body: unknown): Promise<PeerReply> {
    const b = body as { task?: unknown; epoch?: unknown };
    if (!Number.isSafeInteger(b?.task) || !Number.isSafeInteger(b?.epoch)) return { status: 400, body: { error: 'invalid' } };
    const { store } = this.deps;
    const originTask = b.task as number, epoch = b.epoch as number;
    const live = this.hosted(from, originTask);
    if (live && live.epoch >= epoch) return { status: 200, body: { stopped: false, error: 'stale' } };
    store.transaction(() => { if (live) this.retire(live.task, epoch, false); else this.bar(from, originTask, epoch); });
    const copies = (store.prepare('SELECT task FROM computer_retired WHERE origin=? AND originTask=?').all(from, originTask) as { task: number }[]).map(row => row.task);
    const open = () => copies.filter(task => { const status = store.agentTask(task)?.status; return status !== 'closed' && status !== 'stopped' && status !== undefined; });
    for (const task of open()) { try { await this.deps.taskAction(task, 'close', false); } catch { /* looked at below */ } }
    const left = open();
    // Not closed yet: closed later all the same (runActions), and the origin asks again before it moves.
    for (const task of left) if (!store.prepare('SELECT 1 FROM computer_actions WHERE task=? AND action=?').get(task, 'close')) store.prepare('INSERT INTO computer_actions(task,action) VALUES (?,?)').run(task, 'close');
    return { status: 200, body: { stopped: left.length === 0 } };
  }

  // A new task from another computer. createAgentTask holds its own transaction, so this
  // runs before the inbox's; the mapping goes in that same transaction (`inside`), so a
  // resend finds it. `started` and the envelope's id are the inbox's (applyAtHost).
  // What a task from another computer may run as here: never the native runtime, named or by default
  // (the first kind is this computer's main Agent's, which may be it). Native tasks start only where they run.
  private get hostKinds(): string[] { return this.deps.kinds.filter(kind => kind !== 'native-api'); }
  private startHosted(from: string, e: Envelope): void {
    const { store, now } = this.deps;
    if (e.kind !== 'start-exact' && (!this.hostKinds.length || typeof e.kindOf === 'string' && !this.hostKinds.includes(e.kindOf))) return;
    const before = this.hosted(from, e.task);
    if ((before && before.epoch >= e.epoch) || e.epoch < this.barrier(from, e.task) || policyOf(e) === null || !validRepoSyncPeers(e)) return;
    // The task moved away and back (move.ts): the old copy is closed, its words go nowhere.
    if (before) store.transaction(() => this.retire(before.task));
    {
      let kind = typeof e.kindOf === 'string' && this.hostKinds.includes(e.kindOf) ? e.kindOf : this.hostKinds[0]!;
      let exactBinding;
      const selection = e.kind === 'start-exact' ? parseSelection(e.selection) : null;
      if (e.kind === 'start-exact') {
        if (!selection) { this.unmatched.set(e.id, 'model-missing'); return; }
        const live = liveModels(store, this.deps.heyaHome, this.deps.status?.());
        const hostBindings = live.bindings.filter(b => this.hostKinds.includes(live.catalog[b.pick.agent]!.runner));
        const sameModel = (b: { selection: { model: { ns: string; id: string } } }) => choiceKey(b.selection.model) === choiceKey(selection.model);
        if (!hostBindings.some(sameModel) && live.bindings.some(sameModel)) { this.unmatched.set(e.id, 'unsupported-kind'); return; }
        const resolved = resolveSelection(hostBindings, selection, { meteredOk: e.meteredOk === true,
          makerOf: live.makerOf, lockMakers: Array.isArray(e.lockMakers) ? e.lockMakers as string[] : undefined });
        if ('refuse' in resolved) { this.unmatched.set(e.id, resolved.refuse); return; }
        exactBinding = resolved.binding;
        kind = live.catalog[exactBinding.pick.agent]!.runner;
        if (!this.hostKinds.includes(kind)) { this.unmatched.set(e.id, 'unsupported-kind'); return; }
      }
      // The owner's own project, by its place under home, when this computer has it too ( likewise); else a directory of its own.
      const same = typeof e.home === 'string' && !e.home.split('/').includes('..') ? join(homedir(), e.home) : undefined;
      const dir = same && existsSync(same) && statSync(same).isDirectory() ? same : join(this.deps.taskDir(), `${from.slice(2, 10)}-${e.task}`);
      mkdirSync(dir, { recursive: true });
      const meteredYes = exactBinding?.billing === 'metered' && e.meteredOk === true; // landed on a metered account, as applyExactSelection
      const handsOff = handsoffOn(this.deps.heyaHome);
      let allow: TaskAllow | undefined;
      if (typeof e.allow === 'string') {
        try { const parsed = JSON.parse(e.allow); if (parsed && typeof parsed === 'object') allow = parsed; } catch { /* Missing or old dispatch list. */ }
      }
      // No list from the origin: this computer's defaults apply, so the prompt names none (DeepSeek 评审).
      const shownAllow = allow && verifiedPromptAllow(store, allow);
      type Lead = { seat: string | null; kind: string; model: string | null; effort: string | null };
      const create = ({ seat, kind, model, effort }: Lead) => store.createAgentTask({ title: String(e.title ?? `#${e.task}`).slice(0, 200), cwd: dir, kind, model,
        effort, outlet: this.deps.outlet(), seat, ...(selection ? { selection: JSON.stringify(selection) } : {}),
        allow: typeof e.allow === 'string' ? e.allow : null, handsOff, via: 'peer', titlePending: e.titlePending === true,
        inside: id => { if (e.ownerDispatch === true) markTaskOwnerDispatch(store, id);
          // The owner's yes to metered billing is this task's, here too: a reopen rebinds by it (as tasks.ts does).
          if (meteredYes) store.metadata(`task-metered:${id}`, true);
          store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at,policy,selection) VALUES (?,?,?,?,?,?,?)').run(id, from, e.task, e.epoch, now(), policyOf(e),
          selection ? JSON.stringify(selection) : typeof e.seat === 'string' ? JSON.stringify({ seat: e.seat, model: typeof e.model === 'string' ? e.model : null, effort: typeof e.effort === 'string' ? e.effort : null }) : null); } },
        () => hostPrompt(e, this.deps.nameOf?.(from) ?? '另一台电脑', join(this.deps.heyaHome, 'computers', 'inbox'), now(), shownAllow, dir, handsOff), now());
      const seat = exactBinding ? pickKey(exactBinding.pick) : typeof e.seat === 'string' ? e.seat : null;
      let created;
      try { created = create({ seat, kind,
        model: exactBinding ? exactBinding.pick.model : typeof e.model === 'string' ? e.model : null,
        effort: exactBinding ? exactBinding.selection.effort : typeof e.effort === 'string' ? e.effort : null }); }
      catch (error) {
        if (!/^task-agent-/.test((error as Error).message)) throw error;
        this.unmatched.set(e.id, 'model-missing'); return;
      }
      // Its first words the owner's (forward): as for a later message, so a turn on them may start a task there (ledger.ts).
      // The ref is kept for every start, the owner's or heya's: its report's `done` names it, and the
      // origin answers that request there and stores the round's destination on it.
      if (typeof e.ref === 'string' && e.ref.length <= 200) {
        const first = `${taskLogical(created.id)}:1`;
        if (e.owner === true) store.prepare("UPDATE agent_requests SET origin='owner', provenance=?, originalText=? WHERE requestId=?").run(JSON.stringify({ kind: 'owner' }), typeof e.originalText === 'string' ? e.originalText : e.prompt as string, first);
        store.prepare('INSERT OR IGNORE INTO computer_heard(task,ref,request) VALUES (?,?,?)').run(created.id, e.ref, first);
      }
      this.deps.log(`computers: task ${created.id} started for ${from.slice(0, 8)} #${e.task}`);
    }
  }

  // An exact task's model choice for its next turn: switched here, or said back as refused (false; its words
  // still run, applyAtHost). Metered only by a `selection` envelope's yes (not a message's), kept as the task's.
  private applyExactSelection(from: string, hosted: { task: number; epoch: number }, e: Envelope): boolean {
    const { store, now } = this.deps;
    const current = storedSelection(store.agentTask(hosted.task)?.selection)
      ?? storedSelection((store.prepare('SELECT selection FROM computer_hosted WHERE task=?').get(hosted.task) as { selection: string | null } | undefined)?.selection);
    const selection = parseSelection(e.selection);
    if (!selection) {
      enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'selection-refused', ref: e.ref, reason: 'invalid', ...(current ? { selection: current } : {}) }, now());
      return false;
    }
    if (current && selectionKey(selection) === selectionKey(current)) return true;
    const live = liveModels(store, this.deps.heyaHome, this.deps.status?.());
    const resolved = resolveSelection(live.bindings.filter(b => this.hostKinds.includes(live.catalog[b.pick.agent]!.runner)), selection, { makerOf: live.makerOf, meteredOk: e.kind === 'selection' && e.meteredOk === true });
    const result = 'refuse' in resolved ? { error: resolved.refuse }
      : !this.hostKinds.includes(live.catalog[resolved.binding.pick.agent]!.runner) ? { error: 'unsupported-kind' }
      : this.deps.switchSeat?.(hosted.task, { seat: pickKey(resolved.binding.pick), model: resolved.binding.pick.model, effort: selection.effort });
    if (!result || 'error' in result) {
      // What it runs now, so the origin can put its row back, and the choice refused, so a later one is not undone.
      enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'selection-refused', ref: e.ref,
        reason: result && 'error' in result ? result.error : 'unavailable', ...(current ? { selection: current } : {}), rejected: selection }, now());
      return false;
    }
    store.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify(selection), hosted.task);
    store.prepare('UPDATE computer_hosted SET selection=? WHERE task=?').run(JSON.stringify(selection), hosted.task);
    if ('binding' in resolved && resolved.binding.billing === 'metered') store.metadata(`task-metered:${hosted.task}`, true);
    return true;
  }

  private applyAtHost(from: string, e: Envelope): void {
    const { store, now } = this.deps;
    const hosted = this.hosted(from, e.task);
    // Started outside this transaction (startHosted); not acked until it is. Said again on a resend.
    if (e.kind === 'start' || e.kind === 'start-exact') {
      if (e.kind !== 'start-exact' && (!this.hostKinds.length || typeof e.kindOf === 'string' && !this.hostKinds.includes(e.kindOf))) {
        enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'refused', reason: 'unsupported-kind' }, now()); return;
      }
      // Barred (it moved on before this came): nothing to start, nothing to say.
      if (!hosted && e.epoch < this.barrier(from, e.task)) return;
      if (!validRepoSyncPeers(e)) {
        if (!hosted || hosted.epoch < e.epoch) enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'refused', reason: 'start-failed' }, now());
        return;
      }
      // Without the origin's rules it would run by this computer's alone: not taken (an older heya, a broken guard file).
      if (!hosted && policyOf(e) === null) {
        this.deps.log(`computers: refused task ${e.task} from ${from} (policy): ${e.policy === undefined ? 'missing guard file' : 'unparseable guard file'}`);
        enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'refused', reason: 'policy' }, now());
        return;
      }
      // Could not start: tried again with each resend; after a few, refused, so the origin runs it itself.
      if (!hosted) {
        // No account for it here but one billed by use: said at once, nothing to try again (startHosted).
        const unmatched = this.unmatched.get(e.id);
        if (unmatched) { this.unmatched.delete(e.id); enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'refused', reason: unmatched }, now()); return; }
        const tries = (this.startTries.get(e.id) ?? 0) + 1;
        this.startTries.set(e.id, tries);
        if (tries < 5) throw new Error('task not started');
        this.startTries.delete(e.id);
        enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'refused', reason: 'start-failed' }, now());
        return;
      }
      enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'started', remote: hosted.task }, now());
      return;
    }
    // The task moved on while this computer was away (move.ts `--confirm`).
    if (e.kind === 'abandon') { if (hosted && e.epoch > hosted.epoch) this.retire(hosted.task, e.epoch); else this.bar(from, e.task, e.epoch); return; }
    if (!hosted || e.epoch !== hosted.epoch) return;
    // A choice alone: switched between turns, no words to run. A task not exact has nothing to change.
    if (e.kind === 'selection') {
      if (store.agentTask(hosted.task)?.selection && e.selection !== undefined) this.applyExactSelection(from, hosted, e);
      return;
    }
    if (e.kind === 'message') {
      const safeguard = taskSafeguard(store.db, hosted.task);
      // An accepted reopen is durable but the router has yet to apply it.
      if (safeguard && store.prepare("SELECT 1 FROM computer_actions WHERE task=? AND action='reopen' AND safeguardSource=?").get(hosted.task, safeguard.source))
        throw new Error('Task reopen pending');
      if (safeguard && (e.owner !== true || e.safeguardSource !== safeguard.source)) {
        refuseForSafeguard(store, this.canQueue, from, e, safeguard, now());
        return;
      }
      // A turn may start and finish between two sweeps: the snapshot is idle before and
      // after, so none was sent and the origin's stand-in stayed running. Saying it once after
      // each message lets the origin hear how the turn it just sent ended.
      store.prepare('UPDATE computer_hosted SET sent=NULL WHERE task=?').run(hosted.task);
      const exactTask = store.agentTask(hosted.task)?.selection;
      if (exactTask && e.selection !== undefined) {
        // Refused (said back with what it runs): the words still run on the model here; dropping
        // them left the task stuck with every later message carrying the same refused choice.
        this.applyExactSelection(from, hosted, e);
      } else if (e.selection !== undefined) {
        const selection = e.selection as Record<string, unknown> | null;
        const invalid = !selection || typeof selection !== 'object' || Array.isArray(selection)
          || typeof selection.seat !== 'string' || !selection.seat
          || !(selection.model === null || typeof selection.model === 'string')
          || !(selection.effort === null || typeof selection.effort === 'string');
        const key = invalid ? null : JSON.stringify({ seat: selection!.seat, model: selection!.model, effort: selection!.effort });
        const previous = (store.prepare('SELECT selection FROM computer_hosted WHERE task=?').get(hosted.task) as { selection: string | null }).selection;
        const same = !invalid && previous && legacySelectionKey(store, JSON.parse(previous)) === legacySelectionKey(store, selection as { seat: string; model: unknown; effort: unknown });
        if (invalid || !same) {
          const result = invalid ? { error: 'invalid' } : this.deps.switchSeat?.(hosted.task, selection as { seat: string; model: string | null; effort: string | null });
          if (!result || 'error' in result) {
            const reason = result && 'error' in result ? result.error : 'unavailable';
            this.deps.log(`computers: task ${hosted.task} model switch refused: ${reason}`);
            enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'selection-refused', ref: e.ref, reason }, now());
            store.prepare('UPDATE computer_hosted SET sent=NULL WHERE task=?').run(hosted.task);
            return; // Terminal rejection: let close/stop and a later corrected choice through.
          }
          store.prepare('UPDATE computer_hosted SET selection=? WHERE task=?').run(key, hosted.task);
        }
      }
      // Stamped where it was written (the owner's header, the attachment lines): queued as it is.
      // The owner's words still release a hold here, as sendAgentTask's own do.
      const text = withFiles(join(this.deps.heyaHome, 'computers', 'inbox'), e, now());
      if (safeguard && ['running', 'idle'].includes(store.agentTask(hosted.task)?.status ?? '')) clearTaskSafeguard(store, hosted.task);
      if (e.owner === true) store.releaseAgentQueue(taskLogical(hosted.task), now());
      // Which request here carries it (sendAgentTask names it by turn): its report tells the origin it was done.
      const turns = store.agentTask(hosted.task)?.turns ?? 0;
      const batch = e.owner === true ? store.inFlightAgentRequests(taskLogical(hosted.task)) : [];
      if (!store.sendAgentTask(hosted.task, text, now())) {
        // A reopen acked ahead of it is still to run (runActions): wait for it. Otherwise the task
        // closed or stopped here before the origin heard; holding this envelope would hold every
        // later one of the task, the owner's reopen among them. Tell the origin instead.
        if (store.prepare("SELECT 1 FROM computer_actions WHERE task=? AND action='reopen'").get(hosted.task)) throw new Error('Task message not queued');
        enqueueTaskReply(store, this.canQueue, from, { task: e.task, epoch: e.epoch, kind: 'message-refused', ref: e.ref }, now());
        return;
      }
      if (e.owner === true || e.ownerDispatch === true) markTaskOwnerDispatch(store, hosted.task);
      // Keep 's authenticated current-owner identity without stamping already
      // rendered text a second time. Historical dispatch authority alone is not a turn.
      const requestId = `${taskLogical(hosted.task)}:${turns + 1}`;
      if (e.owner === true) store.prepare("UPDATE agent_requests SET origin='owner', provenance=?, originalText=? WHERE requestId=?")
        .run(JSON.stringify({ kind: 'owner' }), typeof e.originalText === 'string' ? e.originalText : text, requestId);
      if (batch.length && batch.every(item => item.status === 'sent') && store.hasPendingAgentDecisions(now(), taskLogical(hosted.task)))
        store.interruptAgentTurn(store.agentRequest(requestId)!, batch[0]!.batchId!, now());
      if (typeof e.ref === 'string' && e.ref.length <= 200)
        store.prepare('INSERT OR IGNORE INTO computer_heard(task,ref,request) VALUES (?,?,?)').run(hosted.task, e.ref, `${taskLogical(hosted.task)}:${turns + 1}`);
    }
    // Only a card of this task that went there from here (computer_asked).
    else if (e.kind === 'question-answer' || e.kind === 'question-dropped') questionAnswerAtHost(store, hosted.task, e, now());
    else if (e.kind === 'answer') {
      if (!store.prepare('SELECT 1 FROM computer_asked WHERE approval=? AND task=?').get(String(e.approval), hosted.task)) return;
      store.decideAppApproval(String(e.approval), e.decision === 'approve' ? 'approve' : 'reject', undefined, now());
    }
    else if (e.kind === 'queue-now' && typeof e.ref === 'string') {
      const heard = store.prepare('SELECT request FROM computer_heard WHERE task=? AND ref=?').get(hosted.task, e.ref);
      if (heard && this.deps.queueNow) {
        store.prepare("INSERT INTO computer_actions(task,action,requestId) VALUES (?,?,?)").run(hosted.task, e.automatic === true ? 'auto-queue-now' : 'queue-now', heard.request!);
        this.kick();
      }
    }
    else if (e.kind === 'action' && ['stop', 'close', 'reopen', 'interrupt'].includes(String(e.action))) {
      const safeguard = e.action === 'reopen' ? taskSafeguard(store.db, hosted.task) : undefined;
      if (safeguard && e.safeguardSource !== safeguard.source) {
        refuseForSafeguard(store, this.canQueue, from, e, safeguard, now());
        return;
      }
      // Kept until done (runActions): an acked action is never only in memory.
      store.prepare('INSERT INTO computer_actions(task,action,safeguardSource) VALUES (?,?,?)').run(hosted.task, String(e.action), safeguard?.source ?? null);
      // The origin changed its own row at once (reopen, stop); this one may not change at all,
      // so say the snapshot once after the action too.
      store.prepare('UPDATE computer_hosted SET sent=NULL WHERE task=?').run(hosted.task);
      this.kick();
    }
  }

  // store.taskReportRelays: a hosted task's report of any kind goes back to where it started,
  // with the images it names, and to no main session here. Called inside the report's own
  // savepoint: the envelope commits or rolls back with it.
  relay(task: AgentTask, content: string, status: 'answered' | 'uncertain', event: TaskEvent, screen?: TaskScreen,
    reason?: import('../store/agent-requests.ts').AgentUncertainReason, source?: string, startExit?: boolean): boolean {
    const { store, now } = this.deps;
    const row = store.prepare('SELECT origin, originTask, epoch FROM computer_hosted WHERE task=?').get(task.id) as { origin: string; originTask: number; epoch: number } | undefined;
    if (!row) return false;
    if (row.epoch < 0) return true;
    if (!this.canQueue(row.origin, { task: row.originTask, epoch: row.epoch, kind: 'report' }, 'hold')) return true;
    // The report and the turn's ending may both fall between two sweeps: with the same
    // idle snapshot before and after, none would be sent and the origin's stand-in stayed running.
    // The report joins the snapshot as owed; the next sweep says the current state once more.
    store.prepare('UPDATE computer_hosted SET sent=NULL WHERE task=?').run(task.id);
    const images = event === 'report' ? reportImages(task.id, content, this.deps.home, this.deps.heyaHome) : [];
    // The origin's words answered here so far: a move from there leaves them out of its resume point (move.ts).
    const done = (store.prepare("SELECT h.ref FROM computer_heard h JOIN agent_requests r ON r.requestId=h.request WHERE h.task=? AND r.status='answered' LIMIT 200").all(task.id) as { ref: string }[]).map(r => r.ref);
    for (const ref of done) store.prepare('DELETE FROM computer_heard WHERE task=? AND ref=?').run(task.id, ref);
    // `source` is what the origin records the report under, so a later delivery
    // correction can name that very report.
    // Send the effective destination with the report; older origins use its words.
    const said = effectiveStoredDestination(store.db, task.id, store.agentTaskHasOpenSchedule(task.id),
      taskBackgroundInDb(store.db, task, now()).some(item => item.service !== true), now());
    const safeguard = event === 'error' ? taskSafeguard(store.db, task.id) : undefined;
    const report = { ...(safeguard ? { safeguardExplanation: safeguard.explanation, safeguardCyber: safeguard.cyber } : {}), task: row.originTask, epoch: row.epoch, kind: 'report', at: now(), text: content, status, event, ...(screen ? { screen } : {}),
      ...(startExit ? { startExit: true } : {}), remote: task.id, images, done, ...(reason === 'delivery' ? { delivery: true } : {}), ...(source ? { source } : {}),
      ...(said ? { destination: { value: said.destination, note: said.note, item: said.item } } : {}) };
    // Preserve the image fallback, then spend only the remaining envelope budget.
    const base = fits({ ...report, outputs: [] }) ? report : { ...report, images: [] };
    const outputs = event === 'report' ? reportOutputs(task.id, content, base, this.deps.home, this.deps.heyaHome) : [];
    enqueue(store.db, row.origin, { ...base, outputs }, now());
    this.kick();
    return true;
  }

  // A hosted task's delivery misreport was corrected here: the origin may
  // undo its own display of it, after checking this task's machine and epoch. The
  // envelope carries the epoch; `from` is the machine it comes from.
  deliveryCorrected(taskId: number, sources: string[]): void {
    const { store, now } = this.deps;
    const row = store.prepare('SELECT origin, originTask, epoch FROM computer_hosted WHERE task=? AND epoch>=0').get(taskId) as
      { origin: string; originTask: number; epoch: number } | undefined;
    if (!row) return;
    store.transaction(() => {
      enqueueTaskReply(store, this.canQueue, row.origin, { task: row.originTask, epoch: row.epoch, kind: 'delivery-corrected', remote: taskId, sources }, now());
    });
    this.kick();
  }

  // Each hosted task's plan, status and new approval cards, when they changed.
  private sweepHosted(): void {
    const { store, now } = this.deps;
    const rows = store.prepare('SELECT h.task, h.origin, h.originTask, h.epoch, h.sent, t.status, t.title, t.titlePending FROM computer_hosted h JOIN agent_tasks t ON t.id=h.task WHERE h.epoch>=0')
      .all() as { task: number; origin: string; originTask: number; epoch: number; sent: string | null; status: string; title: string; titlePending: number | null }[];
    for (const row of rows) {
      // The title once the task named itself there (`heya task title`).
      const state = JSON.stringify(hostedTaskState(store, row, this.deps.taskStep, this.deps.status?.().name ?? '本机', now()));
      if (this.activityGate.ready(row.task, state, row.sent, now())) store.transaction(() => {
        if (!this.canQueue(row.origin, { task: row.originTask, epoch: row.epoch, kind: 'state' })) return;
        store.prepare('UPDATE computer_hosted SET sent=?, stateSeq=stateSeq+1 WHERE task=?').run(state, row.task); this.activityGate.sent(row.task, now());
        const { stateSeq } = store.prepare('SELECT stateSeq FROM computer_hosted WHERE task=?').get(row.task) as { stateSeq: number };
        // Full snapshots supersede unsent snapshots; reports and approvals stay queued.
        dropOwed(store.db, row.origin, row.originTask, ['state']);
        enqueue(store.db, row.origin, { task: row.originTask, epoch: row.epoch, kind: 'state', seq: stateSeq, ...JSON.parse(state) }, now());
      });
    }
    // New approval cards of hosted tasks, with what Heya shows on them here.
    const byTask = new Map(rows.map(row => [row.task, row]));
    const asks = store.prepare(`SELECT a.id, a.callId, a.tool, a.preview, a.createdAt, a.expiresAt FROM approvals a WHERE a.status='pending' AND a.callId LIKE 'agent:%'
      AND NOT EXISTS (SELECT 1 FROM computer_asked k WHERE k.approval=a.id)`).all() as { id: string; callId: string; tool: string; preview: string; createdAt: number; expiresAt: number }[];
    for (const ask of asks) {
      const task = store.taskOfCall(ask.callId), row = task === undefined ? undefined : byTask.get(task);
      if (!row) continue;
      const out = store.prepare("SELECT json_extract(data,'$.approval') AS card FROM conversation_events WHERE key=? AND kind='out'").get(`out:approval:${ask.id}`) as { card: string | null } | undefined;
      const card = out?.card ? JSON.parse(out.card) as Record<string, unknown> : {};
      const words = Object.fromEntries(['summary', 'why', 'command', 'detail', 'label'].flatMap(key => typeof card[key] === 'string' ? [[key, card[key]]] : []));
      const expiresAt = askDeadline(ask.expiresAt, ask.createdAt, this.deps.peerStatus?.(row.origin)?.features ?? this.deps.featuresOf?.(row.origin), this.deps.policy?.()?.ttlMs);
      store.transaction(() => {
        if (!this.canQueue(row.origin, { task: row.originTask, epoch: row.epoch, kind: 'ask' })) return;
        enqueue(store.db, row.origin, { task: row.originTask, epoch: row.epoch, kind: 'ask', approval: ask.id, tool: ask.tool, preview: ask.preview, ...words, at: ask.createdAt, expiresAt }, now());
        store.prepare('INSERT INTO computer_asked(approval,task,at) VALUES (?,?,?)').run(ask.id, row.task, now());
      });
    }
    // Cards answered or gone here: the stand-in card there goes too (the owner may answer either).
    const ended = store.prepare(`SELECT k.approval, h.origin, h.originTask, h.epoch FROM computer_asked k JOIN computer_hosted h ON h.task=k.task
      JOIN approvals a ON a.id=k.approval WHERE k.ended=0 AND a.status!='pending' AND h.epoch>=0`).all() as { approval: string; origin: string; originTask: number; epoch: number }[];
    for (const row of ended) store.transaction(() => {
      if (!this.canQueue(row.origin, { task: row.originTask, epoch: row.epoch, kind: 'ask-ended' })) return;
      enqueue(store.db, row.origin, { task: row.originTask, epoch: row.epoch, kind: 'ask-ended', approval: row.approval }, now());
      store.prepare('UPDATE computer_asked SET ended=1 WHERE approval=?').run(row.approval);
    });
  }

  // ---- both ----------------------------------------------------------------------

  // POST /api/computer/inbox: envelopes from another computer, either role.
  inbox(from: string, body: unknown): PeerReply {
    const envelopes = (body as { envelopes?: unknown })?.envelopes;
    if (!Array.isArray(envelopes) || envelopes.length > 200) return { status: 400, body: { error: 'invalid' } };
    const { store, now } = this.deps;
    const [valid, invalid] = partitionEnvelopes(envelopes as Envelope[]);
    // Those that hold a transaction of their own, before the inbox's (each is made once by its own key).
    for (const e of valid) if (!seen(store.db, from, e.id) && (e.kind === 'start' || e.kind === 'start-exact' || e.kind === 'ask' || (e.kind === 'owner-write' && e.what === 'memory'))) {
      try {
        if (e.kind === 'start' || e.kind === 'start-exact') this.startHosted(from, e);
        else if (e.kind === 'ask') askCard(store, from, e, now());
        else if (store.agentTask(e.task)?.machine === peerMachine(from)) applyOwnerWrite(store, from, e, now());
      } catch (error) { this.deps.log(`computers: could not start task ${e.task} from ${from}: ${(error as Error).message}`); }
    }
    const switches = takePauses(store, from, valid), stored = [...switches.stored, ...receive(store.db, fn => store.transaction(fn), from, [...switches.rest, ...invalid], now(), e => {
      if (logInvalidEnvelope(from, e, this.deps.log)) return;
      const info = kindInfo(e.kind);
      if (!info) receiveUnknown(store, from, e, now(), this.deps.featuresOf?.(from), this.deps.log, this.canQueue);
      else if (e.kind === 'unsupported') applyUnsupported(store, from, e, now(), this.deps.log);
      else if (info.direction === 'host') this.applyAtHost(from, e);
      else this.applyAtOrigin(from, e);
    })];
    for (const row of store.prepare('SELECT task,request,ref FROM computer_heard').all())
      store.prepare('INSERT OR IGNORE INTO computer_undo_refs VALUES (?,?,?)').run(row.task!, row.request!, row.ref!);
    if (stored.length) this.deps.poke();
    return { status: 200, body: { stored, pauses: switches.stored } }; // switches go by version, not seen ids; an older heya names none (pause-sync.ts)
  }

  tick(): Promise<void> {
    this.flushing ??= (async () => {
      try { await runHostedActions(this.deps, this.canQueue); this.answerAsks(); answerStandInQuestions(this.deps.store, this.deps.now(), this.canQueue); this.sweepHosted(); sweepHostedQuestions(this.deps.store, this.deps.now(), this.canQueue);
        redeliverForwarded(this.deps, this.canQueue);
        await flush(this.deps.store.db, this.deps.send, undefined, this.deps.now(), undefined,
          (_peer, ids) => markForwardedDelivered(this.deps.store.db, ids, this.deps.now())); }
      catch (error) { this.deps.log(`computers: handoff round failed: ${(error as Error).message}`); }
      finally { this.flushing = undefined; }
    })();
    return this.flushing;
  }
  private readonly statusPulls = new Map<string, number>();
  refreshHostedAfterGap(peer: string): void {
    const now = this.deps.now(), previous = this.statusPulls.get(peer);
    this.statusPulls.set(peer, now);
    // The constructor already queues the restart sweep. The first pull establishes contact.
    if (previous !== undefined && now - previous > QUIET_MS) this.refreshHosted(peer);
  }
  refreshHosted(peer: string): void {
    this.deps.store.prepare('UPDATE computer_hosted SET sent=NULL WHERE origin=? AND epoch>=0 AND sent IS NOT NULL').run(peer);
    this.kick();
  }
  resolveForwarded(id: string, action: 'retry' | 'drop') {
    return resolveForwarded(this.deps.store, id, action, this.deps.now(), this.canQueue);
  }
  retryDelivery(): void {
    // An active round may already have read the due rows. Follow it with a fresh round.
    void (this.flushing ? this.flushing.then(() => this.tick()) : this.tick());
  }
  private kick(): void { queueMicrotask(() => { void this.tick(); }); }
}
