import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

// Request signing for the heya App: every request carries X-Heya-Timestamp,
// X-Heya-Nonce and X-Heya-Signature (ECDSA P-256 / SHA-256, DER, base64), plus
// X-Heya-Device on everything except POST /api/pair. Nothing here logs, and no
// result or error message carries a key, signature, nonce or body.
export const SIGNATURE_VERSION = 'heya-app-v1';

export type DeviceStatus = 'pending' | 'active' | 'revoked';
export type DeviceRecord = { publicKey: string; status: DeviceStatus };
export type DeviceLookup = (deviceId: string) => DeviceRecord | undefined;
// path is the request target exactly as in the request line, query string included.
export type SignedRequest = { method: string; path: string; headers: IncomingHttpHeaders; body: Buffer; bodySha256?: string };
export type AuthFailure = { ok: false; status: number; error: string; retryAfter?: number };
export type VerifyResult = { ok: true; deviceId: string; status: 'pending' | 'active' } | AuthFailure;
export type PairingResult = { ok: true; fingerprint: string } | AuthFailure;
// The nonces the last run accepted, as it saved them on a clean stop.
export type SavedNonces = { savedAt: number; seen: [scope: string, nonce: string, at: number][] };
export type RequestVerifierOptions = { startedAt: number; now: () => number; windowMs?: number; perKeyNonces?: number; totalNonces?: number;
  restored?: unknown };

// heya's own IDs are 22 characters; cloud devices (heya-relay cloud/types.go) add a d_ prefix.
const DEVICE_ID = /^(?:d_)?[A-Za-z0-9_-]{22}$/;
const TIMESTAMP = /^[1-9][0-9]{0,15}$/;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
// 65 bytes of standard base64: 87 characters and one '='.
const PUBLIC_KEY = /^[A-Za-z0-9+/]{87}=$/;
// A DER ECDSA P-256 signature is 8 to 72 bytes, at most 96 base64 characters.
const SIGNATURE_BYTES = { min: 8, max: 72 };

export function signingString(method: string, pathWithQuery: string, timestamp: string, nonce: string, bodySha256Hex: string): string {
  return `${SIGNATURE_VERSION}\n${method}\n${pathWithQuery}\n${timestamp}\n${nonce}\n${bodySha256Hex}`;
}

// X9.63 uncompressed point: 0x04 || x || y, canonical standard base64, so a
// key has exactly one accepted spelling.
function publicKeyBytes(base64: string): Buffer {
  const bytes = typeof base64 === 'string' && PUBLIC_KEY.test(base64) ? Buffer.from(base64, 'base64') : undefined;
  if (!bytes || bytes.length !== 65 || bytes[0] !== 0x04 || bytes.toString('base64') !== base64) throw new Error('Invalid public key');
  return bytes;
}

export function parsePublicKey(base64: string): KeyObject {
  const bytes = publicKeyBytes(base64);
  try {
    // JWK import rejects points that are not on the curve.
    return createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: bytes.subarray(1, 33).toString('base64url'), y: bytes.subarray(33).toString('base64url') } });
  } catch { throw new Error('Invalid public key'); }
}

// First 10 bytes of SHA-256 over the 65-byte key, uppercase hex in groups of 4.
export function fingerprint(publicKeyBase64: string): string {
  const hex = createHash('sha256').update(publicKeyBytes(publicKeyBase64)).digest('hex').slice(0, 20).toUpperCase();
  return hex.match(/.{4}/g)!.join('-');
}

type Signed = { timestamp: string; time: number; nonce: string; signature: Buffer };

const failure = (status: number, error: string): AuthFailure => ({ ok: false, status, error });
const single = (value: string | string[] | undefined) => typeof value === 'string' ? value : undefined;

// Repeated headers arrive as arrays or comma-joined strings and fail the format checks.
function parseSigned(headers: IncomingHttpHeaders): Signed | undefined {
  const timestamp = single(headers['x-heya-timestamp']), nonce = single(headers['x-heya-nonce']), signature = single(headers['x-heya-signature']);
  if (!timestamp || !TIMESTAMP.test(timestamp) || !nonce || !NONCE.test(nonce)
    || !signature || signature.length > 96 || !BASE64.test(signature)) return undefined;
  const time = Number(timestamp), bytes = Buffer.from(signature, 'base64');
  if (!Number.isSafeInteger(time) || bytes.length < SIGNATURE_BYTES.min || bytes.length > SIGNATURE_BYTES.max
    || bytes.toString('base64') !== signature) return undefined;
  return { timestamp, time, nonce, signature: bytes };
}

