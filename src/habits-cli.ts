import { numberedHabits } from './agent/habits-change.ts';
import { readHabits, validateHabits } from './agent/habits.ts';
import { askHookSocket } from './agent/hook-socket.ts';
import { settingsChanged } from './settings/notify.ts';
export const HABITS_DENIED = 'habits-denied: 只有你亲口说的时候才能记';
export async function habitsCli(home: string, args: string[], io: { stdin(): string; out(text: string): void }): Promise<void> {
  if (args[0] === 'show' && args.length === 1) { io.out(numberedHabits(readHabits(home))); return; }
  const [action, value] = args;
  if (args.length !== 2 || !(action === 'add' && value?.trim() && !/[\r\n\u2028\u2029]/.test(value)
    || action === 'rm' && /^[1-9]\d*$/.test(value ?? '') || action === 'set' && value === '-'))
    throw new Error('Usage: heya habits show | add <sentence> | rm <number> | set -');
  const token = process.env.HEYA_AGENT_TOKEN;
  if (!token) throw new Error(HABITS_DENIED);
  const text = action === 'set' ? io.stdin() : undefined;
  if (text !== undefined) validateHabits(text);
  const answer = await askHookSocket(home, { v: 1, op: 'habits', token, payload: { args, ...(text === undefined ? {} : { text }) } }, 30_000);
  if (!answer) throw new Error('Heya 没在运行，暂时记不了');
  if (answer.ok !== true) {
    const error = String(answer?.error);
    if (/^(habits-permit-required|habits-busy|habits-invalid|habit-not-found|habits-changed|invalid-habit)$/.test(error)) throw new Error(error);
    throw new Error(HABITS_DENIED);
  }
  settingsChanged(home);
}
