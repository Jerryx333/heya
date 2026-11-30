import type { Store } from './index.ts';
import { redactValue } from '../security/redact.ts';

// Visibility is separate from request state: audit/history keeps every original row.
// The owner's queue after ■ (docs/design.md「 实现方案」): a request the
// owner took back stays as `withdrawn`; a held session waits for the owner.
// Older code looks only for queued, sending and sent rows, and never reads the holds.
export function ensureTaskUndo(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS task_undo_hidden (requestId TEXT PRIMARY KEY, task INTEGER NOT NULL, undoneAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS task_undo_forks (sessionRow INTEGER PRIMARY KEY, source TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_undo_sessions (sessionRow INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS task_undo_cuts (task INTEGER NOT NULL, firstAt INTEGER NOT NULL, lastAt INTEGER NOT NULL);`);
}
export function hiddenRequest(store: Store, requestId: string): boolean {
  return store.prepare('SELECT 1 FROM task_undo_hidden WHERE requestId=?').get(requestId) !== undefined;
}
// The owner's message an undo took back: its images and files go back to the box, free to be sent again
// (as a withdrawn queued message's do, task-routes.ts queue-withdraw). The turn may be days old: usedAt
// becomes the undo's time, so they keep an unused upload's day from now, not from when they were sent.
export function releaseUndoneAttachments(store: Store, requestId: string, now: number): { attachments: unknown[]; files?: { id: string; name: string; size: number }[] } {
  const fields = store.attachmentFields(store.requestAttachmentIds(requestId), true);
  store.prepare('UPDATE app_attachments SET usedBy=NULL,usedAt=? WHERE usedBy=?').run(now, requestId);
  return redactValue(fields);
}
// What went back to a box belongs to the device whose box it went to: the owner may send from the
// iPhone and take it back on the Mac, and only the uploading device may send an attachment.
export function handAttachmentsTo(store: Store, deviceId: string, result: { attachments?: unknown[]; files?: { id: string }[] }): void {
  const update = store.prepare("UPDATE app_attachments SET deviceId=? WHERE id=? AND direction='in' AND usedBy IS NULL");
  for (const id of [...(result.attachments ?? []), ...(result.files ?? []).map(file => file.id)]) if (typeof id === 'string') update.run(deviceId, id);
}
