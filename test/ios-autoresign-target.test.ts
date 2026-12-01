import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('新目标触发安装，新连上的手机下一轮自动补装', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-ios-target-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin'), repo = join(dir, 'heya-ios-main'), app = join(repo, 'apps/ios'), state = join(dir, 'state');
  for (const path of [bin, app, state]) mkdirSync(path, { recursive: true });
  const old = 'a'.repeat(40), next = 'b'.repeat(40);
  const key = (device: string) => createHash('sha256').update(device).digest('hex').slice(0, 16);
  const marker = (device: string) => join(state, 'installed-commit-' + key(device));
  const fake = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o700 });
  fake('git', `shift 2
    case "$*" in
      'rev-parse --show-toplevel') echo "$FIXTURE_REPO";;
      'rev-parse --absolute-git-dir') echo "$FIXTURE_REPO/.git";;
      'rev-parse HEAD') cat "$FIXTURE_REPO/HEAD";;
      'status --porcelain --untracked-files=normal') if [ -f "$HEYA_IOS_STATE/dirty" ]; then echo ' M Content.swift'; fi;;
      'fetch -q origin') test ! -f "$HEYA_IOS_STATE/fetch-error";;
      'checkout -q --detach '*) printf '%s\\n' "$4" > "$FIXTURE_REPO/HEAD";;
      *) exit 99;;
    esac
  `);
  fake('xcrun', `case "$*" in
    *'lockState --device offline'*) [ -e "$HEYA_IOS_STATE/online" ];;
    *'device install app --device '*) printf '%s\\n' "$6" >> "$HEYA_IOS_STATE/calls";;
    *) :;;
  esac`);
  fake('osascript', 'printf "%s\n" "$2" >> "$HEYA_IOS_STATE/notifications"\n');
  fake('xcodegen', 'exit 0\n');
  fake('xcodebuild', `while [ "$1" != -derivedDataPath ]; do shift; done
    path="$2/Build/Products/Debug-iphoneos/Heya.app"; mkdir -p "$path"; : > "$path/embedded.mobileprovision"
  `);
  fake('security', `cat <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date></dict></plist>
PLIST
  `);
  execFileSync('/bin/bash', ['-n', 'apps/ios/scripts/autoresign.sh']);
  writeFileSync(join(repo, 'HEAD'), old + '\n');
  for (const device of ['online', 'offline']) {
    writeFileSync(marker(device), old + '\n');
    writeFileSync(join(state, 'installed-' + key(device)), '4070908800\n');
  }
  writeFileSync(join(state, 'target'), next + '\n');
  const alias = join(dir, 'alias');
  symlinkSync(repo, alias, 'dir');
  const config = join(dir, 'legacy-ios.env');
  writeFileSync(config, 'PAL_IOS_TEAM_ID=TESTTEAM\nPAL_IOS_DEVICES="online offline"\nPAL_IOS_BUNDLE_PREFIX=invalid.example\n');
  const env = { HOME: dir, PATH: `${bin}:/usr/bin:/bin`, FIXTURE_REPO: realpathSync(repo), HEYA_IOS_STATE: state,
    HEYA_IOS_APP_DIR: join(alias, 'apps/ios'), HEYA_IOS_CONFIG: config, HEYA_IOS_NOTIFY_BELOW_HOURS: '0' };
  const run = () => {
    const result = spawnSync('/bin/bash', [resolve('apps/ios/scripts/autoresign.sh')], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + (existsSync(join(state, 'autoresign.log')) ? readFileSync(join(state, 'autoresign.log'), 'utf8') : ''));
  };
  for (const blocker of ['dirty', 'fetch-error']) {
    writeFileSync(join(state, blocker), '');
    const expiry = join(state, 'installed-' + key('online'));
    writeFileSync(expiry, '0\n');
    run();
    assert.ok(Number(readFileSync(expiry, 'utf8')) > Date.now() / 1000);
    assert.equal(readFileSync(join(repo, 'HEAD'), 'utf8').trim(), old);
    assert.equal(existsSync(marker('online')), blocker !== 'dirty');
    assert.match(readFileSync(join(state, 'autoresign.log'), 'utf8'), /target skipped: (dirty|fetch)/);
    rmSync(join(state, blocker));
  }
  rmSync(join(state, 'target-skips'));
  writeFileSync(join(state, 'dirty'), '');
  const calls = readFileSync(join(state, 'calls'), 'utf8');
  run();
  assert.equal(existsSync(join(state, 'notifications')), false);
  run();
  run();
  assert.equal(readFileSync(join(state, 'calls'), 'utf8'), calls);
  assert.match(readFileSync(join(state, 'autoresign.log'), 'utf8'), /可访问的手机当前无需续签/);
  assert.equal(readFileSync(join(state, 'notifications'), 'utf8').trim(), 'Heya 目标版本 bbbbbbb 已连续跳过至少 3 次，请检查换版日志');
  rmSync(join(state, 'dirty'));
  run();
  assert.equal(existsSync(join(state, 'target-skips')), false);
  assert.equal(readFileSync(marker('online'), 'utf8').trim(), next);
  assert.equal(readFileSync(marker('offline'), 'utf8').trim(), old);
  assert.equal(readFileSync(join(repo, 'HEAD'), 'utf8').trim(), next);
  const offline = join(state, 'offline-since-' + key('offline'));
  assert.ok(Number(readFileSync(offline, 'utf8')) > 0);
  const since = Math.floor(Date.now() / 1000) - 3 * 86400;
  writeFileSync(offline, `${since}\n`);
  run();
  assert.equal(Number(readFileSync(offline, 'utf8')), since);
  assert.equal(existsSync(join(state, 'target-skips')), false);
  assert.match(readFileSync(join(state, 'result-' + key('offline')), 'utf8'), new RegExp(`^\\d+\\|offline\\|${next}\n$`));
  assert.match(readFileSync(join(state, 'result-' + key('online')), 'utf8'), new RegExp(`^\\d+\\|installed\\|${next}\n$`));
  assert.match(readFileSync(join(state, 'last-run'), 'utf8'), new RegExp(`^\\d+ ${next}\n$`));
  writeFileSync(join(state, 'online'), '');
  run();
  assert.equal(readFileSync(marker('offline'), 'utf8').trim(), next);
  assert.match(readFileSync(join(state, 'result-' + key('offline')), 'utf8'), /\|installed\|/);
  assert.equal(existsSync(offline), false);
  const before = readFileSync(join(state, 'calls'), 'utf8');
  run();
  assert.equal(readFileSync(join(state, 'calls'), 'utf8'), before);
});

