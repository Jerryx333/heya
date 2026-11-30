import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { test } from 'node:test';
import { windowsHcIdentity, WindowsHcIdentityError } from '../src/platform/windows-hc-identity.ts';
import { socketCall } from '../src/agent/hc.ts';
import { HcAttach, localStream } from '../src/agent/hc-attach.ts';
import { ensureIndependentHc } from '../src/platform/windows-hc-service.ts';
import { windowsCurrentSid } from '../src/platform/windows-private.ts';

const target = { address: String.raw`\\.\pipe\heya-test-hc`, sid: 'S-1-5-21-123-456-789-1001', executable: 'C:\\hc.exe' };

test('Windows hc identity permits a missing pipe only for startup and resets checks after failures', async () => {
  const results = ['missing', 'verified', 'conflict', 'verified', 'verified'] as const;
  const resets: boolean[] = [];
  const identity = windowsHcIdentity(target, async input => {
    const { image, reset, ...expected } = input;
    assert.deepEqual(expected, target);
    assert.equal(image, target.executable);
    resets.push(reset);
    return results[resets.length - 1]!;
  }, path => path);
  assert.equal(await identity.probe(), false);
  await identity.verify();
  await assert.rejects(identity.verify(), WindowsHcIdentityError);
  await identity.verify();
  identity.invalidate();
  await identity.verify();
  assert.deepEqual(resets, [false, true, false, true, true]);
});

test('Windows hc native probe checks a real pipe PID, token SID and image without sending bytes',
  { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
    const address = String.raw`\\.\pipe\heya-test-${randomUUID()}`;
    let received = 0;
    const server = createServer(stream => { stream.on('data', bytes => { received += bytes.length; }); });
    t.after(async () => { if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); });
    const expected = { address, sid: windowsCurrentSid(), executable: process.execPath };
    const identity = windowsHcIdentity(expected);
    assert.equal(await identity.probe(), false);
    server.listen(address);
    await once(server, 'listening');
    await identity.verify();
    await identity.verify();
    await assert.rejects(windowsHcIdentity({ ...expected, sid: 'S-1-5-18' }).verify(), WindowsHcIdentityError);
    await assert.rejects(windowsHcIdentity({ ...expected, executable: process.env.ComSpec! }).verify(), WindowsHcIdentityError);
    assert.equal(received, 0);
  });

test('Windows hc RPC and attach refuse identity conflicts before connecting', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-hc-guard-'));
  const address = process.platform === 'win32' ? target.address + '-' + randomUUID() : join(dir, 'hc.sock');
  let connections = 0;
  const server = createServer(stream => { connections++; stream.destroy(); });
  t.after(async () => {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(address);
  await once(server, 'listening');
  let checks = 0;
  const authorize = async (path: string) => {
    assert.equal(path, address);
    checks++;
    throw new WindowsHcIdentityError();
  };
  await assert.rejects(socketCall(address, authorize)('terminal.run', { env: { HEYA_AGENT_TOKEN: 'test-marker' } }, 1000),
    { code: 'hc_identity_conflict' });
  await assert.rejects(HcAttach.open(localStream(address, authorize), { terminal: 't1', cols: 80, rows: 24, observe: false },
    { data() {}, resize() {}, closed() {} }), { code: 'hc_identity_conflict' });
  assert.equal(checks, 2);
  assert.equal(connections, 0);
});

test('Windows supervisor never launches hc when an occupied pipe fails identity verification', async () => {
  const identity = windowsHcIdentity(target, async () => 'conflict', path => path);
  await assert.rejects(ensureIndependentHc(target.executable, target.address, 'heya', 'C:\\heya', 'unused', {
    probe: identity.probe,
    run: () => assert.fail('identity conflict must stop before WMI'),
  }), WindowsHcIdentityError);
});
