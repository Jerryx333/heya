import { agyOutcome, agyTurnCalls, isAgyTranscript } from './runners/agy-transcript.ts';
import { createHash } from 'node:crypto';
import { noteTurnAnswer, recordTurnFault } from '../store/seat-faults.ts';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { redact } from '../security/redact.ts';
import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import { toolSummary } from './progress.ts';
import { HANDOFF_OUTLET } from './rotation.ts';
import { neutralize } from './provenance.ts';
import { closeTurn, isTaskLogical, MODEL_NAME, taskIdOf } from './tasks.ts';
import { extractDeliveryMarkers, withoutDeliveryMarkers } from '../store/agent-deliveries.ts';
import { rejectsCodexWebSearch } from './codex-web-search.ts';
import { codexLimits } from './codex-limits.ts';
import { codexResetAt, codexTurnFault, type ProviderFault } from './provider-fault.ts';
import { faultWhat, stopTask } from './task-stop.ts';
import { safeguardRefusal, stopForSafeguard, type SafeguardRefusal } from './task-safeguards.ts';
import { say } from '../l10n/index.ts';

export const isTranscriptPath = (path: unknown): path is string =>
  typeof path === 'string' && isAbsolute(path) && path.endsWith('.jsonl') && !/[\0\r\n]/.test(path);

// Complete JSON lines from the end of a transcript; the first line of a partial tail is dropped.
export function tailLines(path: unknown, tailBytes: number): string[] | undefined {
  if (!isTranscriptPath(path)) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return undefined;
    const length = Math.min(stat.size, tailBytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, stat.size - length);
    const lines = buffer.toString('utf8').split('\n');
    return length < stat.size ? lines.slice(1) : lines;
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// The Stop key: a recovered reply and a late Stop with the same text deduplicate.
export const stopSource = (sessionId: string, promptId: string, body: string): string =>
  `agent:${createHash('sha256').update(`${sessionId}\0${promptId}\0${body}`).digest('hex')}`;
export const NO_TEXT_REPLY = '（Heya 这一轮没有文字回复）';
const INTERRUPTED = '[Request interrupted by user';
const INTERRUPTED_NOTICE = 'Heya 这一轮被打断了（有人在终端里按了 Esc），没有结果，没有自动重做；需要的话请重发。';

// Opus's safeguards flagged the session and Claude Code put another model in
// (`switchModelsOnFlag`): its `model_refusal_fallback` notice names both.
export type ModelSwitch = { from: string; to: string };
// A turn whose last message has no text (Opus 4.8 on low ended 13 of 's 14
// turns with thinking only): the last words it wrote on the way and a line per
// tool call, so its report is more than a placeholder.
export type TurnTrail = { text: string; steps: string[] };
export type TurnNotes = { trail?: TurnTrail; switched?: ModelSwitch; safeguard?: SafeguardRefusal };
export type TurnOutcome = { state: 'complete'; text: string } & TurnNotes
  | { state: 'failed'; text: string; reply: string; fault?: ProviderFault; detail?: string; safeguard?: SafeguardRefusal } | { state: 'interrupted' } | { state: 'unknown' };
type Entry = { type?: unknown; subtype?: unknown; isSidechain?: unknown; isMeta?: unknown; promptId?: unknown; timestamp?: unknown;
  originalModel?: unknown; fallbackModel?: unknown; apiRefusalCategory?: unknown; apiRefusalExplanation?: unknown; isApiErrorMessage?: unknown;
  message?: { id?: unknown; model?: unknown; stop_reason?: unknown; content?: unknown };
  payload?: { type?: unknown; turn_id?: unknown; last_agent_message?: unknown; error?: unknown } };

// Completion carries terminal API failures too. Provider text is data:
// redact before truncating so a credential cannot leak as an unrecognized prefix.
// The provider's own words, redacted then cut short: the failure's report and a stopped task's card  say them.
function codexDetail(error: unknown): string {
  const value = error !== null && typeof error === 'object' ? error as { message?: unknown } : undefined;
  const raw = typeof error === 'string' ? error : typeof value?.message === 'string' ? value.message : '';
  return Array.from(neutralize(redact(raw)).replace(/\s+/g, ' ').trim()).slice(0, 300).join('');
}
function codexFailure(error: unknown): string {
  const value = error !== null && typeof error === 'object' ? error as { message?: unknown; codex_error_info?: unknown } : undefined;
  const info = value?.codex_error_info;
  const limited = info !== null && typeof info === 'object'
    && (info as { response_too_many_failed_attempts?: { http_status_code?: unknown } }).response_too_many_failed_attempts?.http_status_code === 429;
  const detail = codexDetail(error);
  const message = typeof error === 'string' ? error : value?.message;
  return `Heya 这一轮因为 API 出错中断，未完成，没有自动重做。\n${limited ? '模型服务拒绝了过多请求（429），请稍后再试。' : '模型服务返回错误。'}`
    + (typeof message === 'string' && rejectsCodexWebSearch(message) ? '\n' + say().codexRelayWebSearchUnsupported : '')
    + (detail ? `\n错误信息：${detail}` : '');
}

// A codex rollout (0.163) records each turn's end as an event with its turn_id:
// `task_complete` (with the final message) or `turn_aborted` after Esc.
function codexOutcome(entries: Entry[], turnId: string | null, now: number, minAgeMs: number): TurnOutcome {
  if (turnId === null) return { state: 'unknown' };
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.type !== 'event_msg' || entry.payload?.turn_id !== turnId) continue;
    if (entry.payload.type === 'turn_aborted') return { state: 'interrupted' };
    if (entry.payload.type !== 'task_complete') continue;
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    if (!Number.isFinite(at) || now - at < minAgeMs) return { state: 'unknown' };
    const message = entry.payload.last_agent_message;
    if (entry.payload.error !== undefined && entry.payload.error !== null)
      return { state: 'failed', text: codexFailure(entry.payload.error), reply: typeof message === 'string' ? message : '', fault: codexTurnFault(entry.payload.error, undefined, now), detail: codexDetail(entry.payload.error) };
    return { state: 'complete', text: typeof message === 'string' ? message : '' };
  }
  return { state: 'unknown' };
}

