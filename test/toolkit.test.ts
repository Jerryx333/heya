// The Toolkit page: `use status --json` and `use upgrade --check --json`
// on each Mac once a day, kept for GET /api/toolkit; a Bark once per new upgrade.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { checkToolkit, localPath, pendingAlert, readToolkit, runToolkitCheck, toolCells, toolkitAlertMessage, toolkitDue, toolkitMachines, toolkitText, toolkitWatcher,
  type UseRun } from '../src/toolkit/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const now = Date.parse('2026-11-04T02:00:00Z'), hour = 3_600_000, day = 24 * hour;

// Trimmed from what use 0.15.5 printed on example-mac-a on 2026-11-04.
const status = (clis: Record<string, string | null>, pinned: Record<string, string> = {}) =>
  JSON.stringify({ version: '0.15.5', pinned, clis: Object.entries(clis).map(([name, version]) => ({ name, path: `/x/${name}`, version })), plugins: [], auto: {} });
const check = (items: object[]) => JSON.stringify({ ok: false, check: true, items: [
  { name: 'use', channel: 'manager', status: 'current', before: '097f1fc8842f', after: '097f1fc8842f', target: '0.15.5' }, ...items,
  { name: 'memory-use', channel: 'skill', status: 'installed', path: '/x' },
  { name: 'chrome-use', channel: 'skill', status: 'manual', reason: 'copied/unmanaged skill preserved' }] });
const atMac = {
  status: status({ 'chrome-use': '1.5.280', 'sample-device': '0.27.39', 'sample-profile': null }, { 'sample-device': 'fork 构建：从源码部署' }),
  check: check([
    { name: 'chrome-use', channel: 'cli', status: 'available', before: '1.5.280', target: '1.5.281' },
    { name: 'sample-device', channel: 'cli', status: 'pinned', before: '0.27.39', target: '0.27.39', reason: 'pinned: fork 构建：从源码部署' },
    { name: 'sample-profile', channel: 'cli', status: 'manual', reason: 'installed version has no upgrade command' },
    { name: 'sample-device', channel: 'fork', path: '/x', status: 'available', before: '9b74c9a2ad3c', behind: 3, after: 'aaaabbbbcccc' },
    { name: 'sample-plugins', channel: 'fork', path: '/x', status: 'manual', reason: 'fork: local commits not pushed to origin' }]),
};

test('one machine\'s cells: the manager, CLIs and forks; pins over what the check says; skills left out', () => {
  const { manager, cells } = toolCells(JSON.parse(atMac.status), JSON.parse(atMac.check));
  assert.equal(manager, '0.15.5');
  assert.deepEqual(cells, {
    use: { version: '0.15.5', state: 'current', latest: '0.15.5' },
    'chrome-use': { version: '1.5.280', state: 'behind', latest: '1.5.281' },
    'sample-device': { version: '0.27.39', state: 'pinned', latest: '0.27.39', note: 'pinned: fork 构建：从源码部署', pinned: 'fork 构建：从源码部署',
      fork: { state: 'behind', behind: 3, latest: 'aaaabbbbcccc' } },
    'sample-profile': { version: null, state: 'manual', note: 'installed version has no upgrade command' },
    'sample-plugins': { version: null, state: 'manual', fork: { state: 'manual', note: 'fork: local commits not pushed to origin' } },
  });
  // Without the check, only what is installed.
  assert.deepEqual(toolCells(JSON.parse(atMac.status), undefined).cells['chrome-use'], { version: '1.5.280', state: 'unknown' });
  // Names that are not a tool's are dropped.
  assert.deepEqual(Object.keys(toolCells({ clis: [{ name: '../x', version: '1' }, { name: 'ok-use', version: '1' }] }, undefined).cells), ['use', 'ok-use']);
});

