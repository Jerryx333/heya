import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../bin/repo-sync', import.meta.url));
const clean = '同步检查：repo 和远端一致。\n';
const newFiles = (n: number) => `同步检查：repo 这台有 ${n} 个新文件还没加进 git（开工前就有的，不是你建的）。\n`;

function fixture(t: TestContext) {
  // Real path: git reports /private/var/…, and check only asks peers about repositories under $HOME.
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-repo-sync-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const remote = join(home, 'remote.git'), repo = join(home, 'repo'), writer = join(home, 'writer');
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, HEYA_HOME: join(home, '.heya'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  function run(command: string, args: string[], extra: Record<string, string> = {}) {
    const result = spawnSync(command, args, { cwd: home, env: { ...env, ...extra }, encoding: 'utf8', timeout: 15_000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout;
  }
  const git = (dir: string, ...args: string[]) => run('git', ['-C', dir, ...args]);
  const sync = (...args: string[]) => run('/bin/bash', [script, ...args]);
  git(home, 'init', '--bare', '--quiet', '--initial-branch=main', remote);
  git(home, 'init', '--quiet', '--initial-branch=main', writer);
  writeFileSync(join(writer, 'tracked.txt'), 'initial\n');
  writeFileSync(join(writer, '.gitignore'), 'ignored/\n*.log\n');
  git(writer, 'add', '.');
  git(writer, 'commit', '--quiet', '-m', 'initial');
  git(writer, 'remote', 'add', 'origin', remote);
  git(writer, 'push', '--quiet', '-u', 'origin', 'main');
  git(home, 'clone', '--quiet', remote, repo);
  function advanceRemote(path = 'remote.txt') {
    writeFileSync(join(writer, path), 'from remote\n');
    git(writer, 'add', path);
    git(writer, 'commit', '--quiet', '-m', 'remote change');
    git(writer, 'push', '--quiet');
    return git(writer, 'rev-parse', 'HEAD');
  }
  function peer(state: string, exitCode = 0, impl = script) {
    const ssh = join(home, 'fake-ssh');
    writeFileSync(ssh, '#!/bin/bash\nprintf "%s\\n" "$TEST_PEER_STATE"\nexit "$TEST_PEER_EXIT"\n', { mode: 0o700 });
    // Source the actual functions; only replace SSH transport, never contact a machine.
    return run('/bin/bash', ['-c', `
source "$1"
limited() {
  shift
  if [ "$1" = /usr/bin/ssh ]; then shift; "$TEST_SSH" "$@"; else "$@"; fi
}
check "$2" --peer peer-mac
`, 'repo-sync-test', impl, repo], { TEST_SSH: ssh, TEST_PEER_STATE: state, TEST_PEER_EXIT: String(exitCode) });
  }
  return { home, repo, remote, git, sync, advanceRemote, peer };
}

test('check reports a clean repository', t => {
  const f = fixture(t);
  assert.equal(f.sync('check', f.repo), clean);
});

test('check counts individual untracked files, including nested and unusual names', t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, 'new directory'));
  for (const path of ['new directory/one', 'new directory/two', 'line\nbreak.txt']) writeFileSync(join(f.repo, path), 'new\n');
  assert.equal(f.sync('check', f.repo), newFiles(3));
  assert.equal(f.sync('peer-state', 'repo'), '0 3 0\n');
});

test('ignored files do not count as untracked', t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, 'ignored'));
  writeFileSync(join(f.repo, 'ignored/local.txt'), 'ignored\n');
  writeFileSync(join(f.repo, 'local.log'), 'ignored\n');
  assert.equal(f.sync('check', f.repo), clean);
  assert.equal(f.sync('peer-state', 'repo'), '0 0 0\n');
});

test('tracked changes keep the existing warning', t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, 'tracked.txt'), 'modified\n');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 这台有 1 个文件改了没提交（开工前就有的，不是你改的）。\n');
});

test('unpushed commits keep the existing warning', t => {
  const f = fixture(t);
  f.git(f.repo, 'commit', '--quiet', '--allow-empty', '-m', 'local');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 这台有 1 个提交还没推。\n');
});

test('check still fast-forwards when only untracked files exist', t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, 'local.txt'), 'keep me\n');
  const head = f.advanceRemote();
  assert.equal(f.sync('check', f.repo), '同步检查：repo 比远端旧 1 个提交，已自动拉到最新。\n' + newFiles(1));
  assert.equal(f.git(f.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(readFileSync(join(f.repo, 'local.txt'), 'utf8'), 'keep me\n');
});

test('fast-forward collisions keep the existing failure warning and local file', t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, 'local.txt'), 'keep me\n');
  const before = f.git(f.repo, 'rev-parse', 'HEAD');
  f.advanceRemote('local.txt');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 比远端旧 1 个提交，自动拉失败（多半是没跟踪或被忽略的文件挡住了），先别动手，告诉老板。\n' + newFiles(1));
  assert.equal(f.git(f.repo, 'rev-parse', 'HEAD'), before);
  assert.equal(readFileSync(join(f.repo, 'local.txt'), 'utf8'), 'keep me\n');
});

