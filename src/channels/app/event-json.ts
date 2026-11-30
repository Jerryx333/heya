import { replyLine, taskReplyPart } from '../../agent/tasks.ts';
import { scheduleName } from '../../agent/provenance.ts';
import { redact, redactValue } from '../../security/redact.ts';
import type { ConversationEvent } from '../../store/index.ts';
import { APP_OUTLET } from '../outlet.ts';
import { EVENT_CATEGORIES, type EventCategory } from './highlights.ts';
import { index, quoteInput, record } from './input.ts';
import type { SseFrame } from './sse.ts';

// The conversation events as the App gets them (docs/app-api.md): the event JSON, the
// approval and question cards, a scheduled reply's excerpt, and which events the chat shows.

const OUT_TYPES = new Set(['reply', 'notice', 'approval', 'question', 'image']);
const VIAS = new Set(['discord', 'app', 'schedule']);
const DECISION_TARGETS = new Set(['approval', 'question']);
const DECISION_VIAS = new Set(['discord', 'app', 'timeout', 'system']);
const QUESTION_KINDS = new Set(['ask', 'plan']);
// Events are written only for the owner's outlets, so a channel outlet was the
// home channel when the event was written and anything else but the App the
// owner DM; a later config change cannot expose a Discord ID or hide an event.
export const outletName = (outlet: string) => outlet === APP_OUTLET ? 'app' : outlet.startsWith('channel:') ? 'discord-home' : 'discord-dm';

function fullCard(value: unknown): { full: { fields: { name: string; value: string }[]; truncated?: true } } | undefined {
  if (!record(value) || !Array.isArray(value.fields)) return;
  const fields = value.fields.filter((f): f is { name: string; value: string } => record(f) && typeof f.name === 'string' && typeof f.value === 'string')
    .map(f => ({ name: redact(f.name), value: redact(f.value) }));
  return fields.length ? { full: { fields, ...(value.truncated === true ? { truncated: true as const } : {}) } } : undefined;
}

// What an approval card shows: the tool, its redacted arguments (laid out, and
// the command and plain lines from newer events), the deadline, and the task that asked, if one did.
export function approvalCard(value: unknown): Record<string, unknown> | undefined {
  if (!record(value) || typeof value.id !== 'string' || typeof value.tool !== 'string' || typeof value.preview !== 'string') return;
  return { id: value.id, tool: redact(value.tool), preview: redact(value.preview),
    ...(Number.isSafeInteger(value.expiresAt) ? { expiresAt: value.expiresAt } : {}),
    ...(typeof value.summary === 'string' ? { summary: redact(value.summary) } : {}),
    ...(typeof value.label === 'string' ? { label: redact(value.label) } : {}),
    ...(typeof value.why === 'string' ? { why: redact(value.why) } : {}),
    ...(typeof value.command === 'string' ? { command: redact(value.command) } : {}),
    ...(typeof value.detail === 'string' ? { detail: redact(value.detail) } : {}),
    ...(fullCard(value.full) ?? {}),
    ...(Number.isSafeInteger(value.task) ? { task: value.task } : {}) };
}
// What one item's card shows: the item as asked (a plan has no options), its
// place in the question, and the deadline.
export function questionCard(value: unknown): Record<string, unknown> | undefined {
  if (!record(value) || typeof value.id !== 'string' || !index(value.index) || typeof value.kind !== 'string' || !QUESTION_KINDS.has(value.kind)
    || !record(value.item) || typeof value.item.question !== 'string') return;
  const item = value.item, options = Array.isArray(item.options) ? item.options.filter(option => record(option) && typeof option.label === 'string') : [];
  return { id: value.id, index: value.index, kind: value.kind,
    ...(Number.isSafeInteger(value.expiresAt) ? { expiresAt: value.expiresAt } : {}),
    item: redactValue({ question: item.question,
    ...(typeof item.header === 'string' ? { header: item.header } : {}),
    options: options.map(option => ({ label: option.label, ...(typeof option.description === 'string' ? { description: option.description } : {}), ...(option.recommended === true ? { recommended: true } : {}) })),
    multiSelect: item.multiSelect === true }) };
}

