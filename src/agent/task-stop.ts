import { taskSafeguard } from '../store/task-safeguards.ts';
import { agyQuotaRefreshing, agyResetAt } from './runners/agy-quota.ts';
import { agyActualModel, isAgyTranscript } from './runners/agy-transcript.ts';
// A task stops and asks when its model fails it ( ⑥b, 需求屏 11; 老板经  11-22「按你的建议做」).
// Who decides what: ingest (Claude Code's StopFailure) and transcript.ts (a Codex turn's failure) say the
// turn failed and how (provider-fault.ts). A Claude subscription turn that had not acted yet still goes to the
// first free private backup and is answered again (as main's,; the old  fallback). One that had
// acted, or had nowhere to go, and every Codex, API key or relay turn that lost its login or quota or failed
// otherwise, stops here: its messages stay uncertain, never done again by themselves, the task's queue waits,
// and the owner gets a card in the task (what failed, what it ran, what is not known) with what can be done:
// - another model (the owner switches in Heya; the switch itself carries on,: no other sign-in of
//   the same provider, Heya's list leaves those out);
// - this once on a backup billed by use (named, asked before, as New task's metered consent, task-local.ts);
// - carry on once Claude is back (its 10-minute probe, no time guessed) or once Codex's own reset time is past;
// - carry on now (after signing in again, or a retry for a fault nobody can name).
// Carrying on puts the messages back with words saying they are not new and part may be done.
import { recordTurnFault } from '../store/seat-faults.ts';
import { createHash } from 'node:crypto';
import { redact } from '../security/redact.ts';
import { taskLogical, type AgentRequest, type Store } from '../store/index.ts';
import { say } from '../l10n/index.ts';
import type { ProviderFault } from './provider-fault.ts';
import type { TurnActs } from './main-takeover.ts';

export type StopAction = 'switch' | 'metered' | 'recover' | 'continue';
export type TaskStop = { id: string; task: number; requestIds: string[]; seat: string | null; fault: ProviderFault; acted: boolean;
  calls: string[]; unsure: string[]; detail: string; preview: string; destination: string; at: number;
  // Set on the way: the card, its buttons in order, and what the owner chose that is still to come about.
  question?: string; actions?: StopAction[]; metered?: { seat: string; label: string }; waiting?: 'switch' | 'recover'; refusedSeat?: string | null;
  // Cards asked so far: a card asked again (a refused carry-on) is a new one, never the old answered one found again.
  cards?: number;
  // The seats it may not carry on on, worked out with the card: Heya greys them in its model menu and a
  // switch to one is refused (task-routes.ts), as resume refuses it.
  blocked?: string[] };

export const STOP_PREFIX = 'task-stop:';
const key = (task: number) => `${STOP_PREFIX}${task}`;
export function readStop(store: Store, task: number): TaskStop | undefined {
  try { const value = store.readMetadata(key(task)) as TaskStop | undefined; return value && typeof value.id === 'string' ? value : undefined; }
  catch { return undefined; }
}
export const writeStop = (store: Store, stop: TaskStop): void => store.metadata(key(stop.task), stop);
export const dropStop = (store: Store, task: number): void => { store.prepare('DELETE FROM metadata WHERE key=?').run(key(task)); };
export function stoppedTasks(store: Store): TaskStop[] {
  return (store.prepare('SELECT key FROM metadata WHERE key LIKE ? ORDER BY key').all(`${STOP_PREFIX}%`) as { key: string }[])
    .map(row => readStop(store, Number(row.key.slice(STOP_PREFIX.length)))).filter((s): s is TaskStop => !!s);
}
// The seats a stopped task may not move to now: none once it is no longer stopped.
export const stopBlockedSeats = (store: Store, task: number): string[] => readStop(store, task)?.blocked ?? [];
// While a task is stopped its queue waits until the router's pass has looked at the stop: new words there end it
// (settleOne), so they wait no longer than that pass.
export const taskStopHolds = (store: Store, task: number): boolean => !!readStop(store, task);

const one = (text: unknown) => typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
const clip = (text: string, size: number) => { const chars = Array.from(text); return chars.length > size ? `${chars.slice(0, size - 1).join('')}…` : text; };