function text(entry: Entry): string {
  const content = entry.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(block => block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'text'
    && typeof (block as { text?: unknown }).text === 'string' ? (block as { text: string }).text : '').join('');
}

type Turn = { promptId: string | null; prompt: string;
  // The delivery markers of the batch's sends: without a prompt/turn ID a
  // transcript turn is found by the marker its user entry carries.
  deliveries?: readonly string[] };
const namedDelivery = (text: string, markers: readonly string[]): boolean => {
  if (!markers.length) return false;
  const found = extractDeliveryMarkers(text);
  return found.some(marker => markers.includes(marker));
};
// The transcript's last `tailBytes` as entries, side chains left out.
function readEntries(path: unknown, tailBytes: number): Entry[] | undefined {
  const lines = tailLines(path, tailBytes);
  if (!lines) return undefined;
  const entries: Entry[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry: unknown = JSON.parse(line);
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && (entry as Entry).isSidechain !== true) entries.push(entry as Entry);
    } catch { /* A torn or foreign line is skipped. */ }
  }
  return entries;
}
const isCodex = (entries: Entry[]) => entries.some(entry => entry.type === 'session_meta' || entry.type === 'event_msg');
const user = (entry: Entry) => entry.type === 'user' && entry.isMeta !== true;
// A tool result is a user entry too; a marker quoted in its output is not the
// prompt heya typed.
const toolResult = (entry: Entry) => Array.isArray(entry.message?.content)
  && (entry.message.content as { type?: unknown }[]).every(part => part !== null && typeof part === 'object' && part.type === 'tool_result');
// A Claude turn's entries after its prompt, up to the next prompt; undefined
// when the prompt is not in the tail.
function turnRegion(entries: Entry[], turn: Turn): Entry[] | undefined {
  const start = entries.findIndex(entry => user(entry) && (turn.promptId !== null
    ? entry.promptId === turn.promptId
    : !toolResult(entry) && typeof entry.message?.content === 'string' && namedDelivery(entry.message.content, turn.deliveries ?? [])));
  if (start < 0) return undefined;
  let end = entries.length;
  for (let index = start + 1; index < entries.length; index++) {
    const entry = entries[index];
    if (!user(entry) || toolResult(entry)) continue;
    const next = turn.promptId !== null ? typeof entry.promptId === 'string' && entry.promptId !== turn.promptId
      : typeof entry.message?.content === 'string';
    if (next) { end = index; break; }
  }
  return entries.slice(start + 1, end);
}

