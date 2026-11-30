import { basename } from 'node:path';
import { redact } from '../security/redact.ts';
import type { AgentRequest, Store } from '../store/index.ts';
import { HANDOFF_OUTLET } from './rotation.ts';
import { lang, say, sayIn, type Say } from '../l10n/index.ts';

// What the agent is doing now. approvalId / questionId mark a step that waits
// for the owner; it shows as long as that approval or question is pending.
// relay marks a follow-up the main session passed to a task: it is listed with
// the turn that made it instead of replacing the latest step.
export type ProgressStep = { summary: string; approvalId?: string; questionId?: string; relay?: boolean };

export type ProgressState = {
  batchId: string; outlet: string; startedAt: number;
  phase: 'working' | 'waiting' | 'done' | 'paused' | 'uncertain';
  step?: { summary: string; at: number };
  waiting?: { summary: string; approvalId?: string; questionId?: string };
  relays: { first: string[]; total: number };
  endedAt?: number;
  // A turn that ended because the owner's new message interrupted it (phase done).
  interrupted?: true;
};

export type AgentProgressDeps = {
  store: Store;
  // Returns the platform message ID of the status message, if any.
  send(to: string, content: string): Promise<string | undefined>;
  edit?(to: string, messageId: string, content: string): Promise<void>;
  typing?(to: string): Promise<void>;
  now(): number; log(line: string): void;
  statusAfterMs?: number; editEveryMs?: number; typingEveryMs?: number;
};

const one = (value: unknown): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const file = (value: unknown): string => one(value) ? basename(one(value)) : '';

// Plain text in a Discord message: no markdown, mentions or code spans; at most `max` characters before escaping.
export const plainLine = (text: string, max = Infinity): string =>
  text.replace(/[<>`]/g, '').slice(0, max).trim().replace(/[\\*_~|]/g, '\\$&');

// One short line per tool call; never the full input. A call is one of these kinds and
// its own words (a command's description, a file's name); the line is said from the two.
export const TOOL_KINDS = ['run', 'read', 'edit', 'search', 'webSearch', 'webFetch', 'subtask', 'todo', 'mcp', 'other'] as const;
export type ToolKind = typeof TOOL_KINDS[number];
function toolParts(tool: string, input: unknown): { kind: ToolKind; words: string } {
  const i = input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (tool === 'Bash') return { kind: 'run', words: one(i.description) || one(i.command).split(' ').slice(0, 8).join(' ') };
  if (tool === 'Read') return { kind: 'read', words: file(i.file_path) };
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool)) return { kind: 'edit', words: file(i.file_path ?? i.notebook_path) };
  if (tool === 'Grep' || tool === 'Glob') return { kind: 'search', words: one(i.pattern) };
  if (tool === 'WebSearch') return { kind: 'webSearch', words: one(i.query) };
  if (tool === 'WebFetch') return { kind: 'webFetch', words: one(i.url).replace(/^https?:\/\/([^/]+).*$/, '$1') };
  if (tool === 'Task' || tool === 'Agent') return { kind: 'subtask', words: one(i.description) };
  if (tool === 'TodoWrite') return { kind: 'todo', words: '' };
  if (tool.startsWith('mcp__')) return { kind: 'mcp', words: tool.split('__').slice(1).join(' ') };
  return { kind: 'other', words: tool };
}
function toolLine(which: Say, kind: ToolKind, words: string): string {
  return kind === 'run' ? which.toolRun(words) : kind === 'read' ? which.toolRead(words) : kind === 'edit' ? which.toolEdit(words)
    : kind === 'search' ? which.toolSearch(words) : kind === 'webSearch' ? which.toolWebSearch(words) : kind === 'webFetch' ? which.toolWebFetch(words)
    : kind === 'subtask' ? which.toolSubtask(words) : kind === 'todo' ? which.toolTodo : kind === 'mcp' ? which.toolMcp(words) : which.toolOther(words);
}
// No very long lines either.
function toolText(tool: string, input: unknown, which: Say): string {
  const { kind, words } = toolParts(tool, input);
  return redact(toolLine(which, kind, words));
}

// Two readers, two functions. A model reads toolSummary and describeTool (a task's trace,
// the steps of a turn that ended without words, the line the hook process sends): always Chinese,
// whatever Heya shows. The owner reads shownTool, in Heya's language.
const MODEL = sayIn('zh-Hans');
export function toolSummary(tool: string, input: unknown): string {
  return Array.from(toolText(tool, input, MODEL)).slice(0, 120).join('');
}

export function describeTool(tool: string, input: unknown): string {
  // Keep Discord's strip-before-truncate order, including long markup-heavy input.
  return plainLine(toolText(tool, input, MODEL), 120);
}
export function shownTool(tool: string, input: unknown): string {
  return plainLine(toolText(tool, input, say()), 120);
}
// As toolSummary cuts it (no escaping): the line on an App card.
export function shownSummary(tool: string, input: unknown): string {
  return Array.from(toolText(tool, input, say())).slice(0, 120).join('');
}
// A Bash step's own words, as toolSummary cuts them, without 「执行：」 in front: what an App card
// says under its title. Taken off the Chinese line whatever the language, so no shown word is matched.
export function bashWords(input: unknown): string {
  const line = toolSummary('Bash', input), head = MODEL.toolRun('');
  return line.startsWith(head) ? line.slice(head.length) : line;
}
// What the hook process sends for the progress line: its Chinese line (it does not know Heya's
// language), and the kind and words for the daemon to say it again in another one.
export function progressPayload(tool: string, input: unknown): { summary: string; kind: ToolKind; words: string } {
  const { kind, words } = toolParts(tool, input);
  // Markup goes before the cut, as in describeTool (escaping is left to progressSummary, once): cut first, a long run of it would be all that is left (codex-sol 第八轮).
  return { summary: describeTool(tool, input), kind, words: redact(words).replace(/[<>`]/g, '').slice(0, 120).trim() };
}
export function progressSummary(payload: { summary?: unknown; kind?: unknown; words?: unknown }): string {
  const summary = typeof payload.summary === 'string' ? payload.summary : '';
  if (lang() === 'zh-Hans' || typeof payload.words !== 'string' || !TOOL_KINDS.includes(payload.kind as ToolKind)) return summary;
  return plainLine(redact(toolLine(say(), payload.kind as ToolKind, payload.words)), 120);
}

