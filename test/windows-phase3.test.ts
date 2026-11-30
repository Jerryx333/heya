import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Hc } from '../src/agent/hc.ts';
import { askHookSocketResult, listenHookSocket } from '../src/agent/hook-socket.ts';
import { windowsHcEndpoint } from '../src/platform/index.ts';
import { posixPrivateFiles } from '../src/platform/posix.ts';
import { windowsDaemonEnv, windowsHcEnv, windowsHcStart } from '../src/platform/windows-hc.ts';
import { createWindowsHookIpc, hookNonce, hookProof } from '../src/platform/windows-hook.ts';
import { initWindowsInstall, windowsInstallEndpoint } from '../src/platform/windows-install.ts';
import { auditWindowsState, windowsStateSddl } from '../src/platform/windows-state-audit.ts';
import { cmdAttachCommand, windowsCommands } from '../src/platform/windows.ts';

function home(t: TestContext): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'heya-win-phase3-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function hookFixture(t: TestContext) {
  const root = home(t);
  const ipc = createWindowsHookIpc({ protect() {}, write: writeFileSync });
  const accepted: Socket[] = [];
  const authenticated: (() => void)[] = [];
  const listener = await listenHookSocket(root, () => {}, (_request, signal) => {
    authenticated.shift()?.();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('closed')), { once: true }));
  }, { ...ipc, listener(state) {
    const inner = ipc.listener(state);
    return { ...inner, listen(server) {
      server.prependListener('connection', socket => accepted.push(socket));
      return inner.listen(server);
    } };
  } });
  t.after(() => listener.close());
  const { port, token } = JSON.parse(readFileSync(join(root, 'agent', 'hook-endpoint.json'), 'utf8'));
  const open = async () => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => {});
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
    await once(socket, 'connect');
    return { socket, closed };
  };
  const authenticate = async (socket: Socket) => {
    const nonce = hookNonce();
    socket.write(nonce + '\n');
    const [frame] = await once(socket, 'data');
    const serverNonce = frame.toString().slice(0, 64);
    const line = JSON.stringify({ v: 1, op: 'pretool', token: 'session', payload: {} });
    const done = new Promise<void>(resolve => authenticated.push(resolve));
    socket.write(`${hookProof(token, nonce, serverNonce, 'request', line)} ${line}\n`);
    await done;
  };
  return { open, accepted, authenticate };
}

test('Windows hook caps pending connections at 32 and reclaims slots on error and close', { timeout: 9000 }, async t => {
  const { open, accepted } = await hookFixture(t);
  const peers = [];
  for (let i = 0; i < 32; i++) peers.push(await open());
  await (await open()).closed;
  const errored = peers[0]!;
  accepted[0]!.emit('error', new Error('synthetic peer error'));
  await errored.closed;
  const afterError = await open();
  const normal = peers[1]!;
  normal.socket.end();
  await normal.closed;
  const afterClose = await open();
  await (await open()).closed;
  assert.ok(!afterError.socket.destroyed && !afterClose.socket.destroyed);
});

test('Windows hook releases pending slots on authentication but caps all peers at 128', { timeout: 15000 }, async t => {
  const { open, authenticate } = await hookFixture(t);
  const peers = [];
  for (let i = 0; i < 128; i++) {
    const peer = await open();
    await authenticate(peer.socket);
    peers.push(peer);
  }
  await (await open()).closed;
  peers[0]!.socket.end();
  await peers[0]!.closed;
  await authenticate((await open()).socket);
});

test('Windows hook closes a partial nonce about one second after accept', { timeout: 9000 }, async t => {
  const { open } = await hookFixture(t);
  const started = performance.now();
  const peer = await open();
  peer.socket.write('a');
  await peer.closed;
  assert.ok(performance.now() - started >= 900 && performance.now() - started < 3000);
});