test('签名失败、构建失败和安装失败分别记进每台手机的结果', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-ios-result-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin'), app = join(dir, 'app'), state = join(dir, 'state');
  for (const path of [bin, app, state]) mkdirSync(path, { recursive: true });
  const key = createHash('sha256').update('phone').digest('hex').slice(0, 16);
  const fake = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/sh\n' + body, { mode: 0o700 });
  fake('git', 'exit 1\n');
  fake('osascript', 'exit 0\n');
  fake('xcodegen', 'exit 0\n');
  fake('xcrun', 'case "$*" in --find*) test ! -f "$HEYA_IOS_STATE/no-xcode";; *"device install app"*) test ! -f "$HEYA_IOS_STATE/locked";; esac\n');
  fake('xcodebuild', `case "$(cat "$HEYA_IOS_STATE/mode")" in
    signing) echo "error: errSecInternalComponent"; exit 65;;
    build) echo "CodeSign /tmp/HeyaShare.appex"; echo "error: cannot find type 'Certificate' in scope"; exit 65;;
    swift) echo "error: cannot find 'codesign' in scope"; exit 65;;
    profiles) echo "error: No profiles for 'invalid.example.app' were found: Xcode couldn't find any iOS App Development provisioning profiles"; exit 65;;
  esac
  while [ "$1" != -derivedDataPath ]; do shift; done
  path="$2/Build/Products/Debug-iphoneos/Heya.app"; mkdir -p "$path"; : > "$path/embedded.mobileprovision"
  `);
  fake('security', `cat <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date></dict></plist>
PLIST
  `);
  const env = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, HEYA_IOS_STATE: state, HEYA_IOS_APP_DIR: app,
    HEYA_IOS_CONFIG: join(dir, 'missing'), HEYA_IOS_DEVICES: 'phone', HEYA_IOS_TEAM_ID: 'TESTTEAM', HEYA_IOS_BUNDLE_PREFIX: 'invalid.example' };
  const outcome = (mode: string) => {
    writeFileSync(join(state, 'mode'), mode);
    spawnSync('/bin/bash', [resolve('apps/ios/scripts/autoresign.sh'), '--force'], { env, encoding: 'utf8' });
    return readFileSync(join(state, 'result-' + key), 'utf8').split('|')[1];
  };
  assert.equal(outcome('signing'), 'signing');
  assert.match(readFileSync(join(state, 'autoresign.log'), 'utf8'), /build failed \(signing\)/);
  assert.equal(outcome('build'), 'build');
  assert.equal(outcome('profiles'), 'signing');
  assert.equal(outcome('swift'), 'build');
  writeFileSync(join(state, 'no-xcode'), '');
  assert.equal(outcome('ok'), 'tools');
  rmSync(join(state, 'no-xcode'));
  writeFileSync(join(state, 'locked'), '');
  assert.equal(outcome('ok'), 'install');
  rmSync(join(state, 'locked'));
  assert.equal(outcome('ok'), 'installed');
});

