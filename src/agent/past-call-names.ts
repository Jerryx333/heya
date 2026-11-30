import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { personalConfig } from '../config/personal.ts';
import { atomicWritePrivate } from '../store/atomic.ts';

export function pastCallNames(home: string): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(join(home, 'past-call-names.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 16_000) return [];
    const names: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)));
    if (!Array.isArray(names) || names.length > 20) return [];
    for (const name of names) { if (typeof name !== 'string') return []; personalConfig({ callName: name }); }
    return names;
  } catch { return []; }
  finally { if (fd !== undefined) closeSync(fd); }
}
// Save before switching config so a crash cannot leave the previous name unprotected.
export function rememberCallName(home: string, name: string | undefined): void {
  if (!name) return;
  personalConfig({ callName: name });
  const names = [...pastCallNames(home).filter(old => old !== name), name].slice(-20);
  atomicWritePrivate(join(home, 'past-call-names.json'), JSON.stringify(names));
}
