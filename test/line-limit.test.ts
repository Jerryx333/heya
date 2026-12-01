import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { check, countLines, isCode, lowered, raised, LIMIT } from '../scripts/line-limit.ts';
import { install, withBlock } from '../scripts/install-hooks.ts';

const script = join(import.meta.dirname, '..', 'scripts', 'line-limit.ts');
const lines = (n: number) => 'x\n'.repeat(n);

test('line limit: what counts as business code, and how lines are counted', () => {
  assert.ok(isCode('src/agent/router.ts'));
  assert.ok(isCode('scripts/replay-record.ts'));
  assert.ok(isCode('apps/desktop/ui_tasks.go'));
  assert.ok(isCode('apps/ios/App/Views/TasksView.swift'));
  assert.ok(!isCode('test/agent-tasks.test.ts'));
  assert.ok(!isCode('apps/desktop/ui_tasks_test.go'));
  assert.ok(!isCode('apps/desktop/locales/catalog_gen.go'), 'generated code is not held to the limit');
  assert.ok(!isCode('apps/ios/Tests/ChatModelTests.swift'));
  assert.ok(!isCode('docs/design.md'));
  assert.equal(countLines(''), 0);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(countLines('a\nb'), 2);
});

test('line limit: a new file over the limit fails, a baseline file may shrink but not grow', () => {
  const baseline = { 'src/big.ts': 1200 };
  assert.deepEqual(check({ 'src/small.ts': LIMIT, 'src/big.ts': 1200 }, baseline), []);
  assert.deepEqual(check({ 'src/big.ts': 1100 }, baseline), []);
  assert.match(check({ 'src/new.ts': LIMIT + 1 }, baseline).join('\n'), /src\/new\.ts：801 行，超过 800 行上限。把它拆成几个文件/);
  assert.match(check({ 'src/big.ts': 1201 }, baseline).join('\n'), /比基线 1200 行还长/);
  // Lowering locks a shrink in and drops what is back under the limit; it never raises.
  assert.deepEqual(lowered({ 'src/big.ts': 1100, 'src/fixed.ts': 700 }, { 'src/big.ts': 1200, 'src/fixed.ts': 900, 'src/gone.ts': 999 }), { 'src/big.ts': 1100 });
  assert.deepEqual(lowered({ 'src/big.ts': 1300 }, baseline), { 'src/big.ts': 1200 });
  // The baseline may only go down against the last commit.
  assert.deepEqual(raised({ 'src/big.ts': 1100 }, baseline), []);
  assert.deepEqual(raised({}, baseline), []);
  assert.match(raised({ 'src/big.ts': 1204 }, baseline).join('\n'), /src\/big\.ts 从 1200 调高到 1204。基线只许调低/);
  assert.match(raised({ 'src/big.ts': 1200, 'src/new.ts': 900 }, baseline).join('\n'), /新增了 src\/new\.ts（900）。基线不收新文件/);
});

test('line limit: the command fails on a new oversized file and passes the checkout as it is', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-lines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'scripts', 'line-baseline.json'), JSON.stringify({ 'src/old.ts': 900 }));
  writeFileSync(join(root, 'src', 'old.ts'), lines(900));
  writeFileSync(join(root, 'test', 'huge.test.ts'), lines(5000));
  const run = () => spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' });
  assert.equal(run().status, 0, run().stderr);
  writeFileSync(join(root, 'src', 'new.ts'), lines(LIMIT + 1));
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /src\/new\.ts：801 行/);
  writeFileSync(join(root, 'src', 'new.ts'), lines(10));
  writeFileSync(join(root, 'src', 'old.ts'), lines(901));
  assert.match(run().stderr, /src\/old\.ts：901 行，比基线 900 行还长/);
  // This checkout itself is within its baseline.
  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 0);
});

// A throwaway repo with one committed baseline file over the limit.
function repo(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'heya-lines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'scripts'));
  const baselinePath = join(root, 'scripts', 'line-baseline.json');
  const setBaseline = (b: Record<string, number>) => writeFileSync(baselinePath, JSON.stringify(b, null, 2) + '\n');
  setBaseline({ 'src/old.ts': 900 });
  writeFileSync(join(root, 'src', 'old.ts'), lines(900));
  git('add', '-A');
  git('commit', '-qm', 'base');
  const run = (...args: string[]) => spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8' });
  const baselineNow = () => JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, number>;
  return { root, git, run, setBaseline, baselineNow };
}

