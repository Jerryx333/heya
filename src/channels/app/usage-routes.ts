// GET /app/usage ( ⑤a, docs/app-api.md「用量」): the Usage page, one row per subscription
// account with every window there is to read, and the balances of the pay-as-you-go providers
// in Heya. The seats' and the AI page's quota stay the weekly share only.
// Only percentages, reset times and balance strings leave: no e-mail, key or error text.
import { homedir } from 'node:os';
import type { AppChannel } from './index.ts';
import type { AppResponse } from './http.ts';
import { claudeUsage, QUOTA_MAX_AGE, window, type UsageRead, type UsageWindow } from './quota.ts';
import { refreshAgyQuota } from '../../agent/runners/agy-quota.ts';
import { agyQuotas } from '../../store/agy-quota.ts';
import { codexQuotas } from '../../store/codex-quota.ts';
import { codexHome } from '../../config/accounts.ts';
import { heyaHome, readConfig, type Config } from '../../config/index.ts';
import { say } from '../../l10n/index.ts';

export type UsageAccount = { account: string; kind: 'claude' | 'chatgpt' | 'agy'; label: string; plan: string | null; at: number; windows: UsageWindow[] };
export type UsageBalance = { provider: string; label: string; balance: string | null; error: null | 'unreadable' | 'unsupported'; at: number | null };
export type BalanceSource = { balances(timeoutMs: number): Promise<Array<{ provider: string; label: string; balance: string; error?: string; at?: string }> | undefined> };

// A cache older than this is read again in the background; a read is killed after 30 s.
export const BALANCE_STALE_MS = 10 * 60_000;
const BALANCE_TIMEOUT_MS = 30_000;

// API providers' balances, kept between requests: a request answers with what is kept and, when that
// is old, starts one read (never two at once). A failed read keeps the providers as「读不到」.
export class BalanceCache {
  private rows: UsageBalance[] = [];
  private startedAt: number | undefined;
  private running: Promise<void> | undefined;
  private readonly source: BalanceSource | undefined;
  private readonly now: () => number;
  constructor(source: BalanceSource | undefined, now: () => number) { this.source = source; this.now = now; }
  read(): UsageBalance[] {
    const now = this.now();
    if (!this.running && (this.startedAt === undefined || now - this.startedAt >= BALANCE_STALE_MS || now < this.startedAt)) this.start(now);
    return this.rows;
  }
  // A read is under way (the page's first open answers before it ends; Heya asks again soon).
  reading(): boolean { return this.running !== undefined; }
  /** The read under way, if any (tests). */
  settled(): Promise<void> { return this.running ?? Promise.resolve(); }
  private start(now: number) {
    this.startedAt = now;
    if (!this.source) return;
    this.running = this.source.balances(BALANCE_TIMEOUT_MS).then(rows => {
      const at = this.now();
      this.rows = (rows ?? []).map(row => {
        const stamp = row.at === undefined ? NaN : Date.parse(row.at);
        return { provider: row.provider, label: row.label, balance: row.error ? null : row.balance, error: row.error === 'unsupported' ? 'unsupported' as const : row.error ? 'unreadable' as const : null,
          at: Number.isFinite(stamp) ? stamp : at };
      });
    }, () => { this.rows = this.rows.map(row => ({ ...row, balance: null, error: 'unreadable' as const })); })
      .finally(() => { this.running = undefined; });
  }
}
const caches = new WeakMap<AppChannel, BalanceCache>();
export function balanceCache(app: AppChannel): BalanceCache {
  let cache = caches.get(app);
  if (!cache) caches.set(app, cache = new BalanceCache(app.options.providers, () => app.now()));
  return cache;
}

