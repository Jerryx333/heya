import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { causeOf, LedgerDesk, ledgerForTask, resendLedger, RESEND_MS, type LedgerCall, type LedgerOp } from '../src/computers/ledger.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { taskReportText } from '../src/agent/tasks.ts';
import { needsOf, placeTask } from '../src/computers/placement.ts';
import type { ComputerStatus, Reading } from '../src/computers/types.ts';

// A (where the owner starts tasks, keeps the ledger) and B (where one runs), wired inbox to inbox and ledger to ledger.
function pair(t: TestContext) {
  const dirs = [mkdtempSync(join(tmpdir(), 'heya-led-a-')), mkdtempSync(join(tmpdir(), 'heya-led-b-'))];
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = dirs[0];
  const [a, b] = dirs.map(dir => new Store(join(dir, 'heya.db'))) as [Store, Store];
  for (const store of [a, b]) store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { a.close(); b.close(); for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  let now = 1_000;
  const ran: { task: number; cause: string | null; call: LedgerOp }[] = [];
  const base = { now: () => now, kinds: ['claude'], log: () => {}, outlet: () => 'app', policy: () => buildGuard({}, [], 60_000) };
  let ha: Handoff, hb: Handoff;
  ha = new Handoff({ ...base, store: a, heyaHome: dirs[0]!, taskDir: () => join(dirs[0]!, 'tasks'), poke: () => {}, taskAction: async () => {},
    send: async (_peer, envelopes) => (hb.inbox('A', { envelopes }).body as { stored: string[] }).stored });
  hb = new Handoff({ ...base, store: b, heyaHome: dirs[1]!, taskDir: () => join(dirs[1]!, 'tasks'), poke: () => {}, taskAction: async () => {},
    send: async (_peer, envelopes) => (ha.inbox('B', { envelopes }).body as { stored: string[] }).stored });
  b.taskReportRelays.add(hb.relay.bind(hb));
  const desk = new LedgerDesk({ store: a, now: () => now, run: async (task, cause, call) => { ran.push({ task, cause, call });
    return call.op === 'task.start' ? { ok: true, result: { id: 900 } } : { ok: true, result: {} }; } });
  let down = false;
  const send = async (_origin: string, body: LedgerCall) => {
    if (down) throw new Error('unreachable');
    const reply = await desk.handle('B', body);
    if (reply.status >= 400 && reply.status < 500) throw Object.assign(new Error(`http-${reply.status}`), { refused: true });
    return reply.body as never;
  };
  const settle = async () => { for (let i = 0; i < 3; i++) { await ha.tick(); await hb.tick(); } };
  return { a, b, ha, desk, ran, send, settle, down: (v: boolean) => { down = v; }, tick: (ms: number) => { now += ms; }, now: () => now };
}

// Its session took what is queued: the turn now on them.
const inTurn = (store: Store, id: number) => store.prepare("UPDATE agent_requests SET status='sent', batchId='turn' WHERE logical=? AND status='queued'").run(`task:${id}`);

// The owner opens a task in the App; it runs on B.
async function awayTask(p: ReturnType<typeof pair>) {
  const task = p.a.createAgentTask({ title: '确认朋友版配置', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B',
    ownerText: '确认朋友版配置' }, () => '确认朋友版配置', 1_000);
  p.ha.forward(p.a.agentTask(task.id)!); await p.settle();
  const hosted = p.b.openAgentTasks().find(row => row.via === 'peer')!;
  inTurn(p.b, hosted.id);
  return { task, hosted };
}

test('a hosted task\'s first turn on the owner\'s words starts a task in the ledger where it began', async t => {
  const p = pair(t);
  const { task, hosted } = await awayTask(p);
  // The owner's first words there are the owner's here too, named by their request on A.
  const cause = causeOf(p.b, hosted.id);
  assert.equal(cause, `task:${task.id}:1`);
  const answer = await ledgerForTask(p.b, hosted.id, { op: 'task.start', payload: { title: '签名发布', prompt: '签名并发布' } }, p.send, p.now);
  assert.deepEqual(answer, { ok: true, result: { id: 900 } });
  assert.deepEqual(p.ran.map(r => [r.task, r.cause, r.call.op]), [[task.id, cause, 'task.start']], 'run for A\'s own number of the task');
});

test('托管任务 task start 经 hook 和原机账本成功创建真实子任务', async t => {
  const p = pair(t), { task, hosted } = await awayTask(p);
  const { AgentHookServer } = await import('../src/agent/hook-server.ts');
  const { generateAgentToken, hashAgentToken } = await import('../src/agent/token.ts');
  const home = join(p.a.attachmentsDir, '..');
  const base = { ownerUserId: 'owner', now: p.now, log() {}, destination: () => 'app', guard: buildGuard({}, [], 60_000) };
  const origin = new AgentHookServer({ ...base, store: p.a, tasks: { defaultCwd: home, kinds: ['claude'], poke() {} } });
  const desk = new LedgerDesk({ store: p.a, now: p.now, run: origin.ledgerRun.bind(origin) });
  const send = async (_peer: string, call: LedgerCall) => (await desk.handle('B', call)).body as Awaited<ReturnType<typeof ledgerForTask>>;
  const token = generateAgentToken();
  p.b.createAgentSession({ logical: `task:${hosted.id}`, kind: 'claude', agentName: 'hosted', cwd: hosted.cwd, tokenHash: hashAgentToken(token) });
  const host = new AgentHookServer({ ...base, store: p.b, tasks: { defaultCwd: hosted.cwd, kinds: ['claude'], poke() {} },
    ledger: (id, call) => ledgerForTask(p.b, id, call, send, p.now) });
  const answer = await host.handle({ v: 1, op: 'task', token, payload: { action: 'start', title: '独立复盘', prompt: '核对复盘结果', kind: 'claude' } }, new AbortController().signal);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  const child = p.a.agentTask(Number(answer.id))!;
  assert.equal(child.title, '独立复盘');
  assert.equal(child.parent, task.id);
  assert.equal(p.b.openAgentTasks().length, 1, '子任务记在发起端账本');
  assert.equal(p.a.prepare('SELECT count(*) AS n FROM computer_ledger').get()!.n, 1);
});

test('later owner words count by their request on A; the host cannot claim them', async t => {
  const p = pair(t);
  const { task, hosted } = await awayTask(p);
  p.a.sendAgentTask(task.id, '按你的建议做', 2_000, { requestId: 'app:owner-2', text: '按你的建议做' });
  p.ha.forward(p.a.agentTask(task.id)!); await p.settle();
  inTurn(p.b, hosted.id);
  assert.equal(causeOf(p.b, hosted.id), 'app:owner-2');
  // A body naming words that are not the owner's, or not this task's, does nothing.
  const forged = (cause: string | null): LedgerCall => ({ idem: `forged-${cause ?? 'none'}`.replace(/[^\w-]/g, '-'), task: task.id, epoch: 0, cause, call: { op: 'task.start', payload: { title: 'x', prompt: 'y' } } });
  assert.deepEqual((await p.desk.handle('B', forged(null))).body, { ok: false, error: 'not-asked' });
  assert.deepEqual((await p.desk.handle('B', forged(`task:${task.id}:2`))).body, { ok: false, error: 'not-asked' });
  // Another computer, or one that no longer runs the task, is not heard at all.
  assert.equal((await p.desk.handle('C', forged('app:owner-2'))).status, 403);
  assert.equal((await p.desk.handle('B', { ...forged('app:owner-2'), epoch: 5 })).status, 403);
  assert.equal(p.ran.length, 0);
  // Words older than a day no longer do (a call held while A was away is sent again later, not forever).
  p.tick(25 * 3_600_000);
  assert.deepEqual((await p.desk.handle('B', forged('app:owner-2'))).body, { ok: false, error: 'not-asked' });
  // Asking the schedule list needs no owner words.
  assert.equal((await p.desk.handle('B', { idem: 'list-call-1', task: task.id, epoch: 0, cause: null, call: { op: 'schedule.list' } })).status, 200);
});

test('a call is done once: a resend gets the first answer, never a second task', async t => {
  const p = pair(t);
  const { task } = await awayTask(p);
  const body: LedgerCall = { idem: 'same-call-123', task: task.id, epoch: 0, cause: `task:${task.id}:1`, call: { op: 'task.start', payload: { title: 'x', prompt: 'y' } } };
  const [one, two] = await Promise.all([p.desk.handle('B', body), p.desk.handle('B', body)]);
  const three = await p.desk.handle('B', body);
  assert.deepEqual([one.body, two.body, three.body], [{ ok: true, result: { id: 900 } }, { ok: true, result: { id: 900 } }, { ok: true, result: { id: 900 } }]);
  assert.equal(p.ran.length, 1);
});

test('unreachable: kept, said honestly, sent again later, and the task told what came of it', async t => {
  const p = pair(t);
  const { hosted } = await awayTask(p);
  p.down(true);
  assert.deepEqual(await ledgerForTask(p.b, hosted.id, { op: 'task.start', payload: { title: '签名发布', prompt: '签名' } }, p.send, p.now), { ok: false, error: 'pending' });
  assert.deepEqual(await ledgerForTask(p.b, hosted.id, { op: 'schedule.list' }, p.send, p.now), { ok: false, error: 'unreachable' }, 'a question is not kept');
  const before = p.b.queuedAgentRequests(`task:${hosted.id}`).length;
  p.tick(RESEND_MS + 1);
  await resendLedger(p.b, p.send, p.now);
  assert.equal(p.ran.length, 0, 'still away');
  p.down(false);
  p.tick(RESEND_MS + 1);
  await resendLedger(p.b, p.send, p.now);
  assert.equal(p.ran.length, 1);
  const notes = p.b.queuedAgentRequests(`task:${hosted.id}`).slice(before);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!.content, /现在办好了 #900/);
  p.tick(RESEND_MS + 1);
  await resendLedger(p.b, p.send, p.now);
  assert.equal(p.ran.length, 1, 'answered once');
});

test('an older origin without the route: refused once, not tried again', async t => {
  const p = pair(t);
  const { hosted } = await awayTask(p);
  let calls = 0;
  const old = async () => { calls++; throw Object.assign(new Error('old-origin'), { refused: true }); };
  assert.deepEqual(await ledgerForTask(p.b, hosted.id, { op: 'task.send', payload: { id: 3, text: 'x' } }, old, p.now), { ok: false, error: 'old-origin' });
  p.tick(RESEND_MS + 1);
  await resendLedger(p.b, old, p.now);
  assert.equal(calls, 1);
});

test('a task that started another hears once how it ended, wherever it runs', async t => {
  const p = pair(t);
  const parent = p.a.createAgentTask({ title: '确认朋友版配置', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '确认', 1_000);
  const child = p.a.createAgentTask({ title: '签名发布', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent: parent.id }, () => '签名发布', 1_000);
  p.a.prepare("UPDATE agent_requests SET status='answered' WHERE logical IN (?,?)").run(`task:${parent.id}`, `task:${child.id}`);
  const queued = () => p.a.queuedAgentRequests(`task:${parent.id}`);
  p.a.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(`task:${child.id}:1`);
  p.a.reportAgentTask('child-turn-1', [`task:${child.id}:1`], child.id, '0.3.20 已发布，两边更新清单都是新版。\n\n收工', 'answered', 2_000, 'report');
  assert.equal(queued().length, 1);
  assert.match(queued()[0]!.content, /#\d+「签名发布」已收工/);
  assert.match(queued()[0]!.content, /0\.3\.20 已发布/);
  assert.doesNotMatch(queued()[0]!.content, /收工\s*$/, 'the 收工 line itself is not passed on');
  // Closed later by the owner: told already.
  p.a.setAgentTaskStatus(child.id, 'closed', 3_000);
  assert.equal(queued().length, 1);
  // A child closed without 收工: the parent hears its outcome is not known.
  const other = p.a.createAgentTask({ title: '装手机', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent: parent.id }, () => '装手机', 1_000);
  p.a.setAgentTaskStatus(other.id, 'closed', 4_000);
  assert.equal(queued().length, 2);
  assert.match(queued()[1]!.content, /结果不明/);
  // a report as it really comes, wrapped by heya (header, end marker last), still counts its 「收工」.
  const wrapped = p.a.createAgentTask({ title: '报本机名', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent: parent.id }, () => '报本机名', 1_000);
  p.a.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(`task:${wrapped.id}:1`);
  const body = '本机名是 example-mac-a。\n\n念：测试单报了本机名，不用管。\n\n收工';
  p.a.reportAgentTask('wrapped-turn-1', [`task:${wrapped.id}:1`], wrapped.id, taskReportText(wrapped, 'report', body), 'answered', 4_500, 'report');
  assert.equal(queued().length, 3);
  assert.match(queued()[2]!.content, /#\d+「报本机名」已收工/);
  assert.match(queued()[2]!.content, /本机名是 example-mac-a/);
  assert.doesNotMatch(queued()[2]!.content, /报告结束|本条由后台任务/, 'heya\'s wrapping is not passed on');
  // One that still asks the owner something has not ended: no 收工 note, its question goes up instead.
  const asking = p.a.createAgentTask({ title: '发布', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent: parent.id }, () => '发布', 1_000);
  p.a.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(`task:${asking.id}:1`);
  p.a.reportAgentTask('asking-turn-1', [`task:${asking.id}:1`], asking.id, taskReportText(asking, 'report', '问你：要不要发布？\n\n收工'), 'answered', 4_600, 'report');
  assert.equal(queued().length, 4);
  assert.match(queued()[3]!.content, /「发布」停下来等答复：\n问你：要不要发布？/);
  assert.doesNotMatch(queued()[3]!.content, /已收工/);
  // A task with no parent tells no one.
  const lone = p.a.createAgentTask({ title: '独立', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'x', 1_000);
  p.a.setAgentTaskStatus(lone.id, 'closed', 5_000);
  assert.equal(queued().length, 4);
});

test('a parent running on the other computer gets the note there', async t => {
  const p = pair(t);
  const { task, hosted } = await awayTask(p);
  const child = p.a.createAgentTask({ title: '签名发布', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent: task.id }, () => '签名发布', 1_000);
  p.a.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(`task:${child.id}:1`);
  p.a.reportAgentTask('child-done', [`task:${child.id}:1`], child.id, '发布完成。\n收工', 'answered', 3_000, 'report');
  p.ha.forward(p.a.agentTask(task.id)!); await p.settle();
  assert.ok(p.b.queuedAgentRequests(`task:${hosted.id}`).some(r => /「签名发布」已收工/.test(r.content)));
});

const status = (over: Partial<ComputerStatus>): ComputerStatus => ({ computer: 'mac-b', name: 'example-mac-b', boot: 'b', protocol: 1, cores: 10, cpuIdle: 0.9, memFreeMiB: 16_000,
  memPressure: 1, userActive: false, onBattery: false, capacity: 3, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [{ kind: 'claude', ready: true }], owns: [], repos: [], ...over } as ComputerStatus);
const reading = (over: Partial<ComputerStatus>, at = 10_000): Reading => ({ status: status(over), receivedAt: at });

test('work that is this computer\'s own stays; a child goes where its parent runs; each other computer says why not', () => {
  const busyHere = reading({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.05 });
  const idle = reading({});
  const disk = needsOf({ title: '清理 example-mac-a 磁盘空间并优化清理方案', prompt: '看看哪些能删', agents: ['claude'], home: 'local', homeName: 'example-mac-a' });
  assert.ok(disk.stays);
  const placed = placeTask(disk, busyHere, [idle], 10_000);
  assert.equal(placed.computer, 'local');
  assert.equal(placed.reason, 'stays');
  assert.match(placed.excluded![0]!.why, /发起的电脑/);
  // Research has nothing of this computer's: it goes to the idle one when this one is busy.
  const research = needsOf({ title: '调研三个开源项目', prompt: '比较一下', agents: ['claude'], home: 'local', homeName: 'example-mac-a' });
  assert.equal(research.stays, undefined);
  assert.equal(placeTask(research, busyHere, [idle], 10_000).computer, 'mac-b');
  // With a parent: where it runs, even with this computer not busy; but not past what it must do here.
  const calm = reading({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.9 });
  assert.equal(placeTask(research, calm, [idle], 10_000, 'mac-b').reason, 'with-parent');
  assert.equal(placeTask(research, calm, [idle], 10_000, 'mac-b').computer, 'mac-b');
  assert.equal(placeTask(disk, calm, [idle], 10_000, 'mac-b').computer, 'local');
  // Its parent here, this one busy and the other idle: the idler wins; as idle, it stays with its parent.
  assert.equal(placeTask(research, busyHere, [idle], 10_000, 'local').computer, 'mac-b');
  assert.equal(placeTask(research, reading({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.9 }), [idle], 10_000, 'local').computer, 'local');
  // A full computer says so.
  assert.match(placeTask(research, busyHere, [reading({ running: 3 })], 10_000).excluded![0]!.why, /名额满/);
});

test('the hook server sends a hosted task\'s starts, words and schedules to its ledger; close stays the main session\'s', async t => {
  const { AgentHookServer } = await import('../src/agent/hook-server.ts');
  const { generateAgentToken, hashAgentToken } = await import('../src/agent/token.ts');
  const dir = mkdtempSync(join(tmpdir(), 'heya-led-hook-'));
  const store = new Store(join(dir, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  new Handoff({ store, heyaHome: dir, now: () => 1_000, kinds: ['claude'], log: () => {}, outlet: () => 'app', taskDir: () => dir, poke: () => {}, taskAction: async () => {}, send: async () => [] });
  const hosted = store.createAgentTask({ title: '确认配置', cwd: join(dir, 'x'), kind: 'claude', model: null, effort: null, outlet: 'app', via: 'peer' }, () => '确认', 1_000);
  store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES (?,?,?,?,?)').run(hosted.id, 'A', 869, 0, 1_000);
  const token = generateAgentToken();
  store.createAgentSession({ logical: `task:${hosted.id}`, kind: 'claude', agentName: 'heya-task-x', cwd: dir, tokenHash: hashAgentToken(token) });
  const calls: [number, LedgerOp][] = [];
  const server = new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 60_000), now: () => 1_000, log() {}, destination: () => 'app',
    tasks: { defaultCwd: dir, kinds: ['claude'], poke() {} },
    ledger: async (task, call) => { calls.push([task, call]); return call.op === 'task.start' ? { ok: true, result: { id: 884 } } : { ok: false, error: 'pending' }; } });
  const ask = (op: 'task' | 'schedule', payload: Record<string, unknown>) => server.handle({ v: 1, op, token, payload }, new AbortController().signal);
  // Not in a turn on the owner's words: start is refused, send reaches the origin ledger.
  assert.equal((await ask('task', { action: 'start', title: '签名发布', prompt: '签名' })).error, 'not-asked');
  assert.deepEqual(await ask('task', { action: 'send', id: 3, text: '继续' }), { ok: false, error: 'pending' });
  assert.equal(calls.shift()![1].op, 'task.send');
  store.prepare("UPDATE agent_requests SET status='sent', batchId='turn', origin='owner' WHERE logical=?").run(`task:${hosted.id}`);
  const started = await ask('task', { action: 'start', title: '签名发布', prompt: '签名', cwd: join(dir, 'x'), machine: 'local' });
  assert.deepEqual([started.ok, started.id], [true, 884]);
  const sentStart = calls[0]![1] as { op: 'task.start'; payload: Record<string, unknown> };
  assert.equal(sentStart.op, 'task.start');
  assert.equal('cwd' in sentStart.payload, false, 'no path of this computer goes');
  assert.equal('machine' in sentStart.payload, false, '「local」 here is not that computer');
  assert.deepEqual(await ask('task', { action: 'send', id: 3, text: '继续' }), { ok: false, error: 'pending' });
  assert.deepEqual(await ask('schedule', { action: 'list' }), { ok: false, error: 'pending' });
  assert.deepEqual(calls.map(([task, call]) => [task, call.op]), [[hosted.id, 'task.start'], [hosted.id, 'task.send'], [hosted.id, 'schedule.list']]);
  // Closing tasks is that main session's, as for any task.
  assert.equal((await ask('task', { action: 'close', id: 3 })).error, 'moved-here');
});

test('review: only the owner\'s latest words carry a call, and not for a closed task', async t => {
  const p = pair(t);
  const { task } = await awayTask(p);
  const call = (idem: string, cause: string): LedgerCall => ({ idem, task: task.id, epoch: 0, cause, call: { op: 'task.start', payload: { title: 'x', prompt: 'y' } } });
  p.a.sendAgentTask(task.id, '再看看', 2_000, { requestId: 'app:owner-later', text: '再看看' });
  assert.deepEqual((await p.desk.handle('B', call('older-words-1', `task:${task.id}:1`))).body, { ok: false, error: 'not-asked' });
  assert.deepEqual((await p.desk.handle('B', call('latest-words-1', 'app:owner-later'))).body, { ok: true, result: { id: 900 } });
  p.a.setAgentTaskStatus(task.id, 'closed', 3_000);
  assert.deepEqual((await p.desk.handle('B', call('closed-task-1', 'app:owner-later'))).body, { ok: false, error: 'closed' });
  assert.equal(p.ran.length, 1);
});

test('review: a crash between the work and its answer never does the work twice', async t => {
  const p = pair(t);
  const { task } = await awayTask(p);
  // The heya stopped after claiming the call: the claim is all that is left.
  p.a.prepare(`CREATE TABLE IF NOT EXISTS computer_ledger (peer TEXT NOT NULL, idem TEXT NOT NULL, at INTEGER NOT NULL, reply TEXT NOT NULL, PRIMARY KEY(peer, idem))`).run();
  p.a.prepare('INSERT INTO computer_ledger(peer,idem,at,reply) VALUES (?,?,?,?)').run('B', 'crashed-send-1', 900, '"claimed"');
  const send: LedgerCall = { idem: 'crashed-send-1', task: task.id, epoch: 0, cause: `task:${task.id}:1`, call: { op: 'task.send', payload: { id: 3, text: 'x' } } };
  assert.deepEqual((await p.desk.handle('B', send)).body, { ok: false, error: 'in-doubt' });
  assert.deepEqual((await p.desk.handle('B', send)).body, { ok: false, error: 'in-doubt' }, 'kept so');
  // A start that did create its task before the crash is found by it.
  p.a.prepare('INSERT INTO computer_ledger(peer,idem,at,reply) VALUES (?,?,?,?)').run('B', 'crashed-start-1', 900, '"claimed"');
  const child = p.a.createAgentTask({ title: '签名发布', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent: task.id }, () => 's', 950);
  assert.deepEqual((await p.desk.handle('B', { ...send, idem: 'crashed-start-1', call: { op: 'task.start', payload: { title: 'x', prompt: 'y' } } })).body, { ok: true, result: { id: child.id } });
  assert.equal(p.ran.length, 0);
});

test('review: the note of a late answer is not lost to a crash before it', async t => {
  const p = pair(t);
  const { hosted } = await awayTask(p);
  p.down(true);
  await ledgerForTask(p.b, hosted.id, { op: 'task.start', payload: { title: '签名发布', prompt: '签名' } }, p.send, p.now);
  p.down(false);
  const real = p.b.sendAgentTask.bind(p.b);
  let fail = true;
  (p.b as unknown as { sendAgentTask: typeof real }).sendAgentTask = (...args) => { if (fail) throw new Error('crash before note'); return real(...args); };
  p.tick(RESEND_MS + 1);
  await assert.rejects(resendLedger(p.b, p.send, p.now), /crash before note/);
  fail = false;
  p.tick(RESEND_MS + 1);
  await resendLedger(p.b, p.send, p.now);
  assert.equal(p.ran.length, 1, 'the origin did it once; the resend got the same answer');
  assert.ok(p.b.queuedAgentRequests(`task:${hosted.id}`).some(r => /现在办好了 #900/.test(r.content)));
});

// only naming this computer (or its disk) keeps a task here; what the work is about does not.
test('only naming this computer keeps a task here, not words of what it does', () => {
  for (const title of ['检查这台的服务', '本机重启一下 heya', '看看 example-mac-a 的日志']) assert.ok(needsOf({ title, agents: [], home: 'local', homeName: 'example-mac-a' }).stays, title);
  for (const title of ['部署 heya 服务', '合入后部署', '重启网站的服务', '上线验收：报在哪台电脑', '网站上线前检查', '换版后看看'])
    assert.equal(needsOf({ title, agents: [], home: 'local', homeName: 'example-mac-a' }).stays, undefined, title);
});

// a release needs Heya's signing key; only a computer that reports it takes the task, this one included.
test('a release goes only where the release signing key is, wherever that is', () => {
  const release = needsOf({ title: '签名并发布朋友版 Heya 0.3.20', agents: ['claude'], home: 'local', homeName: 'example-mac-a' });
  assert.deepEqual(release.needs, ['release-key']);
  assert.equal(release.stays, undefined);
  const withKey = (fields: Parameters<typeof reading>[0]) => reading({ ...fields, owns: ['release-key'] });
  // The key here, this one busy, the other idle without it: here, and the other says why not.
  const placed = placeTask(release, withKey({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.05 }), [reading({})], 10_000);
  assert.equal(placed.computer, 'local');
  assert.match(placed.excluded![0]!.why, /发版签名私钥/);
  // The key only there: there, even with this one idle and a parent here.
  const there = placeTask(release, reading({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.95 }), [withKey({ cpuIdle: 0.5 })], 10_000, 'local');
  assert.equal(there.computer, 'mac-b');
  assert.equal(there.reason, 'owns');
  // Nowhere: here, saying so.
  const nowhere = placeTask(release, reading({ computer: 'local', name: 'example-mac-a' }), [reading({})], 10_000, 'local');
  assert.deepEqual([nowhere.computer, nowhere.reason], ['local', 'nowhere']);
  // This one's load unread or its memory critical: the one with the key still takes it (codex-sol review).
  for (const here of [reading({ computer: 'local', name: 'example-mac-a', cpuIdle: null }), reading({ computer: 'local', name: 'example-mac-a', memPressure: 4 })])
    assert.equal(placeTask(release, here, [withKey({})], 10_000).computer, 'mac-b');
});


test('origin ledger: autonomous sends keep source, locks, quota and idempotency', async t => {
  const p = pair(t);
  const { task } = await awayTask(p);
  const { AgentHookServer } = await import('../src/agent/hook-server.ts');
  const { setTaskLock } = await import('../src/store/task-locks.ts');
  const server = new AgentHookServer({ store: p.a, ownerUserId: 'owner', now: p.now, log() {}, destination: () => 'app', guard: buildGuard({}, [], 60_000) });
  const desk = () => new LedgerDesk({ store: p.a, now: p.now, run: server.ledgerRun.bind(server) });
  let ledger = desk(), seq = 0;
  const make = (parent?: number) => p.a.createAgentTask({ title: 'target', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', parent }, () => 'x', p.now());
  const target = make(), child = make(task.id), locked = make(), closed = make();
  setTaskLock(p.a.db, locked.id, { makers: ['test'] }, p.now());
  p.a.setAgentTaskStatus(closed.id, 'closed', p.now());
  const body = (id: number, cause: string | null = null): LedgerCall => ({ idem: `self-send-${++seq}`, task: task.id, epoch: 0, cause, call: { op: 'task.send', payload: { id, text: '请修复并验收' } } });
  const send = async (id: number) => (await ledger.handle('B', body(id))).body;
  assert.deepEqual(await send(task.id), { ok: false, error: 'self' });
  assert.deepEqual(await send(locked.id), { ok: false, error: 'locked' });
  assert.deepEqual(await send(closed.id), { ok: false, error: 'closed' });
  assert.deepEqual((await ledger.handle('B', body(target.id, 'forged-owner'))).body, { ok: false, error: 'not-asked' });
  assert.deepEqual((await ledger.handle('B', { ...body(target.id), call: { op: 'task.start', payload: { title: 'x', prompt: 'x' } } })).body, { ok: false, error: 'not-asked' });
  assert.deepEqual((await ledger.handle('B', { ...body(target.id), call: { op: 'schedule.add', payload: {}, ownerWords: null } })).body, { ok: false, error: 'not-asked' });
  const first = body(target.id);
  assert.deepEqual((await ledger.handle('B', first)).body, { ok: true, result: { id: target.id } });
  ledger = desk();
  assert.deepEqual((await ledger.handle('B', first)).body, { ok: true, result: { id: target.id } });
  assert.match(p.a.queuedAgentRequests(`task:${target.id}`).at(-1)!.content, new RegExp(`（任务 #${task.id} 自己发来的，不是用户的话）`));
  assert.deepEqual(await send(child.id), { ok: true, result: { id: child.id } });
  assert.match(p.a.queuedAgentRequests(`task:${child.id}`).at(-1)!.content, new RegExp(`（你的主任务 #${task.id} 回复你）`));
  for (let i = 0; i < 4; i++) assert.deepEqual(await send(target.id), { ok: true, result: { id: target.id } });
  assert.deepEqual(await send(child.id), { ok: false, error: 'too-many-sends' });
  p.tick(3_600_000);
  assert.deepEqual(await send(target.id), { ok: true, result: { id: target.id } });
  setTaskLock(p.a.db, task.id, { makers: ['test'] }, p.now());
  assert.deepEqual(await send(target.id), { ok: false, error: 'locked' });
});
