import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { isDarwin, unixSocketPathMaxBytes } from '../../platform/os.ts';

export function clearSocketACL(path: string): void {
  if (!isDarwin) return;
  try {
    execFileSync('/bin/chmod', ['-N', path], { stdio: 'ignore' });
    const listing = execFileSync('/bin/ls', ['-lde', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { LC_ALL: 'C' } });
    if (!/^[-ds][rwxStTs-]{9}(?:@| )/.test(listing) || /^\s*\d+:/m.test(listing)) throw new Error('acl');
  } catch { throw new Error('acl'); }
}

export async function listenUnix(server: Server, path: string, log: (line: string) => void, kind: 'relay' | 'local', clearACL = clearSocketACL): Promise<() => void> {
  const dir = dirname(path);
  if (Buffer.byteLength(path) > unixSocketPathMaxBytes) throw new Error('path-too-long');
  try { mkdirSync(dir, { mode: 0o700 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // Only this listener uses the directory: tighten it when it is ours (a plain mkdir leaves 0755).
  const owned = lstatSync(dir);
  if (owned.isDirectory() && owned.uid === process.getuid?.()) chmodSync(dir, 0o700);
  const directory = lstatSync(dir);
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o7077) !== 0) {
    throw new Error('unsafe-run-directory');
  }
  clearACL(dir);
  const stale = lstatSync(path, { throwIfNoEntry: false });
  if (stale && !stale.isSocket()) throw new Error('path-not-a-socket');
  if (stale) unlinkSync(path);
  // Staging directories a killed daemon left behind (the daemon holds its instance lock here).
  for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory() && new RegExp(`^\\.${kind[0]}[A-Za-z0-9]{6}$`).test(entry.name)) rmSync(join(dir, entry.name), { recursive: true, force: true });

  // Node unlinks the bound path on close. Bind in a private staging directory
  // and publish a link so only our inode check can remove the public path.
  const staging = mkdtempSync(join(dir, `.${kind[0]}`));
  const bound = join(staging, 's');
  const cleanup = () => { try { rmSync(bound, { force: true }); rmdirSync(staging); } catch (error) {
    log(`app http: ${kind} staging cleanup failed (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`);
  } };
  try {
    if (Buffer.byteLength(bound) > unixSocketPathMaxBytes) throw new Error('path-too-long');
    clearACL(staging);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(bound, () => { server.off('error', reject); resolve(); });
    });
    chmodSync(bound, 0o600);
    clearACL(bound);
    const created = lstatSync(bound, { bigint: true });
    linkSync(bound, path);
    return () => {
      try {
        const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (current?.isSocket() && current.dev === created.dev && current.ino === created.ino) unlinkSync(path);
      } finally { cleanup(); }
    };
  } catch (error) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    cleanup();
    throw error;
  }
}
