import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The engine Heya for friends carries (scripts/engine.ts): Node beside
// heya's source, and engine.json saying which commit of heya it is. An update of
// the App replaces the engine under the daemon that runs from it, which then
// reads the new commit's files with the old one's code in memory, and the
// hooks it serves run the new code. So the daemon looks at engine.json and,
// once nothing would be cut off, stops for launchd to start it again from the
// new engine (ENGINE_REPLACED).
export const ENGINE_FILE = fileURLToPath(new URL('../../../engine.json', import.meta.url));

// The exit code then: not 0, so that launchd (KeepAlive, SuccessfulExit false)
// starts the daemon again.
export const ENGINE_REPLACED = 76;

// How often the daemon looks.
export const ENGINE_CHECK_MS = 60_000;

const COMMIT = /^[0-9a-f]{40}$/;

// The commit of heya in the engine of file, or null: no engine there (the
// owner's checkout has no engine.json), or the file cannot be read, as while
// an update moves the App.
export function engineCommit(file = ENGINE_FILE): string | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const heya = value !== null && typeof value === 'object' ? (value as { heya?: unknown }).heya : undefined;
    const commit = heya !== null && typeof heya === 'object' ? (heya as { commit?: unknown }).commit : undefined;
    return typeof commit === 'string' && COMMIT.test(commit) ? commit : null;
  } catch { return null; }
}

// Whether this process is the engine's Node: only a daemon Heya started from
// its engine looks at engine.json. The owner's daemon runs Homebrew's node.
export function runsFromEngine(file = ENGINE_FILE, execPath = process.execPath): boolean {
  return resolve(execPath) === join(dirname(file), 'node');
}

// The commit an engine was replaced with, or null while it is the one the
// daemon started from or cannot be read.
export function replacedWith(started: string, file = ENGINE_FILE): string | null {
  const now = engineCommit(file);
  return now !== null && now !== started ? now : null;
}

/** The engine this daemon runs from (`given` in tests), and its commit: null when not from one. */
export function daemonEngine(given?: { file: string }): { file: string; commit: string | null } {
  const file = given?.file ?? ENGINE_FILE;
  return { file, commit: given || runsFromEngine(file) ? engineCommit(file) : null };
}
