// Puts the line-limit and private-marker checks into this clone's pre-commit hook,
// and the feature-map check into its commit-msg hook (`npm install`
// runs it as `prepare`; `npm run hooks` by hand). The hook lives in the shared
// hooks directory, so every worktree gets it, and it runs the worktree's own
// scripts/line-limit.ts --staged. Idempotent; never fails the install.
// Another tool's pre-commit is kept: the block goes in after its first line,
// or, under the secret-scan wrapper (which chains to pre-commit.before-secret-scan),
// into that chained file.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BEGIN = '# BEGIN heya line-limit';
const END = '# END heya line-limit';
export const BLOCK = `${BEGIN}（scripts/install-hooks.ts 装的；只查这次提交改到的业务代码行数、私人信息名单和设置项检查）
top=$(git rev-parse --show-toplevel)
node=/opt/homebrew/bin/node; [ -x "$node" ] || node=node
if grep -q -- '--staged' "$top/scripts/line-limit.ts" 2>/dev/null; then
  "$node" "$top/scripts/line-limit.ts" --staged || exit 1
fi
if [ -f "$top/scripts/private-markers.ts" ]; then
  "$node" "$top/scripts/private-markers.ts" --staged || exit 1
fi
if [ -f "$top/scripts/settings-check.ts" ]; then
  "$node" "$top/scripts/settings-check.ts" || exit 1
fi
${END}`;
// The commit-msg hook: a commit touching Heya's screens but not its feature map needs a word for it.
export const MAP_BLOCK = `# BEGIN heya feature-map（scripts/install-hooks.ts 装的；改了 Heya 界面没改功能地图时要在提交说明里说一句）
top=$(git rev-parse --show-toplevel)
if grep -q -- '--commit-msg' "$top/scripts/feature-map.ts" 2>/dev/null; then
  node=/opt/homebrew/bin/node; [ -x "$node" ] || node=node
  amend=; ps -o args= -p $PPID 2>/dev/null | grep -q -- '--amend' && amend=--amend
  "$node" "$top/scripts/feature-map.ts" --commit-msg "$1" $amend || exit 1
fi
# END heya feature-map`;
const SECRET_SCAN = '# secret-scan wrapper (trufflehog)';

// The hook text with the block in it: replaced where it already is, else right after the shebang.
export function withBlock(text: string | undefined, block = BLOCK): string {
  if (!text) return `#!/bin/sh\n${block}\n`;
  const begin = text.indexOf(block.slice(0, block.indexOf('（'))), endMark = block.slice(block.lastIndexOf('\n') + 1);
  const end = text.indexOf(endMark);
  if (begin >= 0 && end > begin) return text.slice(0, begin) + block + text.slice(end + endMark.length);
  const lines = text.split('\n');
  const at = lines[0]!.startsWith('#!') ? 1 : 0;
  return [...lines.slice(0, at), block, ...lines.slice(at)].join('\n');
}

export function install(root: string): string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (git('config', '--get', '--default', '', 'core.hooksPath')) return '没装：设了 core.hooksPath，钩子不在 .git/hooks 里，请手动把行数检查和功能地图检查接进去（见 scripts/install-hooks.ts 的 BLOCK、MAP_BLOCK）';
  const dir = resolve(root, git('rev-parse', '--git-path', 'hooks'));
  let target = resolve(dir, 'pre-commit');
  if (existsSync(target) && readFileSync(target, 'utf8').includes(SECRET_SCAN)) target = resolve(dir, 'pre-commit.before-secret-scan');
  // Another tool's hook in another language (#!/usr/bin/env python3) is left alone: shell lines would break it.
  const skipped: string[] = [];
  const put = (path: string, block: string): boolean => {
    const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    if (before && before.startsWith('#!') && !/^#!.*[/ ](sh|bash|zsh|dash)(\s|$)/.test(before.split('\n')[0]!)) { skipped.push(path); return false; }
    const after = withBlock(before, block);
    if (after !== before) writeFileSync(path, after);
    chmodSync(path, 0o755);
    return after !== before;
  };
  const lines = put(target, BLOCK), map = put(resolve(dir, 'commit-msg'), MAP_BLOCK);
  const note = skipped.length ? `；没装进不是 shell 写的 ${skipped.join('、')}，请手动接上（见 scripts/install-hooks.ts）` : '';
  return (lines || map ? `已装提交前行数检查和功能地图检查：${dir}` : `提交前行数检查和功能地图检查已是最新：${dir}`) + note;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  try {
    if (existsSync(resolve(root, '.git'))) console.log(install(root));
  } catch (error) {
    console.warn(`没装上提交前行数检查：${(error as Error).message}`);
  }
}
