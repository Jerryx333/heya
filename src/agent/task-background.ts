// Shared task background facts; the live directory supplies the same quiet state as Heya.
import type { DatabaseSync } from 'node:sqlite';
import { taskLogical } from '../store/index.ts';
import { BACKGROUND_MAX_AGE, backgroundItems } from './background.ts';
import { readTaskBackground } from '../computers/task-progress.ts';
import { isPeerMachine, peerMachine } from '../computers/machine.ts';
import { isQuiet } from '../computers/where.ts';
import type { ComputerRow } from '../computers/directory.ts';

const directories = new WeakMap<DatabaseSync, () => readonly ComputerRow[]>();
export function bindBackgroundComputers(db: DatabaseSync, rows: () => readonly ComputerRow[]): void {
  directories.set(db, rows);
}
export function taskBackgroundInDb(db: DatabaseSync, task: { id: number; status: string; machine?: string | null }, now: number, quiet = false) {
  if (!['running', 'idle'].includes(task.status)) return [];
  let items: ReturnType<typeof readTaskBackground>;
  if (isPeerMachine(task.machine)) {
    const rows = directories.get(db)?.();
    if (quiet || rows && isQuiet(rows.find(row => peerMachine(row.id) === task.machine), now)) return [];
    if (!db.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='background'").get()
      || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_away'").get()) return [];
    const row = db.prepare('SELECT s.peer,s.background FROM computer_task_steps s JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch WHERE s.task=?')
      .get(task.id) as { peer: string; background: string | null } | undefined;
    if (!row || task.machine !== peerMachine(row.peer)) return [];
    try { items = readTaskBackground(row.background, now); } catch { return []; }
  } else {
    const row = db.prepare("SELECT background FROM agent_sessions WHERE logical=? AND status!='ended' ORDER BY id DESC LIMIT 1")
      .get(taskLogical(task.id)) as { background: string | null } | undefined;
    items = backgroundItems(row?.background, now) ?? [];
  }
  return items.filter(item => now - item.startedAt < BACKGROUND_MAX_AGE).sort((a, b) => a.startedAt - b.startedAt)
    .map(({ kind, label, startedAt, service, activeAt, observedAt }) => ({ kind, label, startedAt, ...service === true ? { service } : {}, ...(activeAt === undefined ? {} : { activeAt }), ...(observedAt === undefined ? {} : { observedAt }) }));
}
