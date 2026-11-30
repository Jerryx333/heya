import { beginWaitSample } from '../src/agent/task-wait-observation.ts';
import { taskReportId } from '../src/store/agent-tasks.ts';

import { remoteWaitReason } from '../src/computers/task-wait-state.ts';
import { tasksJson } from '../src/channels/app/task-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskOwnerDispatch } from "../src/store/task-owner-dispatch.ts";
import { Store } from '../src/store/index.ts';
import { NativeState } from '../src/store/native-state.ts';
import { queueContinuation } from '../src/store/agent-continues.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { repoSyncBin } from '../src/agent/tasks.ts';
import { Mover, LOST_MS } from '../src/computers/move.ts';
import { taskWhere } from '../src/computers/where.ts';
import { setTaskPlan } from '../src/store/task-plans.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import type { ComputerRow } from '../src/computers/directory.ts';

function status(fields: Partial<ComputerStatus>): ComputerStatus {
  return { computer: 'B', name: 'mac-b', boot: 'b1', protocol: 1, cores: 10, cpuIdle: 0.9, memTotalMiB: 65536, memFreeMiB: 40000,
    memPressure: 1, userActive: false, onBattery: false, capacity: 3, running: 0, reserved: { cpu: 0, memMiB: 0 },
    agents: [{ kind: 'claude', ready: true }, { kind: 'codex', ready: true }], owns: [], repos: [], ...fields };
}

