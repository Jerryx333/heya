import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { requestProvenance, taskLogical, type Store, type AgentRequest } from '../store/index.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { hiddenRequest, releaseUndoneAttachments } from '../store/task-undo.ts';
import type { UndoResult } from '../computers/task-undo.ts';
import { redact } from '../security/redact.ts';
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hashAgentToken } from './token.ts';
import type { AgentSessionManager } from './session.ts';

type Entry = { type?: string; uuid?: string; parentUuid?: string | null; promptId?: string; isSidechain?: boolean; isMeta?: boolean; timestamp?: string;
  message?: { id?: string; content?: unknown } };
export type UndoMode = 'step' | 'turn';
export type UndoPlan = { supported: boolean; request?: string; tools: string[]; revision?: string; reason?: string; autoWakeups?: number };
type Plan = UndoPlan & { owner?: AgentRequest; at?: string; cut?: number; firstAt?: number; wholeTurn?: boolean; session?: ReturnType<Store['currentAgentSession']> };
// Match the submitted prompt, never a tool-result user row or an earlier repeated sentence.
function ownerIndex(entries: Entry[], promptId: string): number {
  return entries.findLastIndex(e => e.type === 'user' && e.promptId === promptId
    && !e.isSidechain && !e.isMeta && typeof e.message?.content === 'string');
}
function transcript(path: string): { lines: string[]; entries: Entry[] } {
  const lines = readFileSync(path, 'utf8').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return { lines, entries: lines.map(line => line.trim() ? JSON.parse(line) as Entry : {}) };
}
// Preserve whitespace, key order and every other value, including nested sessionId fields.
function replaceSessionId(line: string, sessionId: string): string {
  let depth = 0;
  for (const token of line.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]]/g)) {
    if (token[0] === '{' || token[0] === '[') depth++;
    else if (token[0] === '}' || token[0] === ']') depth--;
    else if (depth === 1 && JSON.parse(token[0]) === 'sessionId') {
      const start = token.index + token[0].length;
      const value = /^(\s*:\s*)("(?:\\.|[^"\\])*")/.exec(line.slice(start));
      if (value) return line.slice(0, start) + value[1] + JSON.stringify(sessionId) + line.slice(start + value[0].length);
    }
  }
  return line;
}
export function forkClaudeSession(path: string, promptId: string, cut?: number): { sessionId: string; path: string } | undefined {
  const { lines, entries } = transcript(path), index = cut ?? ownerIndex(entries, promptId);
  if (index < 0) throw new Error('Undo owner prompt missing');
  // Claude cannot resume an empty or metadata-only transcript. Let the normal
  // task startup create a fresh conversation, with its usual context and hooks.
  if (!entries.slice(0, index).some(e => e.type === 'user' || e.type === 'assistant')) return undefined;
  const sessionId = randomUUID(), target = join(dirname(path), `${sessionId}.jsonl`);
  const temporary = `${target}.tmp`;
  try {
    writeFileSync(temporary, lines.slice(0, index).map(line => replaceSessionId(line, sessionId)).join(''), { flag: 'wx', mode: 0o600 });
    renameSync(temporary, target);
  } finally { rmSync(temporary, { force: true }); }
  return { sessionId, path: target };
}

