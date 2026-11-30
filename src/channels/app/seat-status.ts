import { localProcesses } from '../../platform/index.ts';
// What each seat is doing, for the App's home page (docs/app-api.md「座位状态」).
// heya's own sessions say which seats work as the main session or lead a task;
// aiw's state directory says which seats are dispatched to, paused or failing.
// Only aiw's files on this Mac are read, and only a state, a count, a short
// error label and times leave this module: never a prompt, a full path or an error text.
import { closeSync, fstatSync, openSync, readSync, readdirSync, readFileSync } from 'node:fs';
import { say } from '../../l10n/index.ts';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import type { SeatRoles, SeatTable } from '../../config/index.ts';
import { redact } from '../../security/redact.ts';
import { ownerSessionId, type OwnerSessionsOptions } from './owner-sessions.ts';
import { dispatchActivity, readProcessTable, staleDispatchPid, type DispatchActivity, type DispatchActivityInput, type ProcessRow } from './dispatch-activity.ts';
import type { AiwSeats } from '../../seats/aiw.ts';

export type SeatState = 'working' | 'idle' | 'error' | 'paused';
// disabled: the owner switched it off; switchable: aiw's local override lists it, so it can be switched.
// history: the last 60 minutes in 12 cells of 5, oldest first: 1 busy, h busy part of the time, x a run failed, 0 idle.
export type SeatStatus = { name: string; state: SeatState; history: string; working: number; error: string | null; errorAt: number | null; until: number | null; disabled: boolean; switchable: boolean };
export type DispatchOwner = { kind: 'main' } | { kind: 'task'; task: number } | { kind: 'session'; session: string };
// activity  says what a running dispatch is doing now; never a seat name, run_dir
// or session id. It is left out when the session record cannot be found.
export type Dispatch = { owner: DispatchOwner; seat: string; repo: string; ro: boolean; startedAt: number } &
  ({ state: 'running'; timeout: number; activity?: DispatchActivity } | { state: 'done' | 'error'; endedAt: number; error?: string });
// A session's dispatches that ended today (local date), counted as aiw's statusline does: every
// ledger row with an rc, failed when its kind is not ok.
export type DispatchToday = { owner: DispatchOwner; count: number; failed: number };
export type SeatStatusJson = { dispatches: Dispatch[]; dispatchToday: DispatchToday[]; seats: SeatStatus[]; dispatch: { off: boolean; until: number | null } };
export type SeatStatusInput = {
  seats: SeatTable; roles: SeatRoles; now: number;
  // The main session's seat while it runs a turn.
  mainBusy?: string;
  tasks: readonly { status: string; seat?: string | null }[];
  aiwState?: string;
  logicalBySessionId?: (session: string) => string | undefined;
  ownerSessions?: Pick<OwnerSessionsOptions, 'home' | 'host'>;
  // aiw's local override as read now; undefined when not configured or unreadable.
  aiwSeats?: AiwSeats;
  host?: string;
  alive?: (pid: number) => boolean;
  // Only the App route asks for the running dispatch's activity: reading the working seat's
  // session record is extra disk work, and handsoff.ts's use of seatStatus() does not need it.
  activity?: boolean;
  // Reads one dispatch's activity; tests inject a thrower to prove a failure is ignored.
  activityOf?: (input: DispatchActivityInput) => DispatchActivity | undefined;
  // The process table for activity; read once per status call, tests inject it.
  processes?: () => ProcessRow[];
};

