// Heya's feature maps stay true to the code: scripts/feature-map.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { commitErrors, isMacScreen, mapErrors, MAP_OK } from '../scripts/feature-map.ts';
import { install } from '../scripts/install-hooks.ts';

// The deploy gate turns hooks off with GIT_CONFIG_* (src/deploy/check.ts); these tests make their
// own repos and install hooks there, so that setting must not reach their git.
for (const key of Object.keys(process.env)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(key)) delete process.env[key];

test('the real maps match the code', () => {
  assert.deepEqual(mapErrors(), []);
});

test('a missing path, a renamed function or an unmapped screen is an error', t => {
  const base = mkdtempSync(join(tmpdir(), 'heya-feature-map-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const put = (path: string, text: string) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text); };
  const maps = [{ app: 'mac', map: 'docs/feature-map.md', source: /\.go$/, screens: isMacScreen }];
  put('mac/ui_tasks.go', 'package main\nfunc taskRow() {}\n');
  put('mac/ui_find.go', 'package main\nfunc openFind() {}\n');
  put('mac/ui_tasks_test.go', 'package main\nfunc TestTaskRow() {}\n');
  put('mac/docs/feature-map.md', '## Tasks\n- 代码：`ui_tasks.go` 的 `taskRow`，按钮「Close」\n- 测试：`TestTaskRow`\n## Find\n- 代码：`ui_find.go` 的 `openFind()`；脚本 `scripts/x.sh`\n');
  put('scripts/x.sh', '');
  assert.deepEqual(mapErrors(base, maps), []);
  put('mac/ui_new.go', 'package main\n');
  put('mac/ui_tasks.go', 'package main\nfunc taskLine() {}\n');
  put('mac/docs/feature-map.md', '## Tasks\n- 代码：`ui_tasks.go` 的 `taskRow`、`ui_task_old.go`\n- 测试：`TestTaskRow`\n## Find\n- 代码：`ui_find.go` 的 `openFind()`\n');
  assert.deepEqual(mapErrors(base, maps), [
    'mac/docs/feature-map.md has no section naming `ui_new.go`; add it where the feature is described',
    'mac/docs/feature-map.md names `taskRow`, but `taskRow` is nowhere in mac',
    'mac/docs/feature-map.md names `ui_task_old.go`, which does not exist (paths are relative to mac or the repo)',
  ]);
  // An all-lowercase name is checked too; a path from the repo root covers the app's file.
  put('mac/docs/feature-map.md', '## Tasks\n- 代码：`ui_tasks.go` 的 `taskline`、`mac/ui_new.go`\n## Find\n- 代码：`ui_find.go` 的 `openFind()`\n');
  assert.deepEqual(mapErrors(base, maps), ['mac/docs/feature-map.md names `taskline`, but `taskline` is nowhere in mac']);
});

test('kit and nested pages count as Mac screens in the map and commit guard', () => {
  for (const file of ['internal/ui/kit/theme.go', 'internal/pages/settings/skills/view.go']) {
    assert.equal(isMacScreen(file), true);
    assert.equal(commitErrors([`apps/desktop/${file}`], 'move view').length, 1);
    const testFile = file.replace(/\.go$/, '_test.go');
    assert.equal(isMacScreen(testFile), false);
    assert.deepEqual(commitErrors([`apps/desktop/${testFile}`], 'update test'), []);
  }
});

test('a small feature folder covers its files, a whole layer does not', t => {
  const base = mkdtempSync(join(tmpdir(), 'heya-feature-map-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const put = (path: string, text: string) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), text); };
  const maps = [{ app: 'ios', map: 'docs/feature-map.md', source: /\.swift$/, screens: (file: string) => /^(App|Features)\/.+\.swift$/.test(file) }];
  for (let i = 0; i < 13; i++) put(`ios/App/Views/V${i}.swift`, `struct V${i} {}\n`);
  put('ios/Features/English/EnglishView.swift', 'struct EnglishView {}\n');
  put('ios/docs/feature-map.md', '## English\n- 代码：`Features/English/`\n## All\n- 代码：`App/Views/`\n');
  const errors = mapErrors(base, maps);
  assert.equal(errors.length, 13);
  assert.ok(errors.every(line => line.includes('has no section naming `App/Views/V')));
});

test('a commit touching a screen but not its map needs a word for it', () => {
  assert.deepEqual(commitErrors(['src/x.ts', 'apps/desktop/ui_tasks_test.go', 'apps/desktop/internal/heyaapi/x.go'], 'x'), []);
  const [mac] = commitErrors(['apps/desktop/ui_tasks.go'], 'mac: move the button');
  assert.match(mac!, /改了 apps\/desktop\/ui_tasks\.go，没改 apps\/desktop\/docs\/feature-map\.md/);
  assert.deepEqual(commitErrors(['apps/desktop/ui_tasks.go', 'apps/desktop/docs/feature-map.md'], 'x'), []);
  assert.deepEqual(commitErrors(['apps/desktop/ui_tasks.go'], `x\n\n${MAP_OK}：只改了颜色`), []);
  // git's own comment lines do not count as saying it.
  assert.equal(commitErrors(['apps/desktop/ui_tasks.go'], `x\n# ${MAP_OK}`).length, 1);
  // Each app on its own: the iOS map does not excuse a Mac screen.
  assert.equal(commitErrors(['apps/desktop/ui_tasks.go', 'apps/ios/App/Views/TasksView.swift', 'apps/ios/docs/feature-map.md'], 'x').length, 1);
  assert.equal(commitErrors(['apps/ios/Features/English/EnglishView.swift'], 'x').length, 1);
  // core.commentChar: its lines are git's, so they do not say it either.
  assert.equal(commitErrors(['apps/desktop/ui_tasks.go'], `x\n; ${MAP_OK}`, undefined, ';').length, 1);
  assert.deepEqual(commitErrors(['apps/desktop/ui_tasks.go'], `x\n# ${MAP_OK}：#号开头也算正文`, undefined, ';'), []);
});

test('the commit-msg hook stops such a commit and lets the others through', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-map-hook-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  git('init', '-q');
  put('scripts/feature-map.ts', readFileSync(join(import.meta.dirname, '..', 'scripts', 'feature-map.ts'), 'utf8'));
  put('apps/desktop/ui_tasks.go', 'package main\n');
  put('apps/desktop/docs/feature-map.md', '# map\n');
  git('add', '-A');
  assert.equal(git('commit', '-qm', 'base').status, 0);
  assert.match(install(root), /已装/);
  put('apps/desktop/ui_tasks.go', 'package main\n// moved\n');
  git('add', '-A');
  const blocked = git('commit', '-qm', 'mac: move the button');
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /没改 apps\/desktop\/docs\/feature-map\.md/);
  assert.equal(git('log', '--format=%s', '-1').stdout.trim(), 'base');
  assert.equal(git('commit', '-qm', `mac: move the button\n\n${MAP_OK}：只改了注释`).status, 0);
  put('apps/desktop/ui_tasks.go', 'package main\n// moved twice\n');
  put('apps/desktop/docs/feature-map.md', '# map, moved\n');
  git('add', '-A');
  assert.equal(git('commit', '-qm', 'mac: move it again, map too').status, 0);
  // An amend is the commit as it will stand: HEAD changed the map, so a fix on top of it goes through ...
  put('apps/desktop/ui_tasks.go', 'package main\n// moved twice, fixed\n');
  git('add', '-A');
  assert.equal(git('commit', '-q', '--amend', '--no-edit').status, 0);
  // ... and a rename out of the screens counts at its old end.
  assert.equal(git('mv', 'apps/desktop/ui_tasks.go', 'apps/desktop/view.go').status, 0);
  assert.notEqual(git('commit', '-qm', 'rename').status, 0);
});

test('a hook in another language is left alone', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-map-hook-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q'], { cwd: root });
  const hook = join(root, '.git', 'hooks', 'commit-msg');
  writeFileSync(hook, '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n');
  assert.match(install(root), /没装进不是 shell 写的 .*commit-msg/);
  assert.equal(readFileSync(hook, 'utf8'), '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n');
});
