// Tasks the owner started on a computer named in New task's 电脑: a table of its own, made on first use.
// Such a task runs there or not at all: when that computer refuses it after all (computers/handoff.ts takeBack),
// it stops and says so instead of running here (「选了就固定在那台，开不了明说，不悄悄换台」).
import type { DatabaseSync } from 'node:sqlite';

export type TaskPin = { taskId: number; computer: string; name: string; createdAt: number; refused: string | null; refusedAt: number | null };

// Looked up each time, never cached: the table is first made inside the transaction that creates a task, and a
// rollback takes it away again (codex-sol review).
const exists = (db: DatabaseSync): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_pins'").get();
const table = (db: DatabaseSync): void => {
  db.exec('CREATE TABLE IF NOT EXISTS task_pins (taskId INTEGER PRIMARY KEY, computer TEXT NOT NULL, name TEXT NOT NULL, createdAt INTEGER NOT NULL, refused TEXT, refusedAt INTEGER)');
};

export function setTaskPin(db: DatabaseSync, taskId: number, computer: string, name: string, now: number): void {
  table(db);
  db.prepare('INSERT INTO task_pins(taskId,computer,name,createdAt) VALUES (?,?,?,?)').run(taskId, computer, name, now);
}

export function taskPin(db: DatabaseSync, taskId: number): TaskPin | undefined {
  if (!exists(db)) return undefined;
  return db.prepare('SELECT taskId, computer, name, createdAt, refused, refusedAt FROM task_pins WHERE taskId=?').get(taskId) as TaskPin | undefined;
}

export function refuseTaskPin(db: DatabaseSync, taskId: number, reason: string, now: number): void {
  if (!exists(db)) return;
  db.prepare('UPDATE task_pins SET refused=?, refusedAt=? WHERE taskId=? AND refused IS NULL').run(reason, now, taskId);
}
