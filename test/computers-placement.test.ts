import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inCodeRepo, judge, needsOf, pinRefusal, placeTask, pressure, travel, STALE_MS } from '../src/computers/placement.ts';
import { attachmentsFitEnvelope } from '../src/computers/envelope.ts';
import { gpuOf, hidIdleSeconds, loadPerCoreOf, memFreeMiBOf, memIdleMiBOf, onBatteryOf, pressureOf, StatusSampler, swapoutsOf } from '../src/computers/status.ts';
import { NO_CAP, type ComputerStatus, type Reading } from '../src/computers/types.ts';

const NOW = 1_800_000_000_000;
function status(fields: Partial<ComputerStatus>): ComputerStatus {
  return { computer: 'mac-b', name: 'mac-b', boot: 'b1', protocol: 1, cores: 10, cpuIdle: 0.9, memTotalMiB: 65536, memFreeMiB: 40000,
    memPressure: 1, userActive: false, onBattery: false, capacity: 3, running: 0, reserved: { cpu: 0, memMiB: 0 },
    agents: [{ kind: 'claude', ready: true }, { kind: 'codex', ready: true }], owns: [], repos: [{ name: 'ai/heya', head: 'abc' }], ...fields };
}
const reading = (fields: Partial<ComputerStatus>, receivedAt = NOW): Reading => ({ status: status(fields), receivedAt });
const busyHere = reading({ computer: 'local', name: 'example-mac-a', cpuIdle: 0.15, memFreeMiB: 3000, memPressure: 1, userActive: true });
const idleThere = reading({});
const research = needsOf({ prompt: '调研一下 github.com/a/b 的实现', agents: ['claude'], home: 'local' });

test('attachments travel only when they fit one envelope (inboxFiles limits)', () => {
  const MB = 1024 * 1024;
  assert.equal(attachmentsFitEnvelope([]), true);
  assert.equal(attachmentsFitEnvelope([6 * MB]), true);
  assert.equal(attachmentsFitEnvelope([6 * MB + 1]), false, 'a file over 6 MB stays home');
  assert.equal(attachmentsFitEnvelope(Array.from({ length: 8 }, () => 1024)), true);
  assert.equal(attachmentsFitEnvelope(Array.from({ length: 9 }, () => 1)), false, 'more than 8 files stay home');
  assert.equal(attachmentsFitEnvelope([6 * MB, 6 * MB]), true);
  assert.equal(attachmentsFitEnvelope([6 * MB, 6 * MB, 1]), false, 'over 12 MB together stays home');
});

test('a task goes to the less pressed computer, only by a clear margin and with what it needs', () => {
  const placed = placeTask(research, busyHere, [idleThere], NOW);
  assert.equal(placed.computer, 'mac-b');
  assert.equal(placed.reason, 'idler');
  assert.equal(placed.pressure.length, 2);
  // Both about as idle: stays here.
  assert.equal(placeTask(research, reading({ computer: 'local', cpuIdle: 0.88 }), [idleThere], NOW).computer, 'local');
  // The agent the task needs is not signed in there.
  assert.equal(placeTask({ ...research, agents: ['codex'] }, busyHere, [reading({ agents: [{ kind: 'codex', ready: 'unknown' }] })], NOW).computer, 'local');
  // No slot there, a stale reading, or memory critical.
  assert.equal(placeTask(research, busyHere, [reading({ running: 3 })], NOW).computer, 'local');
  assert.equal(placeTask(research, busyHere, [reading({}, NOW - STALE_MS - 1)], NOW).computer, 'local');
  assert.equal(placeTask(research, busyHere, [reading({ memPressure: 4 })], NOW).computer, 'local');
  // Our own reading missing or stale: stays here whatever the others say.
  assert.deepEqual(placeTask(research, undefined, [idleThere], NOW), { computer: 'local', reason: 'no-load', pressure: [] });
  assert.equal(placeTask(research, { ...busyHere, receivedAt: NOW - STALE_MS - 1 }, [idleThere], NOW).reason, 'no-load');
  assert.equal(placeTask(research, reading({ computer: 'local', cpuIdle: null }), [idleThere], NOW).reason, 'no-load');
  // The least pressed of several wins; ties go by name so the choice is stable.
  const placedOf3 = placeTask(research, busyHere, [reading({ computer: 'mac-c', cpuIdle: 0.5 }), reading({ computer: 'mac-d', cpuIdle: 0.95 })], NOW);
  assert.equal(placedOf3.computer, 'mac-d');
});

