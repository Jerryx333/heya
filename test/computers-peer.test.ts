import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { rawPublic } from '../src/channels/app/relay.ts';
import { NonceBook, PeerError, PeerSession, signedHeaders, verifyPeer } from '../src/computers/peer.ts';
import { device, fakeRelay } from './computers-fixtures.ts';

test('a heya opens a peer session, runs the handshake and gets an answer through it', async () => {
  const me = device();
  const relay = fakeRelay();
  const target = 'd_' + 'b'.repeat(22);
  const session = await PeerSession.open({ url: 'wss://relay.example/', device: target }, me.signer, { dial: relay.dial });
  assert.equal(relay.seen.url, 'wss://relay.example/v3/peer');
  assert.equal(relay.seen.hello!.host, target);
  assert.equal(relay.seen.hello!.device, me.signer.device);
  const big = Buffer.alloc(200_000, 1);
  const r = await session.request('POST', '/api/computer/tasks', big);
  assert.equal(r.status, 200);
  assert.equal(r.body.toString(), `POST /api/computer/tasks ${big.length}`);
  const j = await session.request('GET', '/api/computer/status');
  assert.equal(j.body.toString(), 'GET /api/computer/status 0');
  assert.ok(session.hostKey!.equals(rawPublic(relay.hostKey)));
  session.close();
  await assert.rejects(session.request('GET', '/x'), PeerError);
});

test('a pinned key that the relay lists differently, or a wrong host key, ends the session', async () => {
  const me = device();
  const other = generateKeyPairSync('x25519').privateKey;
  const relay = fakeRelay(undefined, undefined, rawPublic(other));
  await assert.rejects(PeerSession.open({ url: 'wss://r', device: 'd_x', hostKey: rawPublic(generateKeyPairSync('x25519').privateKey) }, me.signer, { dial: relay.dial }),
    (e: PeerError) => e.code === 'key-changed');
  // The relay lists a key the other heya does not hold: the handshake does not confirm.
  const lying = fakeRelay(undefined, undefined, rawPublic(other));
  await assert.rejects(PeerSession.open({ url: 'wss://r', device: 'd_x' }, me.signer, { dial: lying.dial }), (e: PeerError) => e.code === 'handshake');
});

test('requests are signed for computers only, checked against the roster, and never replayed', () => {
  const me = device();
  const now = 1_800_000_000_000;
  const body = Buffer.from('{"a":1}');
  const h = new Map(signedHeaders(me.signer, 'POST', '/api/computer/tasks', body, now).map(([k, v]) => [k.toLowerCase(), v]));
  const get = (name: string) => h.get(name);
  const roster = (device: string) => device === me.signer.device ? { key: me.x963, revoked: false } : undefined;
  const nonces = new NonceBook();
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', body, now, roster, nonces), { device: me.signer.device });
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', body, now, roster, nonces), { error: 'replay' });
  const fresh = new NonceBook();
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/other', body, now, roster, fresh), { error: 'signature' });
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', Buffer.from('{}'), now, roster, fresh), { error: 'signature' });
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', body, now + 61_000, roster, fresh), { error: 'clock' });
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', body, now, () => undefined, fresh), { error: 'unknown' });
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', body, now, () => ({ key: me.x963, revoked: true }), fresh), { error: 'revoked' });
  assert.deepEqual(verifyPeer(() => undefined, 'GET', '/', Buffer.alloc(0), now, roster, fresh), { error: 'unsigned' });
  // Another device's key does not verify it.
  assert.deepEqual(verifyPeer(get, 'POST', '/api/computer/tasks', body, now, () => ({ key: device().x963, revoked: false }), fresh), { error: 'signature' });
});
