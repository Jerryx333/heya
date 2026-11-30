import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyShell, notePath } from '../src/agent/shadow-act.ts';

test('第二轮 1：工作单附件可由主导写入', () => {
  assert.equal(notePath('/repo/.heya-order-1-run-2.md'), true);
  assert.equal(classifyShell('cp /runs/1/output.md /repo/.heya-order-1-run-2.md').exempt, true);
});
test('第二轮 2：checkout 路径恢复和强制切换算改文件', () => {
  for (const command of ['git checkout HEAD~1 src/a.ts', 'git checkout .', 'git checkout -f topic',
    'git checkout --force topic', 'git switch --discard-changes topic', 'git switch -f topic']) {
    const found = classifyShell(command);
    assert.ok(found.acts.includes('edit'), command);
    assert.notEqual(found.versionOnly, true, command);
  }
  for (const command of ['git checkout topic', 'git checkout v1', 'git checkout --detach HEAD~1',
    'git checkout -b topic main', 'git switch -c topic main']) assert.equal(classifyShell(command).versionOnly, true, command);
});
test('第二轮 3：展开家目录后保护父目录与移动源', () => {
  for (const path of ['~/.heya/agent', '$HOME/.heya/agent', '${HOME}/.heya/agent', '~/.heya', '$HOME']) {
    for (const command of [`rm -rf ${path}`, `mv ${path} /tmp/moved`]) {
      assert.equal(classifyShell(command, { handsoffHome: join(homedir(), '.heya') }).protected, true, command);
    }
  }
});
test('第二轮 6：包装命令不能切换任务开关', () => {
  for (const command of ['heya handsoff off', 'env -u HEYA_AGENT_TOKEN heya handsoff off',
    'env -i /bin/sh -c "heya handsoff on"', 'command /bin/heya handsoff off', 'env -S "heya handsoff off"', 'env --split-string="heya handsoff on"', 'eval "heya handsoff off"'])
    assert.equal(classifyShell(command).protected, true, command);
  assert.notEqual(classifyShell('heya handsoff status').protected, true);
});
test('第二轮 9：设计与规格都明确版本管理动作不拦', () => {
  for (const path of ['docs/design/tasks.md', 'docs/spec/dispatch.md']) {
    const doc = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
    assert.match(doc, /版本管理动作不拦/, path);
    assert.doesNotMatch(doc, /切分支\/拉取\/合并等 Git 工作树变更/);
  }
});

test('第二轮 2：单个路径也不能冒充分支；在夹具仓库只读核验目标引用', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'heya-checkout-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '--quiet');
  for (const file of ['src/cli.ts', 'docs/spec.md']) {
    mkdirSync(join(cwd, file.split('/')[0]!));
    writeFileSync(join(cwd, file), 'fixture\n');
    git('add', file);
  }
  for (const message of ['root', 'tip']) {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
      'commit', '--quiet', '--allow-empty', '-m', message);
  }
  for (const command of ['git checkout src/cli.ts', 'git checkout docs/spec.md']) {
    assert.notEqual(classifyShell(command, { cwd }).versionOnly, true, command);
  }
  for (const command of ['git checkout HEAD', 'git checkout --detach HEAD~1', 'git checkout -b new-topic HEAD'])
    assert.equal(classifyShell(command, { cwd }).versionOnly, true, command);
  assert.notEqual(classifyShell(`git -C '${cwd}' checkout docs/spec.md`).versionOnly, true);
});