export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

type Turn = { batchId: string; to: string; startedAt: number; messageId?: string; shown?: string; editedAt: number; typedAt: number };
// A turn's relays: the first few in full and how many there were. Turns that
// ended before an update saw them are never finished, so only the newest groups stay.
type Relays = { first: string[]; total: number };
const RELAYS_SHOWN = 5, RELAY_TURNS_KEPT = 20;

// Discord owns the wording; terminal states keep their duration when rendered later.
export function discordProgressText(state: ProgressState, now: number): string {
  const spent = elapsed((state.endedAt ?? now) - state.startedAt);
  const headline = state.phase === 'uncertain' ? `⚠️ 这一轮没有正常结束（用时 ${spent}），详情见上面的提醒`
    : state.phase === 'paused' ? `⏸ 暂停了，消息还排着（已 ${spent}）`
    : state.phase === 'done' ? state.interrupted ? `⏹ 被新消息打断，用时 ${spent}` : `✅ 完成，用时 ${spent}`
    : state.phase === 'waiting' ? `⏸ ${state.waiting!.summary}（已 ${spent}）`
    : `⏳ 还在做（已 ${spent}）${state.step ? `\n最近：${state.step.summary}` : ''}`;
  const { first, total } = state.relays;
  return [headline, ...first, ...(total > RELAYS_SHOWN ? [`…另有 ${total - RELAYS_SHOWN} 条转告`] : [])].join('\n');
}

// The main session's batch in flight; a handoff turn has no owner outlet to show progress in.
const ownerBatch = (store: Store): AgentRequest[] => {
  const batch = store.inFlightAgentRequests('main');
  if (batch.length && batch.every(request => store.isQuietRequest(request.requestId))) return [];
  return batch.filter(request => request.destination !== HANDOFF_OUTLET);
};

// Shows that the main session is working: "typing" while a batch is in flight,
// then one status message that is kept up to date and closed when the turn ends.
// A turn that relayed words to a task lists them, and shows its status message at once.
// Everything here is best effort and never holds up routing or delivery.
export class AgentProgress {
  private readonly deps: AgentProgressDeps;
  private turn: Turn | undefined;
  private readonly taskSteps = new Map<string, { batchId: string; summary: string; at: number }>();
  private step: (ProgressStep & { at: number }) | undefined;
  // Relays by the main-session batch in flight when they were made, oldest batch first.
  private readonly relays = new Map<string, Relays>();
  private readonly listeners = new Set<(state: ProgressState) => void>();
  private observed: ProgressState | undefined;
  // When recent turns were seen to end, newest last: a turn's final state and
  // its closed Discord message give the same time, whichever came first.
  private readonly endings = new Map<string, number>();
  private busy = false;
  private running: Promise<void> | undefined;
  private tickedAt = -Infinity;

