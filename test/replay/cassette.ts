import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { secretSpans } from '../../src/security/secrets.ts';

// A cassette: one recorded heya flow at the agent-process boundary (docs/spec/operations.md
// 「录制回放」). heya's calls to hc (herdr-core's JSON-RPC) and what the agent sent
// back (hook runs, transcript lines), in order. Read-only once written: the hash
// covers everything but itself, and the size limits keep a database, a log or a
// whole directory out.
export const SCHEMA = 'heya.cassette.v1';
export const FILE_LIMIT = 512 * 1024;
export const FRAME_LIMIT = 64 * 1024;

// Calls that change the terminal are matched in order; reads answer from the
// latest recorded state, as often as heya asks.
export const QUERIES = new Set(['terminal.get', 'terminal.read', 'server.status']);

export type Reply = { result?: unknown; error?: unknown };
export type Frame =
  // `seen`: how many messages heya had sent the owner by then; the owner answers what they saw.
  | { t: 'owner'; id: string; content: string; seen?: number }
  | { t: 'approve'; decision: 'approve' | 'reject' }
  | ({ t: 'call'; method: string; params: Record<string, unknown> } & Reply)
  | ({ t: 'state'; method: string; params: Record<string, unknown> } & Reply)
  | { t: 'hook'; n: number; argv: string[]; payload: unknown }
  | { t: 'hook-end'; n: number; stdout: string; code: number }
  | { t: 'transcript'; file: string; append: string };
// The final state in heya.db, compared row by row.
export type Expect = Record<string, Record<string, unknown>[]>;
export type Cassette = {
  schema: typeof SCHEMA; name: string; kind: 'claude' | 'codex' | 'agy'; cli: string; recorded: string;
  // What the flow sets up: the agent part of config.json, and an optional task.
  agent: Record<string, unknown>; task?: { prompt: string };
  frames: Frame[]; expect: Expect; sha256: string;
};
const KEYS = ['schema', 'name', 'kind', 'cli', 'recorded', 'agent', 'task', 'frames', 'expect', 'sha256'];
const FRAME_KEYS: Record<Frame['t'], string[]> = {
  owner: ['id', 'content', 'seen'], approve: ['decision'], call: ['method', 'params', 'result', 'error'],
  state: ['method', 'params', 'result', 'error'], hook: ['n', 'argv', 'payload'], 'hook-end': ['n', 'stdout', 'code'],
  transcript: ['file', 'append'],
};

// Keys sorted, so the hash does not depend on how the file was written.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
export function digest(cassette: Omit<Cassette, 'sha256'> & { sha256?: string }): string {
  const { sha256: _, ...body } = cassette;
  return createHash('sha256').update(canonical(body)).digest('hex');
}

// What must never be in a cassette: an owner's home, a secret's shape.
export function leaks(text: string): string[] {
  const found: string[] = [];
  if (/\/Users\/|\/home\/[a-z]/.test(text)) found.push('home path');
  if (/\/(?:private\/)?var\/folders\//.test(text)) found.push('temp path');
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text.replaceAll('noreply@anthropic.com', ''))) found.push('email');
  for (const span of secretSpans(text)) found.push(`secret:${span.kind}`);
  return found;
}

export function validate(cassette: Cassette, size: number): void {
  const fail = (why: string) => { throw new Error(`cassette ${cassette.name ?? '?'}: ${why}`); };
  if (size > FILE_LIMIT) fail(`file over ${FILE_LIMIT} bytes`);
  if (cassette.schema !== SCHEMA) fail('unknown schema');
  for (const key of Object.keys(cassette)) if (!KEYS.includes(key)) fail(`unknown key ${key}`);
  if (!['claude', 'codex', 'agy'].includes(cassette.kind)) fail('unknown kind');
  if (!Array.isArray(cassette.frames) || !cassette.frames.length) fail('no frames');
  for (const [index, frame] of cassette.frames.entries()) {
    const keys = FRAME_KEYS[frame.t];
    if (!keys) fail(`frame ${index}: unknown type`);
    for (const key of Object.keys(frame)) if (key !== 't' && !keys.includes(key)) fail(`frame ${index}: unknown key ${key}`);
    if (Buffer.byteLength(JSON.stringify(frame)) > FRAME_LIMIT) fail(`frame ${index}: over ${FRAME_LIMIT} bytes`);
  }
  if (digest(cassette) !== cassette.sha256) fail('hash mismatch (edited by hand? record it again)');
  const found = leaks(JSON.stringify(cassette));
  if (found.length) fail(`holds ${[...new Set(found)].join(', ')}`);
}

