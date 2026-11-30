import { agyContextTokens, agyActualModel, isAgyTranscript } from './runners/agy-transcript.ts';
import { agyFault } from './runners/agy-fault.ts';
import { refreshAgyQuota, agyResetAt } from './runners/agy-quota.ts';
import { isWindows, privateFiles } from '../platform/index.ts';
import { continuation, continuedEnd, queueContinuation, noteContinuationSent } from '../store/agent-continues.ts';
import { noteTurnAnswer, recordTurnFault } from '../store/seat-faults.ts';
import { say } from '../l10n/index.ts';
import { zh } from '../l10n/zh.ts';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { redact, rememberSecret } from '../security/redact.ts';
import { taskLock, type AgentRequest, type AgentSession, type Store } from '../store/index.ts';
import { alertNotice, claudeFault } from './claude-auth.ts';
import { hashAgentToken } from './token.ts';
import { contextUsageIn, HANDOFF_OUTLET, handoffRequestId, transcriptTail } from './rotation.ts';
import { recordCodexLimits } from './codex-limits.ts';
import { claimSubmittedDeliveries, correctDeliveryRecovery, deliveryMarkersForSession, hasDeliveryMarkers } from './delivery.ts';
import { finishAgentPrompt } from '../store/agent-sessions.ts';
import { withoutDeliveryMarkers } from '../store/agent-deliveries.ts';
import { claudeStopRefusal, isTranscriptPath, NO_TEXT_REPLY, settleTurn, stopSource, trailReport, turnNotes, turnOutcome, turnToolCalls } from './transcript.ts';
import { moveToFallback, takeOver, turnActs } from './main-takeover.ts';
import { claudeCodeFault } from './provider-fault.ts';
import { faultWhat, stopTask } from './task-stop.ts';
import { stopForSafeguard } from './task-safeguards.ts';
import { invalidatedSafeguardedSession, safeguardedLogical } from '../store/task-safeguards.ts';
import { closeTurn, isTaskLogical, taskIdOf } from './tasks.ts';
import { parseBackground } from './background.ts';
import { claudeStopBackground } from './claude-background.ts';
import { claimStartPrompt, ensureStartPromptTable, startPromptReported } from './start-batch.ts';

// `claude`: how a session on the owner's Claude account fares.
export type IngestDeps = { windows?: boolean; now(): number; log(line: string): void; defaultDestination(logical: string): string; claude?: ClaudeDeps;
  // A task on another Mac recovered a delivery misreport: its correction goes back.
  deliveryRecovered?: ((taskId: number, sources: string[]) => void) | undefined };