// A (busy, where the owner works) and B (idle), inbox to inbox, with A's mover.
function setup(t: TestContext) {
  const dirs = [mkdtempSync(join(tmpdir(), 'heya-mv-a-')), mkdtempSync(join(tmpdir(), 'heya-mv-b-'))];
  const [a, b] = dirs.map(dir => new Store(join(dir, 'heya.db'))) as [Store, Store];
  for (const store of [a, b]) store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { a.close(); b.close(); for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
  let now = 10_000_000;
  const clock = () => now;
  const actions: [number, string][] = [];
  let reachable = true;
  const base = { now: clock, kinds: ['claude', 'codex'], log: () => {}, outlet: () => 'app', policy: () => buildGuard({}, [], 60_000) };
  let ha: Handoff, hb: Handoff;
  ha = new Handoff({ ...base, store: a, heyaHome: dirs[0]!, taskDir: () => join(dirs[0]!, 'tasks'), poke: () => {}, taskAction: async () => {},
    send: async (_p, envelopes) => { if (!reachable) throw new Error('down'); return (hb.inbox('A', { envelopes }).body as { stored: string[] }).stored; } });
  hb = new Handoff({ ...base, store: b, heyaHome: dirs[1]!, taskDir: () => join(dirs[1]!, 'tasks'), poke: () => {},
    taskAction: async (id, action) => { actions.push([id, action]); if (action === 'close') b.setAgentTaskStatus(id, 'closed', now); },
    send: async (_p, envelopes) => (ha.inbox('B', { envelopes }).body as { stored: string[] }).stored });
  b.taskReportRelays.add(hb.relay.bind(hb));
  let rows: ComputerRow[] = [{ id: 'B', name: 'mac-b', mode: 'peer', reading: { status: status({}), receivedAt: now }, lastOk: now }];
  const mover = new Mover({ policy: () => buildGuard({}, [], 60_000), store: a, now: clock, log: () => {}, kinds: ['claude'], kick: () => {}, poke: () => {}, dirty: () => false,
    self: () => status({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.1, memFreeMiB: 2000, userActive: true }),
    computers: () => rows.map(row => row.reading ? { ...row, reading: { ...row.reading, receivedAt: now } } : row),
    stop: async (_peer, task, epoch) => { if (!reachable) throw new Error('down'); return ((await hb.stop("A", { task, epoch })).body as { stopped?: boolean }).stopped === true; } });
  const settle = async () => { for (let i = 0; i < 3; i++) { await ha.tick(); await hb.tick(); } };
  const hostedOn = () => b.prepare('SELECT task, epoch FROM computer_hosted ORDER BY task').all() as { task: number; epoch: number }[];
  return { a, b, ha, hb, mover, actions, settle, hostedOn, clock, tick: (ms: number) => { now += ms; },
    down: () => { reachable = false; rows = rows.map(row => ({ id: row.id, name: row.name, mode: row.mode, lastOk: now, error: 'unreachable' })); },
    forgetReadings: (missing = false) => { rows = missing ? [] : [{ id: 'B', name: 'mac-b', mode: 'peer' }]; },
    up: () => { reachable = true; rows = [{ id: 'B', name: 'mac-b', mode: 'peer', reading: { status: status({}), receivedAt: now }, lastOk: now }]; },
    // B runs a heya that takes start-exact.
    exactB: () => { rows = rows.map(row => row.reading ? { ...row, reading: { ...row.reading, status: { ...row.reading.status, features: ['exact-model-v1'] } } } : row); } };
}

function localTask(a: Store, now = 10_000_000) {
  const task = a.createAgentTask({ title: '整理周报', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '[heya 任务 #1] 把周报整理好', now);
  a.prepare("UPDATE agent_requests SET status='answered' WHERE logical='task:1'").run();
  a.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  setTaskPlan(a.db, task.id, ['收数据', '写报告'], now);
  a.reportAgentTask('turn-1', [], task.id, '数据收齐了', 'answered', now, 'report');
  return a.agentTask(task.id)!;
}

for (const back of ['example-mac-a', null]) test(`搬单续跑按回连地址改写仓库检查（${back}）`, async t => {
  const { a, b, mover, settle, clock } = setup(t);
  const home = join(a.inboxDir, '..', '..');
  writeFileSync(join(home, 'computers.json'), JSON.stringify({ computers: [
    { name: 'example-mac-b', host: 'example-mac-b', peer: 'mac-b', ...(back ? { sessions: { home: '/Users/test', back } } : {}) },
    { name: 'other', host: 'other', sessions: { home: '/Users/test', back: 'wrong-mac' } },
  ] }));
  const task = a.createAgentTask({ title: '仓库检查', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' },
    () => `动手前跑 \`${repoSyncBin} check <仓库目录> --peer example-mac-b --peer other\`。\n正文提到 --peer example-mac-b。`, clock());
  a.prepare("UPDATE agent_requests SET status='answered' WHERE logical='task:1'").run();
  a.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  assert.equal((await mover.move(task.id, 'mac-b', false)).ok, true);
  await settle();
  const hosted = b.openAgentTasks()[0]!;
  const prompt = b.queuedAgentRequests(`task:${hosted.id}`)[0]!.content;
  assert.ok(prompt.includes(`\`${repoSyncBin} check <仓库目录>${back ? ' --peer example-mac-a' : ''}\``));
  assert.ok(prompt.includes('正文提到 --peer example-mac-b。'));
});

test('review M2: moving a waiting first-turn continuation sends a resume point', async t => {
  const { a, b, ha, mover, settle } = setup(t);
  const task = localTask(a), id = `task:${task.id}:1`;
  const session = a.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'moving', cwd: '/tmp', tokenHash: 'a'.repeat(64) });
  a.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(id);
  queueContinuation(a, session, [a.agentRequest(id)!], 'first-prompt', 'first-failure', 10_000_000, 'first-session');
  assert.equal((await mover.move(task.id, 'mac-b', false)).ok, true);
  ha.forward(a.agentTask(task.id)!); await settle();
  const hosted = b.openAgentTasks().find(r => r.via === 'peer')!;
  const opening = b.queuedAgentRequests(`task:${hosted.id}`)[0]!.content;
  assert.equal(b.queuedAgentRequests(`task:${hosted.id}`).length, 1, 'the original words must not follow as another message');
  assert.notEqual(opening, a.agentRequest(id)!.content);
  assert.match(opening, /数据收齐了/);
});

test('v3: moving a continuation carries partially executed follow-up words', async t => {
  const { a, b, ha, mover, settle } = setup(t), task = localTask(a);
  a.sendAgentTask(task.id, '再把三月的数据补上', 10_000_100, { requestId: 'app:followup', text: '再把三月的数据补上' });
  const session = a.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'moving', cwd: '/tmp', tokenHash: 'a'.repeat(64) });
  a.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run('app:followup');
  queueContinuation(a, session, [a.agentRequest('app:followup')!], 'follow', 'failure', 10_000_100, 'session');
  assert.equal((await mover.move(task.id, 'mac-b', true)).ok, true);
  ha.forward(a.agentTask(task.id)!); await settle();
  const hosted = b.openAgentTasks().find(r => r.via === 'peer')!;
  const requests = b.queuedAgentRequests(`task:${hosted.id}`);
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.content, /做了一部分[\s\S]*再把三月的数据补上/);
  assert.equal(a.agentRequest('app:followup')!.status, 'interrupted');
});

test('native history stays local after selecting a CLI, even with move confirmation', async t => {
  const { a, b, ha, mover, settle } = setup(t), task = localTask(a), state = new NativeState(a);
  const session = a.createAgentSession({ logical: `task:${task.id}`, kind: 'native-api', agentName: 'native', cwd: task.cwd, tokenHash: 'f'.repeat(64) });
  state.create(session.id, 'native'); state.start(session.id, 'unknown', 'Bash', { command: 'count' }, 0); state.recover();
  assert.deepEqual(await mover.move(task.id, 'mac-b', true), { ok: false, error: 'rules' });
  a.prepare("UPDATE agent_tasks SET machine='peer:B' WHERE id=?").run(task.id);
  a.sendAgentTask(task.id, '继续'); ha.forward(a.agentTask(task.id)!); await settle();
  assert.equal(b.openAgentTasks().length, 0);
  assert.equal(a.queuedAgentRequests(`task:${task.id}`).length, 1);
});

