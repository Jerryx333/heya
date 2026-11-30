import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeSeats } from '../src/agents/compat.ts';
import { registerRoster } from '../src/team/context.ts';
import { Store } from '../src/store/index.ts';
import { startTask, type TaskStartDeps } from '../src/agent/tasks.ts';
import type { Selection } from '../src/models/types.ts';

// 2026-11-20 老板：Codex 没额度暂停后，新任务页选 Opus「自动」一律「Heya 没接住（400）」。
// 指定模型的任务只由 Selection 和它落到的那台决定：交给另一台跑时，
// 本机登记的主会话座位既不带队也不该拿来做准入（设计 model-device.md「不退到主会话座位」）。
const agents = {
  'claude-code': { label: 'Claude Code', runner: 'claude' as const, accounts: { home: {
    label: 'Home', private: true, cost: 'subscription' as const,
    models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium' as const] }],
  } } },
  codex: { label: 'Codex', runner: 'codex' as const, accounts: { chatgpt: {
    label: 'ChatGPT', private: true, cost: 'subscription' as const,
    models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra', efforts: ['medium' as const] }],
  } } },
};
const opus: Selection = { model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' };

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-exact-lead-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out'), failSends: 0 },
    outbox: { retryBaseMs: 1000 }, agents }));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const seats = activeSeats(store, agents);
  const main = Object.keys(seats).find(name => name.startsWith('codex/') && name.endsWith('@medium'))!;
  const opusSeat = Object.keys(seats).find(name => name.startsWith('claude-code/') && name.endsWith(':claude-opus-5-5@medium'))!;
  assert.ok(main && opusSeat);
  // The daemon's registration: the Seats page's main (here Codex) is the default lead (bindActiveConfig → registerRoster).
  registerRoster(store, { seats, agent: { kind: 'codex', seat: main }, agentCatalogVersion: 1, agents } as never);
  // The owner paused Codex (out of quota): its seats are off.
  const paused = new Set(Object.keys(seats).filter(name => name.startsWith('codex/')));
  // As POST /api/tasks hands an exact task over (task-routes.ts): no main seat, the exact placement.
  const deps = (computer: string): TaskStartDeps => ({ store, defaultCwd: home, kinds: ['codex', 'claude'], heyaHome: home,
    destination: () => 'app', now: () => 1_000_000, poke() {}, seats, via: 'app', byOwner: true, untitled: true,
    disabledSeats: () => paused, exact: { selection: opus, computer, meteredOk: false, name: computer }, mainSeat: undefined });
  return { store, seats, main, opusSeat, deps };
}

test('指定模型交给另一台跑：本机主会话座位暂停了也照常开单，不拿它做准入', async t => {
  const f = fixture(t);
  const result = await startTask({ prompt: '应该用 QoDuck 吧', kind: 'codex', effort: 'medium' }, f.deps('P'));
  assert.ok(!('error' in result), JSON.stringify(result));
  const task = f.store.agentTask(result.id)!;
  assert.equal(task.machine, 'peer:P');
  assert.deepEqual(JSON.parse(task.selection!), opus);
});

test('指定模型在本机跑：带队的是落座的那个座位，主会话暂停不相干', async t => {
  const f = fixture(t);
  const result = await startTask({ prompt: '应该用 QoDuck 吧', seat: f.opusSeat, model: 'claude-opus-5-5', effort: 'medium' }, f.deps('local'));
  assert.ok(!('error' in result), JSON.stringify(result));
  assert.equal(f.store.agentTask(result.id)!.seat, f.opusSeat);
});

test('指定模型在本机跑：落座的座位自己暂停了，照实说 seat-disabled', async t => {
  const f = fixture(t);
  const deps = { ...f.deps('local'), disabledSeats: () => new Set([f.opusSeat]) };
  assert.deepEqual(await startTask({ prompt: 'P', seat: f.opusSeat, model: 'claude-opus-5-5', effort: 'medium' }, deps), { error: 'seat-disabled' });
});

test('交给另一台跑的指定模型任务记成那台跑它用的运行时，不记成本机主会话的 kind', async () => {
  const { exactKind } = await import('../src/channels/app/task-options-routes.ts');
  const { bindingOffers, localBindings } = await import('../src/models/bindings.ts');
  const offers = bindingOffers(localBindings(agents, { available: () => true }), agents);
  assert.equal(offers.find(o => o.selection.model.id === 'claude-opus-5-5')?.kind, 'claude', 'offers say the runtime');
  assert.equal(offers.find(o => o.selection.model.id === 'gpt-6-astra')?.kind, 'codex');
  const facts = { catalog: agents, bindings: [], peers: [{ id: 'P', name: 'P', offers }] };
  assert.equal(exactKind(opus, 'P', facts as never), 'claude');
  // An older heya says no runtime: this Mac's own runner for the same model, as #1067 does for Auto.
  const old = offers.map(({ kind: _kind, ...o }) => o);
  const here = localBindings(agents, { available: () => true });
  assert.equal(exactKind(opus, 'P', { catalog: agents, bindings: here, peers: [{ id: 'P', name: 'P', offers: old }] } as never), 'claude');
  // Neither knows it: undefined, so the route keeps its stand-in rather than guess.
  assert.equal(exactKind(opus, 'P', { catalog: agents, bindings: [], peers: [{ id: 'P', name: 'P', offers: old }] } as never), undefined);
});