const expand = (path: string) => path === '~' ? homedir() : path.startsWith('~/') ? homedir() + path.slice(1) : path;
// Each ChatGPT sign-in's home (real path) → its account in the catalog (or the accounts list) and
// the name the owner gave it. Codex's own home with no account named for it is「codex」, unnamed.
export function chatgptAccounts(config: Pick<Config, 'accounts' | 'agents'>): Map<string, { account: string; label: string | null }> {
  const out = new Map<string, { account: string; label: string | null }>();
  const credentials = config.accounts ?? {};
  for (const def of Object.values(config.agents ?? {})) {
    if (def.runner !== 'codex') continue;
    for (const [id, account] of Object.entries(def.accounts)) {
      const credential = account.credential ? credentials[account.credential] : undefined;
      if (account.endpoint || account.freeOnly !== undefined || (account.credential && credential?.kind !== 'chatgpt')) continue;
      const run = account.run?.account;
      if (run && 'api' in run) continue;
      if (!credential && account.cost !== 'subscription') continue;
      const home = credential?.kind === 'chatgpt' && credential.home ? credential.home : run && 'codex_home' in run ? expand(run.codex_home)
        : account.run?.env?.CODEX_HOME === undefined ? undefined : expand(account.run.env.CODEX_HOME);
      if (home !== undefined && !home.startsWith('/')) continue;
      const key = codexHome(home);
      if (!out.has(key)) out.set(key, { account: id, label: account.label });
    }
  }
  for (const [name, account] of Object.entries(credentials)) {
    if (account.kind !== 'chatgpt') continue;
    const key = codexHome(account.home);
    if (!out.has(key)) out.set(key, { account: name, label: account.label });
  }
  const own = codexHome(undefined);
  if (!out.has(own)) out.set(own, { account: 'codex', label: null });
  return out;
}

function chatgptLabel(label: string | null): string {
  const kind = say().accountKindChatgpt;
  return !label || label.startsWith(kind) ? label ?? kind : `${kind} · ${label}`;
}

const agyAttempt = new WeakMap<AppChannel, number>();

export function usageJson(app: AppChannel): { accounts: UsageAccount[]; balances: UsageBalance[]; balancesReading: boolean } {
  const now = app.now();
  let config: Pick<Config, 'accounts' | 'agents'> = {};
  try { config = readConfig(app.options.aiwConfig?.home ?? app.options.toolkitHome ?? heyaHome()); } catch { /* Accounts unnamed. */ }
  const accounts: UsageAccount[] = [];
  const claude: UsageRead | undefined = app.quota ? app.quota.claudeUsage(now) : claudeUsage(undefined, app.options.claudeLimits, now);
  if (claude) {
    const name = Object.entries(config.accounts ?? {}).find(([, account]) => account.kind === 'claude')?.[0] ?? 'claude';
    accounts.push({ account: name, kind: 'claude', label: say().accountKindClaude, plan: null, at: claude.at, windows: claude.windows });
  }
  // In the order the catalog (then the accounts list) names them.
  const homes = chatgptAccounts(config), order = [...homes.keys()], chatgpt: Array<UsageAccount & { rank: number }> = [];
  for (const row of codexQuotas(app.store.db)) {
    const owner = homes.get(row.home);
    if (!owner || now - row.at > QUOTA_MAX_AGE) continue;
    const windows = row.windows.flatMap(found => window(found.window, found.used, found.resetsAt, now)).map(found => ({ ...found, model: null }));
    if (windows.length) chatgpt.push({ account: owner.account, kind: 'chatgpt', label: chatgptLabel(owner.label), plan: row.plan, at: row.at, windows, rank: order.indexOf(row.home) });
  }
  accounts.push(...chatgpt.sort((a, b) => a.rank - b.rank).map(({ rank: _, ...row }) => row));
  const agy = Object.values(config.agents ?? {}).find(def => def.runner === 'agy');
  if (agy) {
    const rows = agyQuotas(app.store.db, 'agy');
    const at = Math.max(0, ...rows.map(row => row.fetched_at));
    const previous = agyAttempt.get(app);
    if (previous === undefined || now - previous >= BALANCE_STALE_MS) {
      agyAttempt.set(app, now);
      if (!at || now - at >= BALANCE_STALE_MS) void refreshAgyQuota(app.store, 'agy').catch(() => {});
    }
    if (at && now - at <= QUOTA_MAX_AGE) accounts.push({
      account: Object.keys(agy.accounts)[0] ?? 'agy', kind: 'agy', label: agy.label, plan: null, at,
      windows: rows.filter(row => row.fetched_at === at).map(row => ({
        window: row.window === 'weekly' ? 'week' : '5h', model: row.bucket,
        used: (1 - row.remaining) * 100, remaining: row.remaining, resetsAt: row.reset_at,
      })),
    });
  }
  const balances = balanceCache(app);
  return { accounts, balances: balances.read(), balancesReading: balances.reading() };
}

export function usageRequest(app: AppChannel, response: AppResponse): void {
  response.json(200, usageJson(app));
}
