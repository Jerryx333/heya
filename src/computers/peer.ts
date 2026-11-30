// This heya opening a session to another of the account's heyas through the relay's
// /v3/peer (heya-relay docs/protocol.md「电脑对电脑」). The relay layers are the
// client half of what channels/app/relay.ts does as a host: challenge and signed hello,
// the NK-style handshake against the other heya's X25519 key, then HTTP frames.
// Every request is also signed by this heya's cloud device key with its own prefix
// (`heya-computer-v1`), so a computer's signature never passes as a Heya device's.
import { createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, verify, type KeyObject } from 'node:crypto';
import { FRAME, frame, rawPublic } from '../channels/app/relay.ts';

const LABEL = 'heya-relay-v1', KEY_INFO = 'heya-relay-v1 keys', CONFIRM = 'heya-relay-v1 ok';
const CLIENT_HELLO = 0x01, HOST_HELLO = 0x02, CIPHER = 0x03;
const MAX_CHUNK = 64 * 1024;
export const MAX_RESPONSE = 32 * 1024 * 1024;
export const SIGN_PREFIX = 'heya-computer-v1';
export const CLOCK_SKEW_MS = 60_000;

const nonce = (n: bigint) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; };
const sha256Hex = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const challengeMessage = (node: string, challenge: string) => Buffer.from(`heya-relay-v2\n${node}\n${challenge}\npeer`);

// --- request signatures -----------------------------------------------------------

export type Signer = { device: string; sign: (message: Buffer) => Buffer };
export const signingString = (method: string, path: string, timestamp: string, nonceText: string, body: Buffer) =>
  [SIGN_PREFIX, method.toUpperCase(), path, timestamp, nonceText, sha256Hex(body)].join('\n');

export function signedHeaders(signer: Signer, method: string, path: string, body: Buffer, now: number): [string, string][] {
  const timestamp = String(now), nonceText = randomBytes(18).toString('base64url');
  const signature = signer.sign(Buffer.from(signingString(method, path, timestamp, nonceText, body))).toString('base64');
  return [['X-Heya-Computer', signer.device], ['X-Heya-Timestamp', timestamp], ['X-Heya-Nonce', nonceText], ['X-Heya-Signature', signature]];
}

// The 65-byte X9.63 public key (standard base64, as the roster carries it) as a KeyObject.
function p256Public(x963: string): KeyObject | undefined {
  const raw = Buffer.from(x963, 'base64');
  if (raw.length !== 65 || raw[0] !== 4) return undefined;
  try { return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' }); }
  catch { return undefined; }
}

export type PeerKey = { key: string; revoked: boolean };
// Nonces seen within the window, per device; the caller keeps one for the daemon's life.
export class NonceBook {
  private readonly seen = new Map<string, number>();
  private readonly limit: number;
  constructor(limit = 4096) { this.limit = limit; }
  use(device: string, value: string, now: number): boolean {
    for (const [k, at] of this.seen) if (now - at > 2 * CLOCK_SKEW_MS) this.seen.delete(k); else break;
    const key = `${device}\n${value}`;
    if (this.seen.has(key) || this.seen.size >= this.limit) return false;
    this.seen.set(key, now);
    return true;
  }
}

// Who is calling, or why not. `lookup` answers from the account roster: host devices only.
export function verifyPeer(headers: (name: string) => string | undefined, method: string, path: string, body: Buffer, now: number,
  lookup: (device: string) => PeerKey | undefined, nonces: NonceBook): { device: string } | { error: 'unsigned' | 'clock' | 'unknown' | 'revoked' | 'signature' | 'replay' } {
  const device = headers('x-heya-computer'), timestamp = headers('x-heya-timestamp'), nonceText = headers('x-heya-nonce'), signature = headers('x-heya-signature');
  if (!device || !timestamp || !nonceText || !signature || !/^\d{1,16}$/.test(timestamp) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonceText)) return { error: 'unsigned' };
  if (Math.abs(now - Number(timestamp)) > CLOCK_SKEW_MS) return { error: 'clock' };
  const entry = lookup(device);
  if (!entry) return { error: 'unknown' };
  if (entry.revoked) return { error: 'revoked' };
  const key = p256Public(entry.key);
  let ok = false;
  try { ok = !!key && verify('sha256', Buffer.from(signingString(method, path, timestamp, nonceText, body)), key, Buffer.from(signature, 'base64')); } catch { ok = false; }
  if (!ok) return { error: 'signature' };
  if (!nonces.use(device, nonceText, now)) return { error: 'replay' };
  return { device };
}

// --- the session ----------------------------------------------------------------

