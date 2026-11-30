import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { fingerprint, PairLimiter, parsePublicKey, RequestVerifier, SIGNATURE_VERSION, signingString, type DeviceRecord, type SignedRequest } from '../src/channels/app/auth.ts';

const STARTED = 1_792_690_000_000;
// Well past the startup guard.
const OPEN = STARTED + 300_000;
// The P-256 generator point (private key 1); its fingerprint was computed
// independently with shasum and Python's hashlib.
const FIXED_KEY = 'BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU=';
const FIXED_FINGERPRINT = '698B-EA63-DC44-A344-663F';
const UNAUTHORIZED = { ok: false, status: 401, error: 'unauthorized' };
const BUSY = { ok: false, status: 503, error: 'busy' };

type Key = { privateKey: KeyObject; publicKey: string; secrets: string[] };
function newKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
  const secrets = [privateKey.export({ format: 'jwk' }).d!, privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')];
  return { privateKey, publicKey: raw.toString('base64'), secrets };
}
const newNonce = () => randomBytes(16).toString('base64url');
const newDeviceId = () => randomBytes(16).toString('base64url');

type Draft = { method?: string; path?: string; body?: string; timestamp?: number; nonce?: string; device?: string };
function signRequest(key: Key, draft: Draft = {}): SignedRequest {
  const method = draft.method ?? 'GET', path = draft.path ?? '/api/me', body = Buffer.from(draft.body ?? '');
  const timestamp = String(draft.timestamp ?? OPEN), nonce = draft.nonce ?? newNonce();
  const digest = createHash('sha256').update(body).digest('hex');
  const signature = sign('sha256', Buffer.from(signingString(method, path, timestamp, nonce, digest)), key.privateKey).toString('base64');
  const headers: IncomingHttpHeaders = { 'x-heya-timestamp': timestamp, 'x-heya-nonce': nonce, 'x-heya-signature': signature };
  if (draft.device !== undefined) headers['x-heya-device'] = draft.device;
  return { method, path, headers, body };
}

function setup(limits: { perKeyNonces?: number; totalNonces?: number } = {}) {
  const clock = { now: OPEN };
  const verifier = new RequestVerifier({ startedAt: STARTED, now: () => clock.now, ...limits });
  const devices = new Map<string, DeviceRecord>();
  const lookup = (id: string) => devices.get(id);
  const add = (status: DeviceRecord['status'] = 'active') => {
    const key = newKey(), id = newDeviceId();
    devices.set(id, { publicKey: key.publicKey, status });
    return { key, id };
  };
  return { clock, verifier, lookup, add };
}

test('app auth: signing string matches the contract', () => {
  assert.equal(SIGNATURE_VERSION, 'heya-app-v1');
  const empty = createHash('sha256').update('').digest('hex');
  assert.equal(signingString('GET', '/api/history?before=120&limit=50', '1792690000000', 'n0nce_value-12345', empty),
    `heya-app-v1\nGET\n/api/history?before=120&limit=50\n1792690000000\nn0nce_value-12345\n${empty}`);
});

