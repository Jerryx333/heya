import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectResources, recordResourceAlerts, resourceAlerts, resourceThresholds, runResourceCommand, watchResources } from '../src/daemon/resources.ts';
import { shownInApp } from '../src/channels/app/event-json.ts';
import { searchApp } from '../src/channels/app/search.ts';
import { resourceDoctor } from '../src/daemon/resource-doctor.ts';
import { dismissAlert, highlightsView } from '../src/channels/app/highlights.ts';
import { enqueueLocalAlert, KEY_GAP_MS } from '../src/store/local-alerts.ts';
import { Store } from '../src/store/index.ts';

const home = '/tmp/fake-heya';
const limits = resourceThresholds({});
const netstat = (count: number) => [
  'Active Internet connections (including servers)',
  'Proto Recv-Q Send-Q  Local Address                                 Foreign Address                               (state)    ',
  'tcp4 0 0 *.50000 *.* LISTEN',
  ...Array.from({ length: count }, (_, i) =>
    `tcp4 0 0 10.0.0.1.${50000 + i} 10.0.0.2.443 ${['FIN_WAIT_2', 'CLOSE_WAIT'][i] ?? 'ESTABLISHED'}`),
  ...(count ? ['tcp6       0      0  2001:db8::1.50000 2001:db8::2.443   FIN_WAIT_2',
    'tcp4       0      0  192.0.2.1.50000    198.51.100.1.443    TIME_WAIT'] : []),
].join('\n');

const disk = (device: string, freeKiB: number, mount: string) =>
  `Filesystem 1024-blocks Used Available Capacity Mounted on\n${device} 104857600 ${104857600 - freeKiB} ${freeKiB} 95% ${mount}\n`;

function fake(ports: number, low = true, soft = low ? '1000000' : '10') {
  return async (file: string, args: string[]) => {
    if (file.endsWith('/netstat')) return netstat(ports);
    if (file.endsWith('/sysctl')) {
      if (args[1]?.includes('portrange')) return '50000\n50009\n';
      if (args[1]?.includes('pressure_level')) return low ? '4\n' : '1\n';
      assert.deepEqual(args, ['-n', 'kern.num_files', 'kern.maxfiles', 'kern.maxfilesperproc']);
      return low ? '90\n100\n2\n' : '20\n100\n8\n';
    }
    if (file.endsWith('/lsof')) return `p20\ncpr\u202eox\u2069y\nf1\nTST=ESTABLISHED\nf2\nTST=CLOSE_WAIT\nf3\nTST=LISTEN\np${process.pid}\ncnode\nfcwd\nf1\nf2\n`;
    if (file.endsWith('/ps')) return '21 100 /bin/helper\n20 1048576 /tmp/Some Program\n';
    if (file.endsWith('/sh')) return soft + '\n';
    if (file.endsWith('/df')) return args[1] === home ? disk('/dev/disk2', low ? 4 * 1024 ** 2 : 20 * 1024 ** 2, '/Data With Space') : disk('/dev/disk1', 20 * 1024 ** 2, '/');
    if (file.endsWith('/memory_pressure')) return `System-wide memory free percentage: ${low ? 9 : 30}%\n`;
    throw new Error('unexpected command');
  };
}