// What the session needs of a WebSocket; Node's global one fits.
export type Socket = {
  binaryType: string; readyState: number;
  send(data: string | Uint8Array): void; close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null; onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null; onmessage: ((ev: { data: unknown }) => void) | null;
};
export type PeerTarget = { url: string; device: string; hostKey?: Buffer };
export type PeerResponse = { status: number; headers: [string, string][]; body: Buffer };
export class PeerError extends Error {
  readonly code: string;
  constructor(code: string) { super(`computer: ${code}`); this.code = code; }
}

type Pending = { status?: number; headers?: [string, string][]; chunks: Buffer[]; size: number; resolve: (r: PeerResponse) => void; reject: (e: Error) => void };

export class PeerSession {
  private sendKey!: Buffer; private recvKey!: Buffer;
  private sendN = 0n; private recvN = 1n;
  private nextStream = 1;
  private readonly pending = new Map<number, Pending>();
  private closedWith?: PeerError;
  // The other heya's X25519 key: given, or as the relay listed it (pinned by the caller).
  hostKey?: Buffer;
  private readonly ws: Socket;
  private readonly signer: Signer;
  private readonly now: () => number;
  private constructor(ws: Socket, signer: Signer, now: () => number) { this.ws = ws; this.signer = signer; this.now = now; }

