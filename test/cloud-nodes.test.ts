import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cloudCommand } from '../src/cloud/cli.ts';
import { CloudConnector } from '../src/cloud/connector.ts';
import { newKeys, writeCloudIdentity } from '../src/cloud/identity.ts';
import { cloudLock } from '../src/cloud/lock.ts';
import { configuredNodes } from '../src/cloud/nodes.ts';

function setNodes(t: TestContext, setting?: string) {
  const previous = process.env.HEYA_CLOUD_NODES;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_CLOUD_NODES;
    else process.env.HEYA_CLOUD_NODES = previous;
  });
  if (setting === undefined) delete process.env.HEYA_CLOUD_NODES;
  else process.env.HEYA_CLOUD_NODES = setting;
}

test('cloud nodes default to the official pair', t => {
  setNodes(t);
  assert.deepEqual(configuredNodes(), [
    { id: 'cn', api: 'https://heya.hiyinni.cn', ws: 'wss://heya.hiyinni.cn' },
    { id: 'intl', api: 'https://relay.hiyinni.com', ws: 'wss://relay.hiyinni.com' },
  ]);
});

test('cloud nodes accept a self-hosted override', t => {
  setNodes(t, 'cn=https://self.example.com');
  assert.deepEqual(configuredNodes(), [{ id: 'cn', api: 'https://self.example.com', ws: 'wss://self.example.com' }]);
});

test('off disables cloud CLI requests and existing daemon connections', async t => {
  setNodes(t, 'off');
  const home = mkdtempSync(join(tmpdir(), 'heya-cloud-off-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'cloud.json');
  writeCloudIdentity(path, {
    account: 'u_' + 'A'.repeat(22), device: 'd_' + 'B'.repeat(22), ...newKeys(),
    nodes: [{ id: 'cn', api: 'https://self.example.com', ws: 'wss://self.example.com' }],
  });
  assert.deepEqual(configuredNodes(), []);
  assert.equal(CloudConnector.open({ path, port: 1, log: () => {} }), undefined);
  assert.equal(cloudLock(home, Date.now(), true), undefined);
  const fetcher: typeof fetch = async () => assert.fail('cloud networking is disabled');
  const error = t.mock.method(console, 'error', () => {});
  assert.equal(await cloudCommand(home, ['login', '--api', 'https://self.example.com'], fetcher), 1);
  assert.match(String(error.mock.calls[0]?.arguments[0]), /HEYA_CLOUD_NODES=off/);
});
