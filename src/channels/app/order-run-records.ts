import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, globSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { historyEntries } from '../../agent/history.ts';
import { redact } from '../../security/redact.ts';
import type { OrderRun } from '../../store/task-order-runs.ts';
import { claudeDispatchPath, claudeSessionFromDescendants, dispatchDescendants, readProcessTable, staleDispatchPid } from './dispatch-activity.ts';

type Obj = Record<string, unknown>;
type TimelineEntry = { at: number | null; kind: 'message' | 'reply' | 'command' | 'summary'; text: string };
const text = (value: string, cap = 4000): string => redact(value).trim().slice(0, cap);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function read(path: string, limit = 256 * 1024): { value: string; modified: number } | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile()) return;
    const buffer = Buffer.alloc(Math.min(info.size, limit));
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    return { value: buffer.subarray(0, bytes).toString('utf8'), modified: Math.round(info.mtimeMs) };
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function json(file: ReturnType<typeof read>): Obj | undefined {
  try {
    const value: unknown = JSON.parse(file?.value ?? '');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Obj;
  } catch { /* Missing, oversized or unfinished file. */ }
}

function localRun(state: string | undefined, reference: string): string | undefined {
  if (!state || !reference.startsWith('/')) return;
  try {
    const root = realpathSync(join(state, 'runs'));
    if (realpathSync(dirname(reference)) !== root || !lstatSync(reference).isDirectory()) return;
    const path = realpathSync(reference);
    if (dirname(path) === root) return path;
  } catch { /* A run may already have been collected. */ }
}

function trustedTranscript(path: string, roots: string[], name: RegExp): string | undefined {
  try {
    if (!name.test(basename(path)) || !lstatSync(path).isFile()) return;
    const canonical = realpathSync(path);
    for (const root of roots) {
      try {
        const rel = relative(realpathSync(root), canonical);
        if (rel && !rel.startsWith('..') && !rel.startsWith('/')) return canonical;
      } catch { /* Optional CLI home. */ }
    }
  } catch { /* The CLI may have cleaned up the transcript. */ }
}

function codexPath(id: string, roots: string[]): string | undefined {
  const name = new RegExp(`^rollout-.*-${id}\\.jsonl$`, 'i');
  const matches = new Set(roots.flatMap(root => {
    try {
      return globSync(`*/*/*/rollout-*-${id}.jsonl`, { cwd: root })
        .flatMap(file => trustedTranscript(join(root, file), [root], name) ?? []);
    } catch { return []; }
  }));
  return matches.size === 1 ? matches.values().next().value : undefined;
}

const LIVE_CACHE_LIMIT = 256;
const LIVE_RETRY_MS = 15_000;
type LiveProbe = {
  started: number;
  createdAt: number;
  checkedAt: number;
  active: boolean;
  transcriptPath?: string;
};
const liveProbes = new Map<string, LiveProbe>();

function liveDispatch(state: string, path: string, createdAt: number, now: number, processes: () => ReturnType<typeof readProcessTable>) {
  const identity = /^\d{8}-\d{6}-(.+)-([1-9]\d{0,6})-[a-f0-9]{8}$/.exec(basename(path));
  const pid = Number(identity?.[2]);
  if (!Number.isSafeInteger(pid)) return;
  const row = json(read(join(state, 'inflight', `${pid}.json`)));
  if (!row || row.pid !== pid) return;
  const started = typeof row.started === 'string' ? Date.parse(row.started)
    : typeof row.started === 'number' ? Math.round(row.started * 1000) : NaN;
  if (!Number.isFinite(started)) return;
  // Local attempts share the worker PID. For a pre-created worktree run, the
  // prompt file is written at launch, even when the directory is much older.
  const launchedAt = fileModified(join(path, 'task.txt')) ?? createdAt;
  if (typeof row.run_dir === 'string' ? row.run_dir !== path
    : Math.abs(launchedAt - started) > 5000 || typeof row.actual === 'string' && row.actual !== identity?.[1]) return;
  if (started > now) return;
  let probe = liveProbes.get(path);
  if (!probe || probe.started !== started || probe.createdAt !== createdAt ||
      (!probe.transcriptPath && now - probe.checkedAt >= LIVE_RETRY_MS)) {
    const table = processes();
    const active = table.length > 0 && !staleDispatchPid(table, pid);
    const descendants = active && row.run_dir !== path ? dispatchDescendants(table, pid) : [];
    const transcriptPath = descendants.length ? findLiveTranscript(state, descendants) : undefined;
    probe = { started, createdAt, checkedAt: now, active, transcriptPath };
    if (!liveProbes.has(path) && liveProbes.size >= LIVE_CACHE_LIMIT) liveProbes.delete(liveProbes.keys().next().value!);
    liveProbes.set(path, probe);
  }
  if (!probe.active) return;
  return { peer: row.run_dir === path, started, actual: typeof row.actual === 'string' ? row.actual : undefined, probe };
}

