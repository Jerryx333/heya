import { readConfig } from '../config/index.ts';
// 供应商启动失败只影响设置页里的这项功能，不阻断后台初始化。
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { ApiProviders, type ApiProviderDeps } from '../providers/service.ts';
import { migrateConfiguredProviders, type MigrationDeps } from '../providers/migrate.ts';
import type { Store } from '../store/index.ts';
import { AlreadyRunningError } from './lock.ts';
export function createProviders(deps: ApiProviderDeps): ApiProviders { return new ApiProviders(deps); }
export function notifyProviderSync(store: Store, outlet: string, state: Parameters<NonNullable<ApiProviderDeps['notifySync']>>[0]): void {
  const source = `local-alert:provider-sync:${createHash('sha256').update(JSON.stringify([state.uid, state.reason])).digest('hex')}`;
  store.enqueueNotice(source, { to: outlet, content: `${state.name ?? '供应商'}：${state.reason}`,
    replyTo: source, chunk: 0, chunks: 1 }, Date.now());
}
export async function initializeProviders(service: ApiProviders, home: string, deps: Omit<MigrationDeps, 'heyaHome'> = {}, log: (line: string) => void = console.error, startup = false): Promise<void> {
  const end = Date.now() + Math.min(10_000, deps.timeoutMs ?? 10_000);
  for (const stage of ['migration', 'legacy', 'identity'] as const) {
    try {
      if (stage === 'migration') {
        const result = await migrateConfiguredProviders(home, { ...deps, timeoutMs: Math.max(0, end - Date.now()) });
        for (const failure of result.failed) deps.notify?.(failure);
      } else if (stage === 'legacy') await service.adoptLegacy(Math.max(0, end - Date.now()), !startup);
      else await service.migrateIdentity(Math.max(0, end - Date.now()), startup ? 'startup' : 'all');
    } catch (error) {
      // 不记录异常 message：文件解析或外部命令的错误可能包含密钥。
      const message = error instanceof Error ? error.message : '';
      const reason = error instanceof AlreadyRunningError || message === '供应商正在迁移' ? '另一个供应商迁移正在运行，稍后重试'
        : message === '迁移记录读不懂' ? '迁移记录读不懂，请检查文件后重试'
        : message === '迁移前备份失败' ? '迁移前备份失败，请检查磁盘空间和目录权限'
        : message === '供应商同步记录读不懂，请检查文件后重试' ? message
        : stage === 'legacy' ? '供应商纳入未完成，请检查文件和钥匙串后重试' : '供应商迁移未完成，请检查文件和目录权限后重试';
      service.startupFailure(stage, reason);
      const kind = error instanceof SyntaxError ? 'SyntaxError' : 'Error';
      log(`providers startup ${stage}: ${kind}: ${reason} (daemon/providers.ts initializeProviders)`);
    }
  }
}

export async function upgradeProviderIdentity(service: ApiProviders, signal: AbortSignal): Promise<void> {
  // 先让首轮接收和投递启动，再开始后台指纹计算。
  await setImmediate();
  if (signal.aborted) return;
  try { await service.migrateIdentity(signal, 'fingerprints'); }
  catch {
    if (signal.aborted) return;
    const reason = '供应商身份升级未完成，请检查配置和钥匙串后重试';
    service.startupFailure('identity', reason);
    console.error(`providers background identity: Error: ${reason} (daemon/providers.ts upgradeProviderIdentity)`);
  }
}

export async function finishCandidateProviders(service: ApiProviders, home: string, deps: Omit<MigrationDeps, 'heyaHome'>, changed: () => void): Promise<void> {
  const before = JSON.stringify(readConfig(home));
  await initializeProviders(service, home, deps, console.error, true);
  if (before !== JSON.stringify(readConfig(home))) changed();
}
