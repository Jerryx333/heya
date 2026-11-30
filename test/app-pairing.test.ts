import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { createPairInvite, PAIRING_TTL_MS } from '../src/app/pairing.ts';
import { mainOrigin } from '../src/channels/app/origin.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { deviceKey } from './app-helpers.ts';
import { redact } from '../src/security/redact.ts';

// The Mac App's pairing with heya on the same machine (`heya app pair --local`). Inviting another device from a paired
// one went with the phone's pairing: phones sign in to the Heya account.

function fixture(t: import('node:test').TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-pairing-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return store;
}

test('a pairing code keeps only its hash, is redacted, expires and is claimed once', t => {
  const store = fixture(t), now = Date.now();
  const invite = createPairInvite(store, { url: 'http://127.0.0.1:8790' }, now);
  const value = JSON.parse(Buffer.from(invite.pairing.slice(9), 'base64url').toString());
  assert.deepEqual(Object.keys(value).sort(), ['code', 'exp', 'url'], 'no entry token, no relay: only this machine');
  assert.equal(Buffer.from(value.code, 'base64url').length, 24);
  assert.equal(value.exp, now + PAIRING_TTL_MS);
  for (const secret of [value.code, invite.pairing]) assert.ok(!redact(secret).includes(secret));
  assert.ok(!JSON.stringify(store.appPairing(invite.id)).includes(value.code));
  const key = deviceKey();
  const claim = (id: string) => store.claimAppPairing(appCodeHash(value.code), { id, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now + 1);
  assert.ok(claim('mac-1'));
  assert.equal(claim('mac-2'), undefined, 'used once');
});

test('local-only accepts exact loopbacks and rejects any proxy header, even empty', () => {
  for (const remoteAddress of ['127.0.0.1', '::1']) {
    assert.equal(mainOrigin(remoteAddress, {}), 'local');
    for (const header of ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for']) {
      assert.equal(mainOrigin(remoteAddress, {[header]: ''}), 'proxy');
    }
  }
  for (const remoteAddress of [undefined, '192.168.1.2', '::ffff:127.0.0.1']) assert.equal(mainOrigin(remoteAddress, {}), 'proxy');
});
