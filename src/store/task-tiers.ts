import type { DatabaseSync } from 'node:sqlite';
import { requestProvenance, type AgentRequest } from './agent-requests.ts';
import type { TaskTierGit } from '../agent/task-tier-git.ts';
import { redact } from '../security/redact.ts';

export type TaskTier = 'small' | 'simple' | 'complex';
type TaskTierState = { tier: TaskTier; reason: string; updatedAt: number; git?: TaskTierGit };

export function isTaskTier(value: unknown): value is TaskTier {
  return value === 'small' || value === 'simple' || value === 'complex';
}

function parseBaseline(raw: string): TaskTierGit['baseline'] {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return; }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  if (Object.values(value).every(entry => typeof entry === 'string')) return value as Record<string, string>;
}

export function taskTier(db: DatabaseSync, taskId: number): TaskTierState | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_task_tiers' AND type='table'").get()) return;
  const state = db.prepare('SELECT tier, reason, updatedAt FROM agent_task_tiers WHERE taskId=?').get(taskId) as TaskTierState | undefined;
  if (state?.tier === 'small' && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_task_tier_context'").get()) {
    const row = db.prepare('SELECT * FROM agent_task_tier_context WHERE taskId=? AND head IS NOT NULL').get(taskId) as
      { root: string; head: string; baseline?: string | null } | undefined;
    if (row) {
      state.git = { root: row.root, head: row.head };
      const baseline = row.baseline == null ? undefined : parseBaseline(row.baseline);
      if (baseline !== undefined) state.git.baseline = baseline;
    }
  }
  return state;
}

export function reportTaskTier(db: DatabaseSync, taskId: number, payload: Record<string, unknown>, now: number, git?: TaskTierGit) {
  const { tier } = payload;
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (!isTaskTier(tier) || !reason || /[\r\n\0]/.test(reason) || [...reason].length > 1000) {
    return { ok: false as const, error: 'tier-invalid' };
  }
  db.exec('SAVEPOINT task_tier');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_task_tiers (
      taskId INTEGER PRIMARY KEY, tier TEXT NOT NULL CHECK(tier IN ('small','simple','complex')),
      reason TEXT NOT NULL, updatedAt INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS agent_task_tier_context (
      taskId INTEGER PRIMARY KEY, root TEXT, head TEXT, ownerRequest TEXT, baseline TEXT
    )`);
    db.prepare(`INSERT INTO agent_task_tiers(taskId,tier,reason,updatedAt) VALUES (?,?,?,?)
      ON CONFLICT(taskId) DO UPDATE SET tier=excluded.tier,reason=excluded.reason,updatedAt=excluded.updatedAt`)
      .run(taskId, tier, redact(reason), now);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('agent_task_tier_context') WHERE name='baseline'").get()) {
      db.exec('ALTER TABLE agent_task_tier_context ADD COLUMN baseline TEXT');
    }
    const context = tier === 'small' ? git : undefined;
    db.prepare('INSERT OR REPLACE INTO agent_task_tier_context(taskId,root,head,ownerRequest,baseline) VALUES (?,?,?,?,?)')
      .run(taskId, context?.root ?? null, context?.head ?? null, latestOwnerRequest(db, taskId)?.requestId ?? null,
        context?.baseline ? JSON.stringify(context.baseline) : null);
    db.exec('RELEASE task_tier');
  } catch (error) {
    db.exec('ROLLBACK TO task_tier; RELEASE task_tier');
    throw error;
  }
  return { ok: true as const, id: taskId, tier };
}

// A queued request belongs to a future turn. Compare request identity so even
// messages queued before the tier report or created in the same ms can expire it.
function latestOwnerRequest(db: DatabaseSync, taskId: number): AgentRequest | undefined {
  const requests = db.prepare(`SELECT requestId,logical,replyTo,origin,provenance,originalText,createdAt FROM agent_requests
    WHERE logical=? AND status NOT IN ('queued','withdrawn') ORDER BY createdAt DESC,rowid DESC`)
    .iterate(`task:${taskId}`) as Iterable<AgentRequest>;
  for (const request of requests) {
    const provenance = requestProvenance(request);
    if (provenance?.kind === 'owner' || (provenance?.kind === 'dispatch' && provenance.event === 'start' && request.originalText != null)) return request;
  }
}

export function activeTaskTier(db: DatabaseSync, taskId: number): TaskTierState | undefined {
  const state = taskTier(db, taskId);
  if (!state) return;
  const owner = latestOwnerRequest(db, taskId);
  if (!owner) return state;
  const context = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_task_tier_context'").get()
    ? db.prepare('SELECT ownerRequest FROM agent_task_tier_context WHERE taskId=?').get(taskId) : undefined;
  if (context ? owner.requestId !== context.ownerRequest : owner.createdAt > state.updatedAt) return;
  return state;
}
