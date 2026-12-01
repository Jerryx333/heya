import { appDispatchEnv, appEngine } from '../agents/app-registry.ts';
import { isWindows, privateFiles } from '../platform/index.ts';
import { windowsSystem32 } from '../platform/processes.ts';
import { say } from '../l10n/index.ts';
// What dispatch needs on a friend's Mac ( stage 1.5, docs/proposals/friend-multi-ai.md
// 第 1 节; decisions //): aiw, carried in Heya's engine beside heya, and a
// Python of its own, downloaded only once there are two seats to dispatch between. It comes
// from our download directory (where Heya's updates are, not GitHub), checked against the
// SHA-256 pinned here, and lands in $HEYA_HOME/runtime: the Mac's own Python is never used
// or touched. A download that fails or does not check out leaves nothing behind: only
// dispatch waits, the rest of heya runs as before, and it can be tried again.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';

// python-build-standalone's build of CPython, install_only_stripped (17.2 MB, 53 MB unpacked).
export const PYTHON = {
  version: '3.11.13',
  file: 'cpython-3.11.13+20250612-aarch64-apple-darwin-install_only_stripped.tar.gz',
  sha256: '3cc448659ee0d6aff8a90ca0dcaf00c29974f5d48ccc2c37e7a6e3baa6806005',
  bytes: 18_003_784,
};
// The same build for Windows x64 ( 第 4 步): Windows friends' dispatch, published beside it
// (apps/desktop/scripts/publish-runtime.sh). Unpacked, python.exe sits at python/python.exe.
export const WINDOWS_PYTHON = {
  version: '3.11.13',
  file: 'cpython-3.11.13+20250612-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
  sha256: '22c2ab8be0d4028ddc115583f2c41c57ee269c115ef48a41ddde9adba5bac15b',
  bytes: 25_430_260,
};
const pythonFor = (windows: boolean) => windows ? WINDOWS_PYTHON : PYTHON;
// Beside Heya's updates; HEYA_RUNTIME_URL names another (a trial's, a test's).

export type DispatchPaths = { runtime: string; python: string; marker: string; state: string; aiwConfig: string; bin: string };
// Windows ( 第 4 步): python-build-standalone puts python.exe at the top of its folder.
const pythonExe = (folder: string, windows: boolean) => windows ? join(folder, 'python.exe') : join(folder, 'bin', 'python3');
export function dispatchPaths(heyaHome: string, windows = isWindows): DispatchPaths {
  const runtime = join(heyaHome, 'runtime');
  return { runtime, python: pythonExe(join(runtime, `python-${pythonFor(windows).version}`), windows), marker: join(runtime, 'dispatch.json'),
    state: join(runtime, 'aiw-state'), aiwConfig: join(runtime, 'aiw-seats.json'), bin: join(runtime, 'bin') };
}
// The aiw Heya's engine carries: engine/aiw beside engine/heya, in an engine (its engine.json).
// The owner's heya has none: the aiw checkout beside it is the owner's own (~/code/ai/aiw).
// On Windows its entry is bin/aiw.cmd, which runs aiw_windows.py (aiwArgv runs that directly:
// Node starts no.cmd without a shell).
export const bundledAiw = (repoRoot: string, windows = isWindows): string | undefined => {
  const bin = join(repoRoot, '..', 'aiw', 'bin', windows ? 'aiw.cmd' : 'aiw');
  return existsSync(join(repoRoot, '..', 'engine.json')) && existsSync(bin) ? bin : undefined;
};
export function aiwArgv(bin: string, python: string, args: readonly string[], windows = isWindows): [string, string[]] {
  return windows ? [python, ['-X', 'utf8', join(bin, '..', '..', 'aiw_windows.py'), ...args]] : [bin, [...args]];
}

// Dispatch can run here: this Python was installed and checked, and the engine has aiw.
export function dispatchReady(heyaHome: string, repoRoot: string, windows = isWindows): boolean {
  const paths = dispatchPaths(heyaHome, windows);
  if (!bundledAiw(repoRoot, windows) || !existsSync(paths.python)) return false;
  try { return (JSON.parse(readFileSync(paths.marker, 'utf8')) as { python?: unknown }).python === pythonFor(windows).version; } catch { return false; }
}

