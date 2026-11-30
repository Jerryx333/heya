import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HerdrError } from '../src/agent/herdr.ts';
import { Hc } from '../src/agent/hc.ts';
import { posixCommands, START_LINE_LIMIT } from '../src/platform/posix.ts';
import { windowsCommands, windowsIpc } from '../src/platform/windows.ts';

test('Windows hc endpoint matches the default pipe, including an empty filtered username', () => {
  const options = { session: ' heya ', home: 'unused', configSocket: '' };
  assert.deepEqual(windowsIpc.hcEndpoint({ ...options, env: { USERNAME: 'Jane_Doe 12张é' } }), {
    kind: 'pipe', address: String.raw`\\.\pipe\herdr-core-JaneDoe12-heya.sock`,
  });
  assert.equal(windowsIpc.hcEndpoint({ ...options, env: { USERNAME: '张三' } }).address,
    String.raw`\\.\pipe\herdr-core--heya.sock`);
  assert.equal(windowsIpc.hcEndpoint({ ...options, session: ' ', env: {} }).address,
    String.raw`\\.\pipe\herdr-core--default.sock`);
  for (const session of ['.', '..', 'a/b', 'a\\b', 'a:b', 'a\0b']) {
    assert.throws(() => windowsIpc.hcEndpoint({ ...options, session, env: {} }), /Invalid hc session/);
  }
});

test('Windows hc endpoint prefers HC_SOCKET, then the top-level TOML socket, then the default', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-hc-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'herdr-core');
  mkdirSync(dir);
  const file = join(dir, 'config.toml');
  const options = { session: 'heya', home, env: { APPDATA: home, USERNAME: 'Jane' } };
  const configured = String.raw`\\.\pipe\test#config.sock`;
  const override = String.raw`\\.\pipe\test-override.sock`;
  writeFileSync(file, `socket = '${configured}' # comment\n[other]\nsocket = 'ignored'\n`);
  assert.equal(windowsIpc.hcEndpoint(options).address, configured);
  writeFileSync(file, '[');
  assert.equal(windowsIpc.hcEndpoint({ ...options, env: { ...options.env, HC_SOCKET: override } }).address, override);
  writeFileSync(file, '[other]\nsocket = "ignored"\n');
  assert.equal(windowsIpc.hcEndpoint(options).address, String.raw`\\.\pipe\herdr-core-Jane-heya.sock`);
});

test('Windows Hc sends direct argv and leaves the first prompt for delivery after startup', async () => {
  const runs: unknown[] = [];
  const hc = new Hc({ socketPath: '/unused', shell: '/bin/zsh', commands: windowsCommands }, async (method, params) => {
    if (method === 'terminal.run') runs.push(params.argv);
    return { result: { name: 'heya-task-1', state: 'live', status: { state: 'idle' } } };
  });
  const name = 'heya-task-1';
  const prompt = '第一行\n第二行';
  const settingsPath = String.raw`C:\我的 文件\settings.json`;
  await hc.createWorkspace({ label: name, cwd: 'C:\\', env: {} });
  const claude = await hc.startClaude({ name, paneId: name, settingsPath, prompt });
  await hc.createWorkspace({ label: name, cwd: 'C:\\', env: {} });
  const codex = await hc.startCodex({ name, paneId: name, config: ['hooks.Stop=[]'], prompt });
  assert.equal(claude.promptDropped, true);
  assert.equal(codex.promptDropped, true);
  assert.deepEqual(runs, [
    ['claude', '--dangerously-skip-permissions', '--setting-sources', 'project,local', '--settings', settingsPath],
    ['codex', '--dangerously-bypass-hook-trust', '--ask-for-approval', 'never', '--sandbox', 'danger-full-access', '-c', 'hooks.Stop=[]'],
  ]);
});

test('Windows start retains the deferred prompt when hc loses the launch response', async () => {
  const hc = new Hc({ socketPath: '/unused', commands: windowsCommands }, async method => {
    if (method === 'terminal.run') throw new HerdrError(method, 'unavailable', 'core not reachable');
    return { result: {} };
  });
  const name = 'heya-task-1';
  await hc.createWorkspace({ label: name, cwd: 'C:/work', env: {} });
  await assert.rejects(hc.startCodex({ name, paneId: name, config: [], prompt: 'hello' }), (error: unknown) => {
    assert.ok(error instanceof HerdrError);
    assert.equal(error.ran, undefined);
    return true;
  });
});

test('Mac launch matches the previous argv byte for byte, including the 256 KiB boundary', () => {
  const shell = '/bin/zsh';
  assert.deepEqual(posixCommands.agentLaunch(['claude', '/a b'], "-开头'\nnext", shell), {
    argv: [shell, '-l', '-i', '-c', "exec 'claude' '/a b' '--' '-开头'\\''\nnext'", 'heya-agent'],
  });
  const prefix = "exec 'codex' '--' '";
  const prompt = 'x'.repeat(START_LINE_LIMIT - Buffer.byteLength(prefix) - 1);
  assert.deepEqual(posixCommands.agentLaunch(['codex'], prompt, shell), {
    argv: [shell, '-l', '-i', '-c', `${prefix}${prompt}'`, 'heya-agent'],
  });
  assert.deepEqual(posixCommands.agentLaunch(['codex'], prompt + 'x', shell), {
    argv: [shell, '-l', '-i', '-c', "exec 'codex'", 'heya-agent'], promptDropped: true,
  });
});
