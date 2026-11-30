import { homedir } from 'node:os';
import { stableRoot } from '../release.ts';
import { join } from 'node:path';
import { commands } from '../platform/index.ts';
import { agy } from '../agent/runners/agy.ts';
import type { Config } from '../config/index.ts';
import type { ModelDef } from '../agents/types.ts';

export async function prepareAgy(home: string, config: Config): Promise<ModelDef[]> {
  if (!Object.values(config.agents ?? {}).some(def => def.runner === 'agy') || !commands.findExecutable('agy')) return [];
  await agy.prepare!({ heyaHome: home, home: homedir(), heyaHookBin: join(stableRoot(), 'bin', 'heya-hook'),
    ttlSec: Math.ceil((config.approval?.ttlMs ?? 3_600_000) / 1000) }).catch(() => console.error('Antigravity 钩子未就绪'));
  return agy.listModels().catch(() => []);
}
