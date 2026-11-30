import { join, win32 } from 'node:path';
import { readConfig } from '../config/index.ts';
import { readWindowsInstall } from '../platform/windows-install.ts';
import { windowsPercentPathIssue } from '../platform/windows-setup-paths.ts';
import { readWindowsSetup, windowsTools } from '../platform/windows-tool-bindings.ts';
import { findWindowsExecutable } from '../platform/windows.ts';

export function windowsDoctorPercentPathIssue(home: string): string | undefined {
  const baseIssue = windowsPercentPathIssue(home);
  if (baseIssue) return baseIssue;
  const extra: (string | undefined)[] = [];
  // Leave malformed configuration and installation records to doctor's existing checks.
  try { extra.push(readConfig(home).agent?.hcBin); } catch { /* Config is checked separately. */ }
  try { extra.push(readWindowsInstall(home)?.hcExecutable); } catch { /* Install record is checked separately. */ }
  const local = process.env.LOCALAPPDATA;
  try {
    const bindings = readWindowsSetup(home)?.bindings;
    for (const tool of windowsTools) {
      const path = bindings?.[tool]?.path ?? findWindowsExecutable(tool === 'hc' ? 'herdr-core' : tool);
      extra.push(path);
      if (tool === 'git' && path) extra.push(bindings?.git?.bash.path ?? win32.join(win32.dirname(win32.dirname(path)), 'bin', 'bash.exe'));
    }
  } catch { /* Binding errors are handled by the normal tool checks. */ }
  if (local) extra.push(join(local, 'Heya', 'tools'));
  return windowsPercentPathIssue(home, extra);
}
