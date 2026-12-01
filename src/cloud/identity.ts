// This heya on the Heya cloud account (heya-relay docs/design/cloud-account.md
// §2.3): $HEYA_HOME/cloud.json, 0600. The cloud layer is on when the file is
// there; config.json does not change. The standby sync carries the file, so a
// standby Mac is the same host and the phones need no change.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { atomicWritePrivate } from '../store/atomic.ts';
import { rawPublic, x25519Private } from '../channels/app/relay.ts';
import { cloudDisabled } from './nodes.ts';
import { rememberSecret } from '../security/redact.ts';

export type CloudNode = { id: string; api: string; ws: string };
export type CloudIdentity = {
  account: string; device: string;
  deviceKey: string;  // P-256 private key, PKCS#8 DER, standard base64
  hostKey: string;    // X25519 private key, raw 32 bytes, standard base64 (as in relay.json)
  nodes: CloudNode[]; // dialled all at once; the first answers the CLI
  trusted?: string;   // the Heya Mac that brought this heya in (`--trust`): its key is active at once
  replaceRosterAccess?: boolean; // finish retiring the old local grants if interrupted during publication
  quietFirstRoster?: boolean; // Windows desktop sign-in establishes the first roster as a baseline
  revoked?: boolean;  // this Mac was kicked from the account
};

const NODE_URL = /^(https|wss?|http):\/\/[^\s/?#@]+$/;

export function readCloudIdentity(path: string): CloudIdentity | undefined {
  if (!existsSync(path)) return undefined;
  const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<CloudIdentity>;
  const ok = typeof v.account === 'string' && /^u_[A-Za-z0-9_-]{22}$/.test(v.account) && typeof v.device === 'string' && /^d_[A-Za-z0-9_-]{22}$/.test(v.device)
    && typeof v.deviceKey === 'string' && typeof v.hostKey === 'string' && Buffer.from(v.hostKey, 'base64').length === 32
    && Array.isArray(v.nodes) && v.nodes.length > 0 && v.nodes.every(n => n && typeof n.id === 'string' && NODE_URL.test(n.api) && NODE_URL.test(n.ws))
    && (v.trusted === undefined || typeof v.trusted === 'string');
  if (!ok) throw new Error('cloud.json is not in shape');
  // The keys must be keys (codex-sol 评审 heya 侧): a P-256 private key and an X25519 one.
  try {
    const p256 = privateKey(v.deviceKey!);
    if (p256.asymmetricKeyType !== 'ec' || p256.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('not P-256');
    hostPublic(v.hostKey!);
  } catch { throw new Error('cloud.json keys do not parse'); }
  rememberSecret(v.deviceKey!); rememberSecret(v.hostKey!);
  return v as CloudIdentity;
}

export function readActiveCloudIdentity(path: string): CloudIdentity | undefined {
  return cloudDisabled() ? undefined : readCloudIdentity(path);
}

export function writeCloudIdentity(path: string, identity: CloudIdentity): void {
  atomicWritePrivate(path, `${JSON.stringify(identity, null, 2)}\n`);
}

// Fresh keys for joining: a P-256 device key and an X25519 host key.
// Kicked from the account: cloud.json says so, but only if it is still this device. It is read
// again first, so the revoke of an old link never overwrites a cloud.json written by a new join.
export function markRevokedIfSame(path: string, device: string): boolean {
  const now = readCloudIdentity(path);
  if (!now || now.device !== device) return false;
  if (!now.revoked) writeCloudIdentity(path, { ...now, revoked: true });
  return true;
}

export function newKeys(): { deviceKey: string; hostKey: string } {
  const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const x = generateKeyPairSync('x25519').privateKey;
  const raw = (x.export({ format: 'der', type: 'pkcs8' }) as Buffer).subarray(-32);
  const keys = { deviceKey: (p256.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'), hostKey: raw.toString('base64') };
  rememberSecret(keys.deviceKey); rememberSecret(keys.hostKey);
  return keys;
}

const privateKey = (deviceKey: string): KeyObject => createPrivateKey({ key: Buffer.from(deviceKey, 'base64'), format: 'der', type: 'pkcs8' });

// The 65-byte X9.63 public key, standard base64 (the App API's format).
export function devicePublic(deviceKey: string): string {
  const jwk = createPublicKey(privateKey(deviceKey)).export({ format: 'jwk' });
  return Buffer.concat([Buffer.of(4), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64');
}

export const hostPublic = (hostKey: string): Buffer => rawPublic(x25519Private(Buffer.from(hostKey, 'base64')));

// ECDSA P-256 / SHA-256, DER: what the cloud and the relay verify.
export const signWith = (deviceKey: string) => (message: Buffer): Buffer => sign('sha256', message, privateKey(deviceKey));

// The six digits both sides show when a new device first uses this Mac:
// from the new device's key and this Mac's host key, so a cloud that swaps
// either cannot make them match what the owner sees on their own device.
export function joinCode(deviceKeyBase64: string, hostPub: Buffer): string {
  const digest = createHash('sha256').update('heya-join-v1').update(Buffer.from(deviceKeyBase64, 'base64')).update(hostPub).digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');
}
