import { appendFileSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { protectStateDirectory, privateFiles } from '../platform/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';

export const windowsServiceLogPath = (home: string) => join(home, 'logs', 'windows-service.log');

export function openWindowsServiceLog(home: string, limit = 5 * 1024 * 1024) {
  const path = windowsServiceLogPath(home);
  const files = [path, path + '.1', path + '.2'];
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  protectStateDirectory(dirname(path));
  const lengths = files.map(file => {
    let stat;
    try { stat = lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Windows 服务日志路径无效');
    privateFiles.protect(file, 0o600);
    return stat.size;
  });
  let size = lengths[0]!;
  return (text: string) => {
    let bytes = Buffer.from(text);
    while (bytes.length) {
      if (size >= limit) {
        rmSync(files[2]!, { force: true });
        try { renameSync(files[1]!, files[2]!); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        renameSync(path, files[1]!);
        size = 0;
      }
      if (!size) atomicWritePrivate(path, '');
      const chunk = bytes.subarray(0, limit - size);
      appendFileSync(path, chunk);
      size += chunk.length;
      bytes = bytes.subarray(chunk.length);
    }
  };
}
