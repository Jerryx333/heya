import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, diffieHellman, generateKeyPairSync, hkdfSync, createPublicKey } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer as createSocketServer } from 'node:net';
import { request as httpRequest, createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptHost, ensureRelayIdentity, FRAME, frame, hostId, rawPublic, readRelayIdentity, relayAccountEntry, relayClientInfo, RelayConnector, x25519Private } from '../src/channels/app/relay.ts';
import { createAppServer } from '../src/channels/app/http.ts';
import { relaySocketPath } from '../src/channels/app/origin.ts';
import { until } from './app-helpers.ts';

// heya-relay docs/testvectors.json, copied so the test stays offline.
const V = {
  hostPrivate: '101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f',
  hostPublic: 'd89e3bad79437dbed9f843418304f460ff05c7fe81fe4a9577a804cb9367ff66',
  hostId: 'GutExPD1wgwE4-X9a6juTQ',
  hostEphemeralPrivate: '707172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f',
  clientHello: '0179a631eede1bf9c98f12032cdeadd0e7a079398fc786b88cc846ec89af85a51a',
  hostHello: '0223b7bb8c91ae008711fb12846780bcdf1e065f821bdfec49f57e7c7dcd4c482382bbb60efa05aba908e58faaa99a2eaabefb34e8e38cb8f9d70e8a6b3a06a99b',
  c2hPlain: '10000000017b226d6574686f64223a22474554222c2270617468223a222f6170692f6d65222c2268656164657273223a5b5d7d',
  c2hCipher: '034dfc07f112cb157ef46e09844005a1083a57d23a1cdd2114d4688bc0e4eedbba0090993b37d50c52bd6f1a60e8c311fac2a0e3098956f5f20515c5e2ca3885104345cb',
  h2cPlain: '20000000017b22737461747573223a3230302c2268656164657273223a5b5b22436f6e74656e742d54797065222c226170706c69636174696f6e2f6a736f6e225d5d7d',
  h2cCipher: '037cb58cea53aa142e0d1a71bcd1dd28eb9af29e7ede339f9b612fad3f1c3a44549f9081e005e9409e526a2d570d19be87b12a10e870d50a464686b4b385a28d0be547a634c2cafe3311aafacb70c9c5e61183c8',
};
const hex = (s: string) => Buffer.from(s, 'hex');

test('the handshake and frames match the heya-relay test vectors', () => {
  const host = x25519Private(hex(V.hostPrivate));
  assert.equal(rawPublic(host).toString('hex'), V.hostPublic);
  assert.equal(hostId(rawPublic(host)), V.hostId);
  const accepted = acceptHost(host, hex(V.clientHello), x25519Private(hex(V.hostEphemeralPrivate)))!;
  assert.equal(accepted.reply.toString('hex'), V.hostHello);
  assert.equal(accepted.session.open(hex(V.c2hCipher))?.toString('hex'), V.c2hPlain);
  assert.equal(accepted.session.seal(hex(V.h2cPlain)).toString('hex'), V.h2cCipher);
  // A replayed frame does not open: the counter moved on.
  assert.equal(accepted.session.open(hex(V.c2hCipher)), undefined);
  assert.equal(acceptHost(host, Buffer.alloc(33)), undefined);
});

test('relay.json is made once, private, and the account line holds only hashes', (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-relay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'relay.json');
  const first = ensureRelayIdentity(path);
  assert.equal(first.created, true);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const again = ensureRelayIdentity(path);
  assert.equal(again.created, false);
  assert.deepEqual(again.identity, first.identity);
  assert.deepEqual(readRelayIdentity(path), first.identity);
  const line = JSON.stringify(relayAccountEntry(first.identity, 'mac-a'));
  for (const secret of [first.identity.hostToken, first.identity.clientToken, first.identity.hostKey]) assert.ok(!line.includes(secret));
  const info = relayClientInfo(first.identity, 'wss://relay.example');
  assert.equal(info.token, first.identity.clientToken);
  assert.equal(info.host, hostId(Buffer.from(info.key, 'base64')));
  assert.ok(!JSON.stringify(info).includes(first.identity.hostKey));
});

