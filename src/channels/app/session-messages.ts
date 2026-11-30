import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';
import { entriesFromText, imageBlocks } from '../../agent/history.ts';
import { redact } from '../../security/redact.ts';

// A session's conversation for the App (docs/design.md「会话详情改成对话」):
// the last entries of the transcript the owner-session hook recorded, read
// from the file's tail only, redacted, with tool output left out; the
// model's thinking where the transcript keeps its words.
// ref and images: the owner's pasted images, fetched one by one (image()).
export type SessionMessage = { seq: number; at: number | null; role: 'owner' | 'agent' | 'command' | 'note' | 'thinking'; text: string; ref?: string; images?: number };
export type SessionMessages = { messages: SessionMessage[] } | { messages: []; unavailable: 'no-transcript' | 'unreadable' };

// As much as heya reads of a transcript for context (docs/design.md): pasted
// screenshots sit in it as base64, and 1 MiB often held no owner message.
export const TAIL_BYTES = 4 * 1024 * 1024;
export const MAX_MESSAGES = 60;
export const MAX_TEXT = 8000;
export const MAX_IMAGES = 20;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const ROLES = { 消息: 'owner', 回复: 'agent', 命令: 'command', 思考: 'thinking' } as const;

// Only transcripts where Claude Code and codex keep them: the path comes from
// a file the hook wrote, and must not open anything else of the owner's.
export function transcriptAllowed(path: string, home: string): boolean {
  if (!isAbsolute(path) || !path.endsWith('.jsonl') || /[\0-\x1f]/.test(path) || normalize(path) !== path) return false;
  return [`${home}/.claude/projects/`, `${home}/.codex/sessions/`].some(root => path.startsWith(root));
}

// Claude Code writes some lines as the user's that the owner never typed: a
// background task finishing, the summary after compaction, a slash command's
// output. Those become a note; a slash command shows as the owner typed it.
const tag = (text: string, name: string): string | undefined =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
function ownerLine(text: string): Pick<SessionMessage, 'role' | 'text'> | undefined {
  if (text.startsWith('<task-notification>')) {
    const summary = tag(text, 'summary') ?? `Background task ${tag(text, 'status') ?? 'finished'}`;
    return { role: 'note', text: summary };
  }
  if (text.startsWith('This session is being continued from a previous conversation')) return { role: 'note', text: 'Context compacted' };
  if (text.startsWith('<local-command-stdout>')) {
    const output = tag(text, 'local-command-stdout');
    return output ? { role: 'note', text: output } : undefined;
  }
  if (text.startsWith('<local-command-caveat>') || text.startsWith('<local-command-stderr>')) return undefined;
  if (text.startsWith('<command-name>')) {
    const command = tag(text, 'command-name');
    return command ? { role: 'owner', text: [command, tag(text, 'command-args')].filter(Boolean).join(' ') } : undefined;
  }
  return { role: 'owner', text };
}

const clip = (text: string): string => { const c = [...text]; return c.length > MAX_TEXT ? `${c.slice(0, MAX_TEXT).join('')}…` : text; };

