import { appendFileSync, closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Store } from '../store/index.ts';
import { orderAttachmentDigest, orderAttachmentRecord, recordOrderAttachment } from '../store/order-attachments.ts';
import { taskOrders } from '../store/task-orders.ts';
import { orderRuns } from '../store/task-order-runs.ts';

// Export the previous run through the daemon, just like the order itself.
// Exclusive creation prevents overwriting a user's file or following a symlink.
const LIMIT = 200_000; // aiw read_attachments: decimal bytes, not KiB.
function readOutput(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('order-attachment-invalid');
    if (stat.size > LIMIT) throw new Error('order-attachment-large');
    const buffer = Buffer.alloc(LIMIT + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) {
        const body = buffer.subarray(0, length);
        if (body.includes(0)) throw new Error('order-attachment-binary');
        try { new TextDecoder('utf-8', { fatal: true }).decode(body); }
        catch { throw new Error('order-attachment-encoding'); }
        return body;
      }
      length += count;
    }
    throw new Error('order-attachment-large');
  } finally { closeSync(fd); }
}
const digest = (body: Buffer) => createHash('sha256').update(body).digest('hex');
const canonical = (path: string) => join(realpathSync(dirname(path)), basename(path));
const exportPath = (cwd: string, orderId: number, runId: number) => join(cwd, `.heya-order-${orderId}-run-${runId}.md`);
function excludeExports(cwd: string): void {
  const result = spawnSync('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 5000 });
  if (result.status === 128) return; // A plain working directory has no Git exclude file.
  if (result.error || result.status !== 0) throw new Error('order-attachment-exclude');
  const path = join(result.stdout.trim(), 'info', 'exclude');
  let before = '';
  try { before = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('order-attachment-exclude'); }
  if (before.split(/\r?\n/).includes('.heya-order-*')) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${before && !before.endsWith('\n') ? '\n' : ''}.heya-order-*\n`);
}
function exportBody(store: Store, taskId: number, path: string, body: Buffer, orderId: number, runId: number): string {
  const key = canonical(path), hash = digest(body), before = orderAttachmentDigest(store.db, taskId, key);
  if (before && before !== hash) throw new Error('order-attachment-changed');
  excludeExports(dirname(path));
  try { writeFileSync(path, body, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !readOutput(path).equals(body)) throw new Error('order-attachment-write');
  }
  recordOrderAttachment(store.db, taskId, key, hash, orderId, runId);
  return path;
}
export function orderAttachment(store: Store, taskId: number, cwd: string, orderId: number, run: { id: number; run: string }): string {
  return exportBody(store, taskId, exportPath(cwd, orderId, run.id), readOutput(join(run.run, 'output.md')), orderId, run.id);
}
export function copyOrderAttachment(store: Store, taskId: number, source: string, cwd: string): string | undefined {
  if (!/^\.heya-order-\d+-run-\d+\.md$/.test(basename(source))) return;
  const key = canonical(source), record = orderAttachmentRecord(store.db, taskId, key);
  if (!record?.orderId || !record.runId || key !== exportPath(dirname(key), record.orderId, record.runId)
    || !taskOrders(store.db, taskId).some(order => order.id === record.orderId)
    || !orderRuns(store.db, record.orderId).some(run => run.id === record.runId)) return;
  const body = readOutput(source);
  if (digest(body) !== record.digest) throw new Error('order-attachment-changed');
  return exportBody(store, taskId, exportPath(realpathSync(cwd), record.orderId, record.runId), body, record.orderId, record.runId);
}