test('Darwin probes calculate distinct TCP ports, half-close states, attribution and other resources', async () => {
  const metrics = (await collectResources(home, { platform: 'darwin', run: fake(9) }))!;
  assert.deepEqual(metrics.unavailable, []);
  assert.deepEqual(metrics.tcp, {
    connections: 11, timeWait: 1, range: { first: 50000, last: 50009 }, ports: 9, percent: 90,
    halfClosed: { FIN_WAIT_2: { count: 2, ports: 1, percent: 10 }, CLOSE_WAIT: { count: 1, ports: 1, percent: 10 } },
  });
  assert.deepEqual(metrics.topTcpProcesses, [{ pid: 20, command: 'proxy', connections: 2 }]);
  assert.deepEqual(metrics.processFiles, { used: 2, limit: 2, percent: 100 });
  assert.deepEqual(metrics.systemFiles, { used: 90, limit: 100, percent: 90 });
  assert.equal(metrics.homeDisk?.mount, '/Data With Space');
  const alerts = resourceAlerts(metrics, limits);
  assert.deepEqual(alerts.map(alert => alert.key), ['resources-tcp-critical', 'resources-system-files', 'resources-process-files', 'resources-home-disk', 'resources-memory']);
  assert.match(alerts[1]!.body, /proxy.*PID 20，3 个/);
  assert.match(alerts[4]!.body, /Some Program.*1\.0 GiB/);
  assert.match(alerts[0]!.title, /严重/);
  assert.match(alerts[0]!.body, /FIN_WAIT_2 2 条.*CLOSE_WAIT 1 条.*TIME_WAIT 1 条，无所属进程.*proxy/);
  const rootDisk = { ...metrics.homeDisk!, mount: '/', device: '/dev/disk1' };
  const diskAlerts = (disk: typeof rootDisk) =>
    resourceAlerts({ ...metrics, rootDisk: disk }, limits).filter(alert => alert.key.endsWith('-disk')).map(alert => alert.key);
  assert.deepEqual(diskAlerts(rootDisk), ['resources-home-disk']);
  assert.deepEqual(diskAlerts({ ...rootDisk, freeBytes: 3 * 1024 ** 3, freePercent: 20 }), ['resources-home-disk']);
  assert.deepEqual(diskAlerts({ ...rootDisk, freeBytes: 6 * 1024 ** 3 }), ['resources-home-disk']);
  assert.deepEqual(diskAlerts({ ...rootDisk, freeBytes: 3 * 1024 ** 3 }), ['resources-home-disk', 'resources-root-disk']);
});

test('effective descriptor limit caps a high or unlimited soft limit and honors a lower one', async () => {
  for (const [soft, expected] of [['1048576', 8], ['unlimited', 8], ['5', 5]] as const) {
    const metrics = await collectResources(home, { platform: 'darwin', run: fake(0, false, soft) });
    assert.equal(metrics?.processFiles?.limit, expected);
  }
});

test('resource alerts use App events, retire on recovery, and have a separate hourly budget', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.setEventOutlets({ ownerUserId: 'owner', alertOutlet: 'owner' });
  const now = 1_800_000_000_000;
  for (let i = 0; i < 20; i++)
    assert.equal(enqueueLocalAlert(store, { key: `test-${i}`, title: '测试', body: '测试', outlet: 'owner' }, now).status, 'queued');
  const poll = async (ports: number, at: number, missing = false) => {
    const metrics = (await collectResources(home, { platform: 'darwin', run: fake(ports, false) }))!;
    return recordResourceAlerts(store, missing ? { ...metrics, tcp: undefined } : metrics, limits, at);
  };
  const pending = (at: number) => highlightsView(store, { now: at, timezone: 'UTC', cards: [], live: [] }).pending.alerts
    .filter(alert => alert.line.startsWith('临时 TCP'));
  assert.deepEqual(await poll(5, now), []);
  assert.equal((await poll(8, now)).length, 1);
  assert.equal(store.list().length, 20);
  const resourceEvent = store.eventsBefore(undefined, 1)[0]!;
  assert.equal(resourceEvent.outlet, 'app');
  assert.equal(shownInApp(resourceEvent), false);
  assert.equal(searchApp(store, '临时 TCP').total, 0);
  assert.deepEqual(await poll(8, now + 1), []);
  assert.deepEqual(await poll(0, now + 2, true), []);
  assert.match(pending(now + 2)[0]!.line, /警告/);
  assert.equal((await poll(9, now + 3)).length, 1);
  assert.deepEqual(pending(now + 3).map(alert => alert.line), ['临时 TCP 端口占用严重']);
  assert.deepEqual(await poll(0, now + 4), []);
  assert.deepEqual(pending(now + 4), []);
  assert.deepEqual(await poll(9, now + 5), []);
  assert.equal((await poll(9, now + 3 + KEY_GAP_MS)).length, 1);
  assert.equal(dismissAlert(store, { eventId: pending(now + 3 + KEY_GAP_MS)[0]!.eventId }, now + 4 + KEY_GAP_MS), 'ok');
  assert.deepEqual(await poll(9, now + 5 + KEY_GAP_MS), []);
});

