import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { claudeApiSettings, codexApiConfig } from '../src/agent/api.ts';
import { hookCommand, statusLineCommand, codexHookCommand } from '../src/agent/entry-commands.ts';
import { askHookSocketResult, listenHookSocket, pokeHookSocket } from '../src/agent/hook-socket.ts';
import { isWindows, privateFiles } from '../src/platform/index.ts';
import { clearLegacyEnvironment } from '../src/platform/legacy-brand.ts';
import { posixPrivateFiles } from '../src/platform/posix.ts';
import { createWindowsHookIpc, windowsHookIpc } from '../src/platform/windows-hook.ts';
import { powerShellCommand, windowsCommandLine, windowsNodeArgv } from '../src/platform/windows.ts';
import { fileKeychain } from '../src/providers/file-keys.ts';
import { keyCommand } from '../src/providers/keychain-command.ts';
import { validateAccounts } from '../src/config/accounts.ts';

function tempHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'heya-win-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('heya.cmd bootstrap handles 中文 space #%() and preserves startup order, argv and exit code', t => {
  const launcher = readFileSync(new URL('../bin/heya.cmd', import.meta.url), 'utf8');
  assert.ok(launcher.includes('"%heya_boot_node%" "%~dp0heya-bootstrap.mjs" %*'));
  assert.ok(launcher.includes('exit /b %ERRORLEVEL%'));
  const root = join(realpathSync(tempHome(t)), '中文 space #%()');
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'src'));
  const bootstrap = join(root, 'bin', 'heya-bootstrap.mjs');
  copyFileSync(new URL('../bin/heya-bootstrap.mjs', import.meta.url), bootstrap);
  writeFileSync(join(root, 'src', 'compile-cache.ts'), 'delete process.env.HEYA_OWN_COMPILE_CACHE;');
  writeFileSync(join(root, 'src', 'cli.ts'),
    'console.log(JSON.stringify([process.env.HEYA_OWN_COMPILE_CACHE ?? null, ...process.argv.slice(1)])); process.exitCode = 23;');
  const result = spawnSync(process.execPath, [bootstrap, '中文 space #%()', '--flag'], {
    encoding: 'utf8', env: { ...process.env, HEYA_OWN_COMPILE_CACHE: '1' },
  });
  assert.equal(result.status, 23, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [null, join(root, 'src', 'cli.ts'), '中文 space #%()', '--flag']);
});

test('Windows TCP hook authenticates every frame, publishes a private endpoint and removes it on close', async t => {
  const home = tempHome(t);
  const ipc = isWindows ? windowsHookIpc : createWindowsHookIpc(posixPrivateFiles);
  let woke = 0, handled = 0;
  const listener = await listenHookSocket(home, () => { woke++; }, async request => {
    handled++;
    return { decision: request.token === 'session-token' ? 'allow' : 'deny' };
  }, ipc);
  let closed = false;
  t.after(async () => { if (!closed) await listener.close(); });
  const path = join(home, 'agent', 'hook-endpoint.json');
  const { port, token } = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.throws(() => lstatSync(join(home, 'agent', 'hook.sock')), { code: 'ENOENT' });
  if (!isWindows) assert.equal(statSync(path).mode & 0o777, 0o600);
  const peer = ipc.connect(home);
  await once(peer.socket, 'connect');
  assert.equal(peer.socket.remoteAddress, '127.0.0.1');
  const peerClosed = once(peer.socket, 'close');
  peer.socket.end();
  await peerClosed;

  const request = { v: 1 as const, op: 'pretool', token: 'session-token', payload: {} };
  const bogus = token.startsWith('a') ? 'b'.repeat(64) : 'a'.repeat(64);
  for (const line of ['poke', `${bogus} poke`, JSON.stringify(request), `${bogus} ${JSON.stringify(request)}`]) {
    const socket = connect({ host: '127.0.0.1', port });
    let output = '';
    socket.on('data', chunk => { output += chunk; });
    const done = new Promise<void>((resolve, reject) => {
      socket.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error); });
      socket.on('close', () => resolve());
    });
    socket.end(`${line}\n`);
    await done;
    assert.equal(output, '');
  }
  assert.equal(woke, 0);
  assert.equal(handled, 0);
  // A poke uses the authenticated exchange as well.
  await pokeHookSocket(home, ipc);
  assert.deepEqual(await askHookSocketResult(home, request, 1000, ipc), { answer: { decision: 'allow' } });
  assert.deepEqual(await askHookSocketResult(home, { ...request, token: 'wrong' }, 1000, ipc), { answer: { decision: 'deny' } });
  assert.equal(handled, 2);
  assert.equal(woke, 3);
  await listener.close();
  closed = true;
  assert.throws(() => statSync(path), { code: 'ENOENT' });
  assert.deepEqual(await askHookSocketResult(home, request, 1000, ipc), { failure: 'connect' });
});

