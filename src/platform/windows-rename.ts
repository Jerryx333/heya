import { execFileSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import { toNamespacedPath } from 'node:path';
import { windowsSystem32 } from './processes.ts';

const retryDelays = [50, 100, 200, 400];
const ambiguous = new Set(['EPERM', 'EBUSY', 'EACCES']);
const nativeScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class HeyaRename {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
  private static extern bool MoveFileExW(string source, string destination, int flags);
  public static int Replace(string source, string destination) {
    return MoveFileExW(source, destination, 1) ? 0 : Marshal.GetLastWin32Error();
  }
}
'@
$code = [HeyaRename]::Replace($env:HEYA_RENAME_SOURCE, $env:HEYA_RENAME_DEST)
foreach ($delay in ($env:HEYA_RENAME_DELAYS -split ',')) {
  if ($code -ne 32 -and $code -ne 33) { break }
  Start-Sleep -Milliseconds ([int]$delay)
  $code = [HeyaRename]::Replace($env:HEYA_RENAME_SOURCE, $env:HEYA_RENAME_DEST)
}
[Console]::WriteLine($code)
`;

export function replaceWindowsFile(source: string, destination: string, rename = renameSync,
  run = execFileSync, random = Math.random, env = process.env): void {
  try { rename(source, destination); }
  catch (error) {
    if (!ambiguous.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
    // libuv collapses sharing violations and ACL denials into the same errno.
    // Diagnose with the native rename itself to avoid a separate access-check race.
    const code = run(windowsSystem32('WindowsPowerShell\\v1.0\\powershell.exe', env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(nativeScript, 'utf16le').toString('base64')],
      {
        env: { ...env, HEYA_RENAME_SOURCE: toNamespacedPath(source), HEYA_RENAME_DEST: toNamespacedPath(destination),
          HEYA_RENAME_DELAYS: retryDelays.map(delay => delay + Math.floor(random() * 10)).join(',') },
        encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000,
      }).trim();
    if (code !== '0') throw new Error(`Windows 私有文件替换失败（Win32 ${/^\d+$/.test(code) ? code : '未知'}）`, { cause: error });
  }
}
