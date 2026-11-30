// Which names of the active seat table the App offers as choices.
// The table keeps every name a task, role or session may carry: each pick key,
// the three aiw rows of each pick (agent-…, read-write / read-only / text) and
// the old seat names. They all stay listed, so a task's seat still shows its
// label, but one model at one tier is one choice, not four: each account
// offers one row to lead or chat from and one to hand a job to.
import { accountIdentity, resolveAccountPick } from './account-identity.ts';
import type { Catalog } from './types.ts';
import type { Config } from '../config/index.ts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { parsePickKey, pickKey } from './catalog.ts';
import { transportName } from './aiw-table.ts';
import { resolveName } from './aliases.ts';
import type { Pick } from './types.ts';

export type OfferedSeats = { main: Set<string>; lead: Set<string>; dispatch: Set<string> };

// The account's row: the Main chat's own name when it is on this account (so
// Default and the menu agree), else the account's saved default model, else
// its first model, untiered when it may be, else at its first tier.
export function offeredSeats(store: Store, seats: SeatTable, main?: string): OfferedSeats {
  let config: { agents?: Catalog; accounts?: Config['accounts'] } = {};
  try { config = JSON.parse(readFileSync(join(dirname(store.attachmentsDir), 'config.json'), 'utf8')); } catch { /* Old fixtures have only seats. */ }
  const accounts = new Map<string, { picks: Pick[]; names: string[] }>();
  const rows = new Map<string, Pick>();
  for (const name of Object.keys(seats)) {
    const p = parsePickKey(name);
    if (!p || config.agents && pickKey(resolveAccountPick(config.agents, p)) !== name) continue;
    const key = `${p.agent}/${p.account}`, entry = accounts.get(key) ?? { picks: [], names: [] };
    entry.picks.push(p); entry.names.push(name); accounts.set(key, entry);
    for (const mode of ['rw', 'ro', 'text'] as const) rows.set(transportName(p, mode), p);
  }
  const mainPick = main && Object.hasOwn(seats, main)
    ? resolveName(store, main, 'main')?.pick ?? parsePickKey(main) ?? rows.get(main) : undefined;
  const chat = new Set<string>(), lead = new Set<string>(), dispatch = new Set<string>();
  for (const [key, { picks, names }] of accounts) {
    const saved = store.prepare('SELECT value FROM agent_choice WHERE key=?').get(`default:${key}`)?.value;
    const savedName = typeof saved === 'string' ? `${key}:${saved}` : undefined;
    const onMain = mainPick && `${mainPick.agent}/${mainPick.account}` === key;
    // Without a saved default: the first model, on its own default tier when it has one, so the row
    // keeps its name when tiers are added to the model and its tiers are picked under it.
    const first = picks.findIndex(p => p.model === picks[0]!.model && p.effort === undefined);
    const chosen = savedName ? names.indexOf(savedName) : -1, index = chosen >= 0 ? chosen : Math.max(first, 0);
    const pick = onMain ? mainPick : picks[index]!;
    const name = onMain ? main! : names[index]!;
    if (seats[name]!.canMain) chat.add(name);
    if (seats[name]!.canLead || seats[name]!.canMain) lead.add(name);
    if (seats[name]!.adapter === 'native-api' || seats[name]!.adapter === 'agy') continue; // Leads and chats; never handed a job through aiw.
    const row = (['rw', 'ro', 'text'] as const).map(mode => transportName(pick, mode)).find(row => Object.hasOwn(seats, row));
    dispatch.add(row ?? pickKey(pick));
  }
  const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(r => String(r.target)));
  const paused = (p: Pick) => [`agent:${p.agent}`, `account:${p.agent}/${p.account}`, `model:${pickKey(p)}`,
    `model:${pickKey({ ...p, effort: undefined })}`].some(key => pauses.has(key))
    || !!config.agents?.[p.agent]?.accounts[p.account]?.credential && config.accounts?.[config.agents[p.agent]!.accounts[p.account]!.credential!]?.disabled === true;
  const unique = (names: Set<string>) => {
    const seen = new Set<string>();
    const sorted = [...names].sort((a, b) => Number(seats[a]?.adapter === 'native-api') - Number(seats[b]?.adapter === 'native-api'));
    for (const name of sorted) {
      const p = resolveName(store, name, 'main')?.pick ?? rows.get(name);
      const def = p && config.agents?.[p.agent], account = p && def?.accounts[p.account];
      const identity = p && def && account ? accountIdentity(p.agent, p.account, def, account, config.accounts) : name;
      const key = p ? `${identity}:${Number(paused(p))}` : identity;
      if (seen.has(key)) names.delete(name); else seen.add(key);
    }
  };
  unique(lead); // Dispatch keeps each tool's account row, including independently paused tools.
  if (main && Object.hasOwn(seats, main)) chat.add(main);
  return { main: chat, lead, dispatch };
}

// What a menu row says before its tier: the label without the tool's name in
// front, which every account of one tool shares ("Claude 订阅 · Fable 5.2").
export function offeredShort(label: string): string {
  const [, ...rest] = label.split(' · ');
  return rest.length ? rest.join(' · ') : label;
}
