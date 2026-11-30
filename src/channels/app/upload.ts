import { privateFiles } from '../../platform/index.ts';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { open, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';

export const DISK_RESERVE = 5 * 1024 ** 3;
export type Upload = { path: string; size: number; sha256: string; head: Buffer };
export class UploadError extends Error {
  status: number;
  retryAfter?: number;
  constructor(status: number, code: string, retryAfter?: number) { super(code); this.status = status; if (retryAfter !== undefined) this.retryAfter = retryAfter; }
}
export async function receiveUpload(req: IncomingMessage, directory: string, options: {
  idleMs?: number; freeSpace?: (directory: string) => Promise<number>;
} = {}): Promise<Upload> {
  const length = req.headers['content-length'];
  if (length === undefined) throw new UploadError(411, 'length-required');
  if (!/^[0-9]+$/.test(length) || !Number.isSafeInteger(Number(length))) throw new UploadError(400, 'invalid');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Invalid inbox directory');
  privateFiles.protect(directory, 0o700);
  const freeSpace = options.freeSpace ?? (async path => { const s = await statfs(path); return s.bavail * s.bsize; });
  if (await freeSpace(directory) - Number(length) < DISK_RESERVE) throw new UploadError(507, 'disk-full');
  const path = join(directory, `.upload-${randomBytes(16).toString('hex')}`);
  const file = await open(path, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0, head = Buffer.alloc(0);
  const timer = setTimeout(() => req.destroy(), options.idleMs ?? 30_000);
  timer.unref();
  // Reset on arrival, including while a disk write applies backpressure.
  const touch = () => timer.refresh();
  req.on('data', touch);
  try {
    for await (const chunk of req) {
      const bytes = chunk as Buffer;
      hash.update(bytes); size += bytes.length;
      if (head.length < 12) head = Buffer.concat([head, bytes.subarray(0, 12 - head.length)]);
      await file.writeFile(bytes);
    }
    if (size !== Number(length)) throw new UploadError(400, 'invalid');
    if (await freeSpace(directory) < DISK_RESERVE) throw new UploadError(507, 'disk-full');
    return { path, size, head, sha256: hash.digest('hex') };
  } catch (error) {
    await unlink(path).catch(() => {});
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw new UploadError(507, 'disk-full');
    throw error;
  } finally { clearTimeout(timer); req.off('data', touch); await file.close(); }
}