export function taskUndoPlan(store: Store, id: number, mode: UndoMode = 'turn'): Plan {
  const no = (reason: string): Plan => ({ supported: false, tools: [], reason });
  const task = store.agentTask(id), logical = taskLogical(id);
  const session = store.currentAgentSession(logical);
  if (!task) return no('task-missing');
  if (task.machine && !isPeerMachine(task.machine)) return no('remote-unreachable');
  if (!['running', 'idle'].includes(task.status)) return no('task-inactive');
  if (!session) return no('session-missing');
  if (session.kind !== 'claude') return no('not-claude');
  if (session.pendingAction || session.pendingSeat) return no('session-changing');
  if (!session.sessionId) return no('session-id-missing');
  // Never discard a queued message behind the owner's back, or rewind an unacknowledged send.
  const requests = store.taskTimelineRequests(id, -1).filter(r => r.logical === logical);
  if (requests.some(r => ['queued', 'sending'].includes(r.status))) return no('running-queued');
  const owner = requests.findLast(r => requestProvenance(r)?.kind === 'owner'
    || r.requestId === `${logical}:1` && r.originalText != null);
  if (!owner) return no('no-owner-message');
  if (!owner.promptId) return no('owner-prompt-missing');
  if (hiddenRequest(store, owner.requestId)) return no('owner-hidden');
  let entries: Entry[];
  try { entries = transcript(session.transcriptPath!).entries; } catch { return no('transcript-missing'); }
  if (owner.batchId && requests.filter(r => r.batchId === owner.batchId).length !== 1) return no('merged-requests');
  const index = ownerIndex(entries, owner.promptId);
  if (index < 0) return no('owner-not-in-transcript');
  let cut = index;
  if (mode === 'step') {
    const last = entries.findLastIndex((e, i) => i > index && e.type === 'assistant' && !e.isSidechain);
    if (last < 0) return no('no-assistant-step');
    const messageId = entries[last].message?.id;
    cut = messageId ? entries.findIndex((e, i) => i > index && e.type === 'assistant' && !e.isSidechain && e.message?.id === messageId) : last;
    if (!entries.slice(index + 1, cut).some(e => e.type === 'assistant' && !e.isSidechain)) cut = index;
  }
  const wholeTurn = cut === index;
  const firstAt = wholeTurn ? owner.createdAt : Date.parse(entries[cut].timestamp ?? '');
  if (!Number.isFinite(firstAt)) return no('step-time-missing');
  const at = entries[cut].uuid ?? (wholeTurn ? owner.promptId : `${owner.promptId}:${cut}`);
  // A different prompt is an automatic continuation unless the request ledger
  // identifies it as a newer owner message (the latest owner is selected above).
  const wakeups = new Set<string>();
  if (mode === 'step' && cut > index) {
    const prompt = entries.slice(index + 1, cut).findLast(e => e.type === 'user' && !e.isSidechain && !e.isMeta && e.promptId && typeof e.message?.content === 'string');
    if (prompt?.promptId && prompt.promptId !== owner.promptId) wakeups.add(prompt.promptId);
  }
  const tools = new Set<string>(), calls: unknown[] = [];
  for (let i = index + 1; i < entries.length; i++) {
    const e = entries[i];
    if (e.isSidechain) continue;
    if (e.type === 'user' && e.promptId && e.promptId !== owner.promptId && !e.isMeta && typeof e.message?.content === 'string'
      && i >= cut) wakeups.add(e.promptId);
    if (i < cut || e.type !== 'assistant' || !Array.isArray(e.message?.content)) continue;
    for (const b of e.message.content) if (b?.type === 'tool_use' && typeof b.name === 'string') { tools.add(redact(b.name).slice(0, 100)); calls.push([b.id, b.name, b.input]); }
  }
  // Conservative: every tool may have external effects. Never copy raw arguments/secrets to the UI.
  const names = [...tools].sort();
  const revision = createHash('sha256').update(JSON.stringify([session.id, owner.requestId, at, calls, [...wakeups], ...(mode === 'step' ? [mode, entries.slice(cut)] : [])])).digest('hex');
  return { supported: true, autoWakeups: wakeups.size, request: owner.requestId, tools: names, revision, owner, session, cut, firstAt, wholeTurn, ...(at ? { at } : {}) };
}
export function undoOffer(store: Store, id: number, mode: UndoMode = 'turn'): UndoPlan {
  const { supported, request, tools, revision, reason, autoWakeups } = taskUndoPlan(store, id, mode);
  return { supported, request, tools, revision, reason, autoWakeups };
}

export function undoOffers(store: Store, id: number) {
  const turn = undoOffer(store, id);
  return { ...turn, turn, step: undoOffer(store, id, 'step') };
}

