import { test } from 'node:test';
import * as computers from '../src/computers/index.ts';
import { Store } from '../src/store/index.ts';
import assert from 'node:assert/strict';
import { type StatusDeps, StatusSampler } from '../src/computers/status.ts';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const vm = 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 1000.\nPages inactive: 2000.\nPages speculative: 1000.\nPages purgeable: 1000.\nSwapouts: 0.';
for (const fails of [false, true]) test(`startup load progresses independently of agents (reject=${fails})`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 });
  let finish!: (value: { kind: string; ready: boolean }[]) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<{ kind: string; ready: boolean }[]>((resolve, fail) => { finish = resolve; reject = fail; });
  let probes = 0, commands = 0;
  const sampler = new StatusSampler({ computer: 'local', name: 'A', boot: 'b', cores: 8,
    capacity: () => 10, running: () => 0, reserved: () => ({ cpu: 0, memMiB: 0 }), owns: () => [], repos: () => [],
    agents: () => { probes++; return pending; }, now: Date.now, loadavg: () => [2],
    ticks: () => ({ idle: Date.now() / 2, total: Date.now() }),
    exec: async file => { commands++; return { code: 0, stdout: file.endsWith('vm_stat') ? vm : '1' }; },
  });
  t.after(() => sampler.stop());
  sampler.start(); await flush();
  assert.equal(sampler.status().memFreeMiB, 15, 'memory must publish while agents is pending');
  assert.equal(sampler.status().cpuIdle, null);
  t.mock.timers.tick(1000); await flush();
  assert.equal(sampler.status().cpuIdle, .5, 'startup CPU sample after one second');
  t.mock.timers.tick(14000); await flush();
  assert.equal(commands, 15, 'regular load sampling continues without overlapping agent probes');
  assert.equal(probes, 1);
  if (fails) reject(new Error('probe failed')); else finish([{ kind: 'claude', ready: true }]);
  await flush();
  assert.deepEqual(sampler.status().agents, fails ? [] : [{ kind: 'claude', ready: true }]);
  sampler.stop(); const before = commands;
  t.mock.timers.tick(60000); await flush(); assert.equal(commands, before);
  // Stop before the startup timeout also cancels that timer.
  sampler.start(); await flush(); sampler.stop(); const restarted = commands;
  t.mock.timers.tick(60000); await flush(); assert.equal(commands, restarted);
});

test('each load result publishes without waiting for a slow or failed command', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 });
  let finish!: (value: { code: number; stdout: string }) => void;
  const pending = new Promise<{ code: number; stdout: string }>(resolve => { finish = resolve; });
  let commands = 0;
  const sampler = new StatusSampler({ computer: 'local', name: 'A', boot: 'b', cores: 8,
    capacity: () => 10, running: () => 0, reserved: () => ({ cpu: 0, memMiB: 0 }), owns: () => [], repos: () => [],
    agents: async () => [{ kind: 'claude', ready: true }], now: Date.now, loadavg: () => [2],
    ticks: () => ({ idle: Date.now() / 2, total: Date.now() }),
    exec: async file => {
      commands++;
      if (file.endsWith('pmset')) return pending;
      if (file.endsWith('sysctl')) throw new Error('unreadable');
      return { code: 0, stdout: file.endsWith('vm_stat') ? vm : '"HIDIdleTime" = 300000000000' };
    },
  });
  t.after(() => sampler.stop());
  sampler.start(); await flush();
  assert.equal(sampler.status().memIdleMiB, 11);
  assert.equal(sampler.status().memPressure, null);
  assert.equal(sampler.status().userActive, false);
  assert.equal(sampler.status().loadPerCore, .25);
  assert.deepEqual(sampler.status().agents, [{ kind: 'claude', ready: true }]);
  t.mock.timers.tick(1000); await flush();
  assert.equal(sampler.status().cpuIdle, .5);
  assert.equal(commands, 5, 'busy load commands do not overlap');
  finish({ code: 0, stdout: "Now drawing from 'AC Power'" }); await flush();
  assert.equal(sampler.status().onBattery, false);
  t.mock.timers.tick(14000); await flush(); assert.equal(commands, 10);
});

const seed = [{ kind: 'claude', ready: true }, { kind: 'codex', ready: true }];
function agentSampler(overrides: Partial<StatusDeps>) {
  return new StatusSampler({ computer: 'local', name: 'A', boot: 'b',
    capacity: () => 10, running: () => 0, reserved: () => ({ cpu: 0, memMiB: 0 }), owns: () => [], repos: () => [],
    agents: async () => [], ticks: () => ({ idle: 0, total: 0 }), loadavg: () => [0],
    exec: async () => ({ code: 1, stdout: '' }), ...overrides });
}

