import { isWindows, privateFiles } from '../platform/index.ts';
import { fileKeychain } from './file-keys.ts';
//：只迁已绑定账号；钥匙串先写后验，配置最后一次提交，旧数据永不改写。
import { existsSync, readFileSync, linkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { acquireLock } from '../daemon/lock.ts';
import { readRaw, writeRaw, type Raw } from '../setup/account.ts';
import { validateProviders, type ProviderConfig } from '../config/providers.ts';
import { atomicWritePrivate, fsyncDirectory } from '../store/atomic.ts';
import type { Store } from '../store/index.ts';
import { legacyConfigDir, readProvidersRaw, summarizeProvider, providerKey, type ProviderSummary } from './legacy-magpie.ts';
import { SecurityKeychain, keyCommand, type Keychain } from './keychain.ts';
import { maskKeyEverywhere } from './http.ts';

export type MigrationFailure = { id: string; name: string; reason: string; reasonCode?: string; at: string };
export type MigrationState = { failed: MigrationFailure[] };
export type MigrationResult = MigrationState & { migrated: string[]; message: string };
export type MigrationDeps = { heyaHome: string; home?: string; applications?: string; keychain?: Keychain;
  timeoutMs?: number; write?: typeof writeRaw; notify?(failure: MigrationFailure): void };
const running = new Set<string>();
const stateFile = (home: string) => join(home, 'provider-migration.json');

// 完整内容落盘后才以排他硬链接发布备份；断电不会留下半份 pre-1290。
function backupConfig(home: string, before: string): void {
  const backup = join(home, 'config.json.pre-1290');
  if (existsSync(backup)) return;
  const temporary = join(home, `.provider-backup-${randomUUID()}`);
  try {
    atomicWritePrivate(temporary, before);
    try { linkSync(temporary, backup); fsyncDirectory(home); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  } finally { if (existsSync(temporary)) unlinkSync(temporary); }
}


export function migrationState(home: string, strict = false): MigrationState {
  try {
  if (!existsSync(stateFile(home))) return { failed: [] };
  const state = JSON.parse(readFileSync(stateFile(home), 'utf8')) as MigrationState;
  if (!Array.isArray(state.failed) || state.failed.some(row => !row ||
    Object.keys(row).sort().join() !== 'at,id,name,reason' || Object.values(row).some(value => typeof value !== 'string'))) {
    throw new Error('迁移记录读不懂');
  }
  return state;
  } catch {
    if (strict) throw new Error('迁移记录读不懂');
    return { failed: [{ id: 'migration-state', name: '供应商', reason: '迁移记录读不懂，请检查文件后重试', at: '' }] };
  }
}

// 和 heya alert 一样进后台通知；稳定 source 经 Store.hasReply 去重，失败恢复后也不重复提醒。
export function notifyMigration(store: Store, outlet: string, failure: MigrationFailure): void {
  const digest = createHash('sha256').update(JSON.stringify([failure.id, failure.reason])).digest('hex');
  const source = `local-alert:provider-migration:${digest}`;
  store.enqueueNotice(source, { to: outlet, content: `${failure.name} 没迁成：${failure.reason}`,
    replyTo: source, chunk: 0, chunks: 1 }, Date.now());
}

export async function migrateProviders(deps: MigrationDeps): Promise<MigrationResult> {
  if (running.has(deps.heyaHome)) throw new Error('供应商正在迁移');
  running.add(deps.heyaHome);
  let release: (() => void) | undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(10_000, deps.timeoutMs ?? 10_000));
  if (deps.timeoutMs !== undefined && deps.timeoutMs <= 0) controller.abort();
  // 每次 await 都受总期限约束；超时后的 continuation 不再写配置或启动下一条命令。
  const bounded = async <T>(work: () => Promise<T>): Promise<T> => {
    controller.signal.throwIfAborted();
    let abort!: () => void;
    try {
      return await Promise.race([work(), new Promise<never>((_, reject) => {
        abort = () => reject(new Error('迁移超过 10 秒，请重试'));
        controller.signal.addEventListener('abort', abort, { once: true });
      })]);
    } finally { controller.signal.removeEventListener('abort', abort); }
  };
  try {
    release = acquireLock(join(deps.heyaHome, 'provider-migration.lock'));
    const keys = deps.keychain ?? (isWindows ? fileKeychain(deps.heyaHome, privateFiles) : new SecurityKeychain({ signal: controller.signal }));
    const configFile = join(deps.heyaHome, 'config.json');
    const before = readFileSync(configFile, 'utf8'), raw = JSON.parse(before) as Raw;
    const bindings = Object.entries(raw.accounts ?? {}).filter(([, account]) => typeof account.magpie === 'string');
    const previous = migrationState(deps.heyaHome, true);
    const dir = legacyConfigDir(deps.home ?? homedir(), deps.heyaHome, deps.applications);
    let providers: ProviderSummary[] = [], dataFailure = '';
    let legacy: ReturnType<typeof readProvidersRaw> = [];
    try { legacy = readProvidersRaw(dir); providers = legacy.map(summarizeProvider); } catch { dataFailure = '数据读不懂'; }
    const find = (id: string) => providers.find(row => row.id === id) ?? providers.find(row => row.was.includes(id));
    const groups = new Map<string, { provider?: ProviderSummary; accounts: typeof bindings }>();
    for (const binding of bindings) {
      const provider = find(binding[1].magpie as string), id = provider?.id || binding[1].magpie as string;
      const group = groups.get(id) ?? { provider, accounts: [] };
      group.accounts.push(binding); groups.set(id, group);
    }
    const used = new Set([...groups.keys(), ...Object.values(raw.accounts ?? {}).flatMap(account => typeof account.provider === 'string' ? [account.provider] : [])]);
    const unused = providers.filter(row => !used.has(row.id) && !row.was.some(id => used.has(id))).length;
    const result: MigrationResult = { migrated: [], failed: [], message: `magpie 里还有 ${unused} 家没接到 Agent，没搬` };
    const fail = (id: string, name: string, reason: string) => {
      for (const row of providers) {
        const secret = providerKey(dir, row.id, legacy);
        if (secret) { id = maskKeyEverywhere(id, secret); name = maskKeyEverywhere(name, secret); }
      }
      const old = previous.failed.find(row => row.id === id && row.name === name && row.reason === reason);
      result.failed.push(old ?? { id, name, reason, at: new Date().toISOString() });
    };
    if (bindings.length) {
      try { backupConfig(deps.heyaHome, before); } catch { throw new Error('迁移前备份失败'); }
    }
    const next: Raw = { ...raw, accounts: { ...raw.accounts }, providers: { ...validateProviders(raw.providers) } };
    for (const [id, group] of groups) {
      let name = group.provider?.name ?? id;
      let reason = dataFailure || (!group.provider ? '没找到连接工具的数据' : '');
      let key: string | undefined;
      try { if (!reason) key = providerKey(dir, id, legacy); } catch { reason = '数据读不懂'; }
      if (!reason && !key) reason = '这家没有 API 密钥';
      if (key) name = maskKeyEverywhere(name, key);
      if (reason) { fail(id, name, reason); continue; }
      const provider = group.provider!;
      const row: ProviderConfig = { name, endpoints: provider.endpoints, keyMasked: provider.keyMasked!, ...(provider.preset ? { preset: provider.preset } : {}) };
      try {
        if (maskKeyEverywhere(JSON.stringify({ id, ...row }), key!) !== JSON.stringify({ id, ...row })) throw new Error();
        validateProviders({ [id]: row });
        keyCommand(id);
        if (Object.hasOwn(raw.providers ?? {}, id) && JSON.stringify((raw.providers as Record<string, unknown>)[id]) !== JSON.stringify(row)) {
          fail(id, name, '配置里已有同名供应商，未覆盖'); continue;
        }
      } catch { fail(id, name, '数据读不懂'); continue; }
      try {
        const current = await bounded(() => keys.read(id));
        if (current !== undefined && current !== key) { fail(id, name, '钥匙串已有这家的另一把密钥，未覆盖'); continue; }
        if (current === undefined) await bounded(() => keys.write(id, key!));
        if (await bounded(() => keys.read(id)) !== key) { fail(id, name, '钥匙串写入后读回不一致'); continue; }
      } catch { fail(id, name, controller.signal.aborted ? '迁移超过 10 秒，请重试' : '钥匙串读写失败'); continue; }
      (next.providers as Record<string, ProviderConfig>)[id] = row;
      for (const [account, value] of group.accounts) {
        const { magpie: _, ...rest } = value;
        next.accounts![account] = { ...rest, provider: id, apiKeyCommand: keyCommand(id) };
      }
      result.migrated.push(id);
    }
    if (result.migrated.length) {
      let attempted = false;
      try {
        // 读钥匙串期间其他配置入口可能写入；拒绝覆盖，重跑再取最新配置。
        if (readFileSync(configFile, 'utf8') !== before) throw new Error();
        attempted = true;
        (deps.write ?? writeRaw)(deps.heyaHome, next);
      } catch {
        if (attempted && readFileSync(configFile, 'utf8') !== before) atomicWritePrivate(configFile, before);
        // 已写的 key 保留给重跑；不撤回，避免断电窗口把可用 key 删掉。
        for (const id of result.migrated) fail(id, (next.providers as Record<string, ProviderConfig>)[id]!.name, '配置写入失败，请重试');
        result.migrated = [];
      }
    }
    if (bindings.length || previous.failed.length) atomicWritePrivate(stateFile(deps.heyaHome), JSON.stringify({ failed: result.failed }, null, 2) + '\n');
    for (const failure of result.failed) deps.notify?.(failure);
    return result;
  } finally { clearTimeout(timer); controller.abort(); release?.(); running.delete(deps.heyaHome); }
}


// 无旧绑定的启动不访问 magpie；清掉配置已提交、记录尚未提交的断电遗留。
export async function migrateConfiguredProviders(home: string, deps: Omit<MigrationDeps, 'heyaHome' | 'notify'> = {}): Promise<MigrationState & { migrated: string[] }> {
  if (Object.values(readRaw(home).accounts ?? {}).some(account => typeof account.magpie === 'string')) return migrateProviders({ ...deps, heyaHome: home });
  if (migrationState(home, true).failed.length) atomicWritePrivate(stateFile(home), JSON.stringify({ failed: [] }) + '\n');
  return { failed: [], migrated: [] };
}

// 给 App 的稳定原因码；磁盘记录和命令行仍保留可读原因。
const migrationReasonCodes: Record<string, string> = {
  '没找到连接工具的数据': 'missing-data',
  '这家没有 API 密钥': 'missing-key',
  '数据读不懂': 'invalid-data',
  '配置里已有同名供应商，未覆盖': 'config-conflict',
  '钥匙串已有这家的另一把密钥，未覆盖': 'key-conflict',
  '钥匙串写入后读回不一致': 'key-readback',
  '迁移超过 10 秒，请重试': 'timeout',
  '钥匙串读写失败': 'keychain',
  '配置写入失败，请重试': 'config-write',
  '迁移记录读不懂，请检查文件后重试': 'state-unreadable',
  '另一个供应商迁移正在运行，稍后重试': 'busy',
  '迁移前备份失败，请检查磁盘空间和目录权限': 'backup',
  '供应商同步记录读不懂，请检查文件后重试': 'sync-unreadable',
  '供应商同步记录读写失败，请检查文件后重试': 'sync-storage',
  '供应商迁移未完成，请检查文件和目录权限后重试': 'incomplete',
  '供应商纳入未完成，请检查文件和钥匙串后重试': 'legacy-incomplete',
};
export function migrationFailureView(failure: MigrationFailure): MigrationFailure {
  return { ...failure, reasonCode: migrationReasonCodes[failure.reason] ?? 'unknown' };
}
