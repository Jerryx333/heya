import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { releaseManifest, stableRoot } from '../release.ts';
import { promisify } from 'node:util';
import { say } from '../l10n/index.ts';
import { localProgram } from '../platform/index.ts';
import type { Store } from '../store/index.ts';
import { enqueueLocalAlert } from '../store/local-alerts.ts';

const run = promisify(execFile);

// When invoked from a heya checkout, render paths to that checkout even if
// the heya on PATH belongs to another checkout. Everywhere else use this installation.
export function renderCheckout(cwd?: string, explicit = false): string {
  if (cwd === undefined) return stableRoot();
  try {
    const release = releaseManifest(realpathSync(cwd));
    if (release) return release.liveLink;
    if (existsSync(join(cwd, '.git')) && existsSync(join(cwd, 'src', 'cli.ts'))
      && JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).name === 'heya') return resolve(cwd);
  } catch { /* No source checkout at cwd. */ }
  if (explicit) throw new Error('指定的 --checkout 不是 heya 源码目录');
  return stableRoot();
}

export async function checkoutProblems(root: string): Promise<string[]> {
  const exists = (path: string) => access(path).then(() => true, () => false);
  if (!await exists(root)) return [];
  const real = realpathSync(root);
  if (releaseManifest(real)) {
    const find = async (...args: string[]) => (await run('/usr/bin/find', [real, ...args, '-print'], { timeout: 5000 })).stdout;
    const [writable, flags] = await Promise.all([
      find('!', '-type', 'l', '-perm', '+222'), find('!', '-flags', '-uchg'),
    ]);
    return [...(writable ? ['版本目录有可写文件'] : []), ...(flags ? ['版本目录缺少 uchg 标记'] : [])];
  }
  if (!await exists(join(root, '.git'))) return [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = async (...args: string[]) => (await run(localProgram('/usr/bin/git'), ['--no-optional-locks', '-C', root, ...args], {
    env, encoding: 'utf8', timeout: 3000,
  })).stdout;
  const gitDir = (await git('rev-parse', '--absolute-git-dir')).trim();
  const words = say();
  const [merge, rebaseMerge, rebaseApply, status] = await Promise.all([
    exists(join(gitDir, 'MERGE_HEAD')), exists(join(gitDir, 'rebase-merge')), exists(join(gitDir, 'rebase-apply')),
    git('status', '--porcelain=v1', '--untracked-files=no'),
  ]);
  const issues = [];
  if (merge) issues.push(words.checkoutMerging);
  if (rebaseMerge || rebaseApply) issues.push(words.checkoutRebasing);
  if (status.trim()) issues.push(words.checkoutDirty);
  return issues;
}

export async function alertCheckout(store: Store, outlet: string, now: number, stopping: () => boolean): Promise<void> {
  if (process.env.NODE_TEST_CONTEXT !== undefined || process.env.NODE_ENV === 'test') return;
  try {
    const issues = await checkoutProblems(stableRoot());
    if (stopping() || !issues.length) return;
    const { checkoutTitle: title, checkoutBody } = say();
    const body = checkoutBody(stableRoot(), issues);
    console.error(`daemon: ${title}：${body}`);
    enqueueLocalAlert(store, { key: 'heya-daemon-checkout', title, body, outlet }, now);
  } catch {
    if (!stopping()) console.error(`daemon: ${say().checkoutCheckFailed}`);
  }
}