test('Windows installation persists a 128-bit suffix and overrides inherited hc routing', t => {
  const state = home(t), other = home(t);
  const files = { protect() {}, write: posixPrivateFiles.write };
  const sid = 'S-1-5-21-1234';
  const env = { USERNAME: 'Name', APPDATA: other, HC_SOCKET: 'inherited', HC_SESSION: 'wrong' };
  assert.equal(windowsHcEndpoint('heya', other, state, env).address, String.raw`\\.\pipe\herdr-core-Name-heya.sock`);
  const record = initWindowsInstall(state, false, files, sid);
  assert.match(record.pipeSuffix, /^[a-f0-9]{32}$/);
  assert.deepEqual(record, { version: 1, sid, heyaHome: state, hcSession: 'heya-' + record.pipeSuffix.slice(0, 12), pipeSuffix: record.pipeSuffix });
  assert.deepEqual(initWindowsInstall(state, false, files, sid), record);
  assert.notEqual(initWindowsInstall(other, false, files, sid).pipeSuffix, record.pipeSuffix);
  const address = String.raw`\\.\pipe\herdr-core-h${record.pipeSuffix}-${record.hcSession}.sock`;
  assert.equal(windowsHcEndpoint('heya', other, state, env).address, address);
  assert.ok(cmdAttachCommand(record.hcSession, 'C:\\hc.exe', 'heya-main', address).startsWith(`set "HC_SOCKET=${address}"& set HC_SESSION=${record.hcSession}&`));
  assert.throws(() => initWindowsInstall(state, false, files, 'S-1-5-99'), /SID/);
  assert.throws(() => windowsHcEndpoint('heya', other, state, env, () => 'S-1-5-99'), /SID/);
  assert.equal(windowsHcEndpoint('other', other, state, env).address, address);
  files.write(join(state, 'runtime', 'windows-install.json'), JSON.stringify({ ...record, heyaHome: state.toUpperCase() }));
  assert.equal(windowsInstallEndpoint(state)?.address, address);
});

test('Windows install migrates only the legacy default session and preserves the installation suffix', t => {
  const state = home(t);
  const files = { protect() {}, write: posixPrivateFiles.write };
  const sid = 'S-1-5-21-1234';
  const install = initWindowsInstall(state, false, files, sid);
  const file = join(state, 'runtime', 'windows-install.json');
  const legacy = { ...install, hcSession: 'heya' };
  files.write(file, JSON.stringify(legacy));
  assert.deepEqual(initWindowsInstall(state, false, files, sid), legacy);
  const before = windowsInstallEndpoint(state)!;
  assert.equal(before.session, 'heya');
  assert.deepEqual(initWindowsInstall(state, true, files, sid), install);
  const after = windowsInstallEndpoint(state)!;
  assert.equal(after.session, install.hcSession);
  assert.notEqual(after.address, before.address);
  assert.deepEqual(initWindowsInstall(state, true, files, sid), install);
  const custom = { ...install, hcSession: 'custom' };
  files.write(file, JSON.stringify(custom));
  assert.deepEqual(initWindowsInstall(state, true, files, sid), custom);
});

test('Windows install records the hc image for existing installations without changing the endpoint', t => {
  const state = home(t);
  const files = { protect() {}, write: posixPrivateFiles.write };
  const sid = 'S-1-5-21-1234';
  const old = initWindowsInstall(state, false, files, sid);
  const endpoint = windowsInstallEndpoint(state);
  const executable = 'C:\\Program Files\\herdr-core.exe';
  const updated = initWindowsInstall(state, true, files, sid, executable);
  assert.deepEqual(updated, { ...old, hcExecutable: executable });
  assert.deepEqual(windowsInstallEndpoint(state), endpoint);
  assert.deepEqual(initWindowsInstall(state, true, files, sid), updated);
});

test('Windows hc server start and terminal.run share the environment whitelist and override routing', async t => {
  const secret = randomBytes(18).toString('hex');
  const environment = { Path: 'C:\\bin', COMMONPROGRAMFILES: 'C:\\common', 'ProgramFiles(x86)': 'C:\\programs',
    SystemRoot: 'C:\\Windows', LC_CTYPE: 'zh_CN.UTF-8', HC_SOCKET: 'wrong', HC_SESSION: 'wrong', HEYA_HC_TEST_SECRET: secret };
  process.env.HEYA_HC_TEST_SECRET = secret;
  t.after(() => { delete process.env.HEYA_HC_TEST_SECRET; });
  const address = String.raw`\\.\pipe\herdr-core-test.sock`;
  const launch = windowsHcStart('C:\\hc.exe', address, 'other', environment);
  assert.deepEqual(launch.env, { PATH: 'C:\\bin', COMMONPROGRAMFILES: 'C:\\common', 'PROGRAMFILES(X86)': 'C:\\programs',
    SYSTEMROOT: 'C:\\Windows', LC_CTYPE: 'zh_CN.UTF-8', HC_SOCKET: address, HC_SESSION: 'other' });
  let terminal: Record<string, unknown> | undefined;
  const hc = new Hc({ socketPath: address, session: 'other', windows: true, commands: windowsCommands }, async (method, params) => {
    if (method === 'terminal.run') terminal = params;
    return { result: method === 'terminal.get' ? { name: 'heya-test', state: 'live', status: { state: 'idle', app: 'codex' } } : {} };
  });
  await hc.createWorkspace({ label: 'heya-test', cwd: 'C:\\', env: { HEYA_AGENT_TOKEN: 'session-token', HC_SOCKET: 'wrong' } });
  await hc.startCodex({ name: 'heya-test', paneId: 'heya-test', config: [] });
  const env = terminal!.env as Record<string, string>;
  assert.equal(env.HC_SOCKET, address);
  assert.equal(env.HC_SESSION, 'other');
  assert.equal(env.HEYA_AGENT_TOKEN, 'session-token');
  assert.ok(!JSON.stringify(env).includes(secret));
});

