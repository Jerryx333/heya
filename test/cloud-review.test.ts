// codex-sol 评审 heya 侧的复现测试。
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { applyRoster } from '../src/cloud/roster.ts';
import { devicePublic, newKeys, readCloudIdentity } from '../src/cloud/identity.ts';
import { CloudConnector } from '../src/cloud/connector.ts';
import { RelayConnector } from '../src/channels/app/relay.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-cloud-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  return { dir, store };
}
const id = (c: string) => `d_${c.repeat(22)}`;

// a revoked key stays revoked under another cloud ID, trusted or not.
test('a revoked key cannot come back under another cloud ID', (t: TestContext) => {
  const { store } = fixture(t);
  const key = devicePublic(newKeys().deviceKey);
  const self = { device: id('H'), trusted: key };
  applyRoster(store, [{ id: id('A'), kind: 'client', name: 'x', key, revoked: true }], self);
  applyRoster(store, [{ id: id('B'), kind: 'client', name: 'x', key, revoked: false }], self);
  assert.equal(store.appDevices().find(d => d.publicKey === key && d.status !== 'revoked'), undefined);
  // and a key revoked here (old pairing) is not brought back by the cloud either
  const other = devicePublic(newKeys().deviceKey);
  applyRoster(store, [{ id: id('C'), kind: 'client', name: 'y', key: other, revoked: false }], { device: id('H') });
  store.setAppDeviceStatus(id('C'), 'revoked');
  applyRoster(store, [{ id: id('D'), kind: 'client', name: 'y', key: other, revoked: false }], { device: id('H'), trusted: other });
  assert.equal(store.appDevices().find(d => d.publicKey === other && d.status !== 'revoked'), undefined);
});

class SilentSocket {
  readyState = 0; bufferedAmount = 0; binaryType = 'blob'; closed = false;
  onopen: ((ev: unknown) => void) | null = null; onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; }
  send() {}
  close() { this.closed = true; }
}

// a relay that opens but never finishes the handshake is dropped and redialled.
test('a handshake that never finishes is given up and redialled', async (t: TestContext) => {
  const sockets: SilentSocket[] = [];
  const relay = new RelayConnector({ url: 'wss://x.example', port: 1, identity: { account: '', hostToken: '', clientToken: '', hostKey: newKeys().hostKey },
    handshakeMs: 50, backoffMs: { min: 10, max: 10 },
    v2: { device: id('H'), sign: () => Buffer.alloc(8), onRoster: () => {}, onRevoked: () => {} },
    webSocket: (url: string) => { const s = new SilentSocket(url); sockets.push(s); queueMicrotask(() => { s.readyState = 1; s.onopen?.({}); }); return s; } } as never);
  relay.start();
  t.after(() => relay.stop());
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(sockets[0]!.closed, 'first socket closed');
  assert.ok(sockets.length >= 2, `redialled (${sockets.length} sockets)`);
});

// keys that are not keys are refused when cloud.json is read, and never throw out of start.
test('cloud.json with keys that do not parse is refused, not a crash later', (t: TestContext) => {
  const { dir, store } = fixture(t);
  const path = join(dir, 'cloud.json');
  const good = newKeys();
  const base = { account: `u_${'A'.repeat(22)}`, device: id('H'), nodes: [{ id: 'cn', api: 'https://cn.example', ws: 'wss://cn.example' }] };
  for (const bad of [{ deviceKey: Buffer.from('not a key').toString('base64'), hostKey: good.hostKey },
    // a key, but not P-256 (any 32 bytes are an X25519 private key, so hostKey has no such case)
    { deviceKey: (generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'), hostKey: good.hostKey }]) {
    writeFileSync(path, JSON.stringify({ ...base, ...bad }), { mode: 0o600 });
    assert.throws(() => readCloudIdentity(path));
    const lines: string[] = [];
    const c = CloudConnector.open({ path, port: 1, log: l => lines.push(l) });
    assert.equal(c, undefined);
  }
});
