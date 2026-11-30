import { homedir } from 'node:os';
import { join } from 'node:path';

// The files a task made for the owner (老板在  同意：Heya 朋友版先做开箱例子和成果页).
// The task names each on a line of its own, 「成果：<绝对路径>」, at the end of its report; heya
// takes the lines off the report the screen shows and Heya's Outputs page lists the files.
// Only top-level lines count: one in a code block or quoted is someone's words.

export const OUTPUT_MAX = 20;
// At most three spaces in: four, or a tab, make an indented code block (codex-sol 评审).
const LINE = /^ {0,3}(?:[-*][ \t]+)?(?:\*\*)?成果[：:](?:\*\*)?[ \t]*(.+?)[ \t]*$/;
const OPEN = /^ {0,3}(`{3,}|~{3,})/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

// One line's path: absolute or under ~/, a backquoted or angle-bracketed one unwrapped; none for anything else.
function outputPath(words: string): string | undefined {
  const path = words.replace(/^`(.+)`$/, '$1').replace(/^<(.+)>$/, '$1').trim();
  if (path.includes('\0') || /[\r\n]/.test(path)) return;
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path.startsWith('/') && path.length > 1 ? path : undefined;
}

// The report without its 「成果：」 lines, and their paths in the order named (at most OUTPUT_MAX, no repeats).
// A line whose words are not a path stays where it is.
export function outputLines(text: string): { text: string; paths: string[] } {
  if (!text.includes('成果')) return { text, paths: [] };
  const kept: string[] = [], paths: string[] = [];
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    if (fence) {
      const close = CLOSE.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
      kept.push(line);
      continue;
    }
    fence = OPEN.exec(line)?.[1];
    const path = fence ? undefined : LINE.exec(line)?.[1];
    const file = path === undefined ? undefined : outputPath(path);
    if (file === undefined) { kept.push(line); continue; }
    if (!paths.includes(file) && paths.length < OUTPUT_MAX) paths.push(file);
  }
  if (!paths.length) return { text, paths };
  return { text: kept.join('\n').replace(/\s+$/, ''), paths };
}