function fakeUse(answers: Record<string, { status?: string; check?: string; code?: number }>) {
  const calls: string[] = [];
  const run: UseRun = async (machine, args) => {
    calls.push(`${machine.name}${machine.host ? `@${machine.host}` : ''} ${args.join(' ')}`);
    const answer = answers[machine.name];
    if (!answer || answer.code !== undefined) return { code: answer?.code ?? 127, stdout: '' };
    // --check exits 1 when an item is not fine.
    return args[0] === 'status' ? { code: 0, stdout: answer.status ?? '' } : { code: 1, stdout: answer.check ?? '' };
  };
  return { run, calls };
}
const machines = [{ name: 'example-mac-a' }, { name: 'example-mac-b', host: 'example-mac-b' }];
const exampleUserMac = { status: status({ 'chrome-use': '1.5.281', 'sample-device': '0.27.39' }, { 'sample-device': 'fork' }),
  check: check([{ name: 'chrome-use', channel: 'cli', status: 'current', before: '1.5.281', target: '1.5.281' }]) };

test('both Macs side by side; one that does not answer keeps what it had, with when it was last seen', async () => {
  const first = await checkToolkit(machines, fakeUse({ 'example-mac-a': atMac, 'example-mac-b': exampleUserMac }).run, undefined, () => now);
  assert.deepEqual(first.machines, [{ name: 'example-mac-a', checkedAt: now, manager: '0.15.5' }, { name: 'example-mac-b', checkedAt: now, manager: '0.15.5' }]);
  assert.deepEqual(first.tools.map(row => row.name), ['use', 'chrome-use', 'sample-device', 'sample-plugins', 'sample-profile']);
  assert.deepEqual(first.tools[1], { name: 'chrome-use', cells: { 'example-mac-a': { version: '1.5.280', state: 'behind', latest: '1.5.281' },
    'example-mac-b': { version: '1.5.281', state: 'current', latest: '1.5.281' } } });
  // A day later example-mac-b is off (ssh exits 255) and example-mac-a has no `use` any more.
  const later = await checkToolkit(machines, fakeUse({ 'example-mac-a': { code: 127 }, 'example-mac-b': { code: 255 } }).run, { ...first, alerted: ['k'] }, () => now + day);
  assert.deepEqual(later.machines, [{ name: 'example-mac-a', checkedAt: now, manager: '0.15.5', triedAt: now + day, error: 'no-use' },
    { name: 'example-mac-b', checkedAt: now, manager: '0.15.5', triedAt: now + day, error: 'unreachable' }]);
  assert.deepEqual(later.tools, first.tools);
  assert.deepEqual(later.alerted, ['k']);
  // Status answers but the check prints nothing usable: what is installed, marked failed.
  const half = await checkToolkit([machines[0]!], fakeUse({ 'example-mac-a': { status: atMac.status, check: 'oops' } }).run, undefined, () => now);
  assert.deepEqual(half.machines, [{ name: 'example-mac-a', checkedAt: now, manager: '0.15.5', triedAt: now, error: 'failed' }]);
  // With an earlier check, that one's cells stay, behind and all, with when it was taken.
  const kept = await checkToolkit(machines, fakeUse({ 'example-mac-a': { status: atMac.status, check: 'oops' }, 'example-mac-b': exampleUserMac }).run, first, () => now + day);
  assert.deepEqual(kept.machines[0], { name: 'example-mac-a', checkedAt: now, manager: '0.15.5', triedAt: now + day, error: 'failed' });
  assert.deepEqual(kept.tools.find(row => row.name === 'chrome-use')?.cells['example-mac-a'], { version: '1.5.280', state: 'behind', latest: '1.5.281' });
});

test('the machines: this Mac by the name the others know it by, then each registered computer', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-toolkit-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'computers.json'), JSON.stringify({ computers: [
    { name: 'example-mac-b', host: 'example-mac-b', root: '~/code', sessions: { home: '/Users/example', back: 'example-mac-a' } },
    { name: 'bad', host: '-oProxyCommand=x' }] }));
  assert.deepEqual(toolkitMachines(home), [{ name: 'example-mac-a' }, { name: 'example-mac-b', host: 'example-mac-b' }]);
});

