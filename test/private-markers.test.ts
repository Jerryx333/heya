import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/private-markers.ts', import.meta.url));

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'heya-markers-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    HEYA_HOME: join(cwd, 'heya-home'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, stdio: 'pipe' });
  git('init', '-q');
  const stage = (file: string, contents: string) => {
    writeFileSync(join(cwd, file), contents);
    git('add', '--', file);
  };
  const check = (overrides: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync(process.execPath, [script, '--staged'], {
      cwd, env: { ...env, ...overrides }, encoding: 'utf8',
    });
    assert.ifError(result.error);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  return { cwd, git, stage, check };
}

const passed = { status: 0, stdout: '', stderr: '' };
const empty = { ...passed, stderr: 'Private marker list is empty. Configure HEYA_PRIVATE_MARKERS or the private marker file to enable the staged check.\n' };

test('blocks staged matches from both sources and shows locations without printing added lines', t => {
  const { cwd, stage, check } = fixture(t);
  const list = join(cwd, 'markers');
  writeFileSync(list, 'example-file\nexample-local\n');
  stage('Example-File.txt', 'first line\nEXAMPLE-ENV with unrelated example text\nexample-local\n');
  assert.deepEqual(check({ HEYA_PRIVATE_MARKERS_FILE: list, HEYA_PRIVATE_MARKERS: ' , example-env , example-other' }), {
    status: 1,
    stdout: '',
    stderr: 'Private marker in Example-File.txt (filename)\nPrivate marker in Example-File.txt:2\nPrivate marker in Example-File.txt:3\n',
  });
});

test('warns once for an empty list and passes silently when no staged line matches', t => {
  const { cwd, stage, check } = fixture(t);
  stage('sample.txt', 'example text\n');
  stage('second.txt', 'another line\n');
  writeFileSync(join(cwd, 'sample.txt'), 'example-unstaged\n');
  assert.deepEqual(check(), empty);
  assert.deepEqual(check({ HEYA_PRIVATE_MARKERS: 'example-unstaged' }), passed);
});

test('uses the default file and ignores comments and blank lines', t => {
  const { cwd, stage, check } = fixture(t);
  mkdirSync(join(cwd, '.config', 'heya'), { recursive: true });
  const list = join(cwd, '.config', 'heya', 'private-markers');
  writeFileSync(list, '  # example-comment\r\n\r\n   \r\n example-local \r\n');
  stage('sample.txt', '# example-comment\n');
  assert.deepEqual(check(), passed);
  stage('sample.txt', '# example-comment\nexample-local\n');
  assert.equal(check().stderr, 'Private marker in sample.txt:2\n');
  writeFileSync(list, '# example-local\n\n');
  assert.deepEqual(check(), empty);
});

test('skips removed and unchanged lines and uses the new hunk line numbers', t => {
  const { git, stage, check } = fixture(t);
  stage('sample.txt', 'example-removed\nexample-unchanged\nkeep\nkeep\nkeep\nkeep\nold\n');
  stage('removed.txt', 'example-removed\n');
  git('-c', 'user.name=Example', '-c', 'user.email=example@example.com', 'commit', '-qm', 'Initial files');
  git('rm', 'removed.txt');
  stage('sample.txt', 'example-unchanged\nkeep\nkeep\nkeep\nkeep\nnew\n');
  const env = { HEYA_PRIVATE_MARKERS: 'example-removed,example-unchanged,example-added' };
  assert.deepEqual(check(env), passed);
  stage('sample.txt', 'example-unchanged\nkeep\nkeep\nkeep\nkeep\nexample-added\n');
  assert.equal(check(env).stderr, 'Private marker in sample.txt:6\n');
});

test('checks a rename destination without treating its unchanged lines as additions', t => {
  const { git, stage, check } = fixture(t);
  stage('old.txt', 'example-unchanged\n');
  git('-c', 'user.name=Example', '-c', 'user.email=example@example.com', 'commit', '-qm', 'Initial file');
  git('mv', 'old.txt', 'example-renamed.txt');
  assert.deepEqual(check({ HEYA_PRIVATE_MARKERS: 'example-renamed,example-unchanged' }), {
    status: 1,
    stdout: '',
    stderr: 'Private marker in example-renamed.txt (filename)\n',
  });
});

test('checks both directions of a type change and keeps subsequent patch paths aligned', { skip: process.platform === 'win32' }, t => {
  const { cwd, git, stage, check } = fixture(t);
  stage('a.txt', 'example-removed\n');
  symlinkSync('example-removed', join(cwd, 'b.txt'));
  git('add', '--', 'b.txt');
  git('-c', 'user.name=Example', '-c', 'user.email=example@example.com', 'commit', '-qm', 'Initial files');
  rmSync(join(cwd, 'a.txt'));
  symlinkSync('example-added', join(cwd, 'a.txt'));
  git('add', '--', 'a.txt');
  rmSync(join(cwd, 'b.txt'));
  stage('b.txt', 'first line\nexample-added\n');
  stage('z.txt', 'example-added\n');
  assert.deepEqual(check({ HEYA_PRIVATE_MARKERS: 'example-added,example-removed' }), {
    status: 1,
    stdout: '',
    stderr: 'Private marker in a.txt:1\nPrivate marker in b.txt:2\nPrivate marker in z.txt:1\n',
  });
});
