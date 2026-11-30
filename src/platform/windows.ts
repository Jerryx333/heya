import { readFileSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { join, win32 } from 'node:path';
import { parse } from 'smol-toml';
import { windowsSystem32 } from './processes.ts';
import type { Commands, HcEndpointOptions, LocalIpc } from './types.ts';

function configSocket({ env, home }: HcEndpointOptions): string | undefined {
  const base = env.XDG_CONFIG_HOME || env.APPDATA || join(env.USERPROFILE || home, 'AppData', 'Roaming');
  let source: string;
  try {
    source = readFileSync(join(base, 'herdr-core', 'config.toml'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let socket: unknown;
  try { ({ socket } = parse(source)); }
  catch { throw new Error('Invalid hc config TOML'); }
  if (socket !== undefined && typeof socket !== 'string') throw new Error('Invalid hc config socket');
  return socket;
}

export const windowsIpc: LocalIpc = {
  hcEndpoint(options) {
    const { env } = options;
    const session = options.session.trim() || 'default';
    if (session === '.' || session === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(session)) throw new Error('Invalid hc session');
    const user = (env.USERNAME ?? '').replace(/[^A-Za-z0-9]/g, '');
    const address = (!options.ignoreEnvSocket && env.HC_SOCKET) || (options.configSocket ?? configSocket(options)) ||
      String.raw`\\.\pipe\herdr-core-${user}-${session}.sock`;
    if (!/^\\\\\.\\pipe\\[^\0]+$/i.test(address)) throw new Error('Invalid local hc pipe');
    return { kind: 'pipe', address };
  },
  connect: endpoint => connect(endpoint.address),
};

export const windowsCommands: Commands = {
  alwaysDefersFirstPrompt: true,
  agentLaunch(argv, firstPrompt) {
    return { argv: [...argv], ...(firstPrompt ? { promptDropped: true } : {}) };
  },
  findExecutable: findWindowsExecutable,
};

export function findWindowsExecutable(name: string, env = process.env, isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true): string | undefined {
  if (!name) return undefined;
  const PATH = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1];
  const PATHEXT = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1];
  const extensions = (PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const names = win32.extname(name) ? [name] : extensions.map(ext => name + ext);
  const dirs = win32.isAbsolute(name) ? [''] : (PATH ?? '').split(';').filter(dir => win32.isAbsolute(dir));
  for (const dir of dirs) {
    for (const candidate of names) {
      const path = win32.resolve(dir, candidate);
      try { if (isFile(path)) return path; } catch { /* Continue searching PATH. */ }
    }
  }
  return undefined;
}

export function windowsCommandLine(argv: readonly string[]): string {
  return argv.map(arg => {
    if (/["%$`!\x00-\x1f]/.test(arg)) throw new Error('Windows 命令参数含不支持的字符');
    if (win32.isAbsolute(arg)) return `"${arg.replaceAll('\\', '/')}"`;
    if (arg.includes('\\')) throw new Error('Windows 命令参数含不支持的反斜杠');
    return /^[a-z0-9_.-]+$/i.test(arg) ? arg : `"${arg}"`;
  }).join(' ');
}

export function powerShellCommand(argv: readonly string[]): string {
  return "& " + argv.map(arg => "'" + arg.replace(/['\u2018-\u201b]/g, quote => quote + quote) + "'").join(' ');
}

export function cmdAttachCommand(session: string, executable: string, name: string, address?: string): string {
  // Percent expansion also happens inside quotes in cmd.exe.
  if (!/^[a-z0-9_-]+$/i.test(name) || /["%!\x00-\x1f]/.test(executable)
    || /["%!\x00-\x1f]/.test(session) || (address !== undefined && /["%!\x00-\x1f]/.test(address))) throw new Error('无法生成 cmd attach 命令');
  const set = /^[a-z0-9_.-]+$/i.test(session) ? `set HC_SESSION=${session}` : `set "HC_SESSION=${session}"`;
  return `${address === undefined ? '' : `set "HC_SOCKET=${address}"& `}${set}& "${executable}" attach ${name}`;
}

// Match the generated key reader without depending on the installation's paths.
export function isWindowsKeyReader(argv: readonly string[], action: string): boolean {
  const [exe, entry, command, arg] = argv;
  if (argv.length !== 4 || command !== action || !exe || !arg || !entry
    || !win32.normalize(entry).toLowerCase().endsWith('\\src\\cli.ts')) return false;
  try { windowsNodeArgv(entry, [command, arg], exe); return true; }
  catch { return false; }
}

export function windowsNodeArgv(entry: string, args: readonly string[], exe = process.execPath): string[] {
  if (!/^(?:[a-z]:[/\\]|[/\\]{2}[^/\\])/i.test(exe) || !/[/\\]node\.exe$/i.test(exe)
    || !/^(?:[a-z]:[/\\]|[/\\]{2}[^/\\])/i.test(entry))
    throw new Error('Windows 命令需要 node.exe 和入口的绝对路径');
  const argv = [exe.replaceAll('\\', '/'), entry.replaceAll('\\', '/'), ...args];
  windowsCommandLine(argv);
  return argv;
}

// Node cannot spawn a .cmd/.bat shim directly. Pass the exact shim path to cmd
// with outer quotes for /s and use verbatim arguments for cmd's own parsing.
export function windowsVersionInvocation(executable: string): { argv: string[]; windowsVerbatimArguments?: true } {
  if (!/\.(?:cmd|bat)$/i.test(executable)) return { argv: [executable, '--version'] };
  if (/["%\x00-\x1f]/.test(executable)) throw new Error('Windows CLI 路径含不支持的字符');
  const cmd = windowsSystem32('cmd.exe', process.env);
  return { argv: [cmd, '/d', '/v:off', '/s', '/c', `""${executable}" --version"`], windowsVerbatimArguments: true };
}
