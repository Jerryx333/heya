import { HANDOFF_PROMPT } from './owner-labels.ts';
export { HANDOFF_PROMPT } from './owner-labels.ts';

import { callName } from './personal.ts';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';

// A handoff is an agent request whose outlet is this marker: its Stop reply is
// stored in agent_handoffs and never sent to the owner.
export const HANDOFF_OUTLET = 'handoff';
export const handoffRequestId = (sessionRow: number): string => `handoff:${sessionRow}`;

// The whole lines in the last tailBytes of a transcript (a cut first line dropped), or
// undefined when it is not one: an absolute.jsonl regular file, not a link.
export function transcriptTail(path: unknown, tailBytes = 1024 * 1024): string[] | undefined {
  if (typeof path !== 'string' || !isAbsolute(path) || !path.endsWith('.jsonl')) return undefined;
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

// Context in use after the last turn: the input side of the last main-thread
// assistant message in a Claude transcript, or of the last `token_count` event
// in a codex rollout. Only the file's tail is read.
import { agyContextTokens, isAgyTranscript } from './runners/agy-transcript.ts';

export function contextUsage(path: unknown, tailBytes = 1024 * 1024): number | undefined {
  return isAgyTranscript(path) ? agyContextTokens(path) ?? undefined : contextUsageIn(transcriptTail(path, tailBytes));
}
// The same, from a tail already read (ingest shares one with a Codex Stop's limits).
export function contextUsageIn(lines: string[] | undefined): number | undefined {
  if (!lines) return undefined;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].includes('"usage"') && !lines[index].includes('"token_count"')) continue;
    let entry: unknown;
    try { entry = JSON.parse(lines[index]); } catch { continue; }
    if (entry === null || typeof entry !== 'object') continue;
    const event = entry as { type?: unknown; payload?: { type?: unknown; info?: { last_token_usage?: { input_tokens?: unknown } } | null } };
    if (event.type === 'event_msg' && event.payload?.type === 'token_count') {
      // input_tokens already includes the cached part.
      const used = event.payload.info?.last_token_usage?.input_tokens;
      if (typeof used === 'number' && Number.isFinite(used) && used > 0) return Math.round(used);
      continue;
    }
    const record = entry as { type?: unknown; isSidechain?: unknown; message?: { usage?: Record<string, unknown> } };
    if (record.type !== 'assistant' || record.isSidechain === true || !record.message?.usage) continue;
    const usage = record.message.usage;
    const count = (key: string) => typeof usage[key] === 'number' && Number.isFinite(usage[key]) ? usage[key] as number : 0;
    const total = count('input_tokens') + count('cache_creation_input_tokens') + count('cache_read_input_tokens');
    return total > 0 ? Math.round(total) : undefined;
  }
  return undefined;
}

export type RotateConfig = { contextRatio: number; windowTokens: number; idleHours: number };
export const DEFAULT_ROTATE: RotateConfig = { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 };

// Why the session should rotate before the next message, if it should.
export function rotationReason(session: { pendingAction: string | null; contextTokens: number | null; lastTurnAt: number | null },
  rotate: RotateConfig, now: number, dateOf: (ms: number) => string): 'new' | 'context' | 'idle' | undefined {
  if (session.pendingAction === 'new') return 'new';
  if (session.contextTokens !== null && session.contextTokens > rotate.contextRatio * rotate.windowTokens) return 'context';
  if (session.lastTurnAt !== null && now - session.lastTurnAt >= rotate.idleHours * 3_600_000
    && dateOf(session.lastTurnAt) !== dateOf(now)) return 'idle';
  return undefined;
}
