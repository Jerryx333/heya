// Settings → AI → 供应商 lists 号s, not the catalog's account entries: several entries
// can name one sign-in (Claude Code's own ~/.claude as 「Claude」「Claude 订阅」「Claude · Opus」, one ChatGPT
// credential twice) and each model has a seat per effort. One item a 号 — the entries with one
// accountIdentity: a login by its home, a key by its base URL and key command — its models once each by
// their stable identity (opus is claude-opus-5-5), the Agents it is used in, how it is paid for, whether it
// is signed in, its quota where it is surely this 号's, and its entries (the App's switch and details).
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Config, SeatTable } from '../config/index.ts';
import type { SeatFault } from '../store/seat-faults.ts';
import { parsePickKey } from './catalog.ts';
import type { Roster } from '../team/types.ts';
import type { QuotaWindow } from '../channels/app/quota.ts';
import { accountIdentity } from './account-identity.ts';
import { codexSubscriptionIdentity } from '../providers/subscription-identity.ts';
import { say } from '../l10n/index.ts';
import { agentLabel } from './accounts.ts';
import { accountNames, knownModelNames } from './pick-label.ts';
import { choiceKey, modelIdentity } from '../models/identity.ts';
import { claudeModelOption } from '../seats/models.ts';
import type { AccountDef, AgentDef, Catalog } from './types.ts';

export type ProviderAccount = {
  // The first entry's source id (agent/account): the details the App opens.
  id: string; label: string;
  billing: 'subscription' | 'metered' | 'free';
  // The /api/accounts name of its credential, when it has one (the App's 重新登录).
  credential?: string;
  agents: { id: string; label: string }[];
  // Its catalog entries (agent/account), the first first; the App's switch pauses them all.
  entries: string[];
  // A Codex sign-in: whether its auth file is there (never read); null where heya cannot tell.
  signedIn: boolean | null;
  paused: boolean;
  quota?: QuotaWindow[]; quotaAt?: number;
  models: { id: string; label: string }[];
  // Its seats whose last job failed (state error), for the App to say why from /api/seats/status.
  failedSeats: string[];
  // The last fault heya met using it, until it answers again or 24 hours pass: 「…· 上次使用时发现」.
  fault?: SeatFault;
};

const expand = (path: string) => path === '~' ? homedir() : path.startsWith('~/') ? homedir() + path.slice(1) : path;
function billing(a: AccountDef, credential: NonNullable<Config['accounts']>[string] | undefined): ProviderAccount['billing'] {
  if (credential) return credential.kind === 'claude' || credential.kind === 'chatgpt' ? 'subscription' : 'metered';
  if (a.run?.account && 'api' in a.run.account) return 'metered';
  return a.cost === 'subscription' ? 'subscription' : a.cost === 'free' ? 'free' : 'metered';
}
// Where a Codex sign-in keeps its auth, as accountIdentity and the accounts page find it.
function codexHome(a: AccountDef, credential: NonNullable<Config['accounts']>[string] | undefined): string {
  const run = a.run?.account;
  const home = credential?.kind === 'chatgpt' && credential.home ? credential.home
    : run && 'codex_home' in run ? run.codex_home : a.run?.env?.CODEX_HOME;
  return expand(home ?? process.env.CODEX_HOME ?? join(homedir(), '.codex'));
}

