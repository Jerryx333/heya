import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { migrateEnvironment, migrateStateHome, removeLegacyLaunchAgents, removeLegacyWindowsTasks } from '../src/platform/legacy-brand.ts';
import { installWindowsTask } from '../src/daemon/windows-service.ts';
import { windowsTaskDefinition, type TaskInspection, type TaskScheduler } from '../src/platform/windows-task.ts';
import { EMPTY_MANIFEST, setup } from '../src/setup/index.ts';

function temporary(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'heya-transition-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const oldEnv = (suffix: string) => ['PAL', suffix].join('_');

test('first CLI run moves the old home and its database files', { skip: process.platform === 'win32' }, t => {
  const root = temporary(t);
  const source = join(root, '.pal');
  const target = join(root, '.heya');
  mkdirSync(source);
  writeFileSync(join(source, 'pal.db'), 'database');
  writeFileSync(join(source, 'pal.db-wal'), 'wal');
  writeFileSync(join(source, 'pal-archive.db'), 'archive');
  writeFileSync(join(source, 'config.json'), readFileSync('deploy/config.app-only.example.json'));
  const result = spawnSync(process.execPath, ['src/cli.ts', 'doctor', '--json'], {
    env: { HOME: root, PATH: process.env.PATH, [oldEnv('HOME')]: source }, encoding: 'utf8',
  });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  assert.ok(Array.isArray(JSON.parse(result.stdout).checks));
  assert.match(result.stderr, /弃用.*HEYA_/);
  assert.equal(existsSync(source), false);
  for (const [file, data] of [['heya.db', 'database'], ['heya.db-wal', 'wal'], ['heya-archive.db', 'archive'], ['config.json', readFileSync('deploy/config.app-only.example.json', 'utf8')]])
    assert.equal(readFileSync(join(target, file!), 'utf8'), data);
  migrateStateHome(target, {}, root, false);
  assert.equal(readFileSync(join(target, 'heya.db'), 'utf8'), 'database');
});

test('existing new home takes precedence over an old home', t => {
  const root = temporary(t);
  const source = join(root, '.pal');
  const target = join(root, '.heya');
  mkdirSync(source);
  mkdirSync(target);
  writeFileSync(join(source, 'pal.db'), 'legacy');
  writeFileSync(join(target, 'heya.db'), 'current');
  migrateStateHome(target, {}, root, false);
  assert.equal(readFileSync(join(source, 'pal.db'), 'utf8'), 'legacy');
  assert.equal(readFileSync(join(target, 'heya.db'), 'utf8'), 'current');
});

test('old environment fills only missing names and warns once', () => {
  const env = { [oldEnv('HOME')]: '/old', [oldEnv('PRIVATE')]: '/private', [oldEnv('LANG')]: 'en', HEYA_LANG: 'zh' };
  const warnings: string[] = [];
  migrateEnvironment(env, line => warnings.push(line));
  migrateEnvironment(env, line => warnings.push(line));
  assert.deepEqual(env, { HEYA_HOME: '/old', HEYA_PRIVATE: '/private', HEYA_LANG: 'zh' });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /弃用.*HEYA_/);
});

