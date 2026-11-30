import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatPrivacy, PRIVACY_REQUEST, privacyDir, probeCommand, python, readPrivacy, watchPrivacyRequests } from '../src/setup/privacy.ts';

const record = (responsible: string, fullDiskAccess = 'granted') =>
  ({ responsible, checkedAt: 1_792_713_600_000, permissions: { fullDiskAccess, screenRecording: 'granted', accessibility: 'granted' } });

test('reads each process record and skips broken or temporary files', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-privacy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.deepEqual(readPrivacy(home), []);
  assert.match(formatPrivacy([]), /还没有记录/);
  mkdirSync(privacyDir(home));
  writeFileSync(join(privacyDir(home), 'herdr-core.json'), JSON.stringify(record('/x/herdr-core', 'denied')));
  writeFileSync(join(privacyDir(home), 'node.json'), JSON.stringify(record('/x/node')));
  writeFileSync(join(privacyDir(home), 'broken.json'), '{');
  writeFileSync(join(privacyDir(home), '.tmp-abc'), JSON.stringify(record('/x/tmp')));
  const records = readPrivacy(home);
  assert.deepEqual(records.map(r => r.responsible), ['/x/herdr-core', '/x/node']);
  assert.match(formatPrivacy(records), /✗ 完全磁盘访问：未授权[\s\S]*\/x\/node/);
});

test('uses the developer tools python3, and skips without them rather than prompt', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-privacy-dev-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(python(() => dir + '\n'), undefined);
  mkdirSync(join(dir, 'usr', 'bin'), { recursive: true });
  writeFileSync(join(dir, 'usr', 'bin', 'python3'), '');
  assert.equal(python(() => dir + '\n'), join(dir, 'usr', 'bin', 'python3'));
  assert.equal(python(() => { throw new Error('no developer tools'); }), undefined);
});

test('a touch of the request file probes again, at most once every few seconds', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-privacy-watch-'));
  let probes = 0, clock = 10_000;
  const stop = watchPrivacyRequests(home, () => { probes++; }, () => clock);
  t.after(() => { stop(); rmSync(home, { recursive: true, force: true }); });
  // FSEvents delivers in ~15 ms usually but up to ~1 s on a busy Mac, and a watcher made a moment ago may not see
  // the first write yet: wait for what must come (up to 5 s), and give what must not come long enough to show.
  const touch = () => writeFileSync(join(privacyDir(home), PRIVACY_REQUEST), String(Math.random()));
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  // Up to 5 s: under a full test run's load a single touch has been heard after more than 2 s. Only the wait
  // grows; the last touch is not repeated, so a notice the watcher really loses still fails here.
  const until = async (want: number) => { for (const end = Date.now() + 5000; probes < want && Date.now() < end;) await sleep(20); };
  writeFileSync(join(privacyDir(home), 'other.json'), '{}');
  // Touched until the new watcher hears one; the clock stands still, so only one probe however many touches.
  for (let tries = 0; probes === 0 && tries < 3; tries++) { touch(); await until(1); }
  assert.equal(probes, 1);
  touch();
  await sleep(1500);
  assert.equal(probes, 1);
  clock += 5000;
  touch();
  await until(2);
  assert.equal(probes, 2);
});

test('task sessions are probed through herdr-core exec, so it is the responsible app', t => {
  process.env.HC_SOCKET = '/elsewhere.sock'; process.env.HC_OTHER = 'x';
  t.after(() => { delete process.env.HC_SOCKET; delete process.env.HC_OTHER; });
  const here = probeCommand('/dev/python3', '/h/privacy');
  assert.equal(here.file, '/dev/python3');
  assert.deepEqual([here.args[0], here.args[1], here.args.at(-1)], ['-I', '-c', '/h/privacy']);
  assert.equal(here.env, undefined);
  const there = probeCommand('/dev/python3', '/h/privacy', { hcBin: '/b/herdr-core', hcSession: 'heyap', hcSocket: '/s/heyap.sock' });
  assert.equal(there.file, '/b/herdr-core');
  assert.deepEqual([there.args[0], there.args[1], there.args[2], there.args.at(-1)], ['exec', '/dev/python3', '-I', '/h/privacy']);
  assert.equal(there.env?.HC_SESSION, 'heyap');
  assert.equal(there.env?.HC_SOCKET, '/s/heyap.sock');
  assert.equal(there.env?.HC_OTHER, undefined);
});
