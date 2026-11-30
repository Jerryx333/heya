// `heya task audit <id>`: which models a task's work went to, from the records heya
// has; for the owner's terminal only (the main session is refused). Nothing missing is read
// as nothing called: what cannot be read is listed under `unknown`, and then the audit
// does not pass.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { SeatTable } from '../config/index.ts';
import { taskLock } from '../store/task-locks.ts';
import type { Store } from '../store/index.ts';
import { taskLogical } from '../store/index.ts';

export type TaskAudit = {
  task: number; locked: { makers: readonly string[] } | null;
  // Every assistant message in the task's sessions' transcripts (subagents' too), by model.
  sessions: { seat: string | null; files: number; models: Record<string, number> }[];
  // aiw runs the task's sessions started (aiw's ledger): seat asked for, seat and model that ran.
  dispatches: { seat: string; actual: string; model: string | null; substituted: boolean; kind: string; at: string }[];
  // Tool calls the lock refused, as the transcripts recorded the refusal.
  refused: string[];
  // Rows about the task in the main session's queue that went beyond 'answered' (should be none).
  mainSent: number;
  unknown: string[];
  // Locked only: every model seen is one of the lock's makers', and nothing unknown.
  pass: boolean | null;
};

// The maker of a model id, from the seats that name it (model or models; aiw's provider/ prefix aside).
export function modelMaker(seats: SeatTable | undefined, model: string): string | undefined {
  const bare = (id: string) => id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
  for (const seat of Object.values(seats ?? {})) {
    if (!seat.maker) continue;
    if ([seat.model, ...seat.models?.map(m => m.id) ?? []].some(id => id && (id === model || bare(id) === bare(model)))) return seat.maker;
  }
  return undefined;
}

const LOCK_REFUSAL = /这一单锁定为只用|锁定的单(?:里|派单)/;
// A transcript's assistant models (Claude Code: message.model; codex: turn_context.model) and lock refusals.
function readTranscript(path: string, models: Record<string, number>, refused: string[]): void {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const message = row.message as Record<string, unknown> | undefined, payload = row.payload as Record<string, unknown> | undefined;
    const model = row.type === 'assistant' && typeof message?.model === 'string' ? message.model
      : row.type === 'turn_context' && typeof payload?.model === 'string' ? payload.model : undefined;
    if (model && model !== '<synthetic>') models[model] = (models[model] ?? 0) + 1;
    if (LOCK_REFUSAL.test(line)) {
      const text = /(这一单锁定为只用[^"\\]{0,80}|锁定的单(?:里|派单)[^"\\]{0,60})/.exec(line)?.[1];
      if (text && !refused.includes(text)) refused.push(text);
    }
  }
}

export function auditTask(store: Store, id: number, deps: { seats?: SeatTable; aiwState?: string }): TaskAudit {
  const lock = taskLock(store.db, id) ?? null, unknown: string[] = [], refused: string[] = [];
  const rows = store.db.prepare('SELECT id, seat, sessionId, transcriptPath FROM agent_sessions WHERE logical=? ORDER BY id').all(taskLogical(id)) as
    { id: number; seat: string | null; sessionId: string | null; transcriptPath: string | null }[];
  if (!rows.length) unknown.push('这一单还没有会话记录');
  const sessions = rows.map(row => {
    const models: Record<string, number> = {};
    let files = 0;
    if (!row.transcriptPath || !existsSync(row.transcriptPath)) { unknown.push(`会话 ${row.id} 的记录文件读不到`); return { seat: row.seat, files, models }; }
    const subagents = row.sessionId ? join(dirname(row.transcriptPath), row.sessionId, 'subagents') : undefined;
    const paths = [row.transcriptPath, ...subagents && existsSync(subagents) ? readdirSync(subagents).filter(name => name.endsWith('.jsonl')).map(name => join(subagents, name)) : []];
    for (const path of paths) {
      try { readTranscript(path, models, refused); files++; } catch { unknown.push(`${basename(path)} 读不了`); }
    }
    return { seat: row.seat, files, models };
  });
  const ids = new Set(rows.flatMap(row => row.sessionId ? [row.sessionId] : []));
  const dispatches: TaskAudit['dispatches'] = [];
  const ledger = deps.aiwState ? join(deps.aiwState, 'seat-ledger.jsonl') : undefined;
  if (!ledger || !existsSync(ledger)) unknown.push('aiw 的派单账本读不到');
  else for (const line of readFileSync(ledger, 'utf8').split('\n')) {
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (typeof row.session !== 'string' || !ids.has(row.session) || typeof row.seat !== 'string') continue;
    dispatches.push({ seat: row.seat, actual: typeof row.actual === 'string' ? row.actual : row.seat, model: typeof row.model === 'string' ? row.model : null,
      substituted: row.substituted === true, kind: String(row.kind), at: String(row.ts) });
  }
  const mainSent = (store.db.prepare("SELECT count(*) AS n FROM agent_requests WHERE logical='main' AND replyTo=? AND status!='answered'").get(taskLogical(id)) as { n: number }).n;
  let pass: boolean | null = null;
  if (lock) {
    const allowed = new Set(lock.makers);
    const leadModels = sessions.flatMap(session => Object.keys(session.models));
    for (const model of leadModels) if (!allowed.has(modelMaker(deps.seats, model) ?? '')) unknown.push(`会话里出现了不在锁内的模型：${model}`);
    for (const run of dispatches) {
      const maker = deps.seats?.[run.actual]?.maker;
      if (!maker || !allowed.has(maker)) unknown.push(`派单实际跑在锁外的座位：${run.actual}`);
      // The seat alone is not enough: the model aiw says ran must be one of the lock's makers' too.
      if (!run.model) unknown.push(`派单 ${run.actual} 没记下实际模型`);
      else if (!allowed.has(modelMaker(deps.seats, run.model) ?? '')) unknown.push(`派单实际用了不在锁内的模型：${run.model}`);
    }
    if (mainSent) unknown.push(`有 ${mainSent} 条关于这一单的行进过主会话`);
    pass = unknown.length === 0;
  }
  return { task: id, locked: lock, sessions, dispatches, refused, mainSent, unknown, pass };
}

export function auditText(audit: TaskAudit): string {
  const lines = [`任务 #${audit.task}${audit.locked ? `（锁定：${audit.locked.makers.join('、')}）` : '（没锁定）'}`];
  for (const session of audit.sessions)
    lines.push(`- 会话 座位 ${session.seat ?? '默认'}，读了 ${session.files} 个记录文件：${Object.entries(session.models).map(([model, n]) => `${model} ×${n}`).join('，') || '没有回复'}`);
  lines.push(audit.dispatches.length ? `- 派单 ${audit.dispatches.length} 次：${audit.dispatches.map(run => `${run.seat}${run.actual !== run.seat || run.substituted ? `→${run.actual}` : ''}（${run.model ?? '模型未知'}，${run.kind}）`).join('；')}` : '- 没有派单');
  lines.push(audit.refused.length ? `- 被拦下的：${audit.refused.join('；')}` : '- 没有被拦下的调用');
  lines.push(`- 进过主会话的行：${audit.mainSent}`);
  if (audit.unknown.length) lines.push(`- 无法核验或不合规：${audit.unknown.join('；')}`);
  if (audit.pass !== null) lines.push(audit.pass ? '结论：通过，全程只见到锁内厂商的模型' : '结论：不通过（见上面无法核验或不合规的项）');
  return lines.join('\n');
}