  constructor(deps: AgentProgressDeps) { this.deps = deps; }

  // Reading does not publish events or advance the Discord message lifecycle.
  current(): ProgressState | undefined {
    const batch = ownerBatch(this.deps.store), batchId = batch[0]?.batchId;
    if (!batchId) return;
    const startedAt = this.turn?.batchId === batchId ? this.turn.startedAt : Math.min(...batch.map(request => request.updatedAt));
    const step = this.step && this.step.at >= startedAt ? this.step : undefined;
    const waiting = this.waiting(step);
    const relays = this.relays.get(batchId);
    return {
      batchId, outlet: batch.at(-1)!.destination, startedAt, phase: waiting ? 'waiting' : 'working',
      ...(step ? { step: { summary: step.summary, at: step.at } } : {}),
      ...(waiting ? { waiting } : {}),
      relays: { first: [...(relays?.first ?? [])], total: relays?.total ?? 0 },
    };
  }

  taskStep(logical: string): { summary: string; at: number } | null {
    const step = this.taskSteps.get(logical), batchId = this.deps.store.inFlightAgentRequests(logical)[0]?.batchId;
    if (!step || step.batchId !== batchId) { this.taskSteps.delete(logical); return null; }
    return { summary: step.summary, at: step.at };
  }

  // When the task's turn under way began, as the main chat's `startedAt`: the batch in flight
  // was handed over. It is in the store, so it outlives a restart that forgets the steps, and
  // the App tells from it how long nothing new has happened; null while no turn runs.
  taskTurnAt(logical: string): number | null {
    const batch = this.deps.store.inFlightAgentRequests(logical);
    return batch.length ? Math.min(...batch.map(request => request.updatedAt)) : null;
  }