test('pull-all still fast-forwards with untracked files and keeps its log', t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, 'local.txt'), 'keep me\n');
  assert.equal(f.sync('pull-all', f.repo), '');
  const log = join(f.home, 'Library/Logs/repo-sync.log');
  assert.equal(readFileSync(log, 'utf8'), '');
  const head = f.advanceRemote();
  assert.equal(f.sync('pull-all', f.repo), '');
  assert.equal(f.git(f.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(readFileSync(join(f.repo, 'local.txt'), 'utf8'), 'keep me\n');
  assert.equal(readFileSync(log, 'utf8').replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} /, ''), `拉到最新 ${f.repo}（1 个提交）\n`);
});

test('peer-state emits separate ahead, untracked and changed counts', t => {
  const f = fixture(t);
  f.git(f.repo, 'commit', '--quiet', '--allow-empty', '-m', 'local');
  writeFileSync(join(f.repo, 'tracked.txt'), 'modified\n');
  writeFileSync(join(f.repo, 'new.txt'), 'new\n');
  writeFileSync(join(f.repo, 'ignored.log'), 'ignored\n');
  assert.equal(f.sync('peer-state', 'repo'), '1 1 1\n');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 这台有 1 个提交还没推。\n同步检查：repo 这台有 1 个文件改了没提交（开工前就有的，不是你改的）。\n' + newFiles(1));
});

test('check parses old two-field peer output', t => {
  const f = fixture(t);
  assert.equal(f.peer('2 3'), clean + '同步检查：peer-mac 上那份 repo 有 2 个提交没推到远端：两边可能对不上，先告诉老板。\n同步检查：peer-mac 上那份 repo 有 3 个文件改了没提交。\n');
  assert.equal(f.peer('0 0'), clean);
});

test('check parses all three peer fields without conflating file counts', t => {
  const f = fixture(t);
  assert.equal(f.peer('2 4 3'), clean + '同步检查：peer-mac 上那份 repo 有 2 个提交没推到远端：两边可能对不上，先告诉老板。\n同步检查：peer-mac 上那份 repo 有 3 个文件改了没提交。\n同步检查：peer-mac 上那份 repo 有 4 个新文件还没加进 git，先告诉老板。\n');
  assert.equal(f.peer('0 4 0'), clean + '同步检查：peer-mac 上那份 repo 有 4 个新文件还没加进 git，先告诉老板。\n');
  assert.equal(f.peer('0 0 0'), clean);
  assert.equal(f.peer(f.sync('peer-state', 'repo').trim()), clean);
});

test('check preserves peer connection failures and ignores malformed states', t => {
  const f = fixture(t);
  assert.equal(f.peer('', 255), clean + '同步检查：连不上 peer-mac，没查那台的 repo。\n');
  for (const state of ['', 'noise', '0', '0 x 1', '0 1 2 3', '0 0\n0 0']) assert.equal(f.peer(state), clean);
});

test('untracked warnings also appear with detached HEAD or no upstream', t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, 'new.txt'), 'new\n');
  f.git(f.repo, 'checkout', '--quiet', '--detach');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 现在不在分支上（游离状态），没自动拉；提醒老板。\n' + newFiles(1));
  f.git(f.repo, 'checkout', '--quiet', 'main');
  f.git(f.repo, 'branch', '--unset-upstream');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 的 main 分支没有对应的远端分支，没法和 GitHub 对齐。\n' + newFiles(1));
});

test('BUSY and diverged warnings remain alongside untracked warnings', t => {
  const f = fixture(t);
  writeFileSync(join(f.repo, 'new.txt'), 'new\n');
  const lock = join(f.repo, '.git/index.lock');
  writeFileSync(lock, '');
  assert.equal(f.sync('check', f.repo), '同步检查：repo 有没做完的 git 操作（index.lock），先告诉老板再动手。\n' + newFiles(1));
  rmSync(lock);
  f.git(f.repo, 'commit', '--quiet', '--allow-empty', '-m', 'local');
  f.advanceRemote();
  assert.equal(f.sync('check', f.repo), '同步检查：repo 和远端分叉了：这台有 1 个提交没推，远端有 1 个这台没有。没自动拉，先告诉老板再动手。\n' + newFiles(1));
});

