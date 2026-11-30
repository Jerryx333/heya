import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { acquireLock } from '../daemon/lock.ts';
import { readPrivateFile } from './private-read.ts';
import { windowsCurrentSid, windowsPrivateFiles } from './windows-private.ts';

type WindowsInstall = { version: 1; sid: string; heyaHome: string; hcSession: string; pipeSuffix: string; hcExecutable?: string };
const installPath = (home: string) => join(home, 'runtime', 'windows-install.json');
const sessionPattern = /^[a-z][a-z0-9_-]{0,31}$/;

export function readWindowsInstall(home: string): WindowsInstall | undefined {
  let source: string;
  try { source = readPrivateFile(installPath(home), 16 * 1024, false, true); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const record = JSON.parse(source) as WindowsInstall | null;
  if (record?.version !== 1 || typeof record.sid !== 'string' || !/^S-1(?:-\d+)+$/.test(record.sid)
    || typeof record.heyaHome !== 'string' || record.heyaHome.toLowerCase() !== realpathSync.native(home).toLowerCase() || typeof record.hcSession !== 'string' || !sessionPattern.test(record.hcSession)
    || (record.hcExecutable !== undefined && (typeof record.hcExecutable !== 'string' || !win32.isAbsolute(record.hcExecutable)))
    || typeof record.pipeSuffix !== 'string' || !/^[0-9a-f]{32}$/.test(record.pipeSuffix))
    throw new Error('Windows 安装记录无效');
  return record;
}

export function initWindowsInstall(home: string, migrateDefault = false, files = windowsPrivateFiles, sid = windowsCurrentSid(), hcExecutable?: string): WindowsInstall {
  if (hcExecutable !== undefined && !win32.isAbsolute(hcExecutable)) throw new Error('Windows hc 需要绝对路径');
  const heyaHome = realpathSync.native(home);
  const runtime = join(heyaHome, 'runtime');
  mkdirSync(runtime, { recursive: true });
  files.protect(runtime, 0o700);
  const unlock = acquireLock(join(runtime, 'windows-install.lock'));
  try {
    const existing = readWindowsInstall(heyaHome);
    if (existing) {
      if (existing.sid !== sid) throw new Error('Windows 安装记录的 SID 不一致');
      if ((!migrateDefault || existing.hcSession !== 'heya') && (hcExecutable === undefined || existing.hcExecutable === hcExecutable)) return existing;
    }
    const pipeSuffix = existing?.pipeSuffix ?? randomBytes(16).toString('hex');
    const hcSession = existing && (!migrateDefault || existing.hcSession !== 'heya')
      ? existing.hcSession : 'heya-' + pipeSuffix.slice(0, 12);
    const image = hcExecutable ?? existing?.hcExecutable;
    const record: WindowsInstall = { version: 1, sid, heyaHome, hcSession, pipeSuffix, ...(image === undefined ? {} : { hcExecutable: image }) };
    files.write(installPath(heyaHome), JSON.stringify(record) + '\n');
    return record;
  } finally { unlock(); }
}

export function windowsInstallEndpoint(home: string, ownerSid?: () => string): { session: string; address: string } | undefined {
  const record = readWindowsInstall(home);
  if (!record) return undefined;
  if (ownerSid && record.sid !== ownerSid()) throw new Error('Windows 安装记录的 SID 不一致');
  return { session: record.hcSession, address: String.raw`\\.\pipe\herdr-core-h${record.pipeSuffix}-${record.hcSession}.sock` };
}
