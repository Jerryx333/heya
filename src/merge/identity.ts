import { basename, resolve } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { artifactGitArgs } from '../team/artifact-version.ts';
import { checked } from '../deploy/command.ts';

export const mergePatch = /^(?:[a-f0-9]{40}|empty)$/;
export const mergeRepo = /^[a-f0-9]{64}$/;
export const emergencyMerge = '应急时经老板同意，可在直接推送命令前加 HEYA_LESSON_OK=merge-queue，仍须通过推送审批。';

export function localRemotePath(remote: string, cwd: string) {
  if (remote.startsWith('file://')) {
    try { return fileURLToPath(remote); } catch { return; }
  }
  if (!/^[^/]*:/.test(remote)) return resolve(cwd, remote);
}

export async function canonicalMergeRemote(remote: string, cwd: string) {
  const path = localRemotePath(remote, cwd);
  if (!path) return remote;
  try {
    if ((await stat(path)).isDirectory()) return await realpath(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return remote;
}

export function repositoryId(remote: string) {
  const github = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/i.exec(remote)?.[1];
  return createHash('sha256').update(github ? 'github.com/' + github.replace(/\.git$/, '').toLowerCase() : remote).digest('hex');
}

export async function patchId(cwd: string, base: string, head: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const options = { cwd, env, signal, timeout: 20_000, limit: 16 * 2 ** 20 };
  // Preserve text diffs in legacy encodings as well as Git's ASCII binary patches.
  const diff = await checked('git', [...artifactGitArgs, '-c', 'core.quotePath=true',
    'diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--full-index',
    '--ignore-submodules=none', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/',
    '--no-relative', '--diff-algorithm=myers', '--no-indent-heuristic', '--unified=3', base, head, '--'],
  { ...options, outputEncoding: 'latin1' });
  if (!diff) return 'empty';
  const value = (await checked('git', [...artifactGitArgs, 'patch-id', '--stable'],
    { ...options, input: Buffer.from(diff, 'latin1') })).split(/\s+/, 1)[0]!;
  if (!mergePatch.test(value)) throw new Error('无法计算合入 patch-id');
  return value;
}

export function isMergeSubmit(argv: readonly string[]) {
  return basename(argv[0] ?? '') === 'heya' && argv[1] === 'merge' && !['status', '--local'].includes(argv[2] ?? '');
}

const numeric = (value?: string) => /^[1-9]\d*$/.test(value ?? '') && Number.isSafeInteger(Number(value));
export const mergeUsage = '用法为 heya merge [<分支|worktree>] [--from <任务号>] [--no-wait] [--json] 或 heya merge status [id] [--json]';
export function parseMerge(args: readonly string[]) {
  const status = args[0] === 'status';
  const rest = status ? args.slice(1) : [...args];
  let input: string | undefined, task: number | undefined, json = false, noWait = false;
  while (rest.length) {
    const arg = rest.shift()!;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--no-wait' && !status && !noWait) noWait = true;
    else if (arg === '--from' && !status && task === undefined && numeric(rest[0])) task = Number(rest.shift());
    else if (!arg.startsWith('-') && input === undefined && (!status || numeric(arg))) input = arg;
    else throw new Error(mergeUsage);
  }
  return { status, input, task, json, noWait };
}
