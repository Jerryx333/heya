import { enqueue } from '../src/computers/outbox.ts';
import { recordForwarded } from '../src/computers/forwarded.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hc } from '../src/agent/hc.ts';
import { AiOnceError } from '../src/agent/once.ts';
import { StartExits } from '../src/agent/start-exit.ts';
import type { Config } from '../src/config/index.ts';
import { halfwayAskedAt } from '../src/channels/app/task-halfway.ts';
import { LONG_COMMAND_MS, QUIET_STUCK_MS, STUCK_COLUMN_REASONS } from '../src/channels/app/task-columns.ts';
import { columnOf } from '../src/channels/app/task-family-view.ts';
import { taskPresentation } from '../src/channels/app/tasks.ts';
import {
  checkAccount, checkAgentAnswer, checkAgentCli, checkAgentLogin, checkAgentStart, checkBackend, checkHerdr, checkNetwork,
  checkPermissions, checkStuckTasks, cleanScreen, launchAgentState, updateAddresses, runHeyaDoctor, stuckFromDb, type DoctorDeps,
} from '../src/setup/heya-doctor.ts';
import { EMPTY_MANIFEST, type Machine } from '../src/setup/index.ts';
import type { LocalCli } from '../src/setup/local-cli.ts';
import type { PrivacyRecord } from '../src/setup/privacy.ts';
import { Store } from '../src/store/index.ts';
import { recordStartExit, recentStartExits } from '../src/store/start-exits.ts';

const NOW = 1_700_000_000_000;
const config = { agent: { kind: 'codex', hcBin: '/bin/ls', herdrSession: 'heya' }, app: { relay: { url: 'wss://relay.example.com' } } } as unknown as Config;

function local(kind: 'claude' | 'chatgpt', signedIn: boolean | null, version = '0.166.0'): LocalCli {
  return { kind, cli: kind === 'claude' ? 'Claude Code' : 'Codex', found: true, version, signedIn, tooOld: false, added: false, minVersion: '0.165.0' };
}

function deps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
  const base: DoctorDeps = {
    home: '/Users/me', heyaHome: '/tmp/heya-doctor', uid: 501, user: 'me', execPath: '/usr/local/bin/node',
    now: () => NOW, version: '0.3.25',
    config: () => config, agentKind: () => 'codex', engine: true,
    run: () => ({ status: 0, stdout: 'herdr-core 0.5.1' }),
    shell: async () => ({ code: 0, stdout: '\x1b]7;file://localhost/Users/me\x1b\\/bin/ls\n/bin/cat\n', stderr: '' }),
    login: async (_command, args) => ({ code: 0, stdout: args[0] === '--version' ? 'codex-cli 0.166.0' : 'Logged in', stderr: '' }),
    hc: { sessionRunning: async () => true, startDoctor: async () => ({ status: 'ready', agent: { name: 'heya-doctor-1', agent_status: 'idle', pane_id: 'heya-doctor-1' }, screen: '' }) },
    launchAgent: () => 'loaded', daemonRunning: () => true, account: () => ({ state: 'ok', days: 0 }),
    cliVersions: () => ({ codex: { version: '0.166.0', seenAt: NOW } }),
    recentExits: () => [], stuck: () => ({ queued: 0, stuck: 0, errored: 0 }),
    head: async () => true, updateUrls: ['https://updates.example.com/dl/heya'], relayUrl: 'wss://relay.example.com',
    cloudUrls: ['https://cloud.example.com'],
    privacy: () => [], localClis: async () => [local('chatgpt', true)], answer: async () => 'OK',
  };
  return { ...base, ...overrides };
}

test('1 backend: running and installed passes; a stopped daemon or a missing startup item does not', () => {
  assert.equal(checkBackend(deps()).status, 'ok');
  assert.equal(checkBackend(deps({ daemonRunning: () => false })).status, 'fail');
  const missing = checkBackend(deps({ launchAgent: () => 'missing' }));
  assert.equal(missing.status, 'warn');
  assert.match(missing.detail, /启动项没装好/);
  assert.equal(missing.fix?.includes('heya setup --start'), true);
  const notLoaded = checkBackend(deps({ launchAgent: () => 'installed' }));
  assert.equal(notLoaded.status, 'warn');
  assert.match(notLoaded.detail, /启动项不在运行/);
});

