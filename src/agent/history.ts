import { HISTORY_NOTICE, REPORT_BODIES } from './owner-labels.ts';
export { HISTORY_NOTICE } from './owner-labels.ts';
import { callName, ownerNames } from './personal.ts';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { redact } from '../security/redact.ts';
import { requestProvenance, taskLogical, type AgentTask, type HistorySession, type Store } from '../store/index.ts';
import { parseQuery, scoreFields, snippet, type Aliases } from '../store/terms.ts';
import { taskReplyPart, taskStatusText } from './tasks.ts';
import { hashAgentToken } from './token.ts';
import { isTranscriptPath } from './transcript.ts';
import { archivePath, readArchive, TRANSCRIPT_MAX_BYTES } from './transcript-archive.ts';
// `heya history`: old main-session transcripts, searched in place (docs/design.md
// 「旧会话原文」), and a background task's sessions (`--task`, `heya history task`).
// Claude Code keeps them under ~/.claude/projects, codex under ~/.codex/sessions;
// once a main session's are cleaned up, heya's gzip copy is read instead (tasks have none).
// ref and images only with entriesFromText's `images`: the line's uuid and
// how many pasted images the owner's message carries.
export type HistoryEntry = { seq: number; at: number | null; role: '消息' | '回复' | '命令' | '思考'; text: string; ref?: string; images?: number };
const MAX_FILE = TRANSCRIPT_MAX_BYTES;
const PASTED = /<pasted_content id="([^"\s]{1,64})">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g;
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const blocks = (content: unknown, type: string): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(b => obj(b).type === type && typeof obj(b).text === 'string').map(b => String(obj(b).text)).join('\n') : '';
const inbound = (text: string): string => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
  .replace(PASTED, (_, _id, inner: string) => inner).trim();
// Pasted images in a Claude message: base64 blocks, in order.
export const imageBlocks = (content: unknown): { mediaType: string; data: string }[] => !Array.isArray(content) ? []
  : content.map(obj).filter(b => b.type === 'image' && obj(b.source).type === 'base64' && typeof obj(b.source).data === 'string')
    .map(b => ({ mediaType: String(obj(b.source).media_type ?? ''), data: String(obj(b.source).data) }));
const commandOf = (value: unknown): string => Array.isArray(value) ? value.filter(v => typeof v === 'string').join(' ') : typeof value === 'string' ? value : '';
function readTranscript(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return undefined;
    const length = Math.min(stat.size, MAX_FILE);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, stat.size - length);
    return buffer.toString('utf8');
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Messages sent in, replies and shell commands of a Claude transcript or codex
// rollout; tool results are left out (large, and the likeliest to hold secrets).
// `seq` numbers these entries from 1 and is stable while the file only grows;
// heya's copy holds the same tail, so it numbers them the same.
export function historyEntries(path: unknown, archive?: string): HistoryEntry[] | undefined {
  const raw = (isTranscriptPath(path) ? readTranscript(path) : undefined) ?? readArchive(archive);
  // What the owner sent while Claude worked counts too.
  return raw === undefined ? undefined : entriesFromText(raw, { queued: true });
}