test('owner authorization survives moving a task after its owner turn ended', async t => {
  const { a, b, ha, mover, settle } = setup(t);
  const task = localTask(a);
  a.sendAgentTask(task.id, '继续', 10_000_100, { requestId: 'owner-before-move', text: '继续' });
  a.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  assert.equal(a.agentTaskOwnerSpoke(task.id), true);
  assert.equal((await mover.move(task.id, 'mac-b', false)).ok, true);
  ha.forward(a.agentTask(task.id)!); await settle();
  const hosted = b.openAgentTasks().find(row => row.via === 'peer')!;
  assert.equal(taskOwnerDispatch(b, hosted.id), true);
  // Its resume point is heya's words, not the owner's: no turn there to start tasks on (ledger.ts cause).
  assert.equal(b.agentTaskOwnerSpoke(hosted.id), false);
});

test('the owner moves an idle task whole to the other computer, from a resume point', async t => {
  const { a, b, ha, mover, settle } = setup(t);
  const task = localTask(a);
  assert.equal('moves' in mover, false, 'no move of its own at a turn ');
  assert.equal((await mover.move(task.id, 'mac-b', false)).ok, true);
  a.sendAgentTask(task.id, '接着写报告', 10_000_100);
  assert.equal(a.agentTask(task.id)!.machine, 'peer:B');
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const hosted = b.openAgentTasks().find(row => row.via === 'peer')!;
  const [first, next] = b.queuedAgentRequests(`task:${hosted.id}`);
  assert.match(first!.content, /原来在 example-mac-a 上跑，现在换到这台电脑接着做/);
  assert.match(first!.content, /把周报整理好/);
  assert.match(first!.content, /□ 收数据/);
  assert.match(first!.content, /数据收齐了/);
  assert.match(next!.content, /接着写报告/, 'the new turn follows, at the new epoch');
});

