// Heya says its words through the catalogs (docs/design/i18n.md): a view, or
// a function a view shows the result of, does not spell them out in Go or
// Swift. This counts what still does, per file, against a baseline that may
// only shrink, so the old literals move over a file at a time and no new one
// gets in. What counts:
//   - a string literal with Chinese in it;
//   - a literal with words in it handed straight to something that shows it
//     (ui.Text(c, "…"), .Label("…"), Text("…"), Button("…") …).
// What does not: tests, the catalogs themselves (apps/desktop/locales/, a
// feature's texts*.go, any L10n/ directory of the iOS app), the demo pages'
// data, comments, and a line that ends in `// l10n:content <why>` (words that
// are content or a protocol's, not the interface's). Modes:
//   (none)     check — `npm run typecheck`
//   --update   lower the baseline to what the files are now; refuses to raise it
//   --list <file>…   the lines left in those files
// Problems are reported in Chinese with what to do about them.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASELINE = 'scripts/ui-text-baseline.json';
const CODE = /^(?:apps\/desktop\/.*\.go|apps\/ios\/(?:App|Core|Features|Widget|Share)\/.*\.swift)$/;
const SKIP = /_test\.go$|^apps\/desktop\/locales\/|(?:^|\/)texts(?:_[a-z0-9]+)?\.go$|\/L10n\/|\/DesignDemo[^/]*\.swift$|^apps\/desktop\/(?:build|\.mygo)\//;
const HOW = '把这句放进词条再用词条（Mac：apps/desktop/locales/*.json 加一条、跑 `go tool mygo generate`、写 locales.Xxx()；iPhone：Core/L10n/Texts 里对应分组的协议和中英两个实现各加一条、写 L.xxx.yyy）；确实是内容不是界面文字，就在行尾写 `// l10n:content <原因>`';

export const isUICode = (path: string) => CODE.test(path) && !SKIP.test(path);

// Comments and string literals, in the order they start: a quote inside a comment opens nothing.
const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|`[^`]*`|"(?:[^"\\\n]|\\.)*"/g;
const HAN = /\p{Script=Han}/u;
const WORDS = /[A-Za-z]{2,}/;
// What shows the literal it is handed, by the text right before the quote.
const SHOWS_GO = /(?:ui\.(?:Text|Button|Checkbox|Link)\(c,\s*|\.(?:Label|Tooltip|Placeholder)\(|\b(?:Title|Label|ButtonLabel|ToolTip|Message|Detail):\s*)$/;
const SHOWS_SWIFT = /(?:\b(?:Text|Button|Label|Toggle|Section|TextField|SecureField|Picker|Menu|NavigationLink|ProgressView)\(|\.(?:navigationTitle|accessibilityLabel|accessibilityHint|alert|confirmationDialog|help)\()$/;
// Names, not words: the same in every language.
const NAMES = new Set(['Heya', 'AI', 'English', 'GitHub', 'Google', 'Claude', 'Codex', 'ChatGPT', 'Ghostty', 'macOS', 'iPhone', 'Mac', 'heya', 'OK']);

/** The lines of `text` (1-based) that spell out interface words. */
export function literals(path: string, text: string): number[] {
  const shows = path.endsWith('.go') ? SHOWS_GO : SHOWS_SWIFT;
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (at: number) => {
    let low = 0, high = lineStarts.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (lineStarts[mid]! <= at) low = mid; else high = mid - 1; }
    return low + 1;
  };
  const found: number[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const token = match[0];
    if (token.startsWith('//') || token.startsWith('/*')) continue;
    const at = match.index;
    const line = lineOf(at);
    const end = text.indexOf('\n', at + token.length);
    if (/\/\/\s*l10n:content\b/.test(text.slice(at + token.length, end < 0 ? text.length : end))) continue;
    const body = token.replace(/^"""|"""$|^["`]|["`]$/g, '');
    if (HAN.test(body)) { found.push(line); continue; }
    if (token.startsWith('`') || !WORDS.test(body) || NAMES.has(body.trim())) continue;
    if (shows.test(text.slice(Math.max(0, at - 60), at))) found.push(line);
  }
  return found;
}

export type Baseline = Record<string, number>;
export function check(files: Record<string, number[]>, baseline: Baseline): string[] {
  const problems: string[] = [];
  for (const [path, lines] of Object.entries(files).sort()) {
    const allowed = baseline[path] ?? 0;
    if (lines.length <= allowed) continue;
    problems.push(allowed === 0
      ? `${path}：第 ${lines.join('、')} 行直接写了界面文字。${HOW}`
      : `${path}：直接写的界面文字有 ${lines.length} 处，比基线 ${allowed} 处多（存量只许变少）。新加的那 ${lines.length - allowed} 处：${HOW}`);
  }
  return problems;
}
export function raised(next: Baseline, before: Baseline): string[] {
  return Object.entries(next).sort()
    .filter(([path, allowed]) => allowed > (before[path] ?? 0))
    .map(([path, allowed]) => `${BASELINE}：${path} 从 ${before[path] ?? 0} 调高到 ${allowed}。基线只许调低，把这条改回去；${HOW}`);
}
export function lowered(files: Record<string, number[]>, baseline: Baseline): Baseline {
  return Object.fromEntries(Object.entries(baseline).sort()
    .filter(([path]) => (files[path]?.length ?? 0) > 0)
    .map(([path, allowed]) => [path, Math.min(allowed, files[path]!.length)]));
}

function scan(root: string): Record<string, number[]> {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'apps'], { cwd: root, encoding: 'utf8' });
  const files: Record<string, number[]> = {};
  for (const path of listed.split('\n')) {
    if (!path || !isUICode(path) || !existsSync(join(root, path))) continue;
    files[path] = literals(path, readFileSync(join(root, path), 'utf8'));
  }
  return files;
}

function main(): void {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const files = scan(root);
  const path = join(root, BASELINE);
  const baseline: Baseline = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const shown = spawnSync('git', ['show', `HEAD:${BASELINE}`], { cwd: root, encoding: 'utf8' });
  const committed: Baseline | undefined = shown.status === 0 ? JSON.parse(shown.stdout) : undefined;
  const list = process.argv.indexOf('--list');
  if (list >= 0) {
    // What is left in the files named, line by line: for whoever moves a file's words over.
    for (const file of process.argv.slice(list + 1)) console.log(`${file}：${files[file]?.length ? `还有 ${files[file]!.length} 处，第 ${files[file]!.join('、')} 行` : '干净'}`);
    return;
  }
  if (process.argv.includes('--update')) {
    // The first baseline takes the files as they are; after that it only goes down.
    const next = committed === undefined && !existsSync(path)
      ? Object.fromEntries(Object.entries(files).sort().filter(([, lines]) => lines.length > 0).map(([file, lines]) => [file, lines.length]))
      : lowered(files, baseline);
    const problems = check(files, next);
    if (problems.length > 0) { console.error(problems.join('\n')); process.exit(1); }
    writeFileSync(path, JSON.stringify(next, null, 2) + '\n');
    console.log(`${BASELINE}：还剩 ${Object.values(next).reduce((sum, n) => sum + n, 0)} 处，分在 ${Object.keys(next).length} 个文件`);
    return;
  }
  const problems = [...check(files, baseline), ...(committed ? raised(baseline, committed) : [])];
  if (problems.length > 0) { console.error(problems.join('\n')); process.exit(1); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