// The transcript's last TAIL_BYTES as whole lines, or why there are none.
function readTail(path: string, home: string, fresh?: (size: number, mtimeMs: number) => boolean):
  { text?: string; size: number; mtimeMs: number } | 'no-transcript' | 'unreadable' {
  if (!transcriptAllowed(path, home)) return 'no-transcript';
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return 'unreadable';
    if (fresh?.(stat.size, stat.mtimeMs)) return { size: stat.size, mtimeMs: stat.mtimeMs };
    const length = Math.min(stat.size, TAIL_BYTES), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, stat.size - length);
    let text = buffer.toString('utf8');
    // A tail starts mid-line: that first piece is not JSON.
    if (length < stat.size) text = text.slice(text.indexOf('\n') + 1);
    return { text, size: stat.size, mtimeMs: stat.mtimeMs };
  } catch { return 'unreadable'; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// A session's title: the first
// words the owner typed in it, from the transcript's head, one line, at most
// TITLE_CHARS. Slash commands, notes and what the App added (a quote, file
// lines) do not count. Found once per transcript: they never change.
export const TITLE_CHARS = 60;
const HEAD_BYTES = 256 * 1024;

// A handoff opener (跳过):
// a new session told to read a handoff file, check where things stand and go
// on. Those clauses say nothing about the task; the rest of the line, or the
// owner's next message past a bare「好」, does. A session with nothing else
// is named after the file, and that title is looked for again as it grows.
const CLAUSES = /(?<=[，,。；;！!？?])/u;
const FILE = /[^\s，,。；;]+\.(?:md|txt)\b/giu;
const READ_WORDS = /请|你|先|然后|再|一下|读|看|阅读|交接(?:文件|文档)?|handoff|继续(?:下一步)?|和|及|、|[，,。；;！!？?\s]/giu;
const FOLLOW_ON = [
  /^(?:先|然后|再)?核对(?:一下)?现状(?:（[^）]*）|\([^)]*\))?$/u,
  /^(?:然后|再)?按(?:照)?(?:「[^」]*」|任务)(?:第\s*\d+\s*步)?(?:继续|执行|做)?$/u,
  /^(?:然后|再)?继续(?:下一步)?$/u,
];
const ACK = /^(?:好|好的|可以|行|嗯|对|是|是的|继续|ok|okay|yes)[。.!！~～]*$/iu;
const isRead = (clause: string): boolean =>
  /交接|handoff/iu.test(clause) && clause.replace(FILE, '').replace(READ_WORDS, '') === '';
