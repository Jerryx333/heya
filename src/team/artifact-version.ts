import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readlinkSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const artifactGitArgs = ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false'];
export function artifactGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } as NodeJS.ProcessEnv;
  for (const key of Object.keys(env)) if (key.startsWith('GIT_') && !['GIT_NO_LAZY_FETCH', 'GIT_TERMINAL_PROMPT'].includes(key)) delete env[key];
  return env;
}

export type ArtifactVersion = { artifactVersion: string; artifactReason?: string };
const unbound = (artifactReason: string): ArtifactVersion => ({ artifactVersion: '无法绑定', artifactReason });
const MAX_FILES = 4096, MAX_ENTRIES = 8192, MAX_BYTES = 64 * 1024 * 1024;
const skipped = (name: string) => name === '.git' || name === 'node_modules' || name.startsWith('.heya-order-');

function directoryVersion(root: string, bounded: boolean, head?: string): ArtifactVersion {
  const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
  if (head) hash.update(head + '\n');
  const deadline = bounded ? performance.now() + 500 : Infinity;
  let files = 0, entries = 0, bytes = 0;
  const walk = (dir: string, relative: string, depth: number) => {
    if (depth > 64) throw new RangeError();
    const names: string[] = [], handle = opendirSync(dir);
    try {
      for (let entry; (entry = handle.readSync()) !== null;) {
        if (++entries > MAX_ENTRIES || performance.now() > deadline) throw new RangeError();
        if (!skipped(entry.name)) names.push(entry.name);
      }
    } finally { handle.closeSync(); }
    for (const name of names.sort()) {
      const path = join(dir, name), key = relative + name, info = lstatSync(path);
      if (info.isDirectory()) { walk(path, key + '/', depth + 1); continue; }
      if (bounded && info.isSymbolicLink()) {
        hash.update(JSON.stringify([key, 'symlink', readlinkSync(path)]) + '\n');
        continue;
      }
      if (!info.isFile()) continue;
      if (++files > MAX_FILES || (bytes += info.size) > MAX_BYTES) throw new RangeError();
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = fstatSync(fd);
        if (!before.isFile() || before.ino !== info.ino || before.dev !== info.dev || before.size !== info.size) throw new Error();
        hash.update(JSON.stringify([key, info.size]) + '\n');
        for (let left = info.size; left > 0;) {
          if (bounded && performance.now() > deadline) throw new RangeError();
          const count = readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
          if (!count) throw new Error();
          hash.update(buffer.subarray(0, count));
          left -= count;
        }
        const after = fstatSync(fd);
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error();
      } finally { closeSync(fd); }
    }
  };
  try {
    walk(root, '', 0);
    return files ? { artifactVersion: `sha256:${hash.digest('hex')}` } : unbound('目录没有可摘要的普通文件');
  } catch (error) { return unbound(error instanceof RangeError ? '目录文件数、字节数或层级超限' : '目录文件不可读或摘要期间有变化'); }
}

export function captureArtifactVersion(cwd: string, includeWorktree = false): ArtifactVersion {
  try {
    if (!isAbsolute(cwd)) return unbound('工作目录不是绝对路径');
    const root = realpathSync(cwd);
    if (!lstatSync(root).isDirectory()) return unbound('工作目录不可用');
    const result = spawnSync('git', [...artifactGitArgs, 'rev-parse', '--verify', 'HEAD^{commit}'], {
      cwd: root, env: artifactGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    });
    if (result.status === 0 && commitId.test(result.stdout.trim())) return includeWorktree ? directoryVersion(root, true, result.stdout.trim()) : { artifactVersion: result.stdout.trim() };
    if (result.status !== null && result.stderr.startsWith('fatal: not a git repository')) return directoryVersion(root, includeWorktree);
    return unbound('Git HEAD 不可用或检查失败／超时');
  } catch { return unbound('工作目录不可读或不存在'); }
}

export function shortArtifactVersion(version: string | null | undefined): string | null | undefined {
  if (!version) return version;
  if (commitId.test(version)) return version.slice(0, 12);
  return version.startsWith('sha256:') ? version.slice(0, 19) : version;
}
