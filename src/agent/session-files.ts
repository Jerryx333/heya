import { readFileSync, statSync } from 'node:fs';
import { privateFiles } from '../platform/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';

// Atomically write a 0600 file; unchanged content is left alone.
export function writePrivate(directory: string, path: string, content: string): void {
  let previous: string | undefined;
  try { previous = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (previous === content) { privateFiles.protect(path, 0o600); return; }
  atomicWritePrivate(path, content, directory);
}

// Read errors other than a missing file leave the resume ID intact.
export function transcriptMissing(path: string): boolean {
  try { statSync(path); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}