test('heavy work counts for more, and someone at the keyboard or a battery lowers what a computer gives', () => {
  const heavy = needsOf({ prompt: '跑一下截图检查和构建', agents: ['claude'], home: 'local' });
  assert.ok(heavy.expect.cpu > research.expect.cpu);
  const light = pressure(research, idleThere, false)!, hard = pressure(heavy, idleThere, false)!;
  assert.ok(hard > light);
  assert.ok(pressure(heavy, reading({ userActive: true }), false)! > hard);
  assert.ok(pressure(heavy, reading({ onBattery: true }), false)! > hard);
  // Promised but not yet in the CPU sample.
  assert.ok(pressure(heavy, reading({ reserved: { cpu: 5, memMiB: 0 } }), false)! > hard);
});

test('nothing pins a task any more: what its home has is borrowed and charged as travel', () => {
  const phone = needsOf({ prompt: '用手机看看健康数据', agents: ['claude'], home: 'local' });
  assert.deepEqual(phone.borrows, ['iphone']);
  assert.ok(travel(phone, 'mac-b') > 0);
  assert.equal(travel(phone, 'local'), 0);
  // Still moves when the other computer is much freer.
  assert.equal(placeTask(phone, busyHere, [idleThere], NOW).computer, 'mac-b');
  // Big files make it not worth it.
  const big = { ...phone, files: [{ path: 'a.mov', bytes: 8 * 2 ** 30, sha256: 'x' }] };
  assert.equal(placeTask(big, busyHere, [idleThere], NOW).computer, 'local');
  // Code in one of the owner's repos goes to a computer that has that repo.
  const code = needsOf({ prompt: '修一下 bug', cwd: '/Users/example/code/ai/heya', agents: ['codex'], home: 'local' });
  assert.equal(code.repo, 'ai/heya');
  assert.deepEqual(code.borrows, []);
  assert.equal(placeTask(code, busyHere, [idleThere], NOW).computer, 'mac-b');
  assert.equal(placeTask(code, busyHere, [reading({ repos: [] })], NOW).computer, 'local');
  // A directory that is not a repo is that computer's files.
  assert.deepEqual(needsOf({ prompt: '整理一下', cwd: '/Users/example/Documents/x', agents: [], home: 'local' }).borrows, ['files']);
});

test('the sampler reads macOS output and leaves what it cannot read as null', async () => {
  assert.equal(pressureOf('1\n'), 1);
  assert.equal(pressureOf(''), null);
  assert.equal(hidIdleSeconds('  |   "HIDIdleTime" = 125000000000\n'), 125);
  assert.equal(hidIdleSeconds('nothing'), null);
  assert.equal(onBatteryOf("Now drawing from 'AC Power'\n"), false);
  assert.equal(onBatteryOf("Now drawing from 'Battery Power'\n"), true);
  assert.equal(onBatteryOf(''), null);
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                8082.\nPages active:                            605064.\nPages inactive:                          596807.\nPages speculative:                         7731.\n';
  assert.equal(memFreeMiBOf(vm), Math.floor((8082 + 596807 + 7731) * 16384 / 1048576));
  assert.equal(memFreeMiBOf('garbage'), null);
  let ticks = { idle: 0, total: 0 };
  const outputs: Record<string, { code: number; stdout: string }> = {
    '/usr/sbin/sysctl': { code: 0, stdout: '2\n' }, '/usr/sbin/ioreg': { code: 0, stdout: '"HIDIdleTime" = 5000000000' },
    '/usr/bin/pmset': { code: 1, stdout: '' }, '/usr/bin/vm_stat': { code: 0, stdout: vm } };
  const sampler = new StatusSampler({ computer: 'local', name: 'example-mac-a', boot: 'b', capacity: () => 2, running: () => 1,
    reserved: () => ({ cpu: 1, memMiB: 100 }), agents: async () => [{ kind: 'claude', ready: true }], owns: () => ['iphone'], repos: () => [],
    exec: async file => outputs[file]!, ticks: () => ticks, cores: 8, memTotalMiB: 1000 });
  await sampler.refresh();
  assert.equal(sampler.status().cpuIdle, null, 'one sample has no interval');
  ticks = { idle: 30, total: 100 };
  await sampler.refresh();
  const s = sampler.status();
  assert.equal(s.cpuIdle, 0.3);
  assert.equal(s.memPressure, 2);
  assert.equal(s.userActive, true);
  assert.equal(s.onBattery, null);
  assert.deepEqual([s.capacity, s.running, s.cores, s.owns], [2, 1, 8, ['iphone']]);
});

