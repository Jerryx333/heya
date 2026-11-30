import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { closeSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseVersion } from '../agent/cli-watch.ts';
import { windowsSystem32 } from '../platform/processes.ts';
import { windowsHcEnv } from '../platform/windows-hc.ts';
import { windowsPrivateFiles } from '../platform/windows-private.ts';
import { hasWindowsPercentPath } from '../platform/windows-setup-paths.ts';
import { findWindowsExecutable } from '../platform/windows.ts';
import { hashWindowsTool, isLocalExe, verifyWindowsBinding, type ToolBinding, type WindowsTool } from '../platform/windows-tool-bindings.ts';
import { cliOlder, MIN_CLI_VERSION } from './local-cli.ts';
import { validateWindowsReleases, windowsToolReleases, type WindowsToolRelease } from './windows-tool-releases.ts';

export const minimumWindowsTool = { ...MIN_CLI_VERSION, hc: '0.1.22', git: '2.31.0', node: '22.19.0' };
export type ToolProbe = { path: string | null; version: string | null; usable: boolean; reason?: string; binding?: ToolBinding; bash?: ToolBinding };
const versionEnv = () => windowsHcEnv(process.env, { DISABLE_AUTO_UPDATE: 'true', DISABLE_UPDATES: '1' });

export function nativeWindowsExecutable(path: string): boolean {
  if (!isLocalExe(path) || !lstatSync(path).isFile()) return false;
  const fd = openSync(path, 'r');
  try {
    const dos = Buffer.alloc(64), pe = Buffer.alloc(26);
    if (readSync(fd, dos, 0, dos.length, 0) !== dos.length || dos.toString('ascii', 0, 2) !== 'MZ') return false;
    if (readSync(fd, pe, 0, pe.length, dos.readUInt32LE(60)) !== pe.length) return false;
    // PE32+ AMD64 image with executable flag, excluding DLLs.
    return pe.readUInt32LE(0) === 0x4550 && pe.readUInt16LE(4) === 0x8664
      && (pe.readUInt16LE(22) & 0x2002) === 2 && pe.readUInt16LE(24) === 0x20b;
  } finally { closeSync(fd); }
}

const versionOf = (path: string) => {
  const result = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 12_000, maxBuffer: 64 * 1024,
    windowsHide: true, env: versionEnv(), cwd: win32.dirname(path) });
  return result.status === 0 ? parseVersion(result.stdout) : undefined;
};

export function probeExecutable(path: string | undefined, minimum: string, deps = {
  realpath: (file: string) => realpathSync.native(file), native: nativeWindowsExecutable, version: versionOf, hash: hashWindowsTool,
}): ToolProbe {
  if (!path) return { path: null, version: null, usable: false, reason: 'missing' };
  if (path.includes('%')) return { path, version: null, usable: false, reason: 'path-percent' };
  if (!isLocalExe(path)) return { path, version: null, usable: false, reason: 'non-native' };
  try {
    const canonical = deps.realpath(path);
    if (canonical.includes('%')) return { path: canonical, version: null, usable: false, reason: 'path-percent' };
    if (!deps.native(canonical)) return { path, version: null, usable: false, reason: 'non-native' };
    const version = deps.version(canonical);
    if (!version || cliOlder(version, minimum)) return { path: canonical, version: version ?? null, usable: false, reason: version ? 'too-old' : 'version-unverified' };
    return { path: canonical, version, usable: true, binding: { path: canonical, version, sha256: deps.hash(canonical) } };
  } catch { return { path, version: null, usable: false, reason: 'unavailable' }; }
}

function gitProbe(probe: ToolProbe, bash?: string): ToolProbe {
  if (!probe.usable) return probe;
  if (bash && !/^[a-z]:.*[\\/]bin[\\/]bash\.exe$/i.test(bash)) return { ...probe, usable: false, reason: 'bash-unavailable' };
  const root = win32.dirname(win32.dirname(probe.path!));
  const candidates = bash ? [bash] : [win32.join(root, 'bin', 'bash.exe'), .../^(?:ucrt64|mingw64)$/i.test(win32.basename(root))
    ? [win32.join(win32.dirname(root), 'bin', 'bash.exe')] : []];
  for (const candidate of candidates) {
    const checked = probeExecutable(candidate, '3.0.0');
    if (checked.reason === 'path-percent') return { ...probe, usable: false, reason: checked.reason };
    if (checked.binding) return { ...probe, bash: checked.binding };
  }
  return { ...probe, usable: false, reason: 'bash-unavailable' };
}

export function probeWindowsTool(tool: WindowsTool, path?: string, expected?: ToolBinding, bash?: ToolBinding): ToolProbe {
  if ([path, bash?.path].some(value => value && hasWindowsPercentPath(value))) return { path: path ?? null, version: null, usable: false, reason: 'path-percent' };
  if (expected) {
    try { verifyWindowsBinding(expected); if (bash) verifyWindowsBinding(bash); }
    catch { return { path: expected.path, version: expected.version, usable: false, reason: 'binding-changed' }; }
  }
  const result = probeExecutable(path, minimumWindowsTool[tool]);
  const checked = tool === 'git' ? gitProbe(result, bash?.path) : result;
  if (checked.usable && expected && (checked.binding?.sha256 !== expected.sha256 || (bash && checked.bash?.sha256 !== bash.sha256)))
    return { path: expected.path, version: expected.version, usable: false, reason: 'binding-changed' };
  return checked;
}

