import { spawnSync } from 'node:child_process';
import { windowsSystem32 } from './processes.ts';
import { windowsChildEnv } from './windows-hc.ts';

export function windowsPowerShell<T>(script: string, input: object, run = spawnSync, env = process.env): T {
  const preamble = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$p = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
`;
  const result = run(windowsSystem32('WindowsPowerShell\\v1.0\\powershell.exe', env),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(preamble + script, 'utf16le').toString('base64')],
    { input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: 60_000, env: windowsChildEnv(env) });
  if (result.error) {
    const reason = (result.error as NodeJS.ErrnoException).code;
    throw new Error(reason === 'ETIMEDOUT' ? 'Windows PowerShell 超时（60 秒）' : 'Windows PowerShell 启动失败（' + reason + '）');
  }
  if (result.status !== 0) throw new Error('Windows PowerShell 退出码 ' + result.status + '：' + result.stderr.trim());
  return JSON.parse(result.stdout.trim()) as T;
}

// Windows paths cannot contain quotes. Task Scheduler can expand %NAME% in
// every Exec field even without a shell. Reject such fields before registration.
export function windowsQuotedPath(path: string): string {
  if (/["\r\n]/.test(path) || path.endsWith('\\')) throw new Error('Windows 启动路径无效');
  return '"' + path + '"';
}