test('each upgrade is told once; an upgraded tool drops out, and its next version tells again', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-toolkit-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'computers.json'), JSON.stringify({ computers: [{ name: 'example-mac-b', host: 'example-mac-b', root: '~/code', sessions: { home: '/Users/example', back: 'example-mac-a' } }] }));
  assert.deepEqual(pendingAlert(home), []);
  await runToolkitCheck(home, fakeUse({ 'example-mac-a': atMac, 'example-mac-b': exampleUserMac }).run, () => now);
  assert.deepEqual(pendingAlert(home), ['example-mac-a chrome-use 1.5.280 → 1.5.281', 'example-mac-a sample-device 的 fork 落后上游 3 个提交']);
  assert.deepEqual(pendingAlert(home), []);
  await runToolkitCheck(home, fakeUse({ 'example-mac-a': atMac, 'example-mac-b': exampleUserMac }).run, () => now + day);
  assert.deepEqual(pendingAlert(home), []);
  // chrome-use upgraded, the fork caught up: nothing to tell, and nothing remembered.
  const upgraded = { status: atMac.status, check: check([{ name: 'chrome-use', channel: 'cli', status: 'current', before: '1.5.281', target: '1.5.281' }]) };
  await runToolkitCheck(home, fakeUse({ 'example-mac-a': upgraded, 'example-mac-b': exampleUserMac }).run, () => now + 2 * day);
  assert.deepEqual(pendingAlert(home), []);
  assert.deepEqual(readToolkit(home)?.alerted, []);
  await runToolkitCheck(home, fakeUse({ 'example-mac-a': atMac, 'example-mac-b': exampleUserMac }).run, () => now + 3 * day);
  assert.equal(pendingAlert(home).length, 2);
  // A new upgrade beside one already told: only the new one.
  const both = { status: status({ 'chrome-use': '1.5.280', 'sample-device': '0.27.39', 'ocs': '0.9.13' }, { 'sample-device': 'fork 构建：从源码部署' }),
    check: atMac.check.replace('"items":[', '"items":[{"name":"ocs","channel":"cli","status":"available","before":"0.9.13","target":"0.9.14"},') };
  await runToolkitCheck(home, fakeUse({ 'example-mac-a': both, 'example-mac-b': exampleUserMac }).run, () => now + 4 * day);
  assert.deepEqual(pendingAlert(home), ['example-mac-a ocs 0.9.13 → 0.9.14']);
  // What goes to the alert command is redacted.
  const secret = 'sk-ant-api03-' + 'A'.repeat(40);
  assert.ok(!toolkitAlertMessage([`example-mac-a x 1 → ${secret}`], ['owner']).includes(secret));
  const message = JSON.parse(toolkitAlertMessage(['example-mac-a chrome-use 1.5.280 → 1.5.281'], ['owner']));
  assert.deepEqual(message, { title: '全家桶有 1 项可以升级', body: 'example-mac-a chrome-use 1.5.280 → 1.5.281\n只检查没升级；在 Heya 的 Toolkit 页看，要升级跟 heya 说。',
    target_type: 'recipients', recipient_keys: ['owner'], channels: ['bark'] });
  assert.match(toolkitText(readToolkit(home)), /^chrome-use {2}example-mac-a 1\.5\.280 → 1\.5\.281 {2}example-mac-b 1\.5\.281$/m);
});

test('due once a day from 9:00 in the owner\'s time zone, and at once when never checked', () => {
  const tz = 'Asia/Shanghai', at = (iso: string) => Date.parse(iso);
  assert.equal(toolkitDue(undefined, at('2026-11-04T23:00:00+08:00'), tz), true);
  assert.equal(toolkitDue(at('2026-11-04T09:05:00+08:00'), at('2026-11-04T23:00:00+08:00'), tz), false);
  assert.equal(toolkitDue(at('2026-11-04T09:05:00+08:00'), at('2026-11-05T08:59:00+08:00'), tz), false);
  assert.equal(toolkitDue(at('2026-11-04T09:05:00+08:00'), at('2026-11-05T09:00:00+08:00'), tz), true);
  // 01:00 UTC is already 09:00 in Shanghai.
  assert.equal(toolkitDue(at('2026-11-04T02:00:00Z'), at('2026-11-05T01:00:00Z'), tz), true);
});

