import type { DatabaseSync, StatementSync } from 'node:sqlite';

// The worktrees heya made for tasks whose repository another task or dispatch held
// (docs/design/tasks.md「同仓库被占时自动开工作树」,, /). Only what
// is written here is ever removed: never a worktree made by hand or by aiw. Its own
// table, made on first use, so the store's schema and its code-only rollback stay as
// they are (as task-dir-lock.ts).
//
// `root`: the repository's main work tree the task was registered in; `cwd`: the
// task's directory before it moved (a subdirectory of root, or root); `base`: the
// branch root was on (null when detached) and `baseHead` its commit then.
// `removedAt`: when heya stopped looking after it (moved into its trash, found gone, or no longer
// the worktree heya made); null while kept. `trash`: where it went in the trash, if it was moved there.
export type TaskWorktree = {
  taskId: number; path: string; branch: string; root: string; cwd: string;
  base: string | null; baseHead: string; createdAt: number; told: number; removedAt: number | null; trash: string | null;
};

type Statements = { get: StatementSync; all: StatementSync; add: StatementSync; told: StatementSync; removed: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec(`CREATE TABLE IF NOT EXISTS task_worktrees (taskId INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, branch TEXT NOT NULL,
        root TEXT NOT NULL, cwd TEXT NOT NULL, base TEXT, baseHead TEXT NOT NULL, createdAt INTEGER NOT NULL,
        told INTEGER NOT NULL DEFAULT 0, removedAt INTEGER, trash TEXT)`);
    found = {
      get: db.prepare('SELECT * FROM task_worktrees WHERE taskId=?'),
      all: db.prepare('SELECT * FROM task_worktrees ORDER BY taskId'),
      add: db.prepare('INSERT OR REPLACE INTO task_worktrees(taskId,path,branch,root,cwd,base,baseHead,createdAt) VALUES (?,?,?,?,?,?,?,?)'),
      told: db.prepare('UPDATE task_worktrees SET told=1 WHERE taskId=?'),
      removed: db.prepare('UPDATE task_worktrees SET removedAt=?, trash=? WHERE taskId=? AND removedAt IS NULL'),
    };
    made.set(db, found);
  }
  return found;
}

export function taskWorktree(db: DatabaseSync, taskId: number): TaskWorktree | undefined {
  return statements(db).get.get(taskId) as TaskWorktree | undefined;
}
export function taskWorktrees(db: DatabaseSync): TaskWorktree[] {
  return statements(db).all.all() as TaskWorktree[];
}
export function addTaskWorktree(db: DatabaseSync, row: Omit<TaskWorktree, 'told' | 'removedAt' | 'trash'>): void {
  statements(db).add.run(row.taskId, row.path, row.branch, row.root, row.cwd, row.base, row.baseHead, row.createdAt);
}
// The task's session has been told it works in this worktree.
export function setTaskWorktreeTold(db: DatabaseSync, taskId: number): void { statements(db).told.run(taskId); }
export function setTaskWorktreeRemoved(db: DatabaseSync, taskId: number, at: number, trash: string | null): void {
  statements(db).removed.run(at, trash, taskId);
}
