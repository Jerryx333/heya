import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { status } from '../src/daemon/status.ts';
import { acquireLock } from '../src/daemon/lock.ts';
import { Store } from '../src/store/index.ts';

test('status exposes Discord metadata only while daemon is running, and missing metadata is null', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-status-discord-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(status(home).discord, null);
  assert.deepEqual(readdirSync(home), []);
  const store = new Store(join(home, 'heya.db'));
  let release: (() => void) | undefined;
  try {
    release = acquireLock(join(home, 'daemon.lock'));
    assert.equal(status(home).running, true);
    assert.equal(status(home).discord, null);
    for (const connected of [true, false]) {
      const record = { connected, since: '2026-10-15T01:29:41.124Z' };
      store.metadata('discord', record);
      assert.deepEqual(status(home).discord, record);
    }
    release(); release = undefined;
    assert.equal(status(home).running, false);
    assert.equal(status(home).discord, null);
  } finally { release?.(); store.close(); }
});

for (const kind of ['connection', 'authentication', 'other']) {
  test(`daemon ${kind} receive failure persists safe lastError and exits nonzero`, t => {
    const home = mkdtempSync(join(tmpdir(), 'heya-fatal-discord-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const secret = 'fake-daemon-fatal-key-819';
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: [] },
      discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
    }));
    const hint = kind === 'connection' ? 'Discord connection lost; restarting' : 'Discord authentication failed: please check token';
    const driver = join(home, 'driver.ts');
    writeFileSync(driver, `
      import { FileChannel } from ${JSON.stringify(new URL('../src/channels/file/index.ts', import.meta.url).href)};
      import { ChannelFatalError } from ${JSON.stringify(new URL('../src/channels/types.ts', import.meta.url).href)};
      import { rememberSecret } from ${JSON.stringify(new URL('../src/security/redact.ts', import.meta.url).href)};
      rememberSecret(${JSON.stringify(secret)});
      const failure = ${kind === 'other' ? `new Error(${JSON.stringify(secret)})` : `new ChannelFatalError(${JSON.stringify(hint)})`};
      FileChannel.prototype.receive = async function() { throw failure; };
    `);
    // Run through the real CLI catch to verify its diagnostic whitelist and exit code too.
    const result = spawnSync(process.execPath, ['--import', driver, new URL('../src/cli.ts', import.meta.url).pathname, 'daemon'], {
      env: { ...process.env, HEYA_HOME: home }, encoding: 'utf8', timeout: 20_000,
    });
    assert.equal(result.status, 1);
    assert.ok(!result.error, String(result.error));
    assert.ok(result.stderr.split('\n').includes(kind === 'other' ? 'heya operation failed' : hint));
    const store = new Store(join(home, 'heya.db'));
    try { assert.equal(store.readMetadata('lastError'), kind === 'other' ? 'Daemon operation failed' : hint); }
    finally { store.close(); }
    assert.ok(!(result.stdout + result.stderr).includes(secret));
  });
}