// 「尽量把任务交给空闲的电脑，而不是某一台不空闲了才分出去」(replacing #804's「本机超过 50%」).
test('a new task goes to the idlest computer, not only once this one is busy', () => {
  const here = (cpuIdle: number) => reading({ computer: 'local', name: 'example-mac-a', cpuIdle, userActive: false });
  // 40% busy here, the other idle: goes there.
  assert.equal(placeTask(research, here(0.6), [idleThere], NOW).computer, 'mac-b');
  // Both about as idle: noise moves nothing.
  assert.equal(placeTask(research, reading({ computer: 'local', name: 'example-mac-a', cpuIdle: idleThere.status.cpuIdle!, userActive: false }), [idleThere], NOW).computer, 'local');
  // 70% busy here: goes to the idle one, even with a task of ours running there already.
  assert.equal(placeTask(research, here(0.3), [idleThere], NOW).computer, 'mac-b');
  assert.equal(placeTask(research, here(0.3), [reading({ running: 1 })], NOW).computer, 'mac-b');
  // 70% here, the other at 60%: still the idler one.
  assert.equal(placeTask(research, here(0.3), [reading({ cpuIdle: 0.4 })], NOW).computer, 'mac-b');
});

// 「不做上限」: with no number set, however many of others' tasks run there, load alone decides.
test('no fixed number of tasks: a busy count does not shut a computer out, a set one still does', () => {
  const many = reading({ capacity: NO_CAP, running: 5 });
  assert.equal(typeof judge(research, many, false), 'number');
  assert.match(String(judge(research, reading({ capacity: 0, running: 0 }), false)), /名额满/);
});

test('a computer the owner named takes the task or says why not', () => {
  assert.equal(pinRefusal(research, idleThere, NOW), undefined);
  // Busy is no reason: the owner picked it. The words naming this Mac are not second-guessed either.
  assert.equal(pinRefusal(research, reading({ cpuIdle: 0.05, userActive: true }), NOW), undefined);
  assert.equal(pinRefusal(needsOf({ prompt: '清理这台的磁盘', agents: ['claude'], home: 'local' }), idleThere, NOW), undefined);
  assert.equal(pinRefusal(research, undefined, NOW), 'computer-offline');
  assert.equal(pinRefusal(research, reading({}, NOW - STALE_MS - 1), NOW), 'computer-offline');
  assert.equal(pinRefusal(research, reading({ running: 3 }), NOW), 'computer-full');
  assert.equal(pinRefusal({ ...research, agents: ['codex'] }, reading({ agents: [{ kind: 'codex', ready: 'unknown' }] }), NOW), 'computer-agent');
  assert.equal(pinRefusal(needsOf({ prompt: '改一下', cwd: '/Users/x/code/ai/other', agents: ['claude'], home: 'local' }), idleThere, NOW), 'computer-repo');
  assert.equal(pinRefusal(needsOf({ prompt: '改一下', cwd: '/Users/x/code/ai/heya', agents: ['claude'], home: 'local' }), idleThere, NOW), undefined);
  assert.equal(pinRefusal(needsOf({ prompt: '发布新版安装包并签名', agents: ['claude'], home: 'local' }), idleThere, NOW), 'computer-key');
  assert.equal(pinRefusal(research, reading({ memPressure: 4 }), NOW), 'computer-busy');
  assert.equal(inCodeRepo('/Users/x/code/ai/heya'), true);
  assert.equal(inCodeRepo('/Users/x/Desktop/notes'), false);
});

