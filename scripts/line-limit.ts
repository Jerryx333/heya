// Business code stays at most LIMIT lines a file. Files already over it are in
// the baseline and may only shrink; the baseline itself may only go down
// against the last commit. Tests are exempt. Modes:
//   (none)      every code file in the checkout — `npm run typecheck`, `npm run lines`
//   --staged    only what this commit touches, read from the index — the pre-commit hook
//   --update    lower the baseline to what files are now and drop those back under
//               the limit; refuses (writes nothing) when anything would have to go up
// Problems are reported in Chinese with what to do about them.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIMIT = 800;
export const BASELINE = 'scripts/line-baseline.json';
// What counts as business code; a test of any kind does not.
const CODE = /^(?:src\/.*\.ts|scripts\/[^/]+\.(?:ts|mjs)|apps\/desktop\/.*\.go|apps\/ios\/.*\.swift)$/;
const TEST = /(?:_test\.go|Tests?\.swift|\.test\.ts)$|(?:^|\/)(?:Tests?|test)\//;
// Written by a tool, not by hand: mygo's accessors of the catalogs (apps/desktop/locales).
const GENERATED = /_gen\.go$/;
const SPLIT = '把它拆成几个文件（按职责分，比如把一组相关函数挪到新文件）';

export const isCode = (path: string) => CODE.test(path) && !TEST.test(path) && !GENERATED.test(path);
export function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

export type Baseline = Record<string, number>;
// Problems, one line each; none when every file is within its allowance.
export function check(files: Record<string, number>, baseline: Baseline, limit = LIMIT): string[] {
  const problems: string[] = [];
  for (const [path, lines] of Object.entries(files).sort()) {
    const allowed = baseline[path];
    if (allowed === undefined) {
      if (lines > limit) problems.push(`${path}：${lines} 行，超过 ${limit} 行上限。${SPLIT}；新文件不能进基线`);
    } else if (lines > allowed) problems.push(`${path}：${lines} 行，比基线 ${allowed} 行还长（存量超标文件只许变短）。删掉多出来的 ${lines - allowed} 行，或${SPLIT}`);
  }
  return problems;
}
// Entries of `next` that are new or higher than in `before` (the last commit's baseline).
export function raised(next: Baseline, before: Baseline): string[] {
  return Object.entries(next).sort()
    .filter(([path, allowed]) => before[path] === undefined || allowed > before[path]!)
    .map(([path, allowed]) => before[path] === undefined
      ? `${BASELINE}：新增了 ${path}（${allowed}）。基线不收新文件，${SPLIT}，让它回到 ${LIMIT} 行以内`
      : `${BASELINE}：${path} 从 ${before[path]} 调高到 ${allowed}。基线只许调低，把这条改回 ${before[path]}，再${SPLIT}`);
}
// The baseline after shrinking: lowered to the current size, gone once within the limit.
export function lowered(files: Record<string, number>, baseline: Baseline, limit = LIMIT): Baseline {
  return Object.fromEntries(Object.entries(baseline).sort()
    .filter(([path]) => files[path] !== undefined && files[path] > limit)
    .map(([path, allowed]) => [path, Math.min(allowed, files[path])]));
}

export function codeFiles(root: string): Record<string, number> {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  const files: Record<string, number> = {};
  for (const path of listed.split('\n')) {
    if (!path || !isCode(path) || !existsSync(join(root, path))) continue;
    files[path] = countLines(readFileSync(join(root, path), 'utf8'));
  }
  return files;
}

// A file as of a revision (`HEAD:path`, `:path` for the index); undefined when it is not there.
function gitShow(root: string, spec: string): string | undefined {
  const run = spawnSync('git', ['show', spec], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  return run.status === 0 ? run.stdout : undefined;
}
// The baseline as of a revision; undefined when it is not there (no commit yet), so nothing to compare.
export function baselineAt(root: string, rev: string): Baseline | undefined {
  const text = gitShow(root, `${rev}:${BASELINE}`);
  return text === undefined ? undefined : JSON.parse(text) as Baseline;
}
// The code files this commit adds or changes, counted as staged; plus the staged baseline.
export function stagedFiles(root: string): Record<string, number> {
  const listed = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { cwd: root, encoding: 'utf8' });
  const paths = listed.split('\0').filter(path => path && isCode(path));
  if (!paths.length) return {};
  // One `git cat-file --batch` for every blob: `<sha> blob <size>\n<bytes>\n` each.
  const out = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: paths.map(path => `:${path}`).join('\n') + '\n', maxBuffer: 256 << 20 });
  const files: Record<string, number> = {};
  let at = 0;
  for (const path of paths) {
    const header = out.subarray(at, out.indexOf(10, at)).toString();
    at += header.length + 1;
    const size = Number(header.split(' ')[2]);
    files[path] = countLines(out.subarray(at, at + size).toString('utf8'));
    at += size + 1;
  }
  return files;
}

function main(argv: string[]): number {
  // --root: another checkout to check (tests use one of their own).
  const at = argv.indexOf('--root');
  const root = at >= 0 ? argv[at + 1]! : fileURLToPath(new URL('..', import.meta.url));
  const committed = baselineAt(root, 'HEAD');
  const report = (problems: string[], hint: string) => {
    for (const problem of problems) console.error(`✗ ${problem}`);
    console.error(hint);
    return 1;
  };
  if (argv.includes('--staged')) {
    const baseline = baselineAt(root, '') ?? committed ?? {};
    const problems = [...(committed ? raised(baseline, committed) : []), ...check(stagedFiles(root), baseline)];
    return problems.length ? report(problems, `提交被挡下：业务代码每个文件不超过 ${LIMIT} 行，存量超标的只许变短（AGENTS.md「技术约束」）。改好后重新 git add 再提交；文件变短了可以 \`npm run lines -- --update\` 把基线降下来。`) : 0;
  }
  const path = join(root, BASELINE);
  const baseline = JSON.parse(readFileSync(path, 'utf8')) as Baseline;
  const files = codeFiles(root);
  const problems = [...(committed ? raised(baseline, committed) : []), ...check(files, baseline)];
  if (problems.length) return report(problems, argv.includes('--update')
    ? `没有改基线：--update 只会调低已有项、删掉回到 ${LIMIT} 行以内的项，不会调高或新增。先按上面拆文件，再跑一次。`
    : `行数上限检查没过：业务代码每个文件不超过 ${LIMIT} 行，存量超标的只许变短。`);
  if (argv.includes('--update')) {
    writeFileSync(path, JSON.stringify(lowered(files, baseline), null, 2) + '\n');
    console.log(`${BASELINE} 已调低`);
    return 0;
  }
  const shrunk = Object.entries(baseline).filter(([file, allowed]) => (files[file] ?? 0) < allowed);
  if (shrunk.length) console.log(`行数上限检查通过；${shrunk.length} 个基线文件变短了，\`npm run lines -- --update\` 把基线降下来`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