test('1 startup item: a plist the App wrote counts as loaded; no plist is missing, an unloaded one is installed', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-launch-agent-'));
  try {
    const dir = join(home, 'Library', 'LaunchAgents'), file = join(dir, 'ai.heya.daemon.plist');
    const machine = (status: number): Machine => ({ home, heyaHome: '/tmp/heya-doctor', manifest: EMPTY_MANIFEST, uid: 501, user: 'me', run: () => ({ status, stdout: '' }) });
    assert.equal(launchAgentState('/tmp/heya-doctor', machine(0)), 'missing');
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, 'written by the Heya App, not what heya setup would render');
    assert.equal(launchAgentState('/tmp/heya-doctor', machine(0)), 'loaded');
    assert.equal(launchAgentState('/tmp/heya-doctor', machine(113)), 'installed');
    const custom = { ...machine(0), launchAgents: join(home, 'custom') };
    assert.equal(launchAgentState('/tmp/heya-doctor', custom), 'missing');
    mkdirSync(join(home, 'custom'), { recursive: true });
    writeFileSync(join(home, 'custom', 'ai.heya.daemon.plist'), '');
    assert.equal(launchAgentState('/tmp/heya-doctor', custom), 'loaded');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('2 herdr-core: present and listening passes; missing or not listening fails', async () => {
  assert.equal((await checkHerdr(deps())).status, 'ok');
  const missing = await checkHerdr(deps({ config: () => ({ agent: { kind: 'codex', hcBin: '/no/such/herdr-core', herdrSession: 'heya' } } as unknown as Config) }));
  assert.equal(missing.status, 'fail');
  assert.match(missing.detail, /herdr-core/);
  assert.equal((await checkHerdr(deps({ hc: { sessionRunning: async () => false, startDoctor: async () => ({ status: 'timeout', screen: '' }) } }))).status, 'fail');
});

test('3 Heya account: signed in passes; revoked and offline fail; a checkout without one only warns', () => {
  assert.equal(checkAccount(deps()).status, 'ok');
  assert.equal(checkAccount(deps({ account: () => ({ state: 'revoked' }) })).status, 'fail');
  assert.equal(checkAccount(deps({ account: () => ({ state: 'offline', days: 4 }) })).status, 'fail');
  // Heya's account is not an Agent sign-in: its button opens the devices page.
  assert.equal(checkAccount(deps({ account: () => ({ state: 'revoked' }) })).action, 'account');
  const dev = checkAccount(deps({ account: () => ({ state: 'unjoined' }), engine: false }));
  assert.equal(dev.status, 'warn');
});

test('4 Agent program: the real path passes, too old fails, the version check disagreement warns', async () => {
  const ok = await checkAgentCli(deps());
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.data?.whence, ['/bin/ls', '/bin/cat']);
  assert.equal(ok.data?.agent, 'codex');
  const old = await checkAgentCli(deps({ login: async () => ({ code: 0, stdout: 'codex-cli 0.100.0' }) }));
  assert.equal(old.status, 'fail');
  const mismatch = await checkAgentCli(deps({ cliVersions: () => ({ codex: { version: '0.160.0', seenAt: NOW } }) }));
  assert.equal(mismatch.status, 'warn');
  assert.match(mismatch.detail, /0\.166\.0/);
  assert.match(mismatch.detail, /0\.160\.0/);
  assert.equal((await checkAgentCli(deps({ shell: async () => ({ code: 1, stdout: '', stderr: 'not found' }) }))).status, 'fail');
  // Only an absolute path that exists and can run counts: a startup file's echo is not the program.
  const noise = await checkAgentCli(deps({ shell: async () => ({ code: 0, stdout: '/etc/hosts\nbin/codex\n/bin/ls\n', stderr: '' }) }));
  assert.deepEqual(noise.data?.whence, ['/bin/ls']);
});

test('5 Agent sign-in: signed in passes, signed out fails, unreadable warns', async () => {
  assert.equal((await checkAgentLogin(deps())).status, 'ok');
  assert.equal((await checkAgentLogin(deps({ localClis: async () => [local('chatgpt', false)] }))).status, 'fail');
  assert.equal((await checkAgentLogin(deps({ localClis: async () => [local('chatgpt', null)] }))).status, 'warn');
});

