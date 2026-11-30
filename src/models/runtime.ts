// Live model facts belong to the Store/config of one computer, never a global account cache.
import { dirname } from 'node:path';
import { readConfig, type Config } from '../config/index.ts';
import type { Catalog } from '../agents/types.ts';
import type { Binding, Offer, Shelved, Source } from './types.ts';
import type { Store } from '../store/index.ts';
import { currentPausedSeats } from '../team/context.ts';
import { activeSeats } from '../agents/compat.ts';
import { pickKey } from '../agents/catalog.ts';
import { bindingOffers, bindingSources, localBindings, localShelf } from './bindings.ts';
import { displayCatalog } from '../agents/page.ts';
import { codexContextWindow } from './context-window.ts';
import { codexHome } from '../config/accounts.ts';
import type { ComputerStatus } from '../computers/types.ts';

// `shelf`: what Settings lists here that New task cannot run here, greyed in this computer's pickers only.
export function liveModels(store: Store, home = dirname(store.attachmentsDir), status?: ComputerStatus): { catalog: Catalog; accounts: Config['accounts']; bindings: Binding[]; offers: Offer[]; shelf: Shelved[]; sources: Record<string, Source[]>; makerOf: (binding: Binding) => string | null } {
  let config: Config;
  try { config = readConfig(home); } catch { return { catalog: {}, accounts: undefined, bindings: [], offers: [], shelf: [], sources: {}, makerOf: () => null }; }
  const catalog = config.agents ?? {}, seats = activeSeats(store, catalog);
  const off = currentPausedSeats(store, seats);
  const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(r => String(r.target)));
  const paused = (pick: import('../agents/types.ts').Pick) => {
    const key = pickKey(pick);
    return off.has(key) || pauses.has(`agent:${pick.agent}`) || pauses.has(`account:${pick.agent}/${pick.account}`) || pauses.has(`model:${key}`) || pauses.has(`model:${pickKey({ ...pick, effort: undefined })}`);
  };
  const ready = (runner: string) => !status || runner === 'native-api' || status.agents.some(a => a.kind === runner && a.ready === true);
  const bindings = localBindings(catalog, { accounts: config.accounts,
    available: pick => !!seats[pickKey(pick)]?.canLead && !paused(pick) && ready(catalog[pick.agent]!.runner) });
  // Names as Settings shows them (displayCatalog); the catalog itself stays as configured.
  const display = displayCatalog(catalog);
  return { catalog, accounts: config.accounts, bindings, makerOf: (b: import('./types.ts').Binding) => catalog[b.pick.agent]?.accounts[b.pick.account]?.models.find(m => m.id === b.pick.model)?.maker ?? b.selection.model.ns,
    offers: bindingOffers(bindings, display, contextOf(catalog, config.accounts)), shelf: localShelf(display, bindings, { accounts: config.accounts, paused, ready }),
    sources: bindingSources(bindings, display, config.accounts) };
}

// A Codex sign-in's own catalog says its models' context (context-window.ts); a key through a relay, or any other tool, says nothing.
function contextOf(catalog: Catalog, accounts: Config['accounts']) {
  return (b: Binding): number | null => {
    if (catalog[b.pick.agent]?.runner !== 'codex') return null;
    const name = catalog[b.pick.agent]!.accounts[b.pick.account]?.credential, account = name ? accounts?.[name] : undefined;
    if (account && account.kind !== 'chatgpt') return null;
    try { return codexContextWindow(codexHome(account?.kind === 'chatgpt' ? account.home : undefined), b.pick.model); } catch { return null; }
  };
}
