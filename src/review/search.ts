import { REVIEW_SEARCH_NOTICE } from '../agent/owner-labels.ts';
export { REVIEW_SEARCH_NOTICE } from '../agent/owner-labels.ts';
import { ownerPattern } from '../agent/personal.ts';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../security/redact.ts';
import { parseQuery, scoreFields, snippet, type Aliases } from '../store/terms.ts';
import { shiftDay, validDate } from './collect.ts';
// `heya review search` (docs/design.md「跨项目找上下文」): keyword hits in the daily
// work digests, one per owner turn, so the main session can find which day and
// directory mentioned something before handing that part to a subagent.
const sourcePattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const turnStart = () => new RegExp(`^\\*\\*(\\d{2}:\\d{2}) ${ownerPattern()}\\*\\*：`);
export type DigestTurn = { header: string; line: number; time: string; text: string };
// A turn runs from its `**HH:MM 老板**：` line to the next turn or section; `line` is 1-based.
export function digestTurns(text: string): DigestTurn[] {
  const turns: DigestTurn[] = [];
  let header = '', current: (DigestTurn & { lines: string[] }) | undefined;
  const flush = () => { if (current) turns.push({ header: current.header, line: current.line, time: current.time, text: current.lines.join('\n').trim() }); current = undefined; };
  text.split('\n').forEach((row, index) => {
    if (row.startsWith('## ')) { flush(); header = row.slice(3).trim(); return; }
    const start = turnStart().exec(row);
    if (start) { flush(); current = { header, line: index + 1, time: start[1], text: '', lines: [row] }; return; }
    current?.lines.push(row);
  });
  flush();
  return turns;
}
export type ReviewSearchOptions = { today: string; days?: number; aliases?: Aliases; limit?: number; maxChars?: number };
// `line` is the 1-based line of the turn in `<root>/<source>/<date>.md`; `header` is its section ('' before any).
export type ReviewHit = { source: string; date: string; header: string; line: number; snippet: string };
const hitLine = (hit: ReviewHit) => `- ${hit.source} · ${hit.date} · ${hit.header || '（无节标题）'} · 第 ${hit.line} 行：${hit.snippet}`;
// The hits `heya review search` lists and the App's GET /api/review/search returns:
// the same order and the same caps (`limit` hits, `maxChars` of CLI lines, the first always fits).
export function findDigestHits(reviewDir: string, text: string, options: ReviewSearchOptions): { root: string; hits: ReviewHit[]; total: number } {
  const query = parseQuery(text, options.aliases, 8);
  if (!query.words.length) throw new Error('review: nothing to search for');
  const root = join(reviewDir, 'digests');
  try { if (!lstatSync(root).isDirectory()) throw new Error(); } catch { throw new Error('review: no work records'); }
  const from = shiftDay(options.today, -(options.days ?? 90));
  type Hit = { hit: ReviewHit; all: boolean; coverage: number; time: string };
  const found: Hit[] = [];
  // readdir's Dirent does not follow symbolic links, so links are skipped.
  for (const source of readdirSync(root, { withFileTypes: true })) {
    if (!source.isDirectory() || !sourcePattern.test(source.name)) continue;
    for (const file of readdirSync(join(root, source.name), { withFileTypes: true })) {
      const date = file.name.slice(0, -3);
      if (!file.isFile() || !file.name.endsWith('.md') || !validDate(date) || date < from || date > options.today) continue;
      for (const turn of digestTurns(readFileSync(join(root, source.name, file.name), 'utf8'))) {
        const score = scoreFields(query, [{ text: turn.text, weight: 2 }, { text: turn.header, weight: 1 }]);
        if (!score || (!score.all && score.coverage < 0.5)) continue;
        found.push({ hit: { source: source.name, date, header: turn.header, line: turn.line, snippet: snippet(turn.text, score.hits, query.words) },
          all: score.all, coverage: score.coverage, time: turn.time });
      }
    }
  }
  found.sort((a, b) => Number(b.all) - Number(a.all) || b.coverage - a.coverage || b.hit.date.localeCompare(a.hit.date) || b.time.localeCompare(a.time));
  const limit = options.limit ?? 20, maxChars = options.maxChars ?? 6000;
  const hits: ReviewHit[] = [];
  let used = 0;
  for (const { hit } of found.slice(0, limit)) {
    const length = hitLine(hit).length;
    if (hits.length && used + length > maxChars) break;
    hits.push(hit); used += length;
  }
  return { root, hits, total: found.length };
}
// The Search page before any words (GET /api/review/recent): the latest owner turns
// of the last `days`, newest first, each snippet the turn's opening words.
export function recentDigestTurns(reviewDir: string, options: { today: string; days?: number; limit?: number }): { hits: ReviewHit[]; total: number } {
  const root = join(reviewDir, 'digests');
  try { if (!lstatSync(root).isDirectory()) throw new Error(); } catch { throw new Error('review: no work records'); }
  const from = shiftDay(options.today, -(options.days ?? 90));
  const found: { hit: ReviewHit; time: string }[] = [];
  for (const source of readdirSync(root, { withFileTypes: true })) {
    if (!source.isDirectory() || !sourcePattern.test(source.name)) continue;
    for (const file of readdirSync(join(root, source.name), { withFileTypes: true })) {
      const date = file.name.slice(0, -3);
      if (!file.isFile() || !file.name.endsWith('.md') || !validDate(date) || date < from || date > options.today) continue;
      for (const turn of digestTurns(readFileSync(join(root, source.name, file.name), 'utf8')))
        found.push({ hit: { source: source.name, date, header: turn.header, line: turn.line, snippet: opening(turn.text) }, time: turn.time });
    }
  }
  found.sort((a, b) => b.hit.date.localeCompare(a.hit.date) || b.time.localeCompare(a.time) || a.hit.source.localeCompare(b.hit.source));
  return { hits: found.slice(0, options.limit ?? 30).map(({ hit }) => hit), total: found.length };
}
// `**09:00 老板**：[老板直接发来]\n话\n\n**回复**：…` becomes `09:00 话`: the owner's words
// only, on one line and at most 160 characters.
function opening(text: string): string {
  const said = text.split(/\n(?:\*\*回复(?:（中断\/出错）)?\*\*|关键命令)：/)[0].replace(turnStart(), (_, time: string) => `${time} `).replace(new RegExp(`^(\\d{2}:\\d{2} )\\[${ownerPattern()}直接发来\\]`), '$1');
  const flat = said.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length > 160 ? chars.slice(0, 160).join('') + '…' : flat;
}
export function searchDigests(reviewDir: string, text: string, options: ReviewSearchOptions): string {
  const { root, hits, total } = findDigestHits(reviewDir, text, options);
  if (!total) return redact(`${REVIEW_SEARCH_NOTICE}\n没有找到。换个说法、少写几个词，或用 --days 放宽范围再试。`);
  return redact([REVIEW_SEARCH_NOTICE, `命中 ${total} 条，列出 ${hits.length} 条。要看前后文，把文件和行号交给子代理读。`,
    ...hits.map(hitLine), `摘要文件：${root}/<来源>/<日期>.md`].join('\n'));
}
