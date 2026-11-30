import type { DatabaseSync } from 'node:sqlite';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { TaskOrder } from './task-orders.ts';

// Explicit purpose wins; unregistered commands keep the legacy mode/role rule.
export const dispatchNeedsReview = (review: boolean | undefined, legacy = false): boolean => review ?? legacy;
const exists = (db: DatabaseSync) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_pick_intents'").get();
const digest = (argv: readonly string[]) => createHash('sha256').update(JSON.stringify(argv)).digest('hex');

// Additive, lazy migration, like task_order_runs: old databases have no intents.
export function clearPickIntents(db: DatabaseSync, order: TaskOrder, dir: string): void {
  db.exec(`CREATE TABLE IF NOT EXISTS task_pick_intents (
    taskId INTEGER NOT NULL, orderId INTEGER NOT NULL, version INTEGER NOT NULL,
    cwd TEXT NOT NULL, seat TEXT NOT NULL, config TEXT NOT NULL, command TEXT NOT NULL,
    review INTEGER NOT NULL CHECK(review IN (0,1)),
    PRIMARY KEY(taskId,orderId,version,cwd,seat,config,command))`);
  // A new pick supersedes the old recommendation even if it returns no commands.
  db.prepare('DELETE FROM task_pick_intents WHERE taskId=? AND orderId=? AND cwd=?')
    .run(order.taskId, order.id, realpathSync(dir));
}
export function recordPickIntent(db: DatabaseSync, order: TaskOrder, dir: string, seat: string,
  config: string, argv: readonly string[], review: boolean): void {
  db.prepare(`INSERT INTO task_pick_intents(taskId,orderId,version,cwd,seat,config,command,review)
    VALUES (?,?,?,?,?,?,?,?)`).run(order.taskId, order.id, order.version, realpathSync(dir), seat, config, digest(argv), Number(review));
}
export function pickIntent(db: DatabaseSync, order: TaskOrder, dir: string, seat: string,
  config: string, argv: readonly string[]): boolean | undefined {
  if (!exists(db)) return;
  let cwd: string;
  try { cwd = realpathSync(dir); } catch { return; }
  const row = db.prepare(`SELECT review FROM task_pick_intents
    WHERE taskId=? AND orderId=? AND version=? AND cwd=? AND seat=? AND config=? AND command=?`)
    .get(order.taskId, order.id, order.version, cwd, seat, config, digest(argv));
  return row ? row.review === 1 : undefined;
}
