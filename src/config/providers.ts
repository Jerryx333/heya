// config.providers：只保存地址与打码密钥，不执行任何读取命令。
import type { Endpoints } from '../providers/presets.ts';
export const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export type ProviderConfig = { name: string; preset?: string; endpoints: Endpoints; keyMasked: string };
export type ProviderTable = Record<string, ProviderConfig>;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(`Invalid config: providers ${message}`); }
export function validateProviders(value: unknown): ProviderTable | undefined {
  if (value === undefined) return undefined;
  check(object(value), 'must be an object');
  const out: ProviderTable = Object.create(null);
  for (const [id, row] of Object.entries(value)) {
    check(PROVIDER_ID.test(id), 'id is invalid');
    check(object(row) && Object.keys(row).every(key => ['name', 'preset', 'endpoints', 'keyMasked'].includes(key)), 'fields are invalid');
    check(typeof row.name === 'string' && row.name.trim() && [...row.name].length <= 40 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(row.name), 'name is invalid');
    check(row.preset === undefined || typeof row.preset === 'string' && PROVIDER_ID.test(row.preset), 'preset is invalid');
    check(typeof row.keyMasked === 'string' && (row.keyMasked === '***' || /^.{4}….{4}$/u.test(row.keyMasked)), 'keyMasked is invalid');
    check(object(row.endpoints) && Object.keys(row.endpoints).length > 0, 'endpoints are invalid');
    const endpoints: Endpoints = {};
    for (const [kind, base] of Object.entries(row.endpoints)) {
      check(['chat', 'responses', 'anthropic'].includes(kind) && typeof base === 'string' && base.length <= 508 && !/\s/u.test(base), 'endpoint is invalid');
      let url: URL;
      try { url = new URL(base); } catch { throw new Error('Invalid config: providers endpoint is invalid'); }
      check(['http:', 'https:'].includes(url.protocol) && !url.search && !url.hash && !url.username && !url.password, 'endpoint is invalid');
      endpoints[kind as keyof Endpoints] = base;
    }
    out[id] = { name: row.name, keyMasked: row.keyMasked, endpoints, ...(row.preset === undefined ? {} : { preset: row.preset as string }) };
  }
  return out;
}
