import type { DatabaseSync, StatementSync } from 'node:sqlite';

// 派单新流程第一步：影子判断的记录，每次工具调用一行。只有这张表，首次用到时建；
// 旧代码不认识它也不受影响，回退时 `heya shadow drop` 删掉即可。不存命令和内容，只存类别和一行脱敏过的摘要。
export type ShadowCall = {
  id: number; at: number; logical: string; taskId: number | null; sessionRow: number | null; toolUseId: string;
  who: string; via: string; tool: string; act: string; acts: string; verdict: string; said: string;
  exempt: boolean; unknown: boolean; target: string | null; seats: string | null;
  // ran：守卫放行了没有（拒掉的没执行）；failed：跑完报失败（只有订了事后钩子的会话知道）。
  ran: boolean; failed: boolean; summary: string;
};
export type NewShadowCall = Omit<ShadowCall, 'id' | 'failed'>;
const KEEP_MS = 60 * 86_400_000;

type Statements = { add: StatementSync; fail: StatementSync; reviewed: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync, now = Date.now()): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec(`CREATE TABLE IF NOT EXISTS shadow_calls (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, logical TEXT NOT NULL, taskId INTEGER, sessionRow INTEGER, toolUseId TEXT NOT NULL,
      who TEXT NOT NULL, via TEXT NOT NULL, tool TEXT NOT NULL, act TEXT NOT NULL, acts TEXT NOT NULL, verdict TEXT NOT NULL, said TEXT NOT NULL,
      exempt INTEGER NOT NULL, unknown INTEGER NOT NULL, target TEXT, seats TEXT, ran INTEGER NOT NULL, failed INTEGER NOT NULL DEFAULT 0, summary TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS shadow_calls_at ON shadow_calls(at);
      CREATE INDEX IF NOT EXISTS shadow_calls_logical ON shadow_calls(logical, at);
      CREATE INDEX IF NOT EXISTS shadow_calls_call ON shadow_calls(sessionRow, toolUseId)`);
    db.prepare('DELETE FROM shadow_calls WHERE at<?').run(now - KEEP_MS);
    found = {
      add: db.prepare(`INSERT INTO shadow_calls(at,logical,taskId,sessionRow,toolUseId,who,via,tool,act,acts,verdict,said,exempt,unknown,target,seats,ran,summary)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
      fail: db.prepare("UPDATE shadow_calls SET failed=1 WHERE sessionRow=? AND toolUseId=? AND toolUseId!=''"),
      // 派单不一定是主类别：aiw … --ro && git push 的主类别是推送。
      reviewed: db.prepare("SELECT 1 FROM shadow_calls WHERE logical=? AND (','||acts||',') LIKE '%,dispatch,%' AND target='reviewer' AND ran=1 AND failed=0 LIMIT 1"),
    };
    made.set(db, found);
  }
  return found;
}

export function shadowTableExists(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shadow_calls'").get() !== undefined;
}
export function addShadowCall(db: DatabaseSync, row: NewShadowCall): number {
  const s = statements(db, row.at);
  return Number(s.add.run(row.at, row.logical, row.taskId, row.sessionRow, row.toolUseId, row.who, row.via, row.tool, row.act, row.acts, row.verdict, row.said,
    row.exempt ? 1 : 0, row.unknown ? 1 : 0, row.target, row.seats, row.ran ? 1 : 0, row.summary).lastInsertRowid);
}
// 这次调用跑完报了失败：失败的不算数。
export function failShadowCall(db: DatabaseSync, sessionRow: number, toolUseId: string): boolean {
  return Number(statements(db).fail.run(sessionRow, toolUseId).changes) > 0;
}
// 这个会话之前派过评审没有。
export function shadowReviewed(db: DatabaseSync, logical: string): boolean {
  return statements(db).reviewed.get(logical) !== undefined;
}
const row = (r: Record<string, unknown>): ShadowCall => ({
  id: Number(r.id), at: Number(r.at), logical: String(r.logical), taskId: r.taskId == null ? null : Number(r.taskId), sessionRow: r.sessionRow == null ? null : Number(r.sessionRow),
  toolUseId: String(r.toolUseId), who: String(r.who), via: String(r.via), tool: String(r.tool), act: String(r.act), acts: String(r.acts), verdict: String(r.verdict), said: String(r.said),
  exempt: Number(r.exempt) === 1, unknown: Number(r.unknown) === 1, target: r.target == null ? null : String(r.target), seats: r.seats == null ? null : String(r.seats),
  ran: Number(r.ran) === 1, failed: Number(r.failed) === 1, summary: String(r.summary) });
// 只读：没有表就是没有记录，不建表。
export function shadowCallsSince(db: DatabaseSync, since: number): ShadowCall[] {
  if (!shadowTableExists(db)) return [];
  return db.prepare('SELECT * FROM shadow_calls WHERE at>=? ORDER BY at,id').all(since).map(row);
}
// 回退：删掉这张表，返回删了多少行。
export function dropShadow(db: DatabaseSync): number {
  if (!shadowTableExists(db)) return 0;
  const count = Number((db.prepare('SELECT COUNT(*) AS n FROM shadow_calls').get() as { n: number }).n);
  made.delete(db);
  db.exec('DROP TABLE shadow_calls');
  return count;
}