test('startup immediately publishes seeded agents while the first probe never finishes', t => {
  const sampler = agentSampler({ seedAgents: () => seed, agents: () => new Promise(() => {}) });
  t.after(() => sampler.stop());
  sampler.start();
  assert.deepEqual(sampler.status().agents, seed);
});

for (const ready of [false, 'unknown'] as const) test(`real probe replaces seed with ${ready}`, async t => {
  let finish!: (value: Awaited<ReturnType<StatusDeps['agents']>>) => void;
  const sampler = agentSampler({ seedAgents: () => seed, agents: () => new Promise(resolve => { finish = resolve; }) });
  t.after(() => sampler.stop());
  sampler.start();
  assert.deepEqual(sampler.status().agents, seed);
  const result = seed.map(agent => ({ ...agent, ready }));
  finish(result); await flush();
  assert.deepEqual(sampler.status().agents, result);
});

test('failed probes preserve seed and later successful results without saving failures', async () => {
  let result: typeof seed | undefined;
  const saved: unknown[] = [];
  const sampler = agentSampler({ seedAgents: () => seed,
    agents: async () => { if (!result) throw new Error('probe failed'); return result; },
    saveAgents: agents => { saved.push(structuredClone(agents)); } });
  await sampler.refresh(); await flush();
  assert.deepEqual(sampler.status().agents, seed);
  assert.deepEqual(saved, []);
  result = [{ kind: 'codex', ready: false }];
  await sampler.refresh(); await flush();
  result = undefined;
  await sampler.refresh(); await flush();
  assert.deepEqual(sampler.status().agents, [{ kind: 'codex', ready: false }]);
  assert.equal(saved.length, 1);
});

test('three identical successful probes save once; changed and empty results save again', async () => {
  let result = seed;
  const saved: unknown[] = [];
  const sampler = agentSampler({ agents: async () => structuredClone(result),
    saveAgents: agents => { saved.push(structuredClone(agents)); } });
  for (let i = 0; i < 3; i++) { await sampler.refresh(); await flush(); }
  assert.deepEqual(saved, [seed]);
  result = [{ kind: 'claude', ready: false }];
  await sampler.refresh(); await flush();
  result = [];
  await sampler.refresh(); await flush();
  assert.deepEqual(saved, [seed, [{ kind: 'claude', ready: false }], []]);
  assert.deepEqual(sampler.status().agents, []);
});


test('an unchanged result is saved again once the snapshot is ten minutes old', async () => {
  let clock = 1_000_000;
  const saved: unknown[] = [];
  const sampler = agentSampler({ now: () => clock, agents: async () => structuredClone(seed),
    saveAgents: agents => { saved.push(structuredClone(agents)); } });
  await sampler.refresh(); await flush();
  clock += 9 * 60_000; await sampler.refresh(); await flush();
  assert.equal(saved.length, 1);
  clock += 60_000; await sampler.refresh(); await flush();
  assert.equal(saved.length, 2);
});

test('metadata seed validates age and shape, and unchanged probes do not rewrite it', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const now = 10_000_000;
  const cache = () => computers.agentStatusCache(store, () => now);
  const valid = { at: now - 3600_000, agents: seed };
  store.metadata('computer-agents', valid);
  assert.deepEqual(cache().seedAgents(), seed, 'exactly one hour is accepted');
  for (const value of [undefined, null, [], {}, { ...valid, at: now - 3600_001 },
    { ...valid, at: '10000000' }, { ...valid, at: now + 1 }, { ...valid, agents: {} },
    { ...valid, agents: [null] }, { ...valid, agents: [{ kind: 1, ready: true }] },
    { ...valid, agents: [{ kind: 'claude', ready: 'true' }] }]) {
    store.metadata('computer-agents', value ?? null);
    assert.equal(cache().seedAgents(), undefined);
  }
  store.prepare('UPDATE metadata SET value=? WHERE key=?').run('{broken', 'computer-agents');
  assert.equal(cache().seedAgents(), undefined);
  const deps = cache();
  const sampler = agentSampler({ ...deps, agents: async () => structuredClone(seed) });
  for (let i = 0; i < 3; i++) { await sampler.refresh(); await flush(); }
  assert.deepEqual(store.readMetadata('computer-agents'), { at: now, agents: seed });
  store.metadata('computer-agents', valid);
  const restarted = agentSampler({ ...cache(), agents: async () => structuredClone(seed) });
  await restarted.refresh(); await flush();
  assert.deepEqual(store.readMetadata('computer-agents'), { at: now, agents: seed }, 'the first probe after a restart re-dates the seed');
});
