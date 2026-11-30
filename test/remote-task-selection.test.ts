import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeSeats } from '../src/agents/compat.ts';
import type { SeatTable } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { startTask, type TaskStartDeps } from '../src/agent/tasks.ts';

// a task Auto places on another heya of the owner's travels as a Selection (the model identity and
// tier New task's exact table uses), so that heya starts the runtime the model needs instead of this Mac's
// default kind, and Heya can change the model there. No conversion: it stays here.
const agents = {
  'claude-code': { label: 'Claude Code', runner: 'claude' as const, accounts: { home: {
    label: 'Home', private: true, cost: 'subscription' as const,
    models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low' as const, 'medium' as const], defaultEffort: 'medium' as const }],
  } } },
};

function fixture(t: TestContext, place: () => string | undefined) {
  const home = mkdtempSync(join(tmpdir(), 'heya-remote-selection-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out'), failSends: 0 },
    outbox: { retryBaseMs: 1000 }, agents,
  }));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const seats: SeatTable = activeSeats(store, agents);
  const deps: TaskStartDeps = { store, defaultCwd: home, kinds: ['codex', 'claude'], heyaHome: home,
    destination: () => 'app', now: () => 1_000_000, poke() {}, seats, place };
  return { home, store, seats, deps };
}

const opus = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'low' };

test('自动分到另一台：只带 model/effort 的任务带着 selection 走，kind 跟着模型而不是本机默认 codex', async t => {
  const f = fixture(t, () => 'peer:B');
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', model: 'claude-opus-5-5', effort: 'low' }, f.deps), { id: 1 });
  const task = f.store.agentTask(1)!;
  assert.equal(task.machine, 'peer:B');
  assert.equal(task.seat, null, 'the local seat is not the one that computer runs');
  assert.equal(task.kind, 'claude');
  assert.equal(task.model, 'claude-opus-5-5');
  assert.equal(task.effort, 'low');
  assert.deepEqual(JSON.parse(task.selection!), opus);
});

test('自动分到另一台：只带座位的任务按座位换算 selection', async t => {
  const f = fixture(t, () => 'peer:B');
  const seat = Object.keys(f.seats).find(name => name.endsWith(':claude-opus-5-5@low'));
  assert.ok(seat);
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', seat }, f.deps), { id: 1 });
  const task = f.store.agentTask(1)!;
  assert.equal(task.machine, 'peer:B');
  assert.equal(task.seat, null);
  assert.equal(task.kind, 'claude');
  assert.deepEqual(JSON.parse(task.selection!), opus);
});

test('换算不出 selection 的任务留在本机，不自动外派', async t => {
  let placements = 0;
  const f = fixture(t, () => { placements++; return 'peer:B'; });
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', model: 'gpt-unknown', effort: 'low' }, f.deps), { id: 1 });
  const task = f.store.agentTask(1)!;
  assert.equal(placements, 1, 'placement was consulted');
  assert.equal(task.machine, null);
  assert.equal(task.selection, null);
});

// review: `--machine <name>` meaning another heya goes there exact too, so Heya can change its model;
// without a model to convert it still goes, pinned, as a `peer:` one named directly does.
test('按名字点名另一台：带模型的任务带着 selection 走，没模型的照旧点名过去', async t => {
  const f = fixture(t, () => undefined);
  const deps = { ...f.deps, peerNamed: (name: string) => name === 'example-mac-b' ? 'B' : undefined, pin: () => ({ name: 'example-userMac' }) };
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', model: 'claude-opus-5-5', effort: 'low', machine: 'example-mac-b' }, deps), { id: 1 });
  const task = f.store.agentTask(1)!;
  assert.equal(task.machine, 'peer:B');
  assert.equal(task.seat, null);
  assert.equal(task.kind, 'claude');
  assert.deepEqual(JSON.parse(task.selection!), opus);
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'example-mac-b' }, { ...deps, mainSeat: undefined }), { id: 2 });
  assert.equal(f.store.agentTask(2)!.machine, 'peer:B');
  assert.equal(f.store.agentTask(2)!.selection, null);
});
