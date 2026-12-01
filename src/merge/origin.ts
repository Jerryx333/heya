import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checked } from '../deploy/command.ts';
import { readDeployConfig } from '../deploy/config.ts';
import { hostStep, HostStepError, liveRoot, releaseRepo } from '../deploy/hosts.ts';
import { canonicalMergeRemote, mergeRepo, repositoryId } from './identity.ts';

export function coordinatorHost(host: string) {
  return { name: host, ssh: host, home: '.heya', label: 'ai.heya.daemon' } as const;
}

export async function mergeOrigin() {
  const live = liveRoot();
  const cwd = existsSync(join(live, '.git')) ? live : releaseRepo();
  const url = (await checked('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 3000 })).trim();
  return { cwd, remote: await canonicalMergeRemote(url, cwd) };
}

type OriginResult = { repository: string } | { error: unknown };
const repositories = new Map<string, { result: OriginResult; until: number }>();
export const mergeVersionMismatch = '两台 heya 版本不一致，请先 heya deploy 同步';

export function checkMergeProtocol(error: unknown): never {
  if (error instanceof HostStepError && ![124, 255].includes(error.code) &&
      /用法[为：:]|Usage:|合入状态参数错误|未知 (?:deploy-host )?操作/.test(error.message))
    throw new Error(mergeVersionMismatch);
  throw error;
}

export async function configuredMergeRepository(home: string) {
  const config = readDeployConfig(home);
  const key = JSON.stringify([home, config.host, config.peer]);
  const cached = repositories.get(key);
  if (cached && cached.until > performance.now()) {
    if ('error' in cached.result) throw cached.result.error;
    return cached.result.repository;
  }
  try {
    const repository = config.peer ? repositoryId((await mergeOrigin()).remote)
      : (await hostStep(coordinatorHost(config.host), 'merge-repository').catch(checkMergeProtocol)).repository;
    if (!repository || !mergeRepo.test(repository)) throw new Error('编排机未返回合入仓库标识');
    repositories.set(key, { result: { repository }, until: performance.now() + 10 * 60_000 });
    return repository;
  } catch (error) {
    repositories.set(key, { result: { error }, until: performance.now() + 30_000 });
    throw error;
  }
}
