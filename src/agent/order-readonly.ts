import { aiwConfigPath } from '../team/context.ts';
import { say } from '../l10n/index.ts';
import type { Store } from '../store/index.ts';
import { aiwCalls, simpleCommands } from './guard.ts';
import { localWrittenAsIs } from './dispatch-scan.ts';
import { classifyAiw } from './aiw-command.ts';
import { readAiwTable } from './aiw-config.ts';

type Row = Record<string, unknown>;
const rowReadOnly = (row: Row | undefined): boolean => row?.force_mode === 'ro' || row?.force_mode === 'text'
  || row?.ro_only === true || row?.require_no_tools === true;

// The shape of heya's usual dispatch: one `aiw <seat> …` written as is, optionally
// followed by one `| tail …` and aiw's own `2>&1` (heya pipes its output through
// tail). Quoted punctuation is data. Everything else — a list, background, a
// subshell, a command substitution, a pipe into another program, a redirection
// that writes a file — is a write dispatch.
function dispatchShape(command: string, argv: readonly string[]): boolean {
  if (!localWrittenAsIs(command, argv)) return false;
  const operators = command.trim().replace(/'[^']*'|"[^"]*"/g, '').replace(/2>&1/g, '');
  if (/[;&(){}<>\n]/.test(operators)) return false;
  const pipes = operators.split('|').length - 1, commands = simpleCommands(command);
  if (pipes === 0) return commands.length === 1;
  // The program after the pipe is tail by name or its system path: `./tail` or
  // `/tmp/tail` may be any program that writes files (评审 codex-sol).
  return pipes === 1 && commands.length === 2 && ['tail', '/usr/bin/tail'].includes(commands[1]![0] ?? '');
}

//: a read-only dispatch does not need the
// high-risk work order's approval. Read the mode from the parsed command and the
// effective seat table, never from words that merely look like `--ro` (an order
// path or an attachment name). Only one top-level `aiw <seat> …` call counts:
// several seats, a flow, a nested shell or an unparseable command is a write dispatch.
export function readOnlyDispatch(store: Store, command: string,
  config: { aiwConfig?: string; aiwPublicConfig?: string; aiwBin?: string }): { seat: string } | undefined {
  const calls = aiwCalls(command);
  if (!calls || calls.calls.length !== 1) return;
  const call = calls.calls[0]!;
  if (call.top !== 0 || !dispatchShape(command, call.argv)) return;
  const parsed = classifyAiw(call.argv);
  if (parsed?.kind !== 'dispatch') return;
  if (parsed.flags.has('--ro') || parsed.flags.has('--text')) return { seat: parsed.seat };
  // A seat's own row is read-only only when the effective table can be read.
  const path = config.aiwConfig ?? aiwConfigPath(store);
  if (!path) return;
  try {
    const table = readAiwTable(path, config.aiwPublicConfig, config.aiwBin);
    return rowReadOnly(table.seats[parsed.seat]) ? { seat: parsed.seat } : undefined;
  } catch { return; }
}

// The task step and one log line that replace the work order's approval card.
// The log carries the task, order and seat only; never the order's body.
export function noteReadonlySkip(step: (summary: string) => void, log: (line: string) => void,
  logical: string, task: number, orderId: number, seat: string): void {
  step(say().taskStepOrderReadonly);
  try { log(JSON.stringify({ event: 'order-readonly-skip', logical, task, orderId, seat })); }
  catch { /* Logging never changes the decision. */ }
}