const CLAUDE_NOTICE_MS = 6 * 3_600_000;
// metered: billed by use, and the owner has not said yes to it in this outage ( ④c2): asked about first.
export type FallbackSeat = { seat: string; kind: 'claude' | 'codex'; model: string | null; effort: string | null; label: string; metered: boolean };
export type ClaudeDeps = {
  // The session runs on the owner's Claude account, not on a local model or codex.
  account(session: AgentSession): boolean;
  // Where a turn that failed on Claude goes; undefined keeps the old way (the turn ends uncertain).
  fallback(session: AgentSession): FallbackSeat | undefined;
  // Its seat goes through a relay (an endpoint) rather than an API key straight ( ⑥a): only the words differ.
  relay?(session: AgentSession): boolean;
};
const events = new Set(['Stop', 'StopFailure', 'UserPromptSubmit', 'Notification', 'SessionStart', 'SessionEnd', 'SubagentStop']);
// Keep per-file backoff across scans without retaining closed stores or persisting paths.
const failures = new WeakMap<Store, Map<string, { count: number; handled?: number; nextRetry: number }>>();
class InvalidSpoolRecord extends Error {}
type RecordObject = Record<string, unknown>;
function object(value: unknown): value is RecordObject { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function promptIdOf(payload: RecordObject): string | undefined {
  return [payload.prompt_id, payload.turn_id].find((id): id is string => typeof id === 'string' && id.length > 0);
}
// A task notification opens a Claude turn without claiming an owner request.
function finishTaskNotification(store: Store, session: AgentSession, promptId: string | undefined, at: number): boolean {
  if (!promptId || session.activePromptId !== promptId || session.status !== 'active'
    || store.currentAgentSession(session.logical)?.id !== session.id) return false;
  finishAgentPrompt(store, session.id, session.startGen, promptId, Math.max(at, session.promptAt ?? at));
  store.prepare('UPDATE agent_sessions SET taskNotificationEndedAt=? WHERE id=?').run(at, session.id);
  const task = store.agentTask(taskIdOf(session.logical));
  if (task?.status === 'running' && !store.inFlightAgentRequests(session.logical).length)
    store.setAgentTaskStatus(task.id, 'idle', at);
  return true;
}
// A turn's end belongs to the batch only after its submission was confirmed.
// A batch sent with a delivery marker  must have both IDs: the submission's
// prompt/turn ID recorded on its requests, and the same one on the Stop. A batch
// handed over by a hook  carries no marker and is settled by its own session,
// even when one side has no ID.
function owns(store: Store, batch: readonly AgentRequest[], promptId: string, strict = false): boolean {
  if (!batch.length || !batch.every(request => request.status === 'sent')) return false;
  const recorded = batch[0].promptId;
  // Turn ends that must never release what they cannot name (an idle prompt, the
  //  binding, a record given up on) require both IDs, as they always did.
  if (strict) return promptId !== '' && recorded !== null && recorded === promptId;
  const batchId = batch[0].batchId;
  if (batchId === null) return false;
  // A batch heya typed into the terminal names itself by its marker.
  if (store.agentDeliveryMarkers(batchId).length > 0) return promptId !== '' && recorded !== null && recorded === promptId;
  // A hook's hand-over into the session's own turn  was never typed by heya.
  // With an ID it is named by that very turn; without one it may close only the
  // newest in-flight batch, never an older turn a later one ended.
  if (store.hookDeliveredBatch(batchId))
    return recorded === null ? store.newestInFlightAgentRequests(batch[0].logical)[0]?.batchId === batchId
      : promptId !== '' && recorded === promptId;
  // A batch sent before  has neither a marker nor a hook record: only both
  // IDs naming the same turn close it, the one case the upgrade window allows.
  // One side without an ID cannot claim it; the watch ends it uncertain when the
  // turn is over, so it never holds the queue.
  return promptId !== '' && recorded !== null && recorded === promptId;
}

// The in-flight batch is this session's handoff and the event is its turn.
function handoffTurn(store: Store, logical: string, promptId: string): boolean {
  const batch = store.inFlightAgentRequestsFor(logical, promptId || null);
  return owns(store, batch, promptId) && batch[0].destination === HANDOFF_OUTLET;
}

// A turn's transcript lookup: by prompt/turn ID when the hook gave one, else by
// the marker its user entry carries.
function turnOf(store: Store, batch: readonly AgentRequest[], promptId: string | null) {
  return { promptId, prompt: buildBatchPrompt(batch), ...(batch[0]?.batchId ? { deliveries: store.agentDeliveryMarkers(batch[0].batchId) } : {}) };
}
// Consult the refusal before any network continuation or account fallback.
function ingestSafeguard(store: Store, session: AgentSession, event: string, payload: RecordObject, sessionId: string, name: string, now: number): 'stopped' | 'unstored' | undefined {
  const logical = session.logical, promptId = promptIdOf(payload) ?? '';
  const batch = store.inFlightAgentRequestsFor(logical, promptId || null);
  const own = owns(store, batch, promptId) ? batch : [];
  const body = typeof payload.last_assistant_message === 'string' ? withoutDeliveryMarkers(payload.last_assistant_message) : '';
  if (session.status === 'ended' && !own.length) return;
  const detected = claudeStopRefusal(payload, event === 'StopFailure',
    turnOf(store, own, promptId || own[0]?.promptId || null), payload.transcript_path ?? session.transcriptPath);
  if (!detected) return;
  const source = event === 'StopFailure' ? `agent-failure:${name.slice(0, -5)}` : stopSource(sessionId, promptId, body);
  return stopForSafeguard(store, logical, source, own, detected, now, session.id) ? 'stopped' : 'unstored';
}

// Turn ends after a handoff prompt was sent belong to the handoff and stay internal.
function handoffStarted(store: Store, sessionRow: number): boolean {
  const request = store.agentRequest(handoffRequestId(sessionRow));
  return request !== undefined && request.status !== 'queued';
}

// A turn's end (or idle prompt) that names the prompt ID of the batch heya handed over
// and is waiting on: only the conversation that submitted it knows that ID.
// So is the prompt submission of the batch heya is typing into the session's own
// terminal: no other process gets that text (: after a stray --resume took
// the binding while the task was idle, the next turn would never be confirmed).
// Since  a submission names its batch by the delivery marker heya typed into
// it: the marker is checked for this session row and start generation, and a
// prompt carrying markers is never matched by its words.
function ownTurn(store: Store, session: AgentSession, event: string, payload: RecordObject): boolean {
  if (event === 'UserPromptSubmit') {
    if (typeof payload.prompt !== 'string') return false;
    // Only a submission carrying the batch's own marker is heya's.
    return hasDeliveryMarkers(payload.prompt) && deliveryMarkersForSession(store, session, payload.prompt).length > 0;
  }
  if (event !== 'Stop' && event !== 'StopFailure' && !(event === 'Notification' && payload.notification_type === 'idle_prompt')) return false;
  const promptId = promptIdOf(payload);
  return promptId !== undefined && owns(store, store.inFlightAgentRequestsFor(session.logical, promptId), promptId, true);
}

export function buildBatchPrompt(requests: readonly Pick<AgentRequest, 'content'>[]): string {
  return requests.map(request => request.content).join('\n\n');
}

function readRecord(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new InvalidSpoolRecord();
    const text = readFileSync(fd, 'utf8');
    try { return JSON.parse(text); }
    catch (error) { if (error instanceof SyntaxError) throw new InvalidSpoolRecord(); throw error; }
  } finally { closeSync(fd); }
}

