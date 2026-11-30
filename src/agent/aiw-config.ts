import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { verifiedRuntimeTable } from '../agents/aiw-table.ts';

type Row = Record<string, unknown>;
export type AiwTable = { seats: Record<string, Row>; fallback: Record<string, string[]>; digest: string };
const object = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
export const aiwProgram = (): string | undefined => process.env.HEYA_AIW_BIN
  || [...(process.env.PATH ?? '').split(':').filter(Boolean), join(homedir(), '.local', 'bin')].map(dir => join(dir, 'aiw')).find(existsSync);
function read(path: string): Row {
  try { const value: unknown = JSON.parse(readFileSync(path, 'utf8')); if (object(value)) return value; } catch { /* Never include configuration values in errors. */ }
  throw new Error('无法读取派单配置');
}
export function mergeAiw(base: unknown, local: unknown): unknown {
  if (!object(base) || !object(local)) return structuredClone(local);
  const result: Row = Object.assign(Object.create(null), structuredClone(base));
  for (const [key, value] of Object.entries(local)) result[key] = Object.hasOwn(base, key) ? mergeAiw(base[key], value) : structuredClone(value);
  return result;
}
export function readAiwTable(localPath: string, publicPath?: string, program = aiwProgram()): AiwTable {
  const local = read(localPath);
  if (Array.isArray(local.capabilities) && local.capabilities.includes('agent-runtime-v1')) {
    const runtime = typeof local.version === 'string' && verifiedRuntimeTable(local, local.version);
    if (!runtime) throw new Error('Agent 运行配置无效');
    return { seats: runtime.seats, fallback: runtime.fallback, digest: local.version as string };
  }
  if (!publicPath) {
    // Use the executable selected by the daemon, never another checkout by proximity.
    const bin = program;
    if (!bin) throw new Error('无法确认派单程序');
    publicPath = join(dirname(realpathSync(bin)), '..', 'seats.json');
  }
  const base = read(publicPath);
  if (!object(base.seats) || !object(base.fallback)) throw new Error('派单配置缺少定义');
  if (object(local.seats)) for (const [name, row] of Object.entries(local.seats)) {
    if (object(row) && !Object.hasOwn(base.seats, name) && typeof row.base === 'string' && object(base.seats[row.base])) {
      const { base: unused, ...override } = row; void unused;
      local.seats[name] = mergeAiw(base.seats[row.base], override);
    }
  }
  const merged = mergeAiw(base, local) as Row;
  if (!object(merged.seats) || !object(merged.fallback) || Object.values(merged.seats).some(row => !object(row))) throw new Error('派单配置格式无效');
  for (const chain of Object.values(merged.fallback)) if (!Array.isArray(chain) || !chain.every(name => typeof name === 'string')) throw new Error('备用链格式无效');
  return { seats: merged.seats as AiwTable['seats'], fallback: merged.fallback as AiwTable['fallback'],
    digest: createHash('sha256').update(JSON.stringify(merged)).digest('hex') };
}
