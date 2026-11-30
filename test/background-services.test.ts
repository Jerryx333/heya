import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandKey, stopBackground, type BackgroundItem, type ProcessRow } from '../src/agent/background.ts';
import { listening, markServices, parseListeners, serviceSweeper, STEADY_MS } from '../src/agent/background-services.ts';
import { Store } from '../src/store/index.ts';
import { taskLogical } from '../src/store/agent-tasks.ts';

const zsh = (command: string) => `/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1-a.sh 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`;
const row = (pid: number, ppid: number, pgid: number, command: string): ProcessRow => ({ pid, ppid, pgid, command });
const command = (id: string, label: string, run: string, service = false): BackgroundItem =>
  ({ id, kind: 'command', label, startedAt: 0, ...service ? { service: true as const } : {}, ...commandKey(run) ? { key: commandKey(run)! } : {} });
const AIW = 'AIW_NO_FORWARD=1 aiw codex /w/heya-wt-team 3600 /tmp/impl-1.md', DEV = 'cd /w && npm run dev', DAEMON = './start-daemon.sh', TESTS = 'node scripts/test.mjs test/a.test.ts';
// Under agent 100: a dispatch (python, then codex), a dev server whose node listens two levels down, a script whose
// child left its tree but not its group and listens, and a test run. Under agent 700: the same dev command, listening.
// And a listener that belongs to none of them.
const ROWS = [row(100, 1, 100, 'claude'), row(200, 100, 200, zsh(AIW)), row(201, 200, 200, 'python ai_worker.py codex'), row(202, 201, 202, 'codex exec'),
  row(300, 100, 300, zsh(DEV)), row(301, 300, 300, 'npm run dev'), row(302, 301, 300, 'node vite'),
  row(400, 100, 400, zsh(DAEMON)), row(401, 1, 400, 'node daemon.mjs'), row(500, 100, 500, zsh(TESTS)),
  row(700, 1, 700, 'claude'), row(710, 700, 710, zsh(DEV)), row(711, 710, 710, 'node vite'), row(900, 1, 900, 'postgres')];
const ITEMS = [command('b1', '在本机重派服务端第一段', AIW, true), command('b2', '起个东西', DEV), command('b3', 'run it', DAEMON), command('b4', 'Run server tests', TESTS, true),
  { id: 'a1', kind: 'agent' as const, label: '起服务的研究员', startedAt: 0 }, command('g1', 'gone', 'npm run preview', true)];

const on = (...pids: number[]) => new Map(pids.map(pid => [pid, ['127.0.0.1:5173']]));

test('lsof -Fpn output: each listening process and its addresses', () => {
  assert.deepEqual([...parseListeners('p302\nf12\nn127.0.0.1:5173\np401\nf3\nn*:8080\nf4\nn*:8081\nf5\nn*:8080\n')], [[302, ['127.0.0.1:5173']], [401, ['*:8080', '*:8081']]]);
  assert.deepEqual([...parseListeners('')], []);
});

test('what listens under a command: below its shell or left in its group; only shells of its own agent', () => {
  assert.deepEqual([...listening(ITEMS, ROWS, on(302, 401, 900), 100)], [['b1', []], ['b2', ['302 127.0.0.1:5173']], ['b3', ['401 127.0.0.1:5173']], ['b4', []]]);
  // Another task runs the same command and listens: not this one's.
  assert.deepEqual([...listening(ITEMS, ROWS, on(711), 100)].map(([id, names]) => [id, names.length]), [['b1', 0], ['b2', 0], ['b3', 0], ['b4', 0]]);
  assert.deepEqual([...listening(ITEMS, ROWS, on(711), 700)], [['b2', ['711 127.0.0.1:5173']]]);
  assert.deepEqual([...listening(ITEMS, ROWS, on(302), 12345)], []);
  // Two commands one character apart are two commands (codex-sol 评审).
  const pair = [command('n1', 'a', 'node server.js --name a_b'), command('n2', 'b', 'node server.js --name ab')];
  assert.deepEqual([...listening(pair, [row(100, 1, 100, 'claude'), row(210, 100, 210, zsh('node server.js --name ab'))], on(210), 100)], [['n2', ['210 127.0.0.1:5173']]]);
});

test('marks: as told; a command not found keeps what was seen, an old guess from words goes, the Artifact watcher stays by name', () => {
  const items: BackgroundItem[] = [...ITEMS, { id: 'o1', kind: 'command', label: '在本机重派服务端第一段', startedAt: 0, service: true },
    { id: 'w1', kind: 'command', label: 'live updates for artifact https://claude.ai/x', startedAt: 0, service: true }];
  const told: Record<string, boolean> = { b1: false, b2: true, b3: true, b4: false, a1: true, w1: false };
  const marked = markServices(items, item => told[item.id])!;
  assert.deepEqual(marked.map(item => [item.id, item.service ?? false]), [['b1', false], ['b2', true], ['b3', true], ['b4', false], ['a1', false], ['g1', true], ['o1', false], ['w1', true]]);
  assert.equal(markServices(marked, item => told[item.id]), undefined);
  assert.equal(markServices(marked, () => undefined), undefined);
});

