import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PrivateFiles } from './types.ts';
import { replaceWindowsFile } from './windows-rename.ts';
import { windowsSystem32 } from './processes.ts';

export function isPrivateWindowsDacl(sddl: string, userSid: string, directory = false): boolean {
  const dacl = /^D:((?:P|AR|AI)*)((?:\([^()]*\))+)$/.exec(sddl.split('S:', 1)[0]!);
  if (!dacl?.[1]?.includes('P')) return false;

  let ownGrant = false;
  for (const [, ace] of dacl[2]!.matchAll(/\(([^()]*)\)/g)) {
    const fields = ace!.split(';');
    const [type, flags, rights, object, inheritedObject, trustee] = fields;
    if (fields.length !== 6 || !trustee) return false;
    if (type !== 'A' || flags?.includes('ID') || object || inheritedObject) return false;
    if (trustee !== userSid && trustee !== 'SY' && trustee !== 'S-1-5-18') return false;
    if (trustee === userSid && /^(?:FA|0x0*1f01ff)$/i.test(rights ?? '') &&
      (directory ? flags === 'OICI' || flags === 'CIOI' : flags === '')) ownGrant = true;
  }
  return ownGrant;
}

let currentSid: string | undefined;

export function windowsCurrentSid(env = process.env, run = execFileSync): string {
  if (env === process.env && run === execFileSync && currentSid) return currentSid;
  const csv = run(windowsSystem32('whoami.exe', env), ['/user', '/fo', 'csv', '/nh'],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  const sid = /"(S-1(?:-\d+)+)"\s*$/i.exec(csv)?.[1];
  if (!sid) throw new Error('whoami 未返回当前用户的 SID');
  if (env === process.env && run === execFileSync) currentSid = sid;
  return sid;
}

export function windowsFileProtection(env = process.env, run: typeof execFileSync = execFileSync) {
  let userSid: string | undefined;
  return (path: string, verify: boolean): void => {
    try {
      const stat = lstatSync(path);
      if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Windows 私有文件路径不是单链接普通文件或目录');
      const flags = stat.isDirectory() ? '(OI)(CI)' : '';
      userSid ??= windowsCurrentSid(env, run);
      const icacls = windowsSystem32('icacls.exe', env);
      const options = { windowsHide: true, stdio: 'ignore', timeout: 5000 } as const;
      run(icacls, [path, '/setowner', `*${userSid}`, '/L'], options);
      run(icacls, [path, '/inheritance:r', '/grant:r', `*${userSid}:${flags}F`, '/remove:g', '*S-1-5-32-544', '/L'], options);
      if (verify) {
        const directory = mkdtempSync(join(tmpdir(), 'heya-acl-'));
        try {
          const output = join(directory, 'acl.txt');
          run(icacls, [path, '/save', output, '/L'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
          const [, sddl] = readFileSync(output, 'utf16le').split(/\r?\n/, 2);
          if (!sddl || !isPrivateWindowsDacl(sddl, userSid, stat.isDirectory())) {
            throw new Error('icacls /save 返回的 DACL 未通过私有权限检查');
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }
    } catch (cause) {
      throw new Error('无法用 icacls 将 Windows 私有文件限制为当前用户', { cause });
    }
  };
}

export function createWindowsPrivateFiles(protect = windowsFileProtection(), replace = replaceWindowsFile): PrivateFiles {
  return {
    protect(path) { protect(path, true); },
    write(path, content) {
      const temporary = join(dirname(path), `.tmp-${randomBytes(12).toString('hex')}`);
      const created = openSync(temporary, 'wx');
      try {
        // Set and verify the DACL while the temporary file is empty.
        closeSync(created);
        protect(temporary, true);
        const fd = openSync(temporary, 'r+');
        try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
        replace(temporary, path);
      } finally {
        try { unlinkSync(temporary); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    },
  };
}

export const windowsPrivateFiles = createWindowsPrivateFiles();
