// Decode the small, plain ZIPs ditto makes for outputs. Never ask an extractor to
// interpret untrusted paths or links; validate the whole archive before writing.
import { crc32, inflateRawSync } from 'node:zlib';
import { BATCH_BYTES } from './outbox.ts';

// 24 MiB outbox minus 64 KiB for the envelope, then base64's 4:3 expansion.
// 18,825,216 bytes (17.953125 MiB); images/text can reduce the remaining budget.
export const OUTPUT_BYTES = Math.floor((BATCH_BYTES - 64 * 1024) / 4) * 3;
export const OUTPUT_ENTRIES = 10_000;
export type ZipEntry = { path: string; data?: Buffer };

export function outputZip(bytes: Buffer, parent: string): ZipEntry[] {
  if (bytes.length > OUTPUT_BYTES) throw new Error('output zip too large');
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--)
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
  if (end < 0 || bytes.readUInt32LE(end) !== 0x06054b50) throw new Error('invalid output zip');
  const count = bytes.readUInt16LE(end + 10), start = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count || count > OUTPUT_ENTRIES
    || start + bytes.readUInt32LE(end + 12) !== end) throw new Error('invalid output zip directory');
  let offset = start, total = 0;
  const entries: ZipEntry[] = [], names = new Set<string>(), files = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('invalid zip entry');
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10);
    const checksum = bytes.readUInt32LE(offset + 16), packed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24);
    const nameSize = bytes.readUInt16LE(offset + 28), extra = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32);
    const disk = bytes.readUInt16LE(offset + 34);
    const mode = bytes.readUInt32LE(offset + 38) >>> 16, local = bytes.readUInt32LE(offset + 42);
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameSize), name = nameBytes.toString('utf8');
    offset += 46 + nameSize + extra + comment;
    const folder = name.endsWith('/'), path = folder ? name.slice(0, -1) : name;
    if (offset > end || !Buffer.from(name).equals(nameBytes) || /[\\\0-\x1f]/.test(path)
      || path.split('/').some(p => !p || p === '.' || p === '..') || (path !== parent && !path.startsWith(parent + '/'))
      || names.has(path) || flags & 1 || ![0, 8].includes(method) || disk !== 0
      || (mode & 0xf000) !== 0 && (mode & 0xf000) !== (folder ? 0x4000 : 0x8000)) throw new Error('unsafe zip entry');
    names.add(path);
    if (!folder) files.add(path);
    total += size;
    if (total > OUTPUT_BYTES || folder && size !== 0 || local + 30 > start || bytes.readUInt32LE(local) !== 0x04034b50)
      throw new Error('invalid zip size');
    const localName = bytes.readUInt16LE(local + 26), dataAt = local + 30 + localName + bytes.readUInt16LE(local + 28);
    if (bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method
      || !bytes.subarray(local + 30, local + 30 + localName).equals(nameBytes) || dataAt + packed > start)
      throw new Error('invalid local zip entry');
    const compressed = bytes.subarray(dataAt, dataAt + packed);
    const data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, size) });
    if (data.length !== size || crc32(data) !== checksum) throw new Error('invalid zip content');
    entries.push({ path, ...(folder ? {} : { data }) });
  }
  if (offset !== end || !entries.some(e => e.path === parent && !e.data)) throw new Error('missing zip folder');
  for (const entry of entries) for (let path = entry.path; path.includes('/');) {
    path = path.slice(0, path.lastIndexOf('/'));
    if (files.has(path)) throw new Error('zip file is a parent');
  }
  return entries;
}
