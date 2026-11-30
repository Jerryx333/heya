// 密钥只在内存中封装；上下文同时绑定供应商、版本和两台设备。
import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';
export type KeyContext = { uid: string; keyRev: string; from: string; to: string };
export type SealedKey = { publicKey: string; nonce: string; ciphertext: string; tag: string };
const publicBytes = (key: KeyObject) => createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
function decode(value: string, length?: number): Buffer {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('invalid-seal');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || length !== undefined && bytes.length !== length) throw new Error('invalid-seal');
  return bytes;
}
function publicKey(value: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), decode(value, 32)]), format: 'der', type: 'spki' });
}
function aad(context: KeyContext): Buffer {
  const values = [context.uid, context.keyRev, context.from, context.to];
  if (values.some(v => typeof v !== 'string' || !v || v.includes('|') || v.length > 200)) throw new Error('invalid-seal');
  return Buffer.from(values.join('|'));
}
function derived(privateKey: KeyObject, remote: string, context: KeyContext): Buffer {
  const shared = diffieHellman({ privateKey, publicKey: publicKey(remote) });
  try { return Buffer.from(hkdfSync('sha256', shared, aad(context), 'heya-provider-key-v1', 32)); }
  finally { shared.fill(0); }
}
export function keyReceiver(): { privateKey: KeyObject; publicKey: string } {
  const { privateKey } = generateKeyPairSync('x25519');
  return { privateKey, publicKey: publicBytes(privateKey) };
}
export function sealKey(key: string, receiver: string, context: KeyContext): SealedKey {
  const ephemeral = keyReceiver(), secret = derived(ephemeral.privateKey, receiver, context), nonce = randomBytes(12);
  try {
    const cipher = createCipheriv('aes-256-gcm', secret, nonce); cipher.setAAD(aad(context));
    return { publicKey: ephemeral.publicKey, nonce: nonce.toString('base64'),
      ciphertext: Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]).toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  } finally { secret.fill(0); }
}
export function openKey(sealed: SealedKey, receiver: KeyObject, context: KeyContext): string {
  const secret = derived(receiver, sealed.publicKey, context);
  try {
    const cipher = createDecipheriv('aes-256-gcm', secret, decode(sealed.nonce, 12));
    cipher.setAAD(aad(context)); cipher.setAuthTag(decode(sealed.tag, 16));
    const plain = Buffer.concat([cipher.update(decode(sealed.ciphertext)), cipher.final()]);
    try { return plain.toString('utf8'); } finally { plain.fill(0); }
  } catch { throw new Error('invalid-seal'); }
  finally { secret.fill(0); }
}