test('Windows ACL audit checks individual files, repairs and rechecks, and reports only paths', t => {
  const state = home(t);
  const fileNames = ['provider-keys/key-test.secret', 'init-api-key-123456abcdef', 'free/bridge-key', 'agent/hook-endpoint.json',
    'heya.db', 'heya.db-wal', 'heya.db-shm', 'state.db', 'runtime/windows-install.json', 'accounts/example/codex/auth.json'];
  for (const directory of ['provider-keys', 'free', 'agent', 'runtime']) mkdirSync(join(state, directory));
  mkdirSync(join(state, 'accounts/example/codex'), { recursive: true });
  const secret = randomBytes(18).toString('hex');
  const paths = fileNames.map(name => join(state, name));
  for (const path of paths) writeFileSync(path, secret);
  const corrected = new Set<string>(), inspected = new Set<string>();
  const issues = auditWindowsState(state, entries => new Map(entries.flatMap(({ path }, n) => {
    inspected.add(path);
    if (path === paths[4]) return []; // e.g. unsupported filesystem or reparse point
    return [[n, corrected.has(path) || path === state ? 'private' : 'repair'] as const];
  })), { write: writeFileSync, protect(path) {
    if (path === paths[0]) throw new Error(secret);
    if (path !== paths[2]) corrected.add(path);
  } });
  assert.deepEqual(new Set(issues), new Set([paths[0], paths[2], paths[4]]));
  assert.ok(!JSON.stringify(issues).includes(secret));
  for (const path of [state, join(state, 'provider-keys'), join(state, 'accounts'), join(state, 'accounts/example/codex'), ...paths]) assert.ok(inspected.has(path), path);
  assert.ok(!corrected.has(paths[4]!));
});

test('Windows hook retries a peer closed before server authentication once', async t => {
  const root = home(t);
  const ipc = createWindowsHookIpc({ protect() {}, write: writeFileSync });
  let connections = 0, calls = 0;
  const listener = await listenHookSocket(root, () => {}, async () => { calls++; return { ok: true }; }, {
    ...ipc, listener(state) {
      const inner = ipc.listener(state);
      return { ...inner, listen(server) {
        server.prependListener('connection', socket => { if (++connections === 1) socket.destroy(); });
        return inner.listen(server);
      } };
    },
  });
  t.after(() => listener.close());
  assert.deepEqual(await askHookSocketResult(root, { v: 1, token: 'test', op: 'submit', payload: {} }, 3000, ipc), { answer: { ok: true } });
  assert.deepEqual([connections, calls], [2, 1]);
});

test('Windows hc environment admits system and TLS variables while daemon inherits app settings', () => {
  const env = {
    WINDIR: 'windows', SystemDrive: 'C:', PROCESSOR_ARCHITECTURE: 'AMD64', NUMBER_OF_PROCESSORS: '4',
    OS: 'Windows_NT', PSModulePath: 'modules', PUBLIC: 'public', ALLUSERSPROFILE: 'all',
    http_proxy: 'http://proxy', https_proxy: 'https://proxy', no_proxy: 'localhost', NODE_EXTRA_CA_CERTS: 'extra.pem',
    SSL_CERT_FILE: 'cert.pem', CODEX_HOME: 'codex', APP_SETTING: 'custom', hc_socket: 'wrong', Heya_Agent_Token: 'redacted',
  };
  const { APP_SETTING, hc_socket, Heya_Agent_Token, ...allowed } = env;
  assert.deepEqual(windowsHcEnv(env, {}), Object.fromEntries(Object.entries(allowed).map(([key, value]) => [key.toUpperCase(), value])));
  assert.deepEqual(windowsDaemonEnv(env, 'state'), { ...allowed, APP_SETTING, HEYA_HOME: 'state' });
});

test('Windows ACL repair constructs a complete protected descriptor with file-specific inheritance', () => {
  const sid = 'S-1-5-21-1234';
  assert.equal(windowsStateSddl(sid, true), `O:${sid}D:P(A;OICI;FA;;;${sid})(A;OICI;FA;;;SY)`);
  assert.equal(windowsStateSddl(sid, false), `O:${sid}D:P(A;;FA;;;${sid})(A;;FA;;;SY)`);
});