test('Windows hook sends only a nonce to a process on a stale endpoint', async t => {
  const home = tempHome(t), ipc = createWindowsHookIpc(posixPrivateFiles);
  const listener = await listenHookSocket(home, () => {}, undefined, ipc);
  const path = join(home, 'agent', 'hook-endpoint.json');
  const stale = readFileSync(path, 'utf8');
  const { token, port } = JSON.parse(stale);
  await listener.close();
  // Restore the endpoint file a crash would leave, then occupy its old port.
  writeFileSync(path, stale, { mode: 0o600 });
  const received: string[] = [];
  const closed: Promise<unknown>[] = [];
  const server = createServer(socket => {
    const i = received.push('') - 1;
    closed.push(once(socket, 'close'));
    socket.on('data', chunk => {
      received[i] += chunk.toString();
      if (received[i].includes('\n')) socket.write('{"decision":"allow"}\n');
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const request = { v: 1 as const, op: 'pretool', token: 'fake-session-token', payload: { input: 'fake-input' } };
  assert.deepEqual(await askHookSocketResult(home, request, 1000, ipc), { failure: 'invalid' });
  await pokeHookSocket(home, ipc);
  await Promise.all(closed);
  assert.equal(received.length, 2);
  for (const line of received) {
    assert.match(line, /^[a-f0-9]{64}\n$/);
    assert.ok(!line.includes(token) && !line.includes(request.token));
  }
  assert.notEqual(received[0], received[1]);
});

test('PowerShell single-quoted arguments double ASCII and smart single quotes', () => {
  assert.equal(powerShellCommand(["C:/O’Brien/‘目录’/node.exe", "a'b‘c’d‚e‛f"]),
    "& 'C:/O’’Brien/‘‘目录’’/node.exe' 'a''b‘‘c’’d‚‚e‛‛f'");
});

test('Windows provider config accepts an earlier installation path for the same ID', () => {
  const argv = ['C:/旧 Node/node.exe', 'D:/旧引擎/src/cli.ts', 'read-secret', 'relay'];
  const relay = { kind: 'api', label: 'Relay', agent: 'claude', provider: 'relay', baseUrl: 'https://relay.invalid', apiKeyCommand: argv };
  assert.deepEqual(validateAccounts({ relay }, true)?.relay, relay);
  for (const apiKeyCommand of [
    [...argv.slice(0, 3), 'other'], [...argv, 'extra'], ['node.exe', ...argv.slice(1)],
    ['C:/旧 Node/other.exe', ...argv.slice(1)], [argv[0], 'D:/旧引擎/cli.ts', ...argv.slice(2)],
  ]) assert.throws(() => validateAccounts({ relay: { ...relay, apiKeyCommand } }, true));
});

test('Windows hook fails startup if the private endpoint cannot be published', async t => {
  const home = tempHome(t);
  const ipc = createWindowsHookIpc({ ...posixPrivateFiles, write: () => { throw new Error('test ACL failure'); } });
  await assert.rejects(listenHookSocket(home, () => assert.fail('unexpected wake'), undefined, ipc), /test ACL failure/);
  assert.throws(() => lstatSync(join(home, 'agent', 'hook-endpoint.json')), { code: 'ENOENT' });
});

test('Windows commands quote Chinese and spaces and reject unsafe shell characters', () => {
  const exe = String.raw`C:\程序 文件\node.exe`;
  const entry = String.raw`D:\我的 目录\heya\src\cli.ts`;
  const argv = windowsNodeArgv(entry, ['read-secret', 'relay'], exe);
  assert.equal(windowsCommandLine(argv), '"C:/程序 文件/node.exe" "D:/我的 目录/heya/src/cli.ts" read-secret relay');
  assert.throws(() => windowsNodeArgv('src/cli.ts', [], exe), /绝对路径/);
  for (const char of ['"', '%', '$', '`', '\r', '\n', '!']) {
    assert.throws(() => windowsNodeArgv(entry.replace('我的', `我的${char}`), [], exe), /不支持/);
    assert.throws(() => windowsCommandLine([...argv, `fake${char}arg`]), /不支持/);
  }
});

test('Mac hook, statusLine and apiKeyHelper strings match the previous sh bytes', { skip: isWindows }, () => {
  const root = "/测试 文件/O'Neil";
  assert.equal(hookCommand(root), "'/测试 文件/O'\\''Neil/bin/heya-hook'");
  assert.equal(hookCommand(root, "/远程 文件/heya-hook"), "'/远程 文件/heya-hook'");
  assert.equal(statusLineCommand(root), "'/测试 文件/O'\\''Neil/bin/heya-statusline'");
  assert.equal(claudeApiSettings({ baseUrl: 'https://relay.invalid', apiKeyCommand: ['/bin/cat', "/测试 文件/O'Neil"] }, undefined).apiKeyHelper,
    "'/bin/cat' '/测试 文件/O'\\''Neil'");
});

test('Node statusline retains the same quota data and leaves identical recent values alone', t => {
  const home = tempHome(t);
  const input = JSON.stringify({ ignored: 'field', rate_limits: { seven_day: { used_percentage: 35, resets_at: 123 },
    five_hour: { used_percentage: 8, resets_at: false } } });
  const path = join(home, 'claude-rate-limits.json');
  const run = (data = input) => {
    const result = spawnSync(process.execPath, ['src/agent/statusline-cli.ts'], { input: data, encoding: 'utf8', env: { ...process.env, HEYA_HOME: home } });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', '']);
  };
  run();
  const cache = readFileSync(path, 'utf8');
  if (!isWindows) {
    rmSync(path);
    const original = spawnSync('/bin/sh', ['bin/heya-statusline'], { input, encoding: 'utf8', env: { ...process.env, HEYA_HOME: home } });
    assert.deepEqual([original.status, original.stdout, original.stderr], [0, '', '']);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), JSON.parse(cache));
  }
  assert.deepEqual(JSON.parse(cache), { week: { used: 35, resetsAt: 123 }, fiveHour: { used: 8, resetsAt: null } });
  const recent = new Date(Date.now() - 30_000);
  utimesSync(path, recent, recent);
  const before = statSync(path).mtimeMs;
  run();
  run('{');
  run('{"rate_limits":{"seven_day":[3],"five_hour":{"used_percentage":9}}}');
  run('{"rate_limits":{"seven_day":{"used_percentage":false}}}');
  assert.equal(statSync(path).mtimeMs, before);
  const old = new Date(Date.now() - 61_000);
  utimesSync(path, old, old);
  run();
  assert.ok(statSync(path).mtimeMs > before);
  run('{"rate_limits":{"five_hour":{"used_percentage":1}}}');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { week: null, fiveHour: { used: 1, resetsAt: null } });
});

test('statusline exits quietly when the caller holds stdin open', { timeout: 8000 }, async t => {
  const home = tempHome(t);
  const args = isWindows ? ['src/agent/hook-cli.ts', 'statusline'] : ['src/agent/statusline-cli.ts'];
  const child = spawn(process.execPath, args, { env: { ...process.env, HEYA_HOME: home }, stdio: 'pipe' });
  t.after(() => { child.stdin.destroy(); child.kill(); });
  const output: Buffer[] = [];
  child.stdout.on('data', chunk => output.push(chunk));
  child.stderr.on('data', chunk => output.push(chunk));
  child.stdin.write('{"rate_limits":{"seven_day":{"used_percentage":17}}}');
  assert.deepEqual(await once(child, 'close'), [0, null]);
  assert.equal(Buffer.concat(output).length, 0);
  const limits = JSON.parse(readFileSync(join(home, 'claude-rate-limits.json'), 'utf8'));
  assert.equal(limits.week.used, 17);
});

test('read-secret resolves only a local provider ID and errors leave stdout empty', async t => {
  const home = tempHome(t), fake = 'fake-provider-key';
  await fileKeychain(home, privateFiles).write('relay', fake);
  const env = { ...process.env, HEYA_HOME: home };
  clearLegacyEnvironment(env);
  const run = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'read-secret', ...args], {
    env, encoding: 'utf8',
  });
  const ok = run('relay');
  assert.deepEqual([ok.status, ok.stdout === `${fake}\n`, ok.stderr], [0, true, '']);
  for (const args of [[], ['missing'], ['../relay'], ['relay', fake]]) {
    const failed = run(...args);
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    assert.ok(failed.stderr && !failed.stderr.includes(fake));
  }
});

