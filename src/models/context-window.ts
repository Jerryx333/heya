// How much a model reads at once ( →  屏 10「一次能读多少」), only from a source that says so; never guessed.
// Codex writes its catalog to <CODEX_HOME>/models_cache.json with each model's context_window; Claude Code has no
// such file here, so its models say null. Reading is switched on by `heya daemon` only (src/cli.ts, not daemon() itself):
// tests and one-off commands stay off the owner's real Codex directory.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Source = (codexHome: string) => ReadonlyMap<string, number>;
let source: Source | undefined;
export function useCodexContextSource(next: Source | undefined): void { source = next; }
export const codexContextWindow = (codexHome: string, model: string): number | null => source?.(codexHome).get(model.toLowerCase()) ?? null;

const cache = new Map<string, { mtimeMs: number; windows: ReadonlyMap<string, number> }>();
// The file as Codex left it, read again only when it changes; a missing or broken one says nothing.
export const readCodexContextWindows: Source = codexHome => {
  const file = join(codexHome, 'models_cache.json');
  let mtimeMs: number;
  try { mtimeMs = statSync(file).mtimeMs; } catch { return new Map(); }
  const known = cache.get(file);
  if (known?.mtimeMs === mtimeMs) return known.windows;
  const windows = new Map<string, number>();
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { models?: unknown };
    for (const m of Array.isArray(parsed.models) ? parsed.models : []) {
      const slug = (m as { slug?: unknown }).slug, size = (m as { context_window?: unknown }).context_window;
      if (typeof slug === 'string' && Number.isSafeInteger(size) && (size as number) > 0) windows.set(slug.toLowerCase(), size as number);
    }
  } catch { return windows; } // Codex rewrites it: a half-written one says nothing this time and is read again next time.
  cache.set(file, { mtimeMs, windows });
  return windows;
};