test('doctor formats readable resource lines and fails only for severe samples', async () => {
  const warning = (await collectResources(home, { platform: 'darwin', run: fake(8, false) }))!;
  assert.equal(resourceDoctor(warning).failed, false);
  assert.equal(resourceDoctor({ ...warning, memoryPressureLevel: 2, memoryFreePercent: 1 }).failed, false);
  const severe = resourceDoctor({ ...warning, memoryPressureLevel: 4, unavailable: ['memory'] });
  assert.equal(severe.failed, true);
  assert.match(severe.text, /TCP .*TIME_WAIT 1 条/);
  assert.match(severe.text, /文件句柄 进程 2\/8/);
  assert.match(severe.text, /内存压力 严重/);
  assert.match(severe.text, /采集失败 memory/);
});

test('resource watcher delays the first poll, sends a local notification, skips overlapping polls and aborts on close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const store = new Store(':memory:');
  t.after(() => store.close());
  const run = fake(9, false);
  let polls = 0, notifications = 0, unexpectedProbes = 0;
  const unexpected = async () => { unexpectedProbes++; return ''; };
  let signal: AbortSignal | undefined;
  const off = watchResources(home, store, Date.now, { platform: 'darwin',
    env: { HEYA_RESOURCE_MONITOR: 'off' }, run: unexpected });
  const stoppedBeforeStart = watchResources(home, store, Date.now, { platform: 'darwin',
    env: {}, run: unexpected });
  stoppedBeforeStart();
  const stop = watchResources(home, store, Date.now, { platform: 'darwin', env: { HEYA_RESOURCE_INTERVAL_MS: '1000' },
    run: async (file, args, abortSignal) => {
      if (file.endsWith('/netstat')) {
        polls++;
        signal = abortSignal;
        if (polls === 2) await new Promise<void>(resolve => abortSignal!.addEventListener('abort', () => resolve(), { once: true }));
      }
      if (file.endsWith('/osascript')) {
        notifications++;
        assert.match(args.at(-1)!, /临时 TCP 端口占用严重/);
        return '';
      }
      return run(file, args);
    } });
  t.after(stop);
  t.mock.timers.tick(29_999);
  assert.equal(polls, 0);
  t.mock.timers.tick(1);
  assert.equal(polls, 1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(notifications, 1);
  t.mock.timers.tick(1000);
  assert.equal(polls, 2);
  t.mock.timers.tick(2000);
  assert.equal(polls, 2);
  stop();
  off();
  assert.equal(signal?.aborted, true);
  t.mock.timers.tick(2000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(polls, 2);
  assert.equal(notifications, 1);
  assert.equal(unexpectedProbes, 0);
});

test('a killed probe leaves other metrics intact and non-Darwin skips commands', async () => {
  const run = fake(9, false);
  const stall = () => runResourceCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], undefined, 80);
  await assert.rejects(stall(), { killed: true, signal: 'SIGKILL' });
  const metrics = (await collectResources(home, { platform: 'darwin', run: (file, args) =>
    file.endsWith('/netstat') ? stall() : run(file, args) }))!;
  assert.deepEqual(metrics.unavailable, ['tcp']);
  assert.equal(metrics.tcp, undefined);
  assert.equal(metrics.topTcpProcesses?.[0]?.connections, 2);
  assert.equal(metrics.systemFiles?.used, 20);
  assert.deepEqual(resourceAlerts(metrics, limits), []);
  assert.equal(await collectResources(home, { platform: 'linux', run: () => assert.fail('unexpected command') }), undefined);
});
