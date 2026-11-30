import { outputLines } from './outputs.ts';

// The end of a task's report: a finished task may write 「收工」 alone on its last line (,
//): nothing is left for the owner. It still says so to a parent and to Heya's columns; it no
// longer closes the task (老板  overturned). That line is never shown.
// Reports once ended with a 「念：」 line read aloud in Heya;.
// Tasks no longer write it, but the old reports, and a task still on the old words, keep one: it stays off the
// screen as before, and nothing reads it.

// A whole paragraph that starts 「念：」 is longer than this, and stays on the screen.
const OLD_SPOKEN_LIMIT = 200;
// Top level only: a quoted 「> 念：…」 is someone's words, not this report's line.
const OLD_SPOKEN = /^[ \t]*(?:\*\*)?念[：:](?:\*\*)?[ \t]*(.*?)[ \t]*(?:\*\*)?[ \t]*$/;
const DONE = /^[ \t]*(?:\*\*)?收工(?:\*\*)?[。.！!]?[ \t]*$/;
const OPEN = /^ {0,3}(`{3,}|~{3,})/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

// The last line with words in it, and whether it is inside (or opens) a code block; -1 for none.
function lastWords(lines: readonly string[]): { last: number; inFence: boolean } {
  let fence: string | undefined, last = -1, inFence = false;
  lines.forEach((line, i) => {
    if (fence) {
      const close = CLOSE.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
    } else {
      fence = OPEN.exec(line)?.[1];
    }
    if (line.trim()) { last = i; inFence = !!fence || !!OPEN.exec(line); }
  });
  return { last, inFence };
}

// The report as the screen shows it, and whether it ends 「收工」. A 「收工」 line last, outside a code block, goes
// and sets `done`; an old 「念：」 line last (above 「收工」 if any) goes too. Only those lines and the blank lines
// around them go: everything above stays as written (a command handed to heya keeps its blank lines).
// The files a report names on 「成果：」 lines (outputs.ts) go first: they may come after either.
export function reportEnd(report: string): { text: string; done?: true } {
  const text = outputLines(report).text;
  let lines = text.split('\n'), { last, inFence } = lastWords(lines);
  const done = last >= 0 && !inFence && DONE.test(lines[last]!);
  if (done) {
    lines = lines.slice(0, last);
    ({ last, inFence } = lastWords(lines));
  }
  const rest = done ? lines.join('\n').replace(/\s+$/, '') : text;
  const old = last >= 0 && !inFence ? OLD_SPOKEN.exec(lines[last]!)?.[1]!.replace(/\*\*/g, '').trim() : undefined;
  const shown = old && Array.from(old).length <= OLD_SPOKEN_LIMIT ? lines.slice(0, last).join('\n').replace(/\s+$/, '') : rest;
  return done ? { text: shown, done } : { text: shown };
}
