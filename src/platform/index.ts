import { mkdirSync } from 'node:fs';
import { isAbsolute, join, win32 } from 'node:path';
import { homedir } from 'node:os';
import { fsyncDirectory } from '../store/atomic.ts';
import { posixCommands, posixHookIpc, posixIpc, posixPrivateFiles } from './posix.ts';
import { windowsCommands, windowsIpc } from './windows.ts';
import { readWindowsInstall, windowsInstallEndpoint } from './windows-install.ts';
import { ensureWindowsHc, windowsHcEnv } from './windows-hc.ts';
import { windowsHcIdentity, WindowsHcIdentityError } from './windows-hc-identity.ts';
import { windowsHookIpc } from './windows-hook.ts';
import { windowsCurrentSid, windowsPrivateFiles } from './windows-private.ts';

import { createWindowsProcesses, posixProcesses } from './processes.ts';
import { auditWindowsState } from './windows-state-audit.ts';
import { isWindows } from './os.ts';
import { windowsBoundTool } from './windows-tool-bindings.ts';

export { isWindows };
export const hookIpc = isWindows ? windowsHookIpc : posixHookIpc;
export const privateFiles = isWindows ? windowsPrivateFiles : posixPrivateFiles;
export const syncHookDirectory = isWindows ? () => {} : fsyncDirectory;
export const localIpc = isWindows ? windowsIpc : posixIpc;
export const commands = isWindows ? windowsCommands : posixCommands;

export function hcRuntimeEndpoint(session = 'heya', home = homedir(), state?: string): { session: string; address: string } {
  if (!isWindows) return { session, address: localIpc.hcEndpoint({ session, home, env: process.env }).address };
  return windowsHcEndpoint(session, home, state ?? heyaStateHome(), process.env, windowsCurrentSid);
}

export function hcSocketPath(session = 'heya', home = homedir(), state?: string): string {
  return hcRuntimeEndpoint(session, home, state).address;
}

export function windowsHcEndpoint(session: string, home: string, state: string, env: NodeJS.ProcessEnv, ownerSid?: () => string) {
  return windowsInstallEndpoint(state, ownerSid)
    ?? { session, address: windowsIpc.hcEndpoint({ session, home, env, ignoreEnvSocket: true }).address };
}

export function hcTerminalEnv(address: string, session: string, explicit: Record<string, string>, windows = isWindows): Record<string, string> {
  return windows ? windowsHcEnv(process.env, { ...explicit, HC_SOCKET: address, HC_SESSION: session }) : explicit;
}

const hcIdentities = new Map<string, ReturnType<typeof windowsHcIdentity>>();

export async function authorizeHcConnection(address: string): Promise<void> {
  if (!isWindows) return;
  const identity = hcIdentities.get(address);
  if (!identity) throw new WindowsHcIdentityError();
  await identity.verify();
}

export function invalidateHcConnection(address: string): void { hcIdentities.get(address)?.invalidate(); }

export function connectHc(address: string) {
  const socket = localIpc.connect({ kind: isWindows ? 'pipe' : 'unix', address });
  const identity = hcIdentities.get(address);
  if (identity) socket.once('error', () => identity.invalidate());
  return socket;
}

export function installedWindowsHcTarget(state: string, address: string, executable: string) {
  const record = readWindowsInstall(state);
  return { address, sid: record?.sid ?? windowsCurrentSid(), executable: windowsBoundTool(state, 'hc') ?? record?.hcExecutable ?? executable };
}
export { START_LINE_LIMIT } from './posix.ts';

export const localProcesses = isWindows ? createWindowsProcesses() : posixProcesses;
export const appStopSignals: readonly NodeJS.Signals[] = isWindows ? ['SIGINT', 'SIGTERM'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
export const manualDaemon = 'Windows 请用 heya service install 管理开机自启，查看状态用 heya status --json；手动启动的后台请在原终端退出后再启动';

export function heyaStateHome(env = process.env, home = homedir(), windows = isWindows): string {
  if (env.HEYA_HOME !== undefined) return env.HEYA_HOME;
  return windows ? win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'Heya', 'heya') : join(home, '.heya');
}

export function absoluteCommandPath(path: string): boolean {
  return isWindows ? win32.isAbsolute(path) : isAbsolute(path);
}

export function windowsHcExecutable(home: string, state = heyaStateHome()): string {
  return (isWindows ? windowsBoundTool(state, 'hc') : undefined) ?? commands.findExecutable('herdr-core') ?? commands.findExecutable('hc')
    ?? win32.join(process.env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'Programs', 'herdr-core', 'herdr-core.exe');
}

export function localProgram(path: string, name = win32.basename(path), windows = isWindows): string {
  if (!windows) return path;
  const bound = isWindows && (name === 'claude' || name === 'codex' || name === 'git' || name === 'hc' || name === 'herdr-core')
    ? windowsBoundTool(heyaStateHome(), name === 'herdr-core' ? 'hc' : name) : undefined;
  const executable = bound ?? (isWindows && win32.isAbsolute(path) ? path : windowsCommands.findExecutable(name));
  if (!executable) throw new Error(`Windows PATH 中找不到 ${name}`);
  return executable;
}

export function macProgram(path: string, windows = isWindows): string {
  if (windows) throw new Error(`Windows 暂不支持 ${win32.basename(path)}`);
  return path;
}

export function protectStateDirectory(path: string, files = privateFiles, windows = isWindows): void {
  if (!windows) return;
  mkdirSync(path, { recursive: true });
  files.protect(path, 0o700);
}

export function privateStateIssues(home: string): string[] {
  return isWindows ? auditWindowsState(home) : [];
}

export function verifyStartupState(home: string): void {
  const issues = privateStateIssues(home);
  if (!issues.length) return;
  for (const path of issues) console.error(`Windows 私有权限无法验证：${JSON.stringify(path)}`);
  throw new Error('Windows 私有状态权限复查失败');
}

export async function prepareHcRuntime(session: string, executable: string | undefined, state: string, launch = true) {
  const home = homedir();
  const endpoint = hcRuntimeEndpoint(session, home, state);
  if (isWindows) {
    const target = installedWindowsHcTarget(state, endpoint.address, executable ?? windowsHcExecutable(home));
    const identity = windowsHcIdentity(target);
    if (launch) await ensureWindowsHc(target.executable, endpoint.address, endpoint.session, identity.probe);
    else await identity.verify();
    hcIdentities.set(endpoint.address, identity);
  }
  return endpoint;
}