test('moved back from a computer that answers: it closes its copy first, its later words are dropped', async t => {
  const { a, b, ha, mover, actions, settle, hostedOn, clock, tick } = setup(t);
  const task = localTask(a);
  a.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', cwd: task.cwd, agentName: 'local-wait', tokenHash: 'd'.repeat(64) }, clock());
  const lateLocal = beginWaitSample(a, 'local-wait')!;
  assert.equal((await mover.move(task.id, 'mac-b', false)).ok, true);
  lateLocal({ agent_status: 'blocked', blockedKind: 'auth', turn: 2 });
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const copy = hostedOn()[0]!;
  const auth = { kind: 'auth', machineName: 'mac-b' };
  const state = (id: string, epoch: number, seq: number, waitReason: typeof auth | null) => {
    ha.inbox('B', { envelopes: [{ id, task: task.id, epoch, seq, kind: 'state', status: 'idle', waitReason }] });
  };
  const report = (id: string, epoch: number, at: number, event: 'blocked' | 'report') => {
    ha.inbox('B', { envelopes: [{ id, task: task.id, epoch, kind: 'report', at, event, text: id }] });
  };
  const app = { store: a, now: clock, log() {}, options: {
    computers: { list: () => [{ id: 'B', name: 'mac-b', lastOk: clock() }] },
    taskData: () => [{ id: task.id }],
  } } as unknown as AppChannel;
  const reason = () => (tasksJson(app).tasks[0] as { waitReason?: unknown }).waitReason;
  const receivedSeq = () => Number(a.prepare('SELECT stateSeq FROM computer_away WHERE task=?').get(task.id)!.stateSeq);
  assert.equal(reason(), undefined, 'the old local executor returned a blocked sample after the move');
  const seq = receivedSeq();
  state('first-auth', copy.epoch, seq + 1, auth);
  assert.deepEqual(reason(), auth);
  const moved = await mover.move(task.id, 'local', false);
  assert.deepEqual(moved, { ok: true, to: 'example-mac-a' });
  assert.deepEqual(actions, [[copy.task, 'close']]);
  assert.equal(a.agentTask(task.id)!.machine, null);
  const localLatest = a.latestAppTaskReport(task.id);
  report('late-blocked-while-local', copy.epoch, clock(), 'blocked');
  assert.equal(a.latestAppTaskReport(task.id), localLatest);
  assert.equal(reason(), undefined);
  assert.match(a.queuedAgentRequests(`task:${task.id}`).at(-1)!.content, /原来在 mac-b 上跑/);
  // The old copy reports late: neither A nor B's main session hears it.
  const before = a.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE logical='main'").get()!.n;
  b.reportAgentTask('late', [], copy.task, '迟到的回报', 'answered', Date.now(), 'report');
  await settle();
  assert.equal(a.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE logical='main'").get()!.n, before);
  assert.equal(b.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE logical='main'").get()!.n, 0);
  // And to B again: a fresh copy, the old one stays retired.
  assert.equal((await mover.move(task.id, 'mac-b', false)).ok, true);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  assert.equal(hostedOn().filter(row => row.epoch >= 0).length, 1);
  const current = hostedOn().find(row => row.epoch >= 0)!;
  assert.notEqual(current.task, copy.task);
  assert.ok(current.epoch > copy.epoch);
  const currentSeq = receivedSeq();
  state('auth-from-first-epoch', copy.epoch, currentSeq + 100, auth);
  report('late-blocked-from-first-epoch', copy.epoch, clock(), 'blocked');
  assert.equal(receivedSeq(), currentSeq);
  assert.equal(remoteWaitReason(a, a.agentTask(task.id)!, false, clock()), undefined);
  assert.equal(a.latestAppTaskReport(task.id), localLatest);

  // Current executor: a newer report arrives first. The older blocked report still
  // enters history after that report and the complete state that supplies the live auth reason.
  const oldAt = clock();
  tick(1);
  report('newer-report', current.epoch, clock(), 'report');
  state('current-auth', current.epoch, currentSeq + 1, auth);
  tick(1);
  report('older-blocked', current.epoch, oldAt, 'blocked');
  assert.ok(a.agentRequest(taskReportId('computer:B:older-blocked')));
  assert.deepEqual(reason(), auth);
  state('cleared', current.epoch, currentSeq + 2, null);
  assert.equal(reason(), undefined);
  tick(1);
  report('blocked-after-clear', current.epoch, oldAt, 'blocked');
  assert.ok(a.agentRequest(taskReportId('computer:B:blocked-after-clear')));
  assert.equal(reason(), undefined);
});

test('a computer gone quiet: told once at 5 min; moved only with the owner\'s word; told to close when back', async t => {
  const { a, b, ha, hb, mover, actions, settle, hostedOn, tick, down, up } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const copy = hostedOn()[0]!;
  down();
  mover.watch();
  const notices = () => (a.prepare("SELECT content FROM agent_requests WHERE logical='main'").all() as { content: string }[]).filter(row => row.content.includes('连不上'));
  assert.equal(notices().length, 0);
  tick(LOST_MS + 1_000);
  mover.watch(); mover.watch();
  assert.equal(notices().length, 1);
  assert.match(notices()[0]!.content, /task move 1 local --confirm/);
  assert.deepEqual(await mover.move(task.id, 'local', false), { ok: false, error: 'unreachable' });
  assert.equal((await mover.move(task.id, 'local', true)).ok, true);
  assert.equal(a.agentTask(task.id)!.machine, null);
  up();
  await settle();
  void hb;
  assert.deepEqual(actions, [[copy.task, 'close']], 'B closes its copy once it hears');
  assert.equal(b.agentTask(copy.task)!.status, 'closed');
});

// a computer that still sends verified requests is not quiet, but pulling its status keeps
// failing: the task's background snapshot is not trusted, and the 5-minute move warning still comes
// because only a successful pull starts that clock.
test('a computer heard but never answering pulls is not quiet, yet the 5-minute warning still comes', async t => {
  const { a, ha, mover, settle, clock, tick, down } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!); await settle();
  down(); // its status pulls fail; the reading is gone and lastOk stays at the last good pull
  const deps = (mover as unknown as { deps: { computers: () => ComputerRow[] } }).deps;
  const lastPull = clock();
  deps.computers = () => [{ id: 'B', name: 'mac-b', mode: 'peer', lastOk: lastPull, lastHeard: clock() }];
  const reports = () => (a.prepare("SELECT content FROM agent_requests WHERE logical='main'").all() as { content: string }[])
    .filter(row => row.content.includes('连不上'));
  assert.equal(taskWhere({ machine: 'peer:B' }, deps.computers(), clock())!.quiet, false, 'a signed request keeps it out of quiet');
  mover.watch();
  assert.equal(reports().length, 0);
  tick(LOST_MS + 1_000);
  // It is still heard from right now, so quiet stays false; the warning looks at the last pull.
  assert.equal(taskWhere({ machine: 'peer:B' }, deps.computers(), clock())!.quiet, false);
  mover.watch();
  assert.equal(reports().length, 1);
});

for (const missing of [false, true]) test(`restart waits for observed loss, not an old task timestamp (missing directory: ${missing})`, async t => {
  const { a, ha, mover, settle, clock, tick, forgetReadings, up, down } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  tick(60 * 60_000);
  forgetReadings(missing); // A restarted directory has not received its first status yet.
  const reports = () => (a.prepare("SELECT content FROM agent_requests WHERE logical='main'").all() as { content: string }[])
    .filter(row => row.content.includes('连不上'));
  mover.watch();
  assert.equal(reports().length, 0, 'old task activity is not evidence of an outage');
  tick(10_000); mover.watch();
  assert.equal(reports().length, 0);
  tick(LOST_MS - 10_001); mover.watch();
  assert.equal(reports().length, 0);
  tick(1); mover.watch(); mover.watch();
  assert.equal(reports().length, 1);
  assert.match(reports()[0]!.content, /5 分钟连不上/);
  a.sendAgentTask(task.id, '查看进度', clock());
  tick(LOST_MS + 1); mover.watch();
  assert.equal(reports().length, 1, 'task activity must not start a second outage');
  assert.equal(a.agentTask(task.id)!.machine, 'peer:B', 'a warning never takes over the task');
  up(); mover.watch();
  tick(1_000); down(); mover.watch();
  tick(LOST_MS - 1); mover.watch();
  assert.equal(reports().length, 1, 'after recovery the latest successful status starts the clock');
  tick(1); mover.watch();
  assert.equal(reports().length, 2, 'a new real outage is still reported');
});

test('first successful poll clears startup silence before it becomes an outage', async t => {
  const { a, ha, mover, settle, tick, forgetReadings, up } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  tick(60 * 60_000); forgetReadings(); mover.watch();
  tick(10_000); up(); mover.watch();
  tick(LOST_MS); mover.watch();
  const notices = (a.prepare("SELECT content FROM agent_requests WHERE logical='main'").all() as { content: string }[])
    .filter(row => row.content.includes('连不上'));
  assert.equal(notices.length, 0);
});

test('tasks on the same silent computer share the observed outage, even if its directory row disappears', async t => {
  const { a, ha, mover, settle, clock, tick, forgetReadings } = setup(t);
  const first = localTask(a);
  await mover.move(first.id, 'mac-b', false);
  ha.forward(a.agentTask(first.id)!);
  await settle();
  tick(60 * 60_000); forgetReadings(); mover.watch();
  tick(60_000);
  const second = a.createAgentTask({ title: '第二个任务', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '检查进度', clock());
  forgetReadings(true); mover.watch();
  const notices = () => (a.prepare("SELECT content FROM agent_requests WHERE logical='main'").all() as { content: string }[])
    .filter(row => row.content.includes('连不上'));
  tick(LOST_MS - 60_001); mover.watch();
  assert.equal(notices().length, 0);
  tick(1); mover.watch();
  assert.equal(notices().length, 2);
  for (const task of [first, second]) assert.ok(notices().some(row => row.content.includes(`任务 #${task.id}]`) && row.content.includes('5 分钟连不上')));
  tick(LOST_MS); mover.watch();
  assert.equal(notices().length, 2);
});

// codex-sol second review (/Users/example/.heya/agent/tasks/762/review-P5.out).
test('review P5-2 and 3: a stop is true only once the copy closed; a start barred by a stop never starts', async t => {
  const { a, b, ha, hb, mover, settle, hostedOn } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const copy = hostedOn()[0]!;
  const deps = (hb as unknown as { deps: { taskAction: (id: number, action: string) => Promise<unknown> } }).deps;
  const real = deps.taskAction;
  deps.taskAction = async () => { throw new Error('busy'); };
  assert.equal(((await hb.stop('A', { task: task.id, epoch: 2 })).body as { stopped: boolean }).stopped, false);
  assert.equal(((await hb.stop('A', { task: task.id, epoch: 2 })).body as { stopped: boolean }).stopped, false, 'asked again: still not');
  deps.taskAction = real;
  assert.equal(((await hb.stop('A', { task: task.id, epoch: 2 })).body as { stopped: boolean }).stopped, true);
  assert.equal(b.agentTask(copy.task)!.status, 'closed');
  // A stop for a task whose start has not come yet: that start never runs.
  assert.equal(((await hb.stop('A', { task: 77, epoch: 3 })).body as { stopped: boolean }).stopped, true);
  hb.inbox('A', { envelopes: [{ id: 'late-start', task: 77, epoch: 2, kind: 'start', title: 'x', prompt: 'x' }] });
  assert.equal(b.openAgentTasks().filter(row => row.title === 'x').length, 0);
});

test('review P5-4 and 7: while a move waits, nothing goes to the old computer and the owner\'s words stay; one move at a time', async t => {
  const { a, ha, mover, settle } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const deps = (mover as unknown as { deps: { stop: (p: string, t: number, e: number) => Promise<boolean> } }).deps;
  let release!: (v: boolean) => void;
  deps.stop = () => new Promise(resolve => { release = resolve; });
  (ha as unknown as { deps: { moving: (id: number) => boolean } }).deps.moving = id => mover.moving.has(id);
  const moving = mover.move(task.id, 'local', false);
  assert.deepEqual(await mover.move(task.id, 'local', false), { ok: false, error: 'busy' }, 'a second move waits its turn');
  a.sendAgentTask(task.id, '别忘了附上图表', 10_000_500, { requestId: 'app:late', text: '别忘了附上图表' });
  ha.forward(a.agentTask(task.id)!);
  assert.ok(a.queuedAgentRequests(`task:${task.id}`).some(row => row.content.includes('别忘了附上图表')), 'held, not sent');
  release(true);
  assert.equal((await moving).ok, true);
  assert.ok(a.queuedAgentRequests(`task:${task.id}`).some(row => row.content.includes('别忘了附上图表')), 'runs here with the resume point');
});

test('review P5-5: a task whose session is still awake here moves only on the owner\'s word', async t => {
  const { a, mover } = setup(t);
  const task = localTask(a);
  (mover as unknown as { deps: { asleep: (id: number) => boolean } }).deps.asleep = () => false;
  assert.deepEqual(await mover.move(task.id, 'mac-b', false), { ok: false, error: 'awake' });
  assert.equal((await mover.move(task.id, 'mac-b', true)).ok, true);
});

test('review P5-6: one task that cannot start does not hold another task\'s envelopes', async t => {
  const { a, ha } = setup(t);
  const task = localTask(a);
  a.prepare("UPDATE agent_tasks SET machine='peer:B' WHERE id=?").run(task.id);
  const r = ha.inbox('B', { envelopes: [
    { id: 'bad', task: 999, epoch: 0, kind: 'ask', approval: 'f'.repeat(32), tool: 'Bash', preview: 'x', at: 1, expiresAt: 600_001 },
    { id: 'good', task: task.id, epoch: 0, kind: 'report', text: '另一个任务的回报', status: 'answered', remote: 5 }] });
  assert.ok((r.body as { stored: string[] }).stored.includes('good'));
});

// codex-sol third review (/Users/example/.heya/agent/tasks/762/review-P6.out).
test('review P6-4: words the other computer took but never reported done go along; ones it did stay behind', async t => {
  const { a, b, ha, mover, settle } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const hosted = b.openAgentTasks().find(row => row.via === 'peer')!;
  const say = async (id: string, text: string) => { a.sendAgentTask(task.id, text, 10_000_000, { requestId: id, text }); ha.forward(a.agentTask(task.id)!); await settle(); };
  await say('app:m1', '先查一月的数据');
  b.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${hosted.id}`);
  await say('app:m2', '再把二月补上');
  // A report of B's, done with m1 only, lands at A after m2 was sent.
  b.reportAgentTask('b-turn', [], hosted.id, '一月查完了', 'answered', 10_000_000, 'report');
  await settle();
  assert.equal((await mover.move(task.id, 'local', false)).ok, true);
  const resume = a.queuedAgentRequests(`task:${task.id}`).map(row => row.content).join('\n');
  assert.ok(resume.includes('再把二月补上'), 'not done there: goes along');
  assert.ok(!resume.includes('先查一月的数据'), 'reported done there: stays behind');
});

test('review P6-5: a task closed while its move waited stays closed', async t => {
  const { a, ha, mover, settle } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const deps = (mover as unknown as { deps: { stop: (p: string, t: number, e: number) => Promise<boolean> } }).deps;
  let release!: (v: boolean) => void;
  deps.stop = () => new Promise(resolve => { release = resolve; });
  const moving = mover.move(task.id, 'local', false);
  await new Promise(resolve => setImmediate(resolve));
  a.setAgentTaskStatus(task.id, 'closed', 10_000_100);
  release(true);
  assert.deepEqual(await moving, { ok: false, error: 'closed' });
  assert.equal(a.agentTask(task.id)!.status, 'closed');
  assert.equal(a.queuedAgentRequests(`task:${task.id}`).length, 0);
});

test('review P6-2 and 3: no rules to send, nothing goes; a database from before the rules gets their column', async t => {
  const { a, mover } = setup(t);
  const task = localTask(a);
  (mover as unknown as { deps: { policy: () => undefined } }).deps.policy = () => undefined;
  assert.deepEqual(await mover.move(task.id, 'mac-b', false), { ok: false, error: 'rules' });
  const dir = mkdtempSync(join(tmpdir(), 'heya-mv-old-'));
  const old = new Store(join(dir, 'heya.db'));
  t.after(() => { old.close(); rmSync(dir, { recursive: true, force: true }); });
  old.db.exec('CREATE TABLE computer_hosted (task INTEGER PRIMARY KEY, origin TEXT NOT NULL, originTask INTEGER NOT NULL, epoch INTEGER NOT NULL, sent TEXT, at INTEGER NOT NULL, stateSeq INTEGER NOT NULL DEFAULT 0, UNIQUE(origin, originTask))');
  const h = new Handoff({ store: old, now: () => 1, kinds: ['claude'], log: () => {}, outlet: () => 'app', heyaHome: dir, taskDir: () => dir, poke: () => {}, taskAction: async () => {}, send: async () => [] });
  assert.equal(h.policyFor('task:1'), undefined);
});

// codex-sol fourth review (/Users/example/.heya/agent/tasks/762/review-P7.out).
test('review P7-1: words one computer never reported done still go along after it moved on twice', async t => {
  const { a, ha, mover, settle } = setup(t);
  const task = localTask(a);
  await mover.move(task.id, 'mac-b', false);
  ha.forward(a.agentTask(task.id)!);
  await settle();
  a.sendAgentTask(task.id, '记得把三月也算上', 10_000_000, { requestId: 'app:m3', text: '记得把三月也算上' });
  ha.forward(a.agentTask(task.id)!);
  await settle();
  const deps = (mover as unknown as { deps: { computers: () => ComputerRow[] } }).deps;
  const before = deps.computers;
  deps.computers = () => [...before(), { id: 'C', name: 'mac-c', mode: 'peer', reading: { status: status({ computer: 'C', name: 'mac-c' }), receivedAt: 10_000_000 }, lastOk: 10_000_000 }];
  (mover as unknown as { deps: { now: () => number } }).deps.now = () => 10_060_000;
  assert.equal((await mover.move(task.id, 'mac-c', false)).ok, true);
  assert.equal((await mover.move(task.id, 'local', false)).ok, true);
  assert.ok(a.queuedAgentRequests(`task:${task.id}`).some(row => row.content.includes('记得把三月也算上')));
});

test('review P7-2: a task taken before the rules came along is judged by this computer\'s rules alone', async t => {
  const { b, hb } = setup(t);
  b.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at,policy) VALUES (5,?,9,0,1,NULL)').run('A');
  assert.deepEqual(hb.policyFor('task:5'), []);
});

// a task with the owner's image moved before its first turn: the image marker sat past the
// resume point's clip, and the image itself came only with a later message.
// (Moved by load mid-task no more:.)
for (const how of ['owner', 'placed'] as const) test(`a task moved before its first turn (${how}) starts there with its whole first words and the owner's files`, async t => {
  const { a, b, ha, mover, settle } = setup(t);
  mkdirSync(a.inboxDir, { recursive: true });
  const name = '0123456789abcdef0123456789abcdef', image = join(a.inboxDir, name);
  writeFileSync(image, 'png-bytes');
  const words = `[heya 任务 #1] 分析一下\n${'说明'.repeat(3100)}\n\n[老板发来的图片] ${image}`;
  const task = a.createAgentTask({ title: '分析一下', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => words, 10_000_000);
  a.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  if (how === 'owner') assert.equal((await mover.move(task.id, 'mac-b', true)).ok, true);
  else a.prepare("UPDATE agent_tasks SET machine='peer:B' WHERE id=?").run(task.id);
  ha.forward(a.agentTask(task.id)!); await settle();
  const hosted = b.openAgentTasks().find(row => row.via === 'peer')!;
  const asked = b.prepare('SELECT content FROM agent_requests WHERE logical=? ORDER BY createdAt, requestId').all(`task:${hosted.id}`) as { content: string }[];
  assert.equal(asked.length, 1, 'the first words go once, as the start');
  const there = asked[0]!.content.match(/\[老板发来的图片\] (\S+)/)?.[1];
  assert.ok(there && there !== image, 'the marker names the copy on that computer');
  assert.equal(readFileSync(there!, 'utf8'), 'png-bytes');
  assert.ok(asked[0]!.content.includes('说明'.repeat(3100)), 'not clipped');
});

test('a computer refusing a task moved before its first turn gives back its whole first words, not a clipped resume point', async t => {
  const { a, ha, mover } = setup(t);
  const words = `[heya 任务 #1] 分析一下\n${'说明'.repeat(3100)}\n\n[老板发来的图片] /tmp/inbox/x`;
  const task = a.createAgentTask({ title: '分析一下', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => words, 10_000_000);
  a.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  assert.equal((await mover.move(task.id, 'mac-b', true)).ok, true);
  const epoch = (a.prepare('SELECT epoch FROM computer_away WHERE task=?').get(task.id) as { epoch: number }).epoch;
  ha.inbox('B', { envelopes: [{ id: 'r-903', task: task.id, epoch, kind: 'refused', reason: 'full' }] });
  assert.equal(a.agentTask(task.id)!.machine, null);
  const queued = a.queuedAgentRequests(`task:${task.id}`);
  assert.equal(queued.length, 1);
  assert.equal(queued[0]!.content, words);
});

test('有模型合同的任务不搬到旧版 heya：那台接不了 start-exact，会一声不响地丢掉', async t => {
  const { a, mover } = setup(t);
  const task = localTask(a);
  a.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify({ model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }), task.id);
  assert.deepEqual(await mover.move(task.id, 'B', true), { ok: false, error: 'old' });
  assert.equal(a.agentTask(task.id)!.machine, null);
});

test('整单搬家保留 selection，按量同意不继承（复现4）', async t => {
  const { a, b, mover, settle, exactB } = setup(t);
  exactB();
  const selection = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' };
  writeFileSync(join(b.attachmentsDir, '..', 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: '/fake/in', outbox: '/fake/out', failSends: 0 }, outbox: { retryBaseMs: 1000 },
    agents: { claude: { runner: 'claude', label: 'Claude', accounts: { own: { label: 'Own', cost: 'metered', private: true,
      models: [{ id: 'claude-opus-5-5', label: 'Opus', efforts: ['medium'] }] } } } } }));
  const task = localTask(a);
  a.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify(selection), task.id);
  a.metadata(`task-metered:${task.id}`, true);
  assert.equal((await mover.move(task.id, 'B', false)).ok, true);
  const { due } = await import('../src/computers/outbox.ts');
  const start = due(a.db, 'B').find(e => e.kind === 'start-exact')!;
  assert.deepEqual(start.selection, selection); assert.equal(start.meteredOk, false);
  await settle();
  assert.deepEqual(b.openAgentTasks(), []);
  assert.equal(a.prepare('SELECT refused FROM computer_away WHERE task=?').get(task.id)!.refused, 'metered-consent');
});

