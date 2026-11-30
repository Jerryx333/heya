import { existsSync, statSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export class AlreadyRunningError extends Error {
  constructor() { super('daemon already running'); }
}
export class LockReplacedError extends Error {
  constructor() { super('daemon lock file replaced; stopping'); }
}
/** A SELECT requests a shared OS lock without modifying the ownership database. */
export function lockHeld(path: string): boolean {
  if (!existsSync(path)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
    return false;
  } catch (error) {
    const code = (error as { errcode?: number }).errcode;
    if (code === 5 || code === 6) return true;
    if (code === 26 || (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  } finally { db?.close(); }
}
function exclusive(path: string): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS ownership (singleton INTEGER PRIMARY KEY CHECK(singleton=1), pid INTEGER);
      INSERT OR REPLACE INTO ownership VALUES (1, ${process.pid}); COMMIT;`);
    return db;
  } catch (error) {
    db?.close();
    const code = (error as { errcode?: number }).errcode;
    if (code === 5 || code === 6) throw new AlreadyRunningError();
    throw error;
  }
}

/** Never unlink either inode. The stable guard serializes legacy-file repair too. */
export function acquireLock(path: string, afterLock?: (file: string) => void): (() => void) & { intact(): boolean } {
  const identities = new Map<string, ReturnType<typeof identity>>();
  function identity(file: string) { const { dev, ino } = statSync(file, { bigint: true }); return { dev, ino }; }
  function checked(file: string) {
    // Create absent paths without truncating existing ownership files.
    closeSync(openSync(file, 'a', 0o600));
    const before = identity(file);
    const connection = exclusive(file);
    try {
      afterLock?.(file);
      const after = identity(file);
      if (before.dev !== after.dev || before.ino !== after.ino) throw new LockReplacedError();
      identities.set(file, after);
      return connection;
    } catch (error) {
      connection.close();
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new LockReplacedError();
      throw error;
    }
  }
  let guard: DatabaseSync | undefined;
  const deadline = performance.now() + 1_000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  // SQLite's first-open schema probes can briefly make both contenders busy.
  // Give transient busy a bounded admission window; jitter prevents contenders
  // from repeatedly reopening in step. A persistent holder exhausts the window.
  // Retry admission only, never remove or replace a locked inode.
  while (!guard) {
    try { guard = checked(path + '.guard'); }
    catch (error) {
      if (!(error instanceof AlreadyRunningError)) throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw error;
      // Synchronous startup API: no SQLite busy wait, at most one second of
      // admission retries (including sleeps), using a monotonic deadline.
      Atomics.wait(sleeper, 0, 0, Math.min(remaining, 10 + Math.random() * 40));
    }
  }
  let db: DatabaseSync;
  try {
    try { db = checked(path); }
    catch (error) {
      if ((error as { errcode?: number }).errcode !== 26) throw error;
      // All holders own the guard first; no live holder can be using this file.
      writeFileSync(path, '', { mode: 0o600 });
      db = checked(path);
    }
  } catch (error) { guard.close(); throw error; }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try { db.close(); } finally { guard.close(); }
  };
  release.intact = () => [path, path + '.guard'].every(file => {
    try { const stat = statSync(file, { bigint: true }); return stat.dev === identities.get(file)!.dev && stat.ino === identities.get(file)!.ino; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  });
  try { if (!release.intact()) throw new LockReplacedError(); }
  catch (error) { release(); throw error; }
  return release;
}