// The start of a long reply to scheduled jobs, which the App shows until the
// owner opens the whole (: 只折叠定时任务的回复):
// whole paragraphs while they fit, and past the titles (「**GitHub 精选 2026-10-31**」)
// the first paragraph that says something, line by line. None when what it
// leaves out is short.
const EXCERPT = { lines: 5, chars: 200 }, EXCERPT_REST = { lines: 4, chars: 200 };
export function replyExcerpt(text: string): string | undefined {
  // Paragraphs, a fenced block one whole.
  const blocks: string[][] = [];
  let fenced = false, gap = true;
  for (const line of text.trim().split(/\r?\n/)) {
    if (!fenced && !line.trim()) { gap = true; continue; }
    if (gap) blocks.push([]);
    gap = false;
    blocks.at(-1)!.push(line);
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
  }
  const size = (lines: string[]) => lines.reduce((sum, line) => sum + Array.from(line).length, 0);
  const title = (line: string) => /^\s*(?:\*\*[^*]+\*\*|#{1,6}\s.*)\s*[：:]?\s*$/.test(line) && !/[。！？]/.test(line) && size([line.trim()]) <= 30;
  const shown: string[][] = [];
  let lines = 0, chars = 0, said = false;
  for (const block of blocks) {
    if (lines + block.length <= EXCERPT.lines && chars + size(block) <= EXCERPT.chars) {
      shown.push(block);
      lines += block.length;
      chars += size(block);
      said ||= !block.every(title);
      continue;
    }
    if (said || /^\s*(```|~~~)/.test(block[0]!)) break;
    // Only titles so far: as much of this paragraph as fits, a line at least.
    const part: string[] = [];
    for (const line of block) {
      if (/^\s*(```|~~~)/.test(line)) break;
      const fits = lines < EXCERPT.lines && chars + size([line]) <= EXCERPT.chars;
      if (!fits && part.length) break;
      part.push(fits ? line : cutLine(line, Math.max(EXCERPT.chars - chars, 60)));
      lines++;
      chars += size(part.slice(-1));
      if (!fits) break;
    }
    shown.push(part);
    said = !part.every(title);
    break;
  }
  while (shown.length && shown.at(-1)!.every(title)) shown.pop();
  const all = blocks.flat(), kept = shown.flat();
  const rest = { lines: all.length - kept.length, chars: size(all) - size(kept) };
  if (!said || (rest.lines < EXCERPT_REST.lines && rest.chars < EXCERPT_REST.chars)) return;
  return shown.map(block => block.join('\n')).join('\n\n');
}
// A line cut to `room` code points, at its last full stop when there is one far
// enough in, its bold and code marks closed.
function cutLine(line: string, room: number): string {
  const chars = Array.from(line);
  if (chars.length <= room) return line;
  const stop = chars.slice(0, room).findLastIndex(char => '。！？；'.includes(char));
  let cut = stop >= room / 3 ? chars.slice(0, stop + 1).join('') : `${chars.slice(0, room - 1).join('')}…`;
  if ((cut.match(/\*\*/g)?.length ?? 0) % 2) cut += '**';
  if ((cut.match(/`/g)?.length ?? 0) % 2) cut += '`';
  return cut;
}

// The contract's event JSON, and nothing more.
export function eventJson(event: ConversationEvent): Record<string, unknown> {
  if (event.kind === 'session') return { id: event.id, kind: event.kind, text: '', createdAt: event.createdAt,
    ...(['new', 'context', 'idle'].includes(String(event.data?.reason)) ? { reason: event.data!.reason } : {}) };
  const data = event.data ?? {};
  if (event.kind === 'decision') {
    // A card's final state is its last decision; a status the App does not know means handled.
    return { id: event.id, kind: event.kind, outlet: outletName(event.outlet), createdAt: event.createdAt,
      ...(typeof data.target === 'string' && DECISION_TARGETS.has(data.target) ? { target: data.target } : {}),
      ...(typeof data.targetId === 'string' ? { targetId: data.targetId } : {}),
      ...(index(data.index) ? { index: data.index } : {}),
      ...(typeof data.status === 'string' ? { status: data.status === 'used' ? 'approved' : data.status } : {}),
      ...(typeof data.via === 'string' && DECISION_VIAS.has(data.via) ? { via: data.via } : {}),
      text: redact(event.text),
      ...(typeof data.answer === 'string' ? { answer: redact(data.answer) } : {}) };
  }
  // What came in is the owner's own words, shown as written.
  const json: Record<string, unknown> = { id: event.id, kind: event.kind, outlet: outletName(event.outlet), text: event.kind === 'in' ? event.text : redact(event.text), createdAt: event.createdAt };
  const via = data.via, type = data.type;
  if (event.kind === 'in' && typeof via === 'string' && VIAS.has(via)) {
    json.via = via;
    if (via === 'app' && event.requestId?.startsWith('app:')) json.clientId = event.requestId.slice(4);
    // The chat names the job rather than show its prompt as the owner's words.
    const schedule = via === 'schedule' ? scheduleName(json.text as string) : undefined;
    if (schedule) json.schedule = schedule;
  }
  if (event.kind === 'in') {
    if (typeof data.handled === 'string' && ['command', 'approval', 'question', 'task'].includes(data.handled)) json.handled = data.handled;
    if (quoteInput(data.quote)) json.quote = data.quote;
  }
  if (event.kind === 'out' && typeof type === 'string' && OUT_TYPES.has(type)) {
    json.type = type; if (typeof data.category === 'string' && EVENT_CATEGORIES.includes(data.category as EventCategory)) json.category = data.category; // the 要事 page's
    // heya's reply to these tasks' reports: the App shows it in them and one line in the chat.
    if (type === 'notice' && data.category === 'alert') {
      if (Number.isSafeInteger(data.task) && Number(data.task) > 0) json.task = data.task;
      if (data.alertKind === 'claude' || data.alertKind === 'task-safeguard' || data.alertKind === 'local') json.alertKind = data.alertKind;
    }
    const tasks = Array.isArray(data.tasks) ? data.tasks.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0) : [];
    if (type === 'reply' && tasks.length) {
      json.tasks = tasks;
      // What it says about each in a sentence, the chat's line about that task
      // rather than 「有新回报」.
      json.taskLines = tasks.map(task => ({ task, line: replyLine(taskReplyPart(json.text as string, tasks, task)) })).filter(entry => entry.line);
    }
    // A long reply to scheduled jobs only: the App shows its start until opened.
    const excerpt = type === 'reply' && !tasks.length && data.scheduled === true ? replyExcerpt(json.text as string) : undefined;
    if (excerpt) json.excerpt = excerpt;
    if (type === 'reply' && Number.isSafeInteger(data.took) && Number(data.took) > 0) json.took = data.took;
    const card = type === 'approval' ? approvalCard(data.approval) : type === 'question' ? questionCard(data.question) : undefined;
    if (card) json[type] = card;
  }
  // The owner took a queued message back: eventId is its in event, for the App to drop.
  if (event.kind === 'withdrawn' && Number.isSafeInteger(data.eventId)) json.eventId = data.eventId;
  if (Array.isArray(data.attachments)) json.attachments = data.attachments.filter(a => record(a) && typeof a.id === 'string'
    && typeof a.mime === 'string' && Number.isSafeInteger(a.size)).map(a => ({ id: a.id, mime: a.mime, size: a.size,
      ...(event.kind === 'out' && typeof a.name === 'string' ? { name: redact(a.name) } : {}) }));
  if (Array.isArray(data.files)) json.files = data.files.filter(a => record(a) && typeof a.id === 'string' && typeof a.name === 'string' && Number.isSafeInteger(a.size)).map(a => ({ id: a.id, name: redact(a.name as string), size: a.size }));
  return json;
}
export const eventFrame = (event: ConversationEvent): SseFrame => ({ id: event.id, event: 'event', data: eventJson(event) });

// Whether the App's chat gets this event. A new session heya starts on its own,
// when the context fills (every 7–15 minutes on 10-30), overnight or at
// startup, is left out with the notice that came with a full context before
// 2026-10-31; the owner's /new stays.
const OLD_CONTEXT_NOTICE = 'heya 的上下文快满了，已换新会话，带上了上一会话的交接摘要。';
export function shownInApp(event: ConversationEvent): boolean {
  if (event.kind === 'session') return event.data?.reason === 'new';
  return !(event.kind === 'out' && (event.data?.highlightsOnly === true ||
    (event.data?.type === 'notice' && event.text === OLD_CONTEXT_NOTICE)));
}