function signatureMatches(request: SignedRequest, signed: Signed, key: KeyObject): boolean {
  const digest = request.bodySha256 ?? createHash('sha256').update(request.body).digest('hex');
  const text = signingString(request.method, request.path, signed.timestamp, signed.nonce, digest);
  try { return verify('sha256', Buffer.from(text, 'utf8'), key, signed.signature); } catch { return false; }
}

// Checks run in the contract's order and stop at the first failure: headers,
// time window, startup guard, signature, nonce, device status. Nonces are
// recorded only after the signature verifies, so forged requests cannot fill
// the cache. They are kept per public key (its fingerprint), which is what a
// device ID stands for; X-Heya-Device is not part of the signed string, so
// keying by device ID would let one key registered twice replay across IDs.
export class RequestVerifier {
  private readonly startedAt: number;
  // Whether the last run's nonces came back, which makes the startup guard
  // needless: what it accepted is refused as seen.
  private readonly resumed: boolean;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly perKeyNonces: number;
  private readonly totalNonces: number;
  // Accepted nonces in acceptance order, keyed by `${fingerprint} ${nonce}`.
  private readonly seen = new Map<string, { scope: string; at: number }>();
  private readonly perScope = new Map<string, number>();

  constructor(options: RequestVerifierOptions) {
    this.startedAt = options.startedAt;
    this.now = options.now;
    this.windowMs = options.windowMs ?? 60_000;
    this.perKeyNonces = options.perKeyNonces ?? 512;
    this.totalNonces = options.totalNonces ?? 2048;
    this.resumed = this.restore(options.restored);
  }

  // Nonces still able to pass the window check, for the next run to restore.
  save(): SavedNonces {
    const now = this.now();
    this.prune(now);
    return { savedAt: now, seen: [...this.seen].map(([key, entry]) => [entry.scope, key.slice(entry.scope.length + 1), entry.at]) };
  }