// 老板新任务按每台的综合余量挑，不只看 15 秒 CPU 空闲；发起那台与对端同一把尺子。
test('status keeps the 1-minute load, truly idle memory, swap-out speed and a few minutes of GPU use', async () => {
  const page = 16384;
  const vm = (free: number, inactive: number, speculative: number, purgeable: number, swapouts: number) =>
    `Mach Virtual Memory Statistics: (page size of ${page} bytes)\nPages free: ${free}.\nPages active: 10.\nPages inactive: ${inactive}.\nPages speculative: ${speculative}.\nPages purgeable: ${purgeable}.\nSwapouts: ${swapouts}.\n`;
  // free + speculative + purgeable is idle; inactive pages are not.
  assert.equal(memIdleMiBOf(vm(1000, 500000, 2000, 3000, 0)), Math.floor((1000 + 2000 + 3000) * page / 1048576));
  assert.equal(memIdleMiBOf('garbage'), null);
  assert.equal(swapoutsOf(vm(1, 2, 3, 4, 98765)), 98765);
  assert.equal(swapoutsOf('garbage'), null);
  // vm.loadavg's 1-minute value per core.
  assert.ok(Math.abs(loadPerCoreOf([13.7, 12, 11], 10)! - 1.37) < 1e-9);
  assert.equal(loadPerCoreOf([], 10), null);
  assert.equal(loadPerCoreOf([1], 0), null);
  assert.equal(gpuOf('"PerformanceStatistics" = {"Device Utilization %"=42,"Renderer Utilization %"=30}'), 42);
  assert.equal(gpuOf('"PerformanceStatistics" = {"Device Utilization %"=10} "PerformanceStatistics" = {"Device Utilization %"=90}'), 90);
  assert.equal(gpuOf('nothing'), null);

  let clock = NOW;
  let swapouts = 1000;
  let gpu = 40;
  const outputs: Record<string, { code: number; stdout: string }> = {
    '/usr/sbin/sysctl': { code: 0, stdout: '1\n' }, '/usr/sbin/ioreg': { code: 0, stdout: '"HIDIdleTime" = 5000000000' },
    '/usr/bin/pmset': { code: 0, stdout: "Now drawing from 'AC Power'\n" },
  };
  const sampler = new StatusSampler({ computer: 'local', name: 'example-mac-a', boot: 'b', capacity: () => 2, running: () => 1,
    runningTasks: () => 2, reserved: () => ({ cpu: 0, memMiB: 0 }), agents: async () => [{ kind: 'claude', ready: true }],
    owns: () => [], repos: () => [], cores: 10, memTotalMiB: 32768, loadavg: () => [13.7, 12, 11], now: () => clock,
    ticks: () => ({ idle: 0, total: 0 }), exec: async (file, args) => file === '/usr/sbin/ioreg' && args.includes('IOAccelerator')
      ? { code: 0, stdout: `"PerformanceStatistics" = {"Device Utilization %"=${gpu}}` }
      : file === '/usr/bin/vm_stat' ? { code: 0, stdout: vm(1000, 500000, 2000, 3000, swapouts) } : outputs[file]! });
  await sampler.refresh();
  let s = sampler.status();
  assert.ok(Math.abs(s.loadPerCore! - 1.37) < 1e-9);
  assert.equal(s.memIdleMiB, Math.floor((1000 + 2000 + 3000) * page / 1048576));
  assert.equal(s.memFreeMiB, Math.floor((1000 + 500000 + 2000) * page / 1048576), 'the older field stays for older heyas');
  assert.equal(s.memIdleMiB! < s.memFreeMiB!, true, 'inactive pages are not counted as idle');
  assert.equal(s.swapoutPerS, null, 'the first sample has no interval');
  assert.equal(s.gpuUtil, 40);
  assert.equal(s.runningTasks, 2);
  // 3000 pages swapped out over 15 s = 200/s; the GPU average takes the second sample too.
  clock += 15_000; swapouts = 4000; gpu = 80;
  await sampler.refresh();
  s = sampler.status();
  assert.equal(s.swapoutPerS, 200);
  assert.equal(s.gpuUtil, 60);
  // Weighted towards the newest interval, so one burst does not stay forever.
  clock += 15_000; swapouts = 5000;
  await sampler.refresh();
  assert.ok(Math.abs(sampler.status().swapoutPerS! - (200 * 0.65 + (1000 / 15) * 0.35)) < 0.01);
});

const atMac = (fields: Partial<ComputerStatus> = {}) => reading({ computer: 'local', name: 'example-mac-a', cores: 10, loadPerCore: 13.7 / 10,
  memTotalMiB: 32768, memIdleMiB: 860, memFreeMiB: 12000, memPressure: 1, userActive: true, swapoutPerS: 0, gpuUtil: 20, running: 0 }, NOW);
const macExampleUser = (fields: Partial<ComputerStatus> = {}) => reading({ computer: 'example-mac-b', name: 'example-mac-b', cores: 18, loadPerCore: 1.5 / 18,
  memTotalMiB: 131072, memIdleMiB: 65536, memFreeMiB: 80000, memPressure: 1, userActive: false, swapoutPerS: 0, gpuUtil: 20, running: 2 }, NOW);

