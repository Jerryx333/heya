// Shared by the computers tests: a device key, and the relay plus the other heya in one.
import { generateKeyPairSync, sign } from 'node:crypto';
import { acceptHost, FRAME, frame, rawPublic, type E2ESession } from '../src/channels/app/relay.ts';
import type { Signer, Socket } from '../src/computers/peer.ts';
import { devicePublic } from '../src/cloud/identity.ts';

export type Head = { method: string; path: string; headers: [string, string][] };
export type Answer = (head: Head, body: Buffer) => { status: number; body: Buffer } | Promise<{ status: number; body: Buffer }>;

export function device(id = 'd_' + 'a'.repeat(22)): { signer: Signer; x963: string; der: string } {
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const der = (key.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64');
  return { signer: { device: id, sign: m => sign('sha256', m, key) }, x963: devicePublic(der), der };
}

// The relay and the other heya in one: answers the challenge and hello the way /v3/peer
// does, then is the host half of the handshake (relay.ts acceptHost) and answers requests.
export function fakeRelay(hostKey = generateKeyPairSync('x25519').privateKey, answer: Answer = (head, body) =>
  ({ status: 200, body: Buffer.from(`${head.method} ${head.path} ${body.length}`) }), listedKey?: Buffer) {
  const seen: { hello?: Record<string, unknown>; url?: string } = {};
  const dial = (url: string): Socket => {
    let session: E2ESession | undefined;
    const heads = new Map<number, { head: Head; body: Buffer[] }>();
    seen.url = url;
    const ws: Socket = { binaryType: '', readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null,
      close() { ws.onclose?.({}); },
      send(data) {
        const push = (d: string | Buffer) => queueMicrotask(() => ws.onmessage?.({ data: typeof d === 'string' ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) }));
        if (typeof data === 'string') {
          seen.hello = JSON.parse(data);
          push(JSON.stringify({ t: 'ready', hosts: [{ id: seen.hello!.host, hostKey: (listedKey ?? rawPublic(hostKey)).toString('base64') }] }));
          return;
        }
        const buf = Buffer.from(data);
        if (!session) { const a = acceptHost(hostKey, buf)!; session = a.session; push(a.reply); return; }
        const plain = session.open(buf)!;
        const kind = plain[0]!, stream = plain.readUInt32BE(1), body = plain.subarray(5);
        if (kind === FRAME.reqHead) heads.set(stream, { head: JSON.parse(body.toString()), body: [] });
        else if (kind === FRAME.reqData) heads.get(stream)!.body.push(Buffer.from(body));
        else if (kind === FRAME.reqEnd) {
          const { head, body: chunks } = heads.get(stream)!;
          void Promise.resolve(answer(head, Buffer.concat(chunks))).then(out => {
          push(session!.seal(frame(FRAME.resHead, stream, Buffer.from(JSON.stringify({ status: out.status, headers: [] })))));
          push(session!.seal(frame(FRAME.resData, stream, out.body)));
          push(session!.seal(frame(FRAME.resEnd, stream)));
          });
        }
      } };
    queueMicrotask(() => ws.onmessage?.({ data: JSON.stringify({ t: 'challenge', n: 'nonce-1', node: 'cn' }) }));
    return ws;
  };
  return { dial, seen, hostKey };
}

