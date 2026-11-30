import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { hashAgentToken } from '../agent/token.ts';
import { addRestartRequest, openRestartRequests, restartRequest, settleRestartRequests, type RestartRequest } from '../store/restart-requests.ts';
import { lockHeld } from './lock.ts';
import { busy, describeBusy, type Busy } from './restart.ts';

// Batched restarts. On 2026-11-12 parallel tasks each ran `heya daemon restart
// --if-idle` after merging, 21 restarts in three hours, and the Mac App, which talks to the
// daemon directly, lost it every eight or nine minutes. Now a request is a row
// (src/store/restart-requests.ts) and the daemon restarts once for all of them: no sooner than
// RESTART_GAP_MS after it started, and only idle (restart.ts busy, the check --if-idle made).
// 15 minutes: at that day's pace (one every 8–9 minutes) two or three tasks share a restart, and a
// task waits at most a quarter of an hour plus the idle wait for its code to run.
// `heya daemon restart --now` is the old immediate restart, for incidents.
export const RESTART_GAP_MS = 15 * 60_000;
export const RESTART_CHECK_MS = 30_000;
// The exit code then: not 0, so launchd (KeepAlive, SuccessfulExit false) starts the daemon
// again; cli.ts marks it a clean stop like a kickstart's SIGTERM, so the next start is the fast one.
export const RESTART_DUE = 77;

// When the open requests are due: RESTART_GAP_MS after the daemon started, or at once for
// requests made long after that.
export function restartDueAt(startedAt: number, open: readonly RestartRequest[]): number | null {
  return open.length ? Math.max(startedAt + RESTART_GAP_MS, open[0]!.at) : null;
}

const who = (requests: readonly RestartRequest[]) => [...new Set(requests.map(r => r.who ?? '终端'))].join(', ');

export interface QueueDeps {
  db: DatabaseSync;
  now(): number;
  startedAt: number;
  commit?: string | null;
  // Something besides restart.ts busy that must finish first (a ChatGPT sign-in in the browser).
  held?(): boolean;
  immediate?: boolean;
  activeChanged?(): boolean;
  log(line: string): void;
  restart(): void;
}

// The daemon's side: settle what this start covers, then look every RESTART_CHECK_MS.
export class RestartQueue {
  private waitingLogged = '';
  private done = false;
  private readonly deps: QueueDeps;
  constructor(deps: QueueDeps) {
    this.deps = deps;
    const covered = settleRestartRequests(deps.db, deps.startedAt, deps.now());
    if (covered.length) deps.log(`${new Date(deps.now()).toISOString()} restart: this start took in ${covered.length} restart request(s) from ${who(covered)}${deps.commit ? ` commit=${deps.commit}` : ''}`);
  }

  // One look; true once it asked for the restart.
  check(): boolean {
    if (this.done) return true;
    const { db, now } = this.deps;
    const open = openRestartRequests(db), at = now();
    const immediateRequest = this.deps.immediate ? metadata(db, WINDOWS_RESTART_NOW) : null;
    const activeChanged = this.deps.activeChanged?.() === true;
    const due = activeChanged || open.some(request => requestKey(request.id, request.at) === immediateRequest) ? at : restartDueAt(this.deps.startedAt, open);
    if (due === null || at < due) return false;
    const b: Busy = busy(db, at);
    const held = this.deps.held?.() ?? false;
    const reason = activeChanged ? 'Windows activation ready' : `${open.length} request(s)`;
    if (b.sending || b.approvals || b.questions || held) {
      const why = held ? '正在登录账号' : describeBusy(b);
      if (why !== this.waitingLogged) this.deps.log(`${new Date(at).toISOString()} restart: ${reason} due, waiting: ${why}`);
      this.waitingLogged = why;
      return false;
    }
    this.done = true;
    this.deps.log(`${new Date(at).toISOString()} restart: restarting for ${reason}${activeChanged ? '' : ` from ${who(open)}`}`);
    this.deps.restart();
    return true;
  }
}

const WINDOWS_RESTART_NOW = 'windowsRestartNow';
const requestKey = (id: number, at: number) => `${id}:${at}`;

export interface RequestDeps {
  requestedBy?: string;
  recorded?(id: number, dueAt: number): void;
  now(): number;
  launchdPid(): number | null;
  // The launchd job named in messages (launchd.ts daemonJobFor); ai.heya.daemon when not given.
  label?: string;
  // HH:MM in heya's timezone.
  clock(ms: number): string;
  token?: string;
  out(line: string): void;
  err(line: string): void;
  // --wait: how long to wait for the restart, and how often to look.
  waitMs?: number;
  pollMs?: number;
  immediate?: boolean;
  deferImmediate?(): void;
  ready?(): boolean;
}

function metadata(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM metadata WHERE key=?').get(key) as { value: string } | undefined;
  return row ? String(JSON.parse(row.value)) : null;
}

