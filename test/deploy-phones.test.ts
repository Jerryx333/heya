import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { phoneStatus } from '../src/deploy/phones.ts';

const root = resolve(import.meta.dirname, '..');
const label = 'local.custom.ios-autoresign';

// A fake Mac for bin/deploy-host's phone steps. launchctl keeps one registration: `loaded.plist` is
// what launchd runs, printed back in launchctl's own layout, so a plist edited on disk without reloading
// does not count. launchd-safe and install-autoresign.sh are the real ones, copied into the fake live checkout.
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-deploy-phones-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin'), live = join(home, 'code/ai/heya-live'), scripts = join(live, 'apps/ios/scripts');
  const ios = join(home, 'ios custom state'), config = join(home, 'config'), agents = join(home, 'Library/LaunchAgents');
  for (const dir of [join(home, '.heya-peer'), bin, scripts, join(live, 'bin'), config, agents]) mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, 'bin/launchd-safe'), join(live, 'bin/launchd-safe'));
  copyFileSync(join(root, 'apps/ios/scripts/install-autoresign.sh'), join(scripts, 'install-autoresign.sh'));
  execFileSync('chmod', ['700', join(live, 'bin/launchd-safe'), join(scripts, 'install-autoresign.sh')]);
  const executable = (path: string, body: string) => writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  executable(join(bin, 'launchctl'), `L="$HOME/loaded.plist"
  case "$1" in
    print)
      test "$2" = "gui/$(id -u)/${label}" && test -f "$L" || exit 113
      printf '%s = {\\n\\targuments = {\\n' "$2"
      i=0; while a=$(plutil -extract ProgramArguments.$i raw -o - "$L" 2>/dev/null); do printf '\\t\\t%s\\n' "$a"; i=$((i+1)); done
      printf '\\t}\\n\\tenvironment = {\\n\\t\\tXPC_SERVICE_NAME => ${label}\\n'
      for k in HEYA_IOS_APP_DIR HEYA_IOS_CONFIG HEYA_IOS_STATE; do
        v=$(plutil -extract EnvironmentVariables.$k raw -o - "$L" 2>/dev/null) && printf '\\t\\t%s => %s\\n' "$k" "$v"
      done
      printf '\\t}\\n\\tstate = %s\\n}\\n' "$(cat "$HOME/state" 2>/dev/null || echo 'not running')";;
    print-disabled) if [ -f "$HOME/disabled" ]; then printf '\\t"${label}" => disabled\\n'; fi;;
    bootstrap) test ! -f "$HOME/refuse" || exit 5; cp "$3" "$L"; echo x >> "$HOME/bootstraps";;
    bootout) rm -f "$L";;
    kickstart) test ! -f "$HOME/no-kick" || exit 5; echo "$2" >> "$HOME/kicked";;
    *) exit 64;;
  esac`);
  // Running the renewal from deploy-host itself is what failed over ssh (errSecInternalComponent).
  executable(join(scripts, 'autoresign.sh'), ': > "$HOME/ran-directly"');
  const conf = join(config, 'ios.env');
  writeFileSync(conf, `HEYA_IOS_STATE="${ios}"\nHEYA_IOS_DEVICES=fixture\nHEYA_IOS_LABEL_PREFIX=local.custom\n`);
  const env = { ...process.env, HOME: home, HEYA_IOS_CONFIG: conf, PATH: `${bin}:${process.env.PATH}`,
    LAUNCHD_SAFE_LAUNCHCTL: join(bin, 'launchctl'), LAUNCHD_SAFE_WAIT: '1', LAUNCHD_SAFE_STEP: '1' };
  const run = (...args: string[]) => spawnSync('/bin/sh', [join(root, 'bin/deploy-host'), '.heya-peer', 'ai.heya.peer-daemon', ...args], { env, encoding: 'utf8' });
  const host = (...args: string[]) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  // deploy-host keeps each step's output per deploy id, so every call uses a fresh id.
  let id = 0;
  const target = (commit: string) => {
    const n = String(++id);
    host('status', 'pause', n, 'begin');
    const result = run('ios-target', n, commit);
    host('status', 'pause', n, 'end');
    return { ok: result.status === 0, out: result.stdout + result.stderr };
  };
  const plist = join(agents, `${label}.plist`);
  const loaded = join(home, 'loaded.plist');
  const extract = (file: string, key: string) => execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8' }).trim();
  const appDir = join(home, 'code/ai/heya-ios-main/apps/ios');
  return { home, ios, conf, plist, loaded, extract, host, target, appDir, script: join(scripts, 'autoresign.sh') };
}
const staleJob = (f: ReturnType<typeof fixture>, file: string) => writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>${join(f.home, 'code/ai/heya-ios-main/apps/ios/scripts/autoresign.sh')}</string></array></dict></plist>
`);

test('上线写手机目标：没装续签任务就装上指向线上脚本的任务，装不上报错写明原因、不留配置、不从远程硬跑', t => {
  const f = fixture(t), commit = 'a'.repeat(40);
  writeFileSync(join(f.home, 'refuse'), '');
  const refused = f.target(commit);
  assert.equal(refused.ok, false);
  assert.match(refused.out, /续签任务没装上（.*failed.*）；状态：missing。要在图形登录会话里装（local\.custom\.ios-autoresign）/);
  assert.equal(readFileSync(join(f.ios, 'target'), 'utf8').trim(), commit);
  assert.equal(existsSync(f.plist), false, 'no RunAtLoad plist left for the next login to load unchecked');
  assert.equal(existsSync(join(f.ios, 'lock.d')), false);
  assert.equal(existsSync(join(f.home, 'ran-directly')), false);
  assert.match(f.host('status', 'phones'), /\|续签任务没装上（要在图形登录会话里装）/);

  writeFileSync(join(f.home, 'disabled'), '');
  assert.match(f.host('status', 'phones'), /\|续签任务被停用（launchctl disable）/);
  const disabled = f.target(commit);
  assert.equal(disabled.ok, false);
  assert.match(disabled.out, /续签任务被停用/);
  rmSync(join(f.home, 'disabled'));

  rmSync(join(f.home, 'refuse'));
  assert.match(f.target(commit).out, /iosMode=LaunchAgent 已换成线上脚本，已触发/);
  assert.equal(f.extract(f.loaded, 'ProgramArguments.1'), f.script);
  // The job reads the config and state this deploy used, not the defaults under its own HOME.
  assert.equal(f.extract(f.loaded, 'EnvironmentVariables.HEYA_IOS_APP_DIR'), f.appDir);
  assert.equal(f.extract(f.loaded, 'EnvironmentVariables.HEYA_IOS_CONFIG'), f.conf);
  assert.equal(f.extract(f.loaded, 'EnvironmentVariables.HEYA_IOS_STATE'), f.ios);
  assert.equal(readFileSync(join(f.home, 'kicked'), 'utf8').trim(), `gui/${process.getuid!()}/${label}`);
  assert.equal(existsSync(join(f.home, 'ran-directly')), false);

  // Already right: no reload, just a kick.
  const bootstraps = readFileSync(join(f.home, 'bootstraps'), 'utf8');
  assert.match(f.target(commit).out, /iosMode=LaunchAgent 已触发/);
  assert.equal(readFileSync(join(f.home, 'bootstraps'), 'utf8'), bootstraps);

  // A failed kick is a failure, unless the job is already running.
  writeFileSync(join(f.home, 'no-kick'), '');
  const unkicked = f.target(commit);
  assert.equal(unkicked.ok, false);
  assert.match(unkicked.out, /触发失败/);
  writeFileSync(join(f.home, 'state'), 'running');
  assert.match(f.target(commit).out, /iosMode=LaunchAgent 已触发/);

  // Disabled while still registered: no swap, no kick.
  writeFileSync(join(f.home, 'disabled'), '');
  const stillDisabled = f.target(commit);
  assert.equal(stillDisabled.ok, false);
  assert.match(stillDisabled.out, /续签任务被停用/);
  assert.match(f.host('status', 'phones'), /\|续签任务被停用/);
});

test('上线写手机目标：按 launchd 实际加载的任务判断，旧脚本换成线上脚本；续签在跑时持锁等它结束', t => {
  const f = fixture(t), commit = 'c'.repeat(40);
  staleJob(f, f.loaded);
  mkdirSync(f.ios, { recursive: true });
  writeFileSync(join(f.ios, 'target'), commit + '\n');
  assert.match(f.host('status', 'phones'), /\|续签任务用的是旧脚本，没有换版逻辑/);
  // The plist on disk already says the right thing, but launchd still runs the old one.
  writeFileSync(f.plist, execFileSync('/bin/bash', [join(f.home, 'code/ai/heya-live/apps/ios/scripts/install-autoresign.sh'), '--label', 'local.custom',
    '--app-dir', f.appDir, '--print'], { env: { ...process.env, HOME: f.home, HEYA_IOS_CONFIG: f.conf, HEYA_IOS_STATE: f.ios }, encoding: 'utf8' }));
  assert.match(f.host('status', 'phones'), /旧脚本/);

  // A renewal holding the lock is left to finish; the swap waits instead of unloading it mid-build.
  mkdirSync(join(f.ios, 'lock.d'));
  spawn('/bin/sh', ['-c', `sleep 3; rmdir "${join(f.ios, 'lock.d')}"`], { stdio: 'ignore' });
  assert.match(f.target(commit).out, /iosMode=LaunchAgent 已换成线上脚本，已触发/);
  assert.equal(f.extract(f.loaded, 'ProgramArguments.1'), f.script);
  assert.equal(readFileSync(f.loaded, 'utf8'), readFileSync(f.plist, 'utf8'));
  assert.equal(existsSync(join(f.ios, 'lock.d')), false, 'the deploy releases the lock it took');
  assert.doesNotMatch(f.host('status', 'phones'), /旧脚本/);

  // Right script, wrong environment as loaded: swapped again, then checked against what launchd runs.
  writeFileSync(f.loaded, readFileSync(f.loaded, 'utf8').replace(f.appDir, join(f.home, 'elsewhere')));
  assert.match(f.target(commit).out, /iosMode=LaunchAgent 已换成线上脚本，已触发/);
  assert.equal(f.extract(f.loaded, 'EnvironmentVariables.HEYA_IOS_APP_DIR'), f.appDir);
});

test('上线写手机目标：续签一直占着锁就不换任务，报错说明', t => {
  const f = fixture(t), commit = 'f'.repeat(40);
  staleJob(f, f.loaded);
  mkdirSync(join(f.ios, 'lock.d'), { recursive: true });
  const script = readFileSync(join(root, 'bin/deploy-host'), 'utf8').replace('-lt 600', '-lt 0');
  writeFileSync(join(f.home, 'deploy-host'), readFileSync(join(root, 'bin/deploy-release'), 'utf8') + '\n' + script);
  const env = { ...process.env, HOME: f.home, HEYA_IOS_CONFIG: f.conf, PATH: `${join(f.home, 'bin')}:${process.env.PATH}` };
  const sh = (...args: string[]) => spawnSync('/bin/sh', [join(f.home, 'deploy-host'), '.heya-peer', 'ai.heya.peer-daemon', ...args], { env, encoding: 'utf8' });
  sh('status', 'pause', '9', 'begin');
  const result = sh('ios-target', '9', commit);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /续签正在运行超过 10 分钟，没换任务/);
  assert.match(f.extract(f.loaded, 'ProgramArguments.1'), /heya-ios-main/);
  assert.ok(existsSync(join(f.ios, 'lock.d')), 'the running renewal keeps its lock');

  // The loaded job builds under another state directory: that lock counts, and ours is released.
  sh('status', 'pause', '9', 'end');
  rmSync(join(f.ios, 'lock.d'), { recursive: true });
  const other = join(f.home, 'old state');
  mkdirSync(join(other, 'lock.d'), { recursive: true });
  writeFileSync(f.loaded, readFileSync(f.loaded, 'utf8').replace('</dict></plist>',
    `<key>EnvironmentVariables</key><dict><key>HEYA_IOS_STATE</key><string>${other}</string></dict></dict></plist>`));
  sh('status', 'pause', '10', 'begin');
  const blocked = sh('ios-target', '10', commit);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /续签正在运行超过 10 分钟/);
  assert.match(f.extract(f.loaded, 'ProgramArguments.1'), /heya-ios-main/);
  assert.equal(existsSync(join(f.ios, 'lock.d')), false, 'the lock this deploy took is released');
  sh('status', 'pause', '10', 'end');

  // An older installer's plist names no state directory: the job uses the default one, so that lock counts.
  staleJob(f, f.loaded);
  const fallback = join(f.home, '.local/state/heya/ios-autoresign');
  mkdirSync(join(fallback, 'lock.d'), { recursive: true });
  sh('status', 'pause', '11', 'begin');
  const defaulted = sh('ios-target', '11', commit);
  assert.equal(defaulted.status, 1, defaulted.stderr);
  assert.match(defaulted.stderr, /续签正在运行超过 10 分钟/);
  assert.match(f.extract(f.loaded, 'ProgramArguments.1'), /heya-ios-main/);
  assert.equal(existsSync(join(f.ios, 'lock.d')), false);
});

test('手机状态按续签结果写真实原因，不再一律写离线', t => {
  const f = fixture(t), commit = 'd'.repeat(40), older = 'e'.repeat(40);
  f.target(commit);
  const phones = () => f.host('status', 'phones');
  assert.match(phones(), new RegExp(`^phoneTarget=${commit}$`, 'm'));
  const key = phones().match(/phone\.([a-f0-9]{16})=/)![1];
  const result = (outcome: string, wanted = commit) => writeFileSync(join(f.ios, `result-${key}`), `1|${outcome}|${wanted}\n`);
  assert.match(phones(), /\|续签任务还没按新目标运行/, 'no run has read this target yet');
  writeFileSync(join(f.ios, 'last-run'), `1 ${older}\n`);
  assert.match(phones(), /\|续签任务还没按新目标运行/);
  writeFileSync(join(f.ios, 'last-run'), `1 ${commit}\n`);
  assert.match(phones(), /\|等候安装/);
  result('offline', older);
  assert.match(phones(), /\|等候安装/, 'an outcome for an older target is stale');
  result('offline');
  assert.match(phones(), /\|离线$/m);
  writeFileSync(join(f.ios, `offline-since-${key}`), `${Math.floor(Date.now() / 1000) - 3 * 86400 - 60}\n`);
  assert.match(phones(), /\|手机离线 3 天/);
  result('tools');
  assert.match(phones(), /\|Mac 上找不到 Xcode 的 devicectl/);
  result('signing');
  assert.match(phones(), /\|签名失败（钥匙串、证书或描述文件）/);
  result('build');
  assert.match(phones(), /\|构建失败/);
  result('install');
  assert.match(phones(), /\|安装失败（可能锁屏）/);
  writeFileSync(join(f.ios, 'target-status'), `${commit}|dirty\n`);
  assert.match(phones(), /\|检出有改动，目标版本待安装/);
  mkdirSync(join(f.ios, 'lock.d'));
  assert.match(phones(), /\|正在构建或安装/);
  rmSync(join(f.ios, 'lock.d'), { recursive: true });
  writeFileSync(join(f.ios, `installed-commit-${key}`), commit + '\n');
  assert.match(phones(), new RegExp(`phone\\.${key}=${commit}\\|已装`));
  assert.equal(existsSync(join(f.ios, `offline-since-${key}`)), false);
});

test('查旧部署的手机状态不套用主机新目标的原因', async () => {
  const older = 'a'.repeat(40), current = 'b'.repeat(40);
  const step = async () => ({ phoneTarget: current, 'phone.0123456789abcdef': `${older}|签名失败（钥匙串、证书或描述文件）`,
    'phone.fedcba9876543210': `|签名失败（钥匙串、证书或描述文件）` });
  const host = { name: 'mac', home: '.heya' as const, label: 'ai.heya.daemon' as const };
  const rows = await phoneStatus(host, older, step, 1);
  assert.equal(rows.find(row => row.device === '0123456789abcdef')!.status, 'done');
  assert.equal(rows.find(row => row.device === 'fedcba9876543210')!.detail, '主机目标已换成 bbbbbbb，这次的版本不再补装');
  const same = await phoneStatus(host, current, step, 1);
  assert.equal(same.find(row => row.device === 'fedcba9876543210')!.detail, '签名失败（钥匙串、证书或描述文件）');
});

test('手机目标原子指向版本目录并登记构建号', t => {
  const f = fixture(t);
  const root = join(f.home, 'code/ai/heya-releases'), ledger = join(root, 'repo.git');
  mkdirSync(ledger, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ledger, env: { ...process.env, HOME: f.home }, encoding: 'utf8' }).trim();
  git('init', '-q'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty');
  const commit = git('rev-parse', 'HEAD'), release = join(root, commit);
  mkdirSync(release);
  // Only a Mac whose heya-live is already the release link moves heya-ios-main over.
  const live = join(f.home, 'code/ai/heya-live');
  renameSync(live, `${live}.dir`);
  symlinkSync(`${live}.dir`, live);
  writeFileSync(join(release, '.heya-release.json'), JSON.stringify({
    version: 1, commit, createdAt: new Date().toISOString(), node: process.version, files: 0,
    digest: 'sha256:' + 'a'.repeat(64), liveLink: join(f.home, 'code/ai/heya-live'),
  }));
  try {
    execFileSync('chmod', ['-R', 'a-w', release]);
    execFileSync('chflags', ['-R', 'uchg', release]);
    assert.equal(f.target(commit).ok, true);
    assert.match(readlinkSync(join(f.home, 'code/ai/heya-ios-main')), new RegExp(commit + '$'));
    assert.equal(readFileSync(join(f.ios, 'target-build'), 'utf8'), '1\n');
  } finally {
    execFileSync('chflags', ['-R', 'nouchg', release]);
    execFileSync('chmod', ['-R', 'u+w', release]);
  }
});

test('上线写手机目标：heya-live 还是旧工作树时不迁 heya-ios-main，即使有同提交的版本目录', t => {
  const f = fixture(t), commit = 'c'.repeat(40);
  const iosMain = join(f.home, 'code/ai/heya-ios-main');
  mkdirSync(join(iosMain, 'apps/ios'), { recursive: true });
  mkdirSync(join(f.home, 'code/ai/heya-releases', commit), { recursive: true });
  const result = f.target(commit);
  assert.equal(readFileSync(join(f.ios, 'target'), 'utf8').trim(), commit, result.out);
  assert.equal(lstatSync(iosMain).isSymbolicLink(), false);
  assert.equal(existsSync(`${iosMain}.legacy`), false);
  assert.equal(existsSync(join(f.ios, 'target-version')), false);
});