// Called on the router action queue: close first, then commit the new branch and visibility together.
export async function undoTask(store: Store, sessions: Partial<Pick<AgentSessionManager, 'end'>>, id: number,
  request: string, revision: string, confirmed: boolean, now: () => number, mode: UndoMode = 'turn'): Promise<UndoResult> {
  let plan = taskUndoPlan(store, id, mode);
  if (!plan.supported || plan.request !== request || plan.revision !== revision || (plan.tools.length || plan.autoWakeups) && !confirmed)
    return { status: store.agentTask(id)?.status ?? 'missing', error: 'undo-state' };
  const old = plan.session!;
  if (!sessions.end) return { status: 'idle', error: 'undo-unavailable' };
  await sessions.end(old); // Terminates the running turn, including hooks, before any rewind.
  // Re-read tools after termination: a tool dispatched during confirmation must be confirmed too.
  store.setAgentSessionStatus(old.id, 'active', now());
  try { plan = taskUndoPlan(store, id, mode); } finally { store.setAgentSessionStatus(old.id, 'ended', now()); }
  if (!plan.supported || plan.revision !== revision) {
    // The turn changed while closing. Keep the old branch resumable and its queue held.
    store.setAgentSessionStatus(old.id, 'starting', now());
    store.abandonAgentRequests(old.logical, now()); store.holdAgentQueue(old.logical, now());
    store.setAgentTaskStatus(id, 'idle', now());
    return { status: 'idle', error: 'undo-state' };
  }
  const owner = plan.owner!, logical = taskLogical(id);
  let fork: ReturnType<typeof forkClaudeSession>;
  try { fork = forkClaudeSession(old.transcriptPath!, owner.promptId!, plan.cut); }
  catch {
    store.setAgentSessionStatus(old.id, 'starting', now());
    store.abandonAgentRequests(logical, now()); store.holdAgentQueue(logical, now());
    store.setAgentTaskStatus(id, 'idle', now());
    return { status: 'idle', error: 'undo-state' };
  }
  let files: ReturnType<typeof releaseUndoneAttachments> = { attachments: [] };
  store.transaction(() => {
    // Only a whole turn takes the owner's message back; a step leaves it, and its images, in place.
    if (plan.wholeTurn) files = releaseUndoneAttachments(store, owner.requestId, now());
    store.rotateAgentSessionToken(old.id, hashAgentToken(randomBytes(32).toString('hex')));
    store.voidAgentApprovals(logical); store.voidAgentQuestions(logical);
    store.abandonAgentRequests(logical, now()); store.holdAgentQueue(logical, now());
    const ownerRow = Number(store.prepare('SELECT rowid AS row FROM agent_requests WHERE requestId=?').get(owner.requestId)!.row);
    for (const r of store.taskTimelineRequests(id, -1)) if (plan.wholeTurn ? r.row >= ownerRow : r.requestId !== owner.requestId && r.createdAt >= plan.firstAt!)
      store.prepare('INSERT OR IGNORE INTO task_undo_hidden VALUES (?,?,?)').run(r.requestId, id, now());
    store.prepare('INSERT INTO task_undo_cuts VALUES (?,?,?)').run(id, plan.firstAt!, now());
    const next = store.createAgentSession({ logical, kind: old.kind, seat: old.seat, model: old.model, effort: old.effort,
      cwd: old.cwd, agentName: `heya-undo-${randomBytes(5).toString('hex')}`, tokenHash: hashAgentToken(randomBytes(32).toString('hex')) }, now());
    store.prepare('INSERT INTO task_undo_sessions VALUES (?)').run(next.id);
    if (fork) {
      store.updateAgentSessionIds(next.id, { sessionId: fork.sessionId });
      store.setAgentTranscript(next.id, fork.path);
    }
    store.setAgentTaskStatus(id, 'idle', now());
  });
  return { status: 'idle', text: store.ownerRequestText(owner), ...files };
}
