import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { taskData, switchTaskSeat } from '../src/agent/tasks.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { due } from '../src/computers/outbox.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { taskMeteredOk, localRefusal } from '../src/models/task-local.ts';
import { reopenTask } from '../src/agent/reopen.ts';
import type { Offer, Selection } from '../src/models/types.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

// Heya switches a running task to a model billed by use after the owner confirms. The yes goes with that one
// switch (PUT seat `meteredOk:true`), is kept as the task's (`task-metered:<id>`) on the computer that asked and the
// one running it, and is not passed to another task, a later different choice in a message, or a move (move.ts).
const agents = { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
  sub: { label: 'Claude 订阅', cost: 'subscription', private: true,
    models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', maker: 'anthropic', efforts: ['medium', 'high'] }] },
  deepseek: { label: 'DeepSeek', cost: 'metered', private: true,
    models: [{ id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', maker: 'deepseek', efforts: ['low', 'high'] }] } } } };
const opus: Selection = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' };
const flash: Selection = { model: { ns: 'deepseek', id: 'deepseek-flash' }, effort: 'low' };
const flashHigh: Selection = { ...flash, effort: 'high' };
const offers: Offer[] = [
  { selection: opus, label: 'Opus 5.5', maker: 'anthropic', billing: 'subscription', local: false },
  { selection: flash, label: 'DeepSeek V4.1 Flash', maker: 'deepseek', billing: 'metered', local: false },
  { selection: flashHigh, label: 'DeepSeek V4.1 Flash', maker: 'deepseek', billing: 'metered', local: false },
];
const config = (home: string) => writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
  discord: { transport: 'file', ownerUserId: 'owner', inbox: '/fake/in', outbox: '/fake/out', failSends: 0 }, outbox: { retryBaseMs: 1000 }, agents }));

// The computer the owner works at: Heya's routes and the Handoff that tells the computer B running the task.
function origin(t: TestContext, peerOffers: Offer[] = offers, withCatalog = false) {
  const home = mkdtempSync(join(tmpdir(), 'heya-metered-switch-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  if (withCatalog) config(home);
  const store = new Store(join(home, 'heya.db')), now = 1_000_000;
  store.setEventOutlets({ ownerUserId: 'owner' });
  const seats = withCatalog ? activeSeats(store, agents as never) : {};
  let ha: Handoff | undefined;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, log: () => {}, taskAction: async () => ({ status: 'idle' }),
    taskStart: { defaultCwd: home, kinds: ['claude', 'codex'], heyaHome: home, destination: () => 'app', poke: () => {} },
    taskData: () => taskData(store.agentTasksSince(0)),
    computers: { routes: { matches: () => false } as never, name: () => 'This Mac',
      list: () => [{ id: 'B', name: 'Studio', mode: 'peer', offers: peerOffers }],
      select: (task, selection, meteredOk) => ha?.select(task, selection, meteredOk) } });
  ha = new Handoff({ store, heyaHome: home, now: () => now, taskDir: () => join(home, 'tasks'), poke: () => {},
    send: async () => [], taskAction: async () => {}, kinds: ['claude', 'codex'], outlet: () => 'app', log: () => {},
    featuresOf: () => ['exact-model-v1', 'settings-sync-v1'], policy: () => buildGuard({}, [], 60_000) });
  const key = deviceKey(), device = 'm'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(async () => { channel.stop(); await ha!.tick(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const peer = (title = '跨机 exact') => store.createAgentTask({ title, cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app',
    machine: 'peer:B', selection: JSON.stringify(opus) }, () => '比较三个库', now);
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result: { status: number; body: unknown } | undefined;
    const response = { json: (status: number, value: unknown) => { result = { status, body: value }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result!;
  };
  return { home, store, peer, call, handoff: () => ha!, now };
}

// The computer B running it: a subscription Opus and a metered DeepSeek, seats switched as the daemon does.
function host(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-metered-host-'));
  config(home);
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const handoff = new Handoff({ store, heyaHome: home, taskDir: () => join(home, 'tasks'), now: () => 1000, kinds: ['claude'], log: () => {},
    outlet: () => 'app', poke: () => {}, taskAction: async () => {}, send: async () => [],
    switchSeat: (id: number, input: { seat: unknown; model?: unknown; effort?: unknown }) => switchTaskSeat(store, id, input, activeSeats(store, agents as never)) } as never);
  let n = 0;
  const send = (envelope: Record<string, unknown>) => handoff.inbox('A', { envelopes: [{ id: `e${++n}`, task: 1, epoch: 0, ...envelope }] });
  send({ kind: 'start-exact', selection: opus, meteredOk: false, prompt: '开始', policy: buildGuard({}, [], 60_000) });
  const task = store.openAgentTasks()[0]!;
  const refusals = () => due(store.db, 'A').filter(e => e.kind === 'selection-refused').map(e => e.reason);
  return { home, store, send, task, refusals };
}

test('跨机换到按量：不带确认回 metered-consent，什么也不改', async t => {
  const f = origin(t), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash }), { status: 400, body: { error: 'metered-consent' } });
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: false }), { status: 400, body: { error: 'metered-consent' } });
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: 'yes' }), { status: 400, body: { error: 'invalid' } });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);
  assert.equal(taskMeteredOk(f.store, task.id), false);
  assert.equal(due(f.store.db, 'B').filter(e => e.kind === 'selection').length, 0);
});