test('the measured example-mac-a and example-mac-b readings send a new task to example-mac-b', () => {
  // example-mac-a: 10 cores, 1-minute load 13.7, under 1 GiB truly idle, someone using it. example-mac-b: 18 cores, load 1.5, 64 GiB idle.
  const placed = placeTask(research, atMac(), [macExampleUser()], NOW);
  assert.equal(placed.computer, 'example-mac-b');
  assert.deepEqual(placed.excluded?.find(e => e.computer === 'local')?.why, '内存紧张');
  const exampleUserRow = placed.pressure.find(row => row.computer === 'example-mac-b')!;
  assert.ok(exampleUserRow.parts && exampleUserRow.parts.mem < 0.6 && exampleUserRow.parts.cpu < 0.2, 'example-mac-b is barely pressed');
  // With enough truly idle memory here, the CPU and memory shares still favour the emptier computer.
  const roomy = atMac({ memIdleMiB: 6000, swapoutPerS: 0 });
  assert.equal(placeTask(research, roomy, [macExampleUser()], NOW).computer, 'example-mac-b');
  // Same load on both: the smaller share of a bigger computer wins, and a gap inside the noise leaves it here.
  const same = (computer: string, memIdleMiB: number, memTotalMiB: number) => reading({ computer, cores: 10, loadPerCore: 0.02,
    memTotalMiB, memIdleMiB, memFreeMiB: memIdleMiB, memPressure: 1, userActive: false, swapoutPerS: 0 });
  assert.equal(placeTask(research, same('local', 12_800, 32_768), [same('mac-b', 12_800, 32_768)], NOW).computer, 'local');
  assert.equal(placeTask(research, same('local', 12_800, 32_768), [same('mac-b', 30_000, 65_536)], NOW).computer, 'mac-b');
});

test('every resource counts alike: swap-outs, truly free memory and GPU use can press a computer', () => {
  // Plenty free, but swapping out hard: cannot take another task.
  assert.equal(judge(research, reading({ memIdleMiB: 16_000, swapoutPerS: 500 }), false), '内存紧张');
  assert.equal(judge(research, reading({ memIdleMiB: 512, swapoutPerS: 0 }), false), '内存紧张');
  // GPU use is its own tight resource.
  const busyGpu = reading({ computer: 'mac-c', cores: 10, loadPerCore: 0.01, memTotalMiB: 32_768, memIdleMiB: 25_000, gpuUtil: 95 });
  const quietGpu = reading({ computer: 'mac-d', cores: 10, loadPerCore: 0.01, memTotalMiB: 32_768, memIdleMiB: 25_000, gpuUtil: 5 });
  const placed = placeTask(research, reading({ computer: 'local', cores: 10, loadPerCore: 0.01, memTotalMiB: 32_768, memIdleMiB: 25_000, gpuUtil: 30 }), [busyGpu, quietGpu], NOW);
  assert.equal(placed.computer, 'mac-d');
  assert.equal(placed.pressure.find(row => row.computer === 'mac-d')?.parts?.gpu, 0.05);
});

test('the starting computer counts its own running tasks too, so a quiet CPU with many tasks hands the next one over', () => {
  const here = (runningTasks: number) => ({ ...reading({ computer: 'local', name: 'example-mac-a', cores: 10, loadPerCore: 0.005,
    memTotalMiB: 65_536, memIdleMiB: 44_000, userActive: false, runningTasks }, NOW) });
  const there = reading({ cores: 10, loadPerCore: 0.005, memTotalMiB: 65_536, memIdleMiB: 44_000, runningTasks: 0 });
  assert.equal(placeTask(research, here(0), [there], NOW).computer, 'local');
  const placed = placeTask(research, here(5), [there], NOW);
  assert.equal(placed.computer, 'mac-b');
  assert.equal(placed.reason, 'idler');
  // The count is the same yardstick on both sides.
  assert.equal(placeTask(research, here(5), [{ ...there, status: { ...there.status, runningTasks: 5 } }], NOW).computer, 'local');
});

test('an older computer without the new fields is still compared by the earlier formula', () => {
  const old = reading({ loadPerCore: undefined, memIdleMiB: undefined, swapoutPerS: undefined, gpuUtil: undefined, runningTasks: undefined });
  assert.equal(typeof judge(research, old, false), 'number');
  assert.equal(typeof pressure(research, old, false), 'number');
  // Same reading as the earlier formula gave, without the one-sided PER_TASK (running=0 here).
  assert.ok(Math.abs(pressure(research, old, false)! - (1 + research.expect.cpu) / 10) < 1e-9);
  // It still loses to a computer with more headroom, and a missing reading is still「读数不全」.
  assert.equal(placeTask(research, busyHere, [old], NOW).computer, 'mac-b');
  assert.equal(judge(research, reading({ loadPerCore: undefined, memIdleMiB: undefined, cpuIdle: null, memFreeMiB: null }), false), '负载读数不全');
  // Half-new readings (new CPU, unreadable memory) are not guessed either.
  assert.equal(judge(research, reading({ loadPerCore: 0.2, memIdleMiB: null, cpuIdle: null }), false), '负载读数不全');
});