// 工作单 228 A: a move does not carry the task's yes to metered billing, home either: a task given one for another
// computer (New task's confirm, or a switch there) that comes back here finds only a metered account and stops.
test('A 整单搬回本机不继承按量同意：本机只剩按量账号就停下说明', async t => {
  const f = setup(t);
  const { dirname } = await import('node:path');
  const { taskMeteredOk } = await import('../src/models/task-local.ts');
  const agents = { claude: { runner: 'claude', label: 'Claude', accounts: { own: { label: 'Own', private: true, cost: 'metered',
    models: [{ id: 'claude-opus-5-5', label: 'Opus', efforts: ['medium'] }] } } } };
  writeFileSync(join(dirname(f.a.attachmentsDir), 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: '/fake/in', outbox: '/fake/out', failSends: 0 }, outbox: { retryBaseMs: 1000 }, agents }));
  const task = f.a.createAgentTask({ title: '回本机', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B',
    selection: JSON.stringify({ model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }) }, () => '开始', f.clock());
  f.a.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  f.a.metadata(`task-metered:${task.id}`, true);
  assert.deepEqual(await f.mover.move(task.id, 'local', true), { ok: false, error: 'unbound' });
  const row = f.a.agentTask(task.id)!;
  assert.equal(row.status, 'stopped');
  assert.equal(row.seat, null);
  assert.equal(taskMeteredOk(f.a, task.id), false);
  assert.equal(f.a.queuedAgentRequests(`task:${task.id}`).length, 0);
});

