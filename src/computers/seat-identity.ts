import type { Store } from '../store/index.ts';
import { pickKey } from '../agents/catalog.ts';
import { resolveName } from '../agents/aliases.ts';

// Preserve peer vocabulary through migration; resolve account aliases only when receiving.
export function outgoingSeat(store: Store, seat: string | null, task?: number): string | null {
  // Store projects active tasks onto lead picks; preserve the original shared name on the wire.
  const original = task === undefined ? undefined : store.prepare('SELECT seat FROM agent_tasks WHERE id=?').get(task)?.seat;
  return typeof original === 'string' ? original : seat;
}

export function legacySelectionKey(store: Store, selection: { seat: string; model: unknown; effort: unknown }): string {
  const resolved = resolveName(store, selection.seat, 'main');
  return JSON.stringify({ seat: resolved ? pickKey(resolved.pick) : selection.seat, model: selection.model, effort: selection.effort });
}
