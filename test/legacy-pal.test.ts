import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { test, type TestContext } from 'node:test';
import { guardLegacyWindowsTasks, migrateEnvironment, migrateStateHome, removeLegacyLaunchAgents, removeLegacyWindowsTasks } from '../src/platform/legacy-brand.ts';
import { installWindowsTask } from '../src/daemon/windows-service.ts';
import { windowsTaskDefinition, type TaskInspection, type TaskScheduler } from '../src/platform/windows-task.ts';
import { EMPTY_MANIFEST, launchAgents, setup } from '../src/setup/index.ts';

function temporary(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'heya-transition-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const oldEnv = (suffix: string) => ['PAL', suffix].join('_');

function fakeLaunchctl(root: string): string {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh
case "$1:$2" in
  print:gui/*/*) test -f "$HOME/${'$'}{2##*/}";;
  print:gui/*) for file in "$HOME"/ai.pal.*; do
      [ ! -f "$file" ] || printf '0 0 %s\n' "${'$'}{file##*/}"
    done;;
  *) exit 98;;
esac
`, { mode: 0o700 });
  return bin;
}

test('status waits for setup while an old plist or a registered job remains', { skip: process.platform !== 'darwin' }, t => {
  const root = temporary(t);
  const source = join(root, '.pal'), destination = join(root, '.heya');
  const agents = join(root, 'Library', 'LaunchAgents');
  mkdirSync(source);
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(source, 'pal.db'), 'legacy');
  const path = fakeLaunchctl(root);
  for (const entry of [join(agents, 'ai.pal.watchdog.plist'), join(root, 'ai.pal.custom')]) {
    writeFileSync(entry, '');
    const result = spawnSync(process.execPath, ['src/cli.ts', 'status'], {
      env: { HOME: root, PATH: path + ':/usr/bin:/bin' }, encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /请运行 heya setup --start/);
    assert.equal(readFileSync(join(source, 'pal.db'), 'utf8'), 'legacy');
    assert.equal(existsSync(destination), false);
    assert.ok(existsSync(entry));
    rmSync(entry);
  }
});

test('first CLI run moves the old home and its database files', { skip: process.platform === 'win32' }, t => {
  const root = temporary(t);
  const source = join(root, '.pal');
  const target = join(root, '.heya');
  mkdirSync(source);
  writeFileSync(join(source, 'pal.db'), 'database');
  writeFileSync(join(source, 'pal.db-wal'), 'wal');
  writeFileSync(join(source, 'pal-archive.db'), 'archive');
  writeFileSync(join(source, 'config.json'), readFileSync('deploy/config.app-only.example.json'));
  const result = spawnSync(process.execPath, ['src/cli.ts', 'status', '--json'], {
    env: { HOME: root, PATH: fakeLaunchctl(root) + ':/usr/bin:/bin', [oldEnv('HOME')]: source + '/' }, encoding: 'utf8',
  });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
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
  const warnings: string[] = [];
  migrateStateHome(target + '/', {}, root, false, line => warnings.push(line));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /同时存在.*正在使用.*核对并备份/);
  assert.ok(warnings[0]!.includes(source) && warnings[0]!.includes(target));
  assert.equal(readFileSync(join(source, 'pal.db'), 'utf8'), 'legacy');
  assert.equal(readFileSync(join(target, 'heya.db'), 'utf8'), 'current');
  const custom = join(root, 'custom');
  migrateStateHome(custom, {}, root, false, line => warnings.push(line));
  assert.match(warnings[1]!, /正在使用 .*custom/);
});

test('moving state rewrites both config files and keeps their original bytes', t => {
  const root = temporary(t), old = join(root, '.pal'), current = join(root, '.heya');
  mkdirSync(old);
  const oldPath = realpathSync(old);
  for (const name of ['config.json', 'standby.json']) {
    writeFileSync(join(old, name), JSON.stringify({ tool: oldPath + '/tool', other: oldPath + '-other/tool' }, null, 2) + '\n');
  }
  const original = readFileSync(join(old, 'config.json'), 'utf8');
  migrateStateHome(current + '/', {}, root, false);
  migrateStateHome(current, {}, root, false);
  for (const name of ['config.json', 'standby.json']) {
    assert.equal(readFileSync(join(current, name + '.pre-heya'), 'utf8'), original);
    assert.equal(readFileSync(join(current, name), 'utf8'), original.replace(oldPath + '/tool', realpathSync(current) + '/tool'));
  }
});

test('moving state rewrites overlapping old path spellings once', { skip: process.platform === 'win32' }, t => {
  const root = realpathSync(temporary(t));
  const alias = join(root, 'alias');
  const resolved = join(root, 'resolved', alias);
  mkdirSync(resolved, { recursive: true });
  symlinkSync(resolved, alias, 'dir');
  const old = join(alias, '.pal'), current = join(alias, '.heya');
  const resolvedOld = join(resolved, '.pal'), resolvedCurrent = join(resolved, '.heya');
  assert.ok(resolvedOld.endsWith(old));
  mkdirSync(old);
  const other = join(root, 'other', old) + '/tool';
  writeFileSync(join(old, 'config.json'), JSON.stringify({
    short: old + '/tool',
    long: resolvedOld + '/tool',
    command: `run --one=${old}/tool --two "${resolvedOld}/tool"`,
    other,
  }));

  migrateStateHome(current, {}, alias, false);

  assert.deepEqual(JSON.parse(readFileSync(join(current, 'config.json'), 'utf8')), {
    short: resolvedCurrent + '/tool',
    long: resolvedCurrent + '/tool',
    command: `run --one=${resolvedCurrent}/tool --two "${resolvedCurrent}/tool"`,
    other,
  });
});

test('home aliases compare equal and differing old and new overrides warn', { skip: process.platform === 'win32' }, t => {
  const root = temporary(t), old = join(root, '.pal'), alias = join(root, 'alias');
  mkdirSync(old);
  symlinkSync(old, alias, 'dir');
  const warnings: string[] = [];
  const warn = (line: string) => warnings.push(line);
  migrateEnvironment({ PAL_HOME: old + '/', HEYA_HOME: alias }, warn);
  assert.deepEqual(warnings, []);
  const env = { PAL_HOME: alias, HEYA_HOME: join(root, '.heya') };
  migrateEnvironment(env, warn);
  assert.deepEqual(env, { HEYA_HOME: join(root, '.heya') });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /PAL_HOME.*HEYA_HOME.*不同目录.*使用 HEYA_HOME/);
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
  const source = join(root, '.pal'), state = join(root, '.heya');
  mkdirSync(source);
  writeFileSync(join(source, 'config.json'), readFileSync('deploy/config.app-only.example.json'));
  writeFileSync(old, '<plist/>');
  const mainJobs = ['watchdog', 'daemon', 'relay', 'hc', 'deploy', 'merge'].map(suffix => 'ai.heya.' + suffix);
  const config = JSON.parse(readFileSync(join(source, 'config.json'), 'utf8'));
  config.deploy = { host: 'primary', peer: 'peer' };
  config.agentCatalogVersion = 1;
  config.agents = { codex: { label: 'Test', runner: 'codex', accounts: { main: {
    label: 'Main', private: true, cost: 'subscription', models: [{ id: 'fixture', label: 'Fixture' }],
  } } } };
  writeFileSync(join(source, 'config.json'), JSON.stringify(config));
  const db = new DatabaseSync(join(source, 'pal.db'));
  db.exec(`CREATE TABLE migration_state (key TEXT, value TEXT);
    INSERT INTO migration_state VALUES ('agent-catalog-cutover-v1', 'done');
    CREATE TABLE agent_choice (key TEXT, value TEXT);
    INSERT INTO agent_choice VALUES ('main', 'codex/main:fixture');
    CREATE TABLE metadata (key TEXT, value TEXT);`);
  db.close();
  const machine = { home: root, heyaHome: state, launchAgents: root, manifest: EMPTY_MANIFEST, uid: 42, user: 'test' };
  writeFileSync(join(root, 'ai.pal.watchdog.plist'), '<plist/>');
  let running = true, fail = true;
  const started = new Set<string>();
  const options = {
    directory: root, uid: 42, unloadScript: '/fixture/launchd-safe', warn: () => {},
    run(argv: string[]) {
      if (argv[0] === '/bin/sh' && argv[2] === 'reload') {
        assert.equal(running, false);
        assert.equal(existsSync(source), false);
        renameSync(argv[5]!, argv[4]!);
        return { status: 0, stdout: '' };
      }
      if (argv[0] === '/bin/sh' && argv[2] === 'ensure') {
        assert.equal(running, false);
        assert.equal(existsSync(old), false);
        started.add(argv[3]!);
        return { status: 0, stdout: 'started' };
      }
      if (argv[0] === '/bin/sh') {
        assert.deepEqual(argv.slice(0, 3), ['/bin/sh', '/fixture/launchd-safe', 'unload']);
        assert.ok([oldLabel, 'ai.pal.watchdog'].includes(argv[3]!));
        assert.equal(existsSync(source), true);
        assert.equal(existsSync(state), false);
        if (!fail && argv[3] === oldLabel) running = false;
        return { status: fail ? 1 : 0, stdout: '' };
      }
      return { status: argv[0] === 'plutil' || (running && argv[2] === `gui/42/${oldLabel}`) ? 0 : 1, stdout: '' };
    },
  };
  const setupLabels = [...launchAgents({ ...machine, heyaHome: source, run: options.run }).map(job => job.label), 'ai.heya.watchdog'];
  assert.deepEqual(new Set(setupLabels), new Set(mainJobs));
  const migration = { ...options, setupLabels };
  assert.throws(() => removeLegacyLaunchAgents(migration), /未停止/);
  assert.ok(existsSync(old));
  fail = false;
  const { watchdog } = removeLegacyLaunchAgents(migration);
  migrateStateHome(state, {}, root, false);
  assert.ok(existsSync(join(state, 'heya.db')));
  assert.equal(running, false);
  assert.equal(existsSync(old), false);
  removeLegacyLaunchAgents(migration);
  setup({ ...machine, run: options.run },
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

test('iOS renewal with legacy signing keys uses the current installer after unloading the old job', t => {
  const root = temporary(t);
  const label = 'ai.pal.ios-autoresign';
  const old = join(root, label + '.plist');
  const config = join(root, '续签 config.env'), state = join(root, '续签 state');
  writeFileSync(old, '<plist/>');
  writeFileSync(config, 'PAL_IOS_TEAM_ID=TEST\nPAL_IOS_DEVICES=TEST\nPAL_IOS_BUNDLE_PREFIX=com.example.heya\n');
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

test('custom and explicitly selected legacy state wait for the old launch agent', { skip: process.platform !== 'darwin' }, t => {
  const root = temporary(t);
  const bin = fakeLaunchctl(root);
  writeFileSync(join(root, 'ai.pal.watchdog'), '');
  for (const name of ['custom', '.pal']) {
    const source = join(root, name);
    mkdirSync(source);
    writeFileSync(join(source, 'pal-archive.db'), 'legacy');
    const result = spawnSync(process.execPath, ['src/cli.ts', 'status'], {
      env: { HOME: root, PATH: bin + ':/usr/bin:/bin', HEYA_HOME: source }, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /请运行 heya setup --start/);
    assert.ok(existsSync(join(source, 'pal-archive.db')));
  }
});

test('setup detects database and configuration conflicts before invoking launchctl', { skip: process.platform !== 'darwin' }, t => {
  const root = temporary(t);
  const source = join(root, '.pal');
  mkdirSync(source);
  const bin = fakeLaunchctl(root);
  writeFileSync(join(bin, 'launchctl'), '#!/bin/sh\ntouch "$HOME/invoked"\nexit 98\n', { mode: 0o700 });
  writeFileSync(join(source, 'pal.db'), 'legacy');
  const run = () => spawnSync(process.execPath, ['src/cli.ts', 'setup', '--start'], {
    env: { HOME: root, PATH: bin + ':/usr/bin:/bin' }, encoding: 'utf8',
  });
  writeFileSync(join(source, 'heya.db'), 'current');
  assert.match(run().stderr, /新旧状态库文件同时存在/);
  rmSync(join(source, 'heya.db'));
  writeFileSync(join(source, 'config.json'), '{"data":"~/.pal/data"}');
  writeFileSync(join(source, 'config.json.pre-heya'), 'different');
  assert.match(run().stderr, /迁移配置备份已存在/);
  mkdirSync(join(root, '.heya'));
  assert.match(run().stderr, /新状态目录已存在/);
  assert.equal(existsSync(join(root, 'invoked')), false);
  assert.equal(existsSync(join(source, 'heya.db')), false);
  assert.equal(existsSync(join(source, 'daemon.lock')), false);
});

test('moving the default state renames the symlink itself', { skip: process.platform === 'win32' }, t => {
  const root = temporary(t);
  const source = join(root, '.pal'), target = join(root, '.heya');
  mkdirSync(join(root, 'data'));
  symlinkSync('data', source, 'dir');
  writeFileSync(join(source, 'pal.db'), 'state');
  migrateStateHome(target, {}, root, false);
  assert.equal(existsSync(source), false);
  assert.equal(readlinkSync(target), 'data');
  assert.equal(readFileSync(join(root, 'data', 'heya.db'), 'utf8'), 'state');
});

test('migrates standby labels and moves the standby directory; preserves existing destination', t => {
  for (const conflict of [false, true]) {
    const root = temporary(t);
    const source = join(root, '.pal'), target = join(root, '.heya');
    const oldStandby = join(root, '.pal-standby'), newStandby = join(root, '.heya-standby');
    mkdirSync(source);
    mkdirSync(oldStandby);
    if (conflict) mkdirSync(newStandby);
    writeFileSync(join(oldStandby, 'marker'), 'standby');
    const original = JSON.stringify({ stop: ['ai.pal.herdr', 'ai.heya.daemon'], start: ['ai.pal.tunnel'], host: 'ai.pal.example' });
    writeFileSync(join(source, 'standby.json'), original);
    const warnings: string[] = [];
    migrateStateHome(target, {}, root, false, line => warnings.push(line));
    assert.deepEqual(JSON.parse(readFileSync(join(target, 'standby.json'), 'utf8')), {
      stop: ['ai.heya.hc', 'ai.heya.daemon'], start: ['ai.heya.tunnel'], host: 'ai.pal.example',
    });
    assert.equal(readFileSync(join(target, 'standby.json.pre-heya'), 'utf8'), original);
    assert.equal(existsSync(oldStandby), conflict);
    assert.equal(readFileSync(join(conflict ? oldStandby : newStandby, 'marker'), 'utf8'), 'standby');
    assert.equal(warnings.some(line => line.includes('新目录 ~/.heya-standby')), conflict);
  }
});

test('Windows directory migration keeps the lock outside and rolls back all databases on access failures', t => {
  for (const code of ['EPERM', 'EACCES']) {
    const root = temporary(t);
    const source = join(root, '.pal'), target = join(root, '.heya');
    mkdirSync(source);
    const files = ['pal.db', 'pal.db-wal', 'pal.db-shm', 'pal.db-journal', 'pal-archive.db'];
    for (const name of files) writeFileSync(join(source, name), name);
    const original = Object.assign(new Error('injected rename failure'), { code });
    assert.throws(() => migrateStateHome(target, {}, root, true, assert.fail, {
      paths: posix,
      rename(from, to) {
        if (from === source) {
          assert.ok(existsSync(join(root, 'migrate.lock')));
          assert.equal(existsSync(join(source, 'daemon.lock')), false);
          throw original;
        }
        renameSync(from, to);
      },
    }), error => error instanceof Error && error.cause === original && /关闭占用目录的进程并检查权限/.test(error.message));
    assert.equal(existsSync(target), false);
    for (const name of files) assert.equal(readFileSync(join(source, name), 'utf8'), name);
    migrateStateHome(target, {}, root, true, assert.fail, { paths: posix });
    for (const name of files) assert.equal(readFileSync(join(target, name.replace(/^pal/, 'heya')), 'utf8'), name);
  }
});

test('a failed WAL rename restores the preceding database rename', t => {
  const root = temporary(t);
  const source = join(root, '.pal'), target = join(root, '.heya');
  mkdirSync(source);
  writeFileSync(join(source, 'pal.db'), 'db');
  writeFileSync(join(source, 'pal.db-wal'), 'wal');
  const failure = new Error('rename WAL failed');
  assert.throws(() => migrateStateHome(target, {}, root, true, assert.fail, {
    paths: posix,
    rename(from, to) {
      if (from.endsWith('pal.db-wal')) throw failure;
      renameSync(from, to);
    },
  }), error => error === failure);
  assert.equal(readFileSync(join(source, 'pal.db'), 'utf8'), 'db');
  assert.equal(readFileSync(join(source, 'pal.db-wal'), 'utf8'), 'wal');
  assert.equal(existsSync(join(source, 'heya.db')), false);
  assert.equal(existsSync(target), false);
});

test('failed config restoration still rolls back the directory and preserves the original error and backup', t => {
  const root = temporary(t);
  const source = join(root, '.pal'), target = join(root, '.heya');
  mkdirSync(source);
  writeFileSync(join(source, 'pal.db'), 'state');
  const config = '{"dir":"~/.pal/data"}';
  writeFileSync(join(source, 'config.json'), config);
  const failure = new Error('write failed'), warnings: string[] = [];
  let writes = 0;
  assert.throws(() => migrateStateHome(target, {}, root, false, line => warnings.push(line), {
    writeConfig() { throw ++writes === 1 ? failure : new Error('restore failed'); },
  }), error => error === failure);
  assert.equal(writes, 2);
  assert.equal(existsSync(target), false);
  assert.equal(readFileSync(join(source, 'pal.db'), 'utf8'), 'state');
  assert.equal(readFileSync(join(source, 'config.json.pre-heya'), 'utf8'), config);
  assert.match(warnings.join('\n'), /部分迁移回滚失败/);
});

test('config paths include exact and tilde forms and are case insensitive on Windows', t => {
  for (const windows of [false, true]) {
    const root = realpathSync(temporary(t));
    const source = join(root, '.pal'), target = join(root, '.heya');
    mkdirSync(source);
    const spelling = windows ? source.toUpperCase() : source;
    const slash = spelling.replaceAll('/', '\\');
    writeFileSync(join(source, 'config.json'), JSON.stringify({
      exact: spelling, quoted: 'run "' + spelling + '"', end: 'run ' + spelling, nested: spelling + '/data',
      unique: spelling + '-other', tilde: '~/.pal/data',
      backslash: windows ? slash + '\\child' : 'unused',
    }));
    migrateStateHome(target, {}, root, windows, assert.fail, { paths: posix });
    assert.deepEqual(JSON.parse(readFileSync(join(target, 'config.json'), 'utf8')), {
      exact: target, quoted: 'run "' + target + '"', end: 'run ' + target, nested: target + '/data',
      unique: spelling + '-other', tilde: '~/.heya/data',
      backslash: windows ? target.replaceAll('/', '\\') + '\\child' : 'unused',
    });
  }
});

test('Windows guard rejects an installed old task even when it is idle', () => {
  const read: TaskScheduler['read'] = name => name === 'HeyaPal-legacy'
    ? { status: 'Ready', definition: {}, lastResult: 0 } : null;
  const scheduler = { read, stop: assert.fail, remove: assert.fail, register: assert.fail, enable: assert.fail, start: assert.fail };
  guardLegacyWindowsTasks(scheduler, ['missing']);
  assert.throws(() => guardLegacyWindowsTasks(scheduler, ['missing', 'legacy']), /heya service install/);
});

test('setup reports how to restore retired plists when the post-stop migration fails', { skip: process.platform !== 'darwin' }, t => {
  const root = temporary(t);
  const source = join(root, '.pal'), destination = join(root, '.heya');
  const agents = join(root, 'Library', 'LaunchAgents');
  mkdirSync(source);
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(source, 'pal.db'), 'legacy');
  const plist = join(agents, 'ai.pal.daemon.plist');
  writeFileSync(plist, 'legacy plist');
  const bin = fakeLaunchctl(root);
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh
case "$1" in
  print) case "$2" in */ai.pal.daemon) test ! -d "$HOME/.heya";; *) exit 1;; esac;;
  bootout) mkdir -p "$HOME/.heya";;
  *) exit 98;;
esac
`);
  // Simulate a target created after the preflight but before the move.
  // The locked migration must see the target and refuse to replace it.
  const result = spawnSync(process.execPath, ['src/cli.ts', 'setup', '--start'], {
    env: { HOME: root, PATH: bin + ':/usr/bin:/bin', LAUNCHD_SAFE_LAUNCHCTL: join(bin, 'launchctl') },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /旧 LaunchAgent 已停.*\.plist\.retired/);
  assert.match(result.stderr, /新状态目录已存在/);
  assert.equal(readFileSync(plist + '.retired', 'utf8'), 'legacy plist');
  assert.equal(readFileSync(join(source, 'pal.db'), 'utf8'), 'legacy');
  assert.deepEqual(readdirSync(destination), []);
});
