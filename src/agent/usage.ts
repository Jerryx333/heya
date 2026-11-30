import { agyActualModel, agyContextTokens, agyUsage, isAgyTranscript } from './runners/agy-transcript.ts';
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isTranscriptPath } from './transcript.ts';

// What a task spent (老板在  定的「按单统计花费」): tokens and
// time, read from what the agents themselves wrote down. Nothing here estimates:
// a part that cannot be read stays unknown. Only counts, model names and seat
// names leave this module, never a line of a transcript.
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
// One model's share of a session: tokens, and the time its turns took.
export type ModelUsage = Tokens & { model: string | null; activeMs: number };
// One aiw run a task's session dispatched: from aiw's ledger.
// byDefault: the ledger said `default` (the seat's configured model, a run forwarded to the other Mac), not nothing.
export type LedgerRun = { runDir: string; seat: string; model: string | null; byDefault?: true; at: number; secs: number; tokens: Tokens | null };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const count = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/;
const modelOf = (v: unknown): string | null => typeof v === 'string' && MODEL.test(v) && v !== 'default' ? v : null;
const at = (v: unknown): number | null => { const ms = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(ms) ? ms : null; };
const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
export const tokenSum = (t: Tokens): number => t.input + t.output + t.cacheRead + t.cacheWrite;
const add = (a: Tokens, b: Tokens, sign = 1): void => {
  a.input += sign * b.input; a.output += sign * b.output; a.cacheRead += sign * b.cacheRead; a.cacheWrite += sign * b.cacheWrite;
};

// Codex counts cached input inside input_tokens (aiw's ledger copies its numbers);
// the cache parts are taken out so the four parts add up to the whole.
export function codexTokens(usage: unknown): Tokens | null {
  const u = obj(usage);
  const total = u.input_tokens ?? u.input, cached = u.cached_input_tokens ?? u.cached, write = u.cache_write_input_tokens ?? u.cache_write;
  if (typeof total !== 'number' || typeof (u.output_tokens ?? u.output) !== 'number') return null;
  const cacheRead = count(cached), cacheWrite = count(write);
  return { input: Math.max(0, count(total) - cacheRead - cacheWrite), output: count(u.output_tokens ?? u.output), cacheRead, cacheWrite };
}

type FileState = {
  // ino: the file read so far, so one put in its place is read from the start.
  size: number; ino: number; partial: string; seen: number;
  byModel: Map<string, ModelUsage>;
  // Claude writes a message once per content block, each with the same usage: one count per message.
  messages: Map<string, { model: string; tokens: Tokens }>;
  model: string | null;
  // Codex: its cumulative total so far, and the turn under way.
  total: Tokens | null; turnStart: number | null; lastAt: number | null;
  // The input side of the main thread's latest call, and when it came.
  context: SessionContext | null;
};
// What the session holds now: the input side of its latest call to the model —
// Claude's input + cache read + cache write, codex's last_token_usage.input_tokens
// (cached included) — the number rotation reads at a turn's end, here at every step.
export type SessionContext = { tokens: number; at: number | null };
const MAX_FILES = 256;
const READ_CHUNK = 4 * 1024 * 1024;
const files = new Map<string, FileState>();
const fresh = (now: number): FileState => ({ size: 0, ino: 0, partial: '', seen: now, byModel: new Map(), messages: new Map(), model: null,
  total: null, turnStart: null, lastAt: null, context: null });
const share = (state: FileState, model: string | null): ModelUsage => {
  const key = model ?? '';
  let found = state.byModel.get(key);
  if (!found) state.byModel.set(key, found = { model, ...zero(), activeMs: 0 });
  return found;
};

