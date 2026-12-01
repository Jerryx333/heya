import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { checkoutProblems, renderCheckout } from '../src/daemon/checkout.ts';
import { waitFor } from './prelaunch-helpers.ts';
import { associate, associateAgents, HEYA_BUNDLE_ID, heyaApp, launchdNode, renderHcLaunchAgent, renderLaunchAgent, stableNode } from '../src/daemon/launchd.ts';

function parsePlist(plist: string, home: string) {
  const path = join(home, 'test.plist');
  writeFileSync(path, plist);
  const lint = spawnSync('plutil', ['-lint', path], { encoding: 'utf8' });
  assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  const json = spawnSync('plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' });
  assert.equal(json.status, 0, json.stderr);
  return JSON.parse(json.stdout);
}

test('launchd: XML metacharacters round-trip in every supplied path', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-&<>"\'-'));
  try {
    const node = '/node &<>"\'/bin/node', cli = '/repo &<>"\'/src/cli.ts';
    const plist = renderLaunchAgent(home, node, cli);
    assert.ok(plist.includes('&amp;&lt;&gt;&quot;&apos;'));
    const parsed = parsePlist(plist, home);
    assert.equal(parsed.Label, 'ai.heya.daemon');
    assert.deepEqual(parsed.ProgramArguments, [node, cli, 'daemon']);
    assert.equal(parsed.RunAtLoad, true);
    assert.deepEqual(parsed.KeepAlive, { SuccessfulExit: false });
    assert.equal(parsed.ThrottleInterval, 10);
    assert.deepEqual(parsed.EnvironmentVariables, {
      HEYA_HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
      NODE_COMPILE_CACHE: join(homedir(), 'Library/Caches/heya/node-compile-cache'),
    });
    assert.equal(parsed.WorkingDirectory, home);
    assert.equal(parsed.StandardOutPath, join(home, 'logs', 'daemon.out.log'));
    assert.equal(parsed.StandardErrorPath, join(home, 'logs', 'daemon.err.log'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd: Homebrew Cellar node renders as the stable bin/ link only when it points there', () => {
  const prefix = realpathSync(mkdtempSync(join(tmpdir(), 'heya-launchd-brew-')));
  try {
    const cellar = join(prefix, 'Cellar', 'node', '26.12.1', 'bin', 'node');
    const older = join(prefix, 'Cellar', 'node', '26.11.0', 'bin', 'node');
    for (const file of [cellar, older]) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, ''); }
    mkdirSync(join(prefix, 'bin'));
    symlinkSync('../Cellar/node/26.12.1/bin/node', join(prefix, 'bin', 'node'));
    assert.equal(stableNode(cellar), join(prefix, 'bin', 'node'));
    assert.equal(stableNode(older), older, 'bin/node points at another version');
    assert.equal(stableNode('/usr/local/bin/node'), '/usr/local/bin/node');
    rmSync(join(prefix, 'bin', 'node'));
    assert.equal(stableNode(cellar), cellar, 'no bin/ link');
  } finally { rmSync(prefix, { recursive: true, force: true }); }
});

test('launchd rejects shell-local Node and retains an executable from the installed label', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-shell-node-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const node = join(home, 'stable & custom', 'node');
  const shell = join(home, 'fnm_multishells/123_456/bin/node');
  for (const file of [node, shell]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  }
  const options = { agents: home, executable: shell, stablePaths: [] };
  assert.throws(() => launchdNode('ai.heya.daemon', options), /fnm_multishells.*launchd.node/);
  const symlink = join(home, 'node-link');
  symlinkSync(shell, symlink);
  assert.throws(() => launchdNode('ai.heya.daemon', { ...options, configured: symlink }), /稳定 Node/);
  assert.equal(launchdNode('ai.heya.daemon', { ...options, stablePaths: [node] }), node);
  assert.throws(() => launchdNode('ai.heya.daemon', { ...options, configured: shell }), /稳定 Node/);
  assert.equal(launchdNode('ai.heya.daemon', { ...options, configured: node }), node);
  const file = join(home, 'ai.heya.daemon.plist');
  writeFileSync(file, renderLaunchAgent(home, node, '/repo/src/cli.ts'));
  assert.equal(launchdNode('ai.heya.daemon', options), node);
  assert.throws(() => launchdNode('ai.heya.daemon', { ...options, configured: '/missing/node' }), /launchd.node.*稳定 Node/);
  assert.throws(() => launchdNode('ai.heya.relay', options), /fnm_multishells/);
  chmodSync(node, 0o644);
  assert.throws(() => launchdNode('ai.heya.daemon', options), /fnm_multishells/);
  writeFileSync(file, renderLaunchAgent(home, shell, '/repo/src/cli.ts'));
  assert.throws(() => launchdNode('ai.heya.daemon', options), /fnm_multishells/);
});

