import { heyaStateHome } from '../platform/index.ts';
import { pastCallNames } from './past-call-names.ts';
import { personalConfig } from '../config/personal.ts';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type PersonalOptions = { callName?: string; personal?: string };
let options: PersonalOptions = {};
let rememberedNames: string[] = [];
let stateHome: string | undefined;
const listeners = new Set<() => void>();
export const callName = (): string => options.callName ?? '用户';
export const personalHome = (): string => stateHome ?? heyaStateHome();
export function configurePersonal(next: PersonalOptions = {}, home?: string): void {
  if ((home ?? process.env.HEYA_HOME) !== (stateHome ?? process.env.HEYA_HOME)) rememberedNames = [];
  else if (options.callName && options.callName !== next.callName) rememberedNames = [...new Set([...rememberedNames, options.callName])].slice(-20);
  options = { ...next }; stateHome = home;
  for (const listener of listeners) listener();
}
// Live bindings for exported protocol strings: imports must not capture the name at startup.
let initializing = false;
export function onPersonalChange(listener: () => void): void { listeners.add(listener); initializing = true; try { listener(); } finally { initializing = false; } }
export const ownerNames = (): string[] => [...new Set(['用户', '你', callName(), ...rememberedNames, ...(initializing ? [] : pastCallNames(personalHome()))])];
export const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const ownerPattern = (): string => `(?:${ownerNames().map(escapePattern).join('|')})`;
export function personalDirectory(settings = options, home = stateHome ?? heyaStateHome()): string {
  const path = typeof settings.personal === 'string' ? settings.personal : join(home, 'persona');
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}
export type Layer = 'main' | 'task' | 'task-owner';
export type PersonalFile = { sections: Map<string, string>; invalid: boolean };
// The task timeline builds task headers for every message: reread a file only when it changed.
const cache = new Map<string, { key: string; file: PersonalFile }>();
export function readPersonal(layer: Layer, directory = personalDirectory()): PersonalFile {
  if (initializing) return { sections: new Map(), invalid: false };
  const path = join(directory, `${layer}.md`);
  let key: string;
  try { const s = lstatSync(path); key = `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; }
  catch { cache.delete(path); return readPersonalFile(path); }
  const hit = cache.get(path);
  if (hit?.key === key) return hit.file;
  const file = readPersonalFile(path);
  cache.set(path, { key, file });
  return file;
}
function readPersonalFile(path: string): PersonalFile {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 256_000) return { sections: new Map(), invalid: true };
    const bytes = Buffer.alloc(256_001); let size = 0, count: number;
    while (size < bytes.length && (count = readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += count;
    if (size > 256_000) throw new Error('size');
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
    if (raw.includes('\0')) throw new Error('format');
    const sections = new Map<string, string>();
    let id: string | undefined, lines: string[] = [], fence = '';
    const save = () => { if (id) sections.set(id, lines.join('\n').trim()); };
    for (const line of raw.replaceAll('\r\n', '\n').split('\n')) {
      const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? '' : mark;
      const head = !fence && /^## ([a-z][a-z0-9-]*)\s*$/.exec(line);
      if (head) { save(); id = head[1]; if (sections.has(id!)) throw new Error('duplicate'); lines = []; }
      else { if (!id && line.trim()) throw new Error('format'); if (!fence && /^##\s/.test(line)) throw new Error('heading'); lines.push(line); }
    }
    if (fence) throw new Error('fence');
    save();
    return { sections, invalid: false };
  } catch (error) {
    return { sections: new Map(), invalid: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
  } finally { if (fd !== undefined) closeSync(fd); }
}

export function useLocalPersonal(home: string): void {
  try { const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')); configurePersonal(personalConfig(raw.agent ?? {}), home); } catch { configurePersonal({}, home); }
}
