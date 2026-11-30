// Discord's message limit; an outlet passes its own (Infinity keeps the text whole).
const LIMIT = 2000;
type Fence = { marker: string; opening: string };
type Boundary = { end: number; fence: Fence | null; preference: number };

/** Preserve body slices; normalize oversized fences and pair continuation fences. */
export function split(text: string, limit = LIMIT): string[] {
  if (text.length <= limit) return [text];
  // Classify original lines before normalizing genuine oversized delimiters.
  let original: Fence | null = null;
  text = text.replace(/[^\n]*(?:\n|$)/g, raw => {
    const line = raw.replace(/\r?\n$/, '');
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) return raw;
    const [, marker, info] = match;
    const closing = original !== null && marker[0] === original.marker[0]
      && marker.length >= original.marker.length && !info.trim();
    const opening = original === null && !(marker[0] === '`' && info.includes('`'));
    if (!opening && !closing) return raw;
    original = closing ? null : { marker, opening: line };
    if (raw.length <= 900) return raw;
    return marker[0].repeat(3) + (opening && info.trim() ? '\n' + info : '') + (raw.endsWith('\n') ? '\n' : '');
  });
  const fences: { start: number; end: number; after: Fence | null }[] = [];
  let active: Fence | null = null;
  for (const match of text.matchAll(/(^|(?<=\n))[^\n]*(?:\n|$)/g)) {
    const line = match[0].replace(/\r?\n$/, '');
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!opening) continue;
    const marker = opening[1], info = opening[2];
    if (active) {
      if (marker[0] !== active.marker[0] || marker.length < active.marker.length || info.trim()) continue;
      active = null;
    } else {
      if (marker[0] === '`' && info.includes('`')) continue;
      active = { marker, opening: line };
    }
    fences.push({ start: match.index, end: match.index + match[0].length, after: active });
  }

  const boundaries: Boundary[] = [];
  let event = 0;
  active = null;
  for (const segment of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    // Keep normal graphemes intact; oversized clusters fall back to code points.
    const pieces = Array.from(segment.segment);
    let end = segment.index;
    for (const piece of pieces) {
      end += piece.length;
      while (event < fences.length && fences[event].end <= end) active = fences[event++].after;
      // A fence line must stay intact, including its line terminator.
      if (event < fences.length && end > fences[event].start && end < fences[event].end) continue;
      const paragraph = text.slice(Math.max(0, end - 4), end);
      boundaries.push({ end, fence: active, preference: /(?:\r?\n){2}$/.test(paragraph) ? 2 : piece.endsWith('\n') ? 1 : end === segment.index + segment.segment.length || segment.segment.length > 900 ? 0 : -1 });
    }
  }

  const result: string[] = [];
  let start = 0, cursor = 0;
  let continuation = '';
  active = null;
  while (start < text.length) {
    const prefix = (active ? active.opening + '\n' : '') + continuation;
    let best: Boundary | undefined, bestIndex = cursor;
    let hard: Boundary | undefined, hardIndex = cursor;
    for (let i = cursor; i < boundaries.length; i++) {
      const candidate = boundaries[i];
      if (prefix.length + candidate.end - start > limit) break;
      const suffix = candidate.fence ? '\n' + candidate.fence.marker : '';
      if (prefix.length + candidate.end - start + suffix.length > limit) continue;
      // Boundaries include code points, so this fallback cannot split a surrogate pair.
      hard = candidate; hardIndex = i;
      // A hard-cut continuation must not turn inline backticks into a fence.
      if (candidate.end < text.length && text[candidate.end - 1] !== '\n'
        && /^ {0,3}(`{3,}|~{3,})/.test(text.slice(candidate.end))) continue;
      const tail = text.slice(start, candidate.end).split('\n').at(-1)!;
      if (candidate.end < text.length && text[candidate.end] !== '\n'
        && /^ {0,3}(`{3,}|~{3,})\s*$/.test(tail)) continue;
      if (!best || candidate.end === text.length || candidate.preference >= best.preference) {
        best = candidate; bestIndex = i;
      }
    }
    continuation = '';
    if (!best) {
      best = hard!; bestIndex = hardIndex;
      if (best.end < text.length && text[best.end - 1] !== '\n'
        && /^ {0,3}(`{3,}|~{3,})/.test(text.slice(best.end))) continuation = '\u200B';
    }
    result.push(prefix + text.slice(start, best!.end) + (best!.fence ? '\n' + best!.fence.marker : ''));
    start = best!.end; active = best!.fence; cursor = bestIndex + 1;
  }
  return result;
}
