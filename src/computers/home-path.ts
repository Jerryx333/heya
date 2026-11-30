import { homedir } from 'node:os';
import { isAbsolute, relative } from 'node:path';

// A task directory under the owner's home, said relative to it: the other computer's home differs.
export function homeRelative(cwd: string): { home?: string } {
  const rel = relative(homedir(), cwd);
  // heya's own directories (the tasks directory) are each computer's own.
  return rel && !rel.startsWith('..') && !rel.startsWith('.heya') && !isAbsolute(rel) ? { home: rel } : {};
}