test('the sweeper: a command is a service once the same process has listened for half a minute; a port open for a moment is not; looks are spaced out', async () => {
  const store = new Store(':memory:');
  try {
    const t0 = Date.parse('2026-11-10T11:00:00.000Z');
    const make = (agentName: string, machine?: string) => {
      const task = store.createAgentTask({ title: 't', cwd: '/w', kind: 'claude', model: null, effort: null, outlet: 'app', ...machine ? { machine } : {} }, () => 'x', t0);
      return store.createAgentSession({ logical: taskLogical(task.id), kind: 'claude', agentName, cwd: '/w', tokenHash: agentName.padEnd(64, 'a').replace(/[^a-f0-9]/g, 'b') }, t0);
    };
    const session = make('tka'), other = make('tkb'), remote = make('tkc', 'example-mac-b');
    const shell = (id: string, description: string, run: string) => ({ id, type: 'shell', status: 'running', description, command: run });
    store.setAgentBackground(session.id, JSON.stringify(stopBackground([shell('b1', '在本机重派服务端第一段', AIW), shell('b2', '起个东西', DEV), shell('b4', 'Run server tests', TESTS)], [], t0)));
    // The same dev command in a task that does not listen, an old guess, and a task on another Mac.
    store.setAgentBackground(other.id, JSON.stringify([...stopBackground([shell('c2', '也起一个', DEV)], [], t0), { id: 'o1', kind: 'command', label: '在本机重派服务端第一段', startedAt: t0, service: true }]));
    store.setAgentBackground(remote.id, JSON.stringify(stopBackground([shell('r2', '远端', DEV)], [], t0)));
    let looks = 0, processLooks = 0, fail = false, listen = new Map([[302, ['*:5173']], [500, ['*:40001']]]);
    const sweeper = serviceSweeper({ store, outputMtime: async () => undefined, processes: async () => { processLooks++; if (fail) throw new Error('ps'); return ROWS; }, listeners: async () => { looks++; return listen; },
      agentPid: async asked => asked.agentName === 'tka' ? 100 : asked.agentName === 'tkb' ? 12345 : 700 });
    const services = (row: { logical: string }) => JSON.parse(store.currentAgentSession(row.logical)!.background!).map((item: BackgroundItem) => item.service ?? false);
    const tick = async (seconds: number) => { sweeper.tick(t0 + seconds * 1000); await sweeper.idle(); };
    // The old guess is due at once and goes; nothing else is known yet.
    await tick(1);
    assert.deepEqual([looks, services(session), services(other)], [1, [false, false, false], [false, false]]);
    // First seen listening: the dev server and, for a moment, the test run. Neither counts yet.
    await tick(6);
    assert.deepEqual([looks, services(session)], [2, [false, false, false]]);
    await tick(20);
    assert.equal(looks, 2);
    // Half a minute on the test's port is gone; the server's is the same process.
    listen = new Map([[302, ['*:5173']]]);
    await tick(6 + STEADY_MS / 1000);
    assert.deepEqual([looks, services(session), services(other), services(remote)], [3, [false, true, false], [false, false], [false]]);
    // A service is looked at each minute: it stopped listening, so it is work again.
    await tick(60);
    assert.equal(looks, 3);
    listen = new Map();
    await tick(100);
    assert.deepEqual([looks, services(session)], [4, [false, false, false]]);
    // One process opening another port at each look never counts (codex-sol 评审): the test run, a new port every time.
    for (const [seconds, port] of [[160, 40002], [190, 40003], [220, 40004]] as const) {
      listen = new Map([[500, [`*:${port}`]]]);
      await tick(seconds);
      assert.deepEqual(services(session), [false, false, false], `port ${port}`);
    }
    listen = new Map();
    // Past the first five minutes: every ten.
    await tick(250);
    await tick(400);
    const before = looks, processesBefore = processLooks;
    await tick(700);
    await tick(900);
    assert.equal(looks, before);
    assert.equal(processLooks, processesBefore + 2, 'activity shares one process table per minute without scanning ports');
    await tick(1001);
    assert.equal(looks, before + 1);
    // A ps that fails is not run again five seconds later.
    fail = true;
    const beforeFailure = processLooks;
    await tick(1700);
    await tick(1710);
    assert.equal(processLooks, beforeFailure + 1);
    // Nothing left running: nothing is looked at.
    for (const row of [session, other, remote]) store.setAgentBackground(row.id, '[]');
    fail = false;
    await tick(9000);
    assert.equal(processLooks, beforeFailure + 1);
  } finally { store.close(); }
});