// Inside the caller's transaction (ingest, or transcript.ts settling a Codex turn), after the failed turn was closed as
// any failed one (its messages uncertain, the main session told, the task idle): the stop is noted for the router to
// ask about. A second failure while stopped (a turn nobody should have sent) joins the first.
export function stopTask(store: Store, task: number, batch: readonly AgentRequest[], seat: string | null, fault: ProviderFault,
  acts: TurnActs, detail: string, source: string, now: number): 'task-stopped' | 'task-stop-joined' {
  recordTurnFault(store, batch.map(request => request.requestId), fault.kind, now); // the 号's 「上次使用时发现」, on the seat the turn ran on
  const ids = batch.map(request => request.requestId), before = readStop(store, task);
  if (before) {
    writeStop(store, { ...before, requestIds: [...new Set([...before.requestIds, ...ids])] });
    return 'task-stop-joined';
  }
  writeStop(store, { id: source, task, requestIds: ids, seat, fault, acted: acts.acted, calls: acts.calls, unsure: acts.unsure,
    detail: clip(one(redact(detail)), 300), preview: clip(one(redact(batch[0]?.content ?? '')), 40), destination: batch.at(-1)?.destination ?? '', at: now });
  return 'task-stopped';
}

export const stopHash = (id: string): string => createHash('sha256').update(id).digest('hex').slice(0, 16);

// What failed, in the owner's words: the kind of account and what happened to it.
export function faultWhat(fault: ProviderFault): string {
  const s = say();
  return fault.kind === 'other' ? s.stopFaultOther(fault.source) : s.stopFault(fault.source, fault.kind);
}

const CALLS_SHOWN = 8;
// The card: what failed on which message, what it had done and what is not known, when it may be back, and the
// buttons, which depend on the fault and on what the task may do (a locked task never changes model).
export function stopQuestion(t: TaskStop, can: { switch: boolean; metered?: { seat: string; label: string } }, now: number):
  { question: string; options: string[]; notes: string[]; actions: StopAction[] } {
  const s = say(), parts = [s.stopMessage(faultWhat(t.fault), t.preview)];
  if (t.acted) {
    if (t.calls.length) parts.push(s.takeoverActed(t.calls.slice(0, CALLS_SHOWN), Math.max(0, t.calls.length - CALLS_SHOWN)));
    parts.push(s.stopUnsure(t.unsure.length ? t.unsure : [s.stopUnsureWhere]));
  } else parts.push(s.takeoverNotStarted);
  if (t.detail) parts.push(s.stopDetail(t.detail));
  const reset = t.fault.resetAt !== undefined && t.fault.resetAt > now ? t.fault.resetAt : undefined;
  if (t.fault.kind === 'quota') parts.push(reset !== undefined ? s.stopResetAt(reset) : s.stopResetUnknown);
  if (t.fault.kind === 'auth') parts.push(s.stopSignIn(t.fault.source));
  const actions: StopAction[] = [];
  if (can.switch) actions.push('switch');
  if (can.switch && can.metered && t.fault.kind !== 'auth') actions.push('metered');
  // Back by itself: Claude's probe says so, or Codex's own reset time; an API key's balance or a relay never does.
  if (t.fault.source === 'claude' && t.fault.kind !== 'other' || (t.fault.source === 'codex' || t.fault.source === 'agy') && reset !== undefined) actions.push('recover');
  if (t.fault.source !== 'claude' && (t.fault.kind !== 'quota' || reset === undefined)) actions.push('continue');
  const label = (action: StopAction) => action === 'switch' ? s.stopSwitch : action === 'metered' ? s.stopMetered(can.metered!.label)
    : action === 'recover' ? s.stopRecover(t.fault.source, t.fault.kind) : s.stopContinue(t.fault.kind);
  const note = (action: StopAction) => action === 'switch' ? s.stopSwitchNote(t.fault.kind === 'quota') : action === 'metered' ? s.stopMeteredNote
    : action === 'recover' ? s.stopRecoverNote(t.fault.source) : s.stopContinueNote(t.fault.kind);
  return { question: parts.join('\n'), options: actions.map(label), notes: actions.map(note), actions };
}

// The words a message goes back in with: it is not new, part of it may be done (as main's, main-takeover.ts).
export function resumeNote(t: Pick<TaskStop, 'fault' | 'calls' | 'unsure' | 'acted'>): string {
  const s = say();
  return [s.stopResumeHead(faultWhat(t.fault)),
    ...t.calls.length ? [s.stopResumeCalls, ...t.calls.map(line => `- ${line}`)] : [],
    ...t.acted && t.unsure.length ? [s.stopResumeUnsure, ...t.unsure.map(item => `- ${item}`)] : [],
    s.stopResumeTail(t.acted), ''].join('\n');
}

