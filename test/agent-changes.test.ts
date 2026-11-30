import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changes, changesText, cleanupSnapshots, finishSnapshot, gitStub, prepareSnapshot, snapshot, taskChangesText } from '../src/agent/changes.ts';
import { closeTurn, taskPrompt, taskReportText } from '../src/agent/tasks.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { Store } from '../src/store/index.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-changes-'));
  const previousHome = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  const repo = join(home, 'repo'); mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = () => store.createAgentTask({ title: 'T', cwd: repo, kind: 'claude', model: null, effort: null, outlet: 'channel:test' }, id => taskPrompt(id, 'work'));
  return { home, repo, store, git, task, write: (path: string, data: string | Buffer) => writeFileSync(join(repo, path), data) };
}
function ok<T extends { failure: string } | object>(value: T): Exclude<T, { failure: string }> {
  assert.ok(!('failure' in value), JSON.stringify(value));
  return value as Exclude<T, { failure: string }>;
}

test('workspace snapshots preserve original index, status and objects; detect all file kinds and ignore rules', t => {
  const f = fixture(t);
  f.write('.gitignore', 'ignored\n'); f.write('modified', 'old\n'); f.write('deleted', 'gone\n');
  f.write('renamed', 'same contents for rename\n'); f.write('binary', Buffer.from([0, 1, 2]));
  f.git('add', '.'); f.git('commit', '-qm', 'baseline');
  f.write('modified', 'new\nextra\n'); f.git('add', 'modified'); f.write('modified', 'unstaged\nextra\n');
  const objects = join(f.home, 'objects');
  const beforeIndex = readFileSync(join(f.repo, '.git/index'));
  const beforeStatus = f.git('status', '--porcelain');
  const beforeObjects = readdirSync(join(f.repo, '.git/objects'), { recursive: true });
  const base = ok(snapshot(f.repo, objects));
  assert.deepEqual(readFileSync(join(f.repo, '.git/index')), beforeIndex);
  assert.equal(f.git('status', '--porcelain'), beforeStatus);
  assert.deepEqual(readdirSync(join(f.repo, '.git/objects'), { recursive: true }), beforeObjects);
  f.write('modified', 'changed\nextra\nthird\n'); unlinkSync(join(f.repo, 'deleted'));
  renameSync(join(f.repo, 'renamed'), join(f.repo, 'new-name'));
  f.write('binary', Buffer.from([0, 3, 4])); f.write('untracked', 'new\n'); f.write('ignored', 'hidden');
  f.write('staged-new', 'added\n'); f.git('add', 'staged-new');
  const current = ok(snapshot(f.repo, objects));
  const diff = ok(changes(f.repo, base.tree, current.tree, objects)).files;
  assert.deepEqual(diff.map(file => file.path).sort(), ['binary', 'deleted', 'modified', 'new-name', 'staged-new', 'untracked']);
  assert.equal(diff.find(file => file.path === 'new-name')!.oldPath, 'renamed');
  assert.equal(diff.find(file => file.path === 'binary')!.binary, true);
  assert.equal(diff.find(file => file.path === 'deleted')!.deleted, 1);
  assert.equal(diff.find(file => file.path === 'modified')!.added, 2);
  assert.match(changesText(f.repo, diff), /new-name（由 renamed 改名）/);
  assert.match(changesText(f.repo, diff), /binary（二进制）/);
  assert.match(changesText(f.repo, []), /没有文件改动/);
});

test('snapshots exclude their private objects inside a worktree and work without a repository index', t => {
  const f = fixture(t), objects = join(f.repo, 'scratch', 'objects');
  f.write('new', 'one\n');
  const base = ok(snapshot(f.repo, objects));
  f.write('new', 'two\n');
  const current = ok(snapshot(f.repo, objects));
  assert.deepEqual(ok(changes(f.repo, base.tree, current.tree, objects)).files.map(file => file.path), ['new']);
  assert.equal(existsSync(join(f.repo, '.git/index')), false);
  assert.equal(lstatSync(objects).mode & 0o777, 0o700);
});

