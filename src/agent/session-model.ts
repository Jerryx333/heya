import { agyActualModel, isAgyTranscript } from './runners/agy-transcript.ts';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { MODEL_NAME } from './tasks.ts';
import { isTranscriptPath } from './transcript.ts';

// The model and tier a session really runs on, read from its transcript:
// Claude Code writes them on every assistant message (`message.model`, `effort`),
// codex on every turn_context. A `model_refusal_fallback` notice means Opus's
// safeguards flagged the session and Claude Code put another model in, which a
// resumed session keeps. The task page showed only the seat, so  ran on
// Opus 4.8 at low and nobody saw it.
export type SessionModel = { model: string; effort: string | null; switched?: { from: string } };
const MAX_FILES = 64;
const READ_CHUNK = 4 * 1024 * 1024;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
// Claude Code's own `<synthetic>` messages (an API error) name no model.
const modelId = (value: unknown): value is string => typeof value === 'string' && MODEL_NAME.test(value);
const tier = (value: unknown): string | null => typeof value === 'string' && /^[a-z]{1,16}$/.test(value) ? value : null;
type FileState = { size: number; partial: string; seen: number; model?: string; effort: string | null; fallback?: { from: string; to: string } };
const files = new Map<string, FileState>();

function readLine(state: FileState, line: string): void {
  // Only lines that can say something are parsed.
  const fallback = line.includes('"model_refusal_fallback"');
  if (!fallback && !line.includes('"type":"turn_context"') && !line.includes('"type":"assistant"')) return;
  let entry: Obj;
  try { entry = obj(JSON.parse(line)); } catch { return; }
  if (fallback && entry.type === 'system' && entry.subtype === 'model_refusal_fallback' && modelId(entry.originalModel) && modelId(entry.fallbackModel)) {
    state.fallback = { from: entry.originalModel, to: entry.fallbackModel };
  } else if (entry.type === 'assistant' && entry.isSidechain !== true && modelId(obj(entry.message).model)) {
    state.model = obj(entry.message).model as string;
    state.effort = tier(entry.effort);
  } else if (entry.type === 'turn_context' && modelId(obj(entry.payload).model)) {
    state.model = obj(entry.payload).model as string;
    state.effort = tier(obj(entry.payload).effort);
  }
}

function readFrom(path: string, state: FileState): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return false;
    // Rewritten or truncated: read it again from the start.
    if (stat.size < state.size) Object.assign(state, { size: 0, partial: '', model: undefined, effort: null, fallback: undefined });
    while (state.size < stat.size) {
      const length = Math.min(stat.size - state.size, READ_CHUNK);
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, state.size);
      if (read <= 0) break;
      state.size += read;
      const lines = (state.partial + buffer.subarray(0, read).toString('utf8')).split('\n');
      state.partial = lines.pop() ?? '';
      for (const line of lines) readLine(state, line);
    }
    return true;
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// The latest message's model and tier; `switched` while that model is the one the
// safeguards put in. Each transcript is read once and then only what was appended
// since. Undefined before the first message.
export function sessionModel(path: unknown, now = Date.now()): SessionModel | undefined {
  if (isAgyTranscript(path)) { const model = agyActualModel(path); return model ? { ...model, effort: null } : undefined; }
  if (!isTranscriptPath(path)) return undefined;
  let state = files.get(path);
  if (!state) {
    state = { size: 0, partial: '', seen: now, effort: null };
    files.set(path, state);
    if (files.size > MAX_FILES) {
      const oldest = [...files].sort((a, b) => a[1].seen - b[1].seen)[0]!;
      files.delete(oldest[0]);
    }
  }
  state.seen = now;
  if (!readFrom(path, state)) { files.delete(path); return undefined; }
  if (!state.model) return undefined;
  return { model: state.model, effort: state.effort, ...(state.fallback?.to === state.model ? { switched: { from: state.fallback.from } } : {}) };
}
