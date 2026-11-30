import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { reportTaskTier } from '../store/task-tiers.ts';

export type TaskTierGit = { root: string; head: string; baseline?: Record<string, string> };

// Stop's planleft socket has a 1500 ms budget. Bound each Git read and
// give the separate worktree fingerprint pass another 350 ms.
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args], {
    encoding: 'utf8', timeout: 350, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function dirtyPaths({ root, head }: TaskTierGit): Set<string> {
  const diff = git(root, 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', head, '--');
  const status = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames');
  return new Set([...diff.split('\0').filter(Boolean), ...status.split('\0').filter(Boolean).map(entry => entry.slice(3))]);
}

function fingerprints(root: string, paths: Iterable<string>): Record<string, string> {
  const deadline = performance.now() + 350;
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const directories = new Map<string, boolean>();
  const result: Record<string, string> = Object.create(null);
  for (const path of paths) {
    if (performance.now() >= deadline) throw new Error('worktree fingerprint timeout');
    const file = join(root, path);
    const parent = dirname(file);
    try {
      // A tracked directory can have been replaced by a symlink. Do not
      // read a path through that symlink, even when Git lists its old children.
      if (!directories.has(parent)) {
        const real = realpathSync(parent);
        directories.set(parent, real === parent && (real === root || real.startsWith(root.endsWith(sep) ? root : root + sep)));
      }
      if (!directories.get(parent)) {
        result[path] = 'deleted';
        continue;
      }
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) {
        result[path] = 'link:' + createHash('sha256').update(readlinkSync(file, { encoding: 'buffer' })).digest('hex');
      } else if (stat.isFile()) {
        const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const opened = fstatSync(fd);
          if (!opened.isFile()) throw new Error('worktree file type changed');
          const hash = createHash('sha256');
          let length: number;
          while ((length = readSync(fd, buffer)) > 0) {
            if (performance.now() >= deadline) throw new Error('worktree fingerprint timeout');
            hash.update(buffer.subarray(0, length));
          }
          result[path] = `file:${opened.mode & 0o111}:${hash.digest('hex')}`;
        } finally {
          closeSync(fd);
        }
      } else {
        result[path] = `type:${stat.mode}`;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      result[path] = 'deleted';
    }
  }
  return result;
}

export function taskTierGit(cwd: string): TaskTierGit | undefined {
  if (!cwd.startsWith('/')) return;
  try {
    const root = realpathSync(git(cwd, 'rev-parse', '--show-toplevel').replace(/\n$/, ''));
    const head = git(root, 'rev-parse', '--verify', 'HEAD^{commit}').trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return;
    const context: TaskTierGit = { root, head };
    try {
      context.baseline = fingerprints(root, dirtyPaths(context));
    } catch { /* Keep the HEAD-based fallback if the baseline could not be read. */ }
    return context;
  } catch { /* Outside a repository, unborn HEAD or unavailable Git. */ }
}

export function taskTierGitChangedPaths(context: TaskTierGit): string[] {
  const { root, head, baseline } = context;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return [];
  try {
    const paths = dirtyPaths(context);
    if (!baseline) return [...paths];
    const changed = [...paths].filter(path => !Object.hasOwn(baseline, path));
    try {
      // Also check previous paths that have disappeared from diff/status:
      // a dirty tracked file may have been restored, or an untracked one deleted.
      const previousPaths = Object.keys(baseline);
      const current = fingerprints(root, previousPaths);
      for (const path of previousPaths) {
        if (current[path] !== baseline[path]) changed.push(path);
      }
    } catch { /* A fingerprint failure does not invalidate the newly listed paths. */ }
    return changed;
  } catch { return []; }
}

export function reportTaskTierFromSession(db: DatabaseSync, taskId: number, payload: Record<string, unknown>, now: number, sessionCwd: string) {
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : sessionCwd;
  return reportTaskTier(db, taskId, payload, now, payload.tier === 'small' ? taskTierGit(cwd) : undefined);
}
