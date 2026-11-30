// A seat's concurrency in Heya's Agent catalog ( 后续): the catalog is the one place a
// seat's `max_concurrency` lives, and the file aiw is given is derived from it — so a tool
// that keeps a pool of accounts changes the catalog, never aiw's table (docs/spec.md「座位」).
// The save is the accounts page's own: the whole config is checked before it is written
// (src/setup/account.ts writeRaw), then the runtime table is rebuilt from the catalog, and
// the daemon is asked to start again once idle so its in-memory catalog agrees.
import { join } from 'node:path';
import { readConfig } from '../config/index.ts';
import { Store } from '../store/index.ts';
import { refreshAgentRuntime } from '../agents/runtime.ts';
import { changeConfig } from '../setup/account.ts';
import { settingsChanged } from '../settings/notify.ts';
import type { Catalog } from '../agents/types.ts';

export type ConcurrencyErrorCode = 'invalid' | 'catalog' | 'not-found' | 'not-aiw' | 'runtime';
export class SeatConcurrencyError extends Error {
  readonly code: ConcurrencyErrorCode;
  constructor(code: ConcurrencyErrorCode, message: string) { super(message); this.code = code; }
}

export type ConcurrencyChange = { seat: string; agent: string; account: string; before: number | undefined; after: number; changed: boolean };

// `pi/xhz` (the Agent and its account) or `xhz` (an account's own seat, as aiw lists it):
// exactly one agent must have that account, otherwise the name says nothing.
export function locateAccount(catalog: Catalog, seat: string): { agent: string; account: string } | undefined {
  const slash = seat.indexOf('/');
  if (slash > 0) {
    const agent = seat.slice(0, slash), account = seat.slice(slash + 1);
    return Object.hasOwn(catalog, agent) && Object.hasOwn(catalog[agent]!.accounts, account) ? { agent, account } : undefined;
  }
  const found = Object.keys(catalog).filter(agent => Object.hasOwn(catalog[agent]!.accounts, seat));
  return found.length === 1 ? { agent: found[0]!, account: seat } : undefined;
}

// A count is a positive whole number: 0 is not a concurrency (aiw refuses it); switching a
// seat off is `heya seat off`, a pause of its own.
export function setSeatConcurrency(home: string, seat: string, count: number, now = Date.now()): ConcurrencyChange {
  if (!/^[1-9]\d{0,8}$/.test(String(count))) throw new SeatConcurrencyError('invalid', '并发数要是正整数（停用座位用 heya seat off）');
  const config = readConfig(home);
  if (config.agentCatalogVersion !== 1 || !config.agents) throw new SeatConcurrencyError('catalog', '这台还没有 Agent 名录，并发数改不了');
  const target = locateAccount(config.agents, seat);
  if (!target) throw new SeatConcurrencyError('not-found', '名录里没有这个座位');
  const def = config.agents[target.agent]!, account = def.accounts[target.account]!;
  if (def.runner !== 'aiw') throw new SeatConcurrencyError('not-aiw', '这个座位不是经 aiw 跑的，没有并发数');
  const before = account.run?.max_concurrency;
  if (before === count) return { seat, ...target, before, after: count, changed: false };
  changeConfig(home, raw => {
    const agents = raw.agents as Catalog | undefined, run = agents?.[target.agent]?.accounts[target.account]?.run ?? {};
    if (!agents?.[target.agent]?.accounts[target.account]) throw new SeatConcurrencyError('not-found', '名录里没有这个座位');
    agents[target.agent]!.accounts[target.account]!.run = { ...run, max_concurrency: count };
    return raw;
  });
  // The table aiw reads is derived: rebuilt here so dispatch sees the new number at once.
  const store = new Store(join(home, 'heya.db'));
  try {
    const next = readConfig(home);
    if (next.aiwConfig) refreshAgentRuntime(store, next);
  } catch (error) {
    throw new SeatConcurrencyError('runtime', `名录已存为 ${count}，但写给 aiw 的表没重写（下次启动会重写）：${error instanceof Error ? error.message : ''}`.trim());
  } finally { store.close(); }
  // Only the next start takes a catalog change: the daemon restarts once idle, as for an account.
  settingsChanged(home, { restart: true }, now);
  return { seat, ...target, before, after: count, changed: true };
}
