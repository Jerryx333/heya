import { redact } from '../security/redact.ts';
import { dirname } from 'node:path';
import { taskHandsoff } from './task-handsoff.ts';
import { markHandsoffSession } from '../agent/handsoff-flag.ts';
import { NO_APPROVAL_DEADLINE, OWN_APPROVAL } from './approval.ts';
import type { Store } from './index.ts';
import { transferDeferredCards } from './approval-rotation.ts';
import { nativeHistory } from './native-state.ts';

export type AgentSessionStatus = 'starting' | 'active' | 'ended';
export type HistorySession = Pick<AgentSession, 'id' | 'createdAt' | 'endedAt' | 'transcriptPath'> & { archive: string | null; native?: import('./native-state.ts').NativeHistoryEntry[] };
export type TranscriptArchive = { sessionRow: number; name: string; sourcePath: string; sourceSize: number; bytes: number; archivedAt: number; endedAt: number };
export type TranscriptArchiveCandidate = { sessionRow: number; endedAt: number | null; transcriptPath: string;
  sourcePath: string | null; sourceSize: number | null; prunedAt: number | null };
export type AgentAlert = { kind: 'auth' | 'quota'; detail: string; since: number; updatedAt: number };
export type AgentSession = {
  id: number; logical: string; kind: string; model: string | null; agentName: string;
  paneId: string | null; workspaceId: string | null; terminalId: string | null; sessionId: string | null; cwd: string; tokenHash: string;
  status: AgentSessionStatus; createdAt: number; endedAt: number | null;
  // Incremented by every start; hooks of that start carry it.
  startGen: number;
  launchFingerprint?: string | null;
  // Owner overrides (/effort); model lives in `model`. pendingAction is a
  // command waiting for the session to be idle: 'new' rotates with a handoff,
  // 'restart' restarts the agent with --resume (after /model or /effort).
  seat: string | null; pendingSeat: string | null;
  effort: string | null; pendingAction: 'new' | 'restart' | 'fallback' | null;
  // Input tokens of the last assistant message, and when the last turn ended.
  contextTokens: number | null; lastTurnAt: number | null;
  // The agent's transcript (from hook payloads), read to settle turns whose end was lost.
  transcriptPath: string | null;
  // What its agent still runs in the background, as JSON (background.ts): what the last
  // Stop listed, less the agents ended since; null before a Stop listed anything.
  background: string | null;
  // When a prompt last began a turn of its (UserPromptSubmit, any): after lastTurnAt, a turn is open.
  promptAt: number | null;
  activePromptId?: string | null;
  taskNotificationEndedAt?: number | null;
};
export type NewAgentSession = Pick<AgentSession, 'logical' | 'kind' | 'agentName' | 'cwd' | 'tokenHash'> & { seat?: string | null; model?: string | null; effort?: string | null };
// The agents' sessions: rows, tokens, options, handoffs, alerts and fallbacks, and old sessions'
// transcripts and archives, as Store's methods of the same names.
export function createAgentSession(store: Store, input: NewAgentSession, now = Date.now()): AgentSession {
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(input.agentName)) throw new Error('Invalid agent name');
  if (!/^[a-f0-9]{64}$/.test(input.tokenHash)) throw new Error('Invalid agent token hash');
  // A savepoint: the session row and its event commit together, inside a caller's transaction too.
  store.db.exec('SAVEPOINT agent_session');
  try {
    const previousSession = latestAgentSession(store, input.logical);
    const id = Number(store.prepare(`INSERT INTO agent_sessions(logical,kind,model,effort,seat,agentName,cwd,tokenHash,status,createdAt)
      VALUES (?,?,?,?,?,?,?,?,'starting',?)`).run(input.logical, input.kind, input.model ?? null, input.effort ?? null, input.seat ?? null,
      input.agentName, input.cwd, input.tokenHash, now).lastInsertRowid);
    if (input.logical === 'main') transferDeferredCards(store, previousSession, input, id);
    if (input.logical === 'main' && store.eventOutlets) {
      const previous = store.prepare("SELECT r.reason FROM agent_sessions s JOIN app_rotations r ON r.sessionId=s.id WHERE s.id=(SELECT MAX(id) FROM agent_sessions WHERE logical='main' AND id<?)").get(id);
      if (!previous) store.writeEvent(`session:${id}`, 'session', '', null, '', null, now);
    }
    const task = /^task:([1-9]\d*)$/.exec(input.logical);
    if (task && taskHandsoff(store.db, Number(task[1]))) markHandsoffSession(dirname(dirname(store.inboxDir)), input.tokenHash);
    const row = store.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id) as AgentSession;
    store.db.exec('RELEASE agent_session');
    return row;
  } catch (error) { store.db.exec('ROLLBACK TO agent_session; RELEASE agent_session'); throw error; }
}
export function currentAgentSession(store: Store, logical: string): AgentSession | undefined {
  return store.prepare("SELECT * FROM agent_sessions WHERE logical=? AND status!='ended'").get(logical) as AgentSession | undefined;
}
export function agentLogicalBySessionId(store: Store, sessionId: string): string | undefined {
  return (store.db.prepare('SELECT logical FROM agent_sessions WHERE sessionId=? ORDER BY id DESC LIMIT 1')
    .get(sessionId) as { logical: string } | undefined)?.logical;
}
export function agentSession(store: Store, id: number): AgentSession | undefined {
  return store.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id) as AgentSession | undefined;
}
// Ordinary rotations inherit the seat and owner overrides. A seat change uses
// the pending seat's defaults instead of carrying overrides across backends.
// The newest session row of a logical session, ended or not.
export function latestAgentSession(store: Store, logical: string): AgentSession | undefined {
  return store.prepare('SELECT * FROM agent_sessions WHERE logical=? ORDER BY id DESC LIMIT 1').get(logical) as AgentSession | undefined;
}
export function previousAgentOptions(store: Store, logical: string): Pick<AgentSession, 'seat' | 'model' | 'effort'> | undefined {
  const row = store.prepare('SELECT * FROM agent_sessions WHERE logical=? ORDER BY id DESC LIMIT 1').get(logical) as AgentSession | undefined;
  if (!row) return;
  return row.pendingSeat === null ? { seat: row.seat, model: row.model, effort: row.effort }
    : { seat: row.pendingSeat, model: null, effort: null };
}
export function agentPendingCounts(store: Store, now = Date.now()): { approvals: number; questions: number; queued: number } {
  const count = (sql: string, ...args: (number | string)[]) => Number(store.prepare(sql).get(...args)!.n);
  // The main session's own; a task's waits are its own business.
  return { approvals: count(`SELECT COUNT(*) n FROM approvals WHERE callId LIKE 'agent:%' AND status='pending' AND expiresAt>? AND ${OWN_APPROVAL}`, now, 'main'),
    questions: count(`SELECT COUNT(*) n FROM agent_questions WHERE status='pending' AND expiresAt>? AND logical=?`, now, 'main'),
    queued: count("SELECT COUNT(*) n FROM agent_requests WHERE logical='main' AND status='queued'") };
}
// By default only cards blocking a hook hold delivery. Presentation can also count deferred cards.
export function hasPendingAgentDecisions(store: Store, now = Date.now(), logical?: string, includeDeferred = false): boolean {
  const scope = logical === undefined ? '' : ` AND ${OWN_APPROVAL}`;
  const blocking = includeDeferred ? '' : ` AND expiresAt!=${NO_APPROVAL_DEADLINE}`;
  return store.prepare(`SELECT 1 FROM approvals WHERE callId LIKE 'agent:%' AND status='pending' AND expiresAt>?${blocking}${scope} LIMIT 1`)
    .get(now, ...(logical === undefined ? [] : [logical])) !== undefined
    || store.prepare(`SELECT 1 FROM agent_questions WHERE status='pending' AND expiresAt>?${blocking}${logical === undefined ? '' : ' AND logical=?'} LIMIT 1`)
      .get(now, ...(logical === undefined ? [] : [logical])) !== undefined;
}
export function agentSessionByTokenHash(store: Store, tokenHash: string): AgentSession | undefined {
  return store.prepare('SELECT * FROM agent_sessions WHERE tokenHash=?').get(tokenHash) as AgentSession | undefined;
}
export function rotateAgentSessionToken(store: Store, id: number, tokenHash: string): void {
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw new Error('Invalid agent token hash');
  if (store.prepare('UPDATE agent_sessions SET tokenHash=? WHERE id=?').run(tokenHash, id).changes !== 1)
    throw new Error('Agent session not found');
}
export function updateAgentSessionIds(store: Store, id: number, ids: { paneId?: string; workspaceId?: string; terminalId?: string; sessionId?: string }): void {
  if (ids.sessionId) store.prepare('DELETE FROM task_undo_forks WHERE sessionRow=? AND source!=?').run(id, ids.sessionId);
  if (store.prepare(`UPDATE agent_sessions SET paneId=COALESCE(?,paneId),workspaceId=COALESCE(?,workspaceId),
    terminalId=COALESCE(?,terminalId),sessionId=COALESCE(?,sessionId) WHERE id=?`)
    .run(ids.paneId ?? null, ids.workspaceId ?? null, ids.terminalId ?? null, ids.sessionId ?? null, id).changes !== 1)
    throw new Error('Agent session not found');
}
// The next start of this row begins a new conversation instead of resuming one.
export function forgetAgentSessionId(store: Store, id: number): void {
  store.prepare('UPDATE agent_sessions SET sessionId=NULL WHERE id=?').run(id);
}
export function setAgentSessionStatus(store: Store, id: number, status: AgentSessionStatus, now = Date.now()): void {
  if (!['starting', 'active', 'ended'].includes(status)) throw new Error('Invalid agent session status');
  if (store.prepare(`UPDATE agent_sessions SET status=?,endedAt=CASE WHEN ?='ended' THEN COALESCE(endedAt,?) ELSE NULL END WHERE id=?`)
    .run(status, status, now, id).changes !== 1) throw new Error('Agent session not found');
}
// Mark a start; only a SessionStart carrying the returned generation makes the session active.
export function beginAgentStart(store: Store, id: number, now = Date.now(), resetPrompt = false): number {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    store.setAgentSessionStatus(id, 'starting', now);
    store.prepare('UPDATE agent_sessions SET startGen=startGen+1,taskNotificationEndedAt=NULL WHERE id=?').run(id);
    store.prepare("UPDATE agent_sessions SET promptAt=NULL,activePromptId=NULL WHERE id=? AND (? OR kind='claude' AND logical GLOB 'task:*')").run(id, Number(resetPrompt));
    const gen = Number(store.prepare('SELECT startGen FROM agent_sessions WHERE id=?').get(id)!.startGen);
    store.db.exec('COMMIT');
    return gen;
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
}
// `seat` only for a task's session, whose seat the owner changed; the main session moves through pendingSeat.
export function setAgentSessionOptions(store: Store, id: number, options: { pendingSeat?: string | null; model?: string | null; effort?: string | null; pendingAction?: AgentSession['pendingAction']; seat?: string | null }): void {
  store.transaction(() => {
    const current = store.agentSession(id);
    if (!current) throw new Error('Agent session not found');
    store.prepare('UPDATE agent_sessions SET model=?,effort=?,pendingAction=?,pendingSeat=?,seat=? WHERE id=?').run(
      options.model === undefined ? current.model : options.model, options.effort === undefined ? current.effort : options.effort,
      options.pendingAction === undefined ? current.pendingAction : options.pendingAction,
      options.pendingSeat === undefined ? current.pendingSeat : options.pendingSeat,
      options.seat === undefined ? current.seat : options.seat, id);
  });
}
// Clears a pending action only while it is still the one the caller acted on: a /new or a
// /seat the owner sent while a restart ran was wiped with it, after 「好，等这一轮后换」.
export function clearAgentPendingAction(store: Store, id: number, was: NonNullable<AgentSession['pendingAction']>): boolean {
  return Number(store.prepare('UPDATE agent_sessions SET pendingAction=NULL WHERE id=? AND pendingAction=?').run(id, was).changes) > 0;
}
// Gives up a seat change that could not be prepared, unless the owner asked for another seat meanwhile.
export function dropAgentPendingSeat(store: Store, id: number, seat: string): boolean {
  return Number(store.prepare('UPDATE agent_sessions SET pendingSeat=NULL,pendingAction=NULL WHERE id=? AND pendingSeat=?').run(id, seat).changes) > 0;
}
// Whether any request went into this session yet: a task's new session after a seat switch is told what the task is once.
export function agentSessionUsed(store: Store, sessionRow: number): boolean {
  return store.prepare('SELECT 1 FROM agent_requests WHERE sessionRow=? LIMIT 1').get(sessionRow) !== undefined;
}
// What a logical session was first sent: for a task, its start prompt with the rules heya wraps around it.
export function firstAgentRequest(store: Store, logical: string): string | undefined {
  const row = store.prepare('SELECT heya_request_content(requestId,content,archivedAt) AS content FROM agent_requests WHERE logical=? ORDER BY rowid LIMIT 1').get(logical);
  return row ? String(row.content) : undefined;
}
export function setAgentTranscript(store: Store, id: number, path: string): void {
  store.prepare('UPDATE agent_sessions SET transcriptPath=? WHERE id=? AND transcriptPath IS NOT ?').run(path, id, path);
}
export function recordAgentTurn(store: Store, id: number, contextTokens: number | undefined, now = Date.now(), recordEnd = true): void {
  store.prepare('UPDATE agent_sessions SET contextTokens=COALESCE(?,contextTokens),lastTurnAt=COALESCE(?,lastTurnAt) WHERE id=?')
    .run(contextTokens ?? null, recordEnd ? now : null, id);
}
export function noteAgentPrompt(store: Store, id: number, now = Date.now(), promptId?: string): void {
  store.prepare('UPDATE agent_sessions SET promptAt=?,activePromptId=?,taskNotificationEndedAt=NULL WHERE id=?').run(now, promptId ?? null, id);
}
export function finishAgentPrompt(store: Store, id: number, gen: number, promptId: string | undefined | null, now: number): void {
  if (!promptId) return;
  store.prepare('UPDATE agent_sessions SET lastTurnAt=?,activePromptId=NULL WHERE id=? AND startGen=? AND activePromptId=?')
    .run(now, id, gen, promptId);
}
export function setAgentBackground(store: Store, id: number, background: string | null): void {
  store.prepare('UPDATE agent_sessions SET background=? WHERE id=?').run(background, id);
}
// The handoff summary replaces an owner reply: stored, never sent.
export function writeAgentHandoff(store: Store, logical: string, sessionRow: number, content: string, now = Date.now()): void {
  store.prepare('INSERT INTO agent_handoffs(logical,sessionRow,content,createdAt) VALUES (?,?,?,?)')
    .run(logical, sessionRow, redact(content).slice(0, 6000), now);
}
// Inside ingest's transaction: store the summary (none for an empty or
// oversized reply), close the handoff request, and keep the Stop from replaying.
export function completeAgentHandoff(store: Store, source: string, requestIds: string[], logical: string, sessionRow: number, content: string | undefined, now = Date.now()): void {
  store.db.exec('SAVEPOINT agent_handoff');
  try {
    const summary = content?.trim();
    if (summary) store.writeAgentHandoff(logical, sessionRow, summary, now);
    store.prepare('INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
    const update = store.prepare("UPDATE agent_requests SET status=?,updatedAt=? WHERE requestId=?");
    for (const id of requestIds) update.run(summary ? 'answered' : 'uncertain', now, id);
    store.db.exec('RELEASE agent_handoff');
  } catch (error) { store.db.exec('ROLLBACK TO agent_handoff; RELEASE agent_handoff'); throw error; }
}
// Claude out of order. Setting it again keeps `since`; true when it was not set before.
export function claudeAlert(store: Store): AgentAlert | undefined {
  return store.prepare("SELECT kind,detail,since,updatedAt FROM agent_alerts WHERE key='claude'").get() as AgentAlert | undefined;
}
export function setClaudeAlert(store: Store, kind: AgentAlert['kind'], detail: string, now = Date.now()): boolean {
  const fresh = store.claudeAlert() === undefined;
  store.prepare(`INSERT INTO agent_alerts VALUES ('claude',?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET kind=excluded.kind,detail=excluded.detail,updatedAt=excluded.updatedAt`).run(kind, redact(detail).slice(0, 500), now, now);
  return fresh;
}
export function clearClaudeAlert(store: Store): boolean {
  return Number(store.prepare("DELETE FROM agent_alerts WHERE key='claude'").run().changes) > 0;
}
export function agentFallback(store: Store, logical: string): { original: Record<string, unknown>; since: number } | undefined {
  const row = store.prepare('SELECT original,since FROM agent_fallbacks WHERE logical=?').get(logical) as { original: string; since: number } | undefined;
  return row && { original: JSON.parse(row.original) as Record<string, unknown>, since: row.since };
}
export function agentFallbacks(store: Store): string[] {
  return store.prepare('SELECT logical FROM agent_fallbacks ORDER BY since,logical').all().map(row => row.logical as string);
}
export function setAgentFallback(store: Store, logical: string, original: Record<string, unknown>, now = Date.now()): void {
  store.prepare('INSERT OR IGNORE INTO agent_fallbacks VALUES (?,?,?)').run(logical, JSON.stringify(original), now);
}
export function clearAgentFallback(store: Store, logical: string): void {
  store.prepare('DELETE FROM agent_fallbacks WHERE logical=?').run(logical);
}
export function latestAgentHandoff(store: Store, logical: string): string | undefined {
  // Only the summary written by the session that ended last: after a failed
  // handoff the new session gets none rather than an older one.
  const row = store.prepare(`SELECT content FROM agent_handoffs WHERE logical=? AND sessionRow=(
    SELECT MAX(id) FROM agent_sessions WHERE logical=? AND status='ended') ORDER BY id DESC LIMIT 1`).get(logical, logical);
  return row ? String(row.content) : undefined;
}
// The session the latest handoff came from, so the new session can look up its transcript.
export function latestEndedAgentSession(store: Store, logical: string): Pick<AgentSession, 'id' | 'createdAt' | 'endedAt'> | undefined {
  return store.prepare(`SELECT id,createdAt,endedAt FROM agent_sessions WHERE logical=? AND status='ended'
    ORDER BY id DESC LIMIT 1`).get(logical) as Pick<AgentSession, 'id' | 'createdAt' | 'endedAt'> | undefined;
}
// Sessions and handoffs of one logical session, oldest first (`heya history`);
// `archive` is the name of heya's copy of the transcript, while it is kept.
export function historySessions(store: Store, logical: string): HistorySession[] {
  const rows = store.prepare(`SELECT s.id,s.createdAt,s.endedAt,s.transcriptPath,s.kind,
    CASE WHEN a.prunedAt IS NULL THEN a.name END AS archive FROM agent_sessions s
    LEFT JOIN agent_transcript_archives a ON a.sessionRow=s.id WHERE s.logical=? ORDER BY s.id`).all(logical) as unknown as (HistorySession & { kind: string })[];
  return rows.map(({ kind, ...row }) => kind === 'native-api' ? { ...row, native: nativeHistory(store, row.id) ?? [] } : row);
}
// One main or task session by its row (`heya history show`); a channel's sessions are never read.
export function historySession(store: Store, id: number): HistorySession | undefined {
  const row = store.prepare(`SELECT s.id,s.createdAt,s.endedAt,s.transcriptPath,s.kind,
    CASE WHEN a.prunedAt IS NULL THEN a.name END AS archive FROM agent_sessions s
    LEFT JOIN agent_transcript_archives a ON a.sessionRow=s.id WHERE s.id=? AND (s.logical='main' OR s.logical LIKE 'task:%')`).get(id) as (HistorySession & { kind: string }) | undefined;
  if (!row) return;
  const { kind, ...result } = row;
  return kind === 'native-api' ? { ...result, native: nativeHistory(store, id) ?? [] } : result;
}
// Ended main sessions whose transcript is known, with what heya has copied of it.
export function transcriptArchiveCandidates(store: Store): TranscriptArchiveCandidate[] {
  return store.prepare(`SELECT s.id AS sessionRow,s.endedAt,s.transcriptPath,a.sourcePath,a.sourceSize,a.prunedAt
    FROM agent_sessions s LEFT JOIN agent_transcript_archives a ON a.sessionRow=s.id
    WHERE s.logical='main' AND s.status='ended' AND s.transcriptPath IS NOT NULL ORDER BY s.id`).all() as TranscriptArchiveCandidate[];
}
export function recordTranscriptArchive(store: Store, row: Omit<TranscriptArchive, 'endedAt'>): void {
  store.prepare(`INSERT INTO agent_transcript_archives (sessionRow,name,sourcePath,sourceSize,bytes,archivedAt,prunedAt)
    VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(sessionRow) DO UPDATE SET name=excluded.name,sourcePath=excluded.sourcePath,
    sourceSize=excluded.sourceSize,bytes=excluded.bytes,archivedAt=excluded.archivedAt,prunedAt=NULL`)
    .run(row.sessionRow, row.name, row.sourcePath, row.sourceSize, row.bytes, row.archivedAt);
}
// Kept copies, oldest session end first (the order they are pruned in).
export function transcriptArchives(store: Store): TranscriptArchive[] {
  return store.prepare(`SELECT a.sessionRow,a.name,a.sourcePath,a.sourceSize,a.bytes,a.archivedAt,COALESCE(s.endedAt,a.archivedAt) AS endedAt
    FROM agent_transcript_archives a LEFT JOIN agent_sessions s ON s.id=a.sessionRow WHERE a.prunedAt IS NULL
    ORDER BY COALESCE(s.endedAt,a.archivedAt),a.sessionRow`).all() as TranscriptArchive[];
}
export function pruneTranscriptArchive(store: Store, sessionRow: number, now = Date.now()): void {
  store.prepare('UPDATE agent_transcript_archives SET prunedAt=? WHERE sessionRow=? AND prunedAt IS NULL').run(now, sessionRow);
}
export function historyHandoffs(store: Store, logical: string): { sessionRow: number; content: string; createdAt: number }[] {
  return store.prepare('SELECT sessionRow,content,createdAt FROM agent_handoffs WHERE logical=? ORDER BY id')
    .all(logical) as { sessionRow: number; content: string; createdAt: number }[];
}
