import { homedir } from 'node:os';
import { join } from 'node:path';
import { codexSubscriptionIdentity } from './subscription-identity.ts';
import { readRaw } from '../setup/account.ts';
import { accountsView } from '../setup/account.ts';
import { detectLocalClis, type LocalCli } from '../setup/local-cli.ts';
import type { ComputerRow } from '../computers/directory.ts';
export type Subscription = { kind: 'claude' | 'chatgpt'; account: string; label: string; signedIn: boolean; identity?: string };
export type Elsewhere = { computer: string; identity?: string; localAccount?: string; kind: Subscription['kind']; label: string; here: 'missing' | 'signed-out' | 'signed-in' };
const labelOf = (kind: Subscription['kind']) => kind === 'claude' ? 'Claude' : 'ChatGPT';
export function subscriptionSummary(accounts: ReturnType<typeof accountsView>['accounts'], clis: LocalCli[], identities = new Map<string, string>()): Subscription[] {
  const result: Subscription[] = accounts.filter(a => a.kind === 'claude' || a.kind === 'chatgpt').map(a => ({
    kind: a.kind as Subscription['kind'], account: a.name, label: labelOf(a.kind as Subscription['kind']),
    ...(identities.has(a.name) ? { identity: identities.get(a.name) } : {}),
    signedIn: a.kind === 'claude' || a.local ? clis.find(c => c.kind === a.kind)?.signedIn === true : a.signedIn === true,
  }));
  for (const cli of clis) if (cli.kind !== 'agy' && !cli.added && !result.some(s => s.kind === cli.kind) && cli.signedIn === true)
    result.push({ kind: cli.kind, account: '', label: labelOf(cli.kind), signedIn: true,
      ...(cli.kind === 'chatgpt' && identities.has('') ? { identity: identities.get('') } : {}) });
  const unique = new Map<string, Subscription>();
  for (const row of result) {
    const scope = row.identity ?? row.kind;
    if (!unique.has(scope) || row.signedIn) unique.set(scope, row);
  }
  return [...unique.values()];
}
export async function localSubscriptions(home: string): Promise<Subscription[]> {
  const identities = new Map<string, string>();
  for (const [name, account] of Object.entries(readRaw(home).accounts ?? {})) {
    if (account.kind !== 'chatgpt') continue;
    const configured = typeof account.home === 'string' ? account.home : undefined;
    const directory = configured ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
    const identity = codexSubscriptionIdentity(directory.startsWith('~/') ? join(homedir(), directory.slice(2)) : directory);
    if (identity) identities.set(name, identity);
  }
  const login = codexSubscriptionIdentity(process.env.CODEX_HOME ?? join(homedir(), '.codex'));
  if (login) identities.set('', login);
  return subscriptionSummary(accountsView(home).accounts, await detectLocalClis(home), identities);
}
export function elsewhere(local: Subscription[], computers: ComputerRow[], now: number): Elsewhere[] {
  const result = new Map<string, { row: Elsewhere; computers: Set<string> }>();
  for (const row of computers) {
    if (row.mode !== 'peer' || row.error === 'key-changed' || !row.reading || now < row.reading.receivedAt || now - row.reading.receivedAt > 45_000) continue;
    const subscriptions = row.reading.status.subscriptions;
    if (!Array.isArray(subscriptions)) continue;
    for (const remote of subscriptions) {
      if (!remote || !['claude', 'chatgpt'].includes(remote.kind) || remote.signedIn !== true || typeof remote.label !== 'string' || remote.label.length > 200) continue;
      const identity = remote.kind === 'chatgpt' && typeof remote.identity === 'string' && /^[a-f0-9]{64}$/.test(remote.identity)
        ? remote.identity : undefined;
      const here = local.filter(s => s.kind === remote.kind && (!identity || s.identity === identity));
      const signedIn = here.some(s => s.signedIn);
      const scope = identity ?? remote.kind;
      const entry = result.get(scope) ?? { row: { computer: '', kind: remote.kind,
        label: labelOf(remote.kind), ...(identity ? { identity } : {}), ...(here.length === 1 && here[0]!.account ? { localAccount: here[0]!.account } : {}), here: signedIn ? 'signed-in' : here.length ? 'signed-out' : 'missing' },
        computers: new Set<string>() };
      entry.computers.add(row.name);
      result.set(scope, entry);
    }
  }
  return [...result.values()].map(({ row, computers }) => ({ ...row, computer: [...computers].sort().join('、') }));
}