// The client half, written out here from the protocol so the test checks heya
// against the document rather than against itself.
function clientHandshake(hostPub: Buffer) {
  const e = generateKeyPairSync('x25519');
  const ePub = rawPublic(e.privateKey);
  return {
    hello: Buffer.concat([Buffer.of(1), ePub]),
    finish(reply: Buffer) {
      assert.equal(reply[0], 2);
      const fPub = reply.subarray(1, 33);
      const pub = (raw: Buffer) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' });
      const dh1 = diffieHellman({ privateKey: e.privateKey, publicKey: pub(hostPub) }), dh2 = diffieHellman({ privateKey: e.privateKey, publicKey: pub(fPub) });
      const th = createHash('sha256').update('heya-relay-v1').update(hostPub).update(ePub).update(fPub).digest();
      const okm = Buffer.from(hkdfSync('sha256', Buffer.concat([dh1, dh2]), th, 'heya-relay-v1 keys', 64));
      const c2h = okm.subarray(0, 32), h2c = okm.subarray(32);
      let sendN = 0n, recvN = 0n;
      const nonce = (n: bigint) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; };
      const open = (payload: Buffer) => {
        const d = createDecipheriv('aes-256-gcm', h2c, nonce(recvN++));
        d.setAuthTag(payload.subarray(-16));
        return Buffer.concat([d.update(payload.subarray(1, -16)), d.final()]);
      };
      assert.equal(open(reply.subarray(32)).toString(), 'heya-relay-v1 ok');
      return {
        seal(plain: Buffer) { const c = createCipheriv('aes-256-gcm', c2h, nonce(sendN++)); return Buffer.concat([Buffer.of(3), c.update(plain), c.final(), c.getAuthTag()]); },
        open,
      };
    },
  };
}

