// Identity is a digest of references, never the credential returned by them.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { normalize } from 'node:path';
import type { Config } from '../config/index.ts';
import type { AccountDef, AgentDef, Catalog, Pick } from './types.ts';

const expand = (s: string) => s === '~' ? homedir() : s.startsWith('~/') ? homedir() + s.slice(1) : s;
const path = (s: string) => normalize(expand(s)).replace(/\/$/, '');
const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)])) : v;
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
export function accountIdentity(agent: string, id: string, def: AgentDef, a: AccountDef, credentials?: Config['accounts']): string {
  const own = () => digest(['account', agent, id]);
  if (a.endpoint || a.freeOnly !== undefined) return own();
  const credential = a.credential ? credentials?.[a.credential] : undefined;
  if (a.credential && !credential) return own();
  const inline = a.run?.account && 'api' in a.run.account ? a.run.account.api : undefined;
  // Explicit API credentials override inline run fields, as in aiw-table.
  if (def.runner === 'agy') return 'local:agy';
  const api = credential?.kind === 'api' || credential?.kind === 'native-api' ? credential
    : inline ? { baseUrl: inline.base_url, apiKeyCommand: inline.key_command } : undefined;
  if (api) return digest(['api', expand(api.baseUrl).replace(/\/+$/, ''), api.apiKeyCommand.map(expand)]);
  const family = credential?.kind === 'claude' ? 'claude' : credential?.kind === 'chatgpt' ? 'codex'
    : !credential && a.cost === 'subscription' && ['claude', 'codex'].includes(def.runner) ? def.runner : undefined;
  if (!family) {
    const template = a.run?.template ?? def.template ?? (def.runner === 'claude' ? 'claude-code' : def.runner === 'codex' ? 'codex' : undefined);
    // Same tool recipe, with no auth overrides: the tool owns one default login.
    // Unknown environment overrides may affect auth; do not inspect their values or guess equivalence.
    if (!a.credential && !a.run?.account && !Object.keys(a.run?.env ?? {}).length && template && def.runner !== 'native-api') {
      const { template: _template, env, ...run } = a.run ?? {};
      return digest(['tool-login', def.runner, template, { ...run, ...(Object.keys(env ?? {}).length ? { env } : {}) }]);
    }
    return own();
  }
  const home = credential?.kind === 'chatgpt' && credential.home ? credential.home
    : a.run?.account && 'codex_home' in a.run.account ? a.run.account.codex_home
      : a.run?.env?.[family === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'];
  const defaultHome = family === 'codex' ? '~/.codex' : '~/.claude';
  // An unresolved environment reference is still distinct from the default login.
  return digest(['login', family, path(home ?? defaultHome)]);
}
export const costRank = { free: 0, subscription: 1, credits: 2, metered: 3 };
export function identityCosts(cat: Catalog, credentials?: Config['accounts']): Map<string, AccountDef['cost']> {
  const costs = new Map<string, AccountDef['cost']>();
  for (const [agent, def] of Object.entries(cat)) for (const [id, a] of Object.entries(def.accounts)) {
    const key = accountIdentity(agent, id, def, a, credentials), old = costs.get(key);
    if (!old || costRank[a.cost] > costRank[old]) costs.set(key, a.cost);
  }
  return costs;
}
export function resolveAccountPick(cat: Catalog, p: Pick): Pick {
  const accounts = cat[p.agent]?.accounts;
  if (!accounts || accounts[p.account]) return p;
  const canonical = Object.entries(accounts).find(([, a]) => a.aliases?.includes(p.account));
  return canonical ? { ...p, account: canonical[0] as Pick['account'] } : p;
}
