import { singleCommand } from './guard.ts';
import { validateHabits } from './habits.ts';

export type HabitsChange = { args: string[]; text?: string };
export function normalizeHabits(args: unknown, text?: unknown): HabitsChange | undefined {
  if (!Array.isArray(args) || args.length !== 2 || !args.every(x => typeof x === 'string')) return;
  const [action, value] = args;
  if (action === 'add' && value.trim() && !/[\r\n\u2028\u2029]/.test(value)) {
    const line = value.trim().replace(/^-\s+/, '');
    if (line) return { args: ['add', line] };
  }
  if (action === 'rm' && /^[1-9]\d*$/.test(value)) return { args: [action, value] };
  if (action === 'set' && value === '-' && typeof text === 'string') {
    try { validateHabits(text); return { args: [action, value], text }; } catch { /* invalid */ }
  }
}
// Only literal stdin can be approved: quoted heredoc or quoted here-string.
// No scripts, pipes, wrappers, substitutions or mutable input files.
export function habitsCommand(command: unknown): HabitsChange | undefined {
  if (typeof command !== 'string') return;
  let head = command, text: string | undefined;
  const doc = /^(.*?)\s+<<'([A-Za-z_][A-Za-z_0-9]*)'\n([\s\S]*?)\2\n?$/.exec(command);
  const here = /^(.*?)\s+<<<\s*('[^']*'|"[^"$`\\]*")\s*$/.exec(command);
  if (doc) {
    if ((doc[3] && !doc[3].endsWith('\n')) || doc[3].split('\n').includes(doc[2])) return;
    head = doc[1]; text = doc[3];
  } else if (here) { head = here[1]; text = here[2].slice(1, -1) + '\n'; }
  // singleCommand strips wrappers; require the literal top-level program too.
  if (!/^(?:[^\s'";&|]*\/)?heya\s+habits\s/.test(head)) return;
  const argv = singleCommand(head);
  if (argv?.[0] !== 'heya' || argv[1] !== 'habits' || (text !== undefined && argv[2] !== 'set')) return;
  return normalizeHabits(argv.slice(2), text);
}