// Ask only about codex children of this worker. Workdir/time alone are not
// enough to tell concurrent dispatches apart, even when only one has started writing.
function liveCodexPath(pids: number[], roots: string[]): string | undefined {
  if (!pids.length) return;
  try {
    const files = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-Fn'], {
      encoding: 'utf8', timeout: 750, maxBuffer: 128 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const matches = new Set(files.split('\n').flatMap(line => line.startsWith('n/')
      ? trustedTranscript(line.slice(1), roots, /^rollout-.*-[0-9a-f-]{36}\.jsonl$/i) ?? [] : []));
    if (matches.size === 1) return matches.values().next().value;
  } catch { /* The rollout may not have been opened yet. */ }
}

function claudePath(id: string, roots: string[], path?: string): string | undefined {
  const name = new RegExp(`^${id}\\.jsonl$`, 'i');
  const exact = path && trustedTranscript(path, roots, name);
  if (exact) return exact;
  for (const root of roots) {
    const candidate = claudeDispatchPath({ started: 0, claudeSession: id, claudeConfigDir: dirname(root) });
    const trusted = candidate && trustedTranscript(candidate, [root], name);
    if (trusted) return trusted;
  }
}

function codexRoots(state: string): string[] {
  const roots = [join(state, 'codex-home', 'sessions'), join(homedir(), '.codex', 'sessions')];
  if (process.env.CODEX_HOME) roots.push(join(process.env.CODEX_HOME, 'sessions'));
  return roots;
}

function claudeRoots(): string[] {
  const roots = [join(homedir(), '.claude', 'projects')];
  if (process.env.CLAUDE_CONFIG_DIR) roots.push(join(process.env.CLAUDE_CONFIG_DIR, 'projects'));
  return roots;
}

function findLiveTranscript(state: string, descendants: ReturnType<typeof dispatchDescendants>): string | undefined {
  const session = claudeSessionFromDescendants(descendants);
  const exact = session && uuid.test(session) ? claudePath(session, claudeRoots()) : undefined;
  if (exact) return exact;
  const pids = descendants.filter(child => basename(child.args.trim().split(/\s+/, 1)[0] ?? '') === 'codex')
    .map(child => child.pid);
  return liveCodexPath(pids, codexRoots(state));
}

function transcriptPath(state: string, metadata: Obj | undefined, stderr: string, probe?: LiveProbe): string | undefined {
  const codex = codexRoots(state);
  if (metadata?.kind === 'agent_use' && typeof metadata.path === 'string') {
    const file = metadata.path;
    const name = basename(file);
    const possibleID = name.replace(/\.jsonl$/, '');
    if (uuid.test(possibleID)) {
      return transcriptPath(state, { kind: 'claude_transcript', id: possibleID, path: file }, stderr, probe);
    }
    const exact = trustedTranscript(file, codex, /^rollout-.*-[0-9a-f-]{36}\.jsonl$/i);
    if (exact) return exact;
  }
  const id = metadata?.id;
  if (metadata && typeof id === 'string' && uuid.test(id)) {
    if (metadata.kind === 'claude_transcript') {
      const claude = claudeRoots();
      const file = typeof metadata.path === 'string' ? metadata.path : undefined;
      if (file) {
        // Named Claude accounts may keep projects under another CLI config home.
        const parent = dirname(dirname(file));
        if (basename(parent) === 'projects' && relative(homedir(), parent).startsWith('.claude')) claude.push(parent);
      }
      return claudePath(id, claude, file);
    } else if (metadata.kind === 'codex_rollout') {
      const name = new RegExp(`^rollout-.*-${id}\\.jsonl$`, 'i');
      const exact = typeof metadata.path === 'string' ? trustedTranscript(metadata.path, codex, name) : undefined;
      return exact ?? codexPath(id, codex);
    }
  }
  const codexId = /^session id:[ \t]*([\da-f-]+)[ \t]*$/im.exec(stderr)?.[1];
  const cached = probe?.transcriptPath;
  if (cached && (!codexId || !uuid.test(codexId) || cached.endsWith(`-${codexId}.jsonl`))) {
    try {
      if (lstatSync(cached).isFile() && realpathSync(cached) === cached) return cached;
    } catch { /* The CLI may have cleaned up the transcript. */ }
    delete probe.transcriptPath;
  }
  if (codexId && uuid.test(codexId)) return codexPath(codexId, codex);
}

