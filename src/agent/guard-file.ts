import { privateFiles } from '../platform/index.ts';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { fsyncDirectory } from '../store/atomic.ts';
import { join } from 'node:path';

// A rule applies to tools whose name matches `tool`. Bash commands are split
// into simple commands; `command` matches each normalized command text, where
// wrappers (env, nohup, xargs, sudo …) and interpreters are stripped and the
// program is reduced to its basename. `input` matches the canonical JSON of
// the tool input for any tool. `why` says in plain words what the step would
// do, for the approval card; rules without one get their kind's (ruleWhy).
export type GuardRule = {
  id: string; label: string; tool: string; why?: string;
  command?: string; input?: string;
  builtin?: Builtin; triageTask?: true;
  argv?: { program: string; all: string[]; unless: string[][] };
};
const BUILTINS = ['git-force-push', 'git-reset-hard', 'git-clean', 'aiw-seat', 'github-write', 'repository-write', 'release', 'autopilot-on'] as const;
type Builtin = typeof BUILTINS[number];
const knownBuiltin = (name: unknown) => (BUILTINS as readonly unknown[]).includes(name);
export type GuardFile = { v: 1; ttlMs: number; rules: GuardRule[]; review?: { enabled: boolean }; unjudged?: true };

const FILE_LIMIT = 1024 * 1024;
export function compile(pattern: string): RegExp { return new RegExp(pattern, 'su'); }

export function validGuardPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== 'string' || !pattern.length || pattern.length > 2000) return false;
  try { compile(pattern); return true; } catch { return false; }
}

function validRule(rule: unknown, hook: boolean): boolean {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) return false;
  const r = rule as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.label !== 'string' || !validGuardPattern(r.tool)) return false;
  if (r.why !== undefined && typeof r.why !== 'string') return false;
  if (r.command !== undefined && !validGuardPattern(r.command)) return false;
  if (r.input !== undefined && !validGuardPattern(r.input)) return false;
  if (r.builtin !== undefined && !knownBuiltin(r.builtin)
    && !(hook && typeof r.builtin === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(r.builtin))) return false;
  if (r.triageTask !== undefined && (r.triageTask !== true || r.builtin !== 'github-write')) return false;
  if (r.argv !== undefined) {
    const a = r.argv as Record<string, unknown>;
    const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === 'string');
    if (a === null || typeof a !== 'object' || typeof a.program !== 'string' || !a.program || !strings(a.all)
      || !Array.isArray(a.unless) || !a.unless.every(strings)) return false;
  }
  return r.command !== undefined || r.input !== undefined || r.builtin !== undefined || r.argv !== undefined;
}

// Built-in matchers this code no longer evaluates, each kept readable in a guard.json
// written before it was removed (: an unreadable file makes the hook
// deny every tool of every session). Retired rules never require a daemon judgment.
const RETIRED_BUILTINS = ['rm-recursive'] as const;

function withoutRetiredBuiltin(rule: unknown): unknown | undefined {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) return rule;
  const r = rule as Record<string, unknown>;
  if (typeof r.builtin !== 'string' || !(RETIRED_BUILTINS as readonly string[]).includes(r.builtin)) return rule;
  const { builtin: _retired, ...rest } = r;
  return rest.command !== undefined || rest.input !== undefined || rest.argv !== undefined ? rest : undefined;
}

export function parseGuard(text: string, mode?: 'hook'): GuardFile | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; }
  if (value === null || typeof value !== 'object') return;
  const v = value as Record<string, unknown>;
  if (v.v !== 1 || typeof v.ttlMs !== 'number' || !Number.isSafeInteger(v.ttlMs) || v.ttlMs <= 0
    || !Array.isArray(v.rules) || !v.rules.length) return;
  const rules: unknown[] = v.rules.map(withoutRetiredBuiltin).filter(rule => rule !== undefined);
  // A file whose every rule was a retired matcher still stands with no rule, as it did
  // when those names were accepted: no more lenient than before their removal, and no
  // stricter (an owner's old file never denies every tool).
  if (!rules.every(rule => validRule(rule, mode === 'hook'))) return;
  const local = (rules as GuardRule[]).filter(rule => rule.builtin === undefined || knownBuiltin(rule.builtin));
  const review = v.review;
  if (review !== undefined && (review === null || typeof review !== 'object' || Array.isArray(review)
    || typeof (review as Record<string, unknown>).enabled !== 'boolean')) return;
  return { v: 1, ttlMs: v.ttlMs, rules: local, ...(local.length < rules.length ? { unjudged: true } : {}), ...(review === undefined ? {} : { review: { enabled: (review as { enabled: boolean }).enabled } }) };
}

export function guardPath(home: string): string { return join(home, 'agent', 'guard.json'); }

export function writeGuard(home: string, guard: GuardFile): void {
  const agent = join(home, 'agent');
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  privateFiles.protect(agent, 0o700);
  const temporaryPath = join(agent, `.guard-${randomBytes(12).toString('hex')}`);
  try {
    const fd = openSync(temporaryPath, 'wx', 0o600);
    const { unjudged: _local, ...persisted } = guard;
    try { writeFileSync(fd, JSON.stringify(persisted)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporaryPath, guardPath(home));
    fsyncDirectory(agent);
  } finally {
    try { unlinkSync(temporaryPath); } catch { /* Already renamed, or never created. */ }
  }
}

// Read guard.json without following symlinks. Any failure returns undefined,
// which the hook treats as "deny every tool call".
export function readGuard(home: string, mode?: 'hook', diagnostic?: { badFile?: true }): GuardFile | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(guardPath(home), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > FILE_LIMIT) return;
    const buffer = Buffer.alloc(FILE_LIMIT + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) {
        const guard = parseGuard(buffer.subarray(0, length).toString('utf8'), mode);
        if (!guard && diagnostic) diagnostic.badFile = true;
        return guard;
      }
      length += count;
    }
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}