test('old LaunchAgents must be stopped before setup can install the new jobs', t => {
  const root = temporary(t);
  const oldLabel = ['ai', 'pal', 'daemon'].join('.');
  const old = join(root, oldLabel + '.plist');
  const current = join(root, 'ai.heya.daemon.plist');
  const state = join(root, '.heya');
  mkdirSync(state);
  writeFileSync(join(state, 'config.json'), readFileSync('deploy/config.app-only.example.json'));
  writeFileSync(old, '<plist/>');
  const mainJobs = ['watchdog', 'daemon', 'relay', 'hc', 'deploy', 'merge'].map(suffix => 'ai.heya.' + suffix);
  const config = JSON.parse(readFileSync(join(state, 'config.json'), 'utf8'));
  config.deploy = { host: 'primary', peer: 'peer' };
  writeFileSync(join(state, 'config.json'), JSON.stringify(config));
  writeFileSync(join(root, 'ai.pal.watchdog.plist'), '<plist/>');
  let running = true, fail = true;
  const started = new Set<string>();
  const options = {
    directory: root, uid: 42, unloadScript: '/fixture/launchd-safe', setupLabels: mainJobs, warn: () => {},
    run(argv: string[]) {
      if (argv[0] === '/bin/sh' && argv[2] === 'ensure') {
        assert.equal(running, false);
        assert.equal(existsSync(old), false);
        started.add(argv[3]!);
        return { status: 0, stdout: 'started' };
      }
      if (argv[0] === '/bin/sh') {
        assert.deepEqual(argv.slice(0, 3), ['/bin/sh', '/fixture/launchd-safe', 'unload']);
        assert.ok([oldLabel, 'ai.pal.watchdog'].includes(argv[3]!));
        if (!fail && argv[3] === oldLabel) running = false;
        return { status: fail ? 1 : 0, stdout: '' };
      }
      return { status: argv[0] === 'plutil' || (running && argv[2] === `gui/42/${oldLabel}`) ? 0 : 1, stdout: '' };
    },
  };
  assert.throws(() => removeLegacyLaunchAgents(options), /未停止/);
  assert.ok(existsSync(old));
  fail = false;
  const { watchdog } = removeLegacyLaunchAgents(options);
  assert.equal(running, false);
  assert.equal(existsSync(old), false);
  removeLegacyLaunchAgents(options);
  setup({ home: root, heyaHome: state, launchAgents: root, manifest: EMPTY_MANIFEST, run: options.run, uid: 42, user: 'test' },
    { start: true, restoreWatchdog: watchdog }, () => {});
  assert.match(readFileSync(current, 'utf8'), /<string>ai\.heya\.daemon<\/string>/);
  assert.deepEqual(started, new Set(mainJobs));
});

test('LaunchAgent migration discovers every legacy label and prints recovery steps before unloading', t => {
  const root = temporary(t);
  const automatic = ['watchdog', 'daemon', 'relay', 'hc', 'deploy', 'merge'];
  const manual = {
    'herdr': 'heya setup --start',
    'peer-daemon': 'bin/launchd-safe ensure',
    'peer-hc': 'bin/launchd-safe ensure',
    'peer-watchdog': 'heya launchd render peer-watchdog',
    'standby-daemon': 'bin/launchd-safe ensure',
    'standby-relay': 'bin/launchd-safe ensure',
    'standby-hc': 'bin/launchd-safe ensure',
    'ios-autoresign': 'apps/ios/scripts/install-autoresign.sh',
    'tunnel': 'bin/launchd-safe ensure',
    'tunnel-peer': 'bin/launchd-safe ensure',
    'hc-remote': 'heya computer sessions',
    'site-specific': 'bin/launchd-safe ensure',
  };
  const old = (suffix: string) => 'ai.pal.' + suffix;
  const labels = [...automatic, ...Object.keys(manual)].map(old);
  const running = new Set(labels);
  for (const label of labels) {
    // Some jobs were already registered when their plist disappeared.
    if (label !== old('standby-hc')) writeFileSync(join(root, label + '.plist'), label);
  }
  const unrelated = join(root, 'ai.heya.tunnel.plist');
  writeFileSync(unrelated, 'new');
  const warnings: string[] = [];
  const stopped: string[] = [];
  const options = { directory: root, uid: 42, unloadScript: '/fixture/launchd-safe',
    setupLabels: automatic.map(suffix => 'ai.heya.' + suffix),
    warn: (line: string) => warnings.push(line),
    run(argv: string[]) {
      if (argv[0] === '/bin/sh') {
        assert.equal(argv[2], 'unload');
        assert.equal(warnings.length, labels.length);
        assert.ok(running.delete(argv[3]!));
        stopped.push(argv[3]!);
        return { status: 0, stdout: '' };
      }
      return { status: argv[0] === 'launchctl' && running.has(argv[2]!.slice('gui/42/'.length)) ? 0 : 1, stdout: '' };
    },
  };
  assert.throws(() => removeLegacyLaunchAgents({ ...options, start: false }), /heya setup --start/);
  assert.deepEqual(stopped, []);
  assert.equal(removeLegacyLaunchAgents(options).watchdog, true);
  assert.equal(running.size, 0);
  assert.equal(stopped[0], old('watchdog'));
  assert.equal(stopped[1], old('peer-watchdog'));
  for (const [suffix, command] of Object.entries(manual)) {
    const warning = warnings.find(line => line.includes(`"${old(suffix)}"`));
    assert.ok(warning?.includes(command), suffix);
    assert.ok(warning?.includes(`"ai.heya.${suffix === 'herdr' ? 'hc' : suffix}"`), suffix);
  }
  for (const label of labels) {
    const path = join(root, label + '.plist');
    assert.equal(existsSync(path), false);
    if (label !== old('standby-hc')) assert.equal(readFileSync(path + '.retired', 'utf8'), label);
  }
  assert.equal(readFileSync(unrelated, 'utf8'), 'new');
  assert.equal(removeLegacyLaunchAgents(options).watchdog, true);
  assert.equal(stopped.length, labels.length);
});

