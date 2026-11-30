// Port of aiw/seats_config.py combine(): recursive objects, replacement arrays,
// and base expansion only for names absent from the PUBLIC table.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Config } from '../config/index.ts';
import { object } from './catalog.ts';
import { verifiedRuntimeTable } from './aiw-table.ts';

export type AiwDefinition = Record<string, unknown> & { adapter?: string | null; provider?: string; kind?: string;
  model?: string; effort?: string; argv_ro?: string[]; ro_only?: boolean; require_no_tools?: boolean;
  disabled?: boolean; account?: unknown; cost?: string; free_only?: boolean; bin?: string; bin_env?: string };
export type AiwConfig = { seats: Record<string, AiwDefinition>; [key: string]: unknown };
export function mergeAiw(publicValue: unknown, localValue: unknown): unknown {
  if (!object(publicValue) || !object(localValue)) return structuredClone(localValue);
  const out: Record<string, unknown> = Object.assign(Object.create(null), structuredClone(publicValue));
  for (const [key, v] of Object.entries(localValue)) out[key] = Object.hasOwn(publicValue, key) ? mergeAiw(publicValue[key], v) : structuredClone(v);
  return out;
}
export function combineAiw(publicConfig: AiwConfig, local: Record<string, unknown>): AiwConfig {
  const expanded = structuredClone(local);
  if (object(expanded.seats)) for (const [name, row] of Object.entries(expanded.seats)) {
    if (!Object.hasOwn(publicConfig.seats, name) && object(row) && typeof row.base === 'string' && object(publicConfig.seats[row.base])) {
      const { base, ...override } = row; expanded.seats[name] = mergeAiw(publicConfig.seats[base], override);
    }
  }
  return mergeAiw(publicConfig, expanded) as AiwConfig;
}
export function readJson(path: string): Record<string, unknown> {
  try { const v: unknown = JSON.parse(readFileSync(path, 'utf8')); if (object(v)) return v; } catch { /* Fixed error: no credentials or parser excerpts. */ }
  throw new Error('Cannot read agent migration input');
}
export function readAiwInput(config: Pick<Config, 'aiwConfig'> & { seats?: Config['seats'] }, options: { localPath?: string; publicPath?: string; upgrade?: boolean } = {}): AiwConfig {
  // Only the configured table (the generated runtime table after cutover, or the old
  // aiwConfig during the upgrade) and an explicit preview path are read at runtime. The
  // upgrade chain keeps main's old defaults for an install that actually used seats (a
  // pre-cutover config without aiwConfig): they may live in the shell's AIW_CONFIG or
  // ~/.config/aiw/seats.local.json, and leaving them out would silently drop private aiw
  // seats from the new catalog. A single-tool config (no seats of its own) does not opt
  // into the shell's unrelated aiw configuration, as before.
  const legacySeats = options.upgrade && config.seats && Object.keys(config.seats).length > 0;
  const localPath = options.localPath ?? config.aiwConfig
    ?? (legacySeats ? process.env.AIW_CONFIG ?? join(homedir(), '.config/aiw/seats.local.json') : undefined);
  if (!localPath) return { seats: {} };
  // A named path must exist. The upgrade chain's default location may simply not be there (a
  // hand-written config with a few native seats): main treated that as an empty table, and a
  // missing file must not turn an otherwise good cutover into a stopped daemon.
  const explicit = Boolean(options.localPath || config.aiwConfig || process.env.AIW_CONFIG);
  const local = existsSync(localPath) ? readJson(localPath) : {};
  const runtime = Array.isArray(local.capabilities) && local.capabilities.includes('agent-runtime-v1');
  if (runtime && (typeof local.version !== 'string' || !verifiedRuntimeTable(local, local.version))) throw new Error('Invalid agent runtime table');
  if (!existsSync(localPath) && explicit) throw new Error('Missing aiw local config');
  const sibling = join(dirname(localPath), 'seats.json');
  let publicPath = options.publicPath ?? (sibling !== localPath && existsSync(sibling) ? sibling : undefined);
  if (!publicPath) {
    const candidates = [resolve(import.meta.dirname, '../../../aiw/seats.json')];
    for (const bin of [process.env.HEYA_AIW_BIN, join(homedir(), '.local/bin/aiw'), ...(process.env.PATH ?? '').split(':').filter(Boolean).map(p => join(p, 'aiw'))]) {
      if (!bin || !existsSync(bin)) continue;
      const real = realpathSync(bin); candidates.push(join(dirname(real), '../seats.json'), join(dirname(real), 'seats.json'));
    }
    publicPath = candidates.find(existsSync);
  }
  if (options.publicPath && !existsSync(options.publicPath)) throw new Error('Missing aiw public config');
  // A complete generated table can stand alone. A base reference cannot.
  if (!publicPath && object(local.seats) && Object.values(local.seats).some(row => object(row) && row.base !== undefined)) throw new Error('Missing aiw public base definitions');
  const pub = publicPath ? readJson(publicPath) : { seats: {} };
  if (!object(pub.seats)) throw new Error('Invalid aiw public seats');
  const merged = runtime ? local as AiwConfig : combineAiw(pub as AiwConfig, local);
  if (!object(merged.seats) || Object.values(merged.seats).some(row => !object(row))) throw new Error('Invalid aiw seats');
  if (Object.values(merged.seats).some(row => row.template !== undefined)) {
    if (!publicPath) throw new Error('Missing aiw tool templates');
    const tools = readJson(join(dirname(publicPath), 'tools.json'));
    if (tools.version !== 1 || !object(tools.tools)) throw new Error('Invalid aiw tool templates');
    for (const [name, row] of Object.entries(merged.seats)) {
      if (row.template === undefined) continue;
      if (typeof row.template !== 'string' || !Object.hasOwn(tools.tools, row.template)) throw new Error('Unknown aiw template');
      const def = tools.tools[row.template];
      if (!object(def) || def.template !== undefined || def.base !== undefined) throw new Error('Invalid aiw template');
      const { template, ...override } = row;
      merged.seats[name] = mergeAiw(def, override) as AiwDefinition;
    }
  }
  return merged;
}