test('版本续签从可写副本构建并传入提交和构建号', { skip: process.platform !== 'darwin' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-ios-release-'));
  const commit = 'a'.repeat(40), root = join(home, 'releases', commit), state = join(home, 'state'), bin = join(home, 'bin');
  const app = join(root, 'apps/ios'), sounds = join(root, 'apps/desktop/internal/features/english/sounds/keys');
  const live = join(home, 'heya-live'), link = join(home, 'heya-ios-main');
  t.after(() => {
    execFileSync('chflags', ['-R', 'nouchg', home]);
    execFileSync('chmod', ['-R', 'u+w', home]);
    rmSync(home, { recursive: true, force: true });
  });
  for (const dir of [app, sounds, bin, state]) mkdirSync(dir, { recursive: true });
  symlinkSync(root, link);
  writeFileSync(join(root, '.heya-release.json'), JSON.stringify({
    version: 1, commit, createdAt: new Date().toISOString(), node: process.version, files: 0,
    digest: 'sha256:' + 'a'.repeat(64), liveLink: live,
  }));
  writeFileSync(join(sounds, 'key.wav'), 'fixture');
  writeFileSync(join(state, 'target'), commit + '\n');
  writeFileSync(join(state, 'target-version'), commit + ' 42\n');
  execFileSync('chmod', ['-R', 'a-w', root]);
  execFileSync('chflags', ['-R', 'uchg', root]);
  const fake = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o700 });
  fake('git', 'echo git >> "$HOME/git-called"; exit 90');
  fake('xcrun', ':');
  fake('xcodegen', 'pwd > "$HOME/build-cwd"; touch generated');
  fake('xcodebuild', `printf '%s\\n' "$@" > "$HOME/build-args"
    while [ "$1" != -derivedDataPath ]; do shift; done
    path="$2/Build/Products/Debug-iphoneos/Heya.app"; mkdir -p "$path"; : > "$path/embedded.mobileprovision"`);
  fake('security', `cat <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date></dict></plist>
PLIST`);
  fake('osascript', ':');
  const result = spawnSync('/bin/bash', [resolve('apps/ios/scripts/autoresign.sh'), '--force'], { encoding: 'utf8',
    env: { ...process.env, HOME: home, HEYA_HOME: join(home, '.heya'), PATH: `${bin}:${process.env.PATH}`,
      HEYA_RELEASES_ROOT: join(home, 'releases'), HEYA_LIVE: live, HEYA_IOS_LINK: link,
      HEYA_IOS_STATE: state, HEYA_IOS_APP_DIR: join(link, 'apps/ios'), HEYA_IOS_CONFIG: join(home, 'missing'),
      HEYA_IOS_TEAM_ID: 'TESTTEAM', HEYA_IOS_DEVICES: 'fixture', HEYA_IOS_BUNDLE_PREFIX: 'invalid.example' } });
  assert.equal(result.status, 0, result.stderr + readFileSync(join(state, 'autoresign.log'), 'utf8'));
  assert.equal(realpathSync(readFileSync(join(home, 'build-cwd'), 'utf8').trim()), join(realpathSync(home), 'state/build', commit, 'apps/ios'));
  assert.match(readFileSync(join(home, 'build-args'), 'utf8'), new RegExp('CURRENT_PROJECT_VERSION=42\\nHEYA_BUILD_COMMIT=' + commit));
  assert.equal(existsSync(join(app, 'generated')), false);
  assert.equal(existsSync(join(home, 'git-called')), false);
});