test('A 搬去别台也清掉这一单的按量同意：之后再搬回来同样不继承', async t => {
  const { a, mover, exactB } = setup(t);
  const { taskMeteredOk } = await import('../src/models/task-local.ts');
  exactB();
  const task = localTask(a);
  a.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify({ model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }), task.id);
  a.metadata(`task-metered:${task.id}`, true);
  assert.equal((await mover.move(task.id, 'B', false)).ok, true);
  assert.equal(taskMeteredOk(a, task.id), false);
});

test('B: missing reading is unreachable; confirmed offline move keeps existing rules', async t => {
  const f = setup(t), task = localTask(f.a);
  f.a.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify({ model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }), task.id);
  f.forgetReadings();
  assert.deepEqual(await f.mover.move(task.id, 'B', false), { ok: false, error: 'unreachable' });
  assert.deepEqual(await f.mover.move(task.id, 'B', true), { ok: true, to: 'mac-b' });
});

test('C: moving exact task home resolves the local account; missing model stops without queuing a resume', async t => {
  const f = setup(t);
  const { writeFileSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const agents = { local: { label: 'Claude', runner: 'claude', accounts: { own: { label: 'Own', private: true, cost: 'subscription',
    models: [{ id: 'claude-opus-5-5', label: 'Opus', efforts: ['medium'] }] } } } };
  writeFileSync(join(dirname(f.a.attachmentsDir), 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: '/fake/in', outbox: '/fake/out', failSends: 0 }, outbox: { retryBaseMs: 1000 }, agents }));
  for (const model of ['claude-opus-5-5', 'missing-model']) {
    const task = f.a.createAgentTask({ title: '回本机', cwd: '/tmp', kind: 'codex', model: null, effort: null, outlet: 'app', machine: 'peer:B',
      selection: JSON.stringify({ model: { ns: 'anthropic', id: model }, effort: 'medium' }) }, () => '开始', f.clock());
    f.a.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
    // A contract that does not bind here stops the task, and the move says so rather than ok (复评 N3).
    assert.deepEqual(await f.mover.move(task.id, 'local', true), model === 'claude-opus-5-5' ? { ok: true, to: 'example-mac-a' } : { ok: false, error: 'unbound' });
    const row = f.a.agentTask(task.id)!;
    if (model === 'claude-opus-5-5') {
      assert.deepEqual([row.seat, row.kind, row.model, row.effort], ['local/own:claude-opus-5-5@medium', 'claude', model, 'medium']);
      assert.equal(f.a.queuedAgentRequests(`task:${task.id}`).length, 1);
    } else {
      assert.equal(row.status, 'stopped');
      assert.equal(f.a.queuedAgentRequests(`task:${task.id}`).length, 0);
      assert.match(JSON.stringify(f.a.prepare("SELECT content FROM agent_requests WHERE requestId LIKE 'task-report:%'").all()), /这单在这台接不着做/);
    }
  }
});