function readLine(state: FileState, line: string): void {
  const usage = line.includes('"usage"'), duration = line.includes('"turn_duration"');
  const codex = line.includes('"token_count"') || line.includes('"turn_context"') || line.includes('"task_started"')
    || line.includes('"task_complete"') || line.includes('"turn_aborted"');
  if (!usage && !duration && !codex) return;
  let entry: Obj;
  try { entry = obj(JSON.parse(line)); } catch { return; }
  const payload = obj(entry.payload), time = at(entry.timestamp);
  if (time !== null && entry.type !== 'assistant') state.lastAt = time;
  if (entry.type === 'assistant') {
    const message = obj(entry.message), u = obj(message.usage), model = modelOf(message.model);
    if (!message.usage || !model) return;
    const tokens = { input: count(u.input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens), cacheWrite: count(u.cache_creation_input_tokens) };
    const key = `${typeof message.id === 'string' ? message.id : entry.uuid}\u0000${typeof entry.requestId === 'string' ? entry.requestId : ''}`;
    const before = state.messages.get(key);
    if (before) add(share(state, before.model), before.tokens, -1);
    state.messages.set(key, { model, tokens });
    add(share(state, model), tokens);
    if (entry.isSidechain !== true) {
      state.model = model;
      const input = tokens.input + tokens.cacheRead + tokens.cacheWrite;
      if (input > 0) state.context = { tokens: input, at: time };
    }
  } else if (entry.type === 'system' && entry.subtype === 'turn_duration') {
    share(state, state.model).activeMs += count(entry.durationMs);
  } else if (entry.type === 'turn_context') {
    state.model = modelOf(payload.model) ?? state.model;
  } else if (entry.type === 'event_msg' && payload.type === 'token_count') {
    const last = count(obj(obj(payload.info).last_token_usage).input_tokens);
    if (last > 0) state.context = { tokens: last, at: time };
    const total = codexTokens(obj(payload.info).total_token_usage);
    if (!total) return;
    // A total smaller than the last one began again from nothing.
    const delta = { ...total };
    if (state.total && tokenSum(total) >= tokenSum(state.total)) add(delta, state.total, -1);
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) delta[key] = Math.max(0, delta[key]);
    add(share(state, state.model), delta);
    state.total = total;
  } else if (entry.type === 'event_msg' && payload.type === 'task_started') {
    state.turnStart = time;
  } else if (entry.type === 'event_msg' && (payload.type === 'task_complete' || payload.type === 'turn_aborted')) {
    if (state.turnStart !== null && time !== null && time >= state.turnStart) share(state, state.model).activeMs += time - state.turnStart;
    state.turnStart = null;
  }
}

