// node:crypto for English's service: randomUUID and a synchronous SHA-1
// (sentence IDs; the course ships with its own, so it rarely runs).
export function randomUUID() { return globalThis.crypto.randomUUID(); }
function sha1(bytes: Uint8Array): string {
  const len = bytes.length, words = ((len + 8) >> 6) + 1, w = new Uint32Array(words * 16);
  for (let i = 0; i < len; i++) w[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
  w[len >> 2] |= 0x80 << (24 - (len % 4) * 8);
  w[words * 16 - 1] = len * 8;
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476, e = 0xc3d2e1f0;
  const x = new Uint32Array(80);
  for (let i = 0; i < w.length; i += 16) {
    for (let t = 0; t < 80; t++) x[t] = t < 16 ? w[i + t] : ((v => (v << 1) | (v >>> 31))(x[t - 3] ^ x[t - 8] ^ x[t - 14] ^ x[t - 16]));
    let [A, B, C, D, E] = [a, b, c, d, e];
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (B & C) | (~B & D) : t < 40 ? B ^ C ^ D : t < 60 ? (B & C) | (B & D) | (C & D) : B ^ C ^ D;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const tmp = (((A << 5) | (A >>> 27)) + f + E + k + x[t]) >>> 0;
      E = D; D = C; C = (B << 30) | (B >>> 2); B = A; A = tmp;
    }
    a = (a + A) >>> 0; b = (b + B) >>> 0; c = (c + C) >>> 0; d = (d + D) >>> 0; e = (e + E) >>> 0;
  }
  return [a, b, c, d, e].map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}
export function createHash(algo: string) {
  if (algo !== 'sha1') throw new Error('demo: only sha1');
  let text = '';
  const h = { update(s: string) { text += s; return h; }, digest(_enc: string) { return sha1(new TextEncoder().encode(text)); } };
  return h;
}
export default { randomUUID, createHash };
