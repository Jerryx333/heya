// The same account under different ids on two computers (: the Claude subscription is
// `claude-code/claude` on example-mac-a and `claude-code/main` on example-mac-b, whose aliases list `claude`).
// A computer sends, with each account it names, the names it knows it by (its id, then its aliases);
// the other takes its own account of that id, else the one account whose id or aliases meet those
// names. Two or none: not here.
import type { Catalog } from '../agents/types.ts';

export type AccountRefs = Record<string, string[]>; // `agent/account` → [account, ...aliases]

export function accountNames(cat: Catalog | undefined, agent: string, account: string): string[] {
  const def = cat && Object.hasOwn(cat, agent) ? cat[agent]!.accounts : undefined;
  const entry = def && Object.hasOwn(def, account) ? def[account] : undefined;
  return [account, ...(entry?.aliases ?? []).filter(name => name !== account)];
}

export function localAccount(cat: Catalog | undefined, agent: string, names: readonly string[]): string | undefined {
  const accounts = cat && Object.hasOwn(cat, agent) ? cat[agent]!.accounts : undefined;
  if (!accounts || !names.length) return undefined;
  if (Object.hasOwn(accounts, names[0]!)) return names[0];
  const wanted = new Set(names);
  const found = Object.entries(accounts).filter(([id, a]) => wanted.has(id) || (a.aliases ?? []).some(alias => wanted.has(alias)));
  return found.length === 1 ? found[0]![0] : undefined;
}

// What the sender says it knows an account by, read from an envelope's refs (anything malformed: just the id).
export function refNames(refs: unknown, agent: string, account: string): string[] {
  const listed = refs && typeof refs === 'object' && !Array.isArray(refs) ? (refs as Record<string, unknown>)[`${agent}/${account}`] : undefined;
  const names = Array.isArray(listed) ? listed.filter((name): name is string => typeof name === 'string' && !!name && name.length <= 200).slice(0, 20) : [];
  return [account, ...names.filter(name => name !== account)];
}