test('peer watchdog is reinstalled using the existing renderer when its new daemon plist is present', t => {
  const root = temporary(t);
  const previous = 'ai.pal.peer-watchdog', current = 'ai.heya.peer-watchdog';
  const plist = join(root, current + '.plist');
  writeFileSync(join(root, previous + '.plist'), '<plist/>');
  writeFileSync(join(root, 'ai.heya.peer-daemon.plist'), '<plist/>');
  let stopped = false, started = false;
  const result = removeLegacyLaunchAgents({
    directory: root, uid: 42, unloadScript: '/fixture/launchd-safe', peerWatchdogSetup: 'render-fixture',
    warn: () => {},
    run(argv) {
      if (argv[0] === 'launchctl') {
        const loaded = argv[2] === `gui/42/${previous}` && !stopped || argv[2] === `gui/42/${current}` && started;
        return { status: loaded ? 0 : 1, stdout: '' };
      }
      if (argv[2] === 'unload') {
        assert.equal(argv[3], previous);
        stopped = true;
      } else if (argv[1] === '-c') {
        assert.deepEqual(argv, ['/bin/sh', '-c', 'render-fixture']);
        assert.equal(stopped, true);
        writeFileSync(plist, 'rendered');
      } else {
        assert.deepEqual(argv, ['/bin/sh', '/fixture/launchd-safe', 'ensure', current, plist]);
        assert.equal(readFileSync(plist, 'utf8'), 'rendered');
        started = true;
      }
      return { status: 0, stdout: '' };
    },
  });
  assert.equal(started, true);
  assert.equal(result.installFailed, false);
});

test('configured iOS renewal uses the current installer after unloading the old job', t => {
  const root = temporary(t);
  const label = 'ai.pal.ios-autoresign';
  const old = join(root, label + '.plist');
  const config = join(root, '续签 config.env'), state = join(root, '续签 state');
  writeFileSync(old, '<plist/>');
  writeFileSync(config, 'HEYA_IOS_TEAM_ID=TEST\nHEYA_IOS_DEVICES=TEST\nHEYA_IOS_BUNDLE_PREFIX=com.example.heya\n');
  let installed = false, running = true;
  const warnings: string[] = [];
  removeLegacyLaunchAgents({ directory: root, uid: 42, unloadScript: '/fixture/launchd-safe',
    warn: line => warnings.push(line),
    run(argv) {
      if (argv[0] === '/usr/bin/plutil') {
        const value = argv[2]?.endsWith('_CONFIG') ? config : argv[2]?.endsWith('_STATE') ? state : '';
        return { status: value ? 0 : 1, stdout: value + '\n' };
      }
      if (argv[0] === '/bin/sh') {
        assert.equal(argv[3], label);
        assert.match(warnings.join('\n'), /通过现有安装器换装/);
        running = false;
        return { status: 0, stdout: '' };
      }
      if (argv[0] === '/usr/bin/env') {
        assert.equal(running, false);
        assert.equal(existsSync(old), false);
        assert.deepEqual(argv.slice(1, 4), [`HEYA_IOS_CONFIG=${config}`, `HEYA_IOS_STATE=${state}`, '/bin/bash']);
        assert.match(argv[4]!, /apps\/ios\/scripts\/install-autoresign\.sh$/);
        assert.deepEqual(argv.slice(5), ['--label', 'ai.heya']);
        installed = true;
        return { status: 0, stdout: '' };
      }
      const loaded = running && argv[2] === `gui/42/${label}` || installed && argv[2] === 'gui/42/ai.heya.ios-autoresign';
      return { status: loaded ? 0 : 1, stdout: '' };
    },
  });
  assert.equal(installed, true);
});