  subscribe(listener: (state: ProgressState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private endedAt(batchId: string): number {
    let at = this.endings.get(batchId);
    if (at === undefined) {
      this.endings.set(batchId, at = this.deps.now());
      if (this.endings.size > RELAY_TURNS_KEPT) this.endings.delete(this.endings.keys().next().value!);
    }
    return at;
  }

  private terminal(state: ProgressState): ProgressState {
    const requests = this.deps.store.agentRequestsInBatch(state.batchId);
    const { waiting, ...rest } = state;
    if (requests.some(request => request.status === 'interrupted')) return { ...rest, endedAt: this.endedAt(state.batchId), phase: 'done', interrupted: true };
    return { ...rest, endedAt: this.endedAt(state.batchId), phase: requests.some(request => request.status === 'uncertain') ? 'uncertain'
      : requests.some(request => request.status === 'queued') ? 'paused' : 'done' };
  }

  private publish(state: ProgressState): void {
    for (const listener of this.listeners) {
      // Each subscriber owns its snapshot; a consumer cannot corrupt rendering or other consumers.
      try { listener(structuredClone(state)); } catch { /* Progress consumers are best effort. */ }
    }
  }

  private notify(): void {
    const state = this.current();
    const previous = this.observed;
    this.observed = state;
    if (previous && previous.batchId !== state?.batchId) this.publish(this.terminal(previous));
    if (state && JSON.stringify(state) !== JSON.stringify(previous)) this.publish(state);
  }

  note = (logical: string, step: ProgressStep): void => {
    if (logical !== 'main') {
      if (/^task:[1-9]\d*$/.test(logical)) {
        const batchId = this.deps.store.inFlightAgentRequests(logical)[0]?.batchId;
        if (batchId) this.taskSteps.set(logical, { batchId, summary: Array.from(redact(step.summary)).slice(0, 200).join(''), at: this.deps.now() });
      }
      return;
    }
    const summary = step.summary.slice(0, 200);
    if (!step.relay) { this.step = { ...step, summary, at: this.deps.now() }; this.notify(); return; }
    // A relay outside an owner turn has nowhere to show.
    const batchId = ownerBatch(this.deps.store)[0]?.batchId;
    if (!batchId) return;
    let relays = this.relays.get(batchId);
    if (!relays) {
      relays = { first: [], total: 0 };
      this.relays.set(batchId, relays);
      if (this.relays.size > RELAY_TURNS_KEPT) this.relays.delete(this.relays.keys().next().value!);
    }
    if (relays.first.length < RELAYS_SHOWN) relays.first.push(summary);
    relays.total++;
    this.notify();
  };

  // Called often from the daemon loop; at most one update runs at a time.
  // The daemon loop does not wait for the update; shutdown waits via drain().
  tick(): Promise<void> {
    if (this.busy || this.deps.now() - this.tickedAt < 1_000) return this.running ?? Promise.resolve();
    this.busy = true;
    this.tickedAt = this.deps.now();
    this.running = this.update().catch(() => this.deps.log('agent progress failed')).finally(() => { this.busy = false; this.running = undefined; });
    return this.running;
  }

  async drain(): Promise<void> { await this.running; }

  private async update(): Promise<void> {
    const { store, now } = this.deps;
    const batch = ownerBatch(store);
    const batchId = batch[0]?.batchId ?? undefined;
    // A turn that ended is published at once; closing its Discord message waits
    // for the network, and only the Discord work after it waits for that.
    const closing = this.turn && this.turn.batchId !== batchId ? this.finish(this.turn) : undefined;
    try { this.notify(); } finally { await closing; }
    if (!batch.length || !batchId) return;
    if (!this.turn) {
      // The turn started when the batch was handed to the agent.
      const startedAt = Math.min(...batch.map(request => request.updatedAt));
      this.turn = { batchId, to: batch.at(-1)!.destination, startedAt, editedAt: -Infinity, typedAt: -Infinity };
      if (this.step && this.step.at < startedAt) this.step = undefined;
    }
    const turn = this.turn, at = now();
    const waiting = this.waiting(this.step);
    if (!waiting && this.deps.typing && at - turn.typedAt >= (this.deps.typingEveryMs ?? 8_000)) {
      turn.typedAt = at;
      try { await this.deps.typing(turn.to); } catch { /* Typing is cosmetic. */ }
    }
    const state = this.current();
    if (!state) return;
    if (!state.relays.total && at - turn.startedAt < (this.deps.statusAfterMs ?? 30_000)) return;
    const content = discordProgressText(state, at);
    if (turn.messageId === undefined) {
      turn.editedAt = at;
      // Tried once, before the send: one that throws (Discord may still have
      // posted it) is not sent again on the next tick, nor at the end.
      turn.messageId = '';
      turn.messageId = await this.deps.send(turn.to, content) ?? '';
      turn.shown = content;
    } else if (turn.messageId && this.deps.edit && content !== turn.shown && at - turn.editedAt >= (this.deps.editEveryMs ?? 10_000)) {
      turn.editedAt = at;
      try { await this.deps.edit(turn.to, turn.messageId, content); turn.shown = content; } catch { /* Try again next time. */ }
    }
  }

  private waiting(step: (ProgressStep & { at: number }) | undefined): ProgressState['waiting'] {
    if (step?.approvalId && this.deps.store.approval(step.approvalId)?.status === 'pending')
      return { summary: step.summary, approvalId: step.approvalId };
    if (step?.questionId && this.deps.store.agentQuestion(step.questionId)?.status === 'pending')
      return { summary: step.summary, questionId: step.questionId };
  }

  private async finish(turn: Turn): Promise<void> {
    this.turn = undefined;
    this.step = undefined;
    const relays = this.relays.get(turn.batchId) ?? { first: [], total: 0 };
    this.relays.delete(turn.batchId);
    // A turn with relays that ended before its first status message still gets
    // one (sent once, not retried); one whose first send failed or threw ('') gets none.
    if (turn.messageId === undefined ? !relays.total : !turn.messageId || !this.deps.edit) return;
    const state = this.terminal({ batchId: turn.batchId, outlet: turn.to, startedAt: turn.startedAt, phase: 'working', relays });
    const content = discordProgressText(state, this.deps.now());
    if (turn.messageId === undefined) {
      try { await this.deps.send(turn.to, content); } catch { /* Display only. */ }
      return;
    }
    try { await this.deps.edit!(turn.to, turn.messageId, content); } catch { /* The reply itself already arrived. */ }
  }
}