test('6 real start: live passes; exit 0 on an empty screen gives the set -- fix; exit 2 carries its code and screen', async () => {
  assert.equal((await checkAgentStart(deps())).status, 'ok');
  const empty = await checkAgentStart(deps({ hc: { sessionRunning: async () => true, startDoctor: async () => ({ status: 'exited', exit: { code: 0 }, screen: '' }) } }));
  assert.equal(empty.status, 'fail');
  assert.match(empty.fix ?? '', /set --/);
  const failed = await checkAgentStart(deps({ hc: { sessionRunning: async () => true,
    startDoctor: async () => ({ status: 'exited', exit: { code: 2, reason: 'process_exited' }, screen: '\x1b[31mError: boom\x1b[0m in /Users/me/x' }) } }));
  assert.equal(failed.status, 'fail');
  assert.equal(failed.data?.exit_code, 2);
  assert.equal(failed.data?.reason, 'process_exited');
  assert.deepEqual(failed.data?.screen, ['Error: boom in ~/x']);
  assert.equal((await checkAgentStart(deps({ hc: { sessionRunning: async () => true, startDoctor: async () => ({ status: 'timeout', screen: '' }) } }))).status, 'fail');
  const leftover = await checkAgentStart(deps({ hc: { sessionRunning: async () => true, startDoctor: async () => ({ status: 'ready', screen: '', leftover: 'heya-doctor-abcd1234' }) } }));
  assert.equal(leftover.status, 'fail');
  assert.match(leftover.detail, /1 个体检终端/);
  // A confirmation dialog is its own failure, not a timeout.
  const blocked = await checkAgentStart(deps({ hc: { sessionRunning: async () => true, startDoctor: async () => ({ status: 'blocked', screen: 'Do you trust this folder?' }) } }));
  assert.equal(blocked.status, 'fail');
  assert.match(blocked.detail, /停在一个确认框上/);
  assert.equal(blocked.detail.includes('15 秒'), false);
  assert.equal(blocked.data?.launch, "exec 'codex' '--dangerously-bypass-hook-trust' '--ask-for-approval' 'never' '--sandbox' 'danger-full-access' '-c' 'projects.\"/tmp/heya-doctor/agent/doctor-start\".trust_level=\"trusted\"'");
  assert.equal(blocked.data?.launchCwd, '/tmp/heya-doctor/agent/doctor-start');
});

test('6 real start: hc starts with the Task argv, then kills and removes the terminal', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let alive = false;
  const hc = new Hc({ socketPath: '/unused', shell: '/bin/zsh', pollMs: 1 }, async (method, params) => {
    calls.push({ method, params });
    if (method === 'terminal.run') { alive = true; return { jsonrpc: '2.0', id: 1, result: {} }; }
    if (method === 'terminal.rm') { alive = false; return { jsonrpc: '2.0', id: 1, result: {} }; }
    if (method === 'terminal.kill') return { jsonrpc: '2.0', id: 1, result: {} };
    if (method === 'terminal.get') return alive ? { jsonrpc: '2.0', id: 1, result: { name: 'heya-doctor-abcd1234', state: 'live', status: { state: 'idle' } } }
      : { jsonrpc: '2.0', id: 1, error: { code: -32000, data: { kind: 'not_found' } } };
    if (method === 'terminal.read') return { jsonrpc: '2.0', id: 1, result: { text: '' } };
    return { jsonrpc: '2.0', id: 1, result: {} };
  });
  const result = await hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 50 });
  assert.equal(result.status, 'ready');
  assert.equal(result.leftover, undefined);
  assert.equal(calls.some(call => call.method === 'terminal.kill'), true);
  assert.equal(calls.some(call => call.method === 'terminal.rm'), true);
  const run = calls.find(call => call.method === 'terminal.run')!;
  assert.deepEqual((run.params.argv as string[]).slice(0, 4), ['/bin/zsh', '-l', '-i', '-c']);
  assert.match((run.params.argv as string[])[4]!, /'claude' '--dangerously-skip-permissions' '--setting-sources' 'project,local'/);
  assert.equal((run.params.argv as string[])[5], 'heya-agent');
});

