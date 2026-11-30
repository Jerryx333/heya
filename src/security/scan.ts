import { firstLongest, secretSpans, type Span } from './secrets.ts';
import { knownSecrets } from './redact.ts';

// What a text sent to a third party has in it (docs/design.md「派单前检查」):
// secrets (by shape, and the values heya remembers), personal data, and the
// owner's own words. Personal data's rules follow magpie's (yetone/magpie@2c7f0ac,
// internal/redact/redact.go:176-179, 373-451, 902-959, MIT). Nothing found is
// told by its value: only its kind and a hint.
export type Finding = { kind: string; category: 'secret' | 'personal' | 'word'; head: string; length: number; count: number };
export type ScanOptions = { words?: readonly string[]; allow?: readonly string[]; localOnly?: readonly string[] };

const PERSONAL = new Set(['EMAIL', 'ID_CARD', 'PHONE', 'BANK_CARD']);
// Addresses no one has: documentation's, a test's, a no-reply sender's.
const FAKE_HOSTS = ['example.com', 'example.org', 'example.net', 'localhost', '.test', '.invalid', '.example'];
// File name extensions that are no top-level domain: icon@2x.png is a file, not an address.
const FILE_EXT = new Set(('jpg jpeg png gif webp svg heic heif avif bmp tif tiff ico icns pdf svgz apng jxl psd eps lottie mp4 m4v webm mkv avi '
  + 'mp3 m4a wav ogg flac aac ttf otf woff woff2 eot json yaml yml toml xml txt csv tsv log html htm css scss less js mjs cjs jsx ts tsx '
  + 'doc docx xls xlsx ppt pptx gz tgz tar rar 7z dmg').split(' '));
// Extensions that are top-level domains too: a file's only with a scale before it (icon@2x.zip).
const SCALE_EXT = new Set(['zip', 'mov', 'md', 'map']);
function realEmail(value: string): boolean {
  // git@github.com:owner/repo is an SSH remote, not a person.
  if (/^git@/i.test(value)) return false;
  const host = value.slice(value.lastIndexOf('@') + 1).toLowerCase(), dot = host.lastIndexOf('.'), ext = host.slice(dot + 1);
  if (FILE_EXT.has(ext) || dot > 0 && SCALE_EXT.has(ext) && /^\d+(?:\.\d+)?x$/.test(host.slice(0, dot))) return false;
  if (FAKE_HOSTS.some(fake => host === fake.replace(/^\./, '') || host.endsWith(fake))) return false;
  return !host.startsWith('noreply') && !value.includes('noreply@');
}
// A URL's user:password@host is no address: its password is a secret's, its host stays.
function notUserinfo(text: string, start: number): boolean {
  let i = start;
  while (i > 0 && !' \t\r\n/?#"\'<>@`'.includes(text[i - 1])) i--;
  return !(i >= 3 && text.slice(i - 3, i) === '://' && /[A-Za-z][A-Za-z0-9+.-]*$/.test(text.slice(Math.max(0, i - 35), i - 3)));
}
function chineseId(value: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = weights.reduce((total, weight, i) => total + Number(value[i]) * weight, 0);
  return value[17].toUpperCase() === '10X98765432'[sum % 11];
}
function luhn(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 15 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1 && (digit *= 2) > 9) digit -= 9;
    sum += digit;
  }
  return sum % 10 === 0;
}
// Digits of a decimal (5.13800138000), or a bare JSON number ("timestamp": 17929036837),
// are no phone or card number.
function partOfNumber(text: string, start: number, end: number): boolean {
  const digit = (i: number) => i >= 0 && i < text.length && text[i] >= '0' && text[i] <= '9';
  if (digit(start) && start >= 2 && text[start - 1] === '.' && digit(start - 2) || digit(end - 1) && text[end] === '.' && digit(end + 1)) return true;
  if (!/^\d+$/.test(text.slice(start, end))) return false;
  const after = text.slice(end).match(/^\s*(.?)/)![1];
  if (after && !',}]'.includes(after)) return false;
  const before = text.slice(0, start).trimEnd();
  if (before.endsWith(':')) return before.slice(0, -1).trimEnd().endsWith('"');
  if (before.endsWith('[') || before.endsWith(',')) return /\[[\d\s,.+eE-]*$/.test(before);
  return false;
}

type Rule = { kind: string; re: RegExp; ok: (value: string, text: string, start: number) => boolean };
const RULES: Rule[] = [
  { kind: 'EMAIL', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9._%+-])/g,
    ok: (value, text, start) => realEmail(value) && notUserinfo(text, start) },
  { kind: 'ID_CARD', re: /(?<![A-Za-z0-9])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![A-Za-z0-9])/g, ok: chineseId },
  { kind: 'PHONE', re: /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g, ok: () => true },
  { kind: 'BANK_CARD', re: /(?<!\d)[3-6]\d{3}(?:[ -]?\d{4}){2,3}(?:[ -]?\d{1,3})?(?!\d)/g, ok: luhn },
];
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A hint is as much of a value as may be told: its first character, or a
// key's prefix up to where its random part starts (sk-, ghp_), and its length.
export function hint(kind: string, value: string): { head: string; length: number } {
  const chars = Array.from(value);
  if (chars.length < 2) return { head: '', length: chars.length };
  let k = 1;
  if (!PERSONAL.has(kind) && kind !== 'TERM' && chars.length >= 16) {
    k = 0;
    for (const char of chars) {
      if (k >= 4 || !/[A-Za-z_-]/.test(char)) break;
      k++;
      if (char === '-' || char === '_') break;
    }
    k = Math.max(k, 1);
  }
  return { head: chars.slice(0, k).join(''), length: chars.length };
}

