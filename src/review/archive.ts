import { createReadStream, createWriteStream, readFileSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createZstdCompress, zstdDecompressSync, constants } from 'node:zlib';
import { redactValue } from '../security/redact.ts';

const claudeDrop = new Set(['api-request-blob', 'api-request', 'api-request-shape', 'attachment', 'file-history-snapshot', 'permission-mode', 'mode', 'atis-latch', 'last-prompt', 'frame-link']);
function slim(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(slim);
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (o.type === 'image' || o.type === 'input_image') return { type: 'image', omitted_bytes: Buffer.byteLength(JSON.stringify(o)) };
    return Object.fromEntries(Object.entries(o).filter(([key]) => key !== 'toolUseResult' && key !== 'signature').map(([key, v]) => [key, slim(v)]));
  }
  return value;
}
export function slimClaude(o: Record<string, unknown>): Record<string, unknown> | undefined {
  return claudeDrop.has(String(o.type)) ? undefined : redactValue(slim(o) as Record<string, unknown>);
}
export function slimCodex(o: Record<string, unknown>): Record<string, unknown> | undefined {
  const p = o.payload as Record<string, unknown> | undefined;
  if (['token_usage_record', 'world_state'].includes(String(o.type)) ||
    (o.type === 'event_msg' && ['token_count', 'item_completed'].includes(String(p?.type))) ||
    (o.type === 'response_item' && p?.type === 'reasoning')) return undefined;
  return redactValue(slim(o) as Record<string, unknown>);
}
export async function compressFile(src: string, dst: string): Promise<number> {
  await pipeline(createReadStream(src), createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: 19 } }), createWriteStream(dst, { mode: 0o600 }));
  return statSync(dst).size;
}
export function readArchive(path: string): string[] {
  const text = zstdDecompressSync(readFileSync(path)).toString('utf8');
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
