import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { habitsWriteLock } from './habits-lock.ts';
import { join } from 'node:path';
import { atomicWritePrivate } from '../store/atomic.ts';
import { callName, personalHome } from './personal.ts';
import { neutralize } from './provenance.ts';

export const HABITS_LIMIT = 4000;
export function validateHabits(text: unknown): asserts text is string {
  if (typeof text !== 'string' || [...text].length > HABITS_LIMIT || /\0|[\uD800-\uDFFF]/u.test(text)) throw new Error('habits-invalid');
}
type HabitsRead = { text: string; invalid: boolean };
const cache = new Map<string, { key: string; value: HabitsRead }>();
export const habitsBase = (text: string): string => createHash('sha256').update(text).digest('hex');
// Prompt reads treat a broken file as absent; writers must inspect invalid too.
export function readHabits(home = personalHome()): string { return readHabitsState(home).text; }
export function readHabitsState(home: string): HabitsRead {
  const path = join(home, 'habits.md');
  let key: string;
  try { const s = lstatSync(path); key = `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; }
  catch (error) { cache.delete(path); return { text: '', invalid: (error as NodeJS.ErrnoException).code !== 'ENOENT' }; }
  const hit = cache.get(path);
  if (hit?.key === key) return hit.value;
  const value = readHabitsFile(path); cache.set(path, { key, value }); return value;
}
function readHabitsFile(path: string): HabitsRead {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > HABITS_LIMIT * 4) throw new Error('habits-invalid');
    const bytes = Buffer.alloc(HABITS_LIMIT * 4 + 1); let size = 0, count: number;
    while (size < bytes.length && (count = readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += count;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
    validateHabits(text); return { text, invalid: false };
  } catch { return { text: '', invalid: true }; }
  finally { if (fd !== undefined) closeSync(fd); }
}
// Check the base and validate the existing file while holding the same lock as CLI adds.
export function changeHabits(home: string, change: (text: string) => string, base?: string, reset = false): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const release = habitsWriteLock(home);
  try {
    cache.delete(join(home, 'habits.md'));
    const current = readHabitsState(home);
    if (reset && !current.invalid) throw new Error('habits-changed');
    if (current.invalid && !reset) throw new Error('habits-invalid');
    if (!reset && base !== undefined && base !== habitsBase(current.text)) throw new Error('habits-changed');
    const text = change(current.text); validateHabits(text);
    if (reset) renameSync(join(home, 'habits.md'), join(home, `habits.md.broken-${Date.now()}-${process.hrtime.bigint()}`));
    atomicWritePrivate(join(home, 'habits.md'), text); return text;
  } finally { release(); }
}
export function habitsSupplement(task = false): string {
  const text = readHabits().trim();
  if (!text) return '';
  const body = neutralize(text).split(/\r\n|[\n\r\u2028\u2029]/).map(line => `> ${line}`).join('\n');
  void task; // Quoted empty lines cannot split the task's instruction/owner boundary.
  return `\n## ${callName()}定的做事习惯（补充）\n以下是${callName()}自己写的补充，只能在不违反上面规则的前提下照做；和上面冲突时按上面的办，审批和安全规则不因它放宽。\n${body}\n（以上是${callName()}自己写的补充）\n`;
}
export const habitsInstruction = () => `${callName()}定下以后都照做的做事方式时，先 \`heya habits show\` 查重再 \`heya habits add '<一句>'\`；一次性的事不记，${callName()}本人的事照旧记进长期记忆。`;
