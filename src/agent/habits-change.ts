import { changeHabits, readHabits, validateHabits } from './habits.ts';
export const numberedHabits = (text: string): string => text.split('\n').filter(line => line.trim()).map((line, i) => `${i + 1}. ${line.trim().replace(/^-\s+/, '')}`).join('\n');
export function applyHabits(home: string, args: string[], io: { stdin(): string; out(text: string): void }, base?: string): void {
  const [action, value] = args;
  if (action === 'show' && args.length === 1) { io.out(numberedHabits(readHabits(home))); return; }
  if (action === 'set' && value === '-' && args.length === 2) {
    const text = io.stdin(); validateHabits(text); changeHabits(home, () => text); return;
  }
  if (action === 'add' && args.length === 2 && value?.trim() && !/[\r\n\u2028\u2029]/.test(value)) {
    const line = value.trim().replace(/^-\s+/, '');
    if (!line) throw new Error('invalid-habit');
    changeHabits(home, text => {
      if (text.split('\n').some(old => old.trim().replace(/^-\s+/, '') === line)) return text;
      return `${text.trimEnd()}${text.trimEnd() ? '\n' : ''}- ${line}\n`;
    }); return;
  }
  if (action === 'rm' && args.length === 2 && /^[1-9]\d*$/.test(value ?? '')) {
    changeHabits(home, text => {
      const lines = text.split('\n'); const entries = lines.flatMap((line, i) => line.trim() ? [i] : []);
      const index = entries[Number(value) - 1];
      if (index === undefined) throw new Error('habit-not-found');
      lines.splice(index, 1); return lines.some(line => line.trim()) ? lines.join('\n') : '';
    }, base); return;
  }
  throw new Error('Usage: heya habits show | add <sentence> | rm <number> | set -');
}