// How a turn ended, read from the transcript of a Claude session (or a codex rollout). A finished
// turn counts only once its last message is `minAgeMs` old, so a Stop that is
// merely late still takes its own path.
export function turnOutcome(path: unknown, turn: Turn, now: number,
  minAgeMs = 60_000, tailBytes = 4 * 1024 * 1024): TurnOutcome {
  if (isAgyTranscript(path) && turn.promptId) {
    const result = agyOutcome(path, turn.promptId, now, minAgeMs);
    if (result.kind === 'done') return { state: 'complete', text: result.text };
    if (result.kind === 'aborted') return { state: 'interrupted' };
    return { state: 'unknown' };
  }
  const entries = readEntries(path, tailBytes);
  if (!entries) return { state: 'unknown' };
  if (isCodex(entries)) {
    const outcome = codexOutcome(entries, turn.promptId, now, minAgeMs);
    // A used-up quota's reset time, as Codex read it for this sign-in in the same rollout ( ⑥a).
    const resetAt = outcome.state === 'failed' && outcome.fault?.kind === 'quota' ? codexResetAt(codexLimits(path, now), now) : undefined;
    return resetAt !== undefined && outcome.state === 'failed' ? { ...outcome, fault: { ...outcome.fault!, resetAt } } : outcome;
  }
  const region = turnRegion(entries, turn);
  if (!region) return { state: 'unknown' };
  let last = -1;
  for (let index = region.length - 1; index >= 0; index--) if (region[index].type === 'assistant') { last = index; break; }
  if (minAgeMs === 0) {
    const safeguard = regionRefusal(region);
    if (safeguard) return { state: 'failed', text: safeguard.explanation, reply: last >= 0 ? text(region[last]) : '', safeguard };
  }
  if (region.some(entry => user(entry) && text(entry).startsWith(INTERRUPTED))) return { state: 'interrupted' };
  if (last < 0) return { state: 'unknown' };
  const final = region[last];
  const failedSafeguard = errorRefusal(final);
  if (failedSafeguard && typeof final.timestamp === 'string' && now - Date.parse(final.timestamp) >= minAgeMs)
    return { state: 'failed', text: failedSafeguard.explanation, reply: text(final), safeguard: failedSafeguard };
  if (final.message?.stop_reason !== 'end_turn' || region.slice(last + 1).some(user)) return { state: 'unknown' };
  const at = typeof final.timestamp === 'string' ? Date.parse(final.timestamp) : NaN;
  if (!Number.isFinite(at) || now - at < minAgeMs) return { state: 'unknown' };
  const id = final.message?.id;
  const parts = region.filter(entry => entry.type === 'assistant' && (id === undefined ? entry === final : entry.message?.id === id));
  const reply = parts.map(text).filter(Boolean).join('\n');
  return { state: 'complete', text: reply, ...regionNotes(region, reply) };
}

// For a turn's Stop, which carries its last message: the same notes as
// turnOutcome's, from the transcript. Nothing for a codex rollout.
export function turnNotes(path: unknown, turn: Turn, reply: string, tailBytes = 4 * 1024 * 1024): TurnNotes {
  const entries = readEntries(path, tailBytes);
  const region = entries && !isCodex(entries) ? turnRegion(entries, turn) : undefined;
  return region ? regionNotes(region, reply) : {};
}

// When Stop has no prompt ID, a newer task notification can start a turn
// independently of the last tracked delivery.
export function claudeStopRefusal(payload: Record<string, unknown>, _failure = false, turn?: Turn, transcript = payload.transcript_path): SafeguardRefusal | undefined {
  const fromHook = safeguardRefusal(payload.apiRefusalCategory, payload.apiRefusalExplanation);
  if (fromHook?.explanation) return fromHook;
  const promptId = [payload.prompt_id, payload.turn_id].find((id): id is string => typeof id === 'string' && id.length > 0) ?? null;
  const entries = readEntries(transcript, 4 * 1024 * 1024);
  if (entries && !isCodex(entries)) {
    const marker = turn ?? { promptId, prompt: '' };
    const latest = promptId === null ? entries.findLastIndex(entry => user(entry) && !toolResult(entry)) : -1;
    const afterLatest = latest >= 0 ? entries.slice(latest + 1) : undefined;
    const notificationTurn = latest >= 0 && text(entries[latest]!).trimStart().startsWith('<task-notification>');
    const region = notificationTurn ? afterLatest : turnRegion(entries, marker) ?? (marker.promptId === null ? afterLatest : undefined);
    const notice = region && regionRefusal(region);
    if (notice) return fromHook ? { ...fromHook, explanation: notice.explanation } : notice;
  }
  return fromHook;
}

