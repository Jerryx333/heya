// Heya relay connector (heya-relay docs/protocol.md): the daemon dials out to
// the relay, answers each Heya session with the end-to-end handshake, and
// passes the tunnelled requests to its own App listener on 127.0.0.1. The
// relay only routes; it sees neither keys nor content.
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { atomicWritePrivate } from '../../store/atomic.ts';
import { request as httpRequest, type IncomingMessage, type ClientRequest } from 'node:http';
import { hostname } from 'node:os';
import { rememberSecret } from '../../security/redact.ts';

const LABEL = 'heya-relay-v1', KEY_INFO = 'heya-relay-v1 keys', CONFIRM = 'heya-relay-v1 ok';
const CLIENT_HELLO = 0x01, HOST_HELLO = 0x02, CIPHER = 0x03;
export const FRAME = { reqHead: 0x10, reqData: 0x11, reqEnd: 0x12, cancel: 0x13, resHead: 0x20, resData: 0x21, resEnd: 0x22, resError: 0x23 } as const;
const MAX_CHUNK = 64 * 1024, MAX_BODY = 32 * 1024 * 1024, BORROW_HEAD_MS = 17 * 60_000;
// Stop reading heya's response while this much is queued for the relay.
const HIGH_WATER = 4 * 1024 * 1024;
const HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect']);
const dropHeader = (name: string) => { const n = name.toLowerCase(); return HOP.has(n) || n.startsWith('proxy-') || n.startsWith('cf-') || n.startsWith('x-forwarded-'); };

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
export const x25519Private = (raw: Buffer): KeyObject => createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' });
const x25519Public = (raw: Buffer): KeyObject => createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });
export const rawPublic = (key: KeyObject): Buffer => (createPublicKey(key).export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32);
const rawPrivate = (key: KeyObject): Buffer => (key.export({ format: 'der', type: 'pkcs8' }) as Buffer).subarray(-32);

// The routing name of a host key: SHA-256 of the public key, first 16 bytes, base64url.
export const hostId = (pub: Buffer): string => createHash('sha256').update(pub).digest().subarray(0, 16).toString('base64url');

const nonce = (n: bigint) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; };
const MAX_COUNTER = 0xffff_ffff_ffff_ffffn;

export class E2ESession {
  private sendN: bigint;
  private recvN = 0n;
  private readonly sendKey: Buffer;
  private readonly recvKey: Buffer;
  constructor(sendKey: Buffer, recvKey: Buffer, sendStart: bigint) { this.sendKey = sendKey; this.recvKey = recvKey; this.sendN = sendStart; }

  seal(plain: Buffer): Buffer {
    if (this.sendN === MAX_COUNTER) throw new Error('relay: send counter exhausted');
    const cipher = createCipheriv('aes-256-gcm', this.sendKey, nonce(this.sendN++));
    return Buffer.concat([Buffer.of(CIPHER), cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  }

  // undefined when the frame does not decrypt: the session ends.
  open(payload: Buffer): Buffer | undefined {
    if (payload.length < 17 || payload[0] !== CIPHER || this.recvN === MAX_COUNTER) return undefined;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.recvKey, nonce(this.recvN));
      decipher.setAuthTag(payload.subarray(-16));
      const plain = Buffer.concat([decipher.update(payload.subarray(1, -16)), decipher.final()]);
      this.recvN++;
      return plain;
    } catch { return undefined; }
  }
}