// `fault`: the last fault of any of these catalog entries (agent/account), as team-routes folds the seats' faults.
export function providerAccounts(cat: Catalog, credentials: Config['accounts'], roster: Roster, state: (seat: string) => string,
  fault: (entries: string[]) => SeatFault | undefined = () => undefined): ProviderAccount[] {
  type Entry = { agent: string; id: string; def: AgentDef; a: AccountDef };
  const groups = new Map<string, Entry[]>(), known = knownModelNames(cat);
  for (const [agent, def] of Object.entries(cat)) for (const [id, a] of Object.entries(def.accounts)) {
    const credential = a.credential ? credentials?.[a.credential] : undefined;
    const subscription = billing(a, credential) === 'subscription';
    let key = accountIdentity(agent, id, def, a, credentials);
    if (subscription && (credential?.kind === 'claude' || def.runner === 'claude')) key = 'subscription:claude';
    if (subscription && (credential?.kind === 'chatgpt' || def.runner === 'codex'))
      key = `subscription:chatgpt:${codexSubscriptionIdentity(codexHome(a, credential)) ?? ''}`;
    groups.set(key, [...groups.get(key) ?? [], { agent, id, def, a }]);
  }
  return [...groups.values()].map(group => {
    // The one carrying a credential names the 号 (「Claude 订阅」, not the entry 「Claude」).
    const entries = [...group.filter(e => e.a.credential), ...group.filter(e => !e.a.credential)];
    const signedIn = (e: Entry) => {
      const credential = e.a.credential ? credentials?.[e.a.credential] : undefined;
      return e.def.runner === 'codex' && billing(e.a, credential) === 'subscription'
        && existsSync(join(codexHome(e.a, credential), 'auth.json'));
    };
    if (entries.length > 1 && !signedIn(entries[0]!)) {
      const logged = entries.findIndex(signedIn);
      if (logged > 0) entries.unshift(...entries.splice(logged, 1));
    }
    const first = entries[0]!, credential = first.a.credential ? credentials?.[first.a.credential] : undefined;
    const ids = entries.map(e => `${e.agent}/${e.id}`), sources = roster.sources.filter(s => ids.includes(s.id));
    const models = new Map<string, { id: string; label: string; exact: boolean }>();
    // Named once each, as the 分工 page names them (pick-label.ts): no raw id where the account's label gives a name.
    const named = (e: Entry) => accountNames(agentLabel(e.def), e.a.label, e.a.models.map(m => m.label), known);
    for (const e of entries) for (const m of e.a.models) {
      // 「xhz/sn-sensenova-6-8-flash」 beside 「sn-sensenova-6-8-flash」: one model by its source's raw id, listed once.
      if (m.id.includes('/') && e.a.models.some(o => o.id === m.id.split('/').at(-1))) continue;
      const identity = modelIdentity(m, e.a, e.def, credentials ?? {});
      const key = identity ? choiceKey(identity) : `${e.agent}/${e.id}:${m.id}`, id = identity?.id ?? m.id;
      const known = models.get(key), exact = m.id === id, label = named(e).model(m.label);
      if (!known) models.set(key, { id, label: exact ? label : claudeModelOption(id)?.label ?? label, exact });
      else if (exact && !known.exact) models.set(key, { id, label, exact });
    }
    const quoted = sources.find(s => s.quota);
    const how = billing(first.a, credential);
    const codex = how === 'subscription' && first.def.runner === 'codex';
    const label = how === 'subscription' && (first.def.runner === 'claude' || credential?.kind === 'claude') ? say().accountKindClaude
      : codex || credential?.kind === 'chatgpt' ? say().accountKindChatgpt : credential?.label || named(first).provider;
    return { id: ids[0]!, label, billing: how, ...(first.a.credential ? { credential: first.a.credential } : {}),
      agents: [...new Map(entries.map(e => [e.agent, { id: e.agent, label: agentLabel(e.def) }])).values()], entries: ids,
      signedIn: codex ? existsSync(join(codexHome(first.a, credential), 'auth.json')) : null,
      paused: sources.length > 0 && sources.every(s => s.paused),
      ...(quoted ? { quota: quoted.quota, quotaAt: quoted.quotaAt } : {}),
      models: [...models.values()].map(({ id, label }) => ({ id, label })),
      failedSeats: roster.models.filter(m => ids.includes(m.source) && !m.compatibilityOnly && state(m.seat) === 'error').map(m => m.seat),
      ...(() => { const f = fault(ids); return f ? { fault: f } : {}; })() };
  });
}

// The faults of the seats (store/seat-faults.ts) by the catalog entry each seat is (its `source` pick, agents/compat.ts):
// for a 号's entries, the latest — unless one of its seats answered since (「这个号下次用成功就清掉」: any seat of
// the 号, not only the one that failed). A seat the table no longer has says nothing.
export function entryFaults(faults: Map<string, SeatFault>, answers: Map<string, number>, seats: SeatTable | undefined): (entries: string[]) => SeatFault | undefined {
  const fault = new Map<string, SeatFault>(), answered = new Map<string, number>();
  const entryOf = (seat: string) => {
    const p = seats?.[seat]?.source ? parsePickKey(seats[seat]!.source!) : null;
    return p ? `${p.agent}/${p.account}` : undefined;
  };
  for (const [seat, f] of faults) {
    const entry = entryOf(seat), known = entry === undefined ? undefined : fault.get(entry);
    if (entry !== undefined && (!known || f.at > known.at)) fault.set(entry, f);
  }
  for (const [seat, at] of answers) {
    const entry = entryOf(seat);
    if (entry !== undefined && at > (answered.get(entry) ?? -Infinity)) answered.set(entry, at);
  }
  return entries => {
    const last = entries.map(e => fault.get(e)).filter((f): f is SeatFault => !!f).sort((a, b) => b.at - a.at)[0];
    return last && !entries.some(e => (answered.get(e) ?? -Infinity) > last.at) ? last : undefined;
  };
}

// Before the catalog: each account source is its own 号; its models are its seats' labels, once each.
export function legacyProviderAccounts(roster: Roster, state: (seat: string) => string): ProviderAccount[] {
  return roster.sources.filter(s => s.kind === 'account').map(s => {
    const seats = roster.models.filter(m => m.source === s.id && !m.compatibilityOnly);
    return { id: s.id, label: s.label, billing: s.billing ?? 'metered', agents: [], entries: [s.id], signedIn: null, paused: !!s.paused,
      ...(s.quota ? { quota: s.quota, quotaAt: s.quotaAt } : {}),
      models: [...new Set(seats.map(m => m.label))].map(label => ({ id: label, label })),
      failedSeats: seats.filter(m => state(m.seat) === 'error').map(m => m.seat) };
  });
}
