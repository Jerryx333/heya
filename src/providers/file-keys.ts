import { mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { protectStateDirectory } from '../platform/index.ts';
import { readPrivateFile } from '../platform/private-read.ts';
import type { PrivateFiles } from '../platform/types.ts';
import type { Keychain } from './keychain.ts';

export const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function keyPath(home: string, id: string): string {
  if (!PROVIDER_ID.test(id)) throw new Error('供应商 ID 不合法');
  return join(home, 'provider-keys', `key-${id}.secret`);
}

export function readProviderKey(home: string, id: string): string | undefined {
  const path = keyPath(home, id);
  try {
    return readPrivateFile(path, 64 * 1024).replace(/\r?\n$/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error('无法读取供应商密钥文件');
  }
}

export function fileKeychain(home: string, files: PrivateFiles): Keychain {
  return {
    async read(id) { return readProviderKey(home, id); },
    async write(id, key) {
      const path = keyPath(home, id);
      mkdirSync(join(home, 'provider-keys'), { recursive: true });
      protectStateDirectory(join(home, 'provider-keys'), files);
      files.write(path, key);
    },
    async delete(id) {
      try { unlinkSync(keyPath(home, id)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('供应商密钥文件删除失败');
      }
    },
  };
}

export function readSecretCli(home: string, args: readonly string[]): number {
  try {
    if (args.length !== 1) throw new Error();
    const key = readProviderKey(home, args[0]);
    if (!key) throw new Error();
    process.stdout.write(`${key}\n`);
    return 0;
  } catch {
    process.stderr.write('无法读取供应商密钥，请检查 ID 和本机密钥文件。\n');
    return 1;
  }
}
