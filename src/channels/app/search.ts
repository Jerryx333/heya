import { redact } from '../../security/redact.ts';
import type { ConversationEvent, Store } from '../../store/index.ts';
import type { AgentTaskStatus } from '../../store/agent-tasks.ts';
import { memoReport, memoRequest } from '../../store/task-memo.ts';
import { taskTimeline } from './tasks.ts';

// Heya's ⌘K search beyond what the App has loaded: the main chat's
// words, the owner's and heya's replies, as far back as kept, and every task's
// whole timeline. Each word must be in a hit, ignoring case; newest first.

// The main chat keeps its newest 60. Tasks keep their newest 10 each, for
// the newest 200 body-hit tasks, then title-only tasks in remaining slots. Heya narrows by
// folder and by open or closed, and a task with older words still shows
// there.
export const SEARCH_LIMIT = 60;
export const SEARCH_TASK_HITS = 10, SEARCH_TASKS = 200;
const SNIPPET_BEFORE = 40, SNIPPET_LENGTH = 200;

export type SearchHit =
  | { kind: 'chat'; id: number; at: number; who: 'owner' | 'heya'; text: string }
  | { kind: 'task'; task: number; title: string; status: AgentTaskStatus; dir: string; at: number; who: string; text: string };

export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

const matches = (text: string, terms: string[]): boolean => {
  const folded = text.toLowerCase();
  return terms.every(term => folded.includes(term));
};

// The text on one line around its first match, cut with an ellipsis.
export function searchSnippet(text: string, terms: string[]): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  const line = chars.join(''), folded = line.toLowerCase();
  let first = -1;
  for (const term of terms) {
    const at = folded.indexOf(term);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  // indexOf counts UTF-16 units; the cut is in characters.
  const firstChar = first < 0 || folded.length !== line.length ? 0 : Array.from(line.slice(0, first)).length;
  const start = Math.max(0, firstChar - SNIPPET_BEFORE), end = Math.min(chars.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('')}${end < chars.length ? '…' : ''}`;
}

// The words the chat shows as the owner's or heya's (the Mac's chatOwner and
// chatHeya): not commands, scheduled runs, cards, or replies to task reports,
// which are read in their tasks.
function chatWho(event: ConversationEvent, withdrawn: Set<number>): 'owner' | 'heya' | undefined {
  const data = event.data ?? {};
  if (event.kind === 'in') return withdrawn.has(event.id) || data.handled === 'command' || data.via === 'schedule' ? undefined : 'owner';
  if (event.kind !== 'out' || data.highlightsOnly === true || data.type === 'approval' || data.type === 'question') return;
  if (Array.isArray(data.tasks) && data.tasks.length) return;
  return 'heya';
}

export function searchApp(store: Store, query: string): { hits: SearchHit[]; total: number } {
  const terms = searchTerms(query);
  if (!terms.length) return { hits: [], total: 0 };
  const hits: SearchHit[] = [];
  const events = store.eventsBefore(undefined, Number.MAX_SAFE_INTEGER);
  const withdrawn = new Set(events.filter(e => e.kind === 'withdrawn' && Number.isSafeInteger(e.data?.eventId)).map(e => Number(e.data!.eventId)));
  for (const event of events) {
    const who = chatWho(event, withdrawn);
    if (!who) continue;
    const text = redact(event.text);
    if (matches(text, terms)) hits.push({ kind: 'chat', id: event.id, at: event.createdAt, who, text: searchSnippet(text, terms) });
  }
  // Building a timeline costs (about 3 ms a task on 11-03), so only the tasks
  // whose raw words could match get one: every entry's text is cut from a
  // request's content or original words, or from heya's reply about it.
  const replies = new Map<number, string[]>();
  for (const event of events) {
    const tasks = event.kind === 'out' && Array.isArray(event.data?.tasks) ? event.data.tasks : [];
    for (const task of tasks) if (Number.isSafeInteger(task)) replies.set(task, [...replies.get(task) ?? [], event.text]);
  }
  for (const task of store.allAgentTasks()) {
    // Same display directory as taskData / GET /api/tasks; not the full cwd.
    const title = redact(task.title ?? ''), dir = redact(task.cwd.split('/').filter(Boolean).at(-1) ?? '/');
    const metadata = { kind: 'task' as const, task: task.id, title, status: task.status, dir };
    // Titles and folders do not need a timeline, and closed tasks have no age cutoff here.
    if (terms.every(term => term === String(task.id) || term === `#${task.id}` || matches(`${title} ${dir}`, [term]))) {
      const reportId = memoReport(store, task.id);
      const report = reportId ? memoRequest(store, reportId) : undefined;
      hits.push({ ...metadata, at: Math.max(task.createdAt, report?.createdAt ?? 0), who: 'title', text: title });
    }
    const raw = [...store.taskTimelineRequests(task.id, -1).flatMap(request => [request.content, request.originalText ?? '']), ...replies.get(task.id) ?? []];
    if (!raw.some(text => matches(text, terms))) continue;
    for (const entry of taskTimeline(store, task.id, true)) {
      const text = String(entry.text ?? '');
      if (matches(text, terms)) hits.push({ ...metadata, at: Number(entry.at), who: String(entry.kind), text: searchSnippet(text, terms) });
    }
  }
  const total = hits.length;
  hits.sort((a, b) => b.at - a.at);
  const chat = hits.filter(hit => hit.kind === 'chat').slice(0, SEARCH_LIMIT);
  const perTask = new Map<number, SearchHit[]>();
  for (const hit of hits) {
    if (hit.kind !== 'task' || hit.who === 'title') continue;
    const kept = perTask.get(hit.task);
    if (kept) {
      if (kept.length < SEARCH_TASK_HITS) kept.push(hit);
    } else if (perTask.size < SEARCH_TASKS) perTask.set(hit.task, [hit]);
  }
  // Only after choosing the newest body-hit tasks can title-only tasks fill remaining slots.
  for (const hit of hits) {
    if (hit.kind !== 'task' || hit.who !== 'title') continue;
    const kept = perTask.get(hit.task);
    if (kept) kept.push(hit);
    else if (perTask.size < SEARCH_TASKS) perTask.set(hit.task, [hit]);
  }
  const kept = [...chat, ...[...perTask.values()].flat()].sort((a, b) => b.at - a.at);
  return { hits: kept, total };
}
