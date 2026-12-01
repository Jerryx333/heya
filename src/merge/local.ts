import { canonicalMergeRemote, patchId, repositoryId } from './identity.ts';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { acquireLock, AlreadyRunningError } from '../daemon/lock.ts';
import { productionNode, runGates } from '../deploy/check.ts';
import { checked, command } from '../deploy/command.ts';
import { changedAreas } from '../deploy/target.ts';
import { redact } from '../security/redact.ts';
import { compareGates, measureBaseline } from './compare.ts';
import { FullMergeTimeout, MergeRefused, MergeTimeout } from './errors.ts';
import { isFullNodeGate, limitMergeGates, mergeGates } from './gates.ts';

async function gitEnvironment(cwd: string): Promise<NodeJS.ProcessEnv> {
  const vars = await checked('git', ['rev-parse', '--local-env-vars'], { cwd });
  const env = { ...process.env };
  for (const name of [...vars.trim().split(/\s+/), 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete env[name];
  return { ...env, GIT_NO_REPLACE_OBJECTS: '1' };
}

export async function mainContains(home: string, cwd: string, remote: string, candidate: string) {
  // The execution signal may already be aborted. Bound the independent, read-only probe.
  const env = await gitEnvironment(cwd);
  const options = { cwd, env, signal: AbortSignal.timeout(30_000), processGroup: true };
  const ref = 'refs/heads/main';
  const output = await checked('git', ['ls-remote', '--refs', '--', remote, ref], options);
  const tip = /^([0-9a-f]{40})\trefs\/heads\/main$/.exec(output.trim())?.[1];
  if (!tip || tip === candidate) return tip === candidate;
  const root = await mkdtemp(join(home, 'merge-probe-'));
  try {
    const probe = { ...options, cwd: root };
    await checked('git', ['init', '--bare', '--quiet'], probe);
    await checked('git', ['fetch', '--no-tags', '--', remote, ref], probe);
    return (await command('git', ['merge-base', '--is-ancestor', candidate, 'FETCH_HEAD'], probe)).code === 0;
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function isDirectory(path: string) {
  try { return (await stat(path)).isDirectory(); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

export type MergeInput = { head: string; staging: string; patch?: string; repository?: string };
type CheckOptions = {
  gates?: string[][]; signal?: AbortSignal; log(line: string): void;
  focused?: boolean;
  slowFull?(): void;
  service?: boolean;
  priorResult?: string | null;
  synced?(base: string): void;
  publish?(git: (...args: string[]) => Promise<string>, base: string, candidate: string, comparison: Awaited<ReturnType<typeof compareGates>>): Promise<void>;
};

export async function resolveMergeSource(cwd: string, input?: string, signal?: AbortSignal) {
  const env = await gitEnvironment(cwd);
  const path = input && !input.startsWith('refs/heads/') ? resolve(cwd, input) : undefined;
  const localBranch = input && path
    && (await command('git', ['show-ref', '--verify', '--quiet', `refs/heads/${input}`], { cwd, env, signal })).code === 0;
  let fromWorktree = false;
  if (path && await isDirectory(path)) {
    const top = await command('git', ['rev-parse', '--show-toplevel'], { cwd: path, env, signal });
    fromWorktree = top.code === 0 && await realpath(top.out.trim()) === await realpath(path);
    if (fromWorktree && localBranch) {
      throw new MergeRefused('输入同时指向分支和工作树，请使用完整分支名或工作树绝对路径');
    }
  }
  const source = await realpath(fromWorktree && path ? path : cwd);
  const requestedRef = localBranch ? `refs/heads/${input}` : input;
  const ref = !fromWorktree && requestedRef ? requestedRef : 'HEAD';
  const sourceGit = (...args: string[]) => checked('git', ['--no-replace-objects', ...args], { cwd: source, env, signal });
  const head = (await sourceGit('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)).trim();
  const upstream = (await sourceGit('remote', 'get-url', 'origin')).trim();
  const pushes = (await sourceGit('remote', 'get-url', '--push', '--all', 'origin')).trim();
  if (upstream !== pushes) throw new Error('origin 的拉取和推送地址必须一致');
  const branch = ref === 'HEAD' ? (await sourceGit('rev-parse', '--abbrev-ref', 'HEAD')).trim() : ref;
  const remote = await canonicalMergeRemote(upstream, source);
  return { head, branch, source, remote, repository: repositoryId(remote), env, sourceGit };
}

export async function inspectMerge(cwd: string, input?: string, signal?: AbortSignal) {
  const target = await resolveMergeSource(cwd, input, signal);
  const { sourceGit, source, head } = target;
  const ref = 'refs/heads/main';
  const advertised = await sourceGit('ls-remote', '--refs', '--', target.remote, ref);
  const tip = /^([0-9a-f]{40})\trefs\/heads\/main$/.exec(advertised.trim())?.[1];
  if (!tip) throw new MergeRefused('无法确定 origin/main 当前提交');
  if ((await command('git', ['cat-file', '-e', `${tip}^{commit}`], { cwd: source, env: target.env, signal })).code)
    await sourceGit('fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', target.remote, tip);
  const base = (await sourceGit('merge-base', tip, head).catch(() => {
    signal?.throwIfAborted();
    throw new MergeRefused('无法确定与 origin/main 的共同祖先，请先同步主线');
  })).trim();
  return { ...target, patch: await patchId(source, base, head, target.env, signal) };
}

export function mergeStagingRef({ branch, source }: Awaited<ReturnType<typeof resolveMergeSource>>) {
  const label = (branch === 'HEAD' ? basename(source) : branch.replace(/^refs\/heads\//, ''))
    .replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 64) || 'local';
  const number = BigInt('0x' + randomBytes(12).toString('hex')).toString();
  return `refs/heads/merge/${label}-${number}`;
}

export async function stageMerge(target: Awaited<ReturnType<typeof resolveMergeSource>>, signal?: AbortSignal,
  beforePush?: (staging: string) => void, staging = mergeStagingRef(target)) {
  const { head, source, remote, repository, env } = target;
  beforePush?.(staging);

  await checked('git', ['--no-replace-objects', '-c', 'push.followTags=false', '-c', 'push.recurseSubmodules=no', 'push', '--', remote, `${head}:${staging}`],
    { cwd: source, env, signal, processGroup: true, timeout: 600_000 });
  return { head, staging, remote, repository };
}

export async function dropStagedMerge(target: Awaited<ReturnType<typeof resolveMergeSource>>, staging: string) {
  await checked('git', ['-c', 'push.followTags=false', '-c', 'push.recurseSubmodules=no', 'push',
    `--force-with-lease=${staging}:${target.head}`, '--', target.remote, `:${staging}`],
  { cwd: target.source, env: target.env, timeout: 20_000, processGroup: true });
}

export async function runLocalMerge(home: string, cwd: string, input: string | undefined, options: CheckOptions) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  let release;
  try { release = acquireLock(join(home, 'merge-local.lock')); }
  catch (error) {
    if (error instanceof AlreadyRunningError) throw new MergeRefused('已有合入校验在跑');
    throw error;
  }
  try {
    const target = await resolveMergeSource(cwd, input, options.signal);
    const staged = await stageMerge(target, options.signal);
    const result = await checkStagedMerge(home, cwd, staged.remote, staged, options);
    if (result.status === 'recovered' || result.status === 'baseline' || result.status === 'reapproval') throw new Error('本机校验未取得候选结果');
    return result;
  } finally { release(); }
}

/** Caller owns the corresponding service or local lock throughout the check. */
export async function checkStagedMerge(home: string, cwd: string, remote: string, input: MergeInput | undefined, options: CheckOptions) {
  const { signal } = options;
  remote = await canonicalMergeRemote(remote, cwd);
  if (input?.repository && input.repository !== repositoryId(remote))
    throw new MergeRefused('审批所列仓库与编排机仓库不一致');
  const env = await gitEnvironment(cwd);
  const pool = join(home, options.service ? 'merge-service-repo' : 'merge-repo');
  await mkdir(pool, { recursive: true, mode: 0o700 });
  if (!(await lstat(pool)).isDirectory()) throw new Error('merge-repo 必须是独立目录');
  for (const entry of await readdir(pool, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('check-')) await rm(join(pool, entry.name), { recursive: true, force: true });
  }
  signal?.throwIfAborted();
  const root = await mkdtemp(join(pool, 'check-'));
  try {
    const cleanEnv = { ...env, GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' };
    const gitConfig = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'rerere.enabled=false',
      '-c', 'user.name=heya merge', '-c', 'user.email=heya-merge@localhost'];
    const git = async (...args: string[]) => (await checked('git', [...gitConfig, ...args],
      { cwd: root, env: cleanEnv, signal, processGroup: true, timeout: 600_000 })).trimEnd();

    await git('clone', '--no-local', '--no-checkout', '--no-tags', '--single-branch', '--branch', 'main',
      '--', remote, '.');
    await git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    const base = await git('rev-parse', 'refs/remotes/origin/main');
    const { head, staging } = input ?? { head: base, staging: 'refs/heads/main' };
    if (options.priorResult && (await git('merge-base', base, options.priorResult).catch(() => '')) === options.priorResult) {
      return { status: 'recovered' as const, base, head, staging };
    }
    let candidate = base;
    if (input) {
      if (options.service && (!input.patch || !input.repository)) return { status: 'reapproval' as const, base, head, staging };
      await git('fetch', '--no-tags', 'origin', `${input.staging}:refs/heya/merge-input`);
      const submitted = await git('rev-parse', 'refs/heya/merge-input');
      if (submitted !== head) throw new Error('中转分支提交已变化');
      await git('checkout', '--detach', submitted);
      const rebased = await command('git', [...gitConfig, 'rebase', '--no-autostash', '--no-autosquash', base],
        { cwd: root, env: cleanEnv, signal, timeout: 600_000, processGroup: true });
      if (rebased.code) {
        const conflicts = (await git('diff', '--name-only', '--diff-filter=U', '-z')).split('\0').filter(Boolean).sort();
        if (!conflicts.length) throw new Error(`变基失败（退出 ${rebased.code}）：${redact(rebased.err.trim().slice(-1600))}`);
        await git('rebase', '--abort');
        return { status: 'conflict' as const, base, head, staging, conflicts };
      }

      candidate = await git('rev-parse', 'HEAD');
      if (input.patch && await patchId(root, base, candidate, cleanEnv, signal) !== input.patch)
        return { status: 'reapproval' as const, base, head, staging };
    }
    options.synced?.(base);
    const gateEnv = { ...env, HEYA_HOME: undefined, NODE_COMPILE_CACHE: undefined, NODE_TEST_CONTEXT: undefined, NODE_PATH: undefined, GOWORK: 'off',
      PATH: `/opt/homebrew/bin:${env.PATH ?? ''}` };
    let baselineGates = options.gates ?? mergeGates(await git('show', `${base}:package.json`));
    let candidateGates = options.gates ?? mergeGates(await git('show', `${candidate}:package.json`));
    if (options.focused) {
      const areas = await changedAreas(root, [base], candidate);
      const baseFiles = new Set((await git('ls-tree', '-r', '--name-only', base, '--', 'test')).split('\n'));
      const candidateFiles = (await git('ls-tree', '-r', '--name-only', candidate, '--', 'test')).split('\n');
      const common = candidateFiles.filter(file => baseFiles.has(file));
      baselineGates = limitMergeGates(baselineGates, areas, common);
      candidateGates = limitMergeGates(candidateGates, areas, common);
      const added = candidateFiles.filter(file => !baseFiles.has(file) && /^test\/.*\.test\.ts$/.test(file));
      if (added.length) candidateGates.push([productionNode, 'scripts/test.mjs', '-j', '1', ...added]);
    }
    const gates = [...new Map([...candidateGates, ...baselineGates].map(gate => [JSON.stringify(gate), gate])).values()];
    await git('checkout', '--force', '--detach', base);
    const versions: Record<string, string> = {
      node: (await checked(productionNode, ['--version'], { cwd: root, env: gateEnv, signal })).trim(),
    };
    if (baselineGates.some(gate => gate[0] === 'go')) {
      versions.go = (await checked('go', ['version'], { cwd: join(root, 'apps/desktop'),
        env: { ...gateEnv, GOROOT: undefined }, signal, processGroup: true })).trim();
    }
    let installed: 'baseline' | 'candidate' | undefined;
    const db = new DatabaseSync(join(home, 'heya.db'), { timeout: 5000 });
    try {
      const check: Parameters<typeof compareGates>[4] = async (revision, gates, phase) => {
        if (installed !== phase) {
          await git('checkout', '--force', '--detach', revision);
          await git('clean', '-ffdx');
          await checked('nice', ['-n', '10', 'npm', 'ci', '--no-audit', '--no-fund', '--ignore-scripts'],
            { cwd: root, env: gateEnv, signal, timeout: 600_000, processGroup: true });
          installed = phase;
        }
        return runGates(root, gates, { ...options, env: gateEnv,
          onTimeout: options.publish || !input ? gate => {
            if (options.publish && !options.focused && !options.gates && isFullNodeGate(gate)) throw new FullMergeTimeout('全量门槛超时');
            throw new MergeTimeout('门槛超时');
          } : undefined,
          onDuration: (gate, ms) => {
            if (isFullNodeGate(gate) && ms > 15 * 60_000)
              options.slowFull?.();
          } });
      };
      if (!input) {
        const baseline = await measureBaseline(db, base, check, { baselineGates, versions, fresh: true });
        return { status: 'baseline' as const, base, known: baseline.flat().length };
      }
      const comparison = await compareGates(db, base, candidate, gates, check, { baselineGates, versions });
      if (!comparison.failures.length) await options.publish?.(git, base, candidate, comparison);
      return { status: comparison.failures.length ? 'failed' as const : 'passed' as const,
        base, head, candidate, staging, ...comparison };
    } finally { db.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}