test('7 answer one word: only when asked; an OK passes, a timeout fails', async () => {
  assert.equal((await checkAgentAnswer(deps(), false, new AbortController().signal)).status, 'skip');
  assert.equal((await checkAgentAnswer(deps(), true, new AbortController().signal)).status, 'ok');
  assert.equal((await checkAgentAnswer(deps({ localClis: async () => [local('chatgpt', true)] }), true, new AbortController().signal)).status, 'ok');
  const failed = await checkAgentAnswer(deps({ answer: async () => { throw new AiOnceError('timeout'); } }), true, new AbortController().signal);
  assert.equal(failed.status, 'fail');
  assert.match(failed.detail, /一分钟/);
});

test('8 stuck Tasks: none passes; queued, errored and recent exits warn with the last code', () => {
  assert.equal(checkStuckTasks(deps()).status, 'ok');
  const some = checkStuckTasks(deps({ stuck: () => ({ queued: 2, stuck: 1, errored: 1 }), recentExits: () => [{ at: NOW - 1000, code: 2 }, { at: NOW - 2000, code: 0 }] }));
  assert.equal(some.status, 'warn');
  assert.equal(some.data?.queued, 2);
  assert.equal(some.data?.lastExitCode, 0);
  assert.match(some.detail, /2/);
  // Stuck tasks alone are not a clean checkup: the Task page shows them.
  const stuckOnly = checkStuckTasks(deps({ stuck: () => ({ queued: 0, stuck: 2, errored: 0 }) }));
  assert.equal(stuckOnly.status, 'warn');
  assert.match(stuckOnly.detail, /卡住 2 个/);
});

