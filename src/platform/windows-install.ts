import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { acquireLock } from '../daemon/lock.ts';
import { readPrivateFile } from './private-read.ts';
import { windowsCurrentSid, windowsPrivateFiles } from './windows-private.ts';

type WindowsInstall = { version: 1; sid: string; palHome: string; hcSession: string; pipeSuffix: string; hcExecutable?: string };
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
    || typeof record.palHome !== 'string' || record.palHome.toLowerCase() !== realpathSync.native(home).toLowerCase() || typeof record.hcSession !== 'string' || !sessionPattern.test(record.hcSession)
    || (record.hcExecutable !== undefined && (typeof record.hcExecutable !== 'string' || !win32.isAbsolute(record.hcExecutable)))
    || typeof record.pipeSuffix !== 'string' || !/^[0-9a-f]{32}$/.test(record.pipeSuffix))
    throw new Error('Windows 安装记录无效');
  return record;
}

export function initWindowsInstall(home: string, migrateDefault = false, files = windowsPrivateFiles, sid = windowsCurrentSid(), hcExecutable?: string): WindowsInstall {
  if (hcExecutable !== undefined && !win32.isAbsolute(hcExecutable)) throw new Error('Windows hc 需要绝对路径');
  const palHome = realpathSync.native(home);
  const runtime = join(palHome, 'runtime');
  mkdirSync(runtime, { recursive: true });
  files.protect(runtime, 0o700);
  const unlock = acquireLock(join(runtime, 'windows-install.lock'));
  try {
    const existing = readWindowsInstall(palHome);
    if (existing) {
      if (existing.sid !== sid) throw new Error('Windows 安装记录的 SID 不一致');
      if ((!migrateDefault || existing.hcSession !== 'pal') && (hcExecutable === undefined || existing.hcExecutable === hcExecutable)) return existing;
    }
    const pipeSuffix = existing?.pipeSuffix ?? randomBytes(16).toString('hex');
    const hcSession = existing && (!migrateDefault || existing.hcSession !== 'pal')
      ? existing.hcSession : 'pal-' + pipeSuffix.slice(0, 12);
    const image = hcExecutable ?? existing?.hcExecutable;
    const record: WindowsInstall = { version: 1, sid, palHome, hcSession, pipeSuffix, ...(image === undefined ? {} : { hcExecutable: image }) };
    files.write(installPath(palHome), JSON.stringify(record) + '\n');
    return record;
  } finally { unlock(); }
}

export function windowsInstallEndpoint(home: string, ownerSid?: () => string): { session: string; address: string } | undefined {
  const record = readWindowsInstall(home);
  if (!record) return undefined;
  if (ownerSid && record.sid !== ownerSid()) throw new Error('Windows 安装记录的 SID 不一致');
  return { session: record.hcSession, address: String.raw`\\.\pipe\herdr-core-h${record.pipeSuffix}-${record.hcSession}.sock` };
}
