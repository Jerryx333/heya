import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProcesses, stopBackground } from '../src/agent/background.ts';
import { cleanBackground } from '../src/computers/task-progress.ts';
import { longWorkCheck, type TaskFacts } from '../src/channels/app/task-columns.ts';

test('background liveness: CPU time and Stop preservation', () => {
  for (const [time, seconds] of [['1:02.20', 62.2], ['01:02:03.40', 3723.4], ['2-01:02:03', 176523]] as const) {
    const row = parseProcesses(`10 1 10 ${time} claude --model example`)[0]!;
    assert.equal(row.cpuSeconds, seconds); assert.equal(row.command, 'claude --model example');
  }
  const prior = { id: 'b', kind: 'command' as const, label: 'build', startedAt: 10, activeAt: 20 };
  assert.equal((stopBackground([{ id: 'b', type: 'shell', status: 'running' }], [prior], 30)[0] as typeof prior).activeAt, 20);
});
test('background liveness: remote clock validation and old wire shape', () => {
  const old = { kind: 'command', label: 'build', startedAt: 10 };
  assert.equal(JSON.stringify(cleanBackground([old], 100)), JSON.stringify([old]));
  for (const activeAt of [-1, 1.5, '20', Number.MAX_SAFE_INTEGER + 1]) assert.deepEqual(cleanBackground([{ ...old, activeAt }], 100), [old]);
  assert.deepEqual(cleanBackground([{ ...old, activeAt: 200 }], 100), [{ ...old, activeAt: 100 }]);
});
test('background liveness: quiet work replaces age, recent steps still protect it', () => {
  const now = 10_000_000, min = 60_000;
  const f = { now, lastActivity: now - 31 * min, reportAt: 0, executing: false, work: [] } as unknown as TaskFacts;
  assert.equal(longWorkCheck({ ...f, work: [{ startedAt: now - 180 * min, activeAt: now - 5 * min }] }), 'none');
  const work = [{ startedAt: now - 25 * min, activeAt: now - 21 * min }];
  assert.equal(longWorkCheck({ ...f, work }), 'ask');
  assert.equal(longWorkCheck({ ...f, work, lastActivity: now - 10 * min }), 'none');
});

import { Store } from '../src/store/index.ts';
import { serviceSweeper } from '../src/agent/background-services.ts';
import { BackgroundStateGate } from '../src/computers/handoff-liveness.ts';
import type { BackgroundItem, ProcessRow } from '../src/agent/background.ts';

test('background liveness: shared sweep, baseline, three signals, no writes while quiet and Stop races', async () => {
  const store = new Store(':memory:');
  try {
    const start = 10_000_000;
    const make = (machine?: string, kind = 'claude') => {
      const task = store.createAgentTask({ title: 'build', cwd: '/tmp/fake', kind, model: null, effort: null, outlet: 'app', machine }, () => 'test', start);
      return store.createAgentSession({ logical: `task:${task.id}`, kind, agentName: `a${task.id}`, cwd: '/tmp/fake', tokenHash: String(task.id).padStart(64, 'a') }, start);
    };
    const session = make(), remote = make('peer:other'), codex = make(undefined, 'codex');
    const base: BackgroundItem = { id: 'b', kind: 'command', label: 'build', startedAt: start, key: 'key' };
    const initial: BackgroundItem[] = [base, { ...base, id: 's', service: true }, { ...base, id: 'a', kind: 'agent' }];
    for (const s of [session, remote, codex]) store.setAgentBackground(s.id, JSON.stringify(initial));
    const read = () => JSON.parse(store.currentAgentSession(session.logical)!.background!) as BackgroundItem[];
    let rows: ProcessRow[] = [{ pid: 10, ppid: 1, pgid: 10, command: 'claude', cpuSeconds: 0 }, { pid: 11, ppid: 10, pgid: 11, command: 'build', cpuSeconds: 1 }];
    let writes = 0, ps = 0, mtime = 100, agentMtime: number | undefined, fail = false, missing = false, race: (() => void) | undefined;
    const set = store.setAgentBackground.bind(store);
    store.setAgentBackground = (id, value) => { writes++; return set(id, value); };
    const deps = { store, processes: async () => { ps++; if (fail) throw new Error('ps'); return rows; }, listeners: async () => new Map(),
      agentPid: async () => missing ? undefined : 10, outputMtime: async (_session: AgentSession, item: BackgroundItem) => { race?.(); race = undefined; return item.kind === 'agent' ? agentMtime : mtime; } };
    let sweep = serviceSweeper(deps);
    const tick = async (minutes: number) => { sweep.tick(start + minutes * 60_000); await sweep.idle(); };
    await tick(0);
    assert.equal(writes, 0, 'first look only builds baseline');
    await tick(1);
    assert.equal(read()[0]!.activeAt, start, 'first quiet sample publishes baseline time, not now');
    const quietWrites = writes;
    await tick(2);
    assert.equal(writes, quietWrites, 'unchanged quiet sample never writes');
    rows[1]!.cpuSeconds = 1.01;
    await tick(3);
    assert.equal(writes, quietWrites, '0.01s is jitter');
    rows[1]!.cpuSeconds = 1.21;
    await tick(4);
    assert.equal(read()[0]!.activeAt, start + 4 * 60_000);
    rows.push({ pid: 12, ppid: 11, pgid: 11, command: 'child', cpuSeconds: 0 });
    await tick(5);
    assert.equal(read()[0]!.activeAt, start + 5 * 60_000, 'grandchild pid change');
    mtime++;
    agentMtime = start + 5 * 60_000;
    await tick(6);
    assert.equal(read()[0]!.activeAt, start + 6 * 60_000, 'output mtime');
    assert.equal(read()[1]!.activeAt, undefined, 'a service never stamps activity');
    assert.equal(read()[2]!.activeAt, agentMtime, 'a subagent gets its own output timestamp');
    for (const s of [remote, codex]) assert.equal(store.currentAgentSession(s.logical)!.background, JSON.stringify(initial));
    race = () => set(session.id, JSON.stringify([read()[0], { ...base, id: 'new', startedAt: start + 7 * 60_000 }, initial[1]]));
    mtime++;
    await tick(7);
    assert.deepEqual(read().map(item => item.id), ['b', 'new', 's']);
    assert.equal(read()[0]!.startedAt, base.startedAt);
    assert.equal(read()[0]!.key, base.key);
    assert.equal(read()[2]!.service, true);
    assert.equal(read()[1]!.activeAt, undefined, 'a job added during sampling has no observation yet');
    const saved = store.currentAgentSession(session.logical)!.background, beforeRestart = writes;
    sweep = serviceSweeper(deps);
    await tick(8);
    assert.equal(writes, beforeRestart, 'restart only builds baseline');
    assert.equal(store.currentAgentSession(session.logical)!.background, saved);
    missing = true; mtime++;
    await tick(9);
    assert.equal(writes, beforeRestart, 'no agent pid skips');
    missing = false; fail = true;
    await tick(10);
    assert.equal(writes, beforeRestart, 'ps failure skips');
    const failedPs = ps;
    await tick(10.1);
    assert.equal(ps, failedPs, 'failure does not retry within a minute');
  } finally { store.close(); }
});

