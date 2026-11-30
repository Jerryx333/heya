import { localInstance } from '../store/app-local.ts';
import { randomBytes } from 'node:crypto';
import { rememberSecret } from '../security/redact.ts';
import { appCodeHash, type Store } from '../store/index.ts';

export const PAIRING_TTL_MS = 5 * 60_000;

// The code `heya app pair --local` hands the Mac App on this machine (: phones sign in to the Heya account, no
// pairing string). Only the hash goes to SQLite. The string deliberately contains the code.
export function createPairInvite(store: Store, options: { url: string; socket?: string }, now = Date.now()) {
  const code = randomBytes(24).toString('base64url'), exp = now + PAIRING_TTL_MS;
  const pairing = `heyaapp:1:${Buffer.from(JSON.stringify({ url: options.url, code, exp, ...(options.socket ? { socket: options.socket, instance: localInstance(store) } : {}) })).toString('base64url')}`;
  rememberSecret(code);
  rememberSecret(pairing);
  return { id: store.createAppPairing(appCodeHash(code), exp, now), pairing, exp };
}
