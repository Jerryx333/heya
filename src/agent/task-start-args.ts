import { resolve } from 'node:path';

export function taskStartArgs(args: readonly string[], cwd: string): Record<string, unknown> | undefined {
  const autopilot = args.filter(arg => arg === '--autopilot');
  const free: string[] = args.filter(arg => arg === '--ro' || arg === '--worktree');
  const rest = args.filter(arg => arg !== '--autopilot' && !free.includes(arg));
  if (free.length > 1 || autopilot.length > 1) return;
  const payload: Record<string, unknown> = { action: 'start' };
  if (free.length) payload.dirFree = free[0].slice(2);
  const there = rest.some((value, i) => value === '--machine' && rest[i + 1] !== 'local');
  for (let i = 0; i < rest.length - 1; i += 2) {
    const flag = /^--(title|cwd|model|effort|kind|seat|allow|machine)$/.exec(rest[i]);
    if (!flag) break;
    payload[flag[1]] = flag[1] === 'cwd' && !there ? resolve(cwd, rest[i + 1]) : rest[i + 1];
  }
  const prompt = rest.at(-1);
  if (rest.length !== (Object.keys(payload).length - 1 - free.length) * 2 + 1 || !prompt || prompt.startsWith('--')) return;
  if (autopilot.length && prompt === '-') return;
  return { ...payload, prompt, ...(autopilot.length ? { autopilot: true } : {}) };
}