test('background liveness: state gate delays only activity changes and sends newest at 60s', () => {
  const gate = new BackgroundStateGate();
  const state = (activeAt: number, status = 'idle') => JSON.stringify({ status, background: [{ kind: 'command', label: 'build', startedAt: 0, activeAt }] });
  assert.equal(gate.ready(1, state(1), null, 0), true); gate.sent(1, 0);
  assert.equal(gate.ready(1, state(2), state(1), 5000), false);
  assert.equal(gate.ready(1, state(3), state(1), 59_999), false);
  assert.equal(gate.ready(1, state(4), state(1), 60_000), true); gate.sent(1, 60_000);
  assert.equal(gate.ready(1, state(4), state(4), 120_000), false);
  assert.equal(gate.ready(1, state(5, 'running'), state(4), 65_000), true);
  assert.equal(gate.ready(1, state(5), null, 65_000), true, 'explicit invalidation stays immediate');
});

import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outputMtimes } from '../src/agent/background-liveness.ts';
import type { AgentSession } from '../src/store/index.ts';

test('background output discovery uses arbitrary work directory and cached path, missing means no signal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'heya-output-'));
  try {
    const tasks = join(root, '-arbitrary-work-dir', 'session-1', 'tasks');
    await mkdir(tasks, { recursive: true });
    const path = join(tasks, 'b.output');
    await writeFile(path, ''); await utimes(path, 100, 100);
    const read = outputMtimes(root), session = { sessionId: 'session-1' } as AgentSession;
    const item: BackgroundItem = { id: 'b', kind: 'command', label: 'build', startedAt: 1 };
    assert.equal(await read(session, item), 100_000);
    await utimes(path, 101, 101);
    assert.equal(await read(session, item), 101_000);
    assert.equal(await read(session, { ...item, id: 'missing' }), undefined);
    assert.equal(await read(session, { ...item, id: '../b' }), undefined);
    await rm(path);
    assert.equal(await read(session, item), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('background liveness: a restarted caffeinate under the agent is not activity', async () => {
  const store = new Store(':memory:');
  try {
    const start = 10_000_000;
    const task = store.createAgentTask({ title: 'build', cwd: '/tmp/fake', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'test', start);
    const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: `a${task.id}`, cwd: '/tmp/fake', tokenHash: String(task.id).padStart(64, 'a') }, start);
    store.setAgentBackground(session.id, JSON.stringify([{ id: 'b1', kind: 'command', label: 'build', startedAt: start }]));
    let caffeinate = 50;
    const rows = (): ProcessRow[] => [
      { pid: 10, ppid: 1, pgid: 10, command: 'claude', cpuSeconds: 1 },
      { pid: 20, ppid: 10, pgid: 20, command: '/bin/zsh -c build', cpuSeconds: 0 },
      { pid: caffeinate, ppid: 10, pgid: caffeinate, command: 'caffeinate -i -t 300', cpuSeconds: 0 },
    ];
    const sweeper = serviceSweeper({ store, processes: async () => rows(), listeners: async () => new Map(), agentPid: async () => 10, outputMtime: async () => undefined });
    const look = async (at: number) => { sweeper.tick(at); await sweeper.idle(); };
    await look(start); await look(start + 60_000);
    const first = (JSON.parse(store.currentAgentSession(`task:${task.id}`)!.background!) as BackgroundItem[])[0]!.activeAt;
    caffeinate = 51;
    await look(start + 120_000);
    assert.equal((JSON.parse(store.currentAgentSession(`task:${task.id}`)!.background!) as BackgroundItem[])[0]!.activeAt, first);
  } finally { store.close(); }
});
