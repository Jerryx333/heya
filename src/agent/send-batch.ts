import { isWindows } from '../platform/index.ts';
import { handsoffActive } from './handsoff.ts';
import { HANDSOFF_PROMPT } from './handsoff-flag.ts';
import { taskLock } from '../store/task-locks.ts';
import { continuation, continuationMembers, CONTINUE_PROMPT } from '../store/agent-continues.ts';
import { randomUUID } from 'node:crypto';
import type { SeatTable } from '../config/index.ts';
import { allowTaskOutbound, taskOutboundText } from '../security/task-privacy.ts';
import { matchesPromptEnterPrefix } from '../store/agent-prompt-enters.ts';
import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import { DELIVERY_PROTOCOL, deliveryMarker, withDeliveryMarker } from './delivery.ts';
import { HerdrError, type Herdr, type PromptReport } from './herdr.ts';
import { buildBatchPrompt } from './ingest.ts';
import { codexPasteChars, codexPasteText } from './hc-attach.ts';
import { claudeTurnFinished, codexInputHasMarker, emptyClaudeComposer, shouldPressEnter } from './input-box.ts';
import { pendingRebrief } from './reopen.ts';
import { ensureStartPromptTable, noteStartPrompt, takeBack } from './start-batch.ts';
import { taskPrompt, isTaskLogical, taskIdOf } from './tasks.ts';
import type { FirstPrompt } from './session.ts';

// A batch on its way into a session: the steps router.send has
// always taken after the session is known, kept in one place for the two ways in — typed
// into a session already up, or given to a start as its first prompt.
export type ComposeDeps = {
  store: Store; now(): number;
  seats?: SeatTable; disabledSeats(): ReadonlySet<string>;
  notices(logical: string, session: AgentSession, batch: AgentRequest[]): AgentRequest[];
  rebrief(taskId: number, cause?: string): string | undefined;
};
export type Composed = { batch: AgentRequest[]; prompt: string; pending?: string };
// refused: a privacy check does not let these words out; empty: a hook took them meanwhile.
export type ComposeResult = { ok: true; composed: Composed } | { ok: false; why: 'refused' | 'empty' };

export function composeBatch(deps: ComposeDeps, logical: string, batch: AgentRequest[], note: string | undefined,
  session: AgentSession, seat: string | undefined): ComposeResult {
  const { store } = deps;
  if (!allowTaskOutbound(store, logical, batch, deps.seats, seat, deps.disabledSeats(), deps.now())) return { ok: false, why: 'refused' };
  const retry = continuation(store, batch);
  if (retry) {
    if (retry.dueAt > deps.now() || retry.sessionRow !== session.id || retry.sessionId !== session.sessionId || session.kind !== 'claude' || session.pendingAction) return { ok: false, why: 'empty' };
    batch = continuationMembers(store, batch, retry.root).filter(r => store.agentRequest(r.requestId)?.status === 'queued');
    return batch.length ? { ok: true, composed: { batch, prompt: CONTINUE_PROMPT } } : { ok: false, why: 'empty' };
  }
  batch = deps.notices(logical, session, batch);
  // A task's session started after a seat switch, or a new conversation heya marked, knows nothing of the task yet.
  const pending = isTaskLogical(logical) && !note ? pendingRebrief(store, taskIdOf(logical)) : undefined;
  const rewound = store.prepare('SELECT 1 FROM task_undo_sessions WHERE sessionRow=?').get(session.id);
  const rebrief = !rewound && isTaskLogical(logical) && (pending || (!store.agentSessionUsed(session.id) && store.latestEndedAgentSession(logical)))
    ? deps.rebrief(taskIdOf(logical), pending) : undefined;
  // A hook may have handed some of these to the busy agent meanwhile.
  batch = batch.map(request => store.agentRequest(request.requestId)).filter((request): request is AgentRequest => request?.status === 'queued');
  if (!batch.length) return { ok: false, why: 'empty' };
  const body = [rebrief, note, buildBatchPrompt(batch)].filter(Boolean).join('\n\n');
  const blankUndo = rewound && session.sessionId === null && !store.prepare('SELECT 1 FROM task_undo_forks WHERE sessionRow=?').get(session.id);
  // A locked task never takes the lead's hands-off appendix: it may not hand its words to another seat (DeepSeek 评审).
  const handsOff = blankUndo && handsoffActive(store, taskIdOf(logical)) && !taskLock(store.db, taskIdOf(logical));
  const prompt = taskOutboundText(store, logical, blankUndo
    ? taskPrompt(taskIdOf(logical), body, undefined, undefined, false, true, [], true, undefined, handsOff) + (handsOff ? HANDSOFF_PROMPT : '')
    : body, seat);
  return { ok: true, composed: { batch, prompt, ...(pending ? { pending } : {}) } };
}