// Failures in a row (about five minutes of backing off) before a record is set aside in spool/bad.
export const SPOOL_TRIES = 10;
const SPOOL_GAVE_UP = () => say().noticeSpoolFailed;
const SPOOL_TURN_LOST = 'Heya 这一轮结束了，但它的结束事件处理了 10 次都出错，已经挪到一边；结果未知，没有自动重做，需要的话请重发。';

export function ingestSpool(home: string, store: Store, deps: IngestDeps): void {
  const spool = join(home, 'agent', 'spool');
  let names: string[];
  try { names = readdirSync(spool).filter(name => !name.startsWith('.tmp-') && name.endsWith('.json')).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  // Made before the per-record transactions: a rollback must not take the start-note table.
  ensureStartPromptTable(store);
  let attempts = failures.get(store);
  if (!attempts) { attempts = new Map(); failures.set(store, attempts); }
  const paths = new Set(names.map(name => join(spool, name)));
  for (const path of attempts.keys()) if (!paths.has(path)) attempts.delete(path);
  for (const name of names) {
    const path = join(spool, name);
    if ((attempts.get(path)?.nextRetry ?? -Infinity) > deps.now()) break;
    // waitedMs: from the oldest of a batch going in being queued to the agent taking it, as the owner waits.
    let event = 'unknown', logical: string | undefined, length = 0, result = 'ignored', rebound = false, waitedMs: number | undefined;
    // For giving up: whether handling got as far as the database, and the prompt of the turn a Stop or StopFailure ends.
    let stored = false, turnEnd: string | undefined;
    const bad = (reason: string) => {
      const directory = join(spool, 'bad');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      privateFiles.protect(directory, 0o700);
      renameSync(path, join(directory, `${randomBytes(16).toString('hex')}.json`));
      attempts.delete(path);
      result = reason;
    };
    try {
      let record: unknown;
      try { record = readRecord(path); }
      catch (error) {
        if (error instanceof InvalidSpoolRecord || (error as NodeJS.ErrnoException).code === 'ELOOP') {
          bad('bad-record'); continue;
        }
        throw error;
      }
      if (object(record) && typeof record.event === 'string' && events.has(record.event)) event = record.event;
      if (!object(record) || record.v !== 1 || !events.has(event) || typeof record.token !== 'string' || !record.token
        || typeof record.receivedAt !== 'number' || !Number.isFinite(record.receivedAt)
        || (record.gen !== undefined && (typeof record.gen !== 'number' || !Number.isSafeInteger(record.gen) || record.gen < 1))) { bad('bad-record'); continue; }
      rememberSecret(record.token);
      const oversized = record.oversized === true;
      const payload = object(record.payload) ? record.payload : {};
      const invalid = record.invalid !== undefined || (record.oversized !== undefined && !oversized)
        || (oversized ? record.payload !== undefined : !object(record.payload))
        || (!oversized && (typeof payload.session_id !== 'string' || !payload.session_id
          || (event === 'Stop' && payload.last_assistant_message !== undefined && typeof payload.last_assistant_message !== 'string')
          || (event === 'UserPromptSubmit' && typeof payload.prompt !== 'string')));
      if ((event === 'Stop' || event === 'StopFailure') && typeof payload.last_assistant_message === 'string') length = payload.last_assistant_message.length;
      if (event === 'UserPromptSubmit' && typeof payload.prompt === 'string') length = payload.prompt.length;
      let rejected: string | undefined;
      if (!oversized && (event === 'Stop' || event === 'StopFailure')) turnEnd = promptIdOf(payload) ?? '';
      store.db.exec('BEGIN IMMEDIATE');
      stored = true;
      try {
        const session = store.agentSessionByTokenHash(hashAgentToken(record.token));
        if (!session) rejected = 'unknown-token';
        else {
          logical = session.logical;
          const taskClaude = session.kind === 'claude' && isTaskLogical(logical);
          const windowsClaude = (deps.windows ?? isWindows) && logical === 'main' && session.kind === 'claude';
          // Oversized hook input contains no payload, including session metadata.
          const sessionId = oversized ? session.sessionId ?? '' : payload.session_id as string;
          const mismatch = !oversized && event !== 'SessionStart' && session.sessionId !== null && session.sessionId !== sessionId;
          if (isTaskLogical(logical) && invalidatedSafeguardedSession(store, session.id)) rejected = 'safeguarded-session';
          else if (invalid) rejected = 'invalid-payload';
          else if (windowsClaude && (record.gen ?? 0) !== session.startGen) result = 'stale-start';
          // The turn heya is typing or waiting for is this session's own whatever ID it
          // carries: it is taken, and the session is bound back to its ID (a stray
          // start had taken the binding and 's reply was lost).
          else if (mismatch && ownTurn(store, session, event, payload)) {
            store.updateAgentSessionIds(session.id, { sessionId });
            rebound = true;
          } else if (mismatch) rejected = event === 'Stop' || event === 'StopFailure' ? 'session-mismatch:turn-end-dropped' : 'session-mismatch';
          // Only this start's SessionStart counts; a replay from an earlier start
          // must not mark a restarting session ready. Records without a
          // generation predate generations and only match a never-counted session.
          else if ((event === 'SessionStart' || session.kind === 'agy' || taskClaude && record.gen !== undefined) && (record.gen ?? 0) !== session.startGen) result = 'stale-start';
          // A new Claude process with this start's token and generation, while the start
          // already counted its own (heya's starts always go through 'starting'): another
          // Claude started from inside the session with its environment and settings.
          // It never takes the session's binding; /clear and /resume in the session still do.
          else if (event === 'SessionStart' && !oversized && session.kind !== 'codex' && session.status === 'active'
            && session.sessionId !== null && session.sessionId !== sessionId && (payload.source === 'startup' || payload.source === undefined))
            result = 'foreign-start';
          // A session heya ended stays ended: a late start of its old process, the generation still
          // its last, made the row current again beside the one that replaced it. The hook socket refuses it too.
          else if (event === 'SessionStart' && session.status === 'ended') result = 'ended-start';
          let safeguard: ReturnType<typeof ingestSafeguard>;
          const ignored = result === 'stale-start' || result === 'foreign-start' || result === 'ended-start';
          if (windowsClaude && !rejected && !ignored && !oversized &&
            (event === 'Stop' || event === 'StopFailure' || event === 'Notification' && payload.notification_type === 'idle_prompt')) {
            const id = promptIdOf(payload);
            const hookAt = Number(record.receivedAt);
            if (id) finishAgentPrompt(store, session.id, session.startGen, id, Math.max(hookAt, session.promptAt ?? hookAt));
            else if (event !== 'Notification' && session.activePromptId === null && session.promptAt !== null &&
              hookAt >= session.promptAt && (session.lastTurnAt === null || session.lastTurnAt < session.promptAt)) {
              // Compare when the hook was captured, not when this spool scan ran.
              store.recordAgentTurn(session.id, undefined, hookAt);
            }
          }
          if (!rejected && !ignored && !oversized && isTranscriptPath(payload.transcript_path))
            store.setAgentTranscript(session.id, payload.transcript_path);
          if (rejected || ignored) { /* Nothing else to record. */ }
          else if ((event === 'Stop' || event === 'StopFailure') && safeguardedLogical(store.db, logical)) result = 'duplicate';
          else if ((event === 'Stop' || event === 'StopFailure') && session.kind === 'claude' && isTaskLogical(logical)
            && (safeguard = ingestSafeguard(store, session, event, payload, sessionId, name, deps.now())) === 'stopped') result = 'safeguard-stopped';
          else if ((event === 'Stop' || event === 'StopFailure') && continuedEnd(store, session.id, promptIdOf(payload) ?? '')) result = 'continued-end';
          else if (event === 'Stop') {
            const body = typeof payload.last_assistant_message === 'string' ? withoutDeliveryMarkers(payload.last_assistant_message) : '';
            const promptId = promptIdOf(payload) ?? '';
            const source = oversized ? `agent:oversized:${name.slice(0, -5)}` : stopSource(sessionId, promptId, body);
            // Check before reading/routing the current batch; replay has no side effects.
            if (store.hasReply(source)) result = 'duplicate';
            else {
              const tail = oversized ? undefined : transcriptTail(payload.transcript_path);
              if (!oversized && session.kind === 'claude') {
                const background = claudeStopBackground(payload.background_tasks, tail, parseBackground(session.background) ?? [],
                  { sessionId, promptId, after: session.lastTurnAt ?? session.createdAt, at: Number(record.receivedAt) });
                if (background) store.setAgentBackground(session.id, JSON.stringify(background));
              }
              const batch = store.inFlightAgentRequestsFor(logical, promptId || null);
              const belongs = owns(store, batch, promptId) || session.kind === 'agy' && !promptId && batch.length > 0;
              const last = belongs ? batch.at(-1) : undefined;
              store.recordAgentTurn(session.id, session.kind === 'agy' && isAgyTranscript(payload.transcript_path) ? agyContextTokens(payload.transcript_path) ?? undefined : contextUsageIn(tail), deps.now(), !windowsClaude);
              // A Codex sign-in's subscription limits, for the Usage page ( ⑤a); silent when unreadable.
              // The tail read above serves when it is the same file.
              if (session.kind === 'codex' && !oversized) {
                const rollout = payload.transcript_path ?? session.transcriptPath;
                recordCodexLimits(store.db, rollout, deps.now(), rollout === payload.transcript_path ? tail : undefined);
              }
              if (!belongs && handoffStarted(store, session.id)) {
                // A late reply to a handoff already given up on: still never sent.
                store.completeAgentHandoff(source, [], logical, session.id, undefined, deps.now());
                result = 'late-handoff';
              } else if (belongs && last?.destination === HANDOFF_OUTLET) {
                // The handoff summary is stored, never sent to the owner.
                store.completeAgentHandoff(source, batch.map(request => request.requestId), logical, session.id,
                  oversized ? undefined : body, deps.now());
                result = 'handoff';
              } else if (promptId && store.interruptedAgentPrompt(logical, promptId)) {
                // The reply of a turn that already ended interrupted: only recorded. The
                // owner has moved on to the new message; the text stays in the session's
                // context, where heya's next turn sees it.
                store.endInterruptedTurn([], source, deps.now());
                result = 'late-interrupted';
              } else if (belongs && (store.agentInterrupt(batch[0].batchId!) || (session.kind === 'agy' && payload.is_interrupt === true))) {
                // The owner's new message interrupted this turn: it ends interrupted,
                // never complete, and its reply is only recorded, as above.
                store.endInterruptedTurn(batch.map(request => request.requestId), source, deps.now());
                result = 'interrupted';
              } else {
                // A task's turn becomes a report for the main session; a main turn a message.
                // A task's transcript adds what the turn did when it wrote no final words,
                // and whether the safeguards switched its model.
                const notes = isTaskLogical(logical) && !oversized ? turnNotes(payload.transcript_path ?? session.transcriptPath,
                  turnOf(store, belongs ? batch : [], promptId || (belongs ? batch[0].promptId : null)), body) : {};
                // Claude answered: whatever stopped it is over.
                if (deps.claude?.account(session)) store.clearClaudeAlert();
                // Answered: the 号's 「上次使用时发现」 is over; not for a turn interrupted or a late reply above.
                noteTurnAnswer(store, belongs ? batch.map(request => request.requestId) : [], deps.now());
                const uncertainAgy = session.kind === 'agy' && (!promptId || typeof payload.last_assistant_message !== 'string');
                const text = uncertainAgy ? 'Heya 没能确认 Antigravity 这一轮的结果。' : oversized ? '（Heya 这一轮的回复太长，没能转发）' : body || (isTaskLogical(logical) ? trailReport(notes.trail) : NO_TEXT_REPLY);
                const inserted = closeTurn(store, home, belongs ? batch : [], logical, source, text, uncertainAgy ? 'uncertain' : 'answered', deps.now(),
                  belongs ? undefined : deps.defaultDestination(logical), notes.switched);
                if (inserted && !session.sessionId && sessionId) store.updateAgentSessionIds(session.id, { sessionId });
                result = inserted ? 'enqueued' : 'duplicate';
              }
            }
          } else if (event === 'StopFailure') {
            // API errors end the turn without Stop. The spool name is stable across
            // replays and keeps equal error texts from different turns apart.
            const source = `agent-failure:${name.slice(0, -5)}`;
            if (store.hasReply(source)) result = 'duplicate';
            else if (handoffTurn(store, logical, promptIdOf(payload) ?? '') || handoffStarted(store, session.id)) {
              // A failed handoff is reported when the session rotates; its text never reaches the owner.
              const batch = store.inFlightAgentRequestsFor(logical, promptIdOf(payload) ?? null);
              store.completeAgentHandoff(source, owns(store, batch, promptIdOf(payload) ?? '') ? batch.map(request => request.requestId) : [],
                logical, session.id, undefined, deps.now());
              result = 'handoff-failed';
            } else {
              const promptId = promptIdOf(payload) ?? '';
              const batch = store.inFlightAgentRequestsFor(logical, promptId || null);
              const belongs = owns(store, batch, promptId);
              const last = belongs ? batch.at(-1) : undefined;
              if (promptId && store.interruptedAgentPrompt(logical, promptId)) {
                store.endInterruptedTurn([], source, deps.now());
                result = 'late-interrupted';
              } else if (belongs && store.agentInterrupt(batch[0].batchId!)) {
                // An interrupted turn that failed: it ends interrupted all the same, and its error is only recorded.
                store.endInterruptedTurn(batch.map(request => request.requestId), source, deps.now());
                result = 'interrupted';
              } else {
                const kind = typeof payload.error === 'string' && /^[a-z_]{1,40}$/.test(payload.error) ? payload.error : 'unknown';
                const detail = typeof payload.last_assistant_message === 'string' ? redact(withoutDeliveryMarkers(payload.last_assistant_message)).trim().slice(0, 500) : '';
                // A lost login or a used-up quota stops every Claude session: the red bar
                // goes up, the owner hears once, and heya's turn goes to the fallback seat.
                const fault = safeguard !== 'unstored' && deps.claude?.account(session) ? claudeFault(kind, detail) : undefined;
                if (fault) recordTurnFault(store, belongs ? batch.map(request => request.requestId) : [], fault, deps.now()); // the 号's 「上次使用时发现」
                // Asked once per failure (it logs each backup it skips); the red-bar notice names the same one.
                const backup = fault ? deps.claude!.fallback(session) : undefined;
                const fallback = backup && belongs && !(isTaskLogical(session.logical) && taskLock(store.db, taskIdOf(session.logical))) ? backup : undefined; // Never for a locked task.
                // A Claude that comes and goes is told once in a while, not each time.
                if (fault && store.setClaudeAlert(fault, detail, deps.now()) && !store.db.prepare(
                  "SELECT 1 FROM outbox WHERE sourceReplyId LIKE 'agent-notice:claude-down:%' AND createdAt>? LIMIT 1").get(deps.now() - CLAUDE_NOTICE_MS)) {
                  const notice = `agent-notice:claude-down:${deps.now()}`;
                  // One billed by use is not taken yet: the owner is asked ( ④c2).
                  store.enqueueNotice(notice, { to: deps.defaultDestination('main'), content: alertNotice(fault, backup && !backup.metered ? backup.label : undefined),
                    replyTo: notice, chunk: 0, chunks: 1 }, deps.now());
                }
                if (fault === 'auth') store.db.prepare("UPDATE agent_sessions SET pendingAction='restart' WHERE id=? AND pendingAction IS NULL").run(session.id);
                const canContinue = safeguard !== 'unstored' && session.kind === 'claude' && kind === 'server_error' && !claudeFault(kind, detail) && belongs && !!promptId
                  && !session.pendingAction && !(isTaskLogical(logical) && taskLock(store.db, taskIdOf(logical)));
                // The main session's turn ( ④c2): answered again on the backup only when it had not acted yet
                // and the backup is not billed by use; otherwise the owner is asked (main-takeover.ts).
                const acts = () => turnActs(turnToolCalls(payload.transcript_path ?? session.transcriptPath, turnOf(store, batch, promptId || batch[0]!.promptId)),
                  continuation(store, batch)?.attempts ?? 0);
                const takenOver = fallback && !isTaskLogical(logical) ? takeOver(store, session, batch, fallback, fault!, source, acts(), batch.at(-1)!.destination, deps.now()) : undefined;
                // A task's turn ( ⑥b, 老板经  11-22): one that had not acted goes to the free private backup and is
                // answered again (as before); one that had, or had none to go to, stops and asks. The owner's Claude
                // account stops on a lost login or quota only (anything else is told as before); an API key or a relay
                // stops on any failure, never moved by itself (task-stop.ts).
                const where = { account: !!deps.claude?.account(session), relay: !!deps.claude?.relay?.(session) };
                const agyProblem = session.kind === 'agy' ? agyFault(detail) ?? { source: 'agy' as const, kind: 'other' as const } : undefined;
                let resetAt: number | undefined;
                if (agyProblem?.kind === 'quota') {
                  void refreshAgyQuota(store, 'agy').catch(() => deps.log('agy quota refresh failed'));
                  resetAt = agyResetAt(store, session.model ?? (isAgyTranscript(payload.transcript_path) ? agyActualModel(payload.transcript_path)?.model : undefined) ?? '', deps.now());
                }
                const taskFault = safeguard === 'unstored' ? undefined : belongs && isTaskLogical(logical) && agyProblem ? { ...agyProblem, resetAt } : belongs && isTaskLogical(logical) && session.kind === 'claude' && deps.claude ? claudeCodeFault(kind, detail, where) : undefined;
                const turnActed = fallback && isTaskLogical(logical) ? acts() : undefined;
                if (canContinue && queueContinuation(store, session, batch, promptId, source, deps.now(), sessionId)) {
                  result = 'auto-continue';
                } else if (takenOver) result = takenOver;
                else if (fallback && isTaskLogical(logical) && !turnActed!.acted) {
                  moveToFallback(store, session, fallback, fault!, deps.now());
                  for (const request of batch) store.prepare('DELETE FROM agent_continue_members WHERE requestId=?').run(request.requestId);
                  store.requeueAgentRequests(batch.map(request => request.requestId), deps.now());
                  // A replay of this record finds it done.
                  store.db.prepare('INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
                  result = 'fallback';
                } else {
                const attempts = belongs ? continuation(store, batch)?.attempts ?? 0 : 0;
                const exhausted = kind === 'server_error' && attempts >= 2;
                const stops = taskFault && (taskFault.source !== 'claude' || taskFault.kind !== 'other') ? taskFault : undefined;
                // Shown on the task page as it is: Heya's name and the kind in words ( 细节普查),
                // Chinese like the rest of these lines.
                const fault = zh.apiFault(kind);
                const content = (stops ? `Heya 这一轮因为 API 出错中断（${fault}）。${say().stopReport(faultWhat(stops))}`
                  : exhausted ? say().taskContinueFailed(kind) : attempts ? say().taskContinueInterrupted(kind, attempts) : belongs ? `Heya 这一轮因为 API 出错中断（${fault}），结果未知，没有自动重试；需要的话请重发。`
                  : `Heya 有一轮因为 API 出错中断（${fault}）。`) + (detail ? `\n${detail}` : '');
                const inserted = closeTurn(store, home, belongs ? batch : [], logical, source, content, 'uncertain', deps.now(),
                  belongs ? undefined : deps.defaultDestination(logical), undefined, 'execution');
                if (inserted && !session.sessionId && sessionId) store.updateAgentSessionIds(session.id, { sessionId });
                result = !inserted ? 'duplicate' : belongs ? 'failed' : 'enqueued';
                // A task that stops ( ⑥b): closed as any failed turn above, then it waits for the owner's choice (task-stop.ts).
                if (inserted && stops) result = stopTask(store, taskIdOf(logical), batch, store.agentTask(taskIdOf(logical))?.seat ?? null, stops, turnActed ?? acts(), detail, source, deps.now());
                }
              }
            }
          } else if (event === 'SubagentStop') {
            // An agent ended: off the list until a Stop lists it again (it may be resumed).
            const items = parseBackground(session.background);
            const left = items?.filter(item => item.id !== payload.agent_id);
            if (items && left && left.length < items.length) { store.setAgentBackground(session.id, JSON.stringify(left)); result = 'agent-ended'; }
          } else {
            if (!oversized && (event === 'SessionStart' || !session.sessionId)) store.updateAgentSessionIds(session.id, { sessionId });
            if (event === 'SessionStart' && !oversized) {
              // Whatever the last process ran in the background ended with it (a compact goes on in the same one).
              if (payload.source === 'startup' || payload.source === 'resume') store.setAgentBackground(session.id, '[]');
              store.setAgentSessionStatus(session.id, 'active', deps.now());
              // A batch given to this start  is checked from here on, not from the start itself.
              startPromptReported(store, session.id, session.startGen, deps.now());
              result = 'active';
            } else if (event === 'UserPromptSubmit') {
              if (session.kind === 'agy' && session.status === 'starting' && !oversized) {
                store.setAgentSessionStatus(session.id, 'active', deps.now());
                startPromptReported(store, session.id, session.startGen, deps.now());
              }
              const batch = store.inFlightAgentRequests(logical);
              const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
              const now = deps.now(), promptId = promptIdOf(payload);
              const promptAt = windowsClaude ? Math.max(Number(record.receivedAt), (session.lastTurnAt ?? 0) + 1) : now;
              const taskNotification = taskClaude && !hasDeliveryMarkers(prompt) && prompt.trimStart().startsWith('<task-notification>');
              store.noteAgentPrompt(session.id, promptAt, windowsClaude || taskNotification ? promptId : undefined);
              // A batch is claimed only by the marker heya typed into it;
              // a prompt without one names no batch.
              const claim = oversized ? undefined : claimSubmittedDeliveries(store, session, prompt, promptId, now);
              if (claim) {
                if (claim.claimed) {
                  if (taskClaude && store.agentTask(taskIdOf(logical))?.status === 'idle')
                    store.setAgentTaskStatus(taskIdOf(logical), 'running', now);
                  noteContinuationSent(store, store.inFlightAgentRequestsFor(logical, promptId ?? null), now);
                  // It went in with a start, and now its submission names it: no start wait is left,
                  // and the rebrief it carried is cleared only here. The note is found
                  // by the receipt's own batch: one reported uncertain and brought back here is no
                  // longer the in-flight batch, so inFlightAgentRequests cannot name it.
                  // Only a batch this very submission took in clears its note; a stale one named too keeps its rebrief.
                  if (promptId !== undefined) for (const marker of claim.markers) {
                    const receipt = store.agentDeliveryReceipt(marker);
                    if (receipt && store.prepare("SELECT 1 FROM agent_requests WHERE batchId=? AND status='sent' AND promptId=?").get(receipt.batchId, promptId)) {
                      claimStartPrompt(store, receipt.batchId, claim.markers, logical);
                      if (isWindows && logical === 'main' && session.kind === 'claude') {
                        try { deps.log(JSON.stringify({ event: 'windows-claude-prompt', logical, batchId: receipt.batchId,
                          sessionRow: session.id, startGen: session.startGen, at: now, stage: 'claim', result: 'claimed' })); } catch { /* Diagnostics only. */ }
                      }
                    }
                  }
                  result = claim.recovered.length ? 'recovered' : 'sent';
                  if (claim.oldestCreatedAt !== undefined) waitedMs = Math.max(0, Number(record.receivedAt) - claim.oldestCreatedAt);
                  if (promptId !== undefined) correctDeliveryRecovery(store, claim, promptId, now, { deliveryRecovered: deps.deliveryRecovered });
                } else result = 'prompt-unmatched';
              } else result = 'prompt-unmatched';
            } else if (event === 'Notification' && !oversized && payload.notification_type === 'idle_prompt') {
              // The turn finished normally but its Stop never arrived (e.g. the hook event was lost).
              // Both IDs are required: a stale notification must never release a running turn.
              const promptId = promptIdOf(payload);
              const batch = store.inFlightAgentRequestsFor(logical, promptId ?? null);
              if (promptId !== undefined && owns(store, batch, promptId, true) && store.agentInterrupt(batch[0].batchId!)) {
                // An interrupted turn is over: it ends interrupted; a reply the transcript shows is only recorded.
                if (!settleTurn(store, home, { id: session.id, sessionId }, batch, turnOutcome(payload.transcript_path ?? session.transcriptPath,
                  turnOf(store, batch, promptId), deps.now(), 0), deps.now()))
                  store.endInterruptedTurn(batch.map(request => request.requestId), undefined, deps.now());
                result = 'interrupted';
              } else if (promptId !== undefined && owns(store, batch, promptId, true) && batch[0].destination === HANDOFF_OUTLET) {
                store.completeAgentHandoff(`agent-notice:stopped:${batch[0].batchId}`, batch.map(request => request.requestId),
                  logical, session.id, undefined, deps.now());
                result = 'handoff-stopped';
              } else if (promptId !== undefined && owns(store, batch, promptId, true) && settleTurn(store, home, { id: session.id, sessionId }, batch,
                  turnOutcome(payload.transcript_path ?? session.transcriptPath, turnOf(store, batch, promptId), deps.now(), 0), deps.now())) {
                // The Stop was lost but the transcript holds how the turn ended.
                result = 'settled';
              } else if (promptId !== undefined && owns(store, batch, promptId, true)) {
                const inserted = closeTurn(store, home, batch, logical, `agent-notice:stopped:${batch[0].batchId}`,
                  'Heya 这一轮停下了，但没收到它的回复，结果未知，没有自动重做；需要的话请重发。', 'uncertain', deps.now(), undefined, undefined, 'answer');
                result = inserted ? 'stopped' : 'duplicate';
              }
            }
          }
          // An idle hook can close its own turn even if Stop was lost. Neither hook can
          // release a newer task notification with a different prompt ID.
          if (taskClaude && !rejected && !ignored && !oversized &&
            ((event === 'Stop' || event === 'StopFailure') && result === 'enqueued'
              || event === 'Notification' && payload.notification_type === 'idle_prompt') &&
            finishTaskNotification(store, session, promptIdOf(payload), deps.now()) && result === 'ignored') result = 'task-notification-idle';
        }
        store.db.exec('COMMIT');
      } catch (error) { store.db.exec('ROLLBACK'); throw error; }
      stored = false;
      if (rejected) { bad(rejected); continue; }
      try { unlinkSync(path); }
      catch { result += ':delete-failed'; }
      attempts.delete(path);
    } catch {
      const count = (attempts.get(path)?.count ?? 0) + 1, handled = (attempts.get(path)?.handled ?? 0) + (stored ? 1 : 0);
      // A record that fails every time held every later one back for good, nobody told: after
      // SPOOL_TRIES failures of its handling in the database (`stored`; a file that cannot be read yet,
      // or moved, is waited for as before) it is set aside like a bad one and the owner hears. The turn
      // a Stop or StopFailure ended is closed as unknown, or it stayed sent and the owner's next words
      // queued behind it: only the turn that carries its very prompt ID, a record without one closes
      // none (codex-sol). Committed before the move: a move that fails is tried again on the next pass,
      // while a commit that failed after it would have lost the record with nothing said.
      if (stored && handled >= SPOOL_TRIES) {
        try {
          const notice = `agent-notice:spool-gave-up:${name.slice(0, -5)}`;
          store.db.exec('BEGIN IMMEDIATE');
          try {
            const batch = turnEnd && logical !== undefined ? store.inFlightAgentRequestsFor(logical, turnEnd) : [];
            let closed = false;
            if (turnEnd !== undefined && owns(store, batch, turnEnd, true)) {
              store.db.exec('SAVEPOINT spool_gave_up');
              try { closed = closeTurn(store, home, batch, logical!, notice, SPOOL_TURN_LOST, 'uncertain', deps.now(),
                undefined, undefined, 'other'); store.db.exec('RELEASE spool_gave_up'); }
              catch { store.db.exec('ROLLBACK TO spool_gave_up'); store.db.exec('RELEASE spool_gave_up'); }
            }
            if (!closed) store.enqueueNotice(notice, { to: deps.defaultDestination('main'), content: SPOOL_GAVE_UP(), replyTo: notice, chunk: 0, chunks: 1 }, deps.now());
            store.db.exec('COMMIT');
          } catch (error) { store.db.exec('ROLLBACK'); throw error; }
          bad('gave-up'); continue;
        } catch { /* Tried again like any other failure. */ }
      }
      attempts.set(path, { count, handled, nextRetry: deps.now() + Math.min(1000 * 2 ** (count - 1), 60_000) });
      result = 'retry';
      break;
    } finally {
      try { deps.log(JSON.stringify({ event, logical: logical === undefined ? undefined : redact(logical), length, result: rebound ? `${result}:rebound` : result, ...(waitedMs === undefined || result !== 'sent' ? {} : { waitedMs }) })); }
      catch { /* A failed logger cannot invalidate committed work. */ }
    }
  }
}