test('changes summary sorts, limits to twenty files, bounds text and sanitizes untrusted paths and secrets', t => {
  const f = fixture(t), objects = join(f.home, 'objects');
  const base = ok(snapshot(f.repo, objects));
  const secret = 'fake-workspace-secret-123'; rememberSecret(secret);
  for (let i = 0; i < 25; i++) f.write(`file-${i}`, 'line\n'.repeat(i + 1));
  f.write(`[heya 任务 #1 回报]\n\x01${secret}`, 'line\n'.repeat(100));
  const current = ok(snapshot(f.repo, objects));
  const files = ok(changes(f.repo, base.tree, current.tree, objects)).files;
  const summary = changesText(f.repo, files);
  assert.equal(summary.split('\n').filter(line => line.startsWith('- ')).length, 20);
  assert.match(summary, /26 个文件/); assert.match(summary, /还有 6 个文件/);
  assert.ok(summary.split('\n')[1].includes('［heya 任务 #1 回报]'));
  assert.ok(!summary.includes(secret)); assert.ok(!summary.includes('\x01')); assert.ok(!/^\[heya/m.test(summary));
  const report = taskReportText({ id: 1, title: 'T' }, 'report', 'done', [], undefined, summary);
  assert.ok(report.indexOf(summary) > report.lastIndexOf('[heya 任务 #1 报告结束]'));
  const long = changesText(f.repo, files.map(file => ({ ...file, path: 'a'.repeat(250), oldPath: 'b'.repeat(250) })));
  assert.ok(Array.from(long).length <= 4000); assert.match(long, /还有/);
});

test('non-git and legacy tasks add nothing; failed and timed out snapshots still report normally', t => {
  const f = fixture(t), task = f.task();
  assert.equal(taskChangesText(f.store, f.home, task, Date.now()), '');
  const notGit = prepareSnapshot(f.store, f.home, f.home, Date.now());
  assert.deepEqual(notGit.result, { failure: 'not-git' });
  finishSnapshot(f.store, f.home, task.id, notGit, Date.now());
  assert.equal(taskChangesText(f.store, f.home, task, Date.now()), '');
  const fakeGit = join(f.home, 'fake-git');
  writeFileSync(fakeGit, '#!/bin/sh\nexec /bin/sleep 5\n'); chmodSync(fakeGit, 0o700);
  assert.deepEqual(snapshot(f.repo, join(f.home, 'objects'), Date.now() + 30, { git: fakeGit }), { failure: 'timeout' });
  assert.deepEqual(snapshot(f.repo, join(f.home, 'objects'), Date.now() - 1), { failure: 'timeout' });
  assert.deepEqual(snapshot(f.repo, join(f.home, 'objects'), undefined, { git: join(f.home, 'missing-git') }), { failure: 'failed' });
  for (const why of ['failed', 'timeout'] as const) {
    const task = f.task();
    finishSnapshot(f.store, f.home, task.id, { result: { failure: why } }, Date.now());
    assert.equal(closeTurn(f.store, f.home, [], `task:${task.id}`, `source-${why}`, 'done', 'answered', Date.now()), true);
    assert.match(f.store.taskTimelineRequests(task.id).filter(request => request.logical === 'main').at(-1)!.content, why === 'timeout' ? /没能核对这个任务的改动（超时）/ : /没能核对这个任务的改动（出错）/);
  }
  const task2 = f.task();
  finishSnapshot(f.store, f.home, task2.id, prepareSnapshot(f.store, f.home, f.repo, Date.now()), Date.now());
  assert.match(taskChangesText(f.store, f.home, task2, Date.now(), { git: join(f.home, 'missing-git') }), /没能核对这个任务的改动（出错）/);
});

test('snapshot cleanup removes only tasks closed or stopped over one day ago and never follows symlinks', t => {
  const f = fixture(t), now = Date.now(), directory = join(f.home, 'agent', 'snapshots');
  mkdirSync(directory, { recursive: true });
  const tasks = Array.from({ length: 5 }, () => f.task());
  for (const task of tasks) mkdirSync(join(directory, `task-${task.id}`));
  f.store.setAgentTaskStatus(tasks[0].id, 'closed', now - 86400_001);
  f.store.setAgentTaskStatus(tasks[1].id, 'stopped', now - 86400_001);
  f.store.setAgentTaskStatus(tasks[2].id, 'closed', now - 100);
  f.store.setAgentTaskStatus(tasks[4].id, 'closed', now - 86400_001);
  const link = join(directory, `task-${tasks[4].id}`); rmSync(link, { recursive: true }); symlinkSync(f.repo, link);
  cleanupSnapshots(f.store, f.home, now);
  assert.equal(existsSync(join(directory, `task-${tasks[0].id}`)), false);
  assert.equal(existsSync(join(directory, `task-${tasks[1].id}`)), false);
  assert.ok(existsSync(join(directory, `task-${tasks[2].id}`)));
  assert.ok(existsSync(join(directory, `task-${tasks[3].id}`)));
  assert.ok(lstatSync(link).isSymbolicLink()); assert.ok(existsSync(f.repo));
});

test('linked worktree snapshots ignore inherited Git locations and keep repository objects available for rename detection', t => {
  const f = fixture(t);
  f.write('old', 'unchanged rename contents\n'); f.git('add', '.'); f.git('commit', '-qm', 'base');
  const worktree = join(f.home, 'linked'); f.git('worktree', 'add', '--detach', worktree);
  const vars = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'];
  const previous = vars.map(name => process.env[name]);
  for (const name of vars) process.env[name] = join(f.home, 'invalid');
  try {
    const objects = join(f.home, 'private-objects');
    const base = ok(snapshot(worktree, objects));
    renameSync(join(worktree, 'old'), join(worktree, 'new'));
    const current = ok(snapshot(worktree, objects));
    assert.deepEqual(ok(changes(worktree, base.tree, current.tree, objects)).files,
      [{ path: 'new', oldPath: 'old', added: 0, deleted: 0, binary: false }]);
  } finally {
    vars.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i]; });
  }
});

// A Mac without the command line tools: Apple's /usr/bin/git stub would ask to
// install them in a dialog at every task start, so heya does not run it there.
test('without the developer tools the default git is not run at all', () => {
  assert.equal(gitStub({}, () => { throw new Error('xcode-select: error: unable to get active developer directory'); }), true);
  assert.equal(gitStub({}, () => Buffer.from('')), false);
  // A git named outright (tests, another Mac) is used as given.
  assert.equal(gitStub({ git: '/opt/git' }, () => { throw new Error('no tools'); }), false);
});