test('app auth: fixed key fingerprint and strict public key parsing', () => {
  assert.equal(fingerprint(FIXED_KEY), FIXED_FINGERPRINT);
  const parsed = parsePublicKey(FIXED_KEY);
  assert.equal(parsed.asymmetricKeyType, 'ec');
  assert.equal(parsed.asymmetricKeyDetails?.namedCurve, 'prime256v1');
  const fresh = newKey();
  assert.match(fingerprint(fresh.publicKey), /^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/);
  const raw = Buffer.from(FIXED_KEY, 'base64');
  const malformed = [
    '', 'AAAA', FIXED_KEY.slice(0, -1), ` ${FIXED_KEY}`, `${FIXED_KEY}\n`,
    FIXED_KEY.slice(0, -2) + 'V=', // same bytes, non-canonical padding bits
    FIXED_KEY.replace(/\+/g, '-').replace(/\//g, '_'), // base64url
    raw.subarray(0, 64).toString('base64'),
    Buffer.concat([raw, Buffer.from([0])]).toString('base64'),
    Buffer.concat([Buffer.from([2 + (raw[64] & 1)]), raw.subarray(1, 33)]).toString('base64'), // compressed
    Buffer.concat([Buffer.from([3]), raw.subarray(1)]).toString('base64'),
  ];
  const rejects = (parse: (value: string) => unknown, value: string) => assert.throws(() => parse(value), (error: Error) => {
    assert.equal(error.message, 'Invalid public key');
    assert.equal(error.cause, undefined);
    return true;
  }, value);
  for (const value of malformed) {
    rejects(parsePublicKey, value);
    rejects(fingerprint, value);
  }
  // A point off the curve has the right format, so it has a fingerprint, but
  // it is not a key.
  const offCurve = Buffer.from(raw);
  offCurve[64] ^= 1;
  rejects(parsePublicKey, offCurve.toString('base64'));
  assert.match(fingerprint(offCurve.toString('base64')), /^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/);
});

test('app auth: a correctly signed request passes', () => {
  const { verifier, lookup, add } = setup();
  const { key, id } = add();
  assert.deepEqual(verifier.verify(signRequest(key, { device: id, method: 'POST', path: '/api/messages', body: '{"clientId":"c","text":"hi"}' }), lookup),
    { ok: true, deviceId: id, status: 'active' });
  assert.deepEqual(verifier.verify(signRequest(key, { device: id, path: '/api/history?before=120&limit=50' }), lookup),
    { ok: true, deviceId: id, status: 'active' });
});

test('app auth: changing method, path, query, body, timestamp or nonce fails', () => {
  const { verifier, lookup, add } = setup();
  const { key, id } = add();
  const draft: Draft = { device: id, method: 'POST', path: '/api/history?before=120&limit=50', body: '{"a":1}' };
  const tampering: [string, (request: SignedRequest) => void][] = [
    ['method', request => { request.method = 'PUT'; }],
    ['path', request => { request.path = '/api/histories?before=120&limit=50'; }],
    ['query value', request => { request.path = '/api/history?before=121&limit=50'; }],
    ['query order', request => { request.path = '/api/history?limit=50&before=120'; }],
    ['query dropped', request => { request.path = '/api/history'; }],
    ['body', request => { request.body = Buffer.from('{"a":2}'); }],
    ['empty body', request => { request.body = Buffer.alloc(0); }],
    ['timestamp', request => { request.headers['x-heya-timestamp'] = String(OPEN + 1); }],
    ['nonce', request => { request.headers['x-heya-nonce'] = newNonce(); }],
  ];
  for (const [name, change] of tampering) {
    const request = signRequest(key, draft);
    change(request);
    assert.deepEqual(verifier.verify(request, lookup), UNAUTHORIZED, name);
  }
  // Signed by a different key, or presented under another device's ID.
  assert.deepEqual(verifier.verify(signRequest(newKey(), { ...draft }), lookup), UNAUTHORIZED);
  const other = add();
  assert.deepEqual(verifier.verify(signRequest(key, { ...draft, device: other.id }), lookup), UNAUTHORIZED);
  assert.equal(verifier.verify(signRequest(key, draft), lookup).ok, true);
});

test('app auth: timestamps more than 60 seconds off are rejected', () => {
  const { verifier, lookup, add } = setup();
  const { key, id } = add();
  for (const skew of [-60_001, 60_001, -3_600_000, 86_400_000]) {
    assert.deepEqual(verifier.verify(signRequest(key, { device: id, timestamp: OPEN + skew }), lookup), UNAUTHORIZED, String(skew));
  }
  for (const skew of [-60_000, 0, 60_000]) {
    assert.equal(verifier.verify(signRequest(key, { device: id, timestamp: OPEN + skew }), lookup).ok, true, String(skew));
  }
});

test('app auth: within 60 seconds of startup requests get 503 starting and Retry-After', () => {
  const { clock, verifier, lookup, add } = setup();
  const { key, id } = add();
  const at = (now: number, timestamp = now) => { clock.now = now; return verifier.verify(signRequest(key, { device: id, timestamp }), lookup); };
  assert.deepEqual(at(STARTED + 10_500), { ok: false, status: 503, error: 'starting', retryAfter: 50 });
  assert.deepEqual(at(STARTED), { ok: false, status: 503, error: 'starting', retryAfter: 61 });
  assert.deepEqual(at(STARTED + 59_999), { ok: false, status: 503, error: 'starting', retryAfter: 1 });
  // Must be strictly later than startedAt + 60 s.
  assert.deepEqual(at(STARTED + 60_000), { ok: false, status: 503, error: 'starting', retryAfter: 1 });
  assert.equal(at(STARTED + 60_001).ok, true);
  // A client clock 30 s behind waits for its own clock to pass the guard.
  assert.deepEqual(at(STARTED + 70_000, STARTED + 40_000), { ok: false, status: 503, error: 'starting', retryAfter: 21 });
  // A client clock 60 s ahead still waits for the server's first minute to pass.
  assert.deepEqual(at(STARTED + 1_000, STARTED + 61_000), { ok: false, status: 503, error: 'starting', retryAfter: 59 });
  assert.deepEqual(at(STARTED + 59_999, STARTED + 61_000), { ok: false, status: 503, error: 'starting', retryAfter: 1 });
  assert.equal(at(STARTED + 60_000, STARTED + 61_000).ok, true);
  // Both rules failing: the longer wait.
  assert.deepEqual(at(STARTED + 30_000, STARTED + 10_000), { ok: false, status: 503, error: 'starting', retryAfter: 51 });
  assert.deepEqual(at(STARTED + 20_500, STARTED + 59_800), { ok: false, status: 503, error: 'starting', retryAfter: 40 });
  // The guard comes before the device lookup and the signature check.
  clock.now = STARTED + 1_000;
  assert.deepEqual(verifier.verify(signRequest(newKey(), { device: newDeviceId(), timestamp: clock.now }), lookup), { ok: false, status: 503, error: 'starting', retryAfter: 60 });
  // A request signed before the restart can never be accepted after it.
  const old = signRequest(key, { device: id, timestamp: STARTED - 1_000 });
  for (const now of [STARTED, STARTED + 30_000, STARTED + 59_000]) {
    clock.now = now;
    assert.deepEqual(verifier.verify(old, lookup), { ok: false, status: 503, error: 'starting', retryAfter: 62 });
  }
  for (const now of [STARTED + 59_001, STARTED + 61_000, STARTED + 600_000]) {
    clock.now = now;
    assert.deepEqual(verifier.verify(old, lookup), UNAUTHORIZED);
  }
});

test('app auth: a replayed nonce is rejected', () => {
  const { verifier, lookup, add } = setup();
  const { key, id } = add();
  const request = signRequest(key, { device: id, method: 'POST', path: '/api/messages', body: '{"x":1}' });
  assert.equal(verifier.verify(request, lookup).ok, true);
  assert.deepEqual(verifier.verify(request, lookup), UNAUTHORIZED);
  // Re-signed with the same nonce over a different request.
  const nonce = request.headers['x-heya-nonce'] as string;
  assert.deepEqual(verifier.verify(signRequest(key, { device: id, nonce, path: '/api/me' }), lookup), UNAUTHORIZED);
});

test('app auth: requests that fail verification never take nonce slots', () => {
  const { verifier, lookup, add } = setup({ perKeyNonces: 3, totalNonces: 3 });
  const { key, id } = add();
  const stranger = newKey();
  for (let i = 0; i < 50; i++) assert.deepEqual(verifier.verify(signRequest(stranger, { device: id }), lookup), UNAUTHORIZED);
  for (let i = 0; i < 50; i++) assert.deepEqual(verifier.verify(signRequest(key, { device: newDeviceId() }), lookup), UNAUTHORIZED);
  for (let i = 0; i < 50; i++) assert.deepEqual(verifier.verify(signRequest(key, { device: id, timestamp: OPEN - 61_000 }), lookup), UNAUTHORIZED);
  // A forger who guesses the nonce the device will use next does not burn it.
  const nonce = newNonce();
  assert.deepEqual(verifier.verify(signRequest(stranger, { device: id, nonce }), lookup), UNAUTHORIZED);
  assert.equal(verifier.verify(signRequest(key, { device: id, nonce }), lookup).ok, true);
  assert.equal(verifier.verify(signRequest(key, { device: id }), lookup).ok, true);
  assert.equal(verifier.verify(signRequest(key, { device: id }), lookup).ok, true);
  assert.deepEqual(verifier.verify(signRequest(key, { device: id }), lookup), BUSY);
});

test('app auth: per-key and global nonce limits answer 503 busy until entries expire', () => {
  const { clock, verifier, lookup, add } = setup({ perKeyNonces: 2, totalNonces: 3 });
  const a = add(), b = add(), c = add();
  const check = (device: { key: Key; id: string }) => verifier.verify(signRequest(device.key, { device: device.id, timestamp: clock.now }), lookup);
  assert.equal(check(a).ok, true);
  assert.equal(check(a).ok, true);
  assert.deepEqual(check(a), BUSY);
  assert.equal(check(b).ok, true);
  assert.deepEqual(check(c), BUSY);
  // Pairing requests count toward the same global limit.
  assert.deepEqual(verifier.verifyPairing(signRequest(c.key, { method: 'POST', path: '/api/pair', timestamp: clock.now }), c.key.publicKey), BUSY);
  // Accepted nonces are kept until they are more than 2 × window old.
  clock.now = OPEN + 120_000;
  assert.deepEqual(check(c), BUSY);
  clock.now = OPEN + 120_001;
  assert.equal(check(c).ok, true);
  assert.equal(check(a).ok, true);
  assert.equal(check(a).ok, true);
  assert.deepEqual(check(a), BUSY);
});

test('app auth: unknown device 401, revoked 403, pending passes with its status', () => {
  const { verifier, lookup, add } = setup();
  const known = add('active'), pending = add('pending'), revoked = add('revoked');
  assert.deepEqual(verifier.verify(signRequest(known.key, { device: newDeviceId() }), lookup), UNAUTHORIZED);
  assert.deepEqual(verifier.verify(signRequest(pending.key, { device: pending.id }), lookup), { ok: true, deviceId: pending.id, status: 'pending' });
  assert.deepEqual(verifier.verify(signRequest(revoked.key, { device: revoked.id }), lookup), { ok: false, status: 403, error: 'revoked' });
  // Status is checked only after the signature.
  assert.deepEqual(verifier.verify(signRequest(newKey(), { device: revoked.id }), lookup), UNAUTHORIZED);
  // A stored key that cannot be parsed fails closed.
  const broken = (id: string) => (id === known.id ? { publicKey: 'not-a-key', status: 'active' as const } : undefined);
  assert.deepEqual(verifier.verify(signRequest(known.key, { device: known.id }), broken), UNAUTHORIZED);
});

test('app auth: missing or malformed headers are 401', () => {
  const { verifier, lookup, add } = setup();
  const { key, id } = add();
  const variants: [string, (headers: IncomingHttpHeaders) => void][] = [
    ['no device', headers => { delete headers['x-heya-device']; }],
    ['short device', headers => { headers['x-heya-device'] = id.slice(1); }],
    ['long device', headers => { headers['x-heya-device'] = `${id}A`; }],
    ['device charset', headers => { headers['x-heya-device'] = `${id.slice(1)}.`; }],
    ['no timestamp', headers => { delete headers['x-heya-timestamp']; }],
    ['timestamp letters', headers => { headers['x-heya-timestamp'] = `${OPEN}a`; }],
    ['timestamp leading zero', headers => { headers['x-heya-timestamp'] = `0${OPEN}`; }],
    ['timestamp decimal', headers => { headers['x-heya-timestamp'] = `${OPEN}.0`; }],
    ['timestamp seconds', headers => { headers['x-heya-timestamp'] = String(Math.floor(OPEN / 1000)); }],
    ['timestamp too long', headers => { headers['x-heya-timestamp'] = '9'.repeat(17); }],
    ['no nonce', headers => { delete headers['x-heya-nonce']; }],
    ['short nonce', headers => { headers['x-heya-nonce'] = 'a'.repeat(15); }],
    ['long nonce', headers => { headers['x-heya-nonce'] = 'a'.repeat(65); }],
    ['nonce charset', headers => { headers['x-heya-nonce'] = `${'a'.repeat(20)}+/`; }],
    ['repeated nonce header', headers => { headers['x-heya-nonce'] = `${headers['x-heya-nonce']}, ${headers['x-heya-nonce']}`; }],
    ['nonce array', headers => { headers['x-heya-nonce'] = [headers['x-heya-nonce'] as string]; }],
    ['no signature', headers => { delete headers['x-heya-signature']; }],
    ['empty signature', headers => { headers['x-heya-signature'] = ''; }],
    ['signature not base64', headers => { headers['x-heya-signature'] = '*'.repeat(96); }],
    ['signature base64url charset', headers => { headers['x-heya-signature'] = 'A-B_'.repeat(24); }],
    ['signature extra padding', headers => { headers['x-heya-signature'] = `${headers['x-heya-signature']}=`; }],
    ['signature too long', headers => { headers['x-heya-signature'] = 'A'.repeat(200); }],
    ['signature too short', headers => { headers['x-heya-signature'] = 'MAYCAQE='; }],
    ['wrong signature', headers => { headers['x-heya-signature'] = 'MAYCAQECAQE='; }],
  ];
  for (const [name, change] of variants) {
    const request = signRequest(key, { device: id });
    change(request.headers);
    assert.deepEqual(verifier.verify(request, lookup), UNAUTHORIZED, name);
  }
  assert.equal(verifier.verify(signRequest(key, { device: id }), lookup).ok, true);
});

test('app auth: verifyPairing uses the key from the body and counts nonces per fingerprint', () => {
  const { clock, verifier } = setup({ perKeyNonces: 2 });
  const key = newKey();
  const pair = (signer: Key, publicKey = signer.publicKey, draft: Draft = {}) => {
    const body = JSON.stringify({ code: 'pairing-code', name: 'iPhone', publicKey });
    return verifier.verifyPairing(signRequest(signer, { method: 'POST', path: '/api/pair', body, timestamp: clock.now, ...draft }), publicKey);
  };
  const request = signRequest(key, { method: 'POST', path: '/api/pair', body: '{}' });
  assert.deepEqual(verifier.verifyPairing(request, key.publicKey), { ok: true, fingerprint: fingerprint(key.publicKey) });
  assert.deepEqual(verifier.verifyPairing(request, key.publicKey), UNAUTHORIZED);
  // Signed by another key than the one being registered.
  assert.deepEqual(pair(newKey(), key.publicKey), UNAUTHORIZED);
  assert.deepEqual(pair(key, 'not-a-key'), { ok: false, status: 400, error: 'invalid' });
  assert.equal(pair(key, key.publicKey, { path: '/api/me' }).ok, true);
  assert.deepEqual(pair(key), BUSY);
  // Another key has its own count.
  const second = newKey();
  assert.deepEqual(pair(second), { ok: true, fingerprint: fingerprint(second.publicKey) });
  const unsigned = signRequest(second, { method: 'POST', path: '/api/pair' });
  delete unsigned.headers['x-heya-signature'];
  assert.deepEqual(verifier.verifyPairing(unsigned, second.publicKey), UNAUTHORIZED);
  assert.deepEqual(pair(second, second.publicKey, { timestamp: clock.now - 60_001 }), UNAUTHORIZED);
  clock.now = STARTED + 30_000;
  assert.deepEqual(pair(second), { ok: false, status: 503, error: 'starting', retryAfter: 31 });
});

test('app auth: PairLimiter blocks after five failures in a minute and recovers', () => {
  const clock = { now: 0 };
  const limiter = new PairLimiter({ now: () => clock.now });
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.allowed(), true, String(i));
    limiter.fail();
    clock.now += 1_000;
  }
  // Failures at 0, 1, 2, 3 and 4 seconds.
  assert.equal(limiter.allowed(), false);
  clock.now = 59_999;
  assert.equal(limiter.allowed(), false);
  clock.now = 60_000;
  assert.equal(limiter.allowed(), true);
  limiter.fail();
  assert.equal(limiter.allowed(), false);
  clock.now = 64_000;
  assert.equal(limiter.allowed(), true);
  // Many failures do not stretch the block beyond a minute after the last five.
  for (let i = 0; i < 100; i++) limiter.fail();
  clock.now = 124_000;
  assert.equal(limiter.allowed(), true);
});