// The host half of the handshake (protocol「第二层」); `ephemeral` only for the test vectors.
export function acceptHost(host: KeyObject, hello: Buffer, ephemeral?: KeyObject): { reply: Buffer; session: E2ESession } | undefined {
  if (hello.length !== 33 || hello[0] !== CLIENT_HELLO) return undefined;
  try {
    const ePub = hello.subarray(1);
    const e = x25519Public(ePub);
    const f = ephemeral ?? generateKeyPairSync('x25519').privateKey;
    const hostPub = rawPublic(host), fPub = rawPublic(f);
    const dh1 = diffieHellman({ privateKey: host, publicKey: e }), dh2 = diffieHellman({ privateKey: f, publicKey: e });
    const th = createHash('sha256').update(LABEL).update(hostPub).update(ePub).update(fPub).digest();
    const okm = Buffer.from(hkdfSync('sha256', Buffer.concat([dh1, dh2]), th, KEY_INFO, 64));
    const c2h = okm.subarray(0, 32), h2c = okm.subarray(32);
    const cipher = createCipheriv('aes-256-gcm', h2c, nonce(0n));
    const confirm = Buffer.concat([cipher.update(CONFIRM), cipher.final(), cipher.getAuthTag()]);
    return { reply: Buffer.concat([Buffer.of(HOST_HELLO), fPub, confirm]), session: new E2ESession(h2c, c2h, 1n) };
  } catch { return undefined; }
}

export const frame = (kind: number, stream: number, body: Buffer = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(5);
  head[0] = kind;
  head.writeUInt32BE(stream, 1);
  return Buffer.concat([head, body]);
};

// $HEYA_HOME/relay.json (0600): who this heya is on the relay. The standby sync
// carries it, so a standby Mac has the same host ID and the phone needs no change.
export type RelayIdentity = { account: string; hostToken: string; clientToken: string; hostKey: string };
export type RelayClientInfo = { url: string; account: string; host: string; key: string; token: string };

export function readRelayIdentity(path: string): RelayIdentity | undefined {
  if (!existsSync(path)) return undefined;
  const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<RelayIdentity>;
  const ok = (s: unknown, n: number) => typeof s === 'string' && Buffer.from(s, 'base64url').length === n;
  if (!ok(value.account, 16) || !ok(value.hostToken, 32) || !ok(value.clientToken, 32) || typeof value.hostKey !== 'string' || Buffer.from(value.hostKey, 'base64').length !== 32)
    throw new Error('relay.json is not in shape');
  for (const secret of [value.hostToken, value.clientToken, value.hostKey]) rememberSecret(secret!);
  return value as RelayIdentity;
}

// Creates the identity once; an existing file is kept.
export function ensureRelayIdentity(path: string): { identity: RelayIdentity; created: boolean } {
  const existing = readRelayIdentity(path);
  if (existing) return { identity: existing, created: false };
  const identity: RelayIdentity = { account: randomBytes(16).toString('base64url'), hostToken: randomBytes(32).toString('base64url'),
    clientToken: randomBytes(32).toString('base64url'), hostKey: rawPrivate(generateKeyPairSync('x25519').privateKey).toString('base64') };
  atomicWritePrivate(path, `${JSON.stringify(identity, null, 2)}\n`);
  for (const secret of [identity.hostToken, identity.clientToken, identity.hostKey]) rememberSecret(secret);
  return { identity, created: true };
}

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

export function relayClientInfo(identity: RelayIdentity, url: string): RelayClientInfo {
  const pub = rawPublic(x25519Private(Buffer.from(identity.hostKey, 'base64')));
  return { url, account: identity.account, host: hostId(pub), key: pub.toString('base64'), token: identity.clientToken };
}

// The account line for the relay's account file: hashes only.
export const relayAccountEntry = (identity: RelayIdentity, note: string) => ({ [identity.account]: {
  hostTokenSha256: sha256Hex(identity.hostToken), clientTokenSha256: sha256Hex(identity.clientToken), note } });

type WS = { readyState: number; bufferedAmount: number; binaryType: string; send(data: string | Uint8Array): void; close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null; onclose: ((ev: unknown) => void) | null; onerror: ((ev: unknown) => void) | null; onmessage: ((ev: { data: unknown }) => void) | null };

// v2 (cloud account, heya-relay docs/design/cloud-account.md §2.2): the
// relay challenges, this heya signs with its own cloud device key, and the
// relay sends the account's device roster (with tombstones) on every change.
export type RosterEntry = { id: string; kind: 'host' | 'client'; name: string; key: string; revoked: boolean };
export type RelayV2 = { device: string; sign: (message: Buffer) => Buffer; onRoster: (devices: RosterEntry[]) => void; onRevoked: () => void };

