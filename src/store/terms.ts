// Search terms for memory cards and old session transcripts (docs/design.md「长期记忆」).
// ICU word segmentation alone splits jargon such as 派单, 脱敏 or 密钥 into single
// characters, so every run of Han characters also contributes its two-character
// grams (borrowed from wanxiang-knowledge's tokenizer).
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const STOP = new Set(['的', '了', '吗', '呢', '我', '你', '怎么', '如何', '为什么', '可以', '是否', '时候', '这个', '那个', '一个',
  '什么', '应该', '怎么办', '不能', '没有', '我们', '是不是', '有没有', 'the', 'and', 'for', 'with']);

export type Aliases = Record<string, string[]>;
export const normalize = (text: string): string => text.normalize('NFKC').toLowerCase();

// Words of at least two characters, Han bigrams and ASCII words, without stop words.
export function terms(text: string): string[] {
  const normalized = normalize(text);
  const found = new Set<string>();
  for (const part of segmenter.segment(normalized)) {
    if (part.isWordLike && [...part.segment].length >= 2 && !STOP.has(part.segment)) found.add(part.segment);
  }
  for (const run of normalized.match(/\p{Script=Han}+/gu) ?? []) {
    const chars = [...run];
    for (let index = 0; index + 1 < chars.length; index++) {
      const pair = chars[index] + chars[index + 1];
      if (!STOP.has(pair)) found.add(pair);
    }
  }
  return [...found];
}

export type Query = { words: string[]; terms: string[] };
// The whitespace-separated words (all of them hitting puts a match first) and
// the terms any of which may hit; an alias group joins in whole when any of its
// members appears in the query.
export function parseQuery(text: string, aliases: Aliases = {}, maxWords = 8): Query {
  const normalized = normalize(text);
  const words = [...new Set(normalized.split(/\s+/).filter(Boolean))].slice(0, maxWords);
  const found = new Set(terms(words.join(' ')));
  for (const [name, others] of Object.entries(aliases)) {
    const group = [name, ...others].map(normalize);
    if (group.some(word => normalized.includes(word))) for (const word of group) found.add(word);
  }
  // A query of single characters still searches for what was typed.
  if (!found.size) for (const word of words) found.add(word);
  return { words, terms: [...found].slice(0, 64) };
}

export type Score = { all: boolean; score: number; coverage: number; hits: string[] };
// Fields are scored by weight; a term counts once, at its best field.
export function scoreFields(query: Query, fields: { text: string; weight: number }[]): Score | undefined {
  if (!query.words.length) return;
  const texts = fields.map(field => ({ text: normalize(field.text), weight: field.weight }));
  const all = query.words.every(word => texts.some(field => field.text.includes(word)));
  let score = 0;
  const hits: string[] = [];
  for (const term of query.terms) {
    const weight = Math.max(0, ...texts.filter(field => field.text.includes(term)).map(field => field.weight));
    if (weight > 0) { score += weight; hits.push(term); }
  }
  if (!all && !hits.length) return;
  return { all, score, coverage: query.terms.length ? hits.length / query.terms.length : 0, hits };
}

// About `radius` characters either side of the first word (else the longest term) hit, on one line.
export function snippet(text: string, hits: string[], words: string[], radius = 100): string {
  const lower = normalize(text);
  const target = [...words, ...[...hits].sort((a, b) => b.length - a.length)].find(term => lower.includes(term));
  const chars = [...text];
  const at = target === undefined ? 0 : [...lower.slice(0, lower.indexOf(target))].length;
  const start = Math.max(0, at - radius), end = Math.min(chars.length, at + radius);
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('')}${end < chars.length ? '…' : ''}`.replace(/\s+/g, ' ').trim();
}
