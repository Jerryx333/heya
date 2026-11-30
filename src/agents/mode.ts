import { resolveAccountPick } from './account-identity.ts';
import type { Store } from '../store/index.ts';
import type { Catalog, Mode, Pick, RunSpec, Use } from './types.ts';
import { pickMaker } from './maker.ts';
import { pickKey, validPick } from './catalog.ts';
import { readRuntimeTable, transportName } from './aiw-table.ts';

export const modeOf = (use: Use): Mode => use === 'check' ? 'ro' : use === 'research' ? 'text' : 'rw';
export function stricter(a: Mode, b?: Mode): Mode {
  const order: Mode[] = ['rw', 'ro', 'text']; return order[Math.max(order.indexOf(a), order.indexOf(b ?? a))];
}
export function planRun(cat: Catalog, store: Store, pick: Pick, use: Use, ceiling?: Mode, runtime?: { path: string; version: string }): RunSpec {
  pick = resolveAccountPick(cat, pick);
  let mode = stricter(modeOf(use), ceiling);
  const reason = validPick(cat, pick, use) ?? (mode !== 'rw' ? validPick(cat, pick, mode === 'ro' ? 'check' : 'research') : null);
  if (reason) throw new Error(reason);
  const alias = store.prepare("SELECT name,ceiling FROM seat_alias WHERE pick=? AND use IN (?, '*') ORDER BY (use=?) DESC,name").get(pickKey(pick), use, use);
  if (!alias && !runtime) throw new Error('no-legacy-transport');
  if (!runtime) mode = stricter(mode, alias?.ceiling as Mode | undefined);
  const restricted = mode === 'rw' ? null : validPick(cat, pick, mode === 'ro' ? 'check' : 'research');
  if (restricted) throw new Error(restricted);
  if (runtime) {
    const table = readRuntimeTable(runtime.path, runtime.version);
    if (!table || !table.capabilities.includes('agent-runtime-v1')) throw new Error('runtime-version-mismatch');
    const transport = transportName(pick, mode), row = table.seats[transport];
    if (!row || row.agent_pick !== pickKey(pick) || !['rw', 'ro', 'text'].includes(String(row.force_mode)) || stricter(mode, row.force_mode as Mode) !== row.force_mode || row.disabled === true) throw new Error('runtime-pick-unavailable');
    mode = row.force_mode as Mode;
    if (mode !== 'rw' && row.kind !== 'agent_use' && (!Array.isArray(row.argv_ro) || !row.argv_ro.length)) throw new Error('runtime-no-readonly');
    return { pick, use, mode, transport };
  }
  return { pick, use, mode, transport: String(alias!.name) };
}
export type TaskFacts = { crossVendor: boolean;
  writerMakers: readonly (string | null)[]; lockedMakers?: readonly string[]; pauses: ReadonlySet<string> };
export function admit(cat: Catalog, run: RunSpec, task: TaskFacts): string | null {
  const reason = validPick(cat, run.pick, run.use); if (reason) return reason;
  const p = resolveAccountPick(cat, run.pick), maker = pickMaker(cat, p);
  if ([`agent:${p.agent}`, `account:${p.agent}/${p.account}`, `model:${pickKey(p)}`, `model:${pickKey({ ...p, effort: undefined })}`].some(key => task.pauses.has(key))) return 'paused';
  if (run.use === 'check' && task.crossVendor && (!maker || !task.writerMakers.length || task.writerMakers.some(m => !m || m === maker))) return 'same-or-unknown-maker';
  if (task.lockedMakers && (!maker || !task.lockedMakers.includes(maker))) return 'locked';
  return null;
}
