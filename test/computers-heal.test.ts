import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HEAL_AFTER_MS, HEAL_AGAIN_MS, healHost, healHosts, RemoteHeal, type Ensure } from '../src/computers/heal.ts';

// a quiet computer whose heya is not loaded there any more is loaded again over SSH.
const ID = 'd_Sv4x0R4xAAAA';
const ssh = [{ name: 'example-mac-b', host: 'example-mac-b', peer: 'example-userdeMacBook-Pro' }];
const flush = () => new Promise(resolve => setImmediate(resolve));

function rig(lastOk: number | undefined, out = 'ai.heya.peer-daemon started', code: number | null = 0) {
  let now = 0;
  const hosts: string[] = [], logs: string[] = [];
  const row = { id: ID, name: 'example-userdeMacBook-Pro', mode: 'peer', lastOk, lastHeard: undefined as number | undefined };
  const ensure: Ensure = async host => { hosts.push(host); return { code, out }; };
  const heal = new RemoteHeal({ now: () => now, log: line => logs.push(line), rows: () => [row], ssh: () => ssh, ensure });
  return { heal, row, hosts, logs, at: (t: number) => { now = t; } };
}

test('heal: two quiet minutes after a good pull, one SSH ensure; logged with what it found', async () => {
  const r = rig(0);
  r.at(HEAL_AFTER_MS - 1); r.heal.check();
  assert.deepEqual(r.hosts, []);
  r.at(HEAL_AFTER_MS); r.heal.check(); r.heal.check();
  await flush();
  assert.deepEqual(r.hosts, ['example-mac-b'], 'once per outage');
  assert.deepEqual(JSON.parse(r.logs[0]!), { event: 'computer-heal', computer: ID.slice(0, 8), host: 'example-mac-b', result: 'started', out: 'ai.heya.peer-daemon started' });
  r.at(HEAL_AFTER_MS + HEAL_AGAIN_MS - 1); r.heal.check();
  r.at(HEAL_AFTER_MS + HEAL_AGAIN_MS); r.heal.check();
  await flush();
  assert.equal(r.hosts.length, 2, 'tried again ten minutes on');
});

test('heal: back again resets it; a new outage is tried at once', async () => {
  const r = rig(0, 'ai.heya.peer-daemon running');
  r.at(HEAL_AFTER_MS); r.heal.check(); await flush();
  r.row.lastOk = HEAL_AFTER_MS + 1000; r.at(HEAL_AFTER_MS + 2000); r.heal.check();
  r.at(2 * HEAL_AFTER_MS + 1000); r.heal.check(); await flush();
  assert.equal(r.hosts.length, 2);
  assert.equal(JSON.parse(r.logs[0]!).result, 'running');
});

test('heal: a Mac already off when we started is tried two minutes after our start', async () => {
  const r = rig(undefined);
  r.at(HEAL_AFTER_MS - 1); r.heal.check(); await flush();
  assert.deepEqual(r.hosts, []);
  r.at(HEAL_AFTER_MS); r.heal.check(); await flush();
  assert.deepEqual(r.hosts, ['example-mac-b']);
});

test('heal: heal.json names the other Mac of a pair by device id, for healing only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-heal-'));
  try {
    assert.deepEqual(healHosts(home), []);
    writeFileSync(join(home, 'heal.json'), JSON.stringify({ computers: [{ computer: ID, host: 'example-mac-a' }, { computer: 'x', host: '-oProxyCommand=y' }, { host: 'z' }] }));
    const hosts = healHosts(home);
    assert.deepEqual(hosts, [{ name: `heal:${ID}`, host: 'example-mac-a', peer: ID }]);
    assert.equal(healHost([{ id: ID, name: 'ExampleMacBook-Pro', mode: 'peer' }], hosts, ID), 'example-mac-a');
    writeFileSync(join(home, 'heal.json'), '{not json');
    assert.deepEqual(healHosts(home), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('heal: left alone when still heard from, not a peer, or no SSH entry', async () => {
  const never = rig(0); never.row.lastOk = HEAL_AFTER_MS * 3 - 1000; never.at(HEAL_AFTER_MS * 3); never.heal.check();
  const heard = rig(0); heard.row.lastHeard = HEAL_AFTER_MS * 3 - 1000; heard.at(HEAL_AFTER_MS * 3); heard.heal.check();
  const off = rig(0); off.row.mode = 'off'; off.at(HEAL_AFTER_MS * 3); off.heal.check();
  await flush();
  assert.deepEqual([...never.hosts, ...heard.hosts, ...off.hosts], []);
  const row = { id: ID, name: 'example-userdeMacBook-Pro', mode: 'peer' };
  assert.equal(healHost([row], ssh, ID), 'example-mac-b');
  assert.equal(healHost([row], [{ name: 'other', host: 'other' }], ID), undefined);
  assert.equal(healHost([row], [{ name: 'example-mac-b', host: '-oProxyCommand=x', peer: 'example-userdeMacBook-Pro' }], ID), undefined, 'not an ssh option');
});

test('heal: ssh that cannot connect and a daemon that will not load are told apart', async () => {
  const down = rig(0, 'ssh: connect to host example-mac-b port 22: Operation timed out', 255);
  down.at(HEAL_AFTER_MS); down.heal.check(); await flush();
  assert.equal(JSON.parse(down.logs[0]!).result, 'ssh-failed');
  const stuck = rig(0, 'ai.heya.peer-daemon failed', 1);
  stuck.at(HEAL_AFTER_MS); stuck.heal.check(); await flush();
  assert.equal(JSON.parse(stuck.logs[0]!).result, 'failed');
  const held = rig(0, 'ai.heya.peer-daemon skipped:standby-active');
  held.at(HEAL_AFTER_MS); held.heal.check(); await flush();
  assert.equal(JSON.parse(held.logs[0]!).result, 'skipped');
});
