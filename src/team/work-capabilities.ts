import type { ModelSeat } from './types.ts';
import { basename } from 'node:path';

// Explicit row capabilities describe the configured runtime; unknown image/other
// capabilities fail closed. A CLI label alone is not proof of unrestricted tools.
// codex/claude CLIs do take image attachments, but only for their own vendor's
// models: a relay or an unverified model id still does not prove image.
const cliRunner = (row: Record<string, unknown>): boolean => row.kind === 'cli'
  && (['codex', 'claude'].includes(String(row.adapter)) || row.bin_env === 'CLAUDE_BIN'
    || typeof row.bin === 'string' && basename(row.bin) === 'claude');
export function workCapability(seat: ModelSeat, row: Record<string, unknown> | undefined, need: string, readonly: boolean): boolean {
  if (!row) return false;
  const text = row.require_no_tools === true || row.force_mode === 'text';
  const workspace = row.kind !== 'agent_use' || row.workspace === true;
  if (need === 'write') return seat.canWrite && !seat.readOnly && !text && workspace && !row.ro_only && row.force_mode !== 'ro' && !readonly;
  if (need === 'image') {
    if (Array.isArray(row.capabilities) && row.capabilities.includes('image')) return true;
    return cliRunner(row) && (seat.maker === 'openai' || seat.maker === 'anthropic');
  }
  // socket/screenshot (and any other new need) are only proven by the seat row.
  if (need !== 'shell') return Array.isArray(row.capabilities) && row.capabilities.includes(need);
  if (text || !workspace) return false;
  if (Array.isArray(row.capabilities) && row.capabilities.includes('shell')) return true;
  const readMode = readonly || seat.readOnly === true || row.ro_only === true || row.force_mode === 'ro';
  // Workspace access does not prove that a read-only agent-use adapter exposes a shell.
  if (row.kind === 'agent_use' && readMode) return false;
  const argv = readMode ? row.argv_ro : row.argv_rw ?? row.argv;
  if (Array.isArray(argv)) {
    for (let i = 0; i < argv.length; i++) {
      const flag = String(argv[i]);
      if (/^--(?:allowedTools|allowed-tools|tools)(?:=|$)/.test(flag)) {
        const rest = argv.slice(i + 1), end = rest.findIndex(value => String(value).startsWith('--'));
        const allowed = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : rest.slice(0, end < 0 ? rest.length : end).join(',');
        if (!/(?:^|[ ,])Bash(?:$|[ ,(])/.test(allowed)) return false;
      }
      if (/^--(?:disallowedTools|disallowed-tools)(?:=|$)/.test(flag) && /Bash/.test(flag.includes('=') ? flag : String(argv[i + 1]))) return false;
    }
  }
  return cliRunner(row) || row.kind === 'agent_use' && row.workspace === true;
}