test('跨机换到按量带确认：改 selection、发起端记同意、信封带 meteredOk', async t => {
  const f = origin(t), task = f.peer(), other = f.peer('另一单');
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true }),
    { status: 200, body: { selection: flash, changed: true } });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), flash);
  assert.equal(taskMeteredOk(f.store, task.id), true);
  const sent = due(f.store.db, 'B').filter(e => e.kind === 'selection');
  assert.deepEqual(sent.map(e => [e.selection, e.meteredOk]), [[flash, true]]);
  // Later messages carry the selection, never a yes of their own: the computer has it already switched.
  f.store.sendAgentTask(task.id, '接着做', f.now);
  f.handoff().forward(f.store.agentTask(task.id)!);
  const message = due(f.store.db, 'B').find(e => e.kind === 'message')!;
  assert.deepEqual([message.selection, message.meteredOk], [flash, undefined]);
  // Another task is not covered by it: its start says no.
  assert.equal(taskMeteredOk(f.store, other.id), false);
  f.handoff().forward(f.store.agentTask(other.id)!);
  assert.equal(due(f.store.db, 'B').find(e => e.kind === 'start-exact' && e.task === other.id)!.meteredOk, false);
});

test('订阅模型照旧：不问、不记同意，信封不带 meteredOk；多给 meteredOk 也不当成同意', async t => {
  const f = origin(t, [offers[0]!, { ...offers[0]!, selection: { ...opus, effort: 'high' } }]), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  const high = { ...opus, effort: 'high' as const };
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: high, meteredOk: true }), { status: 200, body: { selection: high, changed: true } });
  assert.equal(taskMeteredOk(f.store, task.id), false);
  assert.deepEqual(due(f.store.db, 'B').filter(e => e.kind === 'selection').map(e => e.meteredOk), [undefined]);
});

test('那台还没开起来就换到按量：开单信封带上这一单的同意', async t => {
  const f = origin(t), task = f.peer();
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true }), { status: 200, body: { selection: flash, changed: true } });
  // Not started there yet: nothing to switch, the start carries the choice and the yes.
  assert.equal(due(f.store.db, 'B').filter(e => e.kind === 'selection').length, 0);
  f.handoff().forward(f.store.agentTask(task.id)!);
  const start = due(f.store.db, 'B').find(e => e.kind === 'start-exact')!;
  assert.deepEqual([start.selection, start.meteredOk], [flash, true]);
});

