import type { Store } from '../store/index.ts';
import type { Mode } from './types.ts';

// Check the caller's requested mode before the runner clamps it. An old ro name
// must never turn an intended write into a read-only run that appears successful.
export function aliasModeRefusal(store: Store, name: string, requested: Mode): string | null {
  const rows = store.prepare("SELECT ceiling FROM seat_alias WHERE name=? AND use IN ('change','*')").all(name);
  const rank = { rw: 0, ro: 1, text: 2 };
  return rows.some(row => row.ceiling && rank[row.ceiling as Mode] > rank[requested]) ? 'readonly-agent-alias' : null;
}