test('Windows old task is stopped and removed before registering its replacement', async () => {
  const calls: string[] = [];
  const name = 'HeyaPal-example';
  const sid = 'S-1-5-21-123';
  const expected = windowsTaskDefinition('C:/fixture/state', sid, 'C:/fixture/node.exe', 'C:/fixture/bin/heya-bootstrap.mjs');
  let status: string | undefined = 'Running';
  let current: TaskInspection | null = null;
  const scheduler: TaskScheduler = {
    read: requested => requested === name
      ? (status ? { status, definition: { sid }, lastResult: 0 } : null)
      : current,
    stop(requested) { assert.equal(requested, name); calls.push('stop'); status = 'Ready'; },
    remove(requested) { assert.equal(requested, name); calls.push('remove'); status = undefined; },
    register(definition) {
      assert.equal(scheduler.read(name), null);
      assert.match(definition.name, /^ai\.heya\./);
      calls.push('register');
      current = { status: 'Ready', definition, lastResult: 0 };
    },
    enable: assert.fail,
    start(requested) {
      assert.equal(requested, expected.name);
      assert.ok(current);
      current.status = 'Running';
      calls.push('start');
    },
  };
  removeLegacyWindowsTasks(scheduler, sid, ['example']);
  removeLegacyWindowsTasks(scheduler, sid, ['example']);
  await installWindowsTask(expected, {
    scheduler, locked: action => action(), preflight: () => {},
    ready: async () => { assert.equal(scheduler.read(expected.name)?.status, 'Running'); },
  });
  assert.deepEqual(calls, ['stop', 'remove', 'register', 'start']);

});

test('Windows cleanup handles both state-path task keys and rejects another user’s task', () => {
  const sid = 'S-1-5-21-123';
  const jobs = new Map([
    ['HeyaPal-default', { sid, status: 'Queued' }],
    ['HeyaPal-previous', { sid, status: 'Ready' }],
    ['HeyaPal-unrelated', { sid: sid + '4', status: 'Running' }],
  ]);
  const calls: string[] = [];
  const scheduler: TaskScheduler = {
    read(name) {
      const job = jobs.get(name);
      return job ? { definition: { sid: job.sid }, status: job.status, lastResult: 0 } : null;
    },
    stop(name) { calls.push('stop ' + name); jobs.get(name)!.status = 'Ready'; },
    remove(name) { calls.push('remove ' + name); jobs.delete(name); },
    register: assert.fail, enable: assert.fail, start: assert.fail,
  };
  removeLegacyWindowsTasks(scheduler, sid, ['default', 'previous', 'default']);
  assert.deepEqual(calls, ['stop HeyaPal-default', 'remove HeyaPal-default', 'remove HeyaPal-previous']);
  assert.throws(() => removeLegacyWindowsTasks(scheduler, sid, ['unrelated']), /当前用户不一致/);
  assert.equal(jobs.get('HeyaPal-unrelated')?.status, 'Running');
});

test('old command forwards arguments and exit status to the new CLI', { skip: process.platform === 'win32' }, t => {
  const root = temporary(t);
  const options = { env: { HOME: root, PATH: process.env.PATH, HEYA_NODE: process.execPath }, encoding: 'utf8' as const };
  for (const args of [['help', 'json'], ['not-a-command']]) {
    const old = spawnSync('bin/pal', args, options);
    const current = spawnSync('bin/heya', args, options);
    assert.equal(old.status, current.status);
    assert.equal(old.stdout, current.stdout);
    assert.match(old.stderr, /pal 已弃用/);
  }
});

test('the launcher can start from an old Node path without node on PATH', { skip: process.platform === 'win32' }, t => {
  const root = temporary(t);
  const result = spawnSync('bin/heya', ['--version'], {
    env: { HOME: root, PATH: '/usr/bin:/bin', [oldEnv('NODE')]: process.execPath }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\d+\.\d+\.\d+\n$/);
  assert.match(result.stderr, /弃用.*HEYA_/);
});
