// aiw/bin/aiw selects builtins BEFORE ai_worker.split_argv reads dispatch flags.
// One classification for discovery, locking, admission and content scanning.
export const AIW_ROLES = new Set(['write', 'review', 'draft', 'panel', 'map', 'errand']);
export const AIW_BUILTINS = new Set(['rate', 'note', 'findings', 'triage', 'track', 'errand', 'freecheck',
  'enable', 'doctor', 'handoff', 'route', 'panel', 'map', 'flow', 'goal', 'board', 'statusline',
  'tokens', 'weekly', 'snapshot', 'gc', 'sync', 'help', 'off', 'on', 'status', 'slot', 'tui', 'tui-status', 'capabilities']);
export const AIW_VALUES = new Set(['--attach', '--effort', '--chain', '--verify', '--verify-timeout', '--deliver']);
const FLAGS = new Set(['--ro', '--text', '--worktree', '--net', '--no-net', '--no-fallback', '--no-findings', '--allow-nested', '--require-no-tools']);
const QUERIES = new Set(['help', '-h', '--help', 'status', 'doctor', 'tokens', 'weekly', 'tui-status', 'board', 'statusline', 'capabilities']);
const LOCK_QUERIES = new Set(['help', '-h', '--help', 'status', 'doctor']);
export type AiwCommand =
  | { kind: 'query'; command: string; locked: boolean }
  | { kind: 'builtin'; command: string }
  | { kind: 'wrapper'; command: string; inner: string[] }
  | { kind: 'flow' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'dispatch'; seat: string; positional: string[]; flags: Set<string>; attach: string[]; chain?: string[] };
// A seat is an aiw row (`agent-<hash>`, an alias) or a heya pick key such as
// `claude-code/claude:claude-opus-5-5@high` or `claude-code/main:%40default`.
// Admission maps a pick key to its aiw row; this only keeps shell syntax out of the name.
export const SEAT_NAME = /^[A-Za-z0-9][A-Za-z0-9._/:@%-]{0,199}$/;
const invalid = (reason: string): AiwCommand => ({ kind: 'invalid', reason: `${reason}；这条没有执行` });
export function classifyAiw(argv: readonly string[]): AiwCommand | undefined {
  // heya-aiw takes inline prompt text, not a prompt file. Keep that distinction:
  // discover the receiver, but never mistake the text for a verified work order.
  if (argv[0] === 'heya-aiw') return argv.length === 4
    ? { kind: 'dispatch', seat: argv[1]!, positional: [argv[1]!, argv[2]!, ''], flags: new Set(), attach: [] }
    : invalid('heya-aiw 参数无效');
  if (argv[0] !== 'aiw') return;
  if (argv.includes('--dynamic-arguments')) return invalid('派单要直接写出座位名，heya 判断不了这条命令派给谁');
  const sub = argv[1] ?? 'help';
  if (sub === 'doctor' && !(argv.length === 2 || argv.length === 3 && argv[2] === '--fingerprint')) return invalid('doctor 只接受空参数或 --fingerprint');
  if (sub === 'enable') return invalid('恢复停用会撤掉保护，不能从派单入口执行');
  if (QUERIES.has(sub)) return { kind: 'query', command: sub, locked: LOCK_QUERIES.has(sub) };
  if (sub === 'slot' || sub === 'track') {
    const split = argv.indexOf('--', 2), args = argv.slice(2, split < 0 ? undefined : split);
    if (args.includes('--help') || args.includes('-h') || sub === 'slot' && args.includes('--status')) return { kind: 'query', command: sub, locked: false };
    return split >= 0 && argv[split + 1] ? { kind: 'wrapper', command: sub, inner: argv.slice(split + 1) } : invalid('包装命令缺少 -- 和执行命令');
  }
  if (sub === 'flow') return ['status', '--help', '-h'].includes(argv[2])
    ? { kind: 'query', command: sub, locked: false } : { kind: 'flow' };
  if (sub === 'findings' && argv[2] === 'status' || sub === 'handoff' && argv.includes('--template')) return { kind: 'query', command: sub, locked: false };
  // These entry points execute models/commands not described by a named dispatch.
  if (sub === 'freecheck' || sub === 'handoff' || sub === 'tui' || sub === 'goal' && argv[2] === 'verify') return invalid('这个入口不能确定全部执行方，请改用点名派单或直接执行验收命令');
  if (AIW_BUILTINS.has(sub) && !AIW_ROLES.has(sub)) return { kind: 'builtin', command: sub };
  if (AIW_ROLES.has(sub)) return { kind: 'dispatch', seat: sub, positional: argv.slice(1), flags: new Set(), attach: [] };
  const positional: string[] = [], flags = new Set<string>(), attach: string[] = [];
  let chain: string[] | undefined;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (AIW_VALUES.has(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) return invalid(`${arg} 缺少参数`);
      if (arg === '--verify') return invalid('派单内嵌验收命令可能另起执行方，请把验收单独作为命令执行');
      if (arg === '--attach') attach.push(value);
      if (arg === '--chain') {
        if (chain || !value.split(',').every(name => SEAT_NAME.test(name))) return invalid('显式备用链格式无效或重复');
        chain = value.split(',');
      }
    } else if (FLAGS.has(arg)) flags.add(arg);
    else if (arg.startsWith('--')) return invalid('派单包含未知开关');
    else positional.push(arg);
  }
  const seat = positional[0];
  if (!seat || !SEAT_NAME.test(seat)) return invalid('派单要直接写出有效座位名');
  return { kind: 'dispatch', seat, positional, flags, attach, ...(chain ? { chain } : {}) };
}

export function aiwSeat(argv: readonly string[]): string {
  const parsed = classifyAiw(argv);
  return parsed?.kind === 'dispatch' ? parsed.seat : '?';
}