test('launchd: CLI resolves relative HEYA_HOME, uses stable Node and only prints', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-cli-'));
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const fakeSecret = 'fake-launchd-secret-41b7';
  try {
    const result = spawnSync(process.execPath, [cli, 'launchd', 'render'], {
      cwd: home, env: { ...process.env, HOME: home, HEYA_HOME: './data &<>"\'', HEYA_TEST_KEY: fakeSecret }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.ok(!(result.stdout + result.stderr).includes(fakeSecret));
    assert.deepEqual(readdirSync(home), [], 'render must not create directories, config or databases');
    const parsed = parsePlist(result.stdout, home);
    const expectedHome = resolve(realpathSync(home), './data &<>"\'');
    assert.deepEqual(parsed.ProgramArguments, [launchdNode('ai.heya.daemon', { agents: home }), cli, 'daemon']);
    assert.equal(parsed.EnvironmentVariables.HEYA_HOME, expectedHome);
    assert.equal(parsed.WorkingDirectory, expectedHome);
    assert.equal(parsed.StandardOutPath, join(expectedHome, 'logs', 'daemon.out.log'));
    assert.equal(parsed.StandardErrorPath, join(expectedHome, 'logs', 'daemon.err.log'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});


function fileConfig(home: string) {
  return { model: { provider: 'faux', responses: ['ok'] },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'inbox'), outbox: join(home, 'outbox') } };
}

test('I4 launchd render rejects file transport with a diagnostic and no template', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-file-'));
  const secret = 'fake-file-config-secret-459';
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...fileConfig(home), ignoredSecret: secret }));
    const result = spawnSync(process.execPath, ['src/cli.ts', 'launchd', 'render'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, HOME: home, HEYA_HOME: home }, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /file 传输仅用于测试/);
    assert.ok(!(result.stdout + result.stderr).includes(secret));
    assert.deepEqual(readdirSync(home), ['config.json']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('I4 file daemon warns once and the production startup check still reports a dirty checkout', { timeout: 15000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-daemon-file-'));
  let child: ReturnType<typeof spawn> | undefined;
  const secret = 'fake-file-daemon-secret-351';
  const issues = await checkoutProblems(fileURLToPath(new URL('..', import.meta.url)));
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify(fileConfig(home)));
    child = spawn(process.execPath, ['src/cli.ts', 'daemon'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_ENV: undefined, HEYA_HOME: home, HEYA_TEST_KEY: secret },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '', stdout = '';
    child.stderr!.on('data', chunk => { stderr += chunk; });
    child.stdout!.on('data', chunk => { stdout += chunk; });
    const closed = new Promise<number | null>((resolve, reject) => {
      child!.once('error', reject); child!.once('close', resolve);
    });
    const deadline = Date.now() + 5000;
    while (!stderr.includes('file 传输仅用于测试') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(stderr, /file 传输仅用于测试/);
    await waitFor(() => {
      try {
        const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
        try {
          const started = !!db.prepare("SELECT value FROM metadata WHERE key='storage'").get();
          return started && (!issues.length || !!db.prepare("SELECT 1 FROM local_alerts WHERE key='heya-daemon-checkout'").get());
        } finally { db.close(); }
      } catch { return false; }
    }, 5000);
    child.kill('SIGTERM');
    assert.equal(await closed, 0, stderr);
    if (issues.length) assert.match(stderr, /heya 后台的代码目录有改动/);
    assert.equal(stderr.split('file 传输仅用于测试').length - 1, 1);
    assert.ok(!(stdout + stderr).includes(secret));
  } finally { child?.kill('SIGKILL'); rmSync(home, { recursive: true, force: true }); }
});

function renderWith(home: string, config: unknown) {
  writeFileSync(join(home, 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  return spawnSync(process.execPath, ['src/cli.ts', 'launchd', 'render'], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, HOME: home, HEYA_HOME: home }, encoding: 'utf8',
  });
}

test('launchd: PATH defaults without config or launchd.path and follows a configured value', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-path-'));
  const defaultPath = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin';
  try {
    assert.equal(parsePlist(renderLaunchAgent(home, '/node', '/cli.ts', '/a b:/c&d'), home).EnvironmentVariables.PATH, '/a b:/c&d');
    const bare = spawnSync(process.execPath, ['src/cli.ts', 'launchd', 'render'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, HOME: home, HEYA_HOME: home }, encoding: 'utf8',
    });
    assert.equal(bare.status, 0, bare.stderr);
    assert.equal(parsePlist(bare.stdout, home).EnvironmentVariables.PATH, defaultPath);
    const config = { model: { provider: 'faux', responses: ['ok'] },
      discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'FAKE_TOKEN' } };
    for (const [launchd, expected] of [[undefined, defaultPath], [{}, defaultPath], [{ path: '/opt/x &<>' }, '/opt/x &<>'],
      [{ path: '/Users/me/.local/bin:/usr/bin' }, '/Users/me/.local/bin:/usr/bin']] as const) {
      const result = renderWith(home, { ...config, launchd });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(parsePlist(result.stdout, home).EnvironmentVariables.PATH, expected);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd CLI prefers launchd.node over the Node already installed for that label', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-node-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agents = join(home, 'Library', 'LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const configured = join(home, 'configured-node'), installed = join(home, 'installed-node');
  for (const file of [configured, installed]) writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  const config = { model: { provider: 'faux', responses: ['ok'] },
    discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'FAKE_TOKEN' }, launchd: { node: configured } };
  const render = () => {
    const result = renderWith(home, config);
    assert.equal(result.status, 0, result.stderr);
    return parsePlist(result.stdout, home).ProgramArguments[0];
  };
  assert.equal(render(), configured);
  writeFileSync(join(agents, 'ai.heya.daemon.plist'), renderLaunchAgent(home, installed, '/repo/src/cli.ts'));
  assert.equal(render(), configured);
  assert.equal(launchdNode('ai.heya.daemon', { agents }), installed);
  for (const subdir of ['.local/share/mise/installs', '.local/share/mise/shims', '.asdf/installs', '.asdf/shims', '.volta/tools', '.nodenv/versions', 'n/versions']) {
    const dir = join(home, subdir);
    mkdirSync(dir, { recursive: true });
    const node = join(dir, 'node');
    writeFileSync(node, '#!/bin/sh\n', { mode: 0o755 });
    const link = join(home, 'linked-node');
    symlinkSync(node, link);
    for (const configured of [node, link]) {
      assert.throws(() => launchdNode('ai.heya.daemon', { agents, configured }), /可执行的稳定 Node/);
    }
    rmSync(link);
  }
});

