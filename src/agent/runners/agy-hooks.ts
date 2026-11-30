import { constants, chmodSync, accessSync, closeSync, copyFileSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWritePrivate } from '../../store/atomic.ts';
import { shellQuote } from '../../security/shell.ts';

export const HOOK_GROUP = 'heya';
export const agyHooksPath = (home: string) => join(home, '.gemini', 'config', 'hooks.json');
export const shimPath = (home: string) => join(dirname(agyHooksPath(home)), 'heya-hook.sh');
const shimText = '#!/bin/sh\nif [ -z "${HEYA_HOOK_BIN:-}" ] || [ -z "${HEYA_AGENT_TOKEN:-}" ]; then printf "{}\\n"; exit 0; fi\nexec "$HEYA_HOOK_BIN" agy "$1"\n';
export class HooksUnreadable extends Error {
  constructor() { super('hooks.json 坏了'); this.name = 'HooksUnreadable'; }
}

export function desiredGroup(shim: string, ttlSec: number): object {
  const hook = (event: string, timeout = 30) => ({ type: 'command', command: `${shellQuote(shim)} ${event}`, timeout });
  return {
    SessionStart: [hook('SessionStart')],
    PreInvocation: [hook('PreInvocation')],
    Stop: [hook('Stop')],
    PreToolUse: [{ matcher: '*', hooks: [hook('PreToolUse', ttlSec + 60)] }],
  };
}

function readOptional(path: string): string | undefined {
  try { return readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

// Locate each top-level member after validating the whole document. The other
// groups retain their original spelling, indentation, and escape sequences.
function members(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HooksUnreadable();
    const tokens = text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g);
    const result: { name: string; start: number; end: number; comma?: number }[] = [];
    let depth = 0, start = 0, name = '', expectingKey = true, end = 0;
    for (const { 0: token, index } of tokens) {
      if (depth === 1 && expectingKey && token.startsWith('"')) {
        start = index; name = JSON.parse(token); expectingKey = false;
      }
      if (depth === 1 && (token === ',' || token === '}') && !expectingKey) {
        result.push({ name, start, end, ...(token === ',' ? { comma: index } : {}) });
        expectingKey = true;
      }
      if (token === '{' || token === '[') depth++;
      if (token === '}' || token === ']') depth--;
      end = index + token.length;
    }
    if (result.filter(member => member.name === HOOK_GROUP).length > 1) throw new HooksUnreadable();
    return { value: value as Record<string, unknown>, result };
  } catch { throw new HooksUnreadable(); }
}

function lockFile(path: string): number {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { return openSync(path, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try { if (Date.now() - statSync(path).mtimeMs > 10_000) unlinkSync(path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (Date.now() >= deadline) throw new Error('agy hook lock timeout');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

function update(home: string, group?: object): 'unchanged' | 'written' {
  const path = agyHooksPath(home), lock = path + '.heya.lock';
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = lockFile(lock);
  try {
    let changed = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const original = readOptional(path), text = original?.trim() ? original : '{}';
      const { value, result } = members(text);
      const index = result.findIndex(member => member.name === HOOK_GROUP), member = result[index];
      if (group && readOptional(shimPath(home)) !== shimText) {
        atomicWritePrivate(shimPath(home), shimText);
        changed = true;
      }
      if (group) {
        try { accessSync(shimPath(home), constants.X_OK); }
        catch { chmodSync(shimPath(home), 0o700); changed = true; }
      }
      if (JSON.stringify(value[HOOK_GROUP]) === JSON.stringify(group)) return changed ? 'written' : 'unchanged';
      const replacement = group && `${JSON.stringify(HOOK_GROUP)}: ${JSON.stringify(group)}`;
      const at = text.lastIndexOf('}');
      let next: string;
      if (member && replacement) next = text.slice(0, member.start) + replacement + text.slice(member.end);
      else if (member) {
        const from = member.comma !== undefined || index === 0 ? member.start : result[index - 1].comma!;
        const to = member.comma === undefined ? member.end : member.comma + 1;
        next = text.slice(0, from) + text.slice(to);
      } else next = text.slice(0, at) + (result.length ? ',' : '') + replacement + text.slice(at);
      if (readOptional(path) !== original) continue;
      if (original !== undefined) {
        try { copyFileSync(path, path + '.heya-bak', constants.COPYFILE_EXCL); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      atomicWritePrivate(path, next);
      changed = true;
      if (readOptional(path) === next) return 'written';
    }
    throw new Error('agy hooks.json changed during installation');
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

export const ensureHeyaHooks = (home: string, ttlSec = 3600) => update(home, desiredGroup(shimPath(home), ttlSec));
export const removeHeyaHooks = (home: string): void => { if (readOptional(agyHooksPath(home)) !== undefined) update(home); };

export function verifyHeyaHooks(home: string, heyaHookBin: string, ttlSec = 3600): string[] {
  const problems: string[] = [];
  try {
    if (JSON.stringify(members(readOptional(agyHooksPath(home))?.trim() || '{}').value[HOOK_GROUP]) !== JSON.stringify(desiredGroup(shimPath(home), ttlSec))) problems.push('heya hooks 缺失');
  } catch { problems.push('hooks.json 坏了'); }
  for (const path of [shimPath(home), heyaHookBin]) {
    try { accessSync(path, constants.X_OK); }
    catch { problems.push('agy 钩子程序不可执行'); }
  }
  try { if (readOptional(shimPath(home)) !== shimText) problems.push('agy shim 内容不符'); }
  catch { problems.push('agy shim 不可读'); }
  return problems;
}