export function orderRunRecords(records: OrderRun[], options: { state?: string; peer: boolean; now: number; selected?: number;
  processes?: typeof readProcessTable }) {
  const state = options.state;
  let table: ReturnType<typeof readProcessTable> | undefined;
  const processes = () => table ??= (options.processes ?? readProcessTable)();
  const ledger = state && !options.peer ? readLedger(state, records.length > 0) : new Map<string, Obj>();
  let timeline: { source: 'transcript' | 'summary' | 'unavailable'; entries: TimelineEntry[] } | undefined;
  const runs = records.map(run => {
    const path = options.peer ? undefined : localRun(state, run.run);
    const row = ledger.get(run.run) ?? (path ? ledger.get(path) : undefined);
    const result = path ? read(join(path, 'result.json')) : undefined;
    const outcome = json(result) ?? row;
    const code = outcome?.rc;
    const forward = row?.executor === 'forward' || !!(path && read(join(path, 'forward.json')));
    const ended = typeof row?.ts === 'string' ? Date.parse(row.ts) : NaN;
    const endedAt = Number.isFinite(ended) ? ended : result?.modified ?? null;
    const birth = path ? birthTime(path) : undefined;
    const live = !outcome && !run.result && path && state && birth !== undefined ? liveDispatch(state, path, birth, options.now, processes) : undefined;
    const startedAt = endedAt !== null && typeof row?.secs === 'number' && Number.isFinite(row.secs) && row.secs >= 0
      ? Math.round(endedAt - row.secs * 1000) : live?.started ?? birth ?? null;
    const peer = options.peer || forward || live?.peer;
    const status = typeof code === 'number' ? code === 0 && (outcome?.kind === undefined || outcome.kind === 'ok') ? 'succeeded' : 'failed'
      : run.result ? run.result === 'pass' ? 'succeeded' : 'failed' : live ? 'running' : 'unknown';
    let notice = peer ? 'peer' : !path ? 'missing' : status === 'unknown' ? 'unverified' : undefined;
    if (options.selected === run.id) {
      const stderr = path ? read(join(path, 'stderr.txt')) : undefined;
      const meta = path ? json(read(join(path, 'transcript.json'))) : undefined;
      const file = path && state && !peer ? transcriptPath(state, meta ?? asObject(row?.transcript), stderr?.value ?? '', live?.probe) : undefined;
      if (file && live) live.probe.transcriptPath = file;
      const entries = historyEntries(file);
      if (entries?.length) {
        const kinds = { 消息: 'message', 回复: 'reply', 命令: 'command' } as const;
        const safe = entries.flatMap(entry => entry.role === '思考' ? [] :
          [{ at: entry.at, kind: kinds[entry.role], text: text(entry.text) }]);
        safe.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
        timeline = { source: 'transcript', entries: safe.slice(-100) };
      } else if (path && !peer) {
        const prompt = read(join(path, 'task.txt'));
        const summary: TimelineEntry[] = [];
        if (prompt?.value.trim()) summary.push({ at: startedAt, kind: 'message', text: text(prompt.value, 1200) });
        // stderr can contain full CLI tool output. Expose only its line count.
        timeline = { source: summary.length || typeof code === 'number' || stderr ? 'summary' : 'unavailable', entries: summary };
        notice ??= live ? 'session-pending' : timeline.source === 'summary' ? 'summary' : 'missing';
        return { ...common(), notice, ...(typeof code === 'number' ? { exitCode: code } : {}),
          ...(stderr ? { diagnosticLines: stderr.value.split(/\r?\n/).filter(Boolean).length } : {}) };
      } else timeline = { source: 'unavailable', entries: [] };
    }
    return { ...common(), ...(notice ? { notice } : {}) };

    function common() {
      return { id: run.id, seat: text(typeof row?.actual === 'string' ? row.actual : live?.actual ?? run.seat, 100), startedAt, endedAt, status,
        durationMs: startedAt === null || (endedAt === null && !live) ? null : Math.max(0, (endedAt ?? options.now) - startedAt) };
    }
  });
  return { runs, ...(!runs.length ? { notice: options.peer ? 'peer' : 'legacy' } : {}), ...(timeline ? { timeline } : {}) };
}

function asObject(value: unknown): Obj | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined;
}

function fileModified(path: string): number | undefined {
  try {
    const info = lstatSync(path);
    if (info.isFile()) return info.mtimeMs;
  } catch { /* Prompt file may still be pending or already gone. */ }
}

function birthTime(path: string): number | undefined {
  try {
    const at = lstatSync(path).birthtimeMs;
    if (at > 0) return Math.floor(at);
  } catch { /* Collected since lookup. */ }
}

let ledgerCache: { path: string; dev: number; ino: number; size: number; mtimeMs: number; rows: Map<string, Obj> } | undefined;

function readLedger(state: string, hasRuns: boolean): Map<string, Obj> {
  const rows = new Map<string, Obj>();
  if (!hasRuns) return rows;
  const path = join(state, 'seat-ledger.jsonl');
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const info = fstatSync(fd);
    if (!info.isFile()) return rows;
    const { dev, ino, size, mtimeMs } = info;
    if (ledgerCache?.path === path && ledgerCache.dev === dev && ledgerCache.ino === ino &&
        ledgerCache.size === size && ledgerCache.mtimeMs === mtimeMs) return ledgerCache.rows;
    const buffer = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
    const bytes = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    for (const line of buffer.subarray(0, bytes).toString('utf8').split('\n')) {
      try {
        const row = asObject(JSON.parse(line));
        if (row && typeof row.run_dir === 'string') rows.set(row.run_dir, row);
      } catch { /* Ledger tail can start or end inside a line. */ }
    }
    if (bytes === buffer.length) ledgerCache = { path, dev, ino, size, mtimeMs, rows };
  } catch { /* Older installations may have no ledger. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return rows;
}