test('launchd: invalid launchd.path is an Invalid config without template or other config values', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-bad-path-'));
  const secret = 'fake-launchd-path-secret-8830';
  try {
    const config = { model: { provider: 'faux', responses: [secret] }, instructions: secret,
      discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'FAKE_TOKEN' } };
    for (const launchd of [{ path: '' }, { path: 'bin:/usr/bin' }, { path: '/bin::/usr/bin' }, { path: '/bin:' },
      { path: ':/bin' }, { path: '/bin\n/usr/bin' }, { path: '/bin\0' }, { path: 42 }, { path: ['/bin'] }, { path: null },
      { path: '/' + 'x'.repeat(4096) }, '/bin', ['/bin'], null]) {
      const result = renderWith(home, { ...config, launchd });
      assert.equal(result.status, 1, JSON.stringify(launchd));
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^Invalid config: launchd(\.path)? must be /);
      assert.ok(!result.stderr.includes(secret));
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd: the herdr-core server runs under env -i with only the allowed variables', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-hc-&<>-'));
  try {
    const plist = renderHcLaunchAgent(home, {
      hcBin: '/opt/x &<>/herdr-core', session: 'heya', path: '/a/bin:/usr/bin',
      user: 'u', homeDir: '/Users/u &', shell: '/bin/zsh', lang: 'zh_CN.UTF-8',
    });
    const parsed = parsePlist(plist, home);
    assert.equal(parsed.Label, 'ai.heya.hc');
    assert.deepEqual(parsed.ProgramArguments, ['/usr/bin/env', '-i', 'HOME=/Users/u &', 'USER=u', 'LOGNAME=u',
      'SHELL=/bin/zsh', 'LANG=zh_CN.UTF-8', 'TERM=xterm-256color', 'PATH=/a/bin:/usr/bin', 'HC_SESSION=heya',
      '/opt/x &<>/herdr-core', 'serve']);
    assert.equal(parsed.EnvironmentVariables, undefined);
    assert.equal(parsed.RunAtLoad, true);
    assert.deepEqual(parsed.KeepAlive, { SuccessfulExit: false });
    assert.equal(parsed.WorkingDirectory, '/Users/u &');
    assert.equal(parsed.StandardOutPath, join(home, 'logs', 'hc.out.log'));
    assert.equal(parsed.StandardErrorPath, join(home, 'logs', 'hc.err.log'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd: herdr-core runs its core in the foreground under env -i', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-hc-'));
  try {
    const parsed = parsePlist(renderHcLaunchAgent(home, { hcBin: '/opt/hc', session: 'heya', path: '/a/bin:/usr/bin',
      user: 'u', homeDir: '/Users/u', shell: '/bin/zsh', lang: 'en_US.UTF-8' }), home);
    assert.equal(parsed.Label, 'ai.heya.hc');
    assert.deepEqual(parsed.ProgramArguments, ['/usr/bin/env', '-i', 'HOME=/Users/u', 'USER=u', 'LOGNAME=u',
      'SHELL=/bin/zsh', 'LANG=en_US.UTF-8', 'TERM=xterm-256color', 'PATH=/a/bin:/usr/bin', 'HC_SESSION=heya', '/opt/hc', 'serve']);
    assert.deepEqual(parsed.KeepAlive, { SuccessfulExit: false });
    assert.equal(parsed.StandardOutPath, join(home, 'logs', 'hc.out.log'));
    assert.equal(parsed.StandardErrorPath, join(home, 'logs', 'hc.err.log'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd: CLI renders herdr-core from agent and launchd config, defaults without agent', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-hc-cli-'));
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const render = () => {
    const result = spawnSync(process.execPath, [cli, 'launchd', 'render', 'hc'], {
      cwd: home, env: { ...process.env, HEYA_HOME: home, LANG: 'C' }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return parsePlist(result.stdout, home).ProgramArguments as string[];
  };
  try {
    let args = render();
    assert.deepEqual(args.slice(-3), ['HC_SESSION=heya', join(homedir(), '.local', 'bin', 'herdr-core'), 'serve']);
    assert.ok(args.includes('LANG=en_US.UTF-8'));
    assert.ok(args.includes('PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: ['ok'] }, discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_TEST_TOKEN' },
      launchd: { path: '/x/bin:/usr/bin' }, agent: { kind: 'claude', runtime: 'hc', hcBin: '/x/bin/herdr-core' },
    }));
    args = render();
    assert.deepEqual(args.slice(-3), ['HC_SESSION=heya', '/x/bin/herdr-core', 'serve']);
    assert.ok(args.includes('PATH=/x/bin:/usr/bin'));
    assert.deepEqual(readdirSync(home).sort(), ['config.json', 'test.plist']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('daemonJobFor picks the launchd job running the pid heya.db records', async () => {
  const { daemonJobFor, launchdJobPid } = await import('../src/daemon/launchd.ts');
  const job = (home: string, pid?: number) => `x = {\n\tinherited environment = {\n\t\tHEYA_HOME => /Users/u/.heya-peer\n\t}\n\tenvironment = {\n\t\tHEYA_HOME => ${home}\n\t}\n${pid ? `\tpid = ${pid}\n` : ''}}`;
  const prints: Record<string, string> = {
    'ai.heya.daemon': job('/Users/u/.heya', 10),
    'ai.heya.peer-daemon': job('/Users/u/.heya-peer', 20),
    'ai.heya.standby-daemon': job('/Users/u/.heya-standby', 30),
  };
  const print = (label: string) => prints[label] ?? null;
  assert.equal(daemonJobFor('20', print), 'ai.heya.peer-daemon');
  assert.equal(daemonJobFor('10', print), 'ai.heya.daemon', 'an inherited HEYA_HOME does not count');
  assert.equal(daemonJobFor('30', print), 'ai.heya.standby-daemon');
  assert.equal(daemonJobFor('99', print), 'ai.heya.daemon', 'none runs it: the usual one, whose check refuses');
  assert.equal(daemonJobFor(null, print), 'ai.heya.daemon');
  // Two jobs alike, the main one stopped: the one running it.
  assert.equal(daemonJobFor('20', label => label === 'ai.heya.daemon' ? job('/Users/u/.heya-peer') : print(label)), 'ai.heya.peer-daemon');
  assert.equal(launchdJobPid(prints['ai.heya.peer-daemon']!), 20);
  assert.equal(launchdJobPid(null), null);
});

test('launchd: agents of Heya\'s engine name the App, others do not (Login Items)', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-heya-'));
  try {
    const engine = '/Applications/Heya.app/Contents/Resources/engine/node';
    const cli = '/Applications/Heya.app/Contents/Resources/engine/heya/src/cli.ts';
    assert.equal(heyaApp(engine), HEYA_BUNDLE_ID);
    assert.equal(heyaApp('/opt/homebrew/bin/node'), undefined);
    assert.deepEqual(parsePlist(renderLaunchAgent(home, engine, cli), home).AssociatedBundleIdentifiers, ['ai.heya.mac']);
    const owner = renderLaunchAgent(home, '/opt/homebrew/bin/node', '/repo/src/cli.ts');
    assert.equal(parsePlist(owner, home).AssociatedBundleIdentifiers, undefined);
    assert.ok(owner.endsWith('  <key>WorkingDirectory</key><string>' + home + '</string>\n</dict>\n</plist>\n'), 'the owner\'s plist is as before');
    const hc = { hcBin: '/opt/hc', session: 'heya', user: 'u', homeDir: '/Users/u', shell: '/bin/zsh', lang: 'en_US.UTF-8' };
    assert.deepEqual(parsePlist(renderHcLaunchAgent(home, { ...hc, app: HEYA_BUNDLE_ID }), home).AssociatedBundleIdentifiers, ['ai.heya.mac']);
    assert.equal(parsePlist(renderHcLaunchAgent(home, { ...hc, app: undefined }), home).AssociatedBundleIdentifiers, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd: a friend\'s plists from an earlier engine get the App\'s name as rendered now', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-associate-'));
  try {
    const engine = '/Applications/Heya.app/Contents/Resources/engine/node', cli = '/Applications/Heya.app/Contents/Resources/engine/heya/src/cli.ts';
    const hc = { hcBin: '/opt/hc', session: 'heya', user: 'u', homeDir: '/Users/u', shell: '/bin/zsh', lang: 'en_US.UTF-8' };
    const daemon = join(home, 'ai.heya.daemon.plist'), runtime = join(home, 'ai.heya.hc.plist'), other = join(home, 'other.plist');
    const old = renderLaunchAgent(home, engine, cli).replace(/  <key>AssociatedBundleIdentifiers<\/key>.*\n/, '');
    assert.notEqual(old, renderLaunchAgent(home, engine, cli));
    writeFileSync(daemon, old);
    writeFileSync(runtime, renderHcLaunchAgent(home, { ...hc, app: undefined }));
    writeFileSync(other, 'not a plist');
    assert.deepEqual(associateAgents([daemon, runtime, other, join(home, 'missing.plist')], undefined), [], 'no App: nothing');
    assert.deepEqual(associateAgents([daemon, runtime, other, join(home, 'missing.plist')], HEYA_BUNDLE_ID), [daemon, runtime]);
    assert.equal(readFileSync(daemon, 'utf8'), renderLaunchAgent(home, engine, cli), 'what heya doctor compares with');
    assert.equal(readFileSync(runtime, 'utf8'), renderHcLaunchAgent(home, { ...hc, app: HEYA_BUNDLE_ID }));
    assert.equal(readFileSync(other, 'utf8'), 'not a plist');
    assert.deepEqual(associateAgents([daemon, runtime], HEYA_BUNDLE_ID), [], 'once');
    assert.deepEqual(readdirSync(home).filter(name => name.endsWith('.tmp')), [], 'no temporary file left');
    assert.equal(associate(readFileSync(daemon, 'utf8'), HEYA_BUNDLE_ID), readFileSync(daemon, 'utf8'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('launchd render uses heya-live from the working directory', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'heya-launchd-code-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const live = join(scratch, 'heya-live'), home = join(scratch, 'state');
  mkdirSync(join(live, '.git'), { recursive: true });
  mkdirSync(join(live, 'src'));
  mkdirSync(home);
  writeFileSync(join(live, 'package.json'), '{"name":"heya"}');
  writeFileSync(join(live, 'src', 'cli.ts'), '');
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'launchd', 'render'], {
    cwd: live, env: { ...process.env, HOME: home, HEYA_HOME: home }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parsePlist(result.stdout, home).ProgramArguments[1], join(realpathSync(live), 'src', 'cli.ts'));
  const relay = spawnSync(process.execPath, [cli, 'launchd', 'render', 'relay', '--checkout', live + '/'], {
    cwd: scratch, env: { ...process.env, HOME: home, HEYA_HOME: home }, encoding: 'utf8',
  });
  assert.equal(relay.status, 0, relay.stderr);
  assert.equal(parsePlist(relay.stdout, home).ProgramArguments[1], join(live, 'src', 'cli.ts'));

  const renderers = new URL('../src/daemon/launchd.ts', import.meta.url).href;
  const implicit = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { renderLaunchAgent, renderRelayAgent } from '${renderers}';
     console.log(JSON.stringify([renderLaunchAgent(process.env.HEYA_HOME), renderRelayAgent(process.env.HEYA_HOME)]));`], {
    cwd: live, env: { ...process.env, HOME: home, HEYA_HOME: home }, encoding: 'utf8',
  });
  assert.equal(implicit.status, 0, implicit.stderr);
  for (const plist of JSON.parse(implicit.stdout) as string[]) assert.equal(parsePlist(plist, home).ProgramArguments[1], cli);

});

test('checkout detects changes and Git operations, skipping a packaged directory', async t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-checkout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(await checkoutProblems(root), []);
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  assert.deepEqual(await checkoutProblems(root), []);
  writeFileSync(join(root, 'dirty.ts'), '');
  assert.deepEqual(await checkoutProblems(root), [], 'untracked files are ignored');
  git('add', 'dirty.ts');
  assert.deepEqual(await checkoutProblems(root), ['有未提交改动或冲突']);
  writeFileSync(join(root, '.git', 'MERGE_HEAD'), '0'.repeat(40));
  assert.deepEqual(await checkoutProblems(root), ['正在合并', '有未提交改动或冲突']);
  rmSync(join(root, '.git', 'MERGE_HEAD'));
  mkdirSync(join(root, '.git', 'rebase-merge'));
  assert.deepEqual(await checkoutProblems(root), ['正在变基', '有未提交改动或冲突']);
});

test('launchd renders the stable path for both the version directory and its link', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launchd-release-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const commit = 'a'.repeat(40), release = join(home, 'heya-releases', commit), liveLink = join(home, 'heya-live');
  mkdirSync(release, { recursive: true });
  symlinkSync(release, liveLink);
  writeFileSync(join(release, '.heya-release.json'), JSON.stringify({
    version: 1, commit, liveLink, digest: 'sha256:' + 'a'.repeat(64), createdAt: new Date().toISOString(), node: process.version, files: 0,
  }));
  for (const path of [release, liveLink]) {
    const plist = renderLaunchAgent(home, process.execPath, join(renderCheckout(path, true), 'src/cli.ts'));
    const parsed = parsePlist(plist, home);
    assert.equal(parsed.ProgramArguments[1], join(liveLink, 'src/cli.ts'));
    assert.ok(!parsed.EnvironmentVariables.NODE_COMPILE_CACHE.startsWith(release));
  }
});

test('跨机设置由远端配置选出编排机并通过 launchd-safe 注册两个队列', async () => {
  const { coordinatorSetup } = await import('../src/agent/remote-setup.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-remote-coordinator-'));
  try {
    const agents = join(home, 'Library/LaunchAgents'), state = join(home, '.heya');
    const checkout = join(home, 'code/ai/heya-live'), bin = join(checkout, 'bin');
    const node = join(home, 'custom-node'), cli = join(checkout, 'src/cli.ts');
    for (const dir of [agents, state, bin]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(agents, 'ai.heya.daemon.plist'), renderLaunchAgent(state, node, join(home, 'custom-checkout/src/cli.ts')));
    writeFileSync(node, `#!/bin/sh
set -eu
if [ "$1" = -p ]; then exec "${process.execPath}" "$@"; fi
test "$1" = '${cli}'
shift
test "$1:$2" = launchd:render
test "$4:$5" = '--checkout:${checkout}'
version=one
if [ -f "$HOME/changed" ]; then version=two; fi
printf '<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>ai.heya.%s</string><key>Version</key><string>%s</string></dict></plist>\n' "$3" "$version"
`, { mode: 0o700 });
    writeFileSync(join(bin, 'launchd-safe'), `#!/bin/sh
set -eu
test -s "$3"
case "$1" in
  reload)
    test "$5" = --if-loaded
    if [ "$2" = ai.heya.deploy ] && [ -f "$HOME/busy" ]; then exit 75; fi
    mv "$4" "$3" ;;
  ensure) ;;
  *) exit 1 ;;
esac
printf '%s %s\n' "$1" "$2" >> "$HOME/registrations"
`, { mode: 0o700 });
    const run = (deploy: { host: string; peer?: string }) => {
      writeFileSync(join(state, 'config.json'), JSON.stringify({ deploy }));
      const child = spawnSync('/bin/sh', ['-s'], { env: { HOME: home, PATH: '/usr/bin:/bin' }, input: coordinatorSetup, encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr);
      return child.stdout;
    };
    assert.equal(run({ host: 'main' }), '');
    assert.equal(run({ host: 'main', peer: 'peer' }), 'coordinator-rendered\n');
    assert.deepEqual(readFileSync(join(home, 'registrations'), 'utf8').trim().split('\n'), ['ensure ai.heya.deploy', 'ensure ai.heya.merge']);
    const configured = { host: 'main', peer: 'peer' };
    run(configured);
    assert.doesNotMatch(readFileSync(join(home, 'registrations'), 'utf8'), /reload/);
    writeFileSync(join(home, 'changed'), '');
    writeFileSync(join(home, 'busy'), '');
    assert.equal(run(configured), 'ai.heya.deploy 正忙，稍后重试\n');
    assert.match(readFileSync(join(agents, 'ai.heya.deploy.plist'), 'utf8'), /<string>one<\/string>/);
    assert.match(readFileSync(join(agents, 'ai.heya.merge.plist'), 'utf8'), /<string>two<\/string>/);
    rmSync(join(home, 'busy'));
    rmSync(join(home, 'changed'));
    run(configured);
    writeFileSync(join(home, 'changed'), '');
    run(configured);
    assert.deepEqual(readFileSync(join(home, 'registrations'), 'utf8').trim().split('\n').slice(-4),
      ['reload ai.heya.deploy', 'ensure ai.heya.deploy', 'reload ai.heya.merge', 'ensure ai.heya.merge']);
    assert.match(readFileSync(join(agents, 'ai.heya.merge.plist'), 'utf8'), /<string>two<\/string>/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
