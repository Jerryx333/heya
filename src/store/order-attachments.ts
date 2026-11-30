import type { DatabaseSync } from 'node:sqlite';

type Attachment = { digest: string; orderId: number | null; runId: number | null };
// Integrity ledger, not authentication against sessions that can write heya.db.
export function recordOrderAttachment(db: DatabaseSync, taskId: number, path: string, digest: string, orderId: number, runId: number): void {
  db.exec(`CREATE TABLE IF NOT EXISTS task_order_attachments (
    taskId INTEGER NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL, orderId INTEGER, runId INTEGER, PRIMARY KEY(taskId,path))`);
  const columns = db.prepare('PRAGMA table_info(task_order_attachments)').all() as { name: string }[];
  for (const name of ['orderId', 'runId']) if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE task_order_attachments ADD COLUMN ${name} INTEGER`);
  const before = orderAttachmentDigest(db, taskId, path);
  if (before && before !== digest) throw new Error('order-attachment-changed');
  db.prepare(`INSERT INTO task_order_attachments(taskId,path,digest,orderId,runId) VALUES(?,?,?,?,?)
    ON CONFLICT(taskId,path) DO UPDATE SET orderId=excluded.orderId,runId=excluded.runId`).run(taskId, path, digest, orderId, runId);
}
export function orderAttachmentRecord(db: DatabaseSync, taskId: number, path: string): Attachment | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_order_attachments' AND type='table'").get()) return;
  return db.prepare('SELECT * FROM task_order_attachments WHERE taskId=? AND path=?').get(taskId, path) as Attachment | undefined;
}
export function orderAttachmentDigest(db: DatabaseSync, taskId: number, path: string): string | undefined {
  return orderAttachmentRecord(db, taskId, path)?.digest;
}
