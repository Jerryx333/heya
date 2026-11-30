import { posix } from 'node:path';
import { redactValue } from '../security/redact.ts';
import { slimClaude, slimCodex } from './archive.ts';
import { isSystemMessage } from '../agent/provenance.ts';

export type ReviewTurn = { at: number; prompt: string; commands: string[]; reply: string; failed: boolean };
export type ReviewSession = { tool: 'Claude Code' | 'Codex' | 'heya' | 'ChatGPT'; file: string; cwd: string | null; branch: string | null; title: string | null; turns: ReviewTurn[] };
export type ParseContext = { file: string; timezone: string; days: ReadonlySet<string>; agentHome?: string; archiveLine?: (day: string, line: string) => void };
export type ParsedDays = { archive: Map<string, string[]>; sessions: Map<string, ReviewSession> };
export interface LineParser { push(line: string): void; end(): ParsedDays }
export type ChatgptMessage = { role: string; text: string | null; content_type?: string | null; created: number | string | null; end_turn?: boolean | null; model?: string | null };
export type ChatgptConversation = { id: string; title: string | null; messages: ChatgptMessage[] };
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const str = (v: unknown): string | null => typeof v === 'string' ? v : null;
export function toMillis(value: unknown): number | undefined {
  const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : undefined;
}
const dateFormats = new Map<string, Intl.DateTimeFormat>();
export function localDate(ms: number, timezone: string): string {
  let format = dateFormats.get(timezone);
  if (!format) { format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }); dateFormats.set(timezone, format); }
  const parts = format.formatToParts(ms);
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function text(content: unknown, types: string[]): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(b => types.includes(String(obj(b).type))).map(b => str(obj(b).text) ?? '').join('\n') : '';
}
function prompt(content: unknown, types: string[]): string {
  let s = text(content, types);
  if (Array.isArray(content) && content.some(b => ['image', 'input_image'].includes(String(obj(b).type)))) s += '\n[附图]';
  s = s.replace(/<system-reminder>.*?<\/system-reminder>/gs, '').replace(/<pasted_content[^>]*>(.*?)<\/pasted_content[^>]*>/gs, (_, body: string) => `[粘贴内容 ${[...body].length} 字]`).trim();
  if (/^<(local-command-stdout|local-command-caveat|task-notification)>/.test(s)) return '';
  if (s.startsWith('<command-name>')) s = `[命令 ${s.match(/^<command-name>(.*?)<\/command-name>/s)?.[1] ?? ''}]`;
  return isSystemMessage(s) ? '' : s;
}
const keyCommand = /\b(git (commit|push|merge|tag|rebase|reset)|gh (pr|release|issue)|launchctl (bootstrap|bootout|kickstart)|aiw (write|review|draft|panel|goal|rate|note)|npm (test|run typecheck)|wrangler|heya launchd)\b/;
function command(turn: ReviewTurn, value: unknown) {
  const s = Array.isArray(value) ? value.filter(v => typeof v === 'string').join(' ') : str(value);
  const matched = s?.split(/\r?\n/).find(line => keyCommand.test(line));
  if (!matched) return;
  const first = [...matched].slice(0, 160).join('');
  if (!turn.commands.includes(first)) turn.commands.push(first);
}
function codeCommands(turn: ReviewTurn, input: string) {
  const literals = [...input.matchAll(/\bcmd\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/gs)];
  if (!literals.length) { command(turn, input); return; }
  for (const m of literals) {
    try { command(turn, m[1][0] === '"' ? JSON.parse(m[1]) : m[1].slice(1, -1).replace(/\\([\\'"`])/g, '$1').replace(/\\n/g, '\n').replace(/\\r/g, '\r')); } catch { /* malformed literal */ }
  }
}
function parser(ctx: ParseContext, codex: boolean): LineParser {
  const result: ParsedDays = { archive: new Map(), sessions: new Map() };
  let date: string | undefined, at: number | undefined, pending: { archived: string; o: Obj }[] = [], meta: Obj = {}, metaLine: string | undefined;
  let current: ReviewTurn | undefined, completedReply = false;
  const append = (day: string, line: string) => {
    if (!ctx.days.has(day)) return;
    if (ctx.archiveLine) {
      if (codex && metaLine && !result.archive.has(day)) ctx.archiveLine(day, metaLine);
      result.archive.set(day, []); ctx.archiveLine(day, line); return;
    }
    const lines = result.archive.get(day) ?? []; lines.push(line); result.archive.set(day, lines);
  };
  const start = (s: string, cwd: string | null, branch: string | null) => {
    current = undefined; completedReply = false;
    if (!s || !date || at === undefined || !ctx.days.has(date)
      || (cwd !== null && /^\/(?:tmp|private\/tmp|var\/folders|private\/var\/folders)(?:\/|$)/.test(cwd))) return;
    const session: ReviewSession = result.sessions.get(date) ?? {
      tool: (cwd && (cwd === ctx.agentHome || cwd.endsWith('/.heya/agent/home')) ? 'heya' : codex ? 'Codex' : 'Claude Code') as ReviewSession['tool'],
      file: posix.basename(ctx.file), cwd, branch, title: null, turns: [],
    };
    current = { at, prompt: s, commands: [], reply: '', failed: false };
    session.turns.push(current); result.sessions.set(date, session);
  };
  const consume = (o: Obj) => {
      if (codex) {
        const p = obj(o.payload);
        if (o.type === 'session_meta') { meta = p; return; }
        if (o.type === 'response_item' && p.type === 'message' && p.role === 'user') {
          const s = prompt(p.content, ['input_text']);
          start(/^(<environment_context>|# AGENTS.md|<user_instructions>|<permissions)/.test(s) ? '' : s, str(meta.cwd), str(obj(meta.git).branch));
        } else if (current && o.type === 'response_item') {
          if (p.type === 'message' && p.role === 'assistant' && !completedReply) { const s = text(p.content, ['output_text']); if (s.trim()) current.reply = s; }
          if (p.type === 'custom_tool_call' && p.name === 'exec' && typeof p.input === 'string') codeCommands(current, p.input);
          if (p.type === 'function_call') { try { const args = obj(JSON.parse(String(p.arguments))); command(current, args.cmd ?? args.command); } catch { /* malformed arguments */ } }
        } else if (current && o.type === 'event_msg') {
          if (p.type === 'task_complete' && typeof p.last_agent_message === 'string' && p.last_agent_message.trim()) { current.reply = p.last_agent_message; completedReply = true; }
          if (p.type === 'turn_aborted') current.failed = true;
        }
      } else {
        if (!/^projects\/[^/]+\/[^/]+\.jsonl$/.test(ctx.file)) return;
        const message = obj(o.message);
        if (o.type === 'user') {
          const raw = text(message.content, ['text']).trim();
          if (current && raw.startsWith('[Request interrupted by user')) { current.failed = true; return; }
          const human = obj(o.origin).kind === 'human' || (o.promptSource === 'sdk' && o.entrypoint !== 'sdk-ts' && String(o.cwd).includes('/.chrome-use/agent-panel/'));
          if (human && !o.isMeta) start(prompt(message.content, ['text']), str(o.cwd), str(o.gitBranch));
        } else if (o.type === 'assistant' && current) {
          const s = text(message.content, ['text']); if (s.trim()) current.reply = s;
          if (o.isApiErrorMessage) current.failed = true;
          if (Array.isArray(message.content)) for (const block of message.content) { const b = obj(block); if (b.type === 'tool_use' && b.name === 'Bash') command(current, obj(b.input).command); }
        }
      }
  };
  return {
    push(line) {
      let o: Obj;
      try { const parsed: unknown = JSON.parse(line); if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return; o = parsed as Obj; } catch { return; }
      const timestamp = toMillis(o.timestamp);
      if (timestamp !== undefined) {
        at = timestamp; date = localDate(timestamp, ctx.timezone);
        for (const held of pending) { append(date, held.archived); consume(held.o); }
        pending = [];
      }
      const slimmed = codex ? slimCodex(o) : slimClaude(o);
      if (slimmed) {
        const archived = JSON.stringify({ f: redactValue(ctx.file), o: slimmed });
        if (codex && o.type === 'session_meta') { metaLine ??= archived; if (date && ctx.days.has(date) && !result.archive.has(date)) { result.archive.set(date, []); if (ctx.archiveLine) ctx.archiveLine(date, metaLine); } }
        else if (date) append(date, archived); else pending.push({ archived, o: slimmed });
      }
      if (date || (codex && o.type === 'session_meta')) consume(o);
    },
    end() {
      if (codex) {
        if (metaLine && !ctx.archiveLine) for (const lines of result.archive.values()) lines.unshift(metaLine);
        if (meta.source !== 'cli' && meta.source !== 'vscode') result.sessions.clear();
      }
      return result;
    },
  };
}
export function claudeParser(ctx: ParseContext): LineParser { return parser(ctx, false); }
export function codexParser(ctx: ParseContext): LineParser { return parser(ctx, true); }
export function chatgptParse(conv: ChatgptConversation, ctx: { timezone: string; days: ReadonlySet<string> }): ParsedDays {
  const result: ParsedDays = { archive: new Map(), sessions: new Map() };
  let current: ReviewTurn | undefined, ended = false;
  for (const m of conv.messages) {
    const at = toMillis(m.created), day = at === undefined ? undefined : localDate(at, ctx.timezone);
    if (day && ctx.days.has(day)) { const lines = result.archive.get(day) ?? []; lines.push(JSON.stringify(redactValue({ c: conv.id, t: conv.title, o: m }))); result.archive.set(day, lines); }
    if (m.role === 'user') {
      current = undefined; ended = false;
      const s = prompt(m.text, ['text']);
      if (!s || !day || at === undefined || !ctx.days.has(day)) continue;
      current = { at, prompt: s, commands: [], reply: '', failed: false };
      const session: ReviewSession = result.sessions.get(day) ?? { tool: 'ChatGPT', file: conv.id, title: conv.title, cwd: null, branch: null, turns: [] };
      session.turns.push(current); result.sessions.set(day, session);
    } else if (current && m.role === 'assistant' && m.text?.trim()) {
      if (m.end_turn || !ended) current.reply = m.text;
      if (m.end_turn) ended = true;
    }
  }
  return result;
}