test('8 stuck Tasks: records come from the store and the router keeps its own recent exits', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-start-exits-'));
  const store = new Store(join(home, 'heya.db'));
  try {
    recordStartExit(store, { at: NOW - 1000, code: 2 });
    recordStartExit(store, { at: NOW - 7_200_000, code: 1 });
    assert.deepEqual(recentStartExits(store, NOW - 3_600_000), [{ at: NOW - 1000, code: 2 }]);
    const exits = new StartExits(exit => recordStartExit(store, exit));
    exits.next('task:1', 1, NOW - 10, 3);
    assert.deepEqual(exits.recent(NOW), [{ at: NOW - 10, code: 3 }]);
    assert.deepEqual(recentStartExits(store, NOW - 1000).at(-1), { at: NOW - 10, code: 3 });
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('8 stuck Tasks: the checkup counts the Task page’s own column reasons', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-doctor-columns-'));
  const store = new Store(join(home, 'heya.db'));
  try {
    const create = (title: string) => store.createAgentTask({ title, cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => `说明 ${id}`, NOW - 600_000);
    const error = create('出错');
    store.reportAgentTask('doctor-error', [`task:${error.id}:1`], error.id, '出错了', 'answered', NOW - 60_000, 'error');
    const blocked = create('停在确认框');
    store.reportAgentTask('doctor-blocked', [`task:${blocked.id}:1`], blocked.id, '停在一个确认框上', 'answered', NOW - 120_000, 'blocked');
    const long = create('长命令');
    store.reportAgentTask('doctor-long', [`task:${long.id}:1`], long.id, '还在跑', 'answered', NOW - QUIET_STUCK_MS - 60_000, 'report');
    store.db.prepare('INSERT INTO agent_sessions(logical,kind,agentName,cwd,tokenHash,status,createdAt) VALUES (?,?,?,?,?,?,?)')
      .run(`task:${long.id}`, 'claude', `task${long.id}`, home, 'a'.repeat(64), 'active', NOW - 300_000);
    store.db.prepare('UPDATE agent_sessions SET background=? WHERE logical=?')
      .run(JSON.stringify([{ id: 'bg', kind: 'command', label: 'sleep', startedAt: NOW - LONG_COMMAND_MS - 1 }]), `task:${long.id}`);
    // Heya asked it about that work half an hour ago and it never answered: now the owner's.
    halfwayAskedAt(store, long.id);
    store.db.prepare('INSERT INTO agent_task_halfway_asked(taskId,requestId,askedAt) VALUES (?,?,?)').run(long.id, `task:${long.id}:1`, NOW - QUIET_STUCK_MS);
    const quiet = create('安静');
    store.db.prepare("UPDATE agent_requests SET status='sent', batchId='quiet-batch', updatedAt=? WHERE requestId=?")
      .run(NOW - QUIET_STUCK_MS - 1, `task:${quiet.id}:1`);
    const healthy = create('正常');
    store.reportAgentTask('doctor-healthy', [`task:${healthy.id}:1`], healthy.id, '收工', 'answered', NOW - 30_000, 'report');

    const queued = create('本机没送出去'), away = create('跨机没送出去'), young = create('还在路上');
    store.prepare('UPDATE agent_requests SET createdAt=? WHERE logical=?').run(NOW - 60_000, `task:${young.id}`);
    const overdue = NOW - QUIET_STUCK_MS - 1;
    store.prepare('UPDATE agent_requests SET createdAt=?,updatedAt=? WHERE logical=?').run(overdue, NOW, `task:${queued.id}`);
    store.prepare("UPDATE agent_tasks SET machine='peer:other',status='running' WHERE id=?").run(away.id);
    store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${away.id}`);
    const ref = `task:${away.id}:1`;
    const envelope = enqueue(store.db, 'other', { task: away.id, epoch: 0, kind: 'start', ref, prompt: 'start' }, overdue);
    recordForwarded(store.db, away.id, ref, envelope, overdue);
    // The Task page's own answer for the same rows, from the App's rules.
    const reasons = new Map<number, ReturnType<typeof columnOf>>();
    for (const task of store.openAgentTasks()) {
      const turnAt = store.inFlightAgentRequests(`task:${task.id}`)[0]?.updatedAt ?? null;
      reasons.set(task.id, columnOf(store, task, taskPresentation(store, task, NOW, false), false, new Set(), NOW, { turnAt }));
    }
    assert.equal(reasons.get(error.id)?.reason, 'error');
    assert.equal(reasons.get(blocked.id)?.reason, 'stuck');
    assert.equal(reasons.get(long.id)?.reason, 'long-command');
    assert.equal(reasons.get(quiet.id)?.reason, 'quiet-stuck');

    assert.deepEqual(reasons.get(queued.id), { column: 'you', reason: 'undelivered' });
    assert.deepEqual(reasons.get(away.id), { column: 'you', reason: 'undelivered' });
    assert.deepEqual(reasons.get(young.id), { column: 'waiting', reason: 'undelivered' });
    const got = stuckFromDb(store.db, NOW);
    const counts = [...reasons.values()];
    assert.equal(got.errored, counts.filter(result => result.reason === 'error').length);
    assert.equal(got.stuck, counts.filter(result => result.column === 'you' && STUCK_COLUMN_REASONS.has(result.reason)).length);
    assert.deepEqual({ queued: got.queued, stuck: got.stuck, errored: got.errored }, { queued: 2, stuck: 5, errored: 1 });
    assert.ok([error.id, blocked.id, long.id, quiet.id].includes(got.taskId!), `taskId ${got.taskId}`);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('9 network: the Heya account’s server decides; the relay and updates are mentioned only when set', async () => {
  assert.equal((await checkNetwork(deps())).status, 'ok');
  // No button: Heya's Settings cannot repair a network.
  assert.equal((await checkNetwork(deps({ head: async () => false }))).action, undefined);
  const all = await checkNetwork(deps());
  for (const said of ['Heya 账号的服务器连得上', '中转站连得上', '更新地址连得上']) assert.equal(all.detail.includes(said), true, said);
  const relayOnly = await checkNetwork(deps({ updateUrls: [] }));
  assert.equal(relayOnly.status, 'ok');
  assert.equal(relayOnly.detail.includes('更新地址'), false);
  // A friend's build without a relay says nothing of one: it asks the account's own servers.
  const noRelay = await checkNetwork(deps({ relayUrl: undefined, updateUrls: [] }));
  assert.equal(noRelay.status, 'ok');
  assert.equal(noRelay.detail, 'Heya 账号的服务器连得上。');
  assert.equal(noRelay.detail.includes('中转站'), false);
  // One node answering is enough; every node down is a failure that names them.
  const oneNode = await checkNetwork(deps({ relayUrl: undefined, updateUrls: [], cloudUrls: ['https://a.example', 'https://b.example'], head: async url => url.includes('b.example') }));
  assert.equal(oneNode.status, 'ok');
  const cloudDown = await checkNetwork(deps({ relayUrl: undefined, updateUrls: [], head: async () => false }));
  assert.equal(cloudDown.status, 'fail');
  assert.match(cloudDown.detail, /cloud\.example\.com/);
  const nothing = await checkNetwork(deps({ relayUrl: undefined, updateUrls: [], cloudUrls: [] }));
  assert.equal(nothing.status, 'ok');
  assert.equal(nothing.detail, '没有要检查的网络地址。');
  assert.equal((await checkNetwork(deps({ head: async url => url.includes('updates') }))).status, 'fail');
  assert.equal((await checkNetwork(deps({ head: async url => !url.includes('relay') }))).status, 'fail');
  assert.deepEqual(updateAddresses({ HEYA_UPDATE_URL: 'https://a.example/x', HEYA_UPDATE_MIRRORS: 'cn=https://cn.example/dl,us=https://us.example/dl' }),
    ['https://a.example/x', 'https://cn.example/dl', 'https://us.example/dl']);
});

const permissions = (overrides: Partial<PrivacyRecord['permissions']> = {}): PrivacyRecord['permissions'] =>
  ({ fullDiskAccess: 'granted', screenRecording: 'granted', accessibility: 'granted', ...overrides });

test('10 permissions: only task sessions and the Heya background, matched by hcBin and the daemon node', () => {
  const none = checkPermissions(deps());
  assert.equal(none.status, 'ok');
  assert.equal(none.detail, '任务会话：还没读到；Heya 后台：还没读到。');
  assert.deepEqual(none.data, { read: 0, denied: 0 });

  const session = { responsible: '/bin/ls', checkedAt: NOW, permissions: permissions({ fullDiskAccess: 'denied', accessibility: 'denied' }) };
  const daemon = { responsible: '/usr/local/bin/node', checkedAt: NOW, permissions: permissions() };
  const others = [
    { responsible: '/usr/bin/python3', checkedAt: NOW, permissions: permissions({ fullDiskAccess: 'denied' }) },
    { responsible: 'sshd-session', checkedAt: NOW, permissions: permissions({ screenRecording: 'denied' }) },
  ];
  const denied = checkPermissions(deps({ privacy: () => [...others, session, daemon] }));
  assert.equal(denied.status, 'warn');
  assert.notEqual(denied.status, 'fail');
  assert.match(denied.detail, /任务会话：完全磁盘访问、辅助功能还没开/);
  assert.match(denied.detail, /Heya 后台：都开了/);
  assert.equal(denied.detail.includes('python3'), false);
  assert.equal(denied.detail.includes('sshd-session'), false);
  assert.deepEqual(denied.data, { read: 2, denied: 2 });

  const missingSession = checkPermissions(deps({ privacy: () => [daemon] }));
  assert.equal(missingSession.status, 'ok');
  assert.equal(missingSession.detail, '任务会话：还没读到；Heya 后台：都开了。');
  const daemonDenied = checkPermissions(deps({ privacy: () => [{ ...daemon, permissions: permissions({ screenRecording: 'denied' }) }] }));
  assert.equal(daemonDenied.status, 'warn');
  assert.match(daemonDenied.detail, /Heya 后台：屏幕录制还没开/);
});

test('screen masking removes escapes, the home path, the user name and key shapes', () => {
  assert.deepEqual(cleanScreen('\x1b[32mhi\x1b[0m /Users/me/a me\n\nsk-live-1234567890', '/Users/me', 'me'),
    ['hi ~/a <user>', '***']);
  // The user name on word boundaries only: a word that contains it stays whole.
  assert.deepEqual(cleanScreen('state me at@example-users-MacBook-Pro.local', '/Users/me', 'me', ['example-users-MacBook-Pro', 'example-users-MacBook-Pro.local']),
    ['state <user> at@<host>']);
});

test('screen masking: Bearer after a key, underscore names, JSON, JWTs, long hex, and lines wrapped at the width', () => {
  const screen = [
    'ANTHROPIC_AUTH_TOKEN=abc123def456',
    'access_token=zzz999yyy888',
    'authorization: Bearer abcdefgh1234ijkl',
    '"token": "jsonvalue123"',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3j',
    'hex 0123456789abcdef0123456789abcdef',
    // A terminal wrapped this one at 80 columns, splitting the Bearer token.
    'Authorization: Bearer 1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWX',
    'YZ0123456789',
  ].join('\n');
  const cleaned = cleanScreen(screen, '/Users/me', 'me', []);
  const [html, access, bearer, json, jwt, hex, wrapped] = cleaned;
  assert.equal(html, 'ANTHROPIC_AUTH_TOKEN=***');
  assert.equal(access, 'access_token=***');
  assert.equal(bearer, 'authorization: ***');
  assert.equal(json, '"token": "***"');
  assert.equal(jwt, 'jwt ***');
  assert.equal(hex, 'hex ***');
  assert.equal(wrapped, 'Authorization: ***');
  const all = cleaned.join('\n');
  for (const secret of ['abc123def456', 'zzz999yyy888', 'abcdefgh1234ijkl', 'jsonvalue123', 'eyJhbGciOiJIUzI1NiJ9', '0123456789abcdef0123456789abcdef', '1234567890abcdefghijklmnopqrstuvwxyz']) {
    assert.equal(all.includes(secret), false, secret);
  }
});

// The shared sample (test/fixtures/heya-doctor-sample.json) is the real shape of
// runHeyaDoctor's output: fail, warn and the sixth item's screen. Go's
// contract and whitelist tests read the same file, so the two sides cannot drift.
const fixtureDeps = (): DoctorDeps => ({
  home: '/Users/me', heyaHome: '/tmp/heya-doctor', uid: 501, user: 'me', hosts: ['example-users-mac.local', 'example-users-mac', 'example-users-MacBook-Pro'],
  execPath: '/usr/local/bin/node', now: () => NOW, version: '0.1.0', config: () => config, agentKind: () => 'codex', engine: true,
  run: () => ({ status: 0, stdout: 'herdr-core 0.5.1' }),
  shell: async () => ({ code: 0, stdout: '\x1b]7;file://localhost/Users/me\x1b\\/bin/ls\n/bin/cat\n', stderr: '' }),
  login: async (_command, args) => ({ code: 0, stdout: args[0] === '--version' ? 'codex-cli 0.166.0' : 'Logged in', stderr: '' }),
  hc: { sessionRunning: async () => true,
    startDoctor: async () => ({ status: 'exited', exit: { code: 2, reason: 'process_exited' },
      screen: '\x1b[32mme@example-users-MacBook-Pro demo\x1b[0m\nANTHROPIC_AUTH_TOKEN=abc123def456\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3j\nVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\nhex 0123456789abcdef0123456789abcdef\n\x1b[31m"token": "jsonvalue123"\x1b[0m' }),
    sweepDoctorTerminals: async () => [] },
  launchAgent: () => 'installed', daemonRunning: () => true, account: () => ({ state: 'ok', days: 0 }),
  cliVersions: () => ({ codex: { version: '0.160.0', seenAt: NOW } }),
  recentExits: () => [{ at: NOW - 1_000, code: 2 }],
  stuck: () => ({ queued: 1, stuck: 1, errored: 1, taskId: 7 }),
  head: async () => true, updateUrls: ['https://updates.example.com/dl/heya'], relayUrl: 'wss://relay.example.com',
  cloudUrls: ['https://cloud.example.com'],
  privacy: () => [
    { responsible: '/bin/ls', checkedAt: NOW, permissions: { fullDiskAccess: 'denied', screenRecording: 'granted', accessibility: 'granted' } },
    { responsible: '/usr/local/bin/node', checkedAt: NOW, permissions: { fullDiskAccess: 'granted', screenRecording: 'granted', accessibility: 'granted' } },
  ],
  localClis: async () => [local('chatgpt', true)],
  answer: async () => 'OK',
});

test('the shared sample is the checkup’s real output shape', async () => {
  const sample = JSON.parse(readFileSync(new URL('./fixtures/heya-doctor-sample.json', import.meta.url), 'utf8'));
  // appVersion is the App's, added to diagnostics.json on the Mac; runHeyaDoctor
  // reports only the engine's version.
  assert.equal(sample.appVersion, '0.3.25');
  const { appVersion: _app, ...engine } = sample;
  assert.deepEqual(await runHeyaDoctor(fixtureDeps()), engine);
  const start = sample.checks.find((check: { id: string }) => check.id === 'agent-start');
  assert.equal(start.status, 'fail');
  assert.deepEqual(start.data.screen, ['<user>@<host> demo', 'ANTHROPIC_AUTH_TOKEN=***', 'Authorization: ***', 'hex ***', '"token": "***"']);
});

test('a checkup already running is shared, never a second real Agent', async () => {
  let starts = 0;
  const shared = deps({ heyaHome: '/tmp/heya-doctor-one-at-a-time', shell: async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return { code: 0, stdout: '/bin/ls\n', stderr: '' };
  }, hc: { sessionRunning: async () => true, startDoctor: async () => { starts++; return { status: 'ready', screen: '' }; } } });
  const [first, second] = await Promise.all([runHeyaDoctor(shared, { answer: true }), runHeyaDoctor(shared, { answer: false })]);
  assert.equal(first, second);
  assert.equal(starts, 1);
  // A plain checkup running does not hand its answer-less result to 试答一句.
  const [plain, asked] = await Promise.all([runHeyaDoctor(shared, { answer: false }), runHeyaDoctor(shared, { answer: true })]);
  assert.notEqual(plain, asked);
  assert.equal(starts, 3);
});

test('the ten checks run in order; a failed prerequisite is skipped, not guessed', async () => {
  const report = await runHeyaDoctor(deps({ daemonRunning: () => false, agentKind: () => 'native-api' }));
  assert.deepEqual(report.checks.map(check => check.id),
    ['daemon', 'herdr', 'account', 'agent-cli', 'agent-login', 'agent-start', 'agent-answer', 'tasks-stuck', 'network', 'permissions']);
  assert.equal(report.checks.find(check => check.id === 'daemon')!.status, 'fail');
  assert.equal(report.checks.find(check => check.id === 'tasks-stuck')!.status, 'skip');
  assert.match(report.checks.find(check => check.id === 'tasks-stuck')!.detail, /先修上面那项/);
  assert.equal(report.checks.find(check => check.id === 'agent-cli')!.status, 'skip');
});

test('periodic task invariants log a missed ask once and surface it in the doctor', async () => {
  const { checkTaskInvariants } = await import('../src/channels/app/task-columns.ts');
  const { setColumnsSwitchedAt } = await import('../src/store/task-destinations.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-doctor-invariants-'));
  const path = join(home, 'heya.db'), store = new Store(path);
  try {
    const at = NOW - QUIET_STUCK_MS - 60_000;
    setColumnsSwitchedAt(store.db, at - 2);
    const task = store.createAgentTask({ title: '停在半路', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', at - 1);
    store.reportAgentTask('doctor-ask-overdue', [`task:${task.id}:1`], task.id, '本轮改了一部分。', 'answered', at, 'report');
    const logs: string[] = [], log = (line: string) => { logs.push(line); };
    const owner = {};
    checkTaskInvariants(owner, path, NOW, log);
    checkTaskInvariants(owner, path, NOW + QUIET_STUCK_MS, log);
    assert.deepEqual(logs, [`app task-invariant task=${task.id} rule=asking-overdue`]);
    const check = checkStuckTasks(deps({ stuck: () => stuckFromDb(store.db, NOW) }));
    assert.equal(check.status, 'warn');
    assert.deepEqual(check.data?.invariants, [{ taskId: task.id, rule: 'asking-overdue' }]);
    assert.match(check.detail, /asking-overdue/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('only the origin checks for overdue halfway asks', async () => {
  const { openTaskColumns } = await import('../src/channels/app/task-columns.ts');
  const { setColumnsSwitchedAt } = await import('../src/store/task-destinations.ts');
  const store = new Store(':memory:');
  try {
    const at = NOW - QUIET_STUCK_MS - 60_000;
    setColumnsSwitchedAt(store.db, at - 2);
    const columnsFor = (via: string | null) => {
      const task = store.createAgentTask({ title: '停在半路', cwd: tmpdir(), kind: 'claude', model: null, effort: null, outlet: 'app', via }, () => '开始', at - 1);
      store.reportAgentTask(`doctor-ask-${task.id}`, [`task:${task.id}:1`], task.id, '本轮改了一部分。', 'answered', at, 'report');
      return openTaskColumns(store.db, NOW).find(row => row.id === task.id)!;
    };
    const origin = columnsFor(null);
    const standIn = columnsFor('peer');
    assert.deepEqual(origin.result, { column: 'waiting', reason: 'asking' });
    assert.deepEqual(standIn.result, origin.result);
    assert.deepEqual(origin.invariants, ['asking-overdue']);
    assert.deepEqual(standIn.invariants, []);
  } finally { store.close(); }
});