test('line limit: --update only lowers; raising or adding fails and writes nothing', t => {
  const { root, run, setBaseline, baselineNow } = repo(t);
  // A baseline file grew: --update will not raise it.
  writeFileSync(join(root, 'src', 'old.ts'), lines(950));
  let r = run('--update');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /src\/old\.ts：950 行，比基线 900 行还长/);
  assert.match(r.stderr, /没有改基线：--update 只会调低/);
  assert.deepEqual(baselineNow(), { 'src/old.ts': 900 });
  // A new file over the limit: --update will not add it.
  writeFileSync(join(root, 'src', 'old.ts'), lines(900));
  writeFileSync(join(root, 'src', 'new.ts'), lines(LIMIT + 5));
  r = run('--update');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /src\/new\.ts：805 行，超过 800 行上限/);
  assert.deepEqual(baselineNow(), { 'src/old.ts': 900 });
  // Raising or adding by hand is caught against the last commit, by --update and the plain check.
  writeFileSync(join(root, 'src', 'new.ts'), lines(10));
  setBaseline({ 'src/old.ts': 910 });
  for (const args of [['--update'], []]) assert.match(run(...args).stderr, /src\/old\.ts 从 900 调高到 910/);
  setBaseline({ 'src/old.ts': 900, 'src/new.ts': 805 });
  assert.match(run('--update').stderr, /新增了 src\/new\.ts（805）/);
  assert.deepEqual(baselineNow(), { 'src/old.ts': 900, 'src/new.ts': 805 });
  // Only lowering succeeds, and drops what is back under the limit.
  setBaseline({ 'src/old.ts': 900 });
  writeFileSync(join(root, 'src', 'old.ts'), lines(850));
  r = run('--update');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(baselineNow(), { 'src/old.ts': 850 });
  writeFileSync(join(root, 'src', 'old.ts'), lines(700));
  assert.equal(run('--update').status, 0);
  assert.deepEqual(baselineNow(), {});
});

test('line limit: --staged checks only what the commit touches, as staged', t => {
  const { root, git, run, setBaseline } = repo(t);
  assert.equal(run('--staged').status, 0);
  // An untouched oversized file elsewhere does not block this commit.
  writeFileSync(join(root, 'src', 'loose.ts'), lines(LIMIT + 1));
  writeFileSync(join(root, 'src', 'a.ts'), lines(10));
  git('add', 'src/a.ts');
  assert.equal(run('--staged').status, 0);
  // What is staged counts, not the working copy.
  writeFileSync(join(root, 'src', 'a.ts'), lines(LIMIT + 1));
  git('add', 'src/a.ts');
  writeFileSync(join(root, 'src', 'a.ts'), lines(10));
  const r = run('--staged');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /src\/a\.ts：801 行，超过 800 行上限。把它拆成几个文件/);
  assert.match(r.stderr, /提交被挡下/);
  git('add', 'src/a.ts');
  // A baseline file that grew, and a staged baseline raised against HEAD.
  writeFileSync(join(root, 'src', 'old.ts'), lines(901));
  git('add', 'src/old.ts');
  assert.match(run('--staged').stderr, /src\/old\.ts：901 行，比基线 900 行还长/);
  setBaseline({ 'src/old.ts': 901 });
  git('add', 'scripts/line-baseline.json');
  assert.match(run('--staged').stderr, /src\/old\.ts 从 900 调高到 901/);
});

test('line limit: the pre-commit hook blocks an oversized commit and lets a normal one through', t => {
  const { root, git, setBaseline } = repo(t);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'line-limit.ts'), readFileSync(script));
  // Another tool's hook stays and still runs after ours.
  const hook = join(root, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho other-hook >> "$(git rev-parse --git-dir)/ran"\nexit 0\n');
  assert.match(install(root), /已装/);
  assert.match(install(root), /已是最新/);
  assert.equal(readFileSync(hook, 'utf8').split('BEGIN heya line-limit').length, 2);
  assert.ok(statSync(hook).mode & 0o100);
  setBaseline({ 'src/old.ts': 900 });
  writeFileSync(join(root, 'src', 'ok.ts'), lines(20));
  git('add', '-A');
  assert.equal(git('commit', '-qm', 'ok').status, 0);
  assert.match(readFileSync(join(root, '.git', 'ran'), 'utf8'), /other-hook/);
  writeFileSync(join(root, 'src', 'big.ts'), lines(LIMIT + 1));
  git('add', '-A');
  const blocked = git('commit', '-qm', 'big');
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /src\/big\.ts：801 行，超过 800 行上限/);
  assert.equal(git('log', '--format=%s', '-1').stdout.trim(), 'ok');
});

test('line limit: the hook block goes after the shebang, or into a fresh hook', () => {
  assert.match(withBlock(undefined), /^#!\/bin\/sh\n# BEGIN heya line-limit/);
  const other = '#!/bin/sh\nrun-other\nexit 0\n';
  const once = withBlock(other);
  assert.ok(once.indexOf('BEGIN heya line-limit') < once.indexOf('run-other'));
  assert.equal(withBlock(once), once);
});