export function scanText(text: string, options: ScanOptions = {}): Finding[] {
  const found: (Span & { category: Finding['category'] })[] = [];
  for (const secret of knownSecrets()) for (let i = text.indexOf(secret); secret && i >= 0; i = text.indexOf(secret, i + secret.length))
    found.push({ start: i, end: i + secret.length, kind: 'SECRET', category: 'secret' });
  for (const word of (options.words ?? []).map(word => word.trim()).filter(word => word.length >= 2))
    for (const match of text.matchAll(new RegExp(escape(word), 'giu'))) found.push({ start: match.index, end: match.index + match[0].length, kind: 'TERM', category: 'word' });
  for (const span of secretSpans(text)) found.push({ ...span, category: 'secret' });
  for (const rule of RULES) for (const match of text.matchAll(rule.re)) {
    const start = match.index, end = start + match[0].length;
    if (rule.ok(match[0], text, start) && !partOfNumber(text, start, end)) found.push({ start, end, kind: rule.kind, category: 'personal' });
  }
  // Secrets first, whatever overlaps them: a secret decides the refusal.
  const secrets = firstLongest(found.filter(span => span.category === 'secret'));
  const spans = [...secrets, ...firstLongest(found.filter(span => span.category !== 'secret'))
    .filter(span => !secrets.some(secret => span.start < secret.end && secret.start < span.end))];
  const allow = new Set((options.allow ?? []).map(value => value.trim().toLowerCase()).filter(Boolean));
  const out = new Map<string, Finding>();
  for (const span of spans) {
    const value = text.slice(span.start, span.end), category = span.category;
    if (allow.has(value.toLowerCase())) continue;
    const key = `${span.kind}\0${value}`, seen = out.get(key);
    if (seen) seen.count++;
    else out.set(key, { kind: span.kind, category, ...hint(span.kind, value), count: 1 });
  }
  return [...out.values()];
}

// 「API_KEY（ghp_…，40 字符）、EMAIL（l…，18 字符）×2」
export function findingsText(findings: readonly Finding[], limit = 8): string {
  const shown = findings.slice(0, limit).map(f => `${f.kind}（${f.head ? `${f.head}…，` : ''}${f.length} 字符）${f.count > 1 ? `×${f.count}` : ''}`);
  return shown.join('、') + (findings.length > limit ? ` 等 ${findings.length} 处` : '');
}

// Different values by kind, for a log line.
export function findingKinds(findings: readonly Finding[]): Record<string, number> {
  const kinds: Record<string, number> = {};
  for (const f of findings) kinds[f.kind] = (kinds[f.kind] ?? 0) + 1;
  return kinds;
}