  // Dial `${url}/v3/peer`, say hello as this host for `target.device`, run the handshake.
  static open(target: PeerTarget, signer: Signer, options: { dial?: (url: string) => Socket; now?: () => number; timeoutMs?: number } = {}): Promise<PeerSession> {
    const ws = (options.dial ?? (url => new WebSocket(url) as unknown as Socket))(`${target.url.replace(/\/$/, '')}/v3/peer`);
    ws.binaryType = 'arraybuffer';
    const session = new PeerSession(ws, signer, options.now ?? Date.now);
    return new Promise((resolve, reject) => {
      let step: 'challenge' | 'ready' | 'handshake' = 'challenge';
      let e: KeyObject | undefined, ePub: Buffer | undefined;
      const timer = setTimeout(() => fail('timeout'), options.timeoutMs ?? 15_000);
      timer.unref?.();
      let settled = false;
      // Once: closing the socket fires onclose, which must not report again.
      const fail = (code: string) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        ws.onclose = ws.onerror = ws.onmessage = null;
        try { ws.close(); } catch { /* already */ }
        reject(new PeerError(code));
      };
      ws.onerror = () => fail('unreachable');
      ws.onclose = () => { if (!settled) fail('closed'); else session.end('closed'); };
      ws.onmessage = ev => {
        const data = ev.data;
        if (typeof data === 'string') {
          let m: { t?: string; n?: string; node?: string; code?: string; hosts?: { id: string; hostKey?: string }[] };
          try { m = JSON.parse(data); } catch { return fail('invalid'); }
          if (step === 'challenge' && m.t === 'challenge' && m.n && m.node) {
            step = 'ready';
            ws.send(JSON.stringify({ t: 'hello', v: 2, device: signer.device, host: target.device,
              sig: signer.sign(challengeMessage(m.node, m.n)).toString('base64') }));
          } else if (step === 'ready' && m.t === 'ready') {
            const listed = m.hosts?.find(h => h.id === target.device)?.hostKey;
            session.hostKey = target.hostKey ?? (listed ? Buffer.from(listed, 'base64') : undefined);
            if (!session.hostKey || session.hostKey.length !== 32) return fail('no-key');
            if (target.hostKey && listed && !Buffer.from(listed, 'base64').equals(target.hostKey)) return fail('key-changed');
            step = 'handshake';
            e = generateKeyPairSync('x25519').privateKey; ePub = rawPublic(e);
            ws.send(Buffer.concat([Buffer.of(CLIENT_HELLO), ePub]));
          } else if (m.t === 'error') fail(m.code ?? 'refused');
          return;
        }
        const payload = Buffer.from(data as ArrayBuffer);
        if (step === 'handshake' && !session.sendKey) {
          if (!session.finish(e!, ePub!, payload)) return fail('handshake');
          settled = true; clearTimeout(timer);
          ws.onerror = () => session.end('closed');
          ws.onmessage = ev2 => session.receive(Buffer.from(ev2.data as ArrayBuffer));
          resolve(session);
          return;
        }
      };
    });
  }

  private finish(e: KeyObject, ePub: Buffer, reply: Buffer): boolean {
    if (reply.length !== 1 + 32 + 16 + CONFIRM.length || reply[0] !== HOST_HELLO) return false;
    try {
      const fPub = reply.subarray(1, 33);
      const spki = (raw: Buffer) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
      const dh1 = diffieHellman({ privateKey: e, publicKey: spki(this.hostKey!) }), dh2 = diffieHellman({ privateKey: e, publicKey: spki(fPub) });
      const th = createHash('sha256').update(LABEL).update(this.hostKey!).update(ePub).update(fPub).digest();
      const okm = Buffer.from(hkdfSync('sha256', Buffer.concat([dh1, dh2]), th, KEY_INFO, 64));
      const c2h = okm.subarray(0, 32), h2c = okm.subarray(32);
      const sealed = reply.subarray(33);
      const decipher = createDecipheriv('aes-256-gcm', h2c, nonce(0n));
      decipher.setAuthTag(sealed.subarray(-16));
      const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
      if (plain.toString() !== CONFIRM) return false;
      this.sendKey = c2h; this.recvKey = h2c;
      return true;
    } catch { return false; }
  }

  private seal(plain: Buffer): Buffer {
    const cipher = createCipheriv('aes-256-gcm', this.sendKey, nonce(this.sendN++));
    return Buffer.concat([Buffer.of(CIPHER), cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  }

  private receive(payload: Buffer): void {
    if (payload.length < 17 || payload[0] !== CIPHER) return this.end('cipher');
    let plain: Buffer;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.recvKey, nonce(this.recvN));
      decipher.setAuthTag(payload.subarray(-16));
      plain = Buffer.concat([decipher.update(payload.subarray(1, -16)), decipher.final()]);
      this.recvN++;
    } catch { return this.end('cipher'); }
    if (plain.length < 5) return;
    const kind = plain[0]!, stream = plain.readUInt32BE(1), body = plain.subarray(5);
    const p = this.pending.get(stream);
    if (!p) return;
    if (kind === FRAME.resHead) {
      try { const head = JSON.parse(body.toString()) as { status: number; headers?: [string, string][] }; p.status = head.status; p.headers = head.headers ?? []; }
      catch { this.pending.delete(stream); p.reject(new PeerError('invalid')); }
    } else if (kind === FRAME.resData) {
      p.size += body.length;
      if (p.size > MAX_RESPONSE) { this.pending.delete(stream); this.sendFrame(frame(FRAME.cancel, stream)); p.reject(new PeerError('too-large')); return; }
      p.chunks.push(Buffer.from(body));
    } else if (kind === FRAME.resEnd) {
      this.pending.delete(stream);
      if (p.status === undefined) p.reject(new PeerError('invalid'));
      else p.resolve({ status: p.status, headers: p.headers ?? [], body: Buffer.concat(p.chunks) });
    } else if (kind === FRAME.resError) {
      this.pending.delete(stream);
      let code = 'upstream';
      try { code = (JSON.parse(body.toString()) as { error?: string }).error ?? code; } catch { /* keep upstream */ }
      p.reject(new PeerError(code));
    }
  }

  private sendFrame(plain: Buffer): void {
    if (this.closedWith) throw this.closedWith;
    this.ws.send(this.seal(plain));
  }

  // One signed request; the body is JSON or raw bytes.
  request(method: string, path: string, body?: Buffer | object, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PeerResponse> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const stream = this.nextStream++;
    const headers: [string, string][] = [...signedHeaders(this.signer, method, path, bytes, this.now()),
      ...(body !== undefined && !Buffer.isBuffer(body) ? [['Content-Type', 'application/json'] as [string, string]] : [])];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(stream); try { this.sendFrame(frame(FRAME.cancel, stream)); } catch { /* closed */ } reject(new PeerError('timeout')); }, options.timeoutMs ?? 30_000);
      timer.unref?.();
      const done = <T>(f: (v: T) => void) => (v: T) => { clearTimeout(timer); f(v); };
      this.pending.set(stream, { chunks: [], size: 0, resolve: done(resolve), reject: done(reject) });
      options.signal?.addEventListener('abort', () => { const p = this.pending.get(stream); if (!p) return; this.pending.delete(stream); try { this.sendFrame(frame(FRAME.cancel, stream)); } catch { /* closed */ } p.reject(new PeerError('aborted')); }, { once: true });
      try {
        this.sendFrame(frame(FRAME.reqHead, stream, Buffer.from(JSON.stringify({ method, path, headers }))));
        for (let i = 0; i < bytes.length; i += MAX_CHUNK) this.sendFrame(frame(FRAME.reqData, stream, bytes.subarray(i, i + MAX_CHUNK)));
        this.sendFrame(frame(FRAME.reqEnd, stream));
      } catch (error) { this.pending.delete(stream); clearTimeout(timer); reject(error as Error); }
    });
  }

  get closed(): boolean { return !!this.closedWith; }
  close(): void { this.end('closed'); }

  end(code: string): void {
    if (this.closedWith) return;
    this.closedWith = new PeerError(code);
    try { this.ws.close(); } catch { /* already */ }
    for (const p of this.pending.values()) p.reject(this.closedWith);
    this.pending.clear();
  }
}
