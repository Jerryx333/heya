// What the last Claude input box on a plain-text screen holds:
// the pure half of the one Enter heya presses for a typed batch. Strict on purpose — a
// screen it cannot read exactly is never a reason to press Enter; the marker-bearing
// UserPromptSubmit alone still claims the batch.
const RULE = /^[ \t]*─{8,}[ \t]*$/;
const PROMPT = '❯';
const PASTED = /^\[Pasted text #\d+ \+(\d+) lines\]$/;
// An option line of a list or menu: a numbered/bulleted item, with or without the cursor.
const OPTION = /^\s*(?:❯\s*)?(?:\d+[.)]|[-*•·])(?:\s|$)/;
const CANDIDATE = /^\s*[/@]/;

// Below the closing rule is the status area (permissions, a paste hint, an update hint on
// the right). With so little context, only what reads exactly as that is acted on: at most
// three lines, and no list or menu — a candidate starting with / or @, or option lines.
function statusArea(lines: string[]): boolean {
  const filled = lines.filter(line => line.trim() !== '');
  if (filled.length > 3) return false;
  if (filled.some(line => CANDIDATE.test(line))) return false;
  // An option line is a menu entry even alone.
  if (filled.some(line => OPTION.test(line))) return false;
  // Candidates of one menu start at one indentation. Any two lines lined up like that
  // could be a menu; a status area is not worth pressing blind.
  const indents = filled.map(line => line.length - line.trimStart().length);
  return !indents.some((value, index) => indents.indexOf(value) !== index);
}

export function claudeTurnFinished({ promptAt, lastTurnAt, activePromptId }: { promptAt: number | null; lastTurnAt: number | null; activePromptId?: string | null }): boolean {
  return !activePromptId && (promptAt === null || (lastTurnAt !== null && lastTurnAt >= promptAt));
}

// Only the empty Claude composer with its normal footer qualifies as ready
// when hc has yet to report a terminal status after startup.
export function emptyClaudeComposer(screen: string): boolean {
  const rows = screen.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  if (!/^(?:⏵⏵\s*)?bypass permissions on \(shift\+tab to cycle\)(?:\s*·[^\r\n]*)?$/.test(rows.at(-1) ?? '')) return false;
  // ConPTY can return the two rules and composer as one soft-wrapped row.
  return /^─{8,}\s*❯\s*─{8,}$/.test(rows.at(-2) ?? '')
    || (rows.at(-3) === '❯' && RULE.test(rows.at(-4) ?? '') && RULE.test(rows.at(-2) ?? ''));
}

// The input box is the region between two whole-line rules; its first line starts with
// "❯ ", continuations are indented two spaces, and the status line is below the closing
// rule (Claude Code 2.1.323, tmux capture, 2026-11-17). True only when this batch's words
// are in that box: its own marker on a line of its own, or nothing but one paste
// placeholder whose line count is this batch's. `lines` counts the exact text heya typed.
export function shouldPressEnter(screen: string, marker: string, lines: number, markerOnly = false): boolean {
  const rows = screen.split(/\r?\n/);
  const rules: number[] = [];
  rows.forEach((line, i) => { if (RULE.test(line)) rules.push(i); });
  if (rules.length < 2) return false;
  // Every rule pair whose next line is a prompt line is a candidate box. No candidate
  // (a popup, output, a menu that is not this shape) or more than one (an old box left
  // in the output: which one is the live one is not for a screen reader to guess) is a
  // screen heya does not act on.
  const boxes = rules.slice(0, -1).map((open, i) => ({ open, close: rules[i + 1]! }))
    .filter(({ open }) => rows[open + 1]?.trimStart().startsWith(PROMPT));
  if (boxes.length !== 1) return false;
  const { open, close } = boxes[0]!;
  // The status line follows the closing rule; a rule below it means another region, and
  // the two rules heya picked are not the last input box's. What follows the closing rule
  // must still read as that status area, never as a menu heya could select from.
  if (close !== rules[rules.length - 1] || !statusArea(rows.slice(close + 1))) return false;
  const content = rows.slice(open + 1, close), first = content[0]!;
  const rest = content.slice(1);
  // Continuation lines are indented exactly two spaces. Anything else (a menu's options,
  // another region's text) is not this box's content.
  if (rest.some(line => !line.startsWith('  '))) return false;
  const text = [first.slice(first.indexOf(PROMPT) + PROMPT.length).replace(/^ /, ''), ...rest.map(line => line.slice(2))];
  // A slash command is sent as typed: its own menu and submission are the TUI's, and a
  // blind Enter could pick a command instead of submitting this batch.
  if (text[0]!.startsWith('/')) return false;
  // (i) This batch's own marker is in the box: an old batch's marker is another batch.
  // The grey example prompt of an empty box ("Try …") carries no marker, so it never counts.
  if (text.some(line => line.trimEnd() === marker)) return true;
  // (ii) The whole box is one paste placeholder. Claude collapses a long paste to
  // "[Pasted text #N +M lines]"; M counts the paste's lines, or one fewer when the first
  // line is shown inline or a trailing empty line is left out (the exact convention was
  // not measured; one line either way is still that same text). Anything else — a
  // placeholder plus other words, another count — is not this batch's text.
  if (markerOnly || content.length !== 1) return false;
  const pasted = PASTED.exec(text[0]!.trimEnd());
  return pasted !== null && Math.abs(Number(pasted[1]) - lines) <= 1;
}

// Codex's live composer uses ›. An earlier submitted prompt can use the same
// prefix, so only consider the last prompt and its contiguous indented lines.
export function codexInputHasMarker(screen: string, marker: string, pasteChars?: number | null, matchesPrefix?: (text: string) => boolean): boolean {
  const rows = screen.split(/\r?\n/).map(row => row.trimEnd());
  const prompt = rows.findLastIndex(row => /^\s*›(?: |$)/.test(row));
  if (prompt < 0 || /^\s*›\s*[/@]/.test(rows[prompt]!)) return false;
  const content = rows.slice(prompt + 1);
  const placeholder = /^\s*› \[Pasted Content ([1-9]\d*) chars\](?: #[1-9]\d*)?$/.exec(rows[prompt]!);
  if (placeholder) return Number(placeholder[1]) === pasteChars && codexFooter(content);

  // A soft wrap can split the marker after any character. Only consume rows
  // belonging to this composer, and require its text to end with the marker.
  let text = rows[prompt]!.trimStart().slice(1).trimStart();
  for (const [index, row] of content.entries()) {
    if (text.endsWith(marker)) return codexFooter(content.slice(index));
    if (row !== '' && codexFooter(content.slice(index)) && [...text].length >= 40
      && !text.includes('[heya-delivery:') && matchesPrefix?.(text)) return true;
    if (row !== '' && !row.startsWith('  ')) return false;
    text += row.trimStart();
  }
  return text.endsWith(marker);
}

function codexFooter(rows: string[]): boolean {
  const tail = rows.filter(Boolean);
  // Codex may show a right-aligned warnings hint below its status line.
  if (/^ {2,}⚠\s+[1-9]\d* warnings? · f2 to view$/.test(tail.at(-1) ?? '')) tail.pop();
  return tail.length === 0 || (tail.length === 1 && /^ {2}\S.*(?: · |\bcontext left\b)/.test(tail[0]!));
}
