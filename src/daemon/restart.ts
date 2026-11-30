import { NO_APPROVAL_DEADLINE } from '../store/approval.ts';
import { isWindows, manualDaemon } from '../platform/index.ts';
import { callName } from '../agent/personal.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { lockHeld } from './lock.ts';
// What a daemon restart would cut off: requests still being sent, and approvals and
// questions the owner has not answered yet (a restart rejects those). docs/agent-notes.md
// used to have the owner's sessions count these by hand before kickstart.
export interface Busy { sending: number; approvals: number; questions: number }

export function busy(db: DatabaseSync, now: number): Busy {
  const count = (sql: string, ...params: number[]) => Number((db.prepare(sql).get(...params) as { n: number }).n);
  return {
    sending: count("SELECT count(*) AS n FROM agent_requests WHERE status='sending'"),
    // Free-source consent cards (tool='privacy-free', src/security/privacy-state.ts) live in the
    // approvals table for 7 days, and a restart does not void them (voidAgentApprovals only
    // expires callId LIKE 'agent:%'). Counting them would hold back every merged restart until
    // the owner clicks or a week passes (：这张卡挡住了统一重启).
    approvals: count("SELECT count(*) AS n FROM approvals WHERE status='pending' AND expiresAt>? AND expiresAt!=? AND tool<>'privacy-free'", now, NO_APPROVAL_DEADLINE),
    questions: count("SELECT count(*) AS n FROM agent_questions WHERE status='pending' AND expiresAt>? AND expiresAt!=?", now, NO_APPROVAL_DEADLINE),
  };
}

export function describeBusy(b: Busy): string {
  return [b.sending ? `${b.sending} 条消息在发送` : '', b.approvals ? `${b.approvals} 个审批等${callName()}批` : '', b.questions ? `${b.questions} 个提问等${callName()}答` : '']
    .filter(Boolean).join('、');
}

export interface RestartDeps {
  now(): number;
  // The pid launchd has for ai.heya.daemon, or null when it runs none.
  launchdPid(): number | null;
  // The launchd job named in messages (launchd.ts daemonJobFor); ai.heya.daemon when not given.
  label?: string;
  // launchctl kickstart -k gui/<uid>/ai.heya.daemon
  kickstart(): void;
  out(line: string): void;
  err(line: string): void;
  // How long to wait for the new daemon to record its startedAt.
  waitMs?: number;
  pollMs?: number;
}

function metadata(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM metadata WHERE key=?').get(key) as { value: string } | undefined;
  return row ? String(JSON.parse(row.value)) : null;
}

function startedAt(path: string): string | null {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return metadata(db, 'startedAt'); } finally { db.close(); }
}

// heya daemon restart --if-idle: restart only when nothing above would be cut off,
// otherwise say what is in the way and leave the daemon alone (exit 1).
export async function restartIfIdle(home: string, deps: RestartDeps): Promise<number> {
  if (isWindows) { deps.err(manualDaemon); return 1; }
  const path = join(home, 'heya.db');
  if (!lockHeld(join(home, 'daemon.lock')) || !existsSync(path)) {
    deps.err('daemon restart: heya daemon 没在运行，不用重启');
    return 1;
  }
  const db = new DatabaseSync(path, { readOnly: true });
  let before: string | null;
  try {
    const b = busy(db, deps.now());
    if (b.sending || b.approvals || b.questions) {
      deps.err(`daemon restart: 不空闲，没有重启：${describeBusy(b)}`);
      return 1;
    }
    // The heya.db checked must belong to the daemon launchd restarts (HEYA_HOME may
    // point at a test instance while the real one has approvals waiting).
    const pid = metadata(db, 'pid'), launchd = deps.launchdPid();
    if (launchd === null || pid !== String(launchd)) {
      deps.err(`daemon restart: ${home} 的 daemon（pid ${pid ?? '无'}）不是 launchd 的 ${deps.label ?? 'ai.heya.daemon'}（pid ${launchd ?? '无'}），没有重启`);
      return 1;
    }
    before = metadata(db, 'startedAt');
  } finally { db.close(); }
  deps.kickstart();
  // Count polls rather than read a clock, so a clock change cannot stretch the wait.
  const pollMs = deps.pollMs ?? 500;
  for (let left = Math.ceil((deps.waitMs ?? 30_000) / pollMs); ; left--) {
    let after: string | null = null;
    try { after = startedAt(path); } catch { /* the new daemon may still be opening heya.db */ }
    if (after !== null && after !== before) { deps.out(`daemon restart: 已重启，startedAt ${after}`); return 0; }
    if (left <= 0) { deps.err('daemon restart: 已发出重启，但新的 daemon 还没报到，用 heya status --json 看看'); return 1; }
    await delay(pollMs);
  }
}