// What aiw from the engine runs with: its Python, a state and a seat table of heya's, and no
// bytecode written into the signed App.
function aiwVars(paths: DispatchPaths): Record<string, string> {
  return { AIW_PYTHON: paths.python, AIW_STATE: paths.state, AIW_CONFIG: paths.aiwConfig, PYTHONDONTWRITEBYTECODE: '1' };
}
// A session's: those, and `aiw` first on its PATH (runtime/bin, see writeAiwCommand).
export function dispatchEnv(heyaHome: string, repoRoot: string, path = process.env.PATH ?? ''): Record<string, string> {
  const paths = dispatchPaths(heyaHome);
  if (!dispatchReady(heyaHome, repoRoot)) return {};
  const engine = appEngine(repoRoot);
  return { ...aiwVars(paths), ...appDispatchEnv(heyaHome, repoRoot), PATH: [paths.bin, engine?.root, path].filter(Boolean).join(isWindows ? ';' : ':') };
}
// Only automatically planned seats use the engine's dispatch environment.
export function sessionDispatchEnv(config: Pick<Config, 'plannedSeats' | 'agentCatalogVersion' | 'aiwConfig'>, heyaHome: string, repoRoot: string, path = process.env.PATH ?? ''): Record<string, string> {
  const env = config.plannedSeats ? dispatchEnv(heyaHome, repoRoot, path) : {};
  return config.aiwConfig ? { ...env, AIW_CONFIG: config.aiwConfig } : env;
}
import { shellQuote as sh } from '../security/shell.ts';
const shq = sh;
// runtime/bin/aiw: the engine's aiw with what it runs with, the same from a session's login
// shell (whose profile may rebuild PATH: the session's own PATH entry is then not first)
// and from the friend's own terminal. Written again at each start: Heya may have moved.
export function writeAiwCommand(heyaHome: string, repoRoot: string, windows = isWindows): void {
  const aiw = bundledAiw(repoRoot, windows);
  if (aiw && dispatchReady(heyaHome, repoRoot, windows)) writeWrapper(dispatchPaths(heyaHome, windows), aiw, appDispatchEnv(heyaHome, repoRoot), appEngine(repoRoot)?.root, windows);
}
function writeWrapper(paths: DispatchPaths, aiw: string, appEnv: Record<string, string> = {}, engineRoot?: string, windows = isWindows): void {
  mkdirSync(paths.bin, { recursive: true, mode: 0o700 });
  if (windows) return writeWindowsWrappers(paths, aiw, { ...aiwVars(paths), ...appEnv }, engineRoot);
  const exports = Object.entries({ ...aiwVars(paths), ...appEnv }).map(([key, value]) => `export ${key}=${sh(value)}`).join('\n');
  const enginePath = engineRoot ? `\nexport PATH=${sh(engineRoot)}:"$PATH"` : '';
  const file = join(paths.bin, 'aiw');
  atomicWritePrivate(file, `#!/bin/sh\n# Written by heya (src/seats/runtime.ts): Heya's aiw.\n${exports}${enginePath}\nunset HEYA_AGENT_TOKEN\nexec ${sh(aiw)} "$@"\n`);
  privateFiles.protect(file, 0o700);
}