// The requests go in flight and their marker's receipt is stored in one transaction,
// before anything is typed or any start runs. Returns the marker to append to
// the very text the session gets; the caller keeps the batch ID for a later take-back.
export function beginBatchDelivery(store: Store, logical: string, batch: AgentRequest[], sessionRow: number, startGen: number,
  now: number): { batchId: string; marker: string } {
  const batchId = randomUUID(), marker = deliveryMarker();
  store.beginAgentDelivery(batch.map(request => request.requestId),
    { marker, protocol: DELIVERY_PROTOCOL, logical, batchId, sessionRow, startGen }, now);
  return { batchId, marker };
}

export type CarriedBatch = { batchId: string; batch: AgentRequest[]; pending?: string };
export type CarrierDeps = {
  store: Store; logical: string; now(): number;
  compose(session: AgentSession): ComposeResult;
  attachments?: (logical: string, text: string) => Promise<string>;
  event(batch: AgentRequest[], result: string): void;
  refused(): void; ingest(): void;
};
// The batch a start will carry: its receipt and marker are stored against this
// start's generation before the process exists; the words return with the marker for
// its argv, and a failure after that puts the batch back (the old marker association
// kept). Only ever offered to a start this call really runs.
export function startCarrier(deps: CarrierDeps): { first: FirstPrompt; carried(): CarriedBatch | undefined; withdraw(): boolean } {
  let carried: CarriedBatch | undefined;
  const withdraw = (): boolean => {
    if (!carried) return false;
    const taken = takeBack(deps.store, carried.batchId, carried.batch, deps.ingest, deps.now());
    if (taken) deps.event(carried.batch, 'start-requeued');
    carried = undefined;
    return taken;
  };
  const first: FirstPrompt = async session => {
    const composed = deps.compose(session);
    if (!composed.ok) { if (composed.why === 'refused') deps.refused(); return undefined; }
    const { batch, prompt, pending } = composed.composed;
    let begun: { batchId: string; marker: string };
    try {
      // The note's table is made outside the transaction below, where a rollback cannot take it.
      ensureStartPromptTable(deps.store);
      // One transaction: the requests, their receipt and the start note land together, so a
      // crash can never leave a carried-looking batch without its note.
      begun = deps.store.transaction(() => {
        const begun = beginBatchDelivery(deps.store, deps.logical, batch, session.id, session.startGen, deps.now());
        noteStartPrompt(deps.store, begun.batchId, session.id, session.startGen, deps.now(), pending !== undefined, session);
        return begun;
      });
    } catch { deps.event(batch, 'start-prompt-failed'); return undefined; }
    carried = { batchId: begun.batchId, batch, ...(pending ? { pending } : {}) };
    try {
      const text = await batchText(deps.attachments, deps.logical, prompt);
      deps.event(batch, 'sending:start');
      return withDeliveryMarker(text, begun.marker);
    } catch (error) {
      withdraw();
      deps.event(batch, error instanceof HerdrError ? error.code : 'start-prompt-failed');
      return undefined;
    }
  };
  return { first, carried: () => carried, withdraw };
}

