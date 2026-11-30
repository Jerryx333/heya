import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';

// Where in this repository an error was thrown, for the log line of a 500:
// the first.ts stack frame, when it is inside src/, as `src/<path>.ts:<line>`. Only the file and line;
// never the message, the other frames, a column, a function name or anything the error carries.
const SRC = join(import.meta.dirname, '..', '..') + sep;
const FRAME = /(?:file:\/\/)?(\/[^\s():]+\.ts):(\d+):\d+/g;
const SAFE = /^src\/[A-Za-z0-9_./-]{1,200}\.ts:\d{1,6}$/;

export function errorWhere(error: unknown): string | undefined {
  const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : '';
  // The stack opens with the name and message (which may hold lines shaped like frames); frames
  // start after them. A stack that does not open that way is read from its first frame line.
  const head = error instanceof Error ? (error.message ? `${error.name}: ${error.message}` : error.name) : '';
  const start = head && stack.startsWith(head) ? stack.indexOf('\n    at ', head.length) : stack.indexOf('\n    at ');
  if (start < 0) return undefined;
  for (const [, file, line] of stack.slice(start).matchAll(FRAME)) {
    let path = file!;
    try { path = decodeURI(path); } catch { continue; }
    // The first.ts frame is where it was thrown (Node's own and packages'.js frames are not
    // matched, so their caller in src/ is named); thrown outside src/ (a test), nothing is.
    if (!path.startsWith(SRC)) return undefined;
    const where = `src/${path.slice(SRC.length).split(sep).join('/')}:${line}`;
    // A real file only: text in a message shaped like a frame names nothing that exists.
    if (SAFE.test(where) && !where.includes('..') && existsSync(path)) return where;
  }
  return undefined;
}
// The log suffix: " at src/<path>.ts:<line>", or nothing when no frame is in src/.
export const whereSuffix = (error: unknown): string => {
  const where = errorWhere(error);
  return where ? ` at ${where}` : '';
};