export function loadCassette(path: string): Cassette {
  const size = statSync(path).size;
  if (size > FILE_LIMIT) throw new Error(`cassette ${path}: file over ${FILE_LIMIT} bytes`);
  const cassette = JSON.parse(readFileSync(path, 'utf8')) as Cassette;
  validate(cassette, size);
  return cassette;
}

// Machine-specific strings out, placeholders in; the same mapping normalizes
// what heya sends on replay, and its inverse fills in what the agent sent.
export type Places = [real: string, placeholder: string][];
const longestFirst = (places: Places) => [...places].filter(([real]) => real.length > 0).sort((a, b) => b[0].length - a[0].length);
// Claude names a project directory after its cwd, `/` and `.` as `-`.
export const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-');
function replaceAll(text: string, places: Places, from: 0 | 1): string {
  const to = from === 0 ? 1 : 0;
  for (const place of from === 0 ? longestFirst(places) : [...places].sort((a, b) => b[1].length - a[1].length)) {
    text = text.split(place[from]).join(place[to]);
  }
  return text;
}
function mapStrings(value: unknown, map: (text: string) => string): unknown {
  if (typeof value === 'string') return map(value);
  if (Array.isArray(value)) return value.map(item => mapStrings(item, map));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [map(key), mapStrings(item, map)]));
  }
  return value;
}
// Values heya makes afresh on every run: compared by shape only.
const VOLATILE: [RegExp, string][] = [
  [/\b[a-f0-9]{64}\b/g, '<HEX64>'],
  [/\b[a-f0-9]{32}\b/g, '<HEX32>'],
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<TIME>'],
  [/\b1[6-9]\d{11}\b/g, '<MS>'],
];
// `volatile` also masks run-to-run values: for what heya sends, which replay
// compares. What the agent sent keeps them, since heya reads them back.
export function scrub(value: unknown, places: Places, volatile = true): unknown {
  return mapStrings(value, text => {
    text = replaceAll(text, places, 0);
    if (volatile) for (const [pattern, mark] of VOLATILE) text = text.replace(pattern, mark);
    return text;
  });
}
export function scrubFrame(frame: Frame, places: Places): Frame {
  switch (frame.t) {
    case 'call': case 'state': {
      const { result, error, ...rest } = frame;
      return { ...rest, params: scrub(frame.params, places) as Record<string, unknown>,
        ...(result === undefined ? {} : { result: scrub(result, places, false) }), ...(error === undefined ? {} : { error: scrub(error, places, false) }) };
    }
    case 'hook-end': return { ...frame, stdout: scrub(frame.stdout, places) as string };
    // What the agent sent keeps its own values, but the delivery marker in it  is
    // heya's, fresh every run: named <HEX32> as in what heya typed, and filled in by the player.
    default: return mapStrings(scrub(frame, places, false), text => text.replace(/\[heya-delivery:v1:[0-9a-f]{32}\]/g, '[heya-delivery:v1:<HEX32>]')) as Frame;
  }
}
export function fill(value: unknown, places: Places): unknown {
  return mapStrings(value, text => replaceAll(text, places, 1));
}

// The first path at which two values differ, for a readable failure.
export function difference(want: unknown, got: unknown, path = '$'): string | undefined {
  if (Object.is(want, got)) return;
  if (typeof want !== typeof got || want === null || got === null || typeof want !== 'object') {
    // Long strings (a start command) are shown from where they part, not from their equal beginnings.
    let from = 0;
    if (typeof want === 'string' && typeof got === 'string') {
      while (from < want.length && want[from] === got[from]) from++;
      from = Math.max(0, from - 40);
    }
    const shown = (value: unknown) => JSON.stringify(typeof value === 'string' ? value.slice(from) : value)?.slice(0, 300);
    return `${path}${from ? ` (from ${from})` : ''}: want ${shown(want)}, got ${shown(got)}`;
  }
  if (Array.isArray(want) !== Array.isArray(got)) return `${path}: want ${Array.isArray(want) ? 'array' : 'object'}`;
  const keys = new Set([...Object.keys(want), ...Object.keys(got as object)]);
  for (const key of keys) {
    const found = difference((want as Record<string, unknown>)[key], (got as Record<string, unknown>)[key], `${path}.${key}`);
    if (found) return found;
  }
}
