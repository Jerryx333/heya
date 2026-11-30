// Where a task runs, for Heya's task rows (task-routes.ts tasksJson): another computer's name,
// and whether it has been quiet (no status pull and no verified request for QUIET_MS: maybe lost,
// 设计「断线」60 秒).
import type { AgentTask } from '../store/agent-tasks.ts';
import type { ComputerRow } from './directory.ts';
import { isPeerMachine, peerOf } from './machine.ts';

export const QUIET_MS = 60_000;
export type TaskWhere = { name: string; quiet: boolean; quietSince?: number };

// A computer is quiet when neither a status pull succeeded nor a verified request came for QUIET_MS
//. Both are evidence it is alive; `lastOk` alone would call a computer quiet while it still
// talks to us, and `lastHeard` alone would hide one that only answers pulls.
export function isQuiet(row: Pick<ComputerRow, 'reading' | 'lastOk' | 'lastHeard'> | undefined, now: number): boolean {
  return !row?.reading && now - Math.max(row?.lastOk ?? 0, row?.lastHeard ?? 0) > QUIET_MS;
}

export function taskWhere(task: Pick<AgentTask, 'machine'>, rows: readonly ComputerRow[], now: number): TaskWhere | undefined {
  if (!isPeerMachine(task.machine)) return undefined;
  const id = peerOf(task.machine), row = rows.find(r => r.id === id);
  const quiet = isQuiet(row, now), lastSeen = Math.max(row?.lastOk ?? 0, row?.lastHeard ?? 0);
  return { name: row?.name ?? id.slice(0, 8), quiet, ...(quiet && lastSeen > 0 ? { quietSince: lastSeen } : {}) };
}