// A Claude turn's tool calls on its main thread, in order, each with whether its result came back
// ( ④c2: did the turn act before it failed). undefined when the turn is not in the transcript.
export type TurnCall = { name: string; input: unknown; done: boolean };
export function turnToolCalls(path: unknown, turn: Turn, tailBytes = 4 * 1024 * 1024): TurnCall[] | undefined {
  if (isAgyTranscript(path) && turn.promptId) return agyTurnCalls(path, turn.promptId);
  const entries = readEntries(path, tailBytes);
  const region = entries && !isCodex(entries) ? turnRegion(entries, turn) : undefined;
  if (!region) return undefined;
  const calls: { id: unknown; name: string; input: unknown }[] = [], results = new Set<unknown>();
  for (const entry of region) {
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as { type?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown }[]) {
      if (entry.type === 'assistant' && block?.type === 'tool_use' && typeof block.name === 'string') calls.push({ id: block.id, name: block.name, input: block.input });
      else if (entry.type === 'user' && block?.type === 'tool_result') results.add(block.tool_use_id);
    }
  }
  return calls.map(call => ({ name: call.name, input: call.input, done: typeof call.id === 'string' && results.has(call.id) }));
}

const modelId = (value: unknown): value is string => typeof value === 'string' && MODEL_NAME.test(value);
function errorRefusal(entry: Entry): SafeguardRefusal | undefined {
  if (entry.type === 'assistant' && (entry.isApiErrorMessage === true || entry.message?.model === '<synthetic>'))
    return safeguardRefusal(entry.apiRefusalCategory, entry.apiRefusalExplanation, text(entry));
}

function regionRefusal(region: Entry[]): SafeguardRefusal | undefined {
  for (let i = region.length - 1; i >= 0; i--) {
    const entry = region[i]!;
    const refusal = entry.type === 'system' && entry.subtype === 'model_refusal_fallback'
      ? safeguardRefusal(entry.apiRefusalCategory, entry.apiRefusalExplanation)
      : errorRefusal(entry);
    if (refusal) return refusal;
  }
}
function regionNotes(region: Entry[], reply: string): TurnNotes {
  const notice = region.findLast(entry => entry.type === 'system' && entry.subtype === 'model_refusal_fallback'
    && modelId(entry.originalModel) && modelId(entry.fallbackModel));
  const refusal = regionRefusal(region);
  const switched = notice ? { from: notice.originalModel as string, to: notice.fallbackModel as string } : undefined;
  let trail: TurnTrail | undefined;
  if (!reply.trim()) {
    let words = '';
    const steps: string[] = [];
    for (const entry of region) {
      // Claude Code's own words (a resume's "No response requested.") are not the task's.
      const content = entry.type === 'assistant' && entry.message?.model !== '<synthetic>' ? entry.message?.content : undefined;
      if (!Array.isArray(content)) continue;
      for (const block of content as { type?: unknown; text?: unknown; name?: unknown; input?: unknown }[]) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) words = block.text;
        else if (block?.type === 'tool_use' && typeof block.name === 'string') steps.push(toolSummary(block.name, block.input));
      }
    }
    if (words || steps.length) trail = { text: words, steps };
  }
  return { ...(refusal ? { safeguard: refusal } : {}), ...(trail ? { trail } : {}), ...(switched ? { switched } : {}) };
}

const TRAIL_WORDS = 2000, TRAIL_STEPS = 30;
// A task's report for a turn that wrote no final words: what it wrote last on
// the way and what it ran, marked as no conclusion of its own; the placeholder
// only when the transcript has neither. Redacted and kept short here.
export function trailReport(trail: TurnTrail | undefined): string {
  if (!trail || (!trail.text.trim() && !trail.steps.length)) return NO_TEXT_REPLY;
  const words = Array.from(redact(trail.text.trim()));
  const steps = trail.steps.slice(-TRAIL_STEPS);
  return ['它这一轮没写最终回报。以下是 Heya 从会话记录里摘的：中途最后写的话和这一轮跑过的命令，不是它的结论。', '',
    ...words.length ? ['中途最后写的话：', words.length > TRAIL_WORDS ? `${words.slice(0, TRAIL_WORDS).join('')}…` : words.join('')] : ['这一轮它一句话也没写。'],
    ...steps.length ? ['', `跑过的命令（共 ${trail.steps.length} 条${trail.steps.length > steps.length ? `，这里列最后 ${steps.length} 条` : ''}）：`,
      ...steps.map(step => `- ${redact(step)}`)] : [],
  ].join('\n');
}