export type RelayConnectorOptions = {
  url: string; identity: RelayIdentity; port: number; name?: string;
  v2?: RelayV2;
  log?: (line: string) => void;
  // Tests pass a fake; the daemon uses Node's global WebSocket.
  webSocket?: (url: string) => WS;
  // Liveness: a text ping this often; no answer in twice that, reconnect.
  pingMs?: number;
  backoffMs?: { min: number; max: number };
  // Opened but no `ready` by then: drop it and dial again (codex-sol 评审 heya 侧).
  handshakeMs?: number;
  // How long a request waits for heya's listener to come up (send below).
  localWaitMs?: number;
  socketPath?: string;
  // Connected to heya but no response head by then: the request fails (docs/design/relay-service.md).
  // Above the slowest answer heya gives on purpose: /api/ai/once waits up to 180 s for a model.
  headMs?: number;
  // The relay said another host with this key took over (`replaced`).
  onReplaced?: () => void;
};

type Stream = { method: string; path: string; headers: [string, string][]; body: Buffer[]; size: number; req?: ClientRequest; res?: IncomingMessage; done: boolean };
type Session = { e2e?: E2ESession; streams: Map<number, Stream> };

export class RelayConnector {
  private ws: WS | undefined;
  private stopped = false;
  private sessions = new Map<number, Session>();
  private retry: NodeJS.Timeout | undefined;
  private pinger: NodeJS.Timeout | undefined;
  private handshake: NodeJS.Timeout | undefined;
  private lastHeard = 0;
  private backoff: number;
  // No dial before this (performance.now()): a `replaced` or holdOff, kept apart from the backoff cap.
  private notBefore = 0;
  private readonly host: KeyObject;
  private readonly hostIdValue: string;
  private readonly log: (line: string) => void;
  // Exposed for status and tests.
  state: 'connecting' | 'ready' | 'down' = 'down';

  private readonly options: RelayConnectorOptions;

  constructor(options: RelayConnectorOptions) {
    this.options = options;
    this.host = x25519Private(Buffer.from(options.identity.hostKey, 'base64'));
    this.hostIdValue = hostId(rawPublic(this.host));
    this.log = options.log ?? (() => {});
    this.backoff = options.backoffMs?.min ?? 1000;
  }

