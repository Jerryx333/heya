import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { isWindows } from './os.ts';

export class PrivateFilePermissionsError extends Error {}

export function readPrivateFile(path: string, limit: number, checkRealPath = false, windows = isWindows, ownerWriteOnly = false): string {
  // Windows has no O_NOFOLLOW. Reject redirected paths before opening and
  // verify the opened file against the non-following lookup below.
  const parent = dirname(path);
  if (windows && (!lstatSync(parent).isDirectory() || lstatSync(path).isSymbolicLink())) throw new Error('密钥路径重定向');
  if (checkRealPath && realpathSync(path) !== path) throw new Error('密钥路径重定向');
  const fd = openSync(path, windows ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > limit || stat.nlink !== 1n) throw new Error('密钥文件无效');
    if (ownerWriteOnly && !windows && (stat.uid !== BigInt(process.geteuid!()) || (stat.mode & 0o022n) !== 0n))
      throw new PrivateFilePermissionsError();
    if (windows) {
      const entry = lstatSync(path, { bigint: true });
      if (!lstatSync(parent).isDirectory() || !entry.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino
        || (checkRealPath && realpathSync(path) !== path)) throw new Error('密钥路径已变化');
    }
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const length = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (length === 0) break;
      offset += length;
    }
    if (offset > limit) throw new Error('密钥文件超出大小上限');
    return buffer.toString('utf8', 0, offset);
  } finally {
    closeSync(fd);
  }
}
