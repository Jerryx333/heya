import { lstatSync, realpathSync, statSync, type BigIntStats } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { ACCOUNT_NAME, type Account } from '../config/accounts.ts';
import { isInitKeyCommand } from './init-key.ts';

const managedAccountName = new RegExp(ACCOUNT_NAME.source, 'i');

function identity(stat: BigIntStats | undefined, other: BigIntStats | undefined): boolean {
  return stat !== undefined && other !== undefined && stat.ino !== 0n
    && stat.dev === other.dev && stat.ino === other.ino;
}

function lookup(stat: typeof statSync, path: string): BigIntStats | undefined {
  try { return stat(path, { bigint: true }); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
}

function keyReference(value: unknown): string | undefined {
  return Array.isArray(value) && value.every(arg => typeof arg === 'string') && isInitKeyCommand(value, false)
    ? value[3] : undefined;
}

export function windowsAccountFiles(heyaHome: string, found: Account,
  left: readonly Record<string, unknown>[], stat = statSync, entry = lstatSync,
  canonicalize: (file: string) => string = realpathSync.native,
  localHome = process.env.CODEX_HOME ?? path.join(homedir(), '.codex'), paths = path): { key?: string; codexParent?: string } {
  const home = paths.resolve(heyaHome);
  if (found.kind === 'api' || found.kind === 'native-api') {
    const file = keyReference(found.apiKeyCommand);
    if (!file || !identity(lookup(stat, home), lookup(stat, paths.dirname(file)))) return {};
    const managed = paths.join(home, paths.basename(file));
    const managedEntry = lookup(entry, managed);
    if (!managedEntry?.isFile() || !identity(managedEntry, lookup(stat, file))) return {};
    const shared = left.some(other => {
      const reference = keyReference(other.apiKeyCommand);
      return reference !== undefined && identity(managedEntry, lookup(stat, reference));
    });
    return shared ? {} : { key: managed };
  }
  if (found.kind === 'chatgpt' && found.home) {
    const actual = lookup(stat, found.home);
    if (!actual?.isDirectory() || identity(actual, lookup(stat, localHome))) return {};
    // A different account can be the last reference to this managed directory.
    const canonical = canonicalize(found.home);
    const parent = paths.dirname(canonical);
    const accounts = paths.join(home, 'accounts');
    const managedParent = paths.join(accounts, paths.basename(parent));
    const managed = lookup(entry, paths.join(managedParent, 'codex'));
    if (!managedAccountName.test(paths.basename(parent)) || !managed?.isDirectory()
      || !lookup(entry, accounts)?.isDirectory() || !lookup(entry, managedParent)?.isDirectory()
      || !identity(lookup(stat, accounts), lookup(stat, paths.dirname(parent))) || !identity(managed, actual)) return {};
    const shared = left.some(other => other.kind === 'chatgpt' && typeof other.home === 'string'
      && identity(managed, lookup(stat, other.home)));
    return shared ? {} : { codexParent: managedParent };
  }
  return {};
}
