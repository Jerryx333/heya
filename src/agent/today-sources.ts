import { localProcesses } from '../platform/index.ts';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { readFile, readdir, stat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { TodayFiles } from './today-files.ts';
import { todayLedgerRow, transcriptSessionId, type TodayLedgerRow } from './usage.ts';
import { newTodayTurns, todayTurnIntervals, todayTurnLine } from './today-turns.ts';
import type { TodaySources, TodayWindow, TodayRun } from './today.ts';

type Session = { id: number; logical: string; kind: string; sessionId: string | null; transcriptPath: string | null;
  status: string; createdAt: number; endedAt: number | null; promptAt: number | null; lastTurnAt: number | null };
type Approval = { callId: string; createdAt: number; decidedAt: number | null; expiresAt: number };
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const LIMIT = 50_000;
export type TodaySourceOptions = { db?: DatabaseSync; aiwState?: string; aiwConfig?: string; machine?: string;
  seats?: Readonly<Record<string, { label: string }>>; alive?: (pid: number) => boolean };

function alive(pid: number): boolean {
  return localProcesses.alive(pid);
}
async function json(path: string, issues: Set<string>, optional = false): Promise<Obj | undefined> {
  try {
    if ((await stat(path)).size > 1024 * 1024) { issues.add('source-limit'); return; }
    return object(JSON.parse(await readFile(path, 'utf8')));
  } catch (e) { if (!(optional && missing(e))) issues.add('source-unreadable'); return; }
}

// 每个实例/路由一个读取器。跨日清缓存，不写数据库、不扫描用户手开的外部会话。
export class TodayReader {
  readonly files: TodayFiles;
  private from: number | undefined;
  constructor(files = new TodayFiles()) { this.files = files; }

  async read(options: TodaySourceOptions, w: TodayWindow): Promise<TodaySources> {
    if (this.from !== w.from) {
      // 不到半天的挪动是发起方校时（同一天），保留「今天读过」的记录；跨日才全清。
      this.files.clear(this.from !== undefined && Math.abs(w.from - this.from) < 12 * 3600_000);
      this.from = w.from;
    }
    const issues = new Set<string>(), machine = options.machine ?? hostname();
    const sources: TodaySources = { machine, sessions: [], runs: [], approvals: [], issues: [] };
    let sessions: Session[] = [], approvals: Approval[] = [];
    if (options.db) {
      try {
        sessions = options.db.prepare(`SELECT id,logical,kind,sessionId,transcriptPath,status,createdAt,endedAt,promptAt,lastTurnAt
          FROM agent_sessions ORDER BY id DESC LIMIT ?`).all(LIMIT + 1) as Session[];
        approvals = options.db.prepare(`SELECT callId,createdAt,decidedAt,expiresAt FROM approvals
          WHERE createdAt<? AND COALESCE(decidedAt,expiresAt)>? LIMIT ?`).all(w.to, w.from, LIMIT + 1) as Approval[];
        if (sessions.length > LIMIT || approvals.length > LIMIT) issues.add('source-limit');
        sessions = sessions.slice(0, LIMIT); approvals = approvals.slice(0, LIMIT);
      } catch { issues.add('database-unreadable'); }
    }
    const index = new Map<string, Session>(), ambiguous = new Set<string>();
    for (const s of sessions) {
      if (s.logical !== 'main' && !/^task:[1-9]\d*$/.test(s.logical)) continue;
      for (const id of [s.sessionId?.toLowerCase(), transcriptSessionId(s.transcriptPath)]) {
        if (!id) continue;
        if (index.has(id) && index.get(id)!.logical !== s.logical) { ambiguous.add(id); issues.add('ambiguous-session'); }
        else if (!index.has(id)) index.set(id, s);
      }
    }
    for (const id of ambiguous) index.delete(id);
    const canonical = (s: Session) => transcriptSessionId(s.transcriptPath) ?? s.sessionId!.toLowerCase();
    const owner = (id: unknown): Session | undefined => typeof id === 'string' ? index.get(id.toLowerCase()) : undefined;

    // 小文件先读；随后账本终态优先覆盖 inflight，覆盖落账/删文件之间的窗口。
    const pending: Obj[] = [];
    if (options.aiwState) {
      try {
        const names = (await readdir(join(options.aiwState, 'inflight'))).filter(n => n.endsWith('.json')).sort();
        if (names.length > 256) issues.add('source-limit');
        for (const name of names.slice(0, 256)) {
          const row = await json(join(options.aiwState, 'inflight', name), issues, true);
          if (!row || !owner(row.session) || (typeof row.host === 'string' && row.host !== machine)) continue;
          if (!Number.isSafeInteger(row.pid) || Number(row.pid) <= 0 || !(options.alive ?? alive)(Number(row.pid))) continue;
          pending.push(row);
        }
      } catch (e) { if (!missing(e)) issues.add('inflight-unreadable'); }
    }
    for (const a of approvals) {
      const parts = a.callId.split(':'), s = parts[0] === 'agent' ? owner(parts[2]) : undefined;
      if (!s) continue;
      const end = Math.min(a.decidedAt ?? a.expiresAt, a.expiresAt, w.to);
      if (end < a.createdAt) { issues.add('invalid-approval'); continue; }
      sources.approvals.push({ session: canonical(s), start: a.createdAt, end });
    }

    const labels: Record<string, { label: string }> = {};
    const labelFiles = options.aiwState ? ['seats.json', 'seats.local.json'].map(file => join(options.aiwState!, '..', file)) : [];
    if (options.aiwConfig) labelFiles.push(options.aiwConfig);
    for (const file of labelFiles) {
      const config = await json(file, issues, file !== options.aiwConfig);
      for (const [key, value] of Object.entries(object(config?.seats))) {
        const label = object(value).label;
        if (typeof label === 'string') labels[key] = { label };
      }
    }
    Object.assign(labels, options.seats);
    const family = (seat: string): Pick<TodayRun, 'key' | 'name'> => {
      const parts = labels[seat]?.label.split(' · ').map(part => part.trim());
      const account = parts?.[1];
      const name = (parts?.[0] === 'pi'
        ? (account && account !== 'pi' ? account : parts[2]?.split(/\s+/)[0]) : parts?.[0])?.normalize('NFC');
      const key = name?.toLowerCase();
      return name && key && key !== 'heya' && key !== 'other' ? { key, name } : { key: 'other', name: '其他' };
    };
    const terminal = new Map<string, TodayRun>();
    if (options.aiwState) {
      const ledger = await this.files.read(join(options.aiwState, 'seat-ledger.jsonl'),
        () => ({ rows: [] as TodayLedgerRow[], invalid: false, unattributed: 0, total: 0 }), (data, value) => {
        const row = todayLedgerRow(value), raw = object(value);
        const at = typeof raw.ts === 'string' ? Date.parse(raw.ts) : NaN;
        if (at >= w.from) {
          data.total++;
          if (typeof raw.session !== 'string' || !raw.session) data.unattributed++;
        }
        if (row && row.at >= w.from) data.rows.push(row);
        else if (!row && owner(raw.session) && !['locked', 'skipped_breaker'].includes(String(raw.kind)) && (!Number.isFinite(at) || at >= w.from)) data.invalid = true;
      }, issues, true);
      if (ledger?.invalid) issues.add('invalid-ledger');
      // 其他实例的合法 UUID 是正常排除；缺 session 的无归属行大量出现才算缺口。
      if (ledger && ledger.unattributed > 10 && ledger.unattributed > ledger.total / 10) issues.add('unattributed-ledger');
      for (const r of ledger?.rows ?? []) {
        const s = owner(r.session); if (!s || r.at > w.to) continue;
        terminal.set(r.run_dir, { session: canonical(s), runDir: r.run_dir, ...family(r.seat), kind: r.kind, declared: r.declared,
          start: r.at - Math.round(r.secs * 1000), end: r.at });
      }
    }
    sources.runs.push(...terminal.values());
    for (const r of pending) {
      const s = owner(r.session)!, seat = typeof r.actual === 'string' ? r.actual : r.seat;
      const start = typeof r.started === 'string' ? Date.parse(r.started) : typeof r.started === 'number' ? r.started * 1000 : NaN;
      if (typeof seat !== 'string' || !Number.isFinite(start)) { issues.add('invalid-inflight'); continue; }
      if (start > w.to) continue;
      const runDir = typeof r.run_dir === 'string' && r.run_dir ? r.run_dir : undefined;
      if (runDir && terminal.has(runDir)) continue;
      const f = family(seat);
      // 老格式没有可靠 run_dir，可能已结束：只和账本终态比，交叠时收终态、显式标缺口。
      // 不能和本轮已加入的其他在途比——同一会话、同一家并行跑的两单没有 run_dir 时不是歧义。
      if ([...terminal.values()].some(t => t.session === canonical(s) && t.key === f.key && t.end >= start && t.start <= w.to)) {
        if (!runDir) { issues.add('ambiguous-inflight'); continue; }
      }
      sources.runs.push({ session: canonical(s), runDir: runDir ?? `inflight:${canonical(s)}:${r.pid}:${start}:${seat}`,
        ...f, start, end: w.to, kind: 'running', running: true });
    }
    const seen = new Set<string>();
    for (const s of index.values()) {
      const id = canonical(s); if (seen.has(id)) continue; seen.add(id);
      const item = { session: id, task: s.logical === 'main' ? null : Number(s.logical.slice(5)), turns: [] as { start: number; end: number }[] };
      sources.sessions.push(item);
      if (s.createdAt > w.to || (s.endedAt !== null && s.endedAt < w.from)) continue;
      if (s.kind !== 'claude' && s.kind !== 'codex') { issues.add('unsupported-session'); continue; }
      if (!s.transcriptPath) {
        if (s.promptAt !== null || s.lastTurnAt !== null) issues.add('missing-transcript');
        continue;
      }
      const kind = s.kind;
      const state = await this.files.read(s.transcriptPath, () => newTodayTurns(kind, w.from), todayTurnLine, issues);
      if (!state) continue;
      const active = s.status === 'active' && s.promptAt !== null && s.promptAt <= w.to && s.promptAt > (s.lastTurnAt ?? 0)
        && state.open !== null && state.open.start > (s.lastTurnAt ?? 0);
      const read = todayTurnIntervals(state, w.to, active);
      item.turns = read.turns;
      if (read.incomplete) issues.add('unfinished-turn');
    }
    sources.issues = [...issues].sort();
    return sources;
  }
}