test('执行端：带确认的 selection 信封换到按量并记同意，之后的消息照常解析，关掉再开也行', async t => {
  const h = host(t);
  assert.equal(h.task.seat, 'claude-code/sub:claude-opus-5-5@medium');
  // A computer that did not ask (an older Heya, or no confirm) is refused, the task stays as it was.
  h.send({ kind: 'selection', selection: flash });
  assert.deepEqual(h.refusals(), ['metered-consent']);
  assert.equal(h.store.agentTask(h.task.id)!.seat, 'claude-code/sub:claude-opus-5-5@medium');
  assert.equal(taskMeteredOk(h.store, h.task.id), false);

  h.send({ kind: 'selection', selection: flash, meteredOk: true });
  assert.deepEqual(h.refusals(), ['metered-consent']);
  assert.equal(h.store.agentTask(h.task.id)!.seat, 'claude-code/deepseek:deepseek-flash@low');
  assert.deepEqual(JSON.parse(h.store.agentTask(h.task.id)!.selection!), flash);
  assert.equal(taskMeteredOk(h.store, h.task.id), true);

  // The next message carries the same selection without a yes: it runs, nothing refused.
  h.send({ kind: 'message', ref: 'task:1:2', text: '接着做', owner: true, selection: flash });
  assert.deepEqual(h.refusals(), ['metered-consent']);
  assert.ok(h.store.queuedAgentRequests(`task:${h.task.id}`).some(r => r.content.includes('接着做')));

  // Closed and reopened here: it rebinds to the metered account by the task's own yes (task-local.ts).
  h.store.prepare("UPDATE agent_tasks SET status='closed', closedAt=1000 WHERE id=?").run(h.task.id);
  assert.equal(localRefusal(h.store, h.store.agentTask(h.task.id)!, h.home), undefined);
  const reopened = await reopenTask(h.store, h.home, h.task.id, activeSeats(h.store, agents as never), new Set(), 2000, true);
  assert.ok(!('error' in reopened), JSON.stringify(reopened));
});

test('执行端：消息不能带进另一个按量选择，消息自带的 meteredOk 也不算', t => {
  const h = host(t);
  h.send({ kind: 'selection', selection: flash, meteredOk: true });
  assert.deepEqual(h.refusals(), []);
  // Another tier on the metered account is another choice: the yes was for the one confirmed.
  h.send({ kind: 'message', ref: 'task:1:2', text: '换强度', owner: true, selection: flashHigh, meteredOk: true });
  assert.deepEqual(h.refusals(), ['metered-consent']);
  assert.equal(h.store.agentTask(h.task.id)!.seat, 'claude-code/deepseek:deepseek-flash@low');
  // The words still run on what it has.
  assert.ok(h.store.queuedAgentRequests(`task:${h.task.id}`).some(r => r.content.includes('换强度')));
});

test('执行端：换回订阅不用确认，也不记同意', t => {
  const h = host(t);
  h.send({ kind: 'selection', selection: { ...opus, effort: 'high' } });
  assert.deepEqual(h.refusals(), []);
  assert.equal(h.store.agentTask(h.task.id)!.seat, 'claude-code/sub:claude-opus-5-5@high');
  assert.equal(taskMeteredOk(h.store, h.task.id), false);
});

test('本机任务换到按量座位：带确认记下这一单的同意，关掉再开不被拒；座位表标出 billing', async t => {
  const f = origin(t, offers, true);
  const sub = 'claude-code/sub:claude-opus-5-5@medium', paid = 'claude-code/deepseek:deepseek-flash@low';
  const make = () => f.store.createAgentTask({ seat: sub, title: '本机 exact', cwd: '/tmp', kind: 'claude', model: 'claude-opus-5-5', effort: 'medium',
    outlet: 'app', selection: JSON.stringify(opus) }, () => '修一下', f.now);
  const seats = (await f.call('GET', '/api/seats')).body as { seats: { name: string; billing?: string }[] };
  assert.equal(seats.seats.find(s => s.name === paid)!.billing, 'metered');
  assert.equal(seats.seats.find(s => s.name === sub)!.billing, 'subscription');

  const task = make();
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: paid, meteredOk: 1 }), { status: 400, body: { error: 'invalid' } });
  const moved = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: paid, meteredOk: true });
  assert.equal(moved.status, 200, JSON.stringify(moved));
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), flash);
  assert.equal(taskMeteredOk(f.store, task.id), true);
  assert.equal(localRefusal(f.store, f.store.agentTask(task.id)!, f.home), undefined);

  // No yes: the switch was never held back here and still is not, but the task has no yes to reopen by.
  const plain = make();
  assert.equal((await f.call('PUT', `/api/tasks/${plain.id}/seat`, { seat: paid })).status, 200);
  assert.equal(taskMeteredOk(f.store, plain.id), false);
  assert.equal(localRefusal(f.store, f.store.agentTask(plain.id)!, f.home), 'metered-consent');

  // A yes on a subscription seat is not kept.
  const third = make();
  assert.equal((await f.call('PUT', `/api/tasks/${third.id}/seat`, { seat: sub, effort: 'high', meteredOk: true })).status, 200);
  assert.equal(taskMeteredOk(f.store, third.id), false);
});

