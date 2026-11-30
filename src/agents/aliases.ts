// Old names stay resolvable for historical tasks, dispatch and the old App routes.
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Store } from '../store/index.ts';
import { parsePickKey } from './catalog.ts';
import { resolveAccountPick } from './account-identity.ts';
import type { Catalog, Mode, Pick, Use } from './types.ts';

// Every listed task resolves its seat here, so each Heya push read and parsed the whole config once per task: a CPU
// profile of the daemon ( 复查) put this at 11% of its time, and the loop held 400–800 ms at a stretch, past the
// topic classifier's 5 s. The parsed catalog is kept while the file's mtime and size stay; a changed file is read again.
let catalogCache: { path: string; stamp: string; cat: Catalog } | undefined;
function catalogOf(store: Store): Catalog {
  const path = join(dirname(store.attachmentsDir), 'config.json');
  try {
    // Nanosecond mtime and ctime (any write or rename moves ctime): an in-place rewrite within a millisecond still shows.
    const stat = statSync(path, { bigint: true }), stamp = `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
    if (catalogCache?.path === path && catalogCache.stamp === stamp) return catalogCache.cat;
    const cat: Catalog = JSON.parse(readFileSync(path, 'utf8')).agents ?? {};
    catalogCache = { path, stamp, cat };
    return cat;
  } catch { return {}; /* Legacy fixtures have no catalog. */ }
}

export function resolveName(store: Store, name: string, use: Use): { pick: Pick; ceiling?: Mode } | null {
  const cat = catalogOf(store);
  const direct = parsePickKey(name); if (direct) return { pick: resolveAccountPick(cat, direct) };
  const row = store.prepare("SELECT pick,ceiling FROM seat_alias WHERE name=? AND use IN (?, '*') ORDER BY (use=?) DESC LIMIT 1").get(name, use, use);
  if (!row) return null;
  const pick = parsePickKey(String(row.pick));
  return pick ? { pick: resolveAccountPick(cat, pick), ...(row.ceiling ? { ceiling: row.ceiling as Mode } : {}) } : null;
}
