import type { DatabaseSync } from 'node:sqlite';

// The ChatGPT subscription limits last read from a Codex session heya ran ( ⑤a,
// src/agent/codex-limits.ts), one row per sign-in, keyed by its CODEX_HOME's real path on this
// Mac. Besides that key only percentages, reset times and the plan's name: no account name, no
// token, nothing read from inside the home. The table is made with the Store (ensureCodexQuota),
// outside ingest's per-record transaction, so a rollback never takes it.
export type CodexWindow = { window: '5h' | 'week'; used: number; resetsAt: number | null };
export type CodexQuota = { home: string; at: number; plan: string | null; windows: CodexWindow[] };

export function ensureCodexQuota(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS codex_quota (home TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)');
}

export function saveCodexQuota(db: DatabaseSync, quota: CodexQuota): void {
  // An older reading (a session that ended later but read earlier) never replaces a newer one.
  db.prepare(`INSERT INTO codex_quota(home,data,at) VALUES (?,?,?)
    ON CONFLICT(home) DO UPDATE SET data=excluded.data, at=excluded.at WHERE excluded.at >= codex_quota.at`)
    .run(quota.home, JSON.stringify({ plan: quota.plan, windows: quota.windows }), quota.at);
}

export function codexQuotas(db: DatabaseSync): CodexQuota[] {
  const out: CodexQuota[] = [];
  for (const row of db.prepare('SELECT home, data, at FROM codex_quota ORDER BY home').all() as { home: string; data: string; at: number }[]) {
    try {
      const data = JSON.parse(row.data) as { plan?: unknown; windows?: unknown };
      if (!Array.isArray(data.windows)) continue;
      out.push({ home: row.home, at: row.at, plan: typeof data.plan === 'string' ? data.plan : null, windows: data.windows as CodexWindow[] });
    } catch { /* A row this version cannot read is left out. */ }
  }
  return out;
}