// 工作单 228 B: a switch the computer running it refused takes its yes back with it. What the task had before
// stays: none is deleted, one given earlier (New task's confirm) is kept.
test('B 跨机换到按量被那台拒了：撤回这次的同意，之前没有就删掉', async t => {
  const f = origin(t), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true })).status, 200);
  assert.equal(taskMeteredOk(f.store, task.id), true);
  f.handoff().inbox('B', { envelopes: [{ id: 'r1', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus, rejected: flash }] });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);
  assert.equal(taskMeteredOk(f.store, task.id), false);
  // Not on this computer yet either: a start sent later does not carry the withdrawn yes.
  assert.equal(f.store.prepare('SELECT value FROM metadata WHERE key=?').get(`task-metered:${task.id}`), undefined);
});

test('B 被拒前这一单已有同意（新建时确认过）：保留；旧执行端不带 rejected 也一样恢复', async t => {
  const f = origin(t), task = f.peer(), fresh = f.peer('没同意过');
  f.store.metadata(`task-metered:${task.id}`, true);
  for (const id of [task.id, fresh.id]) f.handoff().forward(f.store.agentTask(id)!);
  for (const id of [task.id, fresh.id]) assert.equal((await f.call('PUT', `/api/tasks/${id}/seat`, { selection: flash, meteredOk: true })).status, 200);
  f.handoff().inbox('B', { envelopes: [{ id: 'r2', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus, rejected: flash }] });
  assert.equal(taskMeteredOk(f.store, task.id), true);
  // An older computer says neither what it runs nor what it refused: the choice before this one, and the yes before it.
  f.handoff().inbox('B', { envelopes: [{ id: 'r3', task: fresh.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent' }] });
  assert.deepEqual(JSON.parse(f.store.agentTask(fresh.id)!.selection!), opus);
  assert.equal(taskMeteredOk(f.store, fresh.id), false);
});

test('B 迟到的拒绝（拒的是更早那次）不动更新的选择，也不动它的同意', async t => {
  const f = origin(t), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: { ...opus, effort: 'high' } })).status, 400); // not offered: nothing changes
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true })).status, 200);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flashHigh, meteredOk: true })).status, 200);
  // B refuses the first (flash) while running opus; the owner has since picked flashHigh: left alone.
  f.handoff().inbox('B', { envelopes: [{ id: 'r4', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus, rejected: flash }] });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), flashHigh);
  assert.equal(taskMeteredOk(f.store, task.id), true);
  // Then flashHigh is refused too: back to what the task had right before that switch (the one switch is undone,
  // not every earlier one: this computer never hears that an earlier one was taken).
  f.handoff().inbox('B', { envelopes: [{ id: 'r5', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus, rejected: flashHigh }] });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);
  assert.equal(taskMeteredOk(f.store, task.id), true);
  // Another yes given on top of the one it has, refused: the one it had stays; a repeated refusal changes nothing.
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true })).status, 200);
  f.handoff().inbox('B', { envelopes: [{ id: 'r6', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus, rejected: flash }] });
  f.handoff().inbox('B', { envelopes: [{ id: 'r7', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus, rejected: flash }] });
  assert.equal(taskMeteredOk(f.store, task.id), true);
});