// Windows: runtime/bin/aiw for Claude Code's Git Bash, runtime/bin/aiw.cmd for cmd and PowerShell (Codex).
// Both run the engine's aiw_windows.py on Heya's Python, in UTF-8 mode.
const msysPath = (path: string) => path.replace(/^([A-Za-z]):[\\/]/, (_, drive: string) => `/${drive.toLowerCase()}/`).replace(/\\/g, '/');
// cmd.exe reads a.cmd in the console's code page (936 on Chinese Windows), not UTF-8: a user name like
// 张三 in a path written out would break it. So paths start from what cmd expands itself (%~dp0 for this
// folder, then the user's folders), which keeps the file ASCII for the usual layout; only a path left
// with other characters switches the code page to UTF-8 for this file (review of  第 4 步).
function cmdValue(value: string, prefixes: readonly (readonly [string, string])[] = []): string {
  if (/["\r\n]/.test(value)) throw new Error('aiw.cmd: 路径里有引号或换行');
  const lower = value.toLowerCase();
  const hit = prefixes.find(([path]) => path && (lower === path.toLowerCase() || /^[\\/]/.test(lower.slice(path.length)) && lower.startsWith(path.toLowerCase())));
  return hit ? hit[1] + value.slice(hit[0].length).replace(/%/g, '%%') : value.replace(/%/g, '%%');
}
function cmdPrefixes(paths: DispatchPaths): [string, string][] {
  const env = (name: string) => process.env[name] ?? '';
  return ([[paths.bin, '%~dp0.'], [paths.runtime, '%~dp0..'], [env('LOCALAPPDATA'), '%LOCALAPPDATA%'], [env('APPDATA'), '%APPDATA%'],
    [env('USERPROFILE'), '%USERPROFILE%']] as [string, string][]).filter(([path]) => path !== '').map(([path, name]) => [path.replace(/[\\/]+$/, ''), name]);
}
function writeWindowsWrappers(paths: DispatchPaths, aiw: string, vars: Record<string, string>, engineRoot?: string): void {
  const [python, [, , entry]] = aiwArgv(aiw, paths.python, [], true);
  const all = { ...vars, PYTHONUTF8: '1' };
  const sh = [`#!/bin/sh`, `# Written by heya (src/seats/runtime.ts): Heya's aiw.`,
    ...Object.entries(all).map(([key, value]) => `export ${key}=${shq(value)}`),
    ...(engineRoot ? [`export PATH=${shq(msysPath(engineRoot))}:"$PATH"`] : []),
    'unset HEYA_AGENT_TOKEN', `exec ${shq(msysPath(python))} -X utf8 ${shq(entry!)} "$@"`, ''].join('\n');
  const prefixes = cmdPrefixes(paths), value = (v: string) => cmdValue(v, prefixes);
  const lines = [...Object.entries(all).map(([key, v]) => `set "${key}=${value(v)}"`),
    ...(engineRoot ? [`set "PATH=${value(engineRoot)};%PATH%"`] : []),
    'set "HEYA_AGENT_TOKEN="', `"${value(python)}" -X utf8 "${value(entry!)}" %*`];
  const ascii = lines.every(line => /^[\x20-\x7e]*$/.test(line));
  const cmd = ['@echo off', `rem Written by heya (src/seats/runtime.ts): Heya's aiw.`, 'setlocal',
    ...(ascii ? [] : ['for /f "tokens=2 delims=:." %%c in (\'chcp\') do set "HEYA_CP=%%c"', 'chcp 65001 >nul']),
    ...lines, ...(ascii ? ['exit /b %ERRORLEVEL%'] : ['set "HEYA_RC=%ERRORLEVEL%"', 'chcp %HEYA_CP% >nul', 'exit /b %HEYA_RC%']), ''].join('\r\n');
  for (const [name, body] of [['aiw', sh], ['aiw.cmd', cmd]] as const) {
    const file = join(paths.bin, name);
    atomicWritePrivate(file, body);
    privateFiles.protect(file, 0o700);
  }
}

export type InstallError = 'offline' | 'checksum' | 'broken' | 'no-aiw';
export class DispatchInstallError extends Error {
  readonly code: InstallError;
  constructor(code: InstallError, message: string) { super(message); this.code = code; }
}
export type InstallDeps = { heyaHome: string; repoRoot: string; fetch?: typeof fetch; url?: string; signal?: AbortSignal; progress?(done: number, total: number): void;
  // Tests: another package (a fake Python) with its own checksum.
  python?: Pick<typeof PYTHON, 'file' | 'sha256' | 'bytes'> };

// Downloads, checks and unpacks the Python, then has aiw start on it; only then is the
// marker written that makes dispatchReady true.
export async function installDispatch(deps: InstallDeps, windows = isWindows): Promise<void> {
  const aiw = bundledAiw(deps.repoRoot, windows);
  if (!aiw) throw new DispatchInstallError('no-aiw', say().accountDispatchMissing);
  const base = deps.url ?? process.env.HEYA_RUNTIME_URL;
  if (!base) throw new DispatchInstallError('offline', say().accountDispatchOffline);
  const pkg = deps.python ?? pythonFor(windows), paths = dispatchPaths(deps.heyaHome, windows), url = `${base}/${encodeURIComponent(pkg.file)}`;
  mkdirSync(paths.runtime, { recursive: true, mode: 0o700 });
  let body: Buffer;
  try {
    const response = await (deps.fetch ?? fetch)(url, { signal: deps.signal });
    if (!response.ok || !response.body) throw new Error(String(response.status));
    const chunks: Buffer[] = [];
    let done = 0;
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk)); done += chunk.byteLength;
      if (done > pkg.bytes * 2) throw new DispatchInstallError('checksum', say().accountDispatchWrongDownload);
      deps.progress?.(done, pkg.bytes);
    }
    body = Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof DispatchInstallError) throw error;
    throw new DispatchInstallError('offline', say().accountDispatchOffline);
  }
  if (createHash('sha256').update(body).digest('hex') !== pkg.sha256) throw new DispatchInstallError('checksum', say().accountDispatchChecksum);
  const stage = join(paths.runtime, `.python-${process.pid}-${Date.now()}`), target = join(paths.runtime, `python-${pythonFor(windows).version}`);
  try {
    mkdirSync(stage, { recursive: true });
    const tarball = join(stage, 'python.tar.gz');
    writeFileSync(tarball, body);
    // Its checksum is pinned above; macOS's bsdtar also refuses members with.. or a leading /.
    // Windows: its own bsdtar, never Git's GNU tar (which reads C: as a remote host).
    const untar = spawnSync(windows ? windowsSystem32('tar.exe', process.env) : 'tar', ['-xzf', tarball, '-C', stage], { stdio: 'ignore', windowsHide: true });
    rmSync(tarball, { force: true });
    if (untar.status !== 0) throw new DispatchInstallError('broken', say().accountDispatchUnpack);
    // aiw starts on it: the version check every aiw command makes, and its dispatch switch.
    const staged = pythonExe(join(stage, 'python'), windows), [program, args] = aiwArgv(aiw, staged, ['status'], windows);
    const check = spawnSync(program, args, { env: { ...process.env, AIW_PYTHON: staged, AIW_STATE: paths.state, PYTHONDONTWRITEBYTECODE: '1' }, stdio: 'ignore', timeout: 30_000, windowsHide: true });
    if (check.status !== 0) throw new DispatchInstallError('broken', say().accountDispatchBroken);
    rmSync(target, { recursive: true, force: true });
    renameSync(join(stage, 'python'), target);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  // The command first, the marker last: a failure before it leaves nothing that reads as installed.
  try { writeWrapper(paths, aiw, {}, undefined, windows); }
  catch { throw new DispatchInstallError('broken', say().accountDispatchWrite); }
  atomicWritePrivate(paths.marker, `${JSON.stringify({ python: pythonFor(windows).version })}\n`);
}
