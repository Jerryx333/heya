import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { diagnose, type ReleaseState } from '../src/deploy/drift.ts';
import { prepareReleaseRepo } from '../src/deploy/hosts.ts';

const hostScript = new URL('../bin/deploy-host', import.meta.url).pathname;
test('主机版本目录只读、可重跑、自愈、清理和迁移回滚', { skip: process.platform !== 'darwin' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-deploy-release-'));
  const releases = join(home, 'releases'), live = join(home, 'code/ai/heya-live'), source = join(home, 'code/ai/heya');
  t.after(() => {
    execFileSync('chflags', ['-RP', 'nouchg', home]);
    execFileSync('chmod', ['-R', 'u+w', home]);
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(source, 'src'), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, HEYA_HOME: join(home, '.heya'), HEYA_RELEASES_ROOT: releases,
    HEYA_LIVE: live, npm_config_offline: 'true', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'config', 'user.name', 'Fixture');
  git(source, 'config', 'user.email', 'fixture@example.invalid');
  git(source, 'remote', 'add', 'origin', source);
  writeFileSync(join(source, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
  writeFileSync(join(source, 'package-lock.json'), '{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}');
  const commit = (value: string) => {
    writeFileSync(join(source, 'src/file.ts'), value);
    git(source, 'add', '.'); git(source, 'commit', '-qm', value);
    return git(source, 'rev-parse', 'HEAD');
  };
  const legacy = commit('legacy');
  git(source, 'worktree', 'add', '-q', '--detach', live, legacy);
  writeFileSync(join(source, 'src/release.ts'), 'export {};');
  const versions = Array.from({ length: 7 }, (_, i) => commit(String(i)));
  const [a, b] = versions as [string, string, ...string[]];
  mkdirSync(join(home, '.heya/deploy-host'), { recursive: true });
  writeFileSync(join(home, '.heya/watchdog.pause'), '9999999999\n');
  writeFileSync(join(home, '.heya/deploy-host/pause-19'), '9999999999\n');
  const fake = join(home, 'bin');
  mkdirSync(fake);
  writeFileSync(join(fake, 'launchctl'), '#!/bin/sh\nprintf "    pid = 12345\\n"\n', { mode: 0o755 });
  env.PATH = fake + ':' + process.env.PATH;
  const run = (...args: string[]) => {
    const result = spawnSync('/bin/sh', [hostScript, '.heya', 'ai.heya.daemon', ...args], { env, cwd: home, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  mkdirSync(join(releases, '.staging.old'), { recursive: true });
  utimesSync(join(releases, '.staging.old'), 1, 1);
  run('stage', '1', a);
  assert.equal(existsSync(join(releases, '.staging.old')), false);
  for (const [i, sha] of versions.entries()) run('stage', String(i + 2), sha);
  writeFileSync(join(home, '.heya/deploy-host/pause-9'), '9999999999\n');
  run('switch', '9', legacy, a);
  run('switch', '9', legacy, a);
  assert.match(readlinkSync(live), new RegExp(a + '$'));
  assert.equal(git(join(releases, 'repo.git'), 'rev-parse', 'refs/legacy/ai.heya.daemon'), legacy);
  assert.equal(statSync(join(live, 'src/file.ts')).mode & 0o222, 0);
  assert.equal(execFileSync('stat', ['-f', '%Sf', join(live, 'src/file.ts')], { encoding: 'utf8' }).trim(), 'uchg');
  for (const [program, args] of [
    ['sh', ['-c', 'echo x > src/file.ts']], ['cp', [join(source, 'src/file.ts'), 'src/file.ts']],
    ['sed', ['-i', '', 's/0/x/', 'src/file.ts']], ['git', ['checkout', '--detach', legacy]], ['git', ['merge', legacy]],
  ] as const) assert.notEqual(spawnSync(program, args, { env, cwd: live }).status, 0);
  writeFileSync(join(home, '.heya/deploy-host/pause-10'), '9999999999\n');
  run('switch', '10', a, b);
  assert.match(readlinkSync(live), new RegExp(b + '$'));
  run('rollback', '19', b, a, '0', '12345');
  assert.match(readlinkSync(live), new RegExp(a + '$'));
  rmSync(live); symlinkSync(join(releases, b), live);
  run('heal', '11', a);
  assert.match(readlinkSync(live), new RegExp(a + '$'));
  const file = join(live, 'src/file.ts');
  execFileSync('chflags', ['nouchg', file]); chmodSync(file, 0o600); writeFileSync(file, 'tampered');
  assert.match(run('heal', '12', a), /problems=.*digest/);
  assert.ok(existsSync(join(releases, '.quarantine')));
  assert.match(run('status', 'release'), /intact=1/);
  const inUse = versions[2]!;
  // lsof failing must not pass as "nothing in use", even after a partial listing that leaves out the
  // in-use release: prune stops and deletes nothing.
  writeFileSync(join(fake, 'lsof'), '#!/bin/sh\nprintf "n/elsewhere/a\\n"\nexit 1\n', { mode: 0o755 });
  const failed = spawnSync('/bin/sh', [hostScript, '.heya', 'ai.heya.daemon', 'prune', '13', b], { env, cwd: home, encoding: 'utf8' });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr + failed.stdout, /无法确认在用版本/);
  assert.equal(versions.filter(sha => existsSync(join(releases, sha))).length, 7);
  // Real listings run to megabytes; the in-use line comes last. Spaced short writes, then a burst: on the
  // direct pipe this makes readFileSync(0, "utf8") overrun its buffer (EFAULT on example-mac-b, #36).
  writeFileSync(join(fake, 'lsof'), '#!/bin/sh\ni=0\nwhile [ $i -lt 100 ]; do printf "n/elsewhere/%0990d\\n" $i; sleep 0.002; i=$((i+1)); done\n'
    + 'head -c 8388608 /dev/zero | tr "\\0" x\nprintf "\\nn%s/src/file.ts\\n" "$HEYA_RELEASES_ROOT/' + inUse + '"\n', { mode: 0o755 });
  run('prune', '14', b);
  assert.ok(existsSync(join(releases, inUse)));
  assert.ok(existsSync(join(releases, a)) && existsSync(join(releases, b)));
  assert.equal(versions.filter(sha => existsSync(join(releases, sha))).length, 6, '链接目标外留 5 个旧版本');
  assert.deepEqual(readdirSync(releases).filter(name => name.startsWith('.trash.')), []);
  writeFileSync(join(home, '.heya/deploy-host/pause-20'), '9999999999\n');
  run('rollback', '20', a, legacy, '0', '12345');
  assert.equal(git(live, 'rev-parse', 'HEAD'), legacy);
  assert.equal(existsSync(join(live, '.git')), true);

  // A worktree Mac (not --migrate'd) stays a worktree on rollback, even with a leftover release dir for the target.
  for (const n of ['21', '22']) writeFileSync(join(home, `.heya/deploy-host/pause-${n}`), '9999999999\n');
  run('checkout', '21', legacy, b, '0');
  assert.ok(existsSync(join(releases, a)));
  run('rollback', '22', b, a, '0', '12345');
  assert.equal(lstatSync(live).isSymbolicLink(), false);
  assert.equal(git(live, 'rev-parse', 'HEAD'), a);

  // A deploy that turned the release link back into the worktree, then failed: its rollback restores the link.
  for (const n of ['23', '24']) writeFileSync(join(home, `.heya/deploy-host/pause-${n}`), '9999999999\n');
  run('switch', '23', a, b);
  assert.match(readlinkSync(live), new RegExp(b + '$'));
  run('switch', '24', b, legacy);
  assert.equal(git(live, 'rev-parse', 'HEAD'), legacy);
  run('rollback', '24', legacy, b, '0', '12345');
  assert.match(readlinkSync(live), new RegExp(b + '$'));
});

test('漂移诊断覆盖版本目录、旧工作树、损坏、后台和首次登记', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40), host = 'mac';
  const state: ReleaseState = { release: a, head: a, legacy: false, intact: true, problems: [] };
  const ledger = { host, target: a, prevCommit: b, status: 'done' };
  assert.deepEqual(diagnose(host, ledger, state, a), []);
  assert.deepEqual(diagnose(host, ledger, { ...state, release: b }, a), [{ kind: 'link', host, found: b, ledger: a }]);
  assert.deepEqual(diagnose(host, ledger, { ...state, release: null, intact: false, problems: ['link-missing'] }, a), [{ kind: 'link', host, found: null, ledger: a }]);
  assert.deepEqual(diagnose(host, ledger, { ...state, intact: false, problems: ['digest'] }, a), [{ kind: 'damaged', host, release: a, problems: ['digest'] }]);
  assert.deepEqual(diagnose(host, ledger, state, b), [{ kind: 'unrecorded-daemon', host, ledger: a, daemon: b }]);
  assert.deepEqual(diagnose(host, undefined, state, b), [{ kind: 'no-ledger', host, baseline: b, adopted: true }]);
  assert.deepEqual(diagnose(host, undefined, state, a), [{ kind: 'no-ledger', host, baseline: a, adopted: false }]);
  assert.deepEqual(diagnose(host, undefined, { ...state, intact: false, problems: ['digest'] }, a),
    [{ kind: 'damaged', host, release: a, problems: ['digest'] }, { kind: 'no-ledger', host, baseline: a, adopted: false }], '坏版本不直接登记成基线');
  assert.deepEqual(diagnose(host, ledger, { ...state, legacy: true, release: null }, a), []);
  assert.deepEqual(diagnose(host, ledger, { ...state, legacy: true, release: null, head: b }, a), [{ kind: 'link', host, found: b, ledger: a }]);
});

test('回滚到旧编排器后仍能按 9 列写主机记录，版本字段在独立表里', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { addDeploy, deploy, ensureDeploys, lastGood, setHost } = await import('../src/store/deploys.ts');
  const db = new DatabaseSync(':memory:');
  ensureDeploys(db);
  const id = addDeploy(db, 'o', 'main', { heya: 'skip', ios: 'skip', now: false });
  const digest = 'sha256:' + 'c'.repeat(64);
  setHost(db, id, { host: 'mac', prevCommit: 'a'.repeat(40), status: 'done', release: 'b'.repeat(40), releaseDigest: digest });
  db.prepare("UPDATE deploys SET status='done', target=? WHERE id=?").run('b'.repeat(40), id);
  assert.equal(deploy(db, id)?.hosts[0]?.releaseDigest, digest);
  assert.equal(lastGood(db, 'mac')?.releaseDigest, digest);
  // The pre-#1429 setHost: nine positional values.
  db.prepare('INSERT OR REPLACE INTO deploy_hosts VALUES(?,?,?,?,?,?,?,?,?)').run(id + 1, 'mac', 'b'.repeat(40), null, null, null, null, null, 'done');
});

test('编排机建裸仓库先从本机仓库克隆，再把 origin 指回远端并补拉', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-release-repo-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const upstream = join(home, 'upstream'), live = join(home, 'live'), repo = join(home, 'releases/repo.git');
  mkdirSync(upstream);
  git(upstream, 'init', '-q', '-b', 'main');
  git(upstream, 'config', 'user.name', 'Fixture'); git(upstream, 'config', 'user.email', 'fixture@example.invalid');
  git(upstream, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(home, 'clone', '-q', upstream, live);
  git(live, 'config', 'user.name', 'Fixture'); git(live, 'config', 'user.email', 'fixture@example.invalid');
  git(live, 'commit', '-q', '--allow-empty', '-m', 'local only');
  const local = git(live, 'rev-parse', 'HEAD');
  git(upstream, 'commit', '-q', '--allow-empty', '-m', 'two');
  const remote = git(upstream, 'rev-parse', 'HEAD');
  const saved = process.env.HEYA_LIVE;
  process.env.HEYA_LIVE = live;
  t.after(() => { if (saved === undefined) delete process.env.HEYA_LIVE; else process.env.HEYA_LIVE = saved; });
  await prepareReleaseRepo(repo);
  assert.equal(git(repo, 'remote', 'get-url', 'origin'), upstream);
  git(repo, 'cat-file', '-e', `${local}^{commit}`);
  assert.equal(git(repo, 'rev-parse', 'refs/remotes/origin/main'), remote);
  assert.deepEqual(readdirSync(join(home, 'releases')), ['repo.git']);
});
