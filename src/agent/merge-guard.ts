import { redact } from '../security/redact.ts';
import { emergencyMerge, canonicalMergeRemote, repositoryId } from '../merge/identity.ts';
import type { inspectMerge } from '../merge/local.ts';
import { singleCommand } from './guard.ts';
import { defaultPushTargets, gitPrefixDirectory, type RepositoryRead } from './repository-guard.ts';
import { classifyCall, type ClassifyEnv } from './shadow-act.ts';

function displayRepository(remote: string) {
  const url = URL.parse(remote);
  if (!url || !remote.includes('://')) return remote;
  return `${url.protocol}//${url.host}${url.pathname}`;
}

export function mergeApprovalDetail(target: Awaited<ReturnType<typeof inspectMerge>>, task?: number, reportTask?: number) {
  const visible = (value: string) => redact(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
  return [`仓库 ${visible(displayRepository(target.remote))}`, `分支 ${visible(target.branch)}`,
    `提交 ${target.head}`, `patch-id ${target.patch}`,
    ...(task === undefined ? [] : [`发起任务 #${task}`]),
    ...(reportTask === undefined || reportTask === task ? [] : [`回报任务 #${reportTask}`]), `工作树 ${visible(target.source)}`].join('\n');
}

export function taskDefaultPush(tool: string, input: Record<string, unknown>, cwd: string,
  mergeRepository?: () => Promise<string | undefined>, readRepository?: RepositoryRead) {
  const checks: Promise<(string | undefined)[]>[] = [];
  const versionAction: NonNullable<ClassifyEnv['versionAction']> = (act, _argv, directory, git) => {
    if (act !== 'push' || !git || checks.length >= 16) return;
    const dir = directory ?? cwd;
    checks.push(defaultPushTargets(git.args, dir, git.prefix, readRepository).then(urls => Promise.all(urls.map(async url =>
      url ? repositoryId(await canonicalMergeRemote(url, gitPrefixDirectory(dir, git.prefix))) : undefined
    ))).catch(() => [undefined]));
  };
  const shadow = classifyCall(tool, input, { cwd, versionAction });
  const command = typeof input.command === 'string' ? input.command : '';
  const uncertain = checks.length === 16 || (shadow.unknown && /\bpush\b/.test(command));
  if (!checks.length && !uncertain) return;
  return checkTargets();

  async function checkTargets() {
    const targets = (await Promise.all(checks)).flat();
    if (uncertain) targets.push(undefined);
    if (!targets.length) return;
    if (mergeRepository) {
      const repository = await mergeRepository().catch(() => undefined);
      if (!repository || !targets.includes(repository)) return { approval: true, reason: undefined } as const;
    }
    const prefix = /^\s*HEYA_LESSON_OK=merge-queue[ \t]+/.exec(command);
    if (prefix && singleCommand(command.slice(prefix[0].length))?.[0] === 'git') return { emergency: true, reason: undefined } as const;
    return { reason: `任务会话直接推送默认分支已拦截，请改用 heya merge。${emergencyMerge}` } as const;
  }
}