test('B 跨机换成功后再换别的被拒：退回的是被拒那次之前的同意', async t => {
  const f = origin(t), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true })).status, 200);
  // Taken there (nothing comes back); then back to Opus, which that computer refuses: the task stays on flash, with its yes.
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: opus })).status, 200);
  f.handoff().inbox('B', { envelopes: [{ id: 'r8', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'model-missing', selection: flash, rejected: opus }] });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), flash);
  assert.equal(taskMeteredOk(f.store, task.id), true);
});

test('B 本机换座位没换成：这一单的同意保持换之前的样子', async t => {
  const f = origin(t, offers, true);
  const sub = 'claude-code/sub:claude-opus-5-5@medium', paid = 'claude-code/deepseek:deepseek-flash@low';
  const make = () => f.store.createAgentTask({ seat: sub, title: '本机 exact', cwd: '/tmp', kind: 'claude', model: 'claude-opus-5-5', effort: 'medium',
    outlet: 'app', selection: JSON.stringify(opus) }, () => '修一下', f.now);
  const had = make(), none = make();
  f.store.metadata(`task-metered:${had.id}`, true);
  for (const task of [had, none]) {
    // A malformed model name: refused, nothing switched, nothing kept.
    const refused = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: paid, model: 'not a model', meteredOk: true });
    assert.equal(refused.status, 400, JSON.stringify(refused));
    assert.equal(f.store.agentTask(task.id)!.seat, sub);
  }
  assert.equal(taskMeteredOk(f.store, had.id), true);
  assert.equal(taskMeteredOk(f.store, none.id), false);
  // Ended meanwhile: 409, and no yes kept for a switch that did not happen.
  f.store.prepare("UPDATE agent_tasks SET status='closed', closedAt=? WHERE id=?").run(f.now, none.id);
  assert.equal((await f.call('PUT', `/api/tasks/${none.id}/seat`, { seat: paid, meteredOk: true })).status, 409);
  assert.equal(taskMeteredOk(f.store, none.id), false);
});

// 工作单 228 v4, review 1: the yes a start carries is kept only when that start really lands on a metered account.
test('执行端：start-exact 带 meteredOk 但这里用订阅账号接住，不记这一单的同意', t => {
  const h = host(t);
  h.send({ kind: 'start-exact', task: 2, selection: opus, meteredOk: true, prompt: '另一单', policy: buildGuard({}, [], 60_000) });
  const row = h.store.prepare('SELECT task FROM computer_hosted WHERE originTask=2').get() as { task: number } | undefined;
  assert.ok(row, 'started');
  assert.equal(h.store.agentTask(row.task)!.seat, 'claude-code/sub:claude-opus-5-5@medium');
  assert.equal(taskMeteredOk(h.store, row.task), false);
  // A start that lands on the metered account keeps it, as before.
  h.send({ kind: 'start-exact', task: 3, selection: flash, meteredOk: true, prompt: '第三单', policy: buildGuard({}, [], 60_000) });
  const paid = h.store.prepare('SELECT task FROM computer_hosted WHERE originTask=3').get() as { task: number } | undefined;
  assert.ok(paid, 'started');
  assert.equal(taskMeteredOk(h.store, paid.task), true);
});

// 工作单 228 v4, review 2: an older computer (no `rejected`) refusing two confirmed switches in a row takes both yeses back.
test('B 旧执行端连续拒绝两次带确认的换模型：两次同意都撤回，回到最初', async t => {
  const f = origin(t), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.equal(taskMeteredOk(f.store, task.id), false);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flash, meteredOk: true })).status, 200);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: flashHigh, meteredOk: true })).status, 200);
  f.handoff().inbox('B', { envelopes: [{ id: 'o1', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus }] });
  f.handoff().inbox('B', { envelopes: [{ id: 'o2', task: task.id, epoch: 0, kind: 'selection-refused', reason: 'metered-consent', selection: opus }] });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);
  assert.equal(taskMeteredOk(f.store, task.id), false);
});