test('Windows provider config accepts only its own read-secret argv', { skip: !isWindows }, () => {
  const argv = keyCommand('relay');
  assert.deepEqual(argv.slice(2), ['read-secret', 'relay']);
  const root = 'D:/我的 目录/heya';
  const executable = `"${process.execPath.replaceAll('\\', '/')}"`;
  assert.equal(hookCommand(root), `${executable} "${root}/src/agent/hook-cli.ts"`);
  assert.equal(statusLineCommand(root), `${executable} "${root}/src/agent/statusline-cli.ts"`);
  const account = { kind: 'api', label: 'Relay', agent: 'claude', provider: 'relay', baseUrl: 'https://relay.invalid', apiKeyCommand: argv };
  assert.doesNotThrow(() => validateAccounts({ relay: account }));
  assert.equal(claudeApiSettings(account, undefined).apiKeyHelper, `${executable} "${argv[1]}" read-secret relay`);
  for (const apiKeyCommand of [keyCommand('other'), [...argv, 'extra'], [argv[0], 'C:/other.ts', ...argv.slice(2)]]) {
    assert.throws(() => validateAccounts({ relay: { ...account, apiKeyCommand } }), /同|same provider id/);
  }
});

test('Windows cmd runs a quoted Node entry and the manual heya launcher', { skip: !isWindows }, t => {
  const home = tempHome(t);
  const script = join(home, '中文 路径.ts');
  writeFileSync(script, 'process.stdout.write(process.argv[2]);');
  const cmd = process.env.ComSpec;
  assert.ok(cmd);
  const run = (line: string) => spawnSync(cmd, ['/d', '/s', '/c', `"${line}"`], {
    windowsVerbatimArguments: true, encoding: 'utf8', env: { ...process.env, HEYA_HOME: home, HEYA_NODE: process.execPath,
      NODE_COMPILE_CACHE: join(home, 'compile-cache') },
  });
  const entry = run(windowsCommandLine(windowsNodeArgv(script, ['中文 参数'])));
  assert.deepEqual([entry.status, entry.stdout, entry.stderr], [0, '中文 参数', '']);
  const heya = run(windowsCommandLine([resolve('bin', 'heya.cmd'), '--version']));
  assert.equal(heya.status, 0);
  assert.match(heya.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test('Windows installed Claude and Codex use the fixed Host for callbacks and managed key readers', t => {
  const prior = process.env.LOCALAPPDATA;
  t.after(() => {
    if (prior === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prior;
  });
  process.env.LOCALAPPDATA = 'C:/Users/Example/AppData/Local';
  const root = 'C:/Users/Example/AppData/Local/Heya/versions/v1/engine/heya';
  const host = 'C:\\Users\\Example\\AppData\\Local\\Heya\\HeyaHost.exe';
  assert.equal(codexHookCommand(root, undefined, true), powerShellCommand([host, 'agent-hook']));
  assert.equal(hookCommand(root, undefined, true), '"C:/Users/Example/AppData/Local/Heya/HeyaHost.exe" agent-hook');
  assert.equal(statusLineCommand(root, true), '"C:/Users/Example/AppData/Local/Heya/HeyaHost.exe" agent-hook statusline');
  const key = 'C:/Users/Example/AppData/Local/Heya/heya/init-api-key-123456789abc';
  const api = { baseUrl: 'https://example.invalid', apiKeyCommand: [
    'C:/Users/Example/AppData/Local/Heya/versions/v1/engine/node.exe',
    root + '/src/cli.ts', 'read-key-file', key,
  ] };
  const claudeHelper = () => claudeApiSettings(api, undefined, root, true).apiKeyHelper;
  assert.equal(claudeHelper(), '"C:/Users/Example/AppData/Local/Heya/HeyaHost.exe" read-key-file "' + key + '"');
  const command = (args: string[]) => args.find(arg => arg.startsWith('model_providers.heya.auth.command='));
  assert.equal(command(codexApiConfig(api, root)), 'model_providers.heya.auth.command=' + JSON.stringify(host));
  api.apiKeyCommand.splice(2, 2, 'read-secret', 'provider-one');
  assert.equal(claudeHelper(), '"C:/Users/Example/AppData/Local/Heya/HeyaHost.exe" read-secret provider-one');
  const providerArgs = codexApiConfig(api, root);
  assert.equal(command(providerArgs), 'model_providers.heya.auth.command=' + JSON.stringify(host));
  assert.ok(providerArgs.includes('model_providers.heya.auth.args=["read-secret","provider-one"]'));
  api.apiKeyCommand[0] = 'C:/Custom/node.exe';
  assert.ok(claudeHelper().startsWith('"C:/Custom/node.exe" '));
  assert.equal(command(codexApiConfig(api, root)), 'model_providers.heya.auth.command="C:/Custom/node.exe"');
});
