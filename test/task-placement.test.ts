import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { taskPin } from '../src/store/task-pins.ts';
import { startTask, switchTaskSeat, taskData, taskList } from '../src/agent/tasks.ts';
import { taskMachine } from '../src/agent/placement.ts';

const NOW = 1_800_000_000_000;
// Stand-in for the daemon's placer (computers/placement.ts, tested in computers-placement.test.ts):
// a busy reading with a free Mac takes the task, unless it names heya or Heya.
type LoadSnapshot = { localBusy: boolean; machines: { name: string }[] };
const busy: LoadSnapshot = { localBusy: true, machines: [{ name: 'mac-b' }] };
function placer(snapshot: LoadSnapshot | undefined, log: (line: string) => void) {
  return (input: { title?: unknown; prompt?: unknown }) => {
    const words = `${String(input.title ?? '')} ${String(input.prompt ?? '')}`;
    const machine = snapshot?.localBusy && !/\bheya\b/i.test(words) ? snapshot.machines[0]?.name : undefined;
    log(JSON.stringify({ event: 'task-placement', machine: machine ?? 'local', reason: machine ? 'busy' : 'stay' }));
    return machine;
  };
}
const research = { title: '调研 Mika', prompt: '调研一下 github.com/foo/mika 的实现，写个评估', attachments: [] };

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-placement-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t: TestContext, snapshot: LoadSnapshot | undefined) {
  const dir = home(t);
  writeFileSync(join(dir, 'computers.json'), JSON.stringify({ computers: [{ name: 'mac-b', host: 'mac-b', root: '~/code', sessions: { home: '/Users/bob', back: 'mac-a' } }] }));
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  const logs: string[] = [];
  const deps = { store, defaultCwd: dir, kinds: ['claude', 'codex'], heyaHome: dir, destination: () => 'owner', now: () => NOW, poke() {},
    machine: taskMachine(dir), place: placer(snapshot, line => logs.push(line)) };
  return { dir, store, deps, logs };
}

// a computer reached only over SSH (mac-b here: no peer) takes no new task, placed or named;
// placed there, the task stays here; named, it is refused and says why. A task already running there is listed as before.
test('starting a task, from Heya or the main session, never sends it over SSH; one already there says where', async t => {
  const { dir, store, deps, logs } = fixture(t, busy);
  assert.deepEqual(await startTask({ ...research }, deps), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, null);
  assert.deepEqual(JSON.parse(logs[0]!), { event: 'task-placement', machine: 'mac-b', reason: 'busy' }, 'the placer chose it; it stays here all the same');
  // Heya's New task, by the owner.
  assert.deepEqual(await startTask({ prompt: '评估一下 Bun 和 Deno' }, { ...deps, untitled: true, byOwner: true, via: 'app' }), { id: 2 });
  // Needs this Mac: stays.
  assert.deepEqual(await startTask({ title: 'T', prompt: '改一下 heya 的守卫' }, deps), { id: 3 });
  assert.equal(store.agentTask(3)!.machine, null);
  // Named by hand: as named, both ways.
  assert.deepEqual(await startTask({ ...research, machine: 'local' }, deps), { id: 4 });
  assert.equal(store.agentTask(4)!.machine, null);
  assert.equal(store.agentTask(4)!.cwd, dir);
  const placed = logs.length;
  assert.deepEqual(await startTask({ title: 'T', prompt: '改一下 Heya', machine: 'mac-b' }, deps), { error: 'machine-ssh' });
  assert.equal(logs.length, placed, 'a task named by hand is not placed');
  assert.equal(store.agentTask(5), undefined, 'refused: nothing made');
  // A task already running there (started before #164): the list and Heya say where.
  const old = store.createAgentTask({ title: 'T', cwd: '/Users/bob/.heya-remote/tasks', kind: 'claude', model: null, effort: null, outlet: 'owner', machine: 'mac-b' }, () => 'P', NOW);
  assert.equal(taskData([store.agentTask(old.id)!])[0]!.machine, 'mac-b');
  assert.equal('machine' in taskData([store.agentTask(3)!])[0]!, false);
  assert.match(taskList([store.agentTask(old.id)!], () => '10:00'), /在 mac-b 上跑/);
  assert.doesNotMatch(taskList([store.agentTask(3)!], () => '10:00'), /mac-b/);
});

test('with this Mac idle, no reading, or mac-b gone from the registry, a task stays here', async t => {
  for (const snapshot of [{ ...busy, localBusy: false }, undefined, { ...busy, machines: [] }]) {
    const { store, deps } = fixture(t, snapshot);
    assert.deepEqual(await startTask({ ...research }, deps), { id: 1 });
    assert.equal(store.agentTask(1)!.machine, null);
  }
  const { store, deps } = fixture(t, busy);
  assert.deepEqual(await startTask({ ...research }, { ...deps, machine: () => undefined }), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, null);
});

// A seat on an account of this Mac: another Mac has its own sign-ins, so it stays.
test('a task on a seat with an account stays here, and is not sent to another Mac by name', async t => {
  const { store, deps } = fixture(t, busy);
  const seat = { adapter: 'codex', label: 'cx', private: true, cost: 'paid', canMain: true, canLead: true } as const;
  const seats = { cx: { ...seat, account: 'work' }, cy: seat };
  assert.deepEqual(await startTask({ ...research, seat: 'cx' }, { ...deps, seats }), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, null);
  assert.deepEqual(await startTask({ ...research, seat: 'cx', machine: 'mac-b' }, { ...deps, seats }), { error: 'machine-account' });
  assert.deepEqual(await startTask({ ...research, seat: 'cy' }, { ...deps, seats }), { id: 2 }, 'placed on an SSH-only Mac: stays here ');
});