// The same entries from transcript text already read, such as a file's tail.
// `queued` also reads what was sent while Claude was working: Claude Code
// records it as a queued_command attachment, not as a user line. `images`
// marks the owner's messages with their line's uuid and image count.
// thinking: also the model's thinking where the transcript keeps its words
// (Claude Code's thinking blocks, codex's reasoning summary); only the App's
// session conversation asks, folded until opened.
export function entriesFromText(raw: string, options: { queued?: boolean; images?: boolean; thinking?: boolean } = {}): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const push = (at: number | null, role: HistoryEntry['role'], text: string, mark?: { ref: unknown; content: unknown }) => {
    const images = options.images && mark && typeof mark.ref === 'string' ? imageBlocks(mark.content).length : 0;
    if (!text.trim() && !images) return;
    entries.push({ seq: entries.length + 1, at, role, text: text.trim(), ...(images ? { ref: String(mark!.ref), images } : {}) });
  };
  for (const line of raw.split('\n')) {
    let o: Obj;
    try { o = obj(JSON.parse(line)); } catch { continue; }
    const time = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    const at = Number.isFinite(time) ? time : null;
    if (o.type === 'response_item') {
      const p = obj(o.payload);
      if (p.type === 'message' && p.role === 'user') {
        const text = inbound(blocks(p.content, 'input_text'));
        if (!/^(<environment_context>|# AGENTS\.md|<user_instructions>|<permissions)/.test(text)) push(at, '消息', text);
      } else if (p.type === 'message' && p.role === 'assistant') push(at, '回复', blocks(p.content, 'output_text'));
      else if (p.type === 'reasoning' && options.thinking) push(at, '思考', blocks(p.summary, 'summary_text'));
      else if (p.type === 'function_call') {
        try { const args = obj(JSON.parse(String(p.arguments))); push(at, '命令', commandOf(args.cmd ?? args.command)); } catch { /* not JSON */ }
      } else if (p.type === 'custom_tool_call' && p.name === 'exec' && typeof p.input === 'string') push(at, '命令', p.input);
      continue;
    }
    if (o.isSidechain === true) continue;
    const queued = obj(o.attachment);
    if (options.queued && o.type === 'attachment' && queued.type === 'queued_command') {
      const prompt = queued.prompt;
      push(at, '消息', inbound(typeof prompt === 'string' ? prompt : blocks(prompt, 'text')), { ref: o.uuid, content: prompt });
      continue;
    }
    const message = obj(o.message);
    if (o.type === 'user' && o.isMeta !== true) {
      const text = inbound(blocks(message.content, 'text'));
      if (!text.startsWith('[Request interrupted by user')) push(at, '消息', text, { ref: o.uuid, content: message.content });
    } else if (o.type === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) {
        const b = obj(block);
        if (b.type === 'text' && typeof b.text === 'string') push(at, '回复', b.text);
        else if (b.type === 'thinking' && options.thinking && typeof b.thinking === 'string') push(at, '思考', b.thinking);
        else if (b.type === 'tool_use' && b.name === 'Bash') push(at, '命令', commandOf(obj(b.input).command));
      }
    }
  }
  return entries;
}

const clip = (text: string, chars: number): string => { const c = [...text]; return c.length > chars ? `${c.slice(0, chars).join('')}…` : text; };
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
const stamp = (ms: number | null, timezone: string): string => ms === null ? '时间不明'
  : new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(ms);

// Only the owner (no agent token) and the main session on a private seat read
// old main sessions: a channel or task session must not see the private conversation.
export function checkHistoryAccess(store: Pick<Store, 'agentSessionByTokenHash'>, token: string | undefined,
  seats?: Record<string, { private: boolean }>, defaultSeat?: string): void {
  if (token === undefined || token === '') return;
  const session = store.agentSessionByTokenHash(hashAgentToken(token));
  if (session?.logical !== 'main') throw new Error('history: only the main session can read old sessions');
  if (seats?.[session.seat ?? defaultSeat ?? '']?.private === false) throw new Error('history: only the main session can read old sessions');
}

//: only explicitly addressed task history gets the additional task caller route.
// Keep checkHistoryAccess unchanged for main history, review and reflection.
export function checkTaskHistoryAccess(store: Pick<Store, 'agentSessionByTokenHash'>, token: string | undefined,
  seats?: Record<string, { private: boolean }>, defaultSeat?: string): void {
  if (token === undefined || token === '') return;
  const session = store.agentSessionByTokenHash(hashAgentToken(token));
  if (session && /^task:[1-9]\d*$/.test(session.logical)
    && seats?.[session.seat ?? defaultSeat ?? '']?.private !== false) return;
  checkHistoryAccess(store, token, seats, defaultSeat);
}

// archiveDir: where heya keeps its copies ($HEYA_HOME/agent/transcripts); none read without it.
// `task` searches that task's sessions instead of the main session's.
export type HistoryOptions = { timezone: string; archiveDir?: string; aliases?: Aliases; session?: number; task?: number; limit?: number; maxChars?: number };
const sessionEntries = (session: HistorySession, archiveDir: string | undefined): HistoryEntry[] | undefined =>
  session.native ?? historyEntries(session.transcriptPath, archiveDir === undefined ? undefined : archivePath(archiveDir, session.archive));