test('目标不兼容时不停止原电脑，停机期间变得不兼容则收回本机', async t => {
  const { a, clock } = setup(t), task = localTask(a);
  a.prepare("UPDATE agent_tasks SET machine='peer:B' WHERE id=?").run(task.id);
  let targetProtocol = 2, stops = 0;
  const mover = new Mover({
    store: a, now: clock, log() {}, kinds: ['claude'], poke() {}, kick() {},
    policy: () => buildGuard({}, [], 60_000), self: () => status({ name: '本机' }),
    computers: () => [
      { id: 'B', name: '原机', mode: 'peer', reading: { status: status({}), receivedAt: clock() } },
      { id: 'C', name: '目标', mode: 'peer', reading: { status: status({ protocol: targetProtocol }), receivedAt: clock() } },
    ],
    stop: async () => { stops++; targetProtocol = 2; return true; },
  });
  assert.deepEqual(await mover.move(task.id, 'C', true), { ok: false, error: 'old' });
  assert.equal(stops, 0);
  targetProtocol = 1;
  assert.deepEqual(await mover.move(task.id, 'C', true), { ok: true, to: '本机' });
  assert.equal(stops, 1);
  assert.equal(a.agentTask(task.id)?.machine, null);
  assert.ok(a.queuedAgentRequests(`task:${task.id}`).length);
  assert.ok(a.prepare("SELECT 1 FROM agent_requests WHERE content LIKE '%原电脑已停机%'").get());
});