function asker(db: DatabaseSync, token: string | undefined): string | null {
  if (!token) return null;
  try {
    const row = db.prepare('SELECT logical FROM agent_sessions WHERE tokenHash=?').get(hashAgentToken(token)) as { logical: string } | undefined;
    return row?.logical ?? null;
  } catch { return null; }
}

// heya daemon restart --if-idle [--wait]: record the request; the daemon restarts at the next
// batched restart. --wait blocks until the daemon that runs the request's code has started.
export async function requestRestart(home: string, deps: RequestDeps, wait: boolean): Promise<number> {
  const path = join(home, 'heya.db');
  if (!lockHeld(join(home, 'daemon.lock')) || !existsSync(path)) {
    deps.err('daemon restart: heya daemon 没在运行，不用重启');
    return 1;
  }
  const db = new DatabaseSync(path);
  let id: number;
  try {
    db.exec('PRAGMA busy_timeout=5000');
    // The heya.db must belong to the daemon launchd runs (HEYA_HOME may point at a test instance).
    const pid = metadata(db, 'pid'), launchd = deps.launchdPid();
    if (launchd === null || pid !== String(launchd)) {
      deps.err(`daemon restart: ${home} 的 daemon（pid ${pid ?? '无'}）不是 ${deps.ready ? 'Windows 计划任务' : 'launchd'} 的 ${deps.label ?? 'ai.heya.daemon'}（pid ${launchd ?? '无'}），没有记下重启`);
      return 1;
    }
    const now = deps.now(), started = Date.parse(metadata(db, 'startedAt') ?? '');
    const immediateBusy = deps.immediate && describeBusy(busy(db, now));
    if (immediateBusy) {
      if (!deps.deferImmediate) { deps.err(`daemon restart: 不空闲，没有重启：${immediateBusy}`); return 1; }
      deps.deferImmediate();
    }
    if (deps.immediate && !immediateBusy) {
      db.exec('BEGIN IMMEDIATE');
      try {
        id = addRestartRequest(db, now, deps.requestedBy ?? asker(db, deps.token));
        db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)').run(WINDOWS_RESTART_NOW, JSON.stringify(requestKey(id, now)));
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      deps.recorded?.(id, now);
      deps.out('daemon restart: 已登记立即重启，等待新后台就绪');
    } else {
      id = addRestartRequest(db, now, deps.requestedBy ?? asker(db, deps.token));
      const due = restartDueAt(Number.isFinite(started) ? started : now, openRestartRequests(db)) ?? now;
      deps.recorded?.(id, due);
      const b = busy(db, now), waiting = b.sending || b.approvals || b.questions ? `；现在不空闲（${describeBusy(b)}），空闲了才重启` : '';
      deps.out(`daemon restart: 已记下，统一重启时生效：最早 ${deps.clock(due)}${waiting}。急用（出事故）才用 heya daemon restart --now`);
    }
  } finally { db.close(); }
  if (!wait) return 0;
  const pollMs = deps.pollMs ?? 2000, waitMs = deps.waitMs ?? 40 * 60_000;
  const deadline = performance.now() + waitMs;
  for (let left = Math.ceil(waitMs / pollMs); ; left--) {
    let done: string | null = null;
    try {
      const read = new DatabaseSync(path, { readOnly: true });
      try { if (restartRequest(read, id)?.doneAt != null) done = metadata(read, 'startedAt'); } finally { read.close(); }
    } catch { /* The new daemon may still be opening heya.db. */ }
    if (done !== null && (deps.ready?.() ?? true)) { deps.out(`daemon restart: 已重启，startedAt ${done}`); return 0; }
    if (left <= 0 || (deps.ready && performance.now() >= deadline)) {
      deps.err(deps.ready && done ? 'daemon restart: 请求已生效，但新代际在期限内未就绪，请运行 heya status --json'
        : 'daemon restart: 等到时间了还没重启（多半一直不空闲），请求还记着，下次统一重启时生效');
      return 1;
    }
    await delay(pollMs);
  }
}

// For heya status: how many requests wait, and when the next restart is due.
export function restartStatus(db: DatabaseSync, startedAt: string | null): { waiting: number; dueAt: string | null } {
  let open: RestartRequest[] = [];
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='restart_requests'").get()) open = openRestartRequests(db);
  } catch { /* An old heya.db. */ }
  const started = Date.parse(startedAt ?? '');
  const due = Number.isFinite(started) ? restartDueAt(started, open) : null;
  return { waiting: open.length, dueAt: due === null ? null : new Date(due).toISOString() };
}

// Keep a ChatGPT sign-in and its related work alive until it finishes.
export function restartWhenAccountsIdle(stopping: () => boolean, state: () => { sending: number; approvals: number; questions: number },
  signingIn: () => boolean, restart: () => void): void {
  console.error('accounts changed: restarting once idle');
  const check = setInterval(() => {
    if (stopping()) { clearInterval(check); return; }
    const { sending, approvals, questions } = state();
    if (sending + approvals + questions === 0 && !signingIn()) { clearInterval(check); restart(); }
  }, 5000);
}