  start(): void { this.connect(); }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.pinger);
    clearTimeout(this.handshake);
    this.dropSessions();
    try { this.ws?.close(1000, 'stop'); } catch {}
    this.ws = undefined;
    this.state = 'down';
  }

  private connect(): void {
    if (this.stopped) return;
    this.state = 'connecting';
    let ws: WS;
    try {
      const url = `${this.options.url.replace(/\/$/, '')}${this.options.v2 ? '/v2/host' : '/v1/host'}`;
      ws = this.options.webSocket ? this.options.webSocket(url) : new WebSocket(url) as unknown as WS;
    } catch { this.later(); return; }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    clearTimeout(this.handshake);
    this.handshake = setTimeout(() => {
      if (this.ws !== ws || this.state === 'ready') return;
      this.log('relay: no handshake, reconnecting');
      try { ws.close(4000, 'handshake'); } catch {}
      this.forceClose();
    }, this.options.handshakeMs ?? 20_000);
    this.handshake.unref();
    ws.onopen = () => {
      this.lastHeard = Date.now();
      if (this.options.v2) return; // waits for the relay's challenge
      ws.send(JSON.stringify({ t: 'hello', v: 1, account: this.options.identity.account, token: this.options.identity.hostToken,
        host: this.hostIdValue, name: (this.options.name ?? hostname().replace(/\.local$/, '')).slice(0, 40) }));
    };
    ws.onmessage = event => {
      if (this.ws !== ws) return;
      this.lastHeard = Date.now();
      if (typeof event.data === 'string') this.control(event.data);
      else this.binary(Buffer.from(event.data as ArrayBuffer));
    };
    ws.onerror = () => {};
    ws.onclose = event => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      clearInterval(this.pinger);
      clearTimeout(this.handshake);
      this.dropSessions();
      if (this.state === 'ready') this.log('relay: disconnected');
      this.state = 'down';
      const v2 = this.options.v2;
      if (v2 && typeof event === 'object' && event !== null && 'code' in event && event.code === 4003
        && 'reason' in event && event.reason === 'revoked') {
        this.revoke(v2);
        return;
      }
      this.later();
    };
  }

  private later(extra = 0): void {
    if (this.stopped) return;
    const max = this.options.backoffMs?.max ?? 30_000;
    const wait = Math.min(this.backoff, max) + extra;
    this.backoff = Math.min(this.backoff * 2, max);
    // A hold is a floor the jitter and the cap cannot cut (replaced waited only 24–36 s before).
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), Math.max(wait * (0.8 + Math.random() * 0.4), this.notBefore - performance.now()));
    this.retry.unref();
  }

  /** No dial for ms: the link (if up) closes now and the next dial waits until then. Every node of a
   *  cloud account holds together when one is replaced, so two Macs do not each keep a node. */
  holdOff(ms: number): void {
    if (this.stopped) return;
    this.notBefore = Math.max(this.notBefore, performance.now() + ms);
    if (this.ws) { try { this.ws.close(1000, 'hold'); } catch {} this.forceClose(); }
    else if (this.retry) this.later();
  }

  private control(text: string): void {
    let message: { t?: string; sid?: number; code?: string; n?: string; node?: string; devices?: unknown };
    try { message = JSON.parse(text); } catch { return; }
    const v2 = this.options.v2;
    if (v2 && message.t === 'challenge' && typeof message.n === 'string' && typeof message.node === 'string') {
      const sig = v2.sign(Buffer.from(`heya-relay-v2\n${message.node}\n${message.n}\nhost`, 'utf8'));
      this.sendText({ t: 'hello', v: 2, device: v2.device, sig: sig.toString('base64') });
    } else if (v2 && message.t === 'devices' && Array.isArray(message.devices)) {
      const list = message.devices.filter((d): d is RosterEntry => !!d && typeof d === 'object' && typeof d.id === 'string'
        && (d.kind === 'host' || d.kind === 'client') && typeof d.name === 'string' && typeof d.key === 'string' && typeof d.revoked === 'boolean');
      try { v2.onRoster(list); } catch { this.log('relay: roster not applied'); }
    } else if (message.t === 'ready') {
      this.state = 'ready';
      clearTimeout(this.handshake);
      this.backoff = this.options.backoffMs?.min ?? 1000;
      this.log(`relay: connected as ${this.hostIdValue.slice(0, 6)}`);
      const every = this.options.pingMs ?? 30_000;
      clearInterval(this.pinger);
      this.pinger = setInterval(() => {
        if (Date.now() - this.lastHeard > every * 2) { this.log('relay: no answer, reconnecting'); try { this.ws?.close(4000, 'timeout'); } catch {} this.forceClose(); return; }
        this.sendText({ t: 'ping' });
      }, every);
      this.pinger.unref();
    } else if (message.t === 'open' && Number.isInteger(message.sid)) this.sessions.set(message.sid!, { streams: new Map() });
    else if (message.t === 'close' && Number.isInteger(message.sid)) this.endSession(message.sid!, false);
    else if (message.t === 'error') {
      this.log(`relay: refused (${String(message.code).slice(0, 20)})`);
      // Another heya with this key took over (standby): do not fight it.
      if (message.code === 'replaced') { this.notBefore = Math.max(this.notBefore, performance.now() + 60_000); this.options.onReplaced?.(); }
      // This Mac was kicked from the account: stop dialling until it joins again.
      if (message.code === 'revoked' && v2) this.revoke(v2);
    }
  }

  private revoke(v2: RelayV2): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.retry);
    v2.onRevoked();
  }

  // A socket that never fires close after close(): treat it as closed now.
  private forceClose(): void {
    const ws = this.ws;
    if (!ws) return;
    ws.onclose?.({});
  }

  private sendText(value: unknown): void {
    try { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(value)); } catch {}
  }

  private sendFrame(sid: number, session: Session, plain: Buffer): void {
    if (!session.e2e || this.sessions.get(sid) !== session || this.ws?.readyState !== 1) return;
    const sealed = session.e2e.seal(plain);
    const out = Buffer.alloc(4 + sealed.length);
    out.writeUInt32BE(sid, 0);
    sealed.copy(out, 4);
    this.ws.send(out);
  }

  private binary(data: Buffer): void {
    if (data.length < 4) return;
    const sid = data.readUInt32BE(0), payload = data.subarray(4);
    const session = this.sessions.get(sid);
    if (!session) return;
    if (!session.e2e) {
      const accepted = acceptHost(this.host, payload);
      if (!accepted) { this.endSession(sid, true); return; }
      session.e2e = accepted.session;
      const out = Buffer.alloc(4 + accepted.reply.length);
      out.writeUInt32BE(sid, 0);
      accepted.reply.copy(out, 4);
      this.ws?.send(out);
      return;
    }
    const plain = session.e2e.open(payload);
    if (!plain || plain.length < 5) { this.endSession(sid, true); return; }
    this.tunnel(sid, session, plain[0]!, plain.readUInt32BE(1), plain.subarray(5));
  }

  private tunnel(sid: number, session: Session, kind: number, id: number, body: Buffer): void {
    const stream = session.streams.get(id);
    const fail = (error: string) => {
      const s = session.streams.get(id);
      if (s) { s.done = true; s.req?.destroy(); session.streams.delete(id); }
      this.sendFrame(sid, session, frame(FRAME.resError, id, Buffer.from(JSON.stringify({ error }))));
    };
    if (kind === FRAME.reqHead) {
      if (stream || id === 0) return;
      let head: { method?: unknown; path?: unknown; headers?: unknown };
      try { head = JSON.parse(body.toString('utf8')); } catch { fail('invalid'); return; }
      const headers = Array.isArray(head.headers) ? head.headers : [];
      if (typeof head.method !== 'string' || !/^[A-Z]{3,7}$/.test(head.method) || typeof head.path !== 'string' || !head.path.startsWith('/')
        || /[\s\p{Cc}]/u.test(head.path) || !headers.every(h => Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string')) { fail('invalid'); return; }
      session.streams.set(id, { method: head.method, path: head.path, headers: headers as [string, string][], body: [], size: 0, done: false });
    } else if (kind === FRAME.reqData) {
      if (!stream || stream.req) return;
      stream.size += body.length;
      if (stream.size > MAX_BODY) { fail('invalid'); return; }
      stream.body.push(Buffer.from(body));
    } else if (kind === FRAME.reqEnd) {
      if (stream && !stream.req) this.forward(sid, session, id, stream);
    } else if (kind === FRAME.cancel) {
      if (stream) { stream.done = true; stream.req?.destroy(); session.streams.delete(id); }
    }
  }

  private forward(sid: number, session: Session, id: number, stream: Stream): void {
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of stream.headers) {
      if (dropHeader(name) || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n\0]/.test(value)) continue;
      const key = name.toLowerCase();
      const prior = headers[key];
      headers[key] = prior === undefined ? value : Array.isArray(prior) ? [...prior, value] : [prior, value];
    }
    // heya then treats the request as one from outside, like one through Cloudflare.
    headers['x-forwarded-for'] = 'heya-relay';
    const body = Buffer.concat(stream.body);
    stream.body = [];
    if (body.length || !['GET', 'HEAD', 'DELETE'].includes(stream.method)) headers['content-length'] = String(body.length);
    const began = performance.now();
    const head = setTimeout(() => {
      if (stream.done || stream.res || this.sessions.get(sid) !== session) return;
      stream.done = true;
      stream.req?.destroy();
      session.streams.delete(id);
      this.sendFrame(sid, session, frame(FRAME.resError, id, Buffer.from('{"error":"upstream"}')));
    // A borrow (computers/borrow.ts) waits for the owner's card and then runs its tool.
    }, this.options.headMs ?? (stream.path.startsWith('/api/computer/borrow') ? BORROW_HEAD_MS : 200_000));
    head.unref();
    this.send(sid, session, id, stream, headers, body, began);
  }

  // A connect failure means heya cannot have consumed this request or its nonce.
  // A refused TCP connection retries both paths within the original arrival budget.
  private send(sid: number, session: Session, id: number, stream: Stream, headers: Record<string, string | string[]>, body: Buffer, began: number, trySocket = true): void {
    const socketPath = trySocket ? this.options.socketPath : undefined;
    const req = httpRequest({ ...(socketPath ? { socketPath } : { host: '127.0.0.1', port: this.options.port }), method: stream.method, path: stream.path, headers });
    stream.req = req;
    let connected = false;
    req.on('socket', socket => {
      connected = !socket.connecting;
      if (!connected) socket.once('connect', () => { connected = true; });
    });
    req.on('error', (error: NodeJS.ErrnoException) => {
      // A late error from an earlier attempt must not send the request again.
      if (stream.done || stream.req !== req) return;
      // Not connected: the socket never took the request, whatever the code (ENOENT, EACCES, ENOTSOCK…).
      if (socketPath && !connected && !stream.res) {
        if (this.sessions.get(sid) === session) this.send(sid, session, id, stream, headers, body, began, false);
        return;
      }
      if (!socketPath && !connected && !stream.res && error.code === 'ECONNREFUSED' && performance.now() - began < (this.options.localWaitMs ?? 15_000)) {
        const again = setTimeout(() => { if (!stream.done && this.sessions.get(sid) === session) this.send(sid, session, id, stream, headers, body, began); }, 100);
        again.unref();
        return;
      }
      if (stream.res) { stream.done = true; session.streams.delete(id); this.sendFrame(sid, session, frame(FRAME.resEnd, id)); return; }
      stream.done = true;
      session.streams.delete(id);
      this.sendFrame(sid, session, frame(FRAME.resError, id, Buffer.from('{"error":"upstream"}')));
    });
    req.on('response', res => {
      stream.res = res;
      const out: [string, string][] = [];
      for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i]!;
        if (!dropHeader(name) || name.toLowerCase() === 'content-length') out.push([name, res.rawHeaders[i + 1]!]);
      }
      this.sendFrame(sid, session, frame(FRAME.resHead, id, Buffer.from(JSON.stringify({ status: res.statusCode ?? 502, headers: out }))));
      res.on('data', (chunk: Buffer) => {
        if (stream.done) return;
        for (let off = 0; off < chunk.length; off += MAX_CHUNK) this.sendFrame(sid, session, frame(FRAME.resData, id, chunk.subarray(off, off + MAX_CHUNK)));
        if ((this.ws?.bufferedAmount ?? 0) > HIGH_WATER) {
          res.pause();
          const resume = setInterval(() => {
            if (stream.done || !this.ws || this.ws.bufferedAmount < HIGH_WATER / 2) { clearInterval(resume); res.resume(); }
          }, 50);
        }
      });
      res.on('end', () => {
        if (stream.done) return;
        stream.done = true;
        session.streams.delete(id);
        this.sendFrame(sid, session, frame(FRAME.resEnd, id));
      });
      res.on('error', () => {});
      // heya went away mid-answer (a restart cuts /api/events): end the tunnelled stream too, or the
      // phone waits on it for ever and never opens the events again (codex-sol). An event stream
      // ends as one closed by the server does (Heya opens it again, no warning); any other body cut
      // short is an error (upstream), not a whole answer.
      const events = /^text\/event-stream/i.test(String(res.headers['content-type'] ?? ''));
      res.on('close', () => {
        if (stream.done) return;
        stream.done = true;
        session.streams.delete(id);
        this.sendFrame(sid, session, res.complete || events ? frame(FRAME.resEnd, id) : frame(FRAME.resError, id, Buffer.from('{"error":"upstream"}')));
      });
    });
    req.end(body);
  }

  private endSession(sid: number, tell: boolean): void {
    const session = this.sessions.get(sid);
    if (!session) return;
    this.sessions.delete(sid);
    for (const stream of session.streams.values()) { stream.done = true; stream.req?.destroy(); }
    if (tell) this.sendText({ t: 'close', sid });
  }

  private dropSessions(): void {
    for (const sid of [...this.sessions.keys()]) this.endSession(sid, false);
  }
}
