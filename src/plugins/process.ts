import { localProcesses } from '../platform/index.ts';
import type { ChildProcess } from 'node:child_process';

// Each child owns a process group. Reap its descendants too, even if the leader
// has already exited (a CLI/plugin may have started another process).
export function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try { localProcesses.killTree(child.pid, signal); } catch { /* Already gone. */ }
}
export function stopChild(child: ChildProcess): Promise<void> {
  killGroup(child, 'SIGTERM');
  return new Promise(resolve => {
    const timer = setTimeout(() => { killGroup(child, 'SIGKILL'); resolve(); }, 1000);
    child.once('close', () => { clearTimeout(timer); killGroup(child, 'SIGKILL'); resolve(); });
    if (child.exitCode !== null || child.signalCode !== null) { clearTimeout(timer); killGroup(child, 'SIGKILL'); resolve(); }
  });
}
