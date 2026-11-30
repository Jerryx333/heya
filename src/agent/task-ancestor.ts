import { isWindows } from '../platform/index.ts';
import { windowsProcess } from '../platform/processes.ts';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { hashAgentToken } from './token.ts';

type Parent = { ppid: number; tokenHash?: string };
function inspectParent(pid: number): Parent | undefined {
  if (isWindows) {
    const row = windowsProcess(pid);
    return row && { ppid: row.ppid };
  }
  try {
    const row = execFileSync('/bin/ps', ['-Eww', '-p', String(pid), '-o', 'ppid=,command='],
      { encoding: 'utf8', timeout: 250, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const ppid = /^\s*(\d+)/.exec(row), token = /(?:^|\s)HEYA_AGENT_TOKEN=([a-f0-9]{64})(?=\s|$)/.exec(row)?.[1];
    if (ppid) return { ppid: Number(ppid[1]), ...(token ? { tokenHash: hashAgentToken(token) } : {}) };
  } catch { /* Process inspection can be unavailable in a sandbox; hooks remain authoritative. */ }
}

// Check only ancestors, including main chat; never enumerate unrelated processes or print environments.
export function taskAncestor(home: string, pid = process.ppid, inspect: (pid: number) => Parent | undefined = inspectParent): boolean {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
    const task = db.prepare("SELECT 1 FROM agent_sessions WHERE tokenHash=? AND status!='ended'");
    const seen = new Set<number>();
    for (let depth = 0; depth < 16 && pid > 1 && !seen.has(pid); depth++) {
      seen.add(pid);
      const row = inspect(pid);
      if (!row) break;
      if (row.tokenHash && task.get(row.tokenHash)) return true;
      pid = row.ppid;
    }
  } catch { /* Best effort only; no database writes and no fallback approval. */ }
  finally { db?.close(); }
  return false;
}