// Close an in-flight batch from its transcript outcome. Returns false when
// the outcome is unknown and the batch is left as it is. A turn the owner's
// new message interrupted ends interrupted either way; a reply it finished
// with is only recorded, under its Stop's key, so a late Stop is a duplicate.
export function settleTurn(store: Store, home: string, session: Pick<AgentSession, 'id' | 'sessionId'>, batch: readonly AgentRequest[],
  outcome: TurnOutcome, now: number): boolean {
  if (outcome.state === 'unknown' || !batch.length) return false;
  const ids = batch.map(request => request.requestId), last = batch.at(-1)!;
  // The same text the Stop path keys on: a repeated marker line is transport.
  const source = outcome.state === 'complete' ? stopSource(session.sessionId ?? '', batch[0].promptId ?? '', withoutDeliveryMarkers(outcome.text))
    : outcome.state === 'failed' ? stopSource(session.sessionId ?? '', batch[0].promptId ?? '', withoutDeliveryMarkers(outcome.reply))
    : `agent-notice:interrupted-esc:${batch[0].batchId}`;
  if (last.destination === HANDOFF_OUTLET) {
    store.completeAgentHandoff(source, ids, last.logical, session.id, outcome.state === 'complete' ? withoutDeliveryMarkers(outcome.text) : undefined, now);
    return true;
  }
  if ('safeguard' in outcome && outcome.safeguard && isTaskLogical(last.logical)
    && stopForSafeguard(store, last.logical, source, batch, outcome.safeguard, now, session.id)) return true;
  if (batch[0].batchId !== null && store.agentInterrupt(batch[0].batchId)) {
    store.endInterruptedTurn(ids, outcome.state !== 'interrupted' ? source : undefined, now);
    if (outcome.state === 'complete') store.recordAgentTurn(session.id, undefined, now);
    return true;
  }
  // Savepoints only: this also runs inside ingest's transaction. A task's empty
  // reply reports its trail; the main session's stays the placeholder.
  if (outcome.state === 'complete') {
    // A reply already recorded under this source (a Stop first taken for someone
    // else's turn) means the batch was not closed: say so, so the caller closes
    // it another way rather than leaving it sent forever.
    if (!closeTurn(store, home, batch, last.logical, source, outcome.text || (isTaskLogical(last.logical) ? trailReport(outcome.trail) : NO_TEXT_REPLY),
      'answered', now, undefined, outcome.switched)) return false;
    store.recordAgentTurn(session.id, undefined, now);
    noteTurnAnswer(store, ids, now); // answered: the 号's 「上次使用时发现」 is over
  } else if (!closeTurn(store, home, batch, last.logical, source, outcome.state === 'failed'
    // A task's Codex turn that stops  says so: it waits for the owner's choice, nothing done again by itself.
    ? outcome.text + (outcome.fault && isTaskLogical(last.logical) ? `\n${say().stopReport(faultWhat(outcome.fault))}` : '') : INTERRUPTED_NOTICE, 'uncertain', now,
    undefined, undefined, outcome.state === 'failed' ? 'execution' : 'interrupted')) return false;
  // A Codex task's turn that failed stops and asks ( ⑥b): its failure is told above, the card says what can be done.
  // Codex keeps no tool calls heya can read here, so it is taken as having acted, how far not known.
  if (outcome.state === 'failed' && outcome.fault) recordTurnFault(store, ids, outcome.fault.kind, now); // 「上次使用时发现」
  if (outcome.state === 'failed' && outcome.fault && isTaskLogical(last.logical)) {
    const id = taskIdOf(last.logical);
    stopTask(store, id, batch, store.agentTask(id)?.seat ?? null, outcome.fault, { acted: true, calls: [], unsure: [] }, outcome.detail ?? outcome.text, source, now);
  }
  return true;
}