test('an older check still reads ahead and changed from the new three-field output', t => {
  const f = fixture(t);
  // Freeze the legacy parser: it took the first and last fields from SSH output.
  const old = join(f.home, 'repo-sync-old');
  writeFileSync(old, `
check() {
  local name=repo peer=peer-mac state
  printf '%s\\n' '同步检查：repo 和远端一致。'
  state=$(limited 40 /usr/bin/ssh "$peer")
  [ -z "$state" ] && return 0
  local pa=\${state%% *} pc=\${state##* }
  case "$pa$pc" in *[!0-9]*) return 0;; esac
  [ "$pa" -gt 0 ] && printf '%s\\n' "同步检查：$peer 上那份 $name 有 $pa 个提交没推到远端：两边可能对不上，先告诉老板。"
  [ "$pc" -gt 0 ] && printf '%s\\n' "同步检查：$peer 上那份 $name 有 $pc 个文件改了没提交。"
  return 0
}
`);
  const sender = join(f.home, 'sender');
  f.git(f.home, 'clone', '--quiet', f.remote, sender);
  for (const name of ['tracked.txt', '.gitignore']) writeFileSync(join(sender, name), 'modified\n');
  for (let i = 0; i < 4; i++) writeFileSync(join(sender, `untracked-${i}`), '');
  assert.equal(f.sync('peer-state', 'sender'), '0 4 2\n');
  assert.match(f.peer(f.sync('peer-state', 'sender').trim(), 0, old), /有 2 个文件改了没提交/);
  assert.equal(f.peer('2 4 3', 0, old), clean + '同步检查：peer-mac 上那份 repo 有 2 个提交没推到远端：两边可能对不上，先告诉老板。\n同步检查：peer-mac 上那份 repo 有 3 个文件改了没提交。\n');
  assert.equal(f.peer('0 4 0', 0, old), clean);
});

test('fetching drops half-received packs over an hour old, also from a linked work tree', async t => {
  const f = fixture(t);
  const pack = join(f.repo, '.git/objects/pack');
  const hoursAgo = new Date(Date.now() - 2 * 3600_000);
  for (const name of ['tmp_pack_stale', 'tmp_pack_fresh']) writeFileSync(join(pack, name), 'partial');
  utimesSync(join(pack, 'tmp_pack_stale'), hoursAgo, hoursAgo);
  assert.equal(f.sync('check', f.repo), clean);
  assert.deepEqual(readdirSync(pack).filter(n => n.startsWith('tmp_pack_')), ['tmp_pack_fresh']);

  const wt = join(f.home, 'wt');
  f.git(f.repo, 'worktree', 'add', '--quiet', '-b', 'side', '--track', wt, 'origin/main');
  utimesSync(join(pack, 'tmp_pack_fresh'), hoursAgo, hoursAgo);
  f.sync('check', wt);
  assert.deepEqual(readdirSync(pack).filter(n => n.startsWith('tmp_pack_')), []);

  // A stalled fetch elsewhere still holding an old one keeps it.
  writeFileSync(join(pack, 'tmp_pack_held'), 'partial');
  utimesSync(join(pack, 'tmp_pack_held'), hoursAgo, hoursAgo);
  const holder = spawn('/bin/bash', ['-c', 'exec 3<"$1"; echo ready; exec sleep 30', 'holder', join(pack, 'tmp_pack_held')]);
  t.after(() => holder.kill());
  await once(holder.stdout, 'data');
  f.sync('check', f.repo);
  assert.deepEqual(readdirSync(pack).filter(n => n.startsWith('tmp_pack_')), ['tmp_pack_held']);
});

test('pull-all gives a fetch long enough to catch up; check stays short', t => {
  const f = fixture(t);
  const seen = join(f.home, 'limits');
  // Source the actual functions; only record the limit each fetch is given.
  const run = (call: string) => spawnSync('/bin/bash', ['-c', `
source "$1"
limited() { echo "$1" >>"$SEEN"; shift; "$@"; }
${call}
`, 'repo-sync-test', script], { cwd: f.home, env: { ...process.env, SEEN: seen, HOME: f.home, REPO_SYNC_FETCH_SECONDS: '', REPO_SYNC_PULL_FETCH_SECONDS: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file' }, encoding: 'utf8' });
  f.advanceRemote();
  // Both clones in the fixture (repo and writer) are found.
  assert.equal(run(`pull_all "${f.home}"`).status, 0);
  assert.deepEqual([...new Set(readFileSync(seen, 'utf8').trim().split('\n'))], ['900']);
  assert.equal(f.git(f.repo, 'rev-list', '--count', 'HEAD..origin/main'), '0\n');
  writeFileSync(seen, '');
  assert.equal(run(`check "${f.repo}" >/dev/null`).status, 0);
  assert.equal(readFileSync(seen, 'utf8'), '30\n');
});

test('heya 导出文件不算未跟踪新文件，其他文件仍报告', t => {
  const f = fixture(t);
  mkdirSync(join(f.repo, 'nested'));
  for (const file of ['.heya-order-1-run-1.md', 'nested/.heya-order-2-run-2.md']) writeFileSync(join(f.repo, file), '输出');
  assert.equal(f.sync('check', f.repo), clean);
  assert.equal(f.sync('peer-state', 'repo'), '0 0 0\n');
  writeFileSync(join(f.repo, 'real-change'), '修改');
  assert.equal(f.sync('check', f.repo), newFiles(1));
});
