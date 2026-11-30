import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import type { SeatTable } from '../src/config/index.ts';
import { taskData, taskPrompt } from '../src/agent/tasks.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { due } from '../src/computers/outbox.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

// a task another computer runs exactly (a stand-in with `selection` and no seat here) changes model
// from Heya on New task's table: the choice is kept here, sent to that computer at once as a `selection`
// envelope, and the next message carries it too. A local task keeps its seats.
const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'medium', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'GPT-6-Astra', model: 'gpt-6-astra', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
};
const opus: import('../src/models/types.ts').Selection = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' };
const gpt: import('../src/models/types.ts').Selection = { model: { ns: 'openai', id: 'gpt-6.1-sol' }, effort: null };
const offer = (selection: import('../src/models/types.ts').Selection, label: string, maker: string) =>
  ({ selection, label, maker, billing: 'subscription' as const, local: false });

function fixture(t: TestContext, offers: import('../src/models/types.ts').Offer[] = [offer(opus, 'Opus 5.5', 'anthropic'), offer(gpt, 'GPT-6.1-Sol', 'openai')]) {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-selection-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), now = 1_000_000;
  store.setEventOutlets({ ownerUserId: 'owner' });
  let ha: Handoff | undefined;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, log: () => {}, taskAction: async () => ({ status: 'idle' }),
    taskStart: { defaultCwd: home, kinds: ['claude', 'codex'], heyaHome: home, destination: () => 'app', poke: () => {} },
    taskData: () => taskData(store.agentTasksSince(0)),
    computers: { routes: { matches: () => false } as never, name: () => 'This Mac',
      list: () => [{ id: 'B', name: 'Studio', mode: 'peer', offers }],
      // The daemon's own wiring: a choice goes out as an envelope now (Handoff.select).
      select: (task, selection) => ha?.select(task, selection) } });
  ha = new Handoff({ store, heyaHome: home, now: () => now, taskDir: () => join(home, 'tasks'), poke: () => {},
    send: async () => [], taskAction: async () => {}, kinds: ['claude', 'codex'], outlet: () => 'app', log: () => {},
    featuresOf: () => ['exact-model-v1', 'settings-sync-v1'], status: () => ({ computer: 'A', name: 'This Mac', boot: '', protocol: 1, cores: 1,
      cpuIdle: 1, memTotalMiB: 1, memFreeMiB: 1, memPressure: null, userActive: null, onBattery: null,
      capacity: 1000, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [], owns: [], repos: [] } as never),
    policy: () => buildGuard({}, [], 60_000) });
  const key = deviceKey(), device = 't'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(async () => { channel.stop(); await ha!.tick(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const peer = () => store.createAgentTask({ title: '跨机 exact', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app',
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
  return { home, store, channel, peer, call, handoff: () => ha!, now };
}

test('跨机 exact 任务 PUT seat 改 selection，立刻发信封，下一条消息也带上', async t => {
  const f = fixture(t), task = f.peer();
  // Started there with its first words: computer_away exists from now on.
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.equal(due(f.store.db, 'B')[0]!.kind, 'start-exact');
  const list = (await f.call('GET', '/api/tasks')).body as { tasks: { id: number; seat: null; selection: unknown }[] };
  assert.deepEqual([list.tasks[0]!.id, list.tasks[0]!.seat, list.tasks[0]!.selection], [task.id, null, opus]);

  // A model that computer does not run, or the wrong tier: refused, nothing changes.
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: { model: { ns: 'local', id: 'qwen' }, effort: null } }),
    { status: 400, body: { error: 'model-missing' } });
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: { ...gpt, effort: 'medium' } }),
    { status: 400, body: { error: 'effort-unsupported' } });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);

  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: gpt }), { status: 200, body: { selection: gpt, changed: true } });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), gpt);
  // Told at once, before any message: the computer can switch between turns.
  const now = due(f.store.db, 'B');
  assert.deepEqual(now.filter(e => e.kind === 'selection').map(e => e.selection), [gpt]);
  // And the next message still carries it, as #984's own path does.
  f.store.sendAgentTask(task.id, '换成 GPT 接着做', f.now);
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.deepEqual(due(f.store.db, 'B').filter(e => e.kind === 'message').map(e => e.selection), [gpt]);
  // Asking again for what it already is says changed: false and sends nothing new.
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: gpt }), { status: 200, body: { selection: gpt, changed: false } });
  assert.equal(due(f.store.db, 'B').filter(e => e.kind === 'selection').length, 1);
});

test('同一档 localOnly 与按量混在一起时，按那台的顺序拒：只剩按量要同意', async t => {
  const mixed = [
    { selection: gpt, label: 'GPT-6.1-Sol', maker: 'openai', billing: 'subscription' as const, local: false, localOnly: true },
    { selection: gpt, label: 'GPT-6.1-Sol', maker: 'openai', billing: 'metered' as const, local: false },
  ];
  const f = fixture(t, mixed), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  // The computer drops localOnly first, leaving only the metered account: consent, not unsupported-kind.
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: gpt }), { status: 400, body: { error: 'metered-consent' } });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);
});

test('同一档只有 localOnly 的模型被拒为 unsupported-kind', async t => {
  const onlyLocal = [{ selection: gpt, label: 'GPT-6.1-Sol', maker: 'openai', billing: 'subscription' as const, local: false, localOnly: true }];
  const f = fixture(t, onlyLocal), task = f.peer();
  f.handoff().forward(f.store.agentTask(task.id)!);
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: gpt }), { status: 400, body: { error: 'unsupported-kind' } });
});

test('selection 另带 effort 是无效请求，不被静默忽略', async t => {
  const f = fixture(t), task = f.peer();
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: gpt, effort: 'medium' }),
    { status: 400, body: { error: 'invalid' } });
  assert.deepEqual(JSON.parse(f.store.agentTask(task.id)!.selection!), opus);
});

// a stand-in placed before its Selection travelled has no local seat that computer could run:
// do not pretend a local seat switch worked.
test('peer 任务没有 selection 时 PUT seat 返回 seat，不改本机座位', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '旧跨机任务', cwd: '/tmp', kind: 'codex', model: 'claude-opus-5-5', effort: 'low', outlet: 'app', machine: 'peer:B' },
    () => '旧任务', f.now);
  const before = f.store.agentTask(task.id)!;
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex' }), { status: 400, body: { error: 'seat' } });
  const after = f.store.agentTask(task.id)!;
  assert.deepEqual([after.seat, after.kind, after.model, after.effort], [before.seat, before.kind, before.model, before.effort]);
});

test('本机任务不带 selection，PUT seat 仍按座位换', async t => {
  const { store, call } = fixture(t);
  const task = store.createAgentTask({ seat: 'codex', title: '本机任务', cwd: '/tmp', kind: 'codex', model: 'gpt-6-astra', effort: 'high', outlet: 'app' },
    id => taskPrompt(id, '修一下'), 1_000_000);
  const moved = await call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', effort: 'medium' });
  assert.equal(moved.status, 200);
  assert.equal((moved.body as { seat: string }).seat, 'claude-opus');
  assert.equal(store.agentTask(task.id)!.selection, null);
  // A selection on a task that names a local seat is not this route's.
  assert.deepEqual(await call('PUT', `/api/tasks/${task.id}/seat`, { selection: gpt }), { status: 400, body: { error: 'seat' } });
});