test('app auth: results and errors never carry keys, signatures, nonces or bodies', () => {
  const { clock, verifier, lookup, add } = setup({ perKeyNonces: 1 });
  const { key, id } = add();
  const body = '{"text":"body-secret-7d1c"}';
  const results: unknown[] = [];
  const seen: string[] = [...key.secrets, 'body-secret-7d1c'];
  const run = (draft: Draft, change?: (request: SignedRequest) => void) => {
    const request = signRequest(key, { device: id, method: 'POST', path: '/api/messages', body, ...draft });
    change?.(request);
    seen.push(request.headers['x-heya-nonce'] as string, request.headers['x-heya-signature'] as string);
    results.push(verifier.verify(request, lookup), verifier.verifyPairing(request, key.publicKey));
  };
  run({});
  run({}, request => { request.body = Buffer.from('{"text":"other"}'); });
  run({ timestamp: OPEN + 61_000 });
  run({}, request => { request.headers['x-heya-nonce'] = 'short'; });
  clock.now = STARTED + 1_000;
  run({ timestamp: clock.now });
  assert.equal(results.length, 10);
  const text = JSON.stringify(results);
  for (const secret of seen) assert.equal(text.includes(secret), false);
  // Key parsing errors carry a fixed message, never the input.
  for (const value of [key.publicKey.slice(1), ...key.secrets]) {
    assert.throws(() => parsePublicKey(value), (error: Error) => error.message === 'Invalid public key' && !error.message.includes(value.slice(0, 16)));
  }
});

