import { linkedCommit, ownRelease, runningCommit, stableRoot } from '../release.ts';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { addRestartRequest } from '../store/restart-requests.ts';

export const SOURCE_CHECK_MS = 5 * 60_000;
type GitResult = { code: number; stdout: string };
type Git = (args: string[]) => Promise<GitResult>;
// Resolve from this module, never from the daemon's launch directory or a task's cwd.
const git: Git = args => new Promise((resolve, reject) => {
  execFile('git', args, { cwd: fileURLToPath(new URL('../../', import.meta.url)), env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), timeout: 5000, maxBuffer: 64 * 1024 }, (error, stdout) => {
    if (!error) resolve({ code: 0, stdout });
    else if (!error.killed && error.code === 1) resolve({ code: 1, stdout });
    else reject(error);
  });
});

type Deps = {
  db: DatabaseSync;
  initial?: string | null;
  now?: () => number;
  git?: Git;
  every?: (tick: () => void, ms: number) => { unref(): unknown };
  cancel?: (timer: ReturnType<typeof setInterval>) => void;
};

export async function captureSourceCommit(run?: Git): Promise<string | null> {
  if (!run) return runningCommit();
  try {
    const result = await run(['rev-parse', 'HEAD']);
    return result.code === 0 ? result.stdout.trim() || null : null;
  } catch { return null; }
}

// Capture once per daemon start. Missing repositories disable the watcher; later git failures
// merely skip a tick. Keep the original HEAD even after documentation-only commits.
export async function watchSource(deps: Deps): Promise<() => void> {
  const run = deps.git ?? git;
  const initial = deps.initial === undefined ? await captureSourceCommit(deps.git) : deps.initial;
  if (!initial) return () => {};
  const release = deps.git ? null : ownRelease();
  let stopped = false, requested = false, checking = false;
  const check = async () => {
    if (stopped || requested || checking) return;
    checking = true;
    try {
      if (release) {
        const commit = linkedCommit(release.liveLink);
        if (commit && commit !== initial && !stopped) {
          addRestartRequest(deps.db, (deps.now ?? Date.now)(), '代码更新');
          requested = true;
        }
        return;
      }
      // Started from the pre-migration worktree, and heya-live has since become a release link: restart once onto it.
      if (!deps.git && linkedCommit(stableRoot()) && !stopped) {
        addRestartRequest(deps.db, (deps.now ?? Date.now)(), '代码更新');
        requested = true;
        return;
      }
      const head = await run(['rev-parse', 'HEAD']);
      if (head.code !== 0 || !head.stdout.trim() || head.stdout.trim() === initial) return;
      const diff = await run(['diff', '--quiet', initial, 'HEAD', '--', 'src', 'package.json', 'package-lock.json']);
      if (diff.code === 1 && !stopped) {
        addRestartRequest(deps.db, (deps.now ?? Date.now)(), '代码更新');
        requested = true;
      }
    } catch { /* Retry on the next tick, including a temporarily busy database. */ }
    finally { checking = false; }
  };
  const timer = (deps.every ?? setInterval)(() => { void check(); }, SOURCE_CHECK_MS);
  timer.unref();
  return () => { stopped = true; (deps.cancel ?? clearInterval)(timer as ReturnType<typeof setInterval>); };
}
