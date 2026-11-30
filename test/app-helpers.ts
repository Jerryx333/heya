// Test client for the heya App HTTP interface (docs/app-api.md): device keys,
// signed requests and an SSE reader. Every nonce and signature it makes is kept
// in `issued`, so tests can check none of them shows up in logs or responses.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { signingString } from '../src/channels/app/auth.ts';

// A P-256 key as the App makes one; `secrets` are encodings of its private half.
export type DeviceKey = { privateKey: KeyObject; publicKey: string; secrets: string[] };
export function deviceKey(): DeviceKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
  return { privateKey, publicKey: raw.toString('base64'),
    secrets: [privateKey.export({ format: 'jwk' }).d!, privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')] };
}

export const issued: string[] = [];
export type SignOptions = { device?: string; timestamp: number; nonce?: string; body?: string | Buffer };
// The X-Heya-* headers for one request, signed as the contract says.
export function signedHeaders(key: DeviceKey, method: string, path: string, options: SignOptions): Record<string, string> {
  const body = Buffer.from(options.body ?? '');
  const nonce = options.nonce ?? randomBytes(16).toString('base64url'), timestamp = String(options.timestamp);
  const digest = createHash('sha256').update(body).digest('hex');
  const signature = sign('sha256', Buffer.from(signingString(method, path, timestamp, nonce, digest)), key.privateKey).toString('base64');
  issued.push(nonce, signature);
  return { 'x-heya-timestamp': timestamp, 'x-heya-nonce': nonce, 'x-heya-signature': signature, ...(options.device === undefined ? {} : { 'x-heya-device': options.device }) };
}

export type Reply = { status: number; headers: IncomingHttpHeaders; text: string; json: unknown };
export function call(port: number | string, method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ ...(typeof port === 'number' ? { host: '127.0.0.1', port } : { socketPath: port }), method, path, agent: false,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        let json: unknown;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode!, headers: res.headers, text, json });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

type CallArgs = [method: string, path: string, headers?: Record<string, string>, body?: string | Buffer];
export const callLocalSocket = (socket: string, ...args: CallArgs) => call(socket, ...args);
export const callHeaderlessTcp = (port: number, ...args: CallArgs) => call(port, ...args);

export type Frame = { id?: number; event?: string; data?: unknown; comment?: string };
export type Stream = {
  status: number; headers: IncomingHttpHeaders; readonly text: string; readonly closed: boolean; done: Promise<void>;
  // Complete frames received so far; `events()` only those with an event ID.
  frames(): Frame[]; events(): Record<string, unknown>[]; close(): void;
  // Stop reading (what the server sends then backs up behind the socket), and go on.
  pause(): void; resume(): void;
};
// paused: reads nothing until resume(). slowMs: after each piece it reads,
// waits this long before reading on.
export type StreamOptions = { paused?: boolean; slowMs?: number };
export function parseFrames(text: string): Frame[] {
  return text.split('\n\n').slice(0, -1).map(block => {
    const frame: Frame = {};
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) frame.comment = line.slice(1).trim();
      else if (line.startsWith('id: ')) frame.id = Number(line.slice(4));
      else if (line.startsWith('event: ')) frame.event = line.slice(7);
      else if (line.startsWith('data: ')) frame.data = JSON.parse(line.slice(6));
    }
    return frame;
  });
}
// GET with the given headers; resolves once the response starts.
export function stream(port: number | string, path: string, headers: Record<string, string>, options: StreamOptions = {}): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ ...(typeof port === 'number' ? { host: '127.0.0.1', port } : { socketPath: port }), method: 'GET', path, headers, agent: false }, res => {
      let text = '', closed = false, held = options.paused === true;
      const done = new Promise<void>(end => res.once('close', () => { closed = true; end(); }));
      res.setEncoding('utf8');
      res.on('data', chunk => {
        text += chunk;
        if (options.slowMs === undefined || held) return;
        res.pause();
        setTimeout(() => { if (!held) res.resume(); }, options.slowMs);
      });
      if (held) res.pause();
      res.on('error', () => {});
      resolve({ status: res.statusCode!, headers: res.headers, get text() { return text; }, get closed() { return closed; }, done,
        frames: () => parseFrames(text),
        events: () => parseFrames(text).filter(frame => frame.id !== undefined).map(frame => frame.data as Record<string, unknown>),
        close: () => { res.destroy(); },
        pause: () => { held = true; res.pause(); },
        resume: () => { held = false; res.resume(); } });
    });
    req.on('error', reject);
    req.end();
  });
}

export async function until(check: () => unknown, what = 'condition', timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