  // Anything off (a clock gone back, a malformed or oversized list) restores
  // nothing, and the startup guard applies as after a crash.
  private restore(saved: unknown): boolean {
    const now = this.now(), value = saved as SavedNonces;
    if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.savedAt) || value.savedAt > now
      || !Array.isArray(value.seen) || value.seen.length > this.totalNonces) return false;
    const entries: { key: string; scope: string; at: number }[] = [];
    let last = -Infinity;
    for (const item of value.seen) {
      if (!Array.isArray(item) || item.length !== 3) return false;
      const [scope, nonce, at] = item;
      if (typeof scope !== 'string' || !/^[A-Za-z0-9+/=_-]{1,128}$/.test(scope) || typeof nonce !== 'string' || !NONCE.test(nonce)
        || !Number.isSafeInteger(at) || at > value.savedAt || at < last) return false;
      last = at;
      entries.push({ key: `${scope} ${nonce}`, scope, at });
    }
    for (const { key, scope, at } of entries) {
      if (this.seen.has(key)) return false;
      this.seen.set(key, { scope, at });
      this.perScope.set(scope, (this.perScope.get(scope) ?? 0) + 1);
    }
    return true;
  }

  verify(request: SignedRequest, lookup: DeviceLookup): VerifyResult {
    const now = this.now();
    this.prune(now);
    const deviceId = single(request.headers['x-heya-device']);
    const signed = parseSigned(request.headers);
    if (!deviceId || !DEVICE_ID.test(deviceId) || !signed) return failure(401, 'unauthorized');
    const early = this.checkTime(signed, now);
    if (early) return early;
    const device = lookup(deviceId);
    if (!device) return failure(401, 'unauthorized');
    let key: KeyObject;
    try { key = parsePublicKey(device.publicKey); } catch { return failure(401, 'unauthorized'); }
    if (!signatureMatches(request, signed, key)) return failure(401, 'unauthorized');
    const used = this.useNonce(fingerprint(device.publicKey), signed.nonce, now);
    if (used) return used;
    // Whether a pending device may use an endpoint is the caller's decision.
    if (device.status === 'pending' || device.status === 'active') return { ok: true, deviceId, status: device.status };
    return failure(403, 'revoked');
  }

  // Header-only checks before a streamed upload touches the disk: the signature
  // itself needs the whole body, so it is verified afterwards by verify().
  precheck(headers: IncomingHttpHeaders, lookup: DeviceLookup): AuthFailure | undefined {
    const deviceId = single(headers['x-heya-device']), signed = parseSigned(headers);
    if (!deviceId || !DEVICE_ID.test(deviceId) || !signed) return failure(401, 'unauthorized');
    const early = this.checkTime(signed, this.now());
    if (early) return early;
    const device = lookup(deviceId);
    if (!device) return failure(401, 'unauthorized');
    if (device.status !== 'active') return failure(403, device.status === 'pending' ? 'pending' : 'revoked');
    return undefined;
  }

  // POST /api/pair: verified with the public key from the request body.
  verifyPairing(request: SignedRequest, publicKeyBase64: string): PairingResult {
    const now = this.now();
    this.prune(now);
    const signed = parseSigned(request.headers);
    if (!signed) return failure(401, 'unauthorized');
    const early = this.checkTime(signed, now);
    if (early) return early;
    let key: KeyObject;
    try { key = parsePublicKey(publicKeyBase64); } catch { return failure(400, 'invalid'); }
    if (!signatureMatches(request, signed, key)) return failure(401, 'unauthorized');
    const print = fingerprint(publicKeyBase64);
    return this.useNonce(print, signed.nonce, now) ?? { ok: true, fingerprint: print };
  }

  // The startup guard has two rules, and a request must pass both. The
  // server's own clock must have reached startedAt + window: nothing at all is
  // accepted in the first window after a start, however fast the client's
  // clock runs. And the timestamp must be strictly later than that: anything
  // accepted before a restart was stamped at most (old now + window) <
  // startedAt + window, so its lost nonce can never be replayed. retryAfter is
  // the longer of the two waits, in whole seconds, for a fresh timestamp from
  // this client.
  // After a clean stop the last run's nonces are back instead, and there is
  // nothing to wait for.
  private checkTime(signed: Signed, now: number): AuthFailure | undefined {
    if (Math.abs(now - signed.time) > this.windowMs) return failure(401, 'unauthorized');
    if (this.resumed) return undefined;
    const opensAt = this.startedAt + this.windowMs;
    const serverWait = now < opensAt ? Math.ceil((opensAt - now) / 1000) : 0;
    const stampWait = signed.time <= opensAt ? Math.floor((opensAt - signed.time) / 1000) + 1 : 0;
    if (serverWait > 0 || stampWait > 0) return { ...failure(503, 'starting'), retryAfter: Math.max(serverWait, stampWait) };
    return undefined;
  }

  private useNonce(scope: string, nonce: string, now: number): AuthFailure | undefined {
    const key = `${scope} ${nonce}`;
    if (this.seen.has(key)) return failure(401, 'unauthorized');
    const count = this.perScope.get(scope) ?? 0;
    if (count >= this.perKeyNonces || this.seen.size >= this.totalNonces) return failure(503, 'busy');
    this.seen.set(key, { scope, at: now });
    this.perScope.set(scope, count + 1);
    return undefined;
  }

  // A nonce accepted at `at` had a timestamp of at most at + window, so it
  // cannot pass the window check after at + 2 × window.
  private prune(now: number) {
    const cutoff = now - 2 * this.windowMs;
    for (const [key, entry] of this.seen) {
      if (entry.at >= cutoff) break;
      this.seen.delete(key);
      const left = (this.perScope.get(entry.scope) ?? 1) - 1;
      if (left > 0) this.perScope.set(entry.scope, left);
      else this.perScope.delete(entry.scope);
    }
  }
}

// Global pairing failures: once maxFailures happened within windowMs,
// allowed() is false until the oldest of them is windowMs old.
export class PairLimiter {
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly maxFailures: number;
  // Only the most recent maxFailures timestamps can decide allowed().
  private readonly failures: number[] = [];

  constructor(options: { now: () => number; windowMs?: number; maxFailures?: number }) {
    this.now = options.now;
    this.windowMs = options.windowMs ?? 60_000;
    this.maxFailures = options.maxFailures ?? 5;
  }

  allowed(): boolean {
    this.prune();
    return this.failures.length < this.maxFailures;
  }

  fail(): void {
    this.prune();
    this.failures.push(this.now());
    if (this.failures.length > this.maxFailures) this.failures.shift();
  }

  private prune() {
    const cutoff = this.now() - this.windowMs;
    while (this.failures.length && this.failures[0]! <= cutoff) this.failures.shift();
  }
}