// Bounded hits: entries hitting every word first, then by the share of terms hit
// (at least half), then newest. The main session's handoff summaries are searched too.
export function searchHistory(store: Pick<Store, 'historySessions' | 'historyHandoffs'>, text: string, options: HistoryOptions): string {
  const query = parseQuery(text, options.aliases, 8);
  if (!query.words.length) throw new Error('history: nothing to search for');
  const task = options.task;
  const sessions = store.historySessions(task === undefined ? 'main' : taskLogical(task)).filter(s => options.session === undefined || s.id === options.session);
  if (task !== undefined && !sessions.length) throw new Error('history: task not found or never started');
  if (options.session !== undefined && !sessions.length) throw new Error('history: session not found');
  type Hit = { line: string; all: boolean; coverage: number; at: number };
  const hits: Hit[] = [];
  const consider = (body: string, at: number | null, label: (excerpt: string) => string) => {
    const score = scoreFields(query, [{ text: body, weight: 1 }]);
    if (!score || (!score.all && score.coverage < 0.5)) return;
    hits.push({ line: label(snippet(body, score.hits, query.words)), all: score.all, coverage: score.coverage, at: at ?? 0 });
  };
  let unreadable = 0;
  for (const session of sessions) {
    const entries = session.native ?? (session.transcriptPath === null && session.archive === null ? [] : sessionEntries(session, options.archiveDir));
    if (!entries) { unreadable++; continue; }
    for (const entry of entries) consider(entry.text, entry.at,
      excerpt => `- ${task === undefined ? '' : `任务 #${task} · `}会话 #${session.id} · 第 ${entry.seq} 条 · ${stamp(entry.at, options.timezone)} · ${entry.role}：${excerpt}`);
  }
  for (const handoff of task === undefined ? store.historyHandoffs('main') : []) {
    if (options.session !== undefined && handoff.sessionRow !== options.session) continue;
    consider(handoff.content, handoff.createdAt,
      excerpt => `- 会话 #${handoff.sessionRow} · 交接摘要 · ${stamp(handoff.createdAt, options.timezone)}：${excerpt}`);
  }
  hits.sort((a, b) => Number(b.all) - Number(a.all) || b.coverage - a.coverage || b.at - a.at);
  const limit = options.limit ?? 20, maxChars = options.maxChars ?? 6000;
  const lines: string[] = [];
  let used = 0;
  for (const hit of hits.slice(0, limit)) {
    if (lines.length && used + hit.line.length > maxChars) break;
    lines.push(hit.line); used += hit.line.length;
  }
  const head = [HISTORY_NOTICE, hits.length
    ? `命中 ${hits.length} 条，列出 ${lines.length} 条。看前后原文：heya history show <会话> <第几条>；看交接摘要：heya history show <会话> 交接。`
    : '没有命中。换个说法、少写几个词再试。'];
  if (unreadable) head.push(`有 ${unreadable} 个旧会话的记录读不到（可能已被 Claude Code 按保留期清理，heya 的存档也已过了保留上限）。`);
  return redact([...head, ...lines].join('\n'));
}

// One page of a main or task session's entries from `from`, or its handoff summaries.
export function showHistory(store: Pick<Store, 'historySession' | 'historyHandoffs'>, sessionId: number, from: number | '交接',
  options: { timezone: string; archiveDir?: string; count?: number; maxChars?: number; entryChars?: number }): string {
  const session = store.historySession(sessionId);
  if (!session) throw new Error('history: session not found');
  if (from === '交接') {
    const handoffs = store.historyHandoffs('main').filter(h => h.sessionRow === sessionId);
    return redact([HISTORY_NOTICE, ...(handoffs.length ? handoffs.map(h => `## 会话 #${sessionId} 的交接摘要（${stamp(h.createdAt, options.timezone)}）\n${h.content}`)
      : [`会话 #${sessionId} 没有交接摘要。`])].join('\n\n'));
  }
  const entries = sessionEntries(session, options.archiveDir);
  if (!entries) throw new Error('history: transcript unavailable');
  const count = options.count ?? 10, maxChars = options.maxChars ?? 8000, entryChars = options.entryChars ?? 4000;
  const page: string[] = [];
  let used = 0, next: number | undefined;
  for (const entry of entries.filter(e => e.seq >= from)) {
    const block = `### 第 ${entry.seq} 条 · ${stamp(entry.at, options.timezone)} · ${entry.role}\n${clip(entry.text, entryChars)}`;
    if (page.length >= count || (page.length && used + block.length > maxChars)) { next = entry.seq; break; }
    page.push(block); used += block.length;
  }
  const tail = next === undefined ? `（会话 #${sessionId} 共 ${entries.length} 条，到头了）` : `下一页：heya history show ${sessionId} ${next}`;
  return redact([HISTORY_NOTICE, page.length ? page.join('\n\n') : `会话 #${sessionId} 从第 ${from} 条起没有内容（共 ${entries.length} 条）。`, tail].join('\n\n'));
}

// What a background task was asked and did lately: its first prompt, then the
// last entries of its latest session, newest last (: the main session checks
// a long turn's progress, and recalls what a task settled).
export function taskHistory(store: Pick<Store, 'agentTask' | 'historySessions'>, taskId: number,
  options: { timezone: string; count?: number; maxChars?: number; entryChars?: number; promptChars?: number }): string {
  const task = store.agentTask(taskId);
  if (!task) throw new Error('history: task not found');
  const sessions = store.historySessions(taskLogical(taskId));
  const count = options.count ?? 12, maxChars = options.maxChars ?? 8000, entryChars = options.entryChars ?? 1500, promptChars = options.promptChars ?? 1500;
  const listed = sessions.map(s => `#${s.id}（${stamp(s.createdAt, options.timezone)} 起${s.endedAt === null ? '' : `，${stamp(s.endedAt, options.timezone)} 结束`}）`);
  const parts = [HISTORY_NOTICE, `任务 #${task.id}「${flat(task.title)}」：${taskStatusText(task.status)}，开始于 ${stamp(task.createdAt, options.timezone)}，${
    sessions.length ? `会话 ${listed.join('、')}` : '还没有会话'}。`];
  const latest = sessions.at(-1);
  const entries = latest ? sessionEntries(latest, undefined) : undefined;
  const prompt = (sessions.length > 1 ? sessionEntries(sessions[0], undefined) : entries)?.find(e => e.role === '消息');
  if (prompt) parts.push(`## 任务说明（会话 #${sessions[0].id} 第 ${prompt.seq} 条）\n${clip(prompt.text, promptChars)}`);
  if (latest && !entries) parts.push(`会话 #${latest.id} 的记录读不到（可能已被 Claude Code 按保留期清理）。`);
  if (latest && entries) {
    const page: string[] = [];
    let used = 0;
    for (const entry of entries.slice(-count).reverse()) {
      const block = `### 第 ${entry.seq} 条 · ${stamp(entry.at, options.timezone)} · ${entry.role}\n${clip(entry.text, entryChars)}`;
      if (page.length && used + block.length > maxChars) break;
      page.unshift(block); used += block.length;
    }
    const first = entries.length - page.length + 1;
    parts.push(page.length ? `## 会话 #${latest.id} 最近 ${page.length} 条（共 ${entries.length} 条）\n\n${page.join('\n\n')}` : `会话 #${latest.id} 还没有记录。`);
    if (first > 1) parts.push(`往前翻：heya history show ${latest.id} ${Math.max(1, first - 10)}；搜：heya history search --task ${task.id} <关键词>`);
  }
  return redact(parts.join('\n\n'));
}

// What a tool call was about, in a line: the command, the file, the agent's errand.
const toolSummary = (name: string, input: Obj): string => {
  const field = ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern', 'skill', 'prompt']
    .map(key => input[key]).find((value): value is string => typeof value === 'string');
  const agent = name === 'Agent' || name === 'Task' ? [input.subagent_type, input.description].filter(v => typeof v === 'string').join('：') : '';
  return `${name}${agent || field ? `：${flat(agent || field!)}` : ''}`;
};
// Where a report's own words start, after heya's header (provenance.ts).

type TraceStep = { at: number; order: number; kind: string; text: string; tool?: string };
// One Claude transcript's steps: the model it ran on (and Opus's safeguards
// switching it), every tool call with whether it failed, and the replies.
// Tool results stay out (large, the likeliest to hold secrets); a subagent's own
// steps stay in its own file, only the call to it shows. A codex rollout has its
// replies and commands only, as `heya history` reads it.
function transcriptSteps(raw: string, session: number, chars: number): TraceStep[] {
  const steps: TraceStep[] = [], calls = new Map<string, TraceStep>();
  let model = '', effort = '';
  for (const line of raw.split('\n')) {
    let o: Obj;
    try { o = obj(JSON.parse(line)); } catch { continue; }
    const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    if (!Number.isFinite(at) || o.isSidechain === true) continue;
    const push = (kind: string, text: string, tool?: string) => {
      const step = { at, order: steps.length, kind, text: clip(flat(text), chars), ...(tool ? { tool } : {}) };
      if (step.text) steps.push(step);
      return step;
    };
    const message = obj(o.message);
    if (o.type === 'system' && o.subtype === 'model_refusal_fallback') push('模型', `安全机制把会话 #${session} 从 ${String(o.originalModel)} 换成了 ${String(o.fallbackModel)}`);
    else if (o.type === 'assistant' && Array.isArray(message.content)) {
      // A line without its effort keeps the one before.
      const id = typeof message.model === 'string' && message.model !== '<synthetic>' ? message.model : '';
      const tier = typeof o.effort === 'string' ? o.effort : id === model ? effort : '';
      if (id && (id !== model || tier !== effort)) { push('模型', `会话 #${session} 用 ${id}${tier ? ` · ${tier}` : ''}`); model = id; effort = tier; }
      for (const block of message.content.map(obj)) {
        if (block.type === 'text' && typeof block.text === 'string') push('回复', block.text);
        else if (block.type === 'tool_use' && typeof block.name === 'string') {
          const step = push('工具', toolSummary(block.name, obj(block.input)), typeof block.id === 'string' ? block.id : undefined);
          if (step.tool) calls.set(step.tool, step);
        }
      }
    } else if (o.type === 'user' && Array.isArray(message.content)) {
      for (const block of message.content.map(obj)) {
        const call = block.type === 'tool_result' && block.is_error === true && typeof block.tool_use_id === 'string' ? calls.get(block.tool_use_id) : undefined;
        if (call && !call.text.startsWith('（失败）')) call.text = `（失败）${call.text}`;
      }
    } else if (o.type === 'response_item') {
      for (const entry of entriesFromText(line)) push(entry.role === '命令' ? '工具' : entry.role, entry.text);
    }
  }
  return steps;
}

// Everything one task did, in one timeline (after AiSOC's ledger): what
// went in and when it was taken, its sessions and the model each ran on, every
// tool call with its approval, its replies and reports, and heya's word on them.
// Only what heya and the transcripts already keep; read when asked, nothing stored.
// The last `count` steps, newest last; each ≤ `chars`.
export function taskTrace(store: Pick<Store, 'agentTask' | 'historySessions' | 'taskTimelineRequests' | 'taskReplyEvents' | 'approvalsOf'>, taskId: number,
  options: { timezone: string; count?: number; chars?: number; maxChars?: number }): string {
  const task = store.agentTask(taskId);
  if (!task) throw new Error('history: task not found');
  const count = options.count ?? 150, chars = options.chars ?? 200, maxChars = options.maxChars ?? 16_000;
  const logical = taskLogical(taskId), steps: TraceStep[] = [];
  const add = (at: number, kind: string, text: string) => { steps.push({ at, order: -1, kind, text: clip(flat(text), chars) }); };
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: options.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  for (const request of store.taskTimelineRequests(taskId, 50, true)) {
    const source = requestProvenance(request);
    if (request.logical !== logical) { const head = REPORT_BODIES.find(h => request.content.includes(h)), body = head ? request.content.indexOf(head) : -1;
      add(request.createdAt, '回报', body < 0 ? request.content : request.content.slice(body + head!.length)); continue; }
    const from = source?.kind === 'owner' || request.originalText != null ? `${callName()}` : 'heya';
    const state = { queued: '还在排队', sending: '正在送', sent: '已送进会话', answered: '已答', uncertain: '结果不明', interrupted: '被打断', withdrawn: '撤回' }[request.status];
    add(request.createdAt, '收到', `${from}（${state}）：${request.originalText ?? request.content}`);
  }
  for (const event of store.taskReplyEvents(taskId)) {
    const tasks = Array.isArray(event.data?.tasks) ? event.data.tasks.filter((n: unknown): n is number => Number.isInteger(n)) : [];
    add(event.createdAt, 'heya', `${tasks.length > 1 ? `（一起回了 ${tasks.map((n: number) => `#${n}`).join('、')}）` : ''}${taskReplyPart(event.text, tasks, taskId)}`);
  }
  const approvals = new Map(store.approvalsOf(logical).map(a => [a.callId.split(':').at(-1) ?? '', a]));
  const verdict = (a: { status: string; decidedBy: string | null }) => ({ pending: '等批', approved: '已批准', used: '已批准', rejected: '被拒', expired: '过期没批' }[a.status] ?? a.status);
  let unreadable = 0;
  for (const session of store.historySessions(logical)) {
    add(session.createdAt, '会话', `会话 #${session.id} 开始`);
    if (session.endedAt !== null) add(session.endedAt, '会话', `会话 #${session.id} 结束`);
    if (session.native) { for (const entry of session.native) add(entry.at, entry.role === '命令' ? '工具' : entry.role, entry.text); continue; }
    const raw = isTranscriptPath(session.transcriptPath) ? readTranscript(session.transcriptPath) : undefined;
    if (raw === undefined) { if (session.transcriptPath !== null) unreadable++; continue; }
    for (const step of transcriptSteps(raw, session.id, chars)) {
      const approval = step.tool ? approvals.get(step.tool) : undefined;
      if (approval) { step.text += `（要审批：${verdict(approval)}）`; approvals.delete(step.tool!); }
      steps.push(step);
    }
  }
  for (const approval of approvals.values()) add(approval.createdAt, '审批', `${approval.tool}：${approval.preview}（${verdict(approval)}）`);
  // A turn's last reply is its report: shown once, as the report.
  const reported = new Set(steps.filter(step => step.kind === '回报').map(step => step.text));
  const shown = steps.filter(step => step.kind !== '回复' || !reported.has(step.text)).sort((a, b) => a.at - b.at || a.order - b.order);
  const lines: string[] = [];
  let used = 0;
  for (const step of shown.slice(-count).reverse()) {
    const text = `${time.format(step.at)} ${step.kind}  ${step.text}`;
    if (lines.length && used + text.length > maxChars) break;
    lines.unshift(text); used += text.length + 1;
  }
  const head = [HISTORY_NOTICE, `任务 #${task.id}「${flat(task.title)}」：${taskStatusText(task.status)}。共 ${shown.length} 步${
    lines.length < shown.length ? `，列出最后 ${lines.length} 步（heya history trace ${task.id} <步数> 看更多）` : ''}；工具结果不列，命令和文字里像密钥的都已遮住。`];
  if (unreadable) head.push(`有 ${unreadable} 个会话的记录读不到（可能已被 Claude Code 按保留期清理），只列了 heya 这边的记录。`);
  return redact([...head, '', ...lines].join('\n'));
}

export const FALLBACK_HEAD = '【系统拼的，不是摘要】上一会话没写成交接摘要，以下是系统从会话记录里原样摘出的最近内容，可能不完整，也不代表上一会话的判断。';
// Written when the handoff failed: the last messages sent in, the last reply and
// the open tasks, all verbatim and clipped; undefined when there is nothing.
// What the main session hears of open tasks: a locked one by number and state only.
export const maskLocked = <T extends Pick<AgentTask, 'id' | 'title'>>(tasks: T[], locked: ReadonlySet<number>): T[] =>
  tasks.map(task => locked.has(task.id) ? { ...task, title: '（锁定任务）' } : task);
export function fallbackHandoff(session: { id: number; transcriptPath: string | null; native?: HistoryEntry[] }, tasks: Pick<AgentTask, 'id' | 'title' | 'status'>[],
  timezone: string): string | undefined {
  const entries = session.native ?? historyEntries(session.transcriptPath) ?? [];
  const sent = entries.filter(e => e.role === '消息' && !e.text.startsWith('[heya 交接]')).slice(-8);
  const reply = entries.filter(e => e.role === '回复').at(-1);
  if (!sent.length && !reply && !tasks.length) return undefined;
  const parts = [FALLBACK_HEAD, `要细节就查原文：heya history search --session ${session.id} <关键词>。`];
  if (sent.length) parts.push(`最近送进会话的消息（含${callName()}的话和系统消息）：\n${sent.map(e => `- ${stamp(e.at, timezone)} ${clip(flat(e.text), 300)}`).join('\n')}`);
  if (reply) parts.push(`上一会话最后一条回复（节选）：\n${clip(reply.text, 1200)}`);
  if (tasks.length) parts.push(`还没关闭的后台任务：\n${tasks.map(t => `- #${t.id} ${clip(flat(t.title), 100)}（${t.status}）`).join('\n')}`);
  return parts.join('\n\n');
}