export function discoverWindowsTool(tool: WindowsTool, local: string): ToolProbe {
  const user = homedir();
  const programs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[];
  const paths: Record<WindowsTool, string[]> = {
    claude: [win32.join(user, '.local', 'bin', 'claude.exe')],
    codex: [win32.join(user, '.local', 'bin', 'codex.exe')],
    git: programs.map(base => win32.join(base, 'Git', 'cmd', 'git.exe')),
    hc: [win32.join(local, 'Programs', 'herdr-core', 'herdr-core.exe'), 'herdr-core.exe'],
  };
  let failure: ToolProbe | undefined;
  const onPath = (process.env.PATH ?? '').split(';').filter(dir => /^[a-z]:[\\/]/i.test(dir));
  const nativePaths = onPath.flatMap(dir => [win32.join(dir, tool + '.exe'), ...(tool === 'hc' ? [win32.join(dir, 'herdr-core.exe')] : [])]);
  for (const candidate of new Set([...nativePaths, ...paths[tool], tool])) {
    const path = findWindowsExecutable(candidate);
    if (!path) continue;
    const probe = probeWindowsTool(tool, path);
    if (probe.usable) return probe;
    failure ??= probe;
  }
  return failure ?? probeExecutable(undefined, minimumWindowsTool[tool]);
}

const maximumDownloadBytes = 512 * 1024 * 1024;

async function download(url: string, path: string, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    try {
      const response = await fetch(url, { signal: timeout });
      if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:') {
        await response.body?.cancel();
        throw new Error('Windows 下载失败，HTTP ' + response.status);
      }
      let bytes = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          done(bytes <= maximumDownloadBytes ? null : new Error('Windows 下载超过大小上限'), chunk);
        },
      });
      await pipeline(response.body, limit, createWriteStream(path, { flags: 'wx' }), { signal: timeout });
      return;
    } catch {
      await rm(path, { force: true });
      signal.throwIfAborted();
      if (attempt === 2) throw new Error('Windows 下载失败，已尝试三次');
      await delay(500 * (2 ** attempt), undefined, { signal });
    }
  }
}

function extract(archive: string, directory: string, signal: AbortSignal): void {
  signal.throwIfAborted();
  // Windows inbox bsdtar extracts ZIP and TGZ without running package scripts.
  const result = spawnSync(windowsSystem32('tar.exe', process.env), ['-xf', archive, '-C', directory],
    { timeout: 120_000, windowsHide: true, stdio: 'ignore', env: versionEnv() });
  if (result.status !== 0) throw new Error('Windows 工具解包失败');
  signal.throwIfAborted();
}

function extractPortableGit(archive: string, directory: string, signal: AbortSignal): void {
  signal.throwIfAborted();
  const result = spawnSync(archive, ['-o' + directory, '-y'], {
    cwd: directory, timeout: 120_000, windowsHide: true, stdio: 'ignore', env: versionEnv(),
  });
  if (result.status !== 0) throw new Error('Windows PortableGit 解包失败');
  signal.throwIfAborted();
}

export async function extractCheckedWindowsTool(archive: string, directory: string, release: WindowsToolRelease,
  signal: AbortSignal, unpack = release.bash ? extractPortableGit : extract): Promise<void> {
  signal.throwIfAborted();
  if (hashWindowsTool(archive) !== release.sha256) throw new Error('Windows 下载的 SHA-256 不匹配');
  unpack(archive, directory, signal);
}

export async function installWindowsTool(tool: WindowsTool, toolsRoot: string, signal: AbortSignal): Promise<ToolProbe> {
  validateWindowsReleases();
  const release = windowsToolReleases[tool];
  const root = join(toolsRoot, tool);
  await mkdir(root, { recursive: true });
  windowsPrivateFiles.protect(root, 0o700);
  const destination = join(root, release.bash ? release.version + '-portable' : release.version);
  const stage = await mkdtemp(join(root, '.setup-'));
  try {
    const archive = join(stage, release.bash ? 'PortableGit.7z.exe' : 'download'), files = join(stage, 'files');
    await mkdir(files);
    await download(release.url, archive, signal);
    await extractCheckedWindowsTool(archive, files, release, signal);
    const exe = join(files, release.executable);
    const bashPath = release.bash && join(files, release.bash);
    const checked = probeExecutable(exe, minimumWindowsTool[tool]);
    const probe = tool === 'git' ? gitProbe(checked, bashPath) : checked;
    if (!probe.usable || !probe.binding || probe.version !== release.version) throw new Error('Windows 受管工具版本探测未通过');
    const binding = { ...probe.binding, path: join(destination, release.executable) };
    const bash = probe.bash && { ...probe.bash, path: join(destination, release.bash!) };
    try { await rename(files, destination); }
    catch (error) {
      // A previous invocation may have published the directory before writing the binding.
      if (!await lstat(destination).then(info => info.isDirectory(), () => false)) throw error;
      verifyWindowsBinding(binding);
      if (bash) verifyWindowsBinding(bash);
    }
    return { ...probe, path: binding.path, binding, ...(bash ? { bash } : {}) };
  } finally { await rm(stage, { recursive: true, force: true }); }
}
