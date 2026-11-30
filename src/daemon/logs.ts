import { closeSync, ftruncateSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';

export function logPaths(home: string): { out: string; err: string } {
  return { out: resolve(home, 'logs/daemon.out.log'), err: resolve(home, 'logs/daemon.err.log') };
}

export function relayLogPaths(home: string): { out: string; err: string } {
  return { out: resolve(home, 'logs/relay.out.log'), err: resolve(home, 'logs/relay.err.log') };
}

export function hcLogPaths(home: string): { out: string; err: string } {
  return { out: resolve(home, 'logs/hc.out.log'), err: resolve(home, 'logs/hc.err.log') };
}

export function rotateLog(path: string, maxBytes = 5 * 1024 * 1024, keepBytes = 1024 * 1024,
  now: () => Date = () => new Date()): void {
  let size: number;
  try { size = statSync(path).size; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (size <= maxBytes) return;
  const fd = openSync(path, 'r+');
  try {
    const buffer = Buffer.alloc(Math.min(size, keepBytes));
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, size - buffer.length + read);
      if (!count) break;
      read += count;
    }
    const bytes = buffer.subarray(0, read);
    const newline = bytes.indexOf(10);
    const tail = bytes.subarray(newline < 0 ? bytes.length : newline + 1);
    const output = Buffer.concat([Buffer.from(`[${now().toISOString()}] heya: log rotated, kept last ${tail.length} bytes\n`), tail]);
    ftruncateSync(fd, 0);
    let written = 0;
    while (written < output.length) written += writeSync(fd, output, written, output.length - written, written);
  } finally { closeSync(fd); }
}

export function rotateLogs(home: string): void {
  const { out, err } = logPaths(home);
  rotateLog(out);
  rotateLog(err);
  const hc = hcLogPaths(home);
  rotateLog(hc.out);
  rotateLog(hc.err);
}
