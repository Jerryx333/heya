import { isWindows } from '../platform/os.ts';
import { windowsPrivateFiles } from '../platform/windows-private.ts';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function fsyncDirectory(dir: string): void {
  if (isWindows) return;
  let fd: number | undefined;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'EISDIR', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}

// Exclusive temporary creation and rename replace a destination symlink itself,
// without opening its target. The caller owns and validates the directory.
export function atomicWritePrivate(path: string, content: string, dir = dirname(path)): void {
  if (isWindows) { windowsPrivateFiles.write(path, content); return; }
  const temporary = join(dir, `.tmp-${randomBytes(12).toString('hex')}`);
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, path);
    fsyncDirectory(dir);
  } finally {
    try { unlinkSync(temporary); } catch { /* Renamed, or never created. */ }
  }
}

export function protectDatabase(path: string): void {
  if (!isWindows || path === ':memory:') return;
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  windowsPrivateFiles.protect(dir, 0o700);
  for (const file of [path, path + '-wal', path + '-shm']) {
    if (existsSync(file)) windowsPrivateFiles.protect(file, 0o600);
  }
}