const HOUR = 3_600_000, CELL = 300_000;
// Outcomes older than this no longer mark a seat as failing.
const ERROR_WINDOW = 86_400_000;
// The ledger's tail holds a day of dispatches many times over.
const LEDGER_TAIL = 256 * 1024;
// aiw's outcome kinds (seat-ledger.jsonl) that say nothing about the seat itself.
const NEUTRAL = new Set(['ok', 'interrupted', 'skipped_breaker', 'locked']);
// Said in the language Heya shows (src/l10n); read at each call, not once at load.
const label = (kind: string): string => {
  const words = say();
  return ({ timeout: words.seatErrorTimeout, quota: words.seatErrorQuota, auth: words.seatErrorAuth, unavailable: words.seatErrorUnavailable,
    transient: words.seatErrorTransient, not_installed: words.seatErrorNotInstalled, verify: words.seatErrorVerify, format: words.seatErrorFormat } as Record<string, string>)[kind] ?? words.seatErrorOther;
};
// An HTTP status the CLI printed, e.g. "HTTP 503", "status: 429", "(502 Bad Gateway)".
const HTTP = /(?:\bhttp\b|\bstatus\b|\bcode\b)[^0-9\n]{0,12}\b(429|5\d\d)\b|\b(429|5\d\d) (?:service|too many|internal|bad gateway|gateway)/i;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const seconds = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null;
function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
}
function readTail(path: string, bytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, length = Math.min(size, bytes), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    // A partial first line is dropped.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}
function pidAlive(pid: number): boolean {
  return localProcesses.alive(pid);
}
export function errorLabel(kind: string, tail: unknown): string {
  const code = typeof tail === 'string' ? HTTP.exec(tail) : null;
  return code ? code[1] ?? code[2]! : label(kind);
}

// The App route builds its status without a process table; tests replace this
// default reader so that they never run ps.
// ps takes about 0.1 s and blocks the daemon; the App polls every 15 s from each device, so one
// read serves 10 s of status calls. A new dispatch's session shows up one poll later at worst.
const PROCESS_TTL = 10_000;
let processCache: { at: number; rows: ProcessRow[] } | undefined;
function cachedProcessTable(fresh = false): ProcessRow[] {
  const at = Date.now();
  if (fresh || !processCache || at - processCache.at >= PROCESS_TTL || at < processCache.at) processCache = { at, rows: readProcessTable() };
  return processCache.rows;
}
let defaultProcesses: () => ProcessRow[] = cachedProcessTable;
export function setProcessTableForTest(read: (() => ProcessRow[]) | undefined): void {
  defaultProcesses = read ?? cachedProcessTable;
}

type Aiw = { off: boolean; offUntil: number | null; breaker: Map<string, number | null>; inflight: Map<string, number>;
  dispatches: Dispatch[];
  today: Map<string, DispatchToday>;
  last: Map<string, { kind: string; at: number; label: string }>; runs: Map<string, { from: number; to: number; failed: boolean }[]> };
function readAiw(dir: string, now: number, host: string, alive: (pid: number) => boolean, input: SeatStatusInput): Aiw {
  const aiw: Aiw = { off: false, offUntil: null, breaker: new Map(), inflight: new Map(), dispatches: [], today: new Map(), last: new Map(), runs: new Map() };
  const owners = new Map<string, DispatchOwner | undefined>();
  let directories: Set<string> | undefined;
  const ownerOf = (session: unknown): DispatchOwner | undefined => {
    if (typeof session !== 'string' || !session) return;
    if (owners.has(session)) return owners.get(session);
    const logical = input.logicalBySessionId?.(session), task = /^task:([1-9]\d*)$/.exec(logical ?? '');
    let owner: DispatchOwner | undefined = logical === 'main' ? { kind: 'main' }
      : task && Number.isSafeInteger(Number(task[1])) ? { kind: 'task', task: Number(task[1]) } : undefined;
    if (!logical) {
      if (!directories) {
        try { directories = new Set(readdirSync(join(input.ownerSessions?.home ?? homedir(), '.heya', 'owner-sessions'),
          { withFileTypes: true }).filter(dir => dir.isDirectory()).map(dir => dir.name)); } catch { directories = new Set(); }
      }
      if (directories.has(session)) owner = { kind: 'session',
        session: ownerSessionId(input.ownerSessions?.host ?? hostname().replace(/\.local$/, ''), session) };
    }
    owners.set(session, owner);
    return owner;
  };
  const base = (row: Record<string, unknown>, seat: string, startedAt: number) => {
    const owner = ownerOf(row.session);
    const path = typeof row.workdir === 'string' && row.workdir ? row.workdir : typeof row.repo === 'string' ? row.repo : '';
    return owner ? { owner, seat: redact(seat), repo: redact(basename(redact(path))), ro: row.ro === true, startedAt } : undefined;
  };
  // dispatch.py's is_off: anything unreadable, invalid or expired means on.
  const dispatch = object(readJson(join(dir, 'dispatch.json')));
  if (dispatch?.off === true && (dispatch.until === null || (seconds(dispatch.until) ?? 0) > now)) {
    aiw.off = true; aiw.offUntil = dispatch.until === null ? null : seconds(dispatch.until);
  }
  for (const [name, entry] of Object.entries(object(readJson(join(dir, 'breaker.json'))) ?? {})) {
    const until = seconds(object(entry)?.until);
    if (until === null || until > now) aiw.breaker.set(name, until);
  }
  // aiw writes the ledger row a moment before it removes the inflight file;
  // an inflight run whose run_dir is already in the ledger has ended.
  const running: { runDir: unknown; item: Dispatch }[] = [], ended = new Set<unknown>();
  // One process-table read serves every running dispatch in this status call. A
  // failed read is an empty table: stale rows are then not judged (and stay listed).
  let table: ProcessRow[] | undefined;
  const processes = (): ProcessRow[] => {
    if (!table) { try { table = (input.processes ?? defaultProcesses)(); } catch { table = []; } }
    return table ?? [];
  };
  // The shared table is up to 10 s old: a dispatch started since is not in it. Its pid is alive
  // (checked above), so read once more before calling the row stale.
  let refreshed = false;
  const processesWith = (pid: number): ProcessRow[] => {
    const rows = processes();
    // An empty table is a failed ps: nothing is judged stale then, and it is not retried per request.
    if (refreshed || !rows.length || input.processes || defaultProcesses !== cachedProcessTable || rows.some(row => row.pid === pid)) return rows;
    refreshed = true;
    try { table = cachedProcessTable(true); } catch { table = []; }
    return table;
  };
  let files: string[] = [];
  try { files = readdirSync(join(dir, 'inflight')).filter(name => name.endsWith('.json')); } catch { /* None yet. */ }
  for (const file of files) {
    const row = object(readJson(join(dir, 'inflight', file)));
    const seat = typeof row?.actual === 'string' ? row.actual : row?.seat;
    if (typeof seat !== 'string' || (typeof row!.host === 'string' && row!.host !== host)
      || !Number.isSafeInteger(row!.pid) || Number(row!.pid) <= 0 || !alive(Number(row!.pid))) continue;
    // In activity mode a non-empty process table also proves the pid is still an
    // aiw worker; a stale registration or a reused pid is not a running dispatch.
    if (input.activity && staleDispatchPid(processesWith(Number(row!.pid)), Number(row!.pid))) continue;
    aiw.inflight.set(seat, (aiw.inflight.get(seat) ?? 0) + 1);
    // aiw writes started as an ISO time (ai_worker.py now()); older rows and tests carry seconds.
    const iso = typeof row!.started === 'string' ? Date.parse(row!.started) : NaN;
    const startedAt = Number.isFinite(iso) && iso > 0 ? iso : seconds(row!.started), timeout = row!.timeout;
    if (row!.host === host && startedAt !== null && typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
      const item = base(row!, seat, startedAt);
      if (item) {
        // A forward runs on another Mac; this Mac has no session record of what it does.
        const forwarded = row!.executor === 'forward' || typeof row!.forward_host === 'string';
        let activity: DispatchActivity | undefined;
        if (!forwarded && input.activity) {
          // Reading a transcript is extra disk work and must never fail the status.
          try {
            activity = (input.activityOf ?? dispatchActivity)({
              started: startedAt, pid: Number(row!.pid), workdir: typeof row!.workdir === 'string' ? row!.workdir : undefined,
              runDir: typeof row!.run_dir === 'string' ? row!.run_dir : undefined, seat, actual: seat,
              claudeSession: typeof row!.claude_session === 'string' ? row!.claude_session : undefined,
              claudeConfigDir: typeof row!.claude_config_dir === 'string' ? row!.claude_config_dir : undefined,
              home: input.ownerSessions?.home, aiwState: dir, now, processes });
          } catch { activity = undefined; }
        }
        running.push({ runDir: row!.run_dir, item: { ...item, state: 'running', timeout, ...(activity ? { activity } : {}) } });
      }
    }
  }
  for (const line of readTail(join(dir, 'seat-ledger.jsonl'), LEDGER_TAIL).split('\n')) {
    let row: Record<string, unknown> | undefined;
    try { row = object(JSON.parse(line)); } catch { continue; }
    const seat = typeof row?.actual === 'string' ? row.actual : row?.seat, kind = row?.kind;
    const at = typeof row?.ts === 'string' ? Date.parse(row.ts) : NaN;
    if (typeof seat !== 'string' || typeof kind !== 'string' || !Number.isFinite(at) || kind === 'skipped_breaker') continue;
    if (row!.host === host && at <= now && now - at < 6 * 3_600_000
      && !['interrupted', 'skipped_breaker', 'locked'].includes(kind)
      && typeof row!.secs === 'number' && Number.isFinite(row!.secs) && row!.secs >= 0) {
      const item = base(row!, seat, at - Math.round(row!.secs * 1000));
      if (item) aiw.dispatches.push({ ...item, state: kind === 'ok' ? 'done' : 'error', endedAt: at,
        ...(kind === 'ok' ? {} : { error: errorLabel(kind, row!.err_tail) }) });
    }
    if (typeof row!.run_dir === 'string') ended.add(row!.run_dir);
    if (row!.host === host && row!.rc !== undefined && row!.rc !== null && new Date(at).toDateString() === new Date(now).toDateString()) {
      const owner = ownerOf(row!.session);
      if (owner) {
        const key = JSON.stringify(owner), day = aiw.today.get(key) ?? { owner, count: 0, failed: 0 };
        day.count++;
        if (kind !== 'ok') day.failed++;
        aiw.today.set(key, day);
      }
    }
    // Like the inflight count: another Mac's run says nothing about this Mac's seat; host-less legacy rows still count.
    if (typeof row!.host === 'string' && row!.host !== host) continue;
    const previous = aiw.last.get(seat);
    if (!previous || at >= previous.at) aiw.last.set(seat, { kind, at, label: errorLabel(kind, row!.err_tail) });
    const secs = typeof row!.secs === 'number' && Number.isFinite(row!.secs) && row!.secs >= 0 ? row!.secs : 0;
    if (at > now - HOUR) aiw.runs.set(seat, [...aiw.runs.get(seat) ?? [], { from: at - secs * 1000, to: at, failed: !NEUTRAL.has(kind) }]);
  }
  for (const { runDir, item } of running) if (typeof runDir !== 'string' || !ended.has(runDir)) aiw.dispatches.push(item);
  const counts = new Map<string, number>();
  aiw.dispatches = aiw.dispatches.sort((a, b) =>
    (b.state === 'running' ? b.startedAt : b.endedAt) - (a.state === 'running' ? a.startedAt : a.endedAt)).filter(item => {
    if (item.state === 'running') return true;
    const key = JSON.stringify(item.owner), count = counts.get(key) ?? 0;
    counts.set(key, count + 1);
    return count < 5;
  });
  return aiw;
}

export function seatStatus(input: SeatStatusInput): SeatStatusJson {
  const aiw = input.aiwState ? readAiw(input.aiwState, input.now, input.host ?? hostname(), input.alive ?? pidAlive, input) : undefined;
  const dispatched = new Set([...input.roles.write, ...input.roles.review, ...input.roles.draft]);
  const seats = Object.entries(input.seats).map(([name, seat]): SeatStatus => {
    const working = (input.mainBusy === name ? 1 : 0) + input.tasks.filter(task => task.status === 'running' && task.seat === name).length
      + (aiw?.inflight.get(name) ?? 0);
    const last = aiw?.last.get(name);
    const failed = last && !NEUTRAL.has(last.kind) && input.now - last.at < ERROR_WINDOW ? last : undefined;
    const breaker = aiw?.breaker.has(name), paused = breaker || (aiw?.off && (seat.adapter === 'aiw' || dispatched.has(name)));
    const until = breaker ? aiw!.breaker.get(name)! : paused ? aiw!.offUntil : null;
    const history = seatHistory(aiw?.runs.get(name) ?? [], working > 0, input.now);
    return { name, history, state: working > 0 ? 'working' : paused ? 'paused' : failed ? 'error' : 'idle', working,
      error: failed?.label ?? null, errorAt: failed?.at ?? null, until,
      disabled: input.aiwSeats?.disabled.has(name) ?? false, switchable: input.aiwSeats?.listed.has(name) ?? false };
  });
  return { seats, dispatches: aiw?.dispatches ?? [], dispatchToday: [...aiw?.today.values() ?? []], dispatch: { off: aiw?.off ?? false, until: aiw?.offUntil ?? null } };
}

function seatHistory(runs: readonly { from: number; to: number; failed: boolean }[], busyNow: boolean, now: number): string {
  let cells = '';
  for (let i = 0; i < 12; i++) {
    const start = now - HOUR + i * CELL, end = start + CELL;
    let busy = 0, failed = false;
    for (const run of runs) {
      busy += Math.max(0, Math.min(end, run.to) - Math.max(start, run.from));
      if (run.failed && run.to > start && run.to <= end) failed = true;
    }
    if (i === 11 && busyNow) busy = CELL;
    cells += failed ? 'x' : busy >= CELL * 0.6 ? '1' : busy > 0 ? 'h' : '0';
  }
  return cells;
}
