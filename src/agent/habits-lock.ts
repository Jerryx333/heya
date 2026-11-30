import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

// Unique owner filenames make competing stale-lock reclaimers safe: only one can
// unlink that owner, and a later writer never reuses its filename (even with PID reuse).
export function habitsWriteLock(home: string): () => void {
  const directory = join(home, '.habits-write');
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch {
    try {
      if (!lstatSync(directory).isDirectory()) throw new Error();
      const entries = readdirSync(directory), owner = entries[0];
      const match = owner && /^pid-([1-9]\d*)-[a-f0-9]{24}$/.exec(owner);
      if (entries.length !== 1 || !match) throw new Error();
      try { process.kill(Number(match[1]), 0); throw new Error(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      unlinkSync(join(directory, owner!));
      rmdirSync(directory);
      mkdirSync(directory, { mode: 0o700 });
    } catch { throw new Error('habits-busy'); }
  }
  const owner = join(directory, `pid-${process.pid}-${randomBytes(12).toString('hex')}`);
  try { writeFileSync(owner, String(process.pid), { flag: 'wx', mode: 0o600 }); }
  catch { try { rmdirSync(directory); } catch { /* Keep unknown lock contents. */ } throw new Error('habits-busy'); }
  return () => { unlinkSync(owner); rmdirSync(directory); };
}