export type DeliverDeps = {
  store: Store; logical: string; now(): number; herdr: Pick<Herdr, 'prompt'> & Partial<Pick<Herdr, 'readAgent'>>; log?(line: string): void;
  attachments?: (logical: string, text: string) => Promise<string>;
  event(batch: AgentRequest[], result: string): void;
  uncertain(batch: AgentRequest[], content: string): void;
  preview(batch: AgentRequest[]): string;
  clearRebrief(taskId: number): void; pokeIn(ms: number): void;
  native?(session: AgentSession, batch: AgentRequest[], prompt: string): Promise<void>;
};
// A composed batch into a session already up: the native runtime, or the marker typed
// with herdr. The receipt is stored before typing; a type that certainly did not
// happen goes back to the queue, an uncertain one is reported and never retyped.
export async function deliverComposed(deps: DeliverDeps, session: AgentSession, agentName: string, composed: Composed, windows = isWindows): Promise<void> {
  const { batch, prompt, pending } = composed;
  if (session.kind === 'native-api') {
    if (!deps.native) throw new Error('原生 API 运行时不可用');
    await deps.native(session, batch, prompt);
    if (pending) deps.clearRebrief(taskIdOf(deps.logical));
    deps.pokeIn(1000); return;
  }
  const begun = beginBatchDelivery(deps.store, deps.logical, batch, session.id, session.startGen, deps.now());
  // Keep assigned metadata for deterministic notice keys on this attempt.
  const sending = batch.map(request => ({ ...request, batchId: begun.batchId }));
  try {
    const body = await batchText(deps.attachments, deps.logical, prompt);
    const text = withDeliveryMarker(body, begun.marker);
    const windowsClaude = windows && session.kind === 'claude' && session.logical === 'main';
    const split = windows && session.kind === 'codex' || windowsClaude;
    const report = split ? promptReport(deps, session, begun.batchId) : undefined;
    if (split) {
      try {
        const pendingEnter = () => canPressPromptEnter(deps.store, session, begun.marker, begun.batchId);
        await deps.herdr.prompt(agentName, text, windowsClaude ? async () => {
          const screen = await deps.herdr.readAgent?.(agentName, 40).catch(() => '') ?? '';
          return shouldPressEnter(screen, begun.marker, 0, true) && pendingEnter();
        } : pendingEnter, report,
          windowsClaude ? async () => {
            const screen = await deps.herdr.readAgent?.(agentName, 40).catch(() => '') ?? '';
            const current = deps.store.currentAgentSession(session.logical);
            return current !== undefined && claudeTurnFinished(current) && emptyClaudeComposer(screen)
              && canPressPromptEnter(deps.store, session, begun.marker, begun.batchId);
          } : undefined);
      } catch (error) {
        // Both errors may leave the batch in the composer. Check the screen
        // before pressing Enter and keep the original receipt.
        if (!(error instanceof HerdrError && ['paste_unconfirmed', 'enter_unconfirmed'].includes(error.code))) throw error;
        deps.event(batch, error.code);
      }
    } else await deps.herdr.prompt(agentName, text);
    if (session.kind === 'claude' || split) {
      try {
        const pasteChars = split && session.kind === 'codex' ? (/^\s*[/@]/.test(text) ? 0 : codexPasteChars(text)) : null;
        deps.store.recordPromptEnter(begun.batchId, begun.marker, text.split('\n').length, session.id, session.startGen, deps.now(), pasteChars, pasteChars ? codexPasteText(body).split(/\r\n?|\n/).map(line => line.trim()).join('').slice(0, 8192) : null);
      } catch { report?.('enter-retry', 'skipped-note-write-failed'); }
    }
    if (pending) deps.clearRebrief(taskIdOf(deps.logical));
    deps.event(batch, 'sending');
  } catch (error) {
    if (error instanceof HerdrError && ['agent_blocked', 'agent_not_found', 'unavailable'].includes(error.code)) {
      deps.store.transitionAgentRequests(batch.map(request => request.requestId), 'queued', undefined, deps.now());
      deps.event(batch, error.code);
    } else deps.uncertain(sending, `这几条消息不确定 Heya 收到没有，没有自动重发；需要的话请重发：${deps.preview(batch)}`);
  }
}

function canPressPromptEnter(store: Store, session: AgentSession, marker: string, batchId: string): boolean {
  const current = store.currentAgentSession(session.logical);
  return current?.id === session.id && current.startGen === session.startGen && current.status === 'active'
    && store.agentDeliveryReceipt(marker)?.status === 'pending'
    && store.inFlightAgentRequests(session.logical).some(request => request.batchId === batchId && request.status === 'sending');
}

function promptReport(deps: { now(): number; log?(line: string): void }, session: Pick<AgentSession, 'logical' | 'id' | 'startGen' | 'kind'>, batchId: string): (stage: Parameters<PromptReport>[0], result: string, reason?: string) => void {
  return (stage, result, reason) => {
    try {
      deps.log?.(JSON.stringify({ event: `windows-${session.kind}-prompt`, logical: session.logical, batchId,
        sessionRow: session.id, startGen: session.startGen, at: deps.now(), stage, result, reason }));
    } catch { /* Diagnostics must not affect dispatch. */ }
  };
}

export type EnterDeps = {
  store: Store; now(): number; log?(line: string): void; windows?: boolean;
  // readAgent/sendKeys are optional in the runtime interface: without them nothing is done.
  herdr: Partial<Pick<Herdr, 'getAgent' | 'readAgent' | 'sendKeys'>>;
  event(batch: AgentRequest[], result: string): void;
};
// When the typed words are checked for and the batch is judged uncertain.
export const ENTER_FIRST_MS = 10_000, ENTER_LIMIT_MS = 120_000;