class FakeSocket {
  readyState = 0; bufferedAmount = 0; binaryType = 'blob';
  sent: (string | Buffer)[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null; onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; }
  send(data: string | Uint8Array) { this.sent.push(typeof data === 'string' ? data : Buffer.from(data)); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; queueMicrotask(() => this.onclose?.({})); }
  open() { this.readyState = 1; this.onopen?.({}); }
  text(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  binary(sid: number, payload: Buffer) {
    const b = Buffer.alloc(4 + payload.length); b.writeUInt32BE(sid, 0); payload.copy(b, 4);
    this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
  }
  framesFor(sid: number) { return this.sent.filter((s): s is Buffer => Buffer.isBuffer(s) && s.readUInt32BE(0) === sid).map(b => b.subarray(4)); }
}

test('the connector answers a session and tunnels requests to the local App port', async (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-relay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { identity } = ensureRelayIdentity(join(dir, 'relay.json'));
  const seen: IncomingMessage[] = [];
  let tick: ((line: string) => void) | undefined;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seen.push(req);
    if (req.url === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(': hello\n\n');
      tick = line => res.write(`data: ${line}\n\n`);
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized', len: Buffer.concat(chunks).length }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as { port: number }).port;
  const sockets: FakeSocket[] = [];
  const logs: string[] = [];
  const connector = new RelayConnector({ url: 'wss://relay.example', identity, port, socketPath: relaySocketPath(dir), name: 'test-mac', log: line => logs.push(line),
    webSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; }, backoffMs: { min: 10, max: 20 } });
  t.after(() => connector.stop());
  connector.start();
  const ws = sockets[0]!;
  assert.equal(ws.url, 'wss://relay.example/v1/host');
  ws.open();
  const hello = JSON.parse(ws.sent[0] as string);
  const info = relayClientInfo(identity, 'wss://relay.example');
  assert.deepEqual(hello, { t: 'hello', v: 1, account: identity.account, token: identity.hostToken, host: info.host, name: 'test-mac' });
  ws.text({ t: 'ready' });
  assert.equal(connector.state, 'ready');

  ws.text({ t: 'open', sid: 7 });
  const client = clientHandshake(Buffer.from(info.key, 'base64'));
  ws.binary(7, client.hello);
  const session = client.finish(ws.framesFor(7)[0]!);
  const body = Buffer.alloc(150_000, 'x');
  const head = { method: 'POST', path: '/api/messages?x=1', headers: [['X-Heya-Device', 'dev1'], ['Host', 'heya.example'], ['CF-Access-Client-Secret', 'SECRET-cf'], ['X-Forwarded-For', '1.2.3.4'], ['Content-Length', '3']] };
  ws.binary(7, session.seal(frame(FRAME.reqHead, 1, Buffer.from(JSON.stringify(head)))));
  for (let off = 0; off < body.length; off += 65536) ws.binary(7, session.seal(frame(FRAME.reqData, 1, body.subarray(off, off + 65536))));
  ws.binary(7, session.seal(frame(FRAME.reqEnd, 1)));
  let got: Buffer[] = [];
  // Each frame opens once: the counter moves on.
  const replies = () => ws.framesFor(7).slice(1 + got.length).map(p => session.open(p));
  await until(() => { got = got.concat(replies()); return got.some(f => f[0] === FRAME.resEnd); }, 'response end');
  const resHead = JSON.parse(got[0]!.subarray(5).toString());
  assert.equal(got[0]![0], FRAME.resHead);
  assert.equal(resHead.status, 401);
  assert.ok(resHead.headers.some(([k, v]: string[]) => k.toLowerCase() === 'content-type' && v === 'application/json'));
  assert.ok(!resHead.headers.some(([k]: string[]) => /^(connection|transfer-encoding|keep-alive)$/i.test(k)));
  assert.deepEqual(JSON.parse(got[1]!.subarray(5).toString()), { error: 'unauthorized', len: body.length });
  const req = seen[0]!;
  assert.equal(req.url, '/api/messages?x=1');
  assert.equal(req.headers['x-heya-device'], 'dev1');
  assert.equal(req.headers['x-forwarded-for'], 'heya-relay');
  assert.equal(req.headers['cf-access-client-secret'], undefined);
  assert.equal(req.headers.host, `127.0.0.1:${port}`);

  // An event stream flows frame by frame; cancelling it ends the local request.
  ws.binary(7, session.seal(frame(FRAME.reqHead, 3, Buffer.from(JSON.stringify({ method: 'GET', path: '/api/events', headers: [] })))));
  ws.binary(7, session.seal(frame(FRAME.reqEnd, 3)));
  await until(() => tick, 'stream open');
  tick!('one');
  await until(() => { got = got.concat(replies()); return got.some(f => f[0] === FRAME.resData && f.subarray(5).toString().includes('data: one')); }, 'stream data');
  const closed = new Promise(resolve => seen.at(-1)!.on('close', resolve));
  ws.binary(7, session.seal(frame(FRAME.cancel, 3)));
  await closed;

  // A frame that does not decrypt ends the session and tells the relay.
  ws.binary(7, Buffer.concat([Buffer.of(3), Buffer.alloc(40)]));
  assert.deepEqual(JSON.parse(ws.sent.at(-1) as string), { t: 'close', sid: 7 });

  // A dropped link reconnects; logs never carry the tokens.
  ws.close();
  await until(() => sockets.length === 2, 'reconnect');
  for (const line of logs) for (const secret of [identity.hostToken, identity.clientToken, identity.hostKey]) assert.ok(!line.includes(secret));
});

test('connector uses the relay listener, and a disconnect after connect cannot switch to TCP', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const home = mkdtempSync('/tmp/heya-relay-origin-'), relaySocket = relaySocketPath(home)!;
  const seen: { via: string; forwarded: unknown }[] = [];
  const app = createAppServer({ port: 0, relaySocket, handler: async (req, res) => {
    seen.push({ via: req.via, forwarded: req.headers['x-forwarded-for'] });
    if (req.via === 'local') res.json(200, {});
    else res.error(403, 'local-only');
  } });
  const port = await app.listen();
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true }); });
  const { identity } = ensureRelayIdentity(join(home, 'relay.json'));
  const ws = new FakeSocket('wss://relay.example/v1/host');
  const connector = new RelayConnector({ url: 'wss://relay.example', identity, port, socketPath: relaySocket, log: () => {}, webSocket: () => ws });
  t.after(() => connector.stop());
  connector.start();
  ws.open();
  ws.text({ t: 'ready' });
  ws.text({ t: 'open', sid: 7 });
  const info = relayClientInfo(identity, 'wss://relay.example');
  const client = clientHandshake(Buffer.from(info.key, 'base64'));
  ws.binary(7, client.hello);
  const session = client.finish(ws.framesFor(7)[0]!);
  let seenFrames = 1;
  const forward = async (id: number) => {
    const head = { method: 'GET', path: '/api/review', headers: [] };
    ws.binary(7, session.seal(frame(FRAME.reqHead, id, Buffer.from(JSON.stringify(head)))));
    ws.binary(7, session.seal(frame(FRAME.reqEnd, id)));
    const response: Buffer[] = [];
    await until(() => {
      const packets = ws.framesFor(7).slice(seenFrames);
      seenFrames += packets.length;
      response.push(...packets.map(packet => session.open(packet)));
      return response.some(packet => packet[0] === FRAME.resEnd || packet[0] === FRAME.resError);
    }, 'connector returned end or error');
    return response;
  };
  const response = await forward(1);
  assert.equal(JSON.parse(response[0]!.subarray(5).toString()).status, 403);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { via: 'relay', forwarded: 'heya-relay' });
  // Emulate a forwarder omitting XFF; the exact same protected handler still refuses.
  const directStatus = await new Promise<number>((resolve, reject) => {
    const req = httpRequest({ socketPath: relaySocket, path: '/api/review', agent: false }, res => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(directStatus, 403);
  assert.deepEqual(seen.at(-1), { via: 'relay', forwarded: undefined });

  await app.close();
  // Keep a TCP upstream available so any accidental resend succeeds and is visible.
  const tcp = createServer((_req, res) => { seen.push({ via: 'tcp', forwarded: undefined }); res.end('{}'); });
  const broken = createSocketServer(socket => socket.destroy());
  t.after(async () => {
    tcp.closeAllConnections();
    await Promise.all([tcp, broken].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  });
  await new Promise<void>((resolve, reject) => { tcp.once('error', reject); tcp.listen(port, '127.0.0.1', resolve); });
  await new Promise<void>((resolve, reject) => { broken.once('error', reject); broken.listen(relaySocket, resolve); });
  assert.equal((await forward(3))[0]![0], FRAME.resError);
  assert.equal(seen.length, 2);
});

test('connector falls back to TCP with XFF when the relay socket refuses the connect (EACCES)', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const home = mkdtempSync('/tmp/heya-relay-eacces-'), relaySocket = relaySocketPath(home)!;
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'run'), { mode: 0o700 });
  // A socket nobody may connect to: connect() fails with EACCES before anything is sent.
  const locked = createSocketServer();
  await new Promise<void>((resolve, reject) => { locked.once('error', reject); locked.listen(relaySocket, resolve); });
  t.after(() => locked.close());
  chmodSync(relaySocket, 0);
  const seen: { via: string; forwarded: unknown }[] = [];
  const app = createAppServer({ port: 0, handler: async (req, res) => { seen.push({ via: req.via, forwarded: req.headers['x-forwarded-for'] }); res.error(403, 'local-only'); } });
  const port = await app.listen();
  t.after(() => app.close());
  const { identity } = ensureRelayIdentity(join(home, 'relay.json'));
  const ws = new FakeSocket('wss://relay.example/v1/host');
  const connector = new RelayConnector({ url: 'wss://relay.example', identity, port, socketPath: relaySocket, log: () => {}, webSocket: () => ws });
  t.after(() => connector.stop());
  connector.start();
  ws.open(); ws.text({ t: 'ready' }); ws.text({ t: 'open', sid: 7 });
  const info = relayClientInfo(identity, 'wss://relay.example');
  const client = clientHandshake(Buffer.from(info.key, 'base64'));
  ws.binary(7, client.hello);
  const session = client.finish(ws.framesFor(7)[0]!);
  ws.binary(7, session.seal(frame(FRAME.reqHead, 1, Buffer.from(JSON.stringify({ method: 'GET', path: '/api/review', headers: [] })))));
  ws.binary(7, session.seal(frame(FRAME.reqEnd, 1)));
  let got: Buffer[] = [];
  await until(() => { got = ws.framesFor(7).slice(1).map(p => session.open(p)); return got.some(f => f[0] === FRAME.resEnd || f[0] === FRAME.resError); }, 'response');
  assert.equal(JSON.parse(got[0]!.subarray(5).toString()).status, 403);
  assert.deepEqual(seen, [{ via: 'proxy', forwarded: 'heya-relay' }]);
});