const handoffName = (clause: string): string => {
  const stem = (clause.match(FILE)?.[0] ?? '').split('/').pop()!.replace(/\.(?:md|txt)$/iu, '')
    .replace(/^\d{8}[-_](?:\d{6}[-_])?/u, '').replace(/^(?:handoff|交接)[-_]?/iu, '').replace(/[-_]?(?:断点)?(?:handoff|交接)$/iu, '');
  return stem ? `Handoff: ${stem}` : 'Handoff';
};
// The line without its handoff clauses, and the handoff's name if it had one.
function withoutHandoff(line: string): { rest: string; handoff?: string } {
  const clauses = line.split(CLAUSES), read = clauses.find(c => isRead(c.trim()));
  if (read === undefined) return { rest: line };
  const bare = (c: string) => c.trim().replace(/[，,。；;！!？?]+$/u, '').trim();
  const rest = clauses.filter(c => !isRead(c.trim()) && !FOLLOW_ON.some(re => re.test(bare(c)))).join('')
    .replace(/^[\s，,。；;！!？?]+/u, '').replace(/^(?:然后|再)\s*/u, '').trim();
  return { rest, handoff: handoffName(read) };
}
const bound = (text: string): string | undefined => {
  const chars = [...redact(text)];
  if (chars.length) return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS).join('')}…` : chars.join('');
};
// settled: the title will not change as the session goes on.
export function titleFrom(text: string): { title: string; settled: boolean } | undefined {
  let handoff: string | undefined;
  for (const entry of entriesFromText(text, { queued: true })) {
    if (entry.role !== '消息') continue;
    const line = ownerLine(entry.text);
    if (line?.role !== 'owner' || line.text.startsWith('/')) continue;
    const words = line.text.split('\n').map(part => part.trim())
      .filter(part => part && !part.startsWith('>') && !part.startsWith('附件：')).join(' ').replace(/\s+/gu, ' ');
    const cut = withoutHandoff(words);
    handoff ??= cut.handoff;
    if (handoff !== undefined && ACK.test(cut.rest)) continue;
    const title = bound(cut.rest);
    if (title) return { title, settled: true };
  }
  if (handoff !== undefined) return { title: handoff, settled: false };
}
export class SessionTitles {
  private cache = new Map<string, { size: number; title?: string; settled: boolean }>();
  read(path: string | undefined, home: string): string | undefined {
    if (path === undefined || !transcriptAllowed(path, home)) return;
    const cached = this.cache.get(path);
    if (cached?.settled) return cached.title;
    let fd: number | undefined;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      const stat = fstatSync(fd);
      if (!stat.isFile() || cached?.size === stat.size) return cached?.title;
      const length = Math.min(stat.size, HEAD_BYTES), buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, 0);
      let text = buffer.toString('utf8');
      // A head ends mid-line: that last piece is not JSON.
      if (length < stat.size) text = text.slice(0, text.lastIndexOf('\n') + 1);
      const found = titleFrom(text);
      this.cache.set(path, { size: stat.size, ...(found ? { title: found.title } : {}), settled: found?.settled === true });
      if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!);
      return found?.title;
    } catch { return; }
    finally { if (fd !== undefined) closeSync(fd); }
  }
}

// A conversation's entity tag: the hash of its JSON, quoted. The
// App sends it back in If-None-Match and gets a 304 while it holds.
export const messagesTag = (value: SessionMessages): string =>
  `"${createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22)}"`;
const unavailable = (why: 'no-transcript' | 'unreadable') => { const value: SessionMessages = { messages: [], unavailable: why }; return { value, etag: messagesTag(value) }; };

export class SessionMessageReader {
  private cache = new Map<string, { size: number; mtimeMs: number; value: SessionMessages; etag: string }>();
  read(path: string | undefined, home: string): { value: SessionMessages; etag: string } {
    if (path === undefined) return unavailable('no-transcript');
    const cached = this.cache.get(path);
    const tail = readTail(path, home, (size, mtimeMs) => cached?.size === size && cached.mtimeMs === mtimeMs);
    if (typeof tail === 'string') return unavailable(tail);
    if (tail.text === undefined) return cached!;
    const messages = entriesFromText(tail.text, { queued: true, images: true, thinking: true }).flatMap(entry => {
      const line = entry.role === '消息' ? ownerLine(entry.text) : { role: ROLES[entry.role], text: entry.text };
      if (!line) return [];
      const images = line.role === 'owner' && entry.ref && entry.images ? { ref: entry.ref, images: Math.min(entry.images, MAX_IMAGES) } : {};
      return [{ seq: entry.seq, at: entry.at, role: line.role, text: clip(redact(line.text)), ...images }];
    }).slice(-MAX_MESSAGES);
    const value = { messages }, entry = { size: tail.size, mtimeMs: tail.mtimeMs, value, etag: messagesTag(value) };
    this.cache.set(path, entry);
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    return entry;
  }
  // The n-th image the owner pasted into the line with this uuid, from the
  // same tail; only common picture types, at most MAX_IMAGE_BYTES.
  image(path: string | undefined, home: string, ref: string, n: number): { type: string; data: Buffer } | undefined {
    if (path === undefined || n < 0 || n >= MAX_IMAGES) return;
    const tail = readTail(path, home);
    if (typeof tail === 'string' || tail.text === undefined) return;
    const needle = `"uuid":"${ref}"`;
    for (const line of tail.text.split('\n')) {
      if (!line.includes(needle)) continue;
      let o: Record<string, any>;
      try { o = JSON.parse(line); } catch { continue; }
      if (o?.uuid !== ref || o.isSidechain === true) continue;
      const content = o.type === 'user' ? o.message?.content : o.type === 'attachment' && o.attachment?.type === 'queued_command' ? o.attachment.prompt : undefined;
      const block = imageBlocks(content)[n];
      if (!block || !IMAGE_TYPES.has(block.mediaType) || block.data.length > MAX_IMAGE_BYTES / 3 * 4 + 4) return;
      const data = Buffer.from(block.data, 'base64');
      return data.length > 0 && data.length <= MAX_IMAGE_BYTES ? { type: block.mediaType, data } : undefined;
    }
  }
}
