import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../../store/atomic.ts';
import type { AgyTurnState } from './agy-dialect.ts';

export function agyTurnState(home: string, conversationId: string) {
  const dir = join(home, 'agent', 'agy-turn');
  const file = join(dir, conversationId + '.json');
  return {
    read(): AgyTurnState | null {
      try {
        const state = JSON.parse(readFileSync(file, 'utf8')) as AgyTurnState;
        return state?.conversationId === conversationId && state.promptId?.startsWith(conversationId + ':') ? state : null;
      } catch { return null; }
    },
    write(state: AgyTurnState | null, now: number): void {
      if (state === null) {
        try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      atomicWritePrivate(file, JSON.stringify(state));
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const path = join(dir, entry.name);
        try { if (now - statSync(path).mtimeMs > 30 * 86_400_000) unlinkSync(path); }
        catch { /* A concurrent hook can remove a finished turn. */ }
      }
    },
  };
}
