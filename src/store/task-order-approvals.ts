import type { DatabaseSync } from 'node:sqlite';
import { argsDigest } from './approval.ts';
import { effectiveOrderRisk, type TaskOrder } from './task-orders.ts';

export type DispatchOrder = TaskOrder & { dispatchCwd: string; dispatchPath: string };

// The export is checked separately against body (including its privacy-masked
// equivalent). The dispatch cwd is bound separately; other arguments and export
// paths are not approval identities.
export function orderDigest(order: TaskOrder): string {
  return argsDigest({ risk: order.risk, body: order.body, doing: order.doing,
    notDoing: order.notDoing, context: order.context, acceptance: order.acceptance });
}
const exists = (db: DatabaseSync): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_order_approvals'").get();
export function bindOrderApproval(db: DatabaseSync, orders: DispatchOrder[], approvalId: string): void {
  if (!orders.length) return;
  db.exec(`CREATE TABLE IF NOT EXISTS task_order_approvals (
    taskId INTEGER NOT NULL, orderId INTEGER NOT NULL, version INTEGER NOT NULL, digest TEXT NOT NULL,
    approvalId TEXT NOT NULL, granted INTEGER NOT NULL DEFAULT 0, cwd TEXT,
    PRIMARY KEY (taskId,orderId,version,digest))`);
  if (!db.prepare('PRAGMA table_info(task_order_approvals)').all().some(column => column.name === 'cwd'))
    db.exec('ALTER TABLE task_order_approvals ADD COLUMN cwd TEXT');
  // Invalidate in the same transaction as every local or remote close/stop.
  // Reopening clears closedAt, so that timestamp alone cannot revoke a grant.
  db.exec(`CREATE TRIGGER IF NOT EXISTS task_order_approvals_close AFTER UPDATE OF status ON agent_tasks
    WHEN NEW.status IN ('closed','stopped') BEGIN DELETE FROM task_order_approvals WHERE taskId=NEW.id; END`);
  for (const order of orders) db.prepare(`INSERT INTO task_order_approvals(taskId,orderId,version,digest,approvalId,cwd) VALUES (?,?,?,?,?,?)
    ON CONFLICT(taskId,orderId,version,digest) DO UPDATE SET approvalId=excluded.approvalId,cwd=excluded.cwd,granted=0`)
    .run(order.taskId, order.id, order.version, orderDigest(order), approvalId, order.dispatchCwd);
}
// Consuming the command approval happens before dispatch revalidation. Only
// successful revalidation grants reuse; a later card replaces the earlier one.
export function grantOrderApproval(db: DatabaseSync, approvalId: string, orders: DispatchOrder[]): boolean {
  if (exists(db)) db.prepare("UPDATE task_order_approvals SET granted=1 WHERE approvalId=? AND EXISTS (SELECT 1 FROM approvals WHERE id=? AND status='used')").run(approvalId, approvalId);
  if (!orders.every(order => approvedOrder(db, order) === approvalId)) return false;
  for (const order of orders) if (effectiveOrderRisk(order) !== order.risk)
    db.prepare('UPDATE task_orders SET riskFloor=risk WHERE id=? AND taskId=? AND version=?').run(order.id, order.taskId, order.version);
  return true;
}
export function approvedOrder(db: DatabaseSync, order: DispatchOrder): string | undefined {
  if (!exists(db) || !db.prepare('PRAGMA table_info(task_order_approvals)').all().some(column => column.name === 'cwd')) return;
  // Command approval history is pruned after 90 days; the work-order permission
  // lasts for this version until task close, independently of history retention.
  const row = db.prepare(`SELECT approvalId FROM task_order_approvals
    WHERE taskId=? AND orderId=? AND version=? AND digest=? AND cwd=? AND granted=1
      AND EXISTS (SELECT 1 FROM agent_tasks WHERE id=taskId AND status IN ('running','idle'))`)
    .get(order.taskId, order.id, order.version, orderDigest(order), order.dispatchCwd);
  return row ? String(row.approvalId) : undefined;
}