test('app auth: after a clean stop the saved nonces come back, no startup wait, and nothing accepted before replays', () => {
  const { clock, verifier, lookup, add } = setup();
  const { key, id } = add();
  const before = signRequest(key, { device: id, timestamp: clock.now });
  assert.equal(verifier.verify(before, lookup).ok, true);
  const saved = JSON.parse(JSON.stringify(verifier.save()));
  assert.ok(!JSON.stringify(saved).includes(key.publicKey));
  // Restarted two seconds later: no 503 starting, and the old request is refused.
  clock.now += 2_000;
  const restart = clock.now;
  const next = new RequestVerifier({ startedAt: restart, now: () => clock.now, restored: saved });
  assert.deepEqual(next.verify(before, lookup), UNAUTHORIZED);
  assert.equal(next.verify(signRequest(key, { device: id, timestamp: clock.now }), lookup).ok, true);
  // Anything off restores nothing: the guard applies as after a crash.
  const nonce = saved.seen[0][1];
  for (const bad of [undefined, 'x', { ...saved, savedAt: clock.now + 1 }, { ...saved, seen: [[saved.seen[0][0], nonce, saved.savedAt + 1]] },
    { ...saved, seen: [[saved.seen[0][0], 'short', saved.savedAt]] }, { ...saved, seen: Array(2049).fill(saved.seen[0]) },
    { ...saved, seen: [saved.seen[0], saved.seen[0]] }]) {
    const fresh = new RequestVerifier({ startedAt: restart, now: () => clock.now, restored: bad });
    assert.equal((fresh.verify(signRequest(key, { device: id, timestamp: clock.now }), lookup) as { error?: string }).error, 'starting');
  }
});
