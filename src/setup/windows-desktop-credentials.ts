import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { protectWindowsCredentialPath } from '../platform/windows-state-audit.ts';
import { windowsPrivateFiles } from '../platform/windows-private.ts';

const maxSize = 1 << 20;

export function windowsDesktopCredentials(verb: string | undefined, name: string | undefined): number {
  const local = process.env.LOCALAPPDATA;
  if (!local || !/^[a-z]:[\\/]/i.test(local) || !isAbsolute(local) || process.env.HEYA_AGENT_TOKEN ||
      (name !== 'credentials.json' && name !== 'cloud.json') ||
      (verb !== 'read' && verb !== 'write' && verb !== 'delete')) return 1;
  const root = join(local, 'Heya');
  const desktop = join(root, 'desktop');
  const dir = join(desktop, 'credentials');
  const path = join(dir, name);
  try {
    for (const parent of [local, root, desktop, dir]) {
      if (verb === 'write' && (parent === desktop || parent === dir)) {
        try { mkdirSync(parent); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      if (!lstatSync(parent).isDirectory()) return 1;
    }
    protectWindowsCredentialPath(dir, true);
    if (verb === 'write') {
      const content = readBounded(0);
      windowsPrivateFiles.write(path, content.toString('utf8'));
    } else if (verb === 'delete') {
      unlinkSync(path);
    } else {
      process.stdout.write(readPrivateCredential(path));
    }
    return 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' && verb !== 'write' ? 3 : 1;
  }
}

// Setup can recognize a same-account device that the roster registered before
// local pairing, using the exact key Heya saved after authenticating to /api/me.
export function readInstalledDesktopCredentials(home: string): Buffer | undefined {
  const local = process.env.LOCALAPPDATA;
  if (!local || !isAbsolute(local)) return undefined;
  const root = join(local, 'Heya');
  if (join(root, 'heya').toLowerCase() !== home.toLowerCase()) return undefined;
  const desktop = join(root, 'desktop'), dir = join(desktop, 'credentials');
  try {
    for (const parent of [local, root, desktop, dir]) {
      if (!lstatSync(parent).isDirectory()) return undefined;
    }
    protectWindowsCredentialPath(dir, true);
    return readPrivateCredential(join(dir, 'credentials.json'));
  } catch { return undefined; }
}

function readPrivateCredential(path: string): Buffer {
  const checked = protectWindowsCredentialPath(path, false);
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size > BigInt(maxSize) ||
        info.dev !== checked.dev || info.ino !== checked.ino) throw new Error('Invalid Windows desktop credential file');
    return readBounded(fd);
  } finally { closeSync(fd); }
}

function readBounded(fd: number): Buffer {
  const data = Buffer.alloc(maxSize + 1);
  let offset = 0;
  while (offset < data.length) {
    const n = readSync(fd, data, offset, data.length - offset, null);
    if (n === 0) return data.subarray(0, offset);
    offset += n;
  }
  throw new Error('desktop credential input is too large');
}
