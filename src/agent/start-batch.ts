import type { DatabaseSync } from 'node:sqlite';
import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import type { Herdr } from './herdr.ts';
import type { AgentSessionResult } from './session.ts';
import { clearRebrief } from './reopen.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';

// A batch given to a starting process as its first prompt. Its
// words go into the start's command line, so they are neither typed nor lost: it
// waits for that start's UserPromptSubmit. The note says which start and which
// terminal, so a batch typed into a session already up is never mistaken for one, a
// replaced start can take it back (only after that terminal is closed), and a daemon
// restart can tell them apart. The delivery receipt itself stays in the store
//: taking a batch back never forgets its marker.
// Columns are added to an old store in place. Every call checks the shape: a table
// created inside a transaction that rolls back is gone with it, and must not be
// remembered as made (this used to leave a store that could not record a start note).
function table(db: DatabaseSync): DatabaseSync {
  const have = new Set((db.prepare('PRAGMA table_info(agent_start_prompts)').all() as { name?: string }[]).map(row => row.name));
  if (!have.size) {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_start_prompts (batchId TEXT PRIMARY KEY, sessionRow INTEGER NOT NULL,
      startGen INTEGER NOT NULL, at INTEGER NOT NULL, rebrief INTEGER NOT NULL DEFAULT 0, workspaceId TEXT, paneId TEXT, closed INTEGER NOT NULL DEFAULT 0)`);
    return db;
  }
  for (const [column, type] of START_PROMPT_COLUMNS) if (!have.has(column)) db.exec(`ALTER TABLE agent_start_prompts ADD COLUMN ${column} ${type}`);
  return db;
}
const START_PROMPT_COLUMNS: [string, string][] = [
  // A store written before the rebrief column: the batch went in with
  // nothing to clear, so every existing note reads as rebrief=0.
  ['rebrief', 'INTEGER NOT NULL DEFAULT 0'],
  // The terminal that carried the batch: a requeue closes it first.
  ['workspaceId', 'TEXT'], ['paneId', 'TEXT'],
  // session.ts saw that terminal gone and replaced it: the prompt can no longer be
  // submitted, so this note takes the "process exited" way back.
  ['closed', 'INTEGER NOT NULL DEFAULT 0'],
];
// Called outside the start's transaction: the note is written in one, and a
// table created inside a transaction that rolls back goes with it.
export function ensureStartPromptTable(store: Store): void { table(store.db); }

// rebrief: this batch carried the task's pending rebrief, to be cleared only once a marked
// submission claims it (, docs/design/tasks.md「重新打开已关闭的任务」).
export function noteStartPrompt(store: Store, batchId: string, sessionRow: number, startGen: number, now: number,
  rebrief = false, terminal: { workspaceId?: string | null; paneId?: string | null } = {}): void {
  table(store.db).prepare('INSERT OR REPLACE INTO agent_start_prompts(batchId,sessionRow,startGen,at,rebrief,workspaceId,paneId) VALUES (?,?,?,?,?,?,?)')
    .run(batchId, sessionRow, startGen, now, rebrief ? 1 : 0, terminal.workspaceId ?? null, terminal.paneId ?? null);
}
export function dropStartPrompt(store: Store, batchId: string): void {
  table(store.db).prepare('DELETE FROM agent_start_prompts WHERE batchId=?').run(batchId);
}
type StartPrompt = { sessionRow: number; startGen: number };
type StartNote = StartPrompt & { at: number; rebrief?: number; workspaceId?: string | null; paneId?: string | null; closed?: number };
function startNote(store: Store, batchId: string | null | undefined): StartNote | undefined {
  if (!batchId) return undefined;
  return table(store.db).prepare('SELECT sessionRow,startGen,at,rebrief,workspaceId,paneId,closed FROM agent_start_prompts WHERE batchId=?').get(batchId) as StartNote | undefined;
}
const stillSending = (batch: readonly AgentRequest[]) => batch.length > 0
  && batch.every(request => request.status === 'sending' && request.batchId === batch[0]!.batchId);

// How this batch stands with the start it went in with:
// waiting — that start has not reported in (SessionStart), so its 120 s has not begun;
// reported — it reported in; the note's updatedAt is that moment, so the usual check runs;
// lost — the row was replaced or a later start began: that start is no longer this row's,
// and its terminal must be closed before the words go back (it may still be alive).
export type StartPromptState = 'waiting' | 'reported' | 'lost';
export function startPromptState(store: Store, batch: readonly AgentRequest[], session: AgentSession | undefined): StartPromptState | undefined {
  if (!stillSending(batch)) return undefined;
  const note = startNote(store, batch[0]!.batchId);
  if (!note) return undefined;
  if (!session || session.id !== note.sessionRow || session.startGen !== note.startGen) return 'lost';
  return session.status === 'starting' ? 'waiting' : 'reported';
}

// When this start was given the batch: the limit is this start's own, never a clock
// left behind by an earlier start of the same session (: the main
// session's shared notReadySince made every later start's batch expire at once).
export function startPromptSince(store: Store, batch: readonly AgentRequest[]): number {
  if (!batch.length) return Infinity;
  return startNote(store, batch[0]!.batchId)?.at ?? Math.min(...batch.map(request => request.updatedAt));
}

type StartHerdr = Pick<Herdr, 'closeWorkspace' | 'paneTerminal'>;
// Ends the terminal that carried this batch. A batch may go back to the
// queue only once the process holding it certainly cannot submit it any more: the
// terminal is closed, and the terminal's end or absence is confirmed. True when there
// is no terminal to close, or it is certainly gone. A start from before the terminal
// columns fell back to the row's own terminal, and only while it is the same start.
// Once the row began a later start, the note's terminal is the row's name,
// which every generation carries: closing by it would close the *new* start. Nothing is
// closed then; only that name having no live terminal proves the old process is gone.
export async function closeStartTerminal(store: Store, herdr: Partial<StartHerdr> | undefined, batchId: string | null | undefined): Promise<boolean> {
  const note = startNote(store, batchId);
  if (!note || note.closed) return true;
  let workspaceId = note.workspaceId ?? null, paneId = note.paneId ?? null;
  const row = store.agentSession(note.sessionRow);
  if (row && row.startGen !== note.startGen) {
    if (workspaceId === null && paneId === null) return false;
    if (!herdr?.paneTerminal) return false;
    try { return await herdr.paneTerminal(paneId ?? workspaceId!) === undefined; } catch { return false; }
  }
  if (workspaceId === null && paneId === null) {
    if (!row || row.startGen !== note.startGen) return false;
    workspaceId = row.workspaceId; paneId = row.paneId;
  }
  const target = workspaceId ?? paneId;
  if (!target) return true;
  if (!herdr?.closeWorkspace || !herdr.paneTerminal) return false;
  try { await herdr.closeWorkspace(target); } catch { return false; }
  try { return await herdr.paneTerminal(paneId ?? target) === undefined; } catch { return false; }
}

// session.ts found this session's old terminal and is replacing it. Whether
// that terminal is certainly gone, so the earlier generation's notes can be marked closed.
// The first look's evidence is that the terminal is absent, or — only for the old runtime —
// that the live terminal's id changed: under hc a live pane reports its own id, the same
// one the row stored, so that case never arises there. closeWorkspace swallows
// agent_not_found and some terminal.rm failures, and the process may still be exiting, so
// after closing it the terminal is looked at again: only an absent terminal proves it
// gone. A look that throws proves nothing.
export async function oldTerminalGone(herdr: Pick<Herdr, 'closeWorkspace' | 'paneTerminal'>,
  session: Pick<AgentSession, 'paneId' | 'workspaceId' | 'terminalId'>, terminalId: string | undefined,
  log: (error: unknown) => void): Promise<boolean> {
  const gone = terminalId === undefined || session.terminalId !== null;
  const { paneId, workspaceId } = session;
  if (workspaceId === null) return gone;
  try { await herdr.closeWorkspace(workspaceId); } catch (error) { log(error); }
  if (paneId === null) return false;
  try { return await herdr.paneTerminal(paneId) === undefined; } catch { return false; }
}

// session.ts replaced this session's terminal and confirmed the old one is gone (or
// closed it) before beginning the next generation: every note of an
// earlier generation rode a terminal that cannot submit any more, so putting its batch
// back needs no further proof. Called before beginAgentStart, while that is still true.
export function closeStartPromptsBefore(store: Store, sessionRow: number, beforeGen: number): void {
  table(store.db).prepare('UPDATE agent_start_prompts SET closed=1 WHERE sessionRow=? AND startGen<?').run(sessionRow, beforeGen);
}

// Whether this start still has a carried batch waiting for its SessionStart.
// session.ts must not take a codex start for active before that report. The note outlives
// a batch that left sending (uncertain, interrupted, abandoned) so a late submission can
// still clear the rebrief it carried; it no longer keeps the start waiting then.
export function startPromptWaiting(store: Store, sessionRow: number, startGen: number): boolean {
  return table(store.db).prepare(`SELECT 1 FROM agent_start_prompts p WHERE p.sessionRow=? AND p.startGen=?
    AND EXISTS (SELECT 1 FROM agent_requests r WHERE r.batchId=p.batchId AND r.status='sending') LIMIT 1`)
    .get(sessionRow, startGen) !== undefined;
}

// The batch this submission claimed is the in-flight one: its start wait is over, and a
// task's rebrief it carried is cleared only now. A late old marker claims another batch
// and must not end this start's wait. True when this start's note was dropped.
export function claimStartPrompt(store: Store, batchId: string | null | undefined, markers: readonly string[], logical: string): boolean {
  if (!batchId || !markers.length) return false;
  const note = table(store.db).prepare('SELECT rebrief FROM agent_start_prompts WHERE batchId=?').get(batchId) as { rebrief?: number } | undefined;
  if (!note || !store.agentDeliveryMarkers(batchId).some(marker => markers.includes(marker))) return false;
  dropStartPrompt(store, batchId);
  if (note.rebrief && isTaskLogical(logical)) clearRebrief(store, taskIdOf(logical));
  return true;
}

// Its start reported in (SessionStart): the usual 120 s counts from here, not from a
// start that may have waited on a popup or a login shell.
export function startPromptReported(store: Store, sessionRow: number, startGen: number, now: number): void {
  table(store.db).prepare(`UPDATE agent_requests SET updatedAt=? WHERE sessionRow=? AND status='sending'
    AND batchId IN (SELECT batchId FROM agent_start_prompts WHERE sessionRow=? AND startGen=?)`)
    .run(now, sessionRow, sessionRow, startGen);
}

// Takes a batch back from a start that certainly never submitted it: the hooks are
// read first, and it must still be sending in that same batch. It is queued again,
// never counted as a resend, and its receipt (with the old marker) is kept.
// The caller must have made that certainty: the process never ran, it exited (this
// ingest is the confirmation), or closeStartTerminal confirmed its terminal is gone.
// True when it was taken back.
export function takeBack(store: Store, batchId: string, batch: readonly AgentRequest[], ingest: () => void, now: number): boolean {
  ingest();
  // Read the rows again: the caller's copies were taken before they went in flight.
  const still = batch.length > 0 && batch.every(request => {
    const row = store.agentRequest(request.requestId);
    return row?.status === 'sending' && row.batchId === batchId;
  });
  dropStartPrompt(store, batchId);
  if (!still) return false;
  store.transitionAgentRequests(batch.map(request => request.requestId), 'queued', undefined, now);
  return true;
}

// The carry's own log line: taken back, never sent. True when it went back.
export function requeueStartBatch(store: Store, batch: readonly AgentRequest[], ingest: () => void, now: number,
  event: (batch: AgentRequest[], result: string) => void): boolean {
  const batchId = batch[0]?.batchId;
  if (!batchId || !takeBack(store, batchId, batch, ingest, now)) return false;
  event([...batch], 'start-requeued');
  return true;
}

// What a put-back did: it went back to the queue; nothing was put back because the rows
// are no longer this sending batch (a submission claimed it meanwhile); or its terminal
// could not be closed or confirmed, so the batch stays sending.
export type RequeueResult = 'requeued' | 'taken' | 'blocked';
export type CarryDeps = { store: Store; herdr: Partial<StartHerdr> | undefined; ingest(): void; now(): number;
  event(batch: AgentRequest[], result: string): void };
// The one way a carried batch goes back: close the terminal that has the words (unless its
// process certainly exited), then read the hooks and queue what is still sending.
export async function requeueCarried(deps: CarryDeps, batch: AgentRequest[], certain = false): Promise<RequeueResult> {
  const batchId = batch[0]?.batchId;
  if (!batchId) return 'taken';
  if (!certain && !await closeStartTerminal(deps.store, deps.herdr, batchId)) return 'blocked';
  return requeueStartBatch(deps.store, batch, deps.ingest, deps.now(), deps.event) ? 'requeued' : 'taken';
}

// Close this start's terminal (and confirm it is gone), then put the batch back. `certain`
// is for a process that certainly exited (agent_exited): the hooks alone decide.
export type CarryRequeue = (certain: boolean) => Promise<RequeueResult>;

export type WatchStartDeps = {
  store: Store; logical: string; batch: AgentRequest[]; session: AgentSession | undefined; now(): number;
  ensure(): Promise<AgentSessionResult>;
  requeue: CarryRequeue;
  over(): boolean; look(over: boolean): Promise<string | undefined>;
  uncertain(): void;
  // The main session's start limit: tell the owner once when it goes back.
  notice?(text: string): void;
  // A typed Claude batch still sending: one Enter if its words sit in the input box
  //. Never a resend; the marker alone still claims the turn.
  // The time it was pressed, if it has been (this pass or an earlier one).
  enter?(): Promise<number | undefined>;
};
// After a 120 s check that just pressed Enter, the key may still become this batch's
// UserPromptSubmit. Judge it this much later, from the press, before calling it uncertain.
export const ENTER_GRACE_MS = 10_000;
// The sending branch of watch(): a carried batch waits for its start as ever (popups,
// the task's limit), a reported one counts its 120 s from that report, a typed one counts
// from sending (with its one Enter check), and one whose start is gone goes back to the
// queue once its terminal is closed.
export async function watchSendingBatch(deps: WatchStartDeps & { state: StartPromptState | undefined }): Promise<void> {
  // A terminal that could not be closed is tried again next pass; only this start's own
  // limit may report it uncertain (: a momentary failure is no verdict).
  if (deps.state === 'lost') { if (await deps.requeue(false) === 'blocked' && deps.over()) deps.uncertain(); return; }
  if (deps.state === 'waiting' && deps.session) { await waitStart({ ...deps, session: deps.session }); return; }
  // No start note: typed into a session already up. A carried batch's words are in the argv.
  const passStarted = deps.now();
  const pressedAt = deps.state === undefined && deps.enter ? await deps.enter() : undefined;
  if (deps.now() - Math.max(...deps.batch.map(request => request.updatedAt)) < 120_000) return;
  // A 120 s check that pressed Enter is no verdict in the same pass, however long the key
  // took; from the press on, give UserPromptSubmit ENTER_GRACE_MS. A press from the earlier
  // 10 s look is long past by then.
  if (pressedAt !== undefined && (pressedAt >= passStarted || deps.now() - pressedAt < ENTER_GRACE_MS)) return;
  deps.uncertain();
}

// After a daemon restart a carried batch is judged by what its start had done when the
// daemon went down. One that had reported in (SessionStart arrived) but whose
// submission never named it is uncertain once, never sent again: the process that got
// the words is the old daemon's to watch no more. One whose start never reported never
// took them: its terminal is closed first, and only then does it go back to the queue;
// if it cannot be closed (or that cannot be confirmed) it stays sending, is retried by
// the normal watch and is uncertain at this start's own limit, never resent.
// A typed batch has no start note: as before, a restart is uncertain, not a resend.
export async function recoverStart(deps: { store: Store; sending: AgentRequest[]; session: AgentSession | undefined;
  now(): number; over(): boolean; requeue: CarryRequeue; uncertain(): void }): Promise<void> {
  const state = startPromptState(deps.store, deps.sending, deps.session);
  // The normal watch takes over after this; a terminal not closable right now is retried
  // there until this start's own limit, not reported uncertain at once.
  if (state === 'waiting' || state === 'lost') { if (await deps.requeue(false) === 'blocked' && deps.over()) deps.uncertain(); }
  else deps.uncertain();
}

export type StartWaitDeps = {
  store: Store; logical: string; batch: AgentRequest[]; session: AgentSession; now(): number;
  // The session manager, to look at the start as ever (a popup it answers, a stuck start it tells of).
  ensure(): Promise<AgentSessionResult>;
  // The task's start limit (stuck-restart.ts), the result logged by the caller.
  over(): boolean;
  look(over: boolean): Promise<string | undefined>;
  requeue: CarryRequeue;
  // A terminal that cannot be closed: the batch stays sending and is reported uncertain.
  uncertain(): void;
  // The main session's start limit: tell the owner once when it goes back.
  notice?(text: string): void;
};
// A batch waiting for its start: until that start's SessionStart arrives, its wait
// is the start's, never the 120 s check's. A start that plainly did not take, or one
// restarted at the limit, takes the batch back to the queue only after its terminal is
// closed: the process that carried the words may still be alive on a popup or a login
// shell. What cannot be closed stays sending, and is reported uncertain at the limit.
export async function waitStart(deps: StartWaitDeps): Promise<void> {
  let result: AgentSessionResult;
  try { result = await deps.ensure(); }
  catch {
    // A look that failed is no proof the process is gone either: close its terminal and put
    // the batch back, and judge a terminal that cannot be closed at this start's own limit.
    if (await deps.requeue(false) === 'blocked' && deps.over()) deps.uncertain();
    return;
  }
  const after = deps.store.currentAgentSession(deps.logical);
  // Ended at once: the process is gone, so the hooks alone decide. Replaced by a later
  // start, or no row left: the old process may still be alive, so close its terminal.
  if (result.state === 'exited') { await deps.requeue(true); return; }
  if (!after || after.id !== deps.session.id || after.startGen !== deps.session.startGen) {
    if (await deps.requeue(false) === 'blocked' && deps.over()) deps.uncertain();
    return;
  }
  // Up and at work: the hooks (UserPromptSubmit) settle it. Up and idle, or active: the check above.
  if (result.state === 'busy' || result.state === 'ready') return;
  // At this start's own limit the main session closes its terminal, reads the hooks again,
  // and puts a still-unreported batch back, telling the owner once.
  if (deps.logical === 'main' && deps.over()) {
    const put = await deps.requeue(false);
    if (put === 'requeued') deps.notice?.('heya 已经启动，但没收到它的启动事件（hook 可能没接上），消息先排着。');
    if (put === 'blocked') deps.uncertain();
    return;
  }
  const looked = await deps.look(deps.over());
  // start-retry: the session was closed for a new start, the words with it (confirmed above).
  if (looked === 'start-retry') { if (await deps.requeue(false) === 'blocked' && deps.over()) deps.uncertain(); return; }
  // A task's carried batch has its own start limit too: the look above only
  // restarts a stuck start, and a restart that keeps failing left it sending for good. At
  // the limit its terminal is closed and the batch goes back (as the main session's does);
  // one that cannot be closed is uncertain, reported the way a task's failures are.
  if (deps.logical !== 'main' && deps.over() && await deps.requeue(false) === 'blocked') deps.uncertain();
}