// The one screen action heya takes on a typed batch: if the text
// it typed is still in the input box, send Enter once. Checked at about 10 s and again
// just before the 120 s uncertain. A Windows Codex read failure opens a 10 s retry loop
// between those checks. Only while sending, in idle/done (or verified Windows Claude unknown), and
// at most once per batch (the record makes that survive a restart). Delivery is still
// claimed by the marker-bearing UserPromptSubmit alone: nothing is retyped or resent, and
// the batch's status is never changed here.
export async function supplementPromptEnter(deps: EnterDeps, batch: AgentRequest[]): Promise<number | undefined> {
  const batchId = batch[0]?.batchId, now = deps.now();
  if (!batchId) return undefined;
  const note = deps.store.promptEnter(batchId);
  if (!note) return undefined;
  // Already pressed — in this process or before a restart: the press time still keeps a
  // 120 s check in the same pass from judging the batch.
  if (note.pressed) return note.at;
  if (note.checks >= 2) return undefined;
  // The same clock the 120 s check uses (the batch's own update), so the last look is never
  // skipped by the gap between going sending and the words being typed.
  const since = Math.max(...batch.map(request => request.updatedAt));
  const final = now - since >= ENTER_LIMIT_MS;
  const logical = batch[0]!.logical;
  const session = deps.store.currentAgentSession(logical);
  const sameStart = session?.id === note.sessionRow && session.startGen === note.startGen;
  const codex = note.pasteChars !== null || (sameStart && session.kind === 'codex');
  const windowsClaude = (deps.windows ?? isWindows) && sameStart && session.kind === 'claude' && logical === 'main';
  if (!final && (note.checks >= 1 || now - (codex ? note.at : since) < ENTER_FIRST_MS)) return undefined;
  const stage = final ? 2 : 1;
  const report = codex || windowsClaude ? promptReport(deps, { logical, id: note.sessionRow, startGen: note.startGen, kind: codex ? 'codex' : 'claude' }, batchId) : undefined;
  const { getAgent, readAgent, sendKeys } = deps.herdr;
  // Only the very session generation the words were typed into can have them on screen.
  // TODO: recognize agy's idle > input box before resending Enter.
  if (!sameStart || (session.kind !== 'claude' && session.kind !== 'codex') || !getAgent || !readAgent || !sendKeys) {
    if (report) {
      report('enter-retry', sameStart ? 'skipped-terminal-api' : 'skipped-session-changed');
      deps.store.markPromptEnter(batchId, stage, false, now);
    }
    return undefined;
  }
  let result = 'skipped-agent-missing';
  let checking = true, reason: string | undefined;
  let pressed = false, pressedAt = now;
  try {
    const agent = await getAgent(session.agentName);
    checking = false;
    if (agent) result = 'skipped-agent-not-idle';
    // Windows Claude requires visible proof of the batch in every candidate state.
    if (agent && (agent.agent_status === 'idle' || agent.agent_status === 'done' || (windowsClaude && agent.agent_status === 'unknown'))) {
      checking = true;
      const screen = await readAgent(session.agentName, 40);
      checking = false;
      result = 'skipped-composer-mismatch';
      const matches = codex
        ? codexInputHasMarker(screen, note.marker, note.pasteChars, visible => matchesPromptEnterPrefix(deps.store, note, visible))
        : shouldPressEnter(screen, note.marker, note.lines, windowsClaude);
      if (matches && (codex || windowsClaude) && (!canPressPromptEnter(deps.store, session, note.marker, batchId)
        || deps.store.promptEnter(batchId)?.pressed)) {
        result = 'skipped-stale-claimed-or-pressed';
      } else if (matches) {
        // Record the attempt before the key goes in: a sendKeys that throws (or whose
        // answer is lost) is never retried. A record that cannot be written means no press.
        pressedAt = deps.now();
        deps.store.markPromptEnter(batchId, stage, true, pressedAt);
        pressed = true;
        report?.('enter-retry', 'attempt');
        await sendKeys(session.agentName, ['enter']);
        result = 'rpc-ok';
      }
    }
  } catch (error) {
    result = pressed ? 'unconfirmed' : 'skipped-check-failed';
    if (codex && checking) {
      reason = error instanceof HerdrError && /^(timeout|unavailable|aborted|protocol|output_limit|agent_not_found|agent_blocked)$/.test(error.code)
        ? error.code : error instanceof HerdrError && error.refused ? 'rpc-refused' : 'read-error';
    }
  }
  report?.('enter-retry', result, reason);
  // The look itself is recorded even when nothing was pressed; a pressed attempt was
  // already written above, before the key went in.
  const retry = codex && !final && (reason !== undefined || note.at > note.createdAt) && result !== 'skipped-stale-claimed-or-pressed';
  if (!pressed) deps.store.markPromptEnter(batchId, retry ? 0 : stage, false, now);
  if (pressed) deps.event(batch, 'enter');
  return pressed ? pressedAt : undefined;
}

// What a task on another Mac gets: the owner's pictures named by their path there.
export async function batchText(attachments: ((logical: string, text: string) => Promise<string>) | undefined,
  logical: string, prompt: string): Promise<string> {
  return attachments && isTaskLogical(logical) ? attachments(logical, prompt) : prompt;
}