test('the watcher: two minutes after start, one check at a time, then the Bark; a check from the CLI is told too', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-toolkit-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const fake = fakeUse({ [toolkitMachines(home)[0]!.name]: atMac });
  let clock = now;
  const alerts: string[][] = [], logs: string[] = [];
  const watcher = toolkitWatcher({ home, timezone: 'UTC', run: fake.run, now: () => clock, log: line => logs.push(line), alert: lines => alerts.push(lines) }, now);
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  watcher.tick(now + 60_000);
  await settle();
  assert.equal(fake.calls.length, 0);
  watcher.tick(clock = now + 120_000);
  watcher.tick(clock = now + 190_000);
  await settle();
  assert.equal(fake.calls.length, 2);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]![0], `${toolkitMachines(home)[0]!.name} chrome-use 1.5.280 → 1.5.281`);
  // Later the same day: no new check, nothing new to tell.
  watcher.tick(clock = now + 6 * hour);
  await settle();
  assert.equal(fake.calls.length, 2);
  assert.equal(alerts.length, 1);
  // The owner runs `heya toolkit check` after a new chrome-use: the next look tells it.
  const newer = { status: atMac.status, check: atMac.check.replace('1.5.281', '1.5.282') };
  await runToolkitCheck(home, fakeUse({ [toolkitMachines(home)[0]!.name]: newer }).run, () => now + 7 * hour);
  watcher.tick(clock = now + 7 * hour + 60_000);
  assert.equal(alerts.length, 2);
  assert.match(alerts[1]![0]!, /1\.5\.282$/);
  assert.ok(logs.some(line => line.startsWith('toolkit: checked ')));
});

test('GET /api/toolkit: the last check without what was told; empty before the first', async (t: TestContext) => {
  const home = mkdtempSync(join(tmpdir(), 'heya-toolkit-app-'));
  const DEVICE = 'abcdefghijklmnopqrstuv';
  const store = new Store(join(home, 'heya.db')), key = deviceKey();
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'iPhone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', toolkitHome: home });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  const get = async (path: string) => {
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    // From the iPhone, through the tunnel: not only this Mac.
    await internals.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: 'proxy', remoteAddress: '192.168.1.2',
      headers: { ...signedHeaders(key, 'GET', path, { device: DEVICE, timestamp: now }), 'cf-ray': 'x' }, body: Buffer.alloc(0) }, response, new AbortController().signal);
    return { status, data };
  };
  assert.deepEqual(await get('/api/toolkit'), { status: 200, data: { checkedAt: null, machines: [], tools: [] } });
  await runToolkitCheck(home, fakeUse({ [toolkitMachines(home)[0]!.name]: atMac }).run, () => now);
  pendingAlert(home);
  assert.ok(JSON.parse(readFileSync(join(home, 'toolkit.json'), 'utf8')).alerted.length);
  const { status: code, data } = await get('/api/toolkit');
  assert.equal(code, 200);
  assert.equal(data.checkedAt, now);
  assert.equal(data.alerted, undefined);
  assert.deepEqual(data.tools.find((row: { name: string }) => row.name === 'chrome-use').cells[toolkitMachines(home)[0]!.name], { version: '1.5.280', state: 'behind', latest: '1.5.281' });
  assert.deepEqual((await get('/api/toolkit?x=1')).data, { error: 'invalid' });
});

test('use runs here with ~/.local/bin and where the CLIs are installed on PATH, which launchd leaves out', () => {
  assert.equal(localPath('/Users/me', '/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin:/bin'), '/Users/me/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin');
});
