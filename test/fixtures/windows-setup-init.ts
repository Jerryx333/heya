import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { mock } from 'node:test';
import * as windows from '../../src/platform/windows.ts';
import * as platform from '../../src/platform/os.ts';

// Use Windows config and command handling with native temporary files. Inject only
// the executable paths and the Windows ACL operation that cannot run on this host.
mock.module('../../src/platform/os.ts', { namedExports: { ...platform, isWindows: true } });
mock.module('../../src/platform/windows.ts', { namedExports: {
  ...windows,
  windowsNodeArgv: (entry: string, args: readonly string[]) =>
    windows.windowsNodeArgv(entry.endsWith('hook-cli.ts') ? 'C:/中文 目录/heya/src/agent/hook-cli.ts' : 'C:/中文 目录/heya/src/cli.ts',
      args, 'C:/中文 目录/node.exe'),
} });
let cliOutput = '';
const probed: string[][] = [];
mock.module('node:child_process', { namedExports: {
  ...childProcess,
  execFileSync: (path: string, args: string[], options: { input?: string }) => {
    if (/whoami\.exe$/i.test(path)) return '"fake user","S-1-5-21-1234"';
    if (/powershell\.exe$/i.test(path) && args.includes('-EncodedCommand')) {
      const { entries, sid } = JSON.parse(options.input!) as { entries: { directory: boolean }[]; sid: string };
      return entries.map(({ directory }, index) => {
        const flags = directory ? 'OICI' : '';
        return `acl ${index} D:P(A;${flags};FA;;;${sid})(A;${flags};FA;;;SY)`;
      }).join('\r\n');
    }
    throw new Error('unexpected Windows native call');
  },
  spawnSync: (path: string, args: string[], options: Parameters<typeof spawnSync>[2]) => {
    if (args.length === 1 && args[0] === '--version' && /[\/](?:claude|codex)\.exe$/i.test(path)) {
      probed.push([path, ...args]);
      return { status: 0, stdout: cliOutput };
    }
    return spawnSync(path, args, options);
  },
  execFile: (path: string, args: string[], _options: unknown, callback: (error: null, stdout: string) => void) => {
    probed.push([path, ...args]);
    callback(null, cliOutput);
  },
} });
const { commands, privateFiles } = await import('../../src/platform/index.ts');
const { readConfig, parseConfig } = await import('../../src/config/index.ts');
const { initializeAgentChoices } = await import('../../src/agents/initialize.ts');
const { setupCli } = await import('../../src/setup/cli.ts');
const { starterConfig } = await import('../../src/setup/init.ts');

const { accountCli } = await import('../../src/setup/account.ts');
const { Hc } = await import('../../src/agent/hc.ts');
const { APP_OUTLET } = await import('../../src/channels/outlet.ts');
const { eventJson } = await import('../../src/channels/app/event-json.ts');
const { formatFrame } = await import('../../src/channels/app/sse.ts');
const { doctor: setupDoctor, EMPTY_MANIFEST } = await import('../../src/setup/index.ts');
const { checkAgentCli } = await import('../../src/setup/heya-doctor.ts');
const { AgentSessionManager } = await import('../../src/agent/session.ts');
const { attachHint, hookCommand } = await import('../../src/agent/entry-commands.ts');
const { startStuckNotice } = await import('../../src/agent/popup.ts');
const { Store } = await import('../../src/store/index.ts');