// How long the card waits for a choice; unanswered, the task stays stopped no longer: its messages stay
// uncertain (not done again by themselves) and its queue goes on.
export const STOP_TTL_MS = 24 * 3_600_000;
// Words typed instead of a button: only a plain "carry on" or "switch" counts; anything else is no choice.
const SAYS_CONTINUE = /^(?:继续|接着做?|接着|好|行|可以|continue|carry on|go on|ok)[。.!！]?$/i, SAYS_SWITCH = /换(?:个|一个)?模型|switch model/i;
export function stopChoice(t: Pick<TaskStop, 'actions'>, answer: { selected: number[]; text?: string } | undefined): StopAction | undefined {
  const actions = t.actions ?? [], picked = answer?.selected[0];
  if (picked !== undefined) return actions[picked];
  const text = one(answer?.text);
  if (SAYS_SWITCH.test(text) && actions.includes('switch')) return 'switch';
  if (SAYS_CONTINUE.test(text)) return actions.includes('continue') ? 'continue' : actions.includes('recover') ? 'recover' : undefined;
  return undefined;
}

export type StopDeps = {
  store: Store; now(): number; log(line: string): void;
  // Whether the task may change model (not locked), and the backup billed by use it could go to, if any.
  canSwitch(task: number): boolean; meteredBackup(t: TaskStop): { seat: string; label: string } | undefined;
  // Moves the task to that backup with the owner's yes to its billing (tasks.ts switchTaskSeat, meteredOk).
  switchMetered(task: number, seat: string): string | undefined;
  // Another sign-in of the same provider (: a used-up quota is never carried on that way, by hand either).
  sameProvider(from: string | null, to: string | null): boolean;
  // Every seat that is another sign-in of the same provider as `from`.
  sameProviderSeats(from: string | null): string[];
};
const isLive = (status: string | undefined) => status === 'running' || status === 'idle';

// On each router pass, outside any transaction.
export function settleTaskStops(deps: StopDeps): void {
  for (const t of stoppedTasks(deps.store)) {
    try { settleOne(deps, t); } catch (error) {
      deps.log(JSON.stringify({ event: 'task-stop', task: t.task, result: 'settle-failed', error: error instanceof Error ? error.name : 'unknown' }));
    }
  }
}

