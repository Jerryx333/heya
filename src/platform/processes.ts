import { execFileSync, spawn, type SpawnOptions } from 'node:child_process';
import { win32 } from 'node:path';

export interface ProcessIdentity {
  pid: number;
  ppid: number;
  command: string | null;
  created: string | null;
}

export interface LocalProcesses {
  alive(pid: number): boolean;
  killTree(pid: number, signal: NodeJS.Signals): void;
  spawnDetached(file: string, args: readonly string[], options: SpawnOptions): ReturnType<typeof spawn>;
}

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function windowsSystem32(file: string, env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot;
  if (!root || !win32.isAbsolute(root)) throw new Error('Windows SystemRoot 无效');
  return win32.join(root, 'System32', file);
}

export const posixProcesses: LocalProcesses = {
  alive,
  killTree(pid, signal) { process.kill(-pid, signal); },
  spawnDetached(file, args, options) { return spawn(file, args, { ...options, detached: true }); },
};

export function createWindowsProcesses(env = process.env, run: typeof execFileSync = execFileSync): LocalProcesses {
  return {
    alive,
    killTree(pid) {
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Windows PID 无效');
      run(windowsSystem32('taskkill.exe', env), ['/T', '/F', '/PID', String(pid)],
        { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    },
    spawnDetached(file, args, options) { return spawn(file, args, { ...options, detached: true, windowsHide: true }); },
  };
}

export function windowsProcess(pid: number, env = process.env, run: typeof execFileSync = execFileSync): ProcessIdentity | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    const output = run(windowsSystem32('WindowsPowerShell\\v1.0\\powershell.exe', env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | Select-Object ProcessId,ParentProcessId,CommandLine,@{n='Created';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress`],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const row = JSON.parse(output);
    if (row?.ProcessId !== pid || !Number.isSafeInteger(row.ParentProcessId)) return undefined;
    return { pid, ppid: row.ParentProcessId, command: typeof row.CommandLine === 'string' ? row.CommandLine : null,
      created: typeof row.Created === 'string' ? row.Created : null };
  } catch { return undefined; }
}
