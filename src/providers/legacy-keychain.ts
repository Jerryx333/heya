import { ProviderDeadline } from './deadline.ts';
// 旧账号只接受固定 argv；不会执行 shell、cat 或任意 apiKeyCommand。
import { existsSync, linkSync, unlinkSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { isWindows } from '../platform/os.ts';
import { readPrivateFile } from '../platform/private-read.ts';
import { isInitKeyCommand, WINDOWS_INIT_KEY_NAME } from '../setup/init-key.ts';
import { createHash, randomUUID } from 'node:crypto';
import { readRaw, writeRaw } from '../setup/account.ts';
import { validateProviders } from '../config/providers.ts';
import { SecurityKeychain, keyCommand, runSecurity, type Keychain, type SecurityRunner } from './keychain.ts';
import { maskKey } from './http.ts';
import type { Catalog } from '../agents/types.ts';
import { atomicWritePrivate, fsyncDirectory } from '../store/atomic.ts';
export type LegacyFailure = { account: string; reason: string };
export function legacyKeyCommand(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || (value.length !== 5 && value.length !== 7) || value.some(v => typeof v !== 'string')) return;
  if (value[0] !== '/usr/bin/security' || value[1] !== 'find-generic-password' || value[2] !== '-s' || value.at(-1) !== '-w') return;
  if (value.length === 7 && value[4] !== '-a') return;
  if ([value[3], ...(value.length === 7 ? [value[5]] : [])].some(v => !v || v.startsWith('-') || /[\p{Cc}"\\]/u.test(v))) return;
  return [...value];
}
function starterKeyName(home: string, command: unknown): string | undefined {
  if (!Array.isArray(command) || !command.every(arg => typeof arg === 'string')) return;
  const file = isWindows
    ? isInitKeyCommand(command, false) ? command[3] : undefined
    : command.length === 2 && command[0] === '/bin/cat' ? command[1] : undefined;
  if (!file || !isAbsolute(file)) return;
  const name = relative(resolve(home), file);
  return (isWindows ? WINDOWS_INIT_KEY_NAME : /^agent-api-key-[0-9a-f]{12}$/).test(name) ? name : undefined;
}
export async function adoptLegacyKeychains(home: string, keys: Keychain | undefined, run: SecurityRunner = runSecurity, deadline = new ProviderDeadline()): Promise<{ migrated: string[]; failed: LegacyFailure[] }> {
  const result: { migrated: string[]; failed: LegacyFailure[] } = { migrated: [], failed: [] };
  const bounded = <T>(work: () => Promise<T>) => deadline.run(work);
  keys ??= new SecurityKeychain({ signal: deadline.controller.signal });
  try {
  const initial = readRaw(home);
  for (const [agent, def] of Object.entries(initial.agents as Catalog ?? {})) {
    if (def.runner === 'aiw') for (const [account, row] of Object.entries(def.accounts)) if (row.run?.local_only)
      result.failed.push({ account: `${agent}/${account}`, reason: 'Pi 的本机配置不同步' });
  }
  for (const [account, entry] of Object.entries(initial.accounts ?? {})) {
    if (entry.kind !== 'api' || entry.free || entry.provider || entry.magpie) continue;
    if (entry.agent !== 'claude' && entry.agent !== 'codex') {
      result.failed.push({ account, reason: 'Pi 的本机配置不同步' }); continue;
    }
    const argv = legacyKeyCommand(entry.apiKeyCommand);
    const starter = starterKeyName(home, entry.apiKeyCommand);
    if (!argv && !starter) { result.failed.push({ account, reason: '这家要先在这台换一次密钥才能同步' }); continue; }
    const path = join(home, 'config.json'), before = readFileSync(path, 'utf8');
    const id = `legacy-${createHash('sha256').update(account).digest('hex').slice(0, 24)}`;
    let wrote = false, created = false;
    try {
      const backup = `${path}.pre-provider-sync`, temp = join(home, `.provider-backup-${randomUUID()}`);
      if (!existsSync(backup)) try {
        atomicWritePrivate(temp, before);
        try { linkSync(temp, backup); fsyncDirectory(home); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      } finally { if (existsSync(temp)) unlinkSync(temp); }
      // 只解析状态目录，密钥文件仍须直接位于该目录且不能是符号链接。
      const read = starter ? { status: 0, stdout: readPrivateFile(join(isWindows ? home : realpathSync(home), starter), 4096, !isWindows) }
        : await bounded(() => run(argv!, undefined, deadline.controller.signal));
      const key = read.stdout.replace(/\r?\n$/, '');
      if (read.status !== 0 || !key || key.length > 1000 || /[\s\p{Cc}"\\]/u.test(key)) throw new Error('keychain');
      const row = { name: String(entry.label ?? account).slice(0, 40), endpoints: { [entry.agent === 'claude' ? 'anthropic' : 'responses']: entry.baseUrl }, keyMasked: maskKey(key) };
      if (JSON.stringify(row).includes(key)) throw new Error('invalid');
      validateProviders({ [id]: row });
      if ((initial.providers as Record<string, unknown> | undefined)?.[id]) throw new Error('occupied');
      const previous = await bounded(() => keys!.read(id)); created = previous === undefined;
      if (previous !== undefined && previous !== key) throw new Error('occupied');
      wrote = true; await bounded(() => keys!.write(id, key)); if (await bounded(() => keys!.read(id)) !== key) throw new Error('readback');
      if (readFileSync(path, 'utf8') !== before) throw new Error('changed');
      const raw = readRaw(home);
      raw.accounts![account] = { ...entry, provider: id, apiKeyCommand: keyCommand(id) };
      raw.providers = { ...(raw.providers as object), [id]: row };
      writeRaw(home, raw); result.migrated.push(id);
    } catch {
      // 配置 rename 后 fsync 失败也可能已经生效；仍被引用的 key 不能撤掉。
      const committed = (() => { try { return readRaw(home).accounts?.[account]?.provider === id; } catch { return true; } })();
      if (wrote && created && !committed) { try { await bounded(() => keys!.delete(id)); } catch { /* 报统一失败，旧条目与旧配置都还在。 */ } }
      result.failed.push({ account, reason: deadline.controller.signal.aborted ? '供应商初始化超过 10 秒，请重试' : '旧钥匙串纳入失败，请重试' });
    }
  }
  return result;
  } finally { deadline.close(); }
}
