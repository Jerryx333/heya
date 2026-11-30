import type { DatabaseSync, StatementSync } from 'node:sqlite';

// The directory lock's two records (docs/design/tasks.md「同一目录同时只让一个任务改」,
//): which tasks never take the lock, and which wait for it now.
// Their own tables, made on first use, so the store's schema and its code-only
// rollback stay as they are (as task-marks.ts).
//
// task_dir_free: 'ro' a task that only reads (`heya task start --ro`, research,
// a project's description); 'worktree' one that works in a worktree of its own
// beside its registered directory (`--worktree`).
// task_dir_waits: written by the daemon's DirLock only, read by the App; what
// the task waits for, so Heya shows 「等目录」 and who holds it. Kept over a
// daemon restart, so the queue keeps its order.
export type DirFree = 'ro' | 'worktree';
export const DIR_FREE: readonly DirFree[] = ['ro', 'worktree'];
// `background`: the task's turn is over, but work it left running goes on there.
export type DirHolder = { kind: 'task'; task: number; title: string; queued?: true; background?: true } | { kind: 'aiw'; seat: string };
export type DirWait = { root: string; since: number; holder: DirHolder };

type Statements = { free: StatementSync; setFree: StatementSync; wait: StatementSync; waits: StatementSync; setWait: StatementSync; endWait: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec(`CREATE TABLE IF NOT EXISTS task_dir_free (taskId INTEGER PRIMARY KEY, why TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_dir_waits (taskId INTEGER PRIMARY KEY, root TEXT NOT NULL, since INTEGER NOT NULL, holder TEXT NOT NULL)`);
    found = {
      free: db.prepare('SELECT why FROM task_dir_free WHERE taskId=?'),
      setFree: db.prepare('INSERT OR REPLACE INTO task_dir_free(taskId,why) VALUES (?,?)'),
      wait: db.prepare('SELECT root, since, holder FROM task_dir_waits WHERE taskId=?'),
      waits: db.prepare('SELECT taskId, root, since, holder FROM task_dir_waits'),
      setWait: db.prepare('INSERT OR REPLACE INTO task_dir_waits(taskId,root,since,holder) VALUES (?,?,?,?)'),
      endWait: db.prepare('DELETE FROM task_dir_waits WHERE taskId=?'),
    };
    made.set(db, found);
  }
  return found;
}

export function taskDirFree(db: DatabaseSync, taskId: number): DirFree | undefined {
  const why = (statements(db).free.get(taskId) as { why: string } | undefined)?.why;
  return DIR_FREE.find(value => value === why);
}
export function setTaskDirFree(db: DatabaseSync, taskId: number, why: DirFree): void {
  statements(db).setFree.run(taskId, why);
}

const holderOf = (text: string): DirHolder | undefined => {
  try {
    const value = JSON.parse(text) as DirHolder;
    return value?.kind === 'task' && Number.isSafeInteger(value.task) && typeof value.title === 'string' || value?.kind === 'aiw' && typeof value.seat === 'string' ? value : undefined;
  } catch { return undefined; }
};
type Row = { taskId: number; root: string; since: number; holder: string };
export function taskDirWait(db: DatabaseSync, taskId: number): DirWait | undefined {
  const row = statements(db).wait.get(taskId) as Omit<Row, 'taskId'> | undefined, holder = row && holderOf(row.holder);
  return row && holder ? { root: row.root, since: row.since, holder } : undefined;
}
export function taskDirWaits(db: DatabaseSync): Map<number, DirWait> {
  const waits = new Map<number, DirWait>();
  for (const row of statements(db).waits.all() as Row[]) {
    const holder = holderOf(row.holder);
    if (holder) waits.set(row.taskId, { root: row.root, since: row.since, holder });
  }
  return waits;
}
export function setTaskDirWait(db: DatabaseSync, taskId: number, wait: DirWait | undefined): void {
  const s = statements(db);
  if (wait) s.setWait.run(taskId, wait.root, wait.since, JSON.stringify(wait.holder)); else s.endWait.run(taskId);
}