// Reads what was appended since the last read; false when the file cannot be read.
function readFile(path: string, now: number): FileState | undefined {
  let state = files.get(path);
  if (!state) {
    files.set(path, state = fresh(now));
    if (files.size > MAX_FILES) files.delete([...files].sort((a, b) => a[1].seen - b[1].seen)[0]![0]);
  }
  state.seen = now;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a file');
    // Truncated, or another file put in its place: read it again from the start.
    if (stat.size < state.size || (state.ino !== 0 && stat.ino !== state.ino)) { state = fresh(now); files.set(path, state); }
    state.ino = stat.ino;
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
    return state;
  } catch { files.delete(path); return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Claude Code keeps each subagent's transcript beside the session's own:
// <dir>/<session>/subagents/agent-*.jsonl. Their tokens are the task's too.
function subagentFiles(path: string): string[] {
  const dir = join(dirname(path), basename(path, '.jsonl'), 'subagents');
  try { return readdirSync(dir).filter(name => name.endsWith('.jsonl')).sort().map(name => join(dir, name)); } catch { return []; }
}

// One session's usage by model, from its transcript and its subagents'; undefined
// when the transcript cannot be read. A codex turn still open counts up to its last line.
export function sessionUsage(path: unknown, now = Date.now()): ModelUsage[] | undefined {
  if (!isTranscriptPath(path)) return undefined;
  if (isAgyTranscript(path)) return [{ ...agyUsage(path), model: agyActualModel(path)?.model ?? null, activeMs: 0 }];
  const main = readFile(path, now);
  if (!main) return undefined;
  const merged = new Map<string, ModelUsage>();
  const take = (state: FileState, time: boolean) => {
    for (const [key, item] of state.byModel) {
      const into = merged.get(key) ?? { model: item.model, ...zero(), activeMs: 0 };
      add(into, item);
      if (time) into.activeMs += item.activeMs;
      merged.set(key, into);
    }
  };
  take(main, true);
  if (main.turnStart !== null && main.lastAt !== null && main.lastAt > main.turnStart) {
    const key = main.model ?? '', into = merged.get(key) ?? { model: main.model, ...zero(), activeMs: 0 };
    into.activeMs += main.lastAt - main.turnStart;
    merged.set(key, into);
  }
  for (const file of subagentFiles(path)) {
    const state = readFile(file, now);
    if (state) take(state, false);
  }
  return [...merged.values()].filter(item => tokenSum(item) > 0 || item.activeMs > 0)
    .sort((a, b) => tokenSum(b) - tokenSum(a));
}

// What the session holds as of its latest call (subagents' calls are not its own);
// undefined when the transcript cannot be read or has no call yet.
export function sessionContext(path: unknown, now = Date.now()): SessionContext | undefined {
  if (!isTranscriptPath(path)) return undefined;
  if (isAgyTranscript(path)) { const tokens = agyContextTokens(path); return tokens === null ? undefined : { tokens, at: null }; }
  const context = readFile(path, now)?.context;
  return context ? { ...context } : undefined;
}

// The session ids a transcript path names: Claude's `<id>.jsonl`, codex's `rollout-…-<id>.jsonl`.
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
export const transcriptSessionId = (path: unknown): string | undefined =>
  typeof path === 'string' ? UUID.exec(path)?.[1]?.toLowerCase() : undefined;

// aiw's ledger (state/seat-ledger.jsonl), read once and then only what was
// appended, indexed by the session that dispatched each run. Runs aiw skipped
// (breaker, lock) did no work and are left out.
type Ledger = { size: number; partial: string; bySession: Map<string, LedgerRun[]> };
const ledgers = new Map<string, Ledger>();
const SKIPPED = new Set(['skipped_breaker', 'locked']);

// 今天总览的新读法：由调用者提供独立、有界的增量缓存，不改 ledgerRuns 的合同和缓存。
export type TodayLedgerRow = { run_dir: string; seat: string; session: string; declared?: string; kind: string; at: number; secs: number };
export function todayLedgerRow(value: unknown): TodayLedgerRow | undefined {
  const row = obj(value), seat = typeof row.actual === 'string' ? row.actual : row.seat, time = at(row.ts);
  if (SKIPPED.has(String(row.kind))) return;
  if (typeof row.session !== 'string' || !row.session || typeof seat !== 'string' || !seat || time === null
    || typeof row.run_dir !== 'string' || !row.run_dir || typeof row.secs !== 'number' || !Number.isSafeInteger(Math.round(row.secs * 1000)) || row.secs < 0) return;
  return { run_dir: row.run_dir, seat, session: row.session.toLowerCase(), kind: typeof row.kind === 'string' ? row.kind : 'unknown',
    ...(typeof row.declared === 'string' ? { declared: row.declared } : {}), at: time, secs: row.secs };
}

function ledgerLine(ledger: Ledger, line: string): void {
  let row: Obj;
  try { row = obj(JSON.parse(line)); } catch { return; }
  const seat = typeof row.actual === 'string' ? row.actual : row.seat, time = at(row.ts);
  if (typeof row.session !== 'string' || !row.session || typeof seat !== 'string' || !seat || time === null
    || typeof row.run_dir !== 'string' || !row.run_dir || SKIPPED.has(String(row.kind))) return;
  if (typeof row.secs !== 'number' || !Number.isFinite(row.secs) || row.secs < 0) return;
  // Only a count read from the run's own rollout is broken down; stderr's one number is not.
  const tokens = obj(row.tokens).source === 'rollout' ? codexTokens(row.tokens) : null;
  const run: LedgerRun = { runDir: row.run_dir, seat, model: modelOf(row.model), ...(row.model === 'default' ? { byDefault: true as const } : {}),
    at: time, secs: row.secs, tokens };
  const key = row.session.toLowerCase(), list = ledger.bySession.get(key) ?? [];
  list.push(run);
  ledger.bySession.set(key, list);
}

export function ledgerRuns(stateDir: string, sessions: ReadonlySet<string>): LedgerRun[] {
  const path = join(stateDir, 'seat-ledger.jsonl');
  let ledger = ledgers.get(path);
  if (!ledger) ledgers.set(path, ledger = { size: 0, partial: '', bySession: new Map() });
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (stat.size < ledger.size) { ledger = { size: 0, partial: '', bySession: new Map() }; ledgers.set(path, ledger); }
    while (ledger.size < stat.size) {
      const length = Math.min(stat.size - ledger.size, READ_CHUNK);
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, ledger.size);
      if (read <= 0) break;
      ledger.size += read;
      const lines = (ledger.partial + buffer.subarray(0, read).toString('utf8')).split('\n');
      ledger.partial = lines.pop() ?? '';
      for (const line of lines) ledgerLine(ledger, line);
    }
  } catch { /* No ledger: no runs to add. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return [...sessions].flatMap(session => ledger.bySession.get(session.toLowerCase()) ?? []);
}

// For tests: forget what was read.
export function resetUsageCache(): void { files.clear(); ledgers.clear(); }
