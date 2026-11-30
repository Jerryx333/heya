import { agy } from './agy.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import type { RunnerProfile } from './types.ts';

export function profileOf(kind: string): RunnerProfile {
  switch (kind) {
    case 'agy': return agy;
    case 'claude': return claude;
    case 'codex': return codex;
    default: throw new Error('Unknown terminal runner');
  }
}
