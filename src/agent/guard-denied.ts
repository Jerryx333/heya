import { closeSync, constants, fstatSync, ftruncateSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { privateFiles } from '../platform/index.ts';

const LIMIT = 1024 * 1024;

export function logGuardDenied(home: string | undefined, reason: string, tool: unknown, token: string | undefined): void {
  if (!home) return;
  const name = typeof tool === 'string' && /^[a-zA-Z0-9_:-]{1,128}$/.test(tool) && !(token && tool.includes(token)) ? tool : '-';
  try {
    const agent = join(home, 'agent');
    mkdirSync(agent, { recursive: true, mode: 0o700 });
    privateFiles.protect(agent, 0o700);
    const path = join(agent, 'guard-denied.log');
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return;
      privateFiles.protect(path, 0o600);
      const line = `${new Date().toISOString()} ${reason} ${name}\n`;
      if (stat.size + line.length > LIMIT) ftruncateSync(fd, 0);
      writeSync(fd, line);
    } finally { closeSync(fd); }
  } catch { /* Diagnostics never change the decision. */ }
}