function settleOne(deps: StopDeps, t: TaskStop): void {
  const { store } = deps, now = deps.now(), task = store.agentTask(t.task);
  const log = (result: string) => deps.log(JSON.stringify({ event: 'task-stop', task: t.task, result }));
  let question = t.question ? store.agentQuestion(t.question) : undefined;
  const close = (status: 'ended' | 'expired') => { if (question?.status === 'pending') store.endQuestion(question, status, status === 'expired' ? 'timeout' : 'system', now); };
  const tell = (what: string, content: string) => store.reportAgentTask(`task-stop-${what}:${stopHash(t.id)}`, [], t.task, content, 'answered', now);
  const resume = (why: string) => {
    // Every way of carrying on comes here (a switch, "continue", "once back", metered), so the one rule of  is
    // here too: after a used-up quota, never on another sign-in of the same provider (review  ⑥ P1). The card goes,
    // the owner is told to switch back or to another provider, and a new card asks again.
    const nowSeat = store.agentTask(t.task)?.seat ?? null;
    if (nowSeat !== t.seat && t.fault.kind === 'quota' && deps.sameProvider(t.seat, nowSeat)) {
      const again: TaskStop = { ...t, refusedSeat: nowSeat, cards: (t.cards ?? 0) + 1 };
      delete again.question; delete again.actions; delete again.waiting;
      store.transaction(() => { close('ended'); writeStop(store, again); tell(`same-provider-${why}-${question?.id ?? 'none'}`, say().stopSameProviderResume); });
      log(`resume-refused:${why}`);
      return;
    }
    store.transaction(() => {
      close('ended');
      const update = store.prepare(`UPDATE agent_requests SET status='queued',batchId=NULL,sessionRow=NULL,promptId=NULL,uncertainReason=NULL,
        uncertainSource=NULL,content=?||content,updatedAt=? WHERE requestId=? AND status='uncertain' AND archivedAt IS NULL`);
      for (const id of t.requestIds) update.run(resumeNote(t), now, id);
      // A lost login: the process that lost it stays so; the next turn starts it again (claude-auth.ts).
      const session = store.currentAgentSession(taskLogical(t.task));
      if (t.fault.kind === 'auth' && session) store.prepare("UPDATE agent_sessions SET pendingAction='restart' WHERE id=? AND pendingAction IS NULL").run(session.id);
      dropStop(store, t.task);
    });
    log(`resume:${why}`);
  };
  if (taskSafeguard(store.db, t.task)) { store.transaction(() => { close('ended'); dropStop(store, t.task); }); return; }
  // Closed, or gone: nothing to carry on.
  if (!task || !isLive(task.status)) { store.transaction(() => { close('ended'); dropStop(store, t.task); }); log('task-gone'); return; }
  // New words came to the task meanwhile (the owner's, or another task's): they are the choice, and come first, before a
  // switch made meanwhile (review  ⑥ P1): the stop ends, its card goes, and they go out as usual; what failed stays
  // not done, never sent again by itself.
  const newer = store.prepare(`SELECT 1 FROM agent_requests WHERE logical=? AND status='queued' AND archivedAt IS NULL AND createdAt>=?
    AND requestId NOT IN (SELECT value FROM json_each(?)) LIMIT 1`).get(taskLogical(t.task), t.at, JSON.stringify(t.requestIds));
  if (newer) { store.transaction(() => { close('ended'); dropStop(store, t.task); }); log('new-words'); return; }
  // The owner moved it to another model meanwhile (the card's "another model", or Heya's menu): that carries on;
  // not on another sign-in of the same provider after a used-up quota: the owner hears why, once per seat, and
  // it stays stopped, its card and its running out going on as before (review  ⑥ P1).
  if (task.seat !== t.seat) {
    if (t.fault.kind !== 'quota' || !deps.sameProvider(t.seat, task.seat)) { resume('switched'); return; }
    if (t.refusedSeat !== task.seat) {
      t = { ...t, refusedSeat: task.seat };
      const next = t;
      store.transaction(() => { writeStop(store, next); tell(`same-provider-${task.seat}`, say().stopSameProvider); });
      log('same-provider');
    }
  }
  if (!question) {
    if (t.fault.source === 'agy' && t.fault.kind === 'quota') {
      if (agyQuotaRefreshing(store)) return;
      const session = store.currentAgentSession(taskLogical(t.task));
      const path = session?.transcriptPath;
      const model = task.model ?? (isAgyTranscript(path) ? agyActualModel(path)?.model : undefined) ?? '';
      t = { ...t, fault: { ...t.fault, resetAt: agyResetAt(store, model, now) } };
    }
    const metered = deps.meteredBackup(t), card = stopQuestion(t, { switch: deps.canSwitch(t.task), ...(metered ? { metered } : {}) }, now);
    const callId = `task-stop:${stopHash(t.id)}${t.cards ? `:${t.cards}` : ''}`, found = store.prepare('SELECT id FROM agent_questions WHERE callId=?').get(callId);
    question = found ? store.agentQuestion(String(found.id))! : store.createAgentQuestion({ callId, logical: taskLogical(t.task), destination: t.destination, kind: 'ask',
      questions: [{ question: card.question, header: say().stopHeader, multiSelect: false, options: card.options.map((label, i) => ({ label, description: card.notes[i]! })) }] }, STOP_TTL_MS, now);
    const blocked = t.fault.kind === 'quota' ? deps.sameProviderSeats(t.seat) : [];
    writeStop(store, { ...t, question: question.id, actions: card.actions, ...(metered ? { metered } : {}), ...(blocked.length ? { blocked } : {}) });
    log('asked');
    return;
  }
  if (t.waiting === 'recover') {
    if (t.fault.source === 'claude' ? !store.claudeAlert() : t.fault.resetAt !== undefined && now >= t.fault.resetAt) resume('recovered');
    return;
  }
  // Waiting for a switch that does not come: no longer than an unanswered card waits.
  if (t.waiting === 'switch') {
    if (now - t.at > STOP_TTL_MS) { store.transaction(() => { close('expired'); dropStop(store, t.task); tell('dropped', say().stopDropped); }); log('switch-expired'); }
    return;
  }
  if (question.status === 'pending' && question.expiresAt > now) return;
  const choice = question.status === 'answered' ? stopChoice(t, question.answers[0]) : undefined;
  if (choice === 'continue') { resume('continue'); return; }
  if (choice === 'recover') { writeStop(store, { ...t, waiting: 'recover' }); log('waits-recover'); settleOne(deps, { ...t, waiting: 'recover' }); return; }
  if (choice === 'switch') { writeStop(store, { ...t, waiting: 'switch' }); log('waits-switch'); return; }
  if (choice === 'metered' && t.metered) {
    const refused = deps.switchMetered(t.task, t.metered.seat);
    if (!refused) { resume('metered'); return; }
    store.transaction(() => { dropStop(store, t.task); tell('refused', say().stopMeteredRefused(t.metered!.label, refused)); });
    log(`metered-refused:${refused}`);
    return;
  }
  // No answer in time, or none that can be read: the task stops waiting; what failed stays not done.
  store.transaction(() => { close('expired'); dropStop(store, t.task); tell('dropped', say().stopDropped); });
  log(question.status === 'answered' ? 'unclear' : 'expired');
}
