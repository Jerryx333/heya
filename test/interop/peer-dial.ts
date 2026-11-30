// Interop with the real Go relay (heya-relay relay/v3_heya_test.go runs this): heya's PeerSession
// opens /v3/peer as host A to host B and makes two signed requests. Not a node --test file.
// argv[2]: JSON { url, device, keyDer (pkcs8 base64), host, hostKey (raw X25519 base64) }.
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PeerSession } from '../../src/computers/peer.ts';

const cfg = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { url: string; device: string; keyDer: string; host: string; hostKey: string };
const key = createPrivateKey({ key: Buffer.from(cfg.keyDer, 'base64'), format: 'der', type: 'pkcs8' });
const signer = { device: cfg.device, sign: (message: Buffer) => sign('sha256', message, key) };
const session = await PeerSession.open({ url: cfg.url, device: cfg.host, hostKey: Buffer.from(cfg.hostKey, 'base64') }, signer, { now: Date.now });
const status = await session.request('GET', '/api/computer/status', undefined, { timeoutMs: 10_000 });
const big = Buffer.alloc(3 * 1024 * 1024, 7);
const inbox = await session.request('POST', '/api/computer/inbox', { envelopes: [{ id: 'e1', task: 1, epoch: 0, kind: 'message', text: big.toString('base64') }] }, { timeoutMs: 30_000 });
console.log(JSON.stringify({ status: status.status, statusBody: status.body.toString(), inbox: inbox.status, inboxBody: inbox.body.toString() }));
session.close();