// the local Qwen reaches its model through this Mac's tunnel; another Mac's heya lacks the seat and ran
// the task on its own main (a metered API account), ending in「Credit balance is too low」.
test('a task on a seat behind this Mac\'s tunnel stays here, and is not sent to another Mac by name', async t => {
  const { store, deps } = fixture(t, busy);
  const seat = { adapter: 'claude', label: 'lq', private: true, cost: 'free', canMain: true, canLead: true,
    endpoint: { sshHost: 'mac-b', remotePort: 11434, localPort: 11435 } } as const;
  const seats = { lq: seat };
  assert.deepEqual(await startTask({ ...research, seat: 'lq' }, { ...deps, seats }), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, null);
  assert.deepEqual(await startTask({ ...research, seat: 'lq', machine: 'mac-b' }, { ...deps, seats }), { error: 'machine-account' });
});

// the owner names the other heya on New task; it has the same local model of its own  and runs it there.
test('a task on a seat behind this Mac\'s tunnel goes to another heya the owner names, and nowhere else', async t => {
  const { store, deps } = fixture(t, busy);
  const seat = { adapter: 'claude', label: 'lq', private: true, cost: 'free', canMain: true, canLead: true,
    endpoint: { sshHost: 'mac-b', remotePort: 11434, localPort: 11435 } } as const;
  const pin = () => ({ name: 'dev-b' });
  assert.deepEqual(await startTask({ ...research, seat: 'lq', machine: 'peer:dev-b' }, { ...deps, pin, seats: { lq: seat } }), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, 'peer:dev-b');
  // Not by placement, nor on an SSH computer, nor with an account of this Mac's as well.
  assert.deepEqual(await startTask({ ...research, seat: 'lq' }, { ...deps, pin, seats: { lq: seat } }), { id: 2 });
  assert.equal(store.agentTask(2)!.machine, null);
  assert.deepEqual(await startTask({ ...research, seat: 'lq', machine: 'mac-b' }, { ...deps, pin, seats: { lq: seat } }), { error: 'machine-account' });
  assert.deepEqual(await startTask({ ...research, seat: 'lq', machine: 'peer:dev-b' }, { ...deps, pin, seats: { lq: { ...seat, account: 'work' } } }), { error: 'machine-account' });
  // Kept, or picked again, on that heya: it runs its own copy there; not on an SSH computer.
  assert.equal('error' in switchTaskSeat(store, 1, { seat: 'lq' }, { lq: seat }), false);
  assert.deepEqual(switchTaskSeat(store, 1, { seat: 'lq' }, { lq: { ...seat, account: 'work' } }), { error: 'machine-account' });
  store.prepare("UPDATE agent_tasks SET machine='mac-b' WHERE id=1").run();
  assert.deepEqual(switchTaskSeat(store, 1, { seat: 'lq' }, { lq: seat }), { error: 'machine-account' });
});

// New task's 电脑: another computer named by the owner takes the task or the start fails saying why.
test('a task started on a computer the owner named goes there or is refused, never placed elsewhere', async t => {
  const { store, deps, logs } = fixture(t, busy);
  const asked: string[] = [];
  const pin = (_input: unknown, device: string) => { asked.push(device); return device === 'dev-b' ? { name: 'mac-b' } : { error: 'computer-offline' }; };
  const placed = logs.length;
  assert.deepEqual(await startTask({ ...research, machine: 'peer:dev-b' }, { ...deps, pin }), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, 'peer:dev-b');
  assert.deepEqual({ ...taskPin(store.db, 1) }, { taskId: 1, computer: 'dev-b', name: 'mac-b', createdAt: store.agentTask(1)!.createdAt, refused: null, refusedAt: null });
  assert.equal(logs.length, placed, 'not placed by load');
  assert.deepEqual(await startTask({ ...research, machine: 'peer:dev-c' }, { ...deps, pin }), { error: 'computer-offline' });
  assert.equal(store.agentTask(2), undefined);
  assert.deepEqual(asked, ['dev-b', 'dev-c']);
  // Without the account's computers there is no other to name.
  assert.deepEqual(await startTask({ ...research, machine: 'peer:dev-b' }, deps), { error: 'computer-off' });
  // A seat only this Mac runs, and a locked task, are refused rather than overruled.
  const seat = { adapter: 'codex', label: 'cx', private: true, cost: 'paid', canMain: true, canLead: true } as const;
  assert.deepEqual(await startTask({ ...research, seat: 'cx', machine: 'peer:dev-b' }, { ...deps, pin, seats: { cx: { ...seat, account: 'work' } } }), { error: 'machine-account' });
  // Picking this Mac is not placed either.
  assert.deepEqual(await startTask({ ...research, machine: 'local' }, { ...deps, pin }), { id: 2 });
  assert.equal(store.agentTask(2)!.machine, null);
  assert.equal(taskPin(store.db, 2), undefined);
});
