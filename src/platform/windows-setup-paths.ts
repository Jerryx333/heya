import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

export const WINDOWS_PERCENT_PATH_MESSAGE = '路径含 % 暂不支持：Windows 计划任务和命令包装器可能展开百分号变量，无法保证启动及回调使用同一路径。';

export function hasWindowsPercentPath(path: string): boolean {
  if (path.includes('%')) return true;
  for (let current = path; ; current = dirname(current)) {
    try { return realpathSync.native(current).includes('%'); }
    catch { if (current === dirname(current)) return false; }
  }
}

export function windowsPercentPathIssue(home: string, extra: (string | undefined)[] = []): string | undefined {
  const paths = [home, homedir(), process.execPath, process.argv[1], process.env.LOCALAPPDATA, ...extra];
  return paths.some(path => path && hasWindowsPercentPath(path)) ? WINDOWS_PERCENT_PATH_MESSAGE : undefined;
}