const root = mkdtempSync(join(tmpdir(), 'heya Windows 中文 '));
const home = 'C:/Users/测试 User';
const install = 'C:\\Users\\测试 User\\AppData\\Local';
const hc = 'D:\\Programs\\hc.exe', herdr = 'D:\\Programs\\herdr-core.exe';
try {
  mock.method(privateFiles, 'protect', () => {});
  mock.method(privateFiles, 'write', (path: string, text: string) => writeFileSync(path, text, { mode: 0o600 }));
  let executables: Record<string, string> = {};
  mock.method(commands, 'findExecutable', (name: string) => executables[name]);
  process.env.LOCALAPPDATA = install;
  process.env.SystemRoot = String.raw`C:\Windows`;
  for (const [found, expected] of [
    [{ 'herdr-core': herdr, hc }, herdr], [{ hc }, hc], [{}, `${install}\\Programs\\herdr-core\\herdr-core.exe`],
  ] as const) {
    executables = found;
    const raw = starterConfig({ agent: 'claude', home });
    assert.equal(Object.hasOwn(raw, 'launchd'), false);
    writeFileSync(join(root, 'config.json'), JSON.stringify(raw));
    initializeAgentChoices(root, raw);
    const checked = readConfig(root);
    assert.equal(checked.launchd, undefined);
    assert.equal(checked.agent?.hcBin, expected);
    assert.equal(parseConfig({ ...raw, launchd: { path: 'C:\\Tools;D:\\More Tools' } }).launchd, undefined);
  }

  delete process.env.HEYA_AGENT_TOKEN;
  const fakeKey = 'sk-init-fixture';
  const runReader = (heyaHome: string, ...args: string[]) =>
    spawnSync(process.execPath, ['src/cli.ts', ...args], {
      encoding: 'utf8', env: { ...process.env, HEYA_HOME: heyaHome },
    });

  for (const [mode, args] of [
    ['api', ['--api-base', 'https://relay.example.com/v1', '--api-key-stdin']],
    ['bridge', ['--free', 'xhz']],
  ] as const) {
    const heyaHome = join(root, mode), out: string[] = [], err: string[] = [];
    assert.equal(setupCli(heyaHome, ['init', '--agent', 'claude', ...args], line => out.push(line),
      line => err.push(line), () => `${fakeKey}\n`), 0, err.join('\n'));
    const installPath = join(heyaHome, 'runtime', 'windows-install.json');
    const installRecord = readFileSync(installPath, 'utf8');
    const record = JSON.parse(installRecord);
    assert.deepEqual(Object.keys(record).sort(), ['hcExecutable', 'hcSession', 'heyaHome', 'pipeSuffix', 'sid', 'version']);
    assert.match(record.pipeSuffix, /^[0-9a-f]{32}$/);
    assert.ok(!installRecord.includes(fakeKey));
    assert.equal(setupCli(heyaHome, ['init', '--agent', 'claude', ...args], () => {}, () => {}, () => fakeKey), 1);
    assert.equal(readFileSync(installPath, 'utf8'), installRecord);
    const argv = readConfig(heyaHome).agent?.api?.apiKeyCommand;
    assert.ok(argv);
    assert.deepEqual(argv.slice(0, 3), ['C:/中文 目录/node.exe', 'C:/中文 目录/heya/src/cli.ts', 'read-key-file']);
    const file = argv[3]!;
    const expected = mode === 'api' ? fakeKey : readFileSync(join(heyaHome, 'free', 'bridge-key'), 'utf8').trim();
    assert.ok(expected.length > 0);
    const result = runReader(heyaHome, ...argv.slice(2));
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout === expected, 'reader returns the key without a newline');
    assert.ok(![...out, ...err, readFileSync(join(heyaHome, 'config.json'), 'utf8')].some(value => value.includes(expected)));
    const raw = JSON.parse(readFileSync(join(heyaHome, 'config.json'), 'utf8'));
    raw.accounts.main.apiKeyCommand[0] = 'D:/旧 Node/node.exe';
    raw.accounts.main.apiKeyCommand[1] = 'E:/旧引擎/src/cli.ts';
    assert.doesNotThrow(() => parseConfig(raw));
    raw.accounts.main.apiKeyCommand[1] = 'D:/other/cli.ts';
    assert.throws(() => parseConfig(raw), /must be the Windows read-key-file command/);

    const outside = join(root, 'init-api-key-0123456789ab');
    writeFileSync(outside, `${fakeKey}\n`);
    const linked = join(heyaHome, 'init-api-key-abcdef012345');
    linkSync(outside, linked);
    const accountKey = join(heyaHome, 'agent-api-key-0123456789ab');
    writeFileSync(accountKey, `${fakeKey}\n`);
    const rejected = [outside, linked, accountKey, join(heyaHome, 'config.json'), 'init-api-key-0123456789ab'];
    for (const path of rejected) {
      const failure = runReader(heyaHome, argv[2]!, path);
      assert.equal(failure.status, 1);
      assert.equal(failure.stdout, '');
      assert.ok(!failure.stderr.includes(fakeKey));
    }
    assert.ok(file.startsWith(heyaHome));
  }
  const heyaHome = join(root, 'api'), out: string[] = [], err: string[] = [];
  const io = { stdin: () => fakeKey, run: () => 1, out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
  assert.equal(accountCli(heyaHome, ['add', 'relay', 'api', '--agent', 'codex', '--base-url',
    'https://relay.example.com/v1', '--small-model', 'gpt-test', '--key-stdin'], io), 0, err.join('\n'));
  const relay = readConfig(heyaHome).accounts?.relay;
  assert.equal(relay?.kind, 'api');
  const argv = relay.apiKeyCommand;
  assert.deepEqual(argv.slice(0, 3), ['C:/中文 目录/node.exe', 'C:/中文 目录/heya/src/cli.ts', 'read-key-file']);
  assert.match(argv[3]!, /init-api-key-[0-9a-f]{12}$/);
  const keyResult = runReader(heyaHome, ...argv.slice(2));
  assert.equal(keyResult.status, 0, keyResult.stderr);
  assert.ok(keyResult.stdout === fakeKey);
  const configText = readFileSync(join(heyaHome, 'config.json'), 'utf8');
  assert.ok(![configText, ...out, ...err].some(value => value.includes(fakeKey)));
  const corrupt = JSON.parse(configText);
  corrupt.accounts.relay.apiKeyCommand[3] = 'C:/Users/测试 User/config.json';
  assert.throws(() => parseConfig(corrupt), /must be the Windows read-key-file command/);
  assert.equal(accountCli(heyaHome, ['remove', 'relay'], io), 0, err.join('\n'));
  assert.equal(existsSync(argv[3]!), false);

  const terminalCalls: Record<string, unknown>[] = [];
  const runtime = new Hc({ socketPath: 'fake' }, async (method, params) => {
    if (method === 'terminal.run') terminalCalls.push(params);
    return { result: method === 'terminal.get' ? { state: 'live', status: { state: 'idle' } } : {} };
  });
  for (const [kind, old, recent] of [['claude', '2.1.294', '2.1.295'], ['codex', '0.145.0', '0.165.0']] as const) {
    const oldPath = `C:/Program Files/旧版/${kind}.exe`, latestPath = `C:/Program Files/新版/${kind}.exe`;
    executables = { [kind]: oldPath };
    cliOutput = `${kind} ${old}`;
    const doctor = () => checkAgentCli({ agentKind: () => kind, home: root } as Parameters<typeof checkAgentCli>[0]);
    const stale = await doctor();
    assert.equal(stale.status, 'fail');
    assert.ok(stale.detail.includes(oldPath) && stale.detail.includes(old));
    assert.match(stale.fix!, /PATH/);
    const doctorHome = join(root, `doctor-${kind}`);
    const raw = starterConfig({ agent: kind, home });
    mkdirSync(doctorHome);
    writeFileSync(join(doctorHome, 'config.json'), JSON.stringify(raw));
    initializeAgentChoices(doctorHome, raw);
    assert.equal(readConfig(doctorHome).agent?.kind, kind);
    const check = setupDoctor({ heyaHome: doctorHome, home, manifest: EMPTY_MANIFEST, uid: 1,
      user: 'test-owner', run: () => ({ status: 1, stdout: '' }) })
      .find(row => row.name.includes(oldPath));
    assert.equal(check?.ok, false);
    assert.match(check.fix!, /PATH/);

    const name = `heya-${kind}`, config = { name, paneId: name };
    const start = () => kind === 'codex' ? runtime.startCodex({ ...config, config: [] }) : runtime.startClaude({ ...config, settingsPath: 'fake.json' });
    const reserve = () => runtime.createWorkspace({ cwd: root, label: name, env: {} });
    await reserve();
    const count = terminalCalls.length;
    await assert.rejects(start(), error => error instanceof Error && error.message.includes(oldPath) && error.message.includes(old));
    assert.equal(terminalCalls.length, count);
    assert.deepEqual(probed.at(-1), [oldPath, '--version']);

    executables = { [kind]: latestPath };
    cliOutput = `${kind} ${recent}`;
    assert.equal((await doctor()).status, 'ok');
    await reserve();
    assert.equal((await start()).status, 'ready');
    assert.equal((terminalCalls.at(-1)?.argv as string[])[0], latestPath, 'launch pins the binary that passed the probe');
    assert.deepEqual(probed.at(-1), [latestPath, '--version']);
  }
  process.env.SystemRoot = String.raw`C:\Windows`;
  const shim = String.raw`C:\Program Files\nodejs\codex.cmd`;
  assert.deepEqual(windows.windowsVersionInvocation(shim).argv.slice(1), ['/d', '/v:off', '/s', '/c', `""${shim}" --version"`]);

  const repoRoot = 'C:/中文 目录/heya';
  assert.equal(hookCommand(repoRoot), '"C:/中文 目录/node.exe" "C:/中文 目录/heya/src/agent/hook-cli.ts"');
  assert.equal(windows.powerShellCommand(["C:/It's/node.exe", '$literal']), "& 'C:/It''s/node.exe' '$literal'");
  const manager = new AgentSessionManager({ repoRoot, approvalTtlMs: 600_000, config: {} } as ConstructorParameters<typeof AgentSessionManager>[0]);
  const overrides = (manager as unknown as {
    codexConfig(session: { logical: string; cwd: string }, gen: number): string[];
  }).codexConfig({ logical: 'main', cwd: repoRoot }, 7);
  const hooks = (event: string) => (parse(overrides.find(line => line.startsWith(`hooks.${event}=`))!) as {
    hooks: Record<string, { hooks: { command: string; timeout: number }[] }[]>;
  }).hooks[event]![0]!.hooks[0]!;
  assert.deepEqual(hooks('SessionStart'), { command: "& 'C:/中文 目录/node.exe' 'C:/中文 目录/heya/src/agent/hook-cli.ts' SessionStart 7", timeout: 60, type: 'command' });
  assert.equal(hooks('PreToolUse').timeout, 695);
  assert.match(hooks('PreToolUse').command, / PreToolUse 7 605000 codex$/);

  const exe = String.raw`C:\Users\测试 User\herdr-core.EXE`;
  const record = JSON.parse(readFileSync(join(heyaHome, 'runtime', 'windows-install.json'), 'utf8'));
  assert.equal(record.hcSession, 'heya-' + record.pipeSuffix.slice(0, 12));
  const pipe = String.raw`\\.\pipe\herdr-core-h${record.pipeSuffix}-${record.hcSession}.sock`;
  process.env.HC_SOCKET = String.raw`\\.\pipe\wrong`;
  process.env.HC_SESSION = 'wrong';
  const line = `set "HC_SOCKET=${pipe}"& set HC_SESSION=${record.hcSession}& "${exe}" attach heya-main`;
  const notice = startStuckNotice('', [], 'heya ', attachHint('heya', exe, 'heya-main', true, heyaHome));
  assert.ok(notice.includes(['```cmd', line, '```'].join('\n')));
  const store = new Store(':memory:');
  try {
    store.setEventOutlets({ ownerUserId: 'test-owner' });
    store.enqueue('start-notice', { to: APP_OUTLET, content: notice, replyTo: 'start-notice', chunk: 0, chunks: 1 });
    const sent = store.db.prepare('SELECT content FROM outbox WHERE sourceReplyId = ?').get('start-notice');
    assert.equal(sent?.content, notice);
    const [event] = store.eventsAfter(0, 10);
    assert.ok(event);
    const frame = formatFrame({ id: event.id, event: 'conversation', data: eventJson(event) });
    const data = frame.split('\n').find(field => field.startsWith('data: '))!;
    assert.equal(JSON.parse(data.slice(6)).text, notice);
  } finally { store.close(); }
} finally {
  rmSync(root, { recursive: true, force: true });
}
