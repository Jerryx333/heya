import { sourceNoPrivate } from '../security/privacy-state.ts';
import { readFileSync } from 'node:fs';
import type { Config, SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import type { SeatStatus } from '../channels/app/seat-status.ts';
import type { QuotaJson } from '../channels/app/quota.ts';
import { pausedSeats } from './admission.ts';
import type { Cost, Roster, Source } from './types.ts';
import { seatAccount } from '../config/accounts.ts';
import { privacyEnabled } from '../security/outbound.ts';

// Claude Code's own short names for its models (: a task led on "opus" had no maker, so no review could pass the cross-vendor check).
const CLAUDE_ALIAS = /^(opus|sonnet|haiku|fable)(plan)?(\[1m\])?$/;
export function modelMaker(model: string | undefined): string | null {
  if (!model) return null;
  const name = model.toLowerCase().split('/').at(-1)!;
  return [/^(gpt-|o[134](?:-|$)|codex)/.test(name) ? 'openai' : null, /^claude-/.test(name) || CLAUDE_ALIAS.test(name) ? 'anthropic' : null,
    /^deepseek/.test(name) ? 'deepseek' : null, /^(qwen|qmodel)/.test(name) ? 'qwen' : null, /^hy\d/.test(name) ? 'tencent' : null, /^(kimi|moonshot)/.test(name) ? 'moonshot' : null,
    /^glm/.test(name) ? 'zhipu' : null, /^minimax/.test(name) ? 'minimax' : null, /^gemini/.test(name) ? 'google' : null].find(Boolean) ?? null;
}
// The tool a seat without an account is listed under.
export const toolProvider = (name: string, seat: { adapter: string }, aiw: { provider?: unknown }): string =>
  typeof aiw.provider === 'string' ? aiw.provider : seat.adapter === 'aiw' ? name : seat.adapter;
// A tool's quota belongs to its one source: the tool's own, or the account of that vendor.
// When the tool is still listed beside accounts (a local model run through Claude Code),
// the quota read from this Mac's tool is that of the account its own sign-in is; another
// account with seats is another sign-in, and which one is not known (codex-sol 评审).
// With the agent catalog (vendor is the runner) only the accounts on the tool's own login are
// marked own; several of them are that one sign-in, not several accounts.
// Codex's cache is a relay's, its busiest upstream account: no one account's figure ( 需求五),
// so it goes to no account, only to the tool listed on its own.
function quotaSources(roster: Roster, tool: string): Source[] {
  if (tool === 'codex') return roster.sources.filter(source => source.id === 'tool:codex');
  const sources = roster.sources.filter(source => source.id === `tool:${tool}` || source.kind === 'account' && source.vendor === 'claude');
  const own = sources.filter(source => source.own);
  if (own.length) return own;
  // One account or the tool alone, before the catalog (its ids are account:… and tool:…).
  return sources.length === 1 && /^(account|tool):/.test(sources[0]!.id) ? sources : [];
}
type AiwRow = { provider?: string; model?: string; cost?: string; ro_only?: boolean; require_no_tools?: boolean; kind?: string; workspace?: boolean };
export function aiwDefinitions(path?: string): Record<string, AiwRow> {
  if (!path) return {};
  try { const root = JSON.parse(readFileSync(path, 'utf8')); return root.seats && typeof root.seats === 'object' ? root.seats : {}; } catch { return {}; }
}
export function buildRoster(store: Store, config: Pick<Config, 'seats' | 'accounts' | 'aiwConfig' | 'agent'>,
  status: SeatStatus[] = [], quota: QuotaJson[] = [], definitions = aiwDefinitions(config.aiwConfig)): Roster {
  const sources = new Map<string, Source>();
  const prefs = new Map(store.db.prepare('SELECT * FROM source_prefs').all().map(row => [String(row.source), row]));
  for (const [name, account] of Object.entries(config.accounts ?? {})) {
    const id = `account:${name}`, pref = prefs.get(id);
    sources.set(id, { id, label: account.label, kind: 'account', vendor: account.kind, ...(privacyEnabled(store) ? { hostedFree: 'free' in account && !!account.free } : {}),
      trusted: pref?.trusted === 1, noPrivate: sourceNoPrivate(store, id), ...accountBilling(account.kind) });
  }
  const table = { ...config.seats };
  if (!config.seats && config.agent?.account) {
    const agent = config.agent;
    table[agent.account!] = { adapter: agent.kind, label: config.accounts?.[agent.account!]?.label ?? agent.account!, account: agent.account,
      model: agent.model, effort: agent.effort, cost: 'paid', private: true, canMain: true, canLead: true };
  }
  const models = Object.entries(table).map(([name, seat]) => {
    const aiw = definitions[name] ?? {}, owner = seatAccount(seat, config.accounts), account = owner ? config.accounts?.[owner] : undefined;
    const provider = toolProvider(name, seat, aiw);
    const id = owner ? `account:${owner}` : `tool:${provider}`;
    const pref = prefs.get(id);
    if (!sources.has(id)) sources.set(id, { id, label: account?.label ?? provider, kind: account ? 'account' : 'tool', vendor: account?.kind ?? provider,
      trusted: pref?.trusted === 1, noPrivate: sourceNoPrivate(store, id), ...accountBilling(account?.kind) });
    if (owner && !seat.account) sources.get(id)!.own = true;
    const cost = ['free', 'subscription', 'credits', 'metered'].includes(aiw.cost ?? '') ? aiw.cost as Cost
      : seat.cost === 'free' ? 'free' : seat.adapter === 'agy' ? 'subscription' : account?.kind === 'api' || account?.kind === 'native-api' ? 'metered' : account && ['claude', 'chatgpt'].includes(account.kind) ? 'subscription' : null;
    const model = seat.model ?? aiw.model;
    return { seat: name, source: id, maker: modelMaker(model), label: seat.label, cost, ...(privacyEnabled(store) ? { local: !!seat.endpoint } : {}),
      canWrite: aiw.ro_only !== true && aiw.require_no_tools !== true,
      // What aiw turns down for writing (ai_worker.py role_candidate_reason,
      // seat_policy_unavailable): marked read-only, an agent_use seat with no workspace, or an aiw
      // seat this table does not have. For the app's 换一个.
      readOnly: aiw.ro_only === true || aiw.kind === 'agent_use' && aiw.workspace !== true || seat.adapter === 'aiw' && !Object.hasOwn(definitions, name),
      dispatchable: seat.adapter !== 'native-api' && seat.adapter !== 'agy' && (Object.hasOwn(definitions, name) || seat.adapter !== 'claude' && !!config.seats),
      state: status.find(row => row.name === name)?.state ?? 'idle' as const, paused: false };
  });
  const roster: Roster = { sources: [...sources.values()], models };
  for (const source of roster.sources) source.paused = !!store.db.prepare('SELECT 1 FROM pauses WHERE target=?').get(`source:${source.id}`);
  // A quota cache identifies a tool, not one of several accounts. Never copy it to every account.
  for (const item of quota) for (const source of quotaSources(roster, item.name)) { source.quota = item.windows; source.quotaAt = item.at; }
  const paused = pausedSeats(store, roster), legacy = new Set(store.db.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
  for (const model of models) if (paused.has(model.seat) || legacy.has(`seat:${model.seat}`) || legacy.has(`source:${model.source}`)) { model.paused = true; model.state = 'paused'; }
  return roster;
}
export function accountBilling(kind: string | undefined): Pick<Source, 'billing'> {
  return kind === 'claude' || kind === 'chatgpt' ? { billing: 'subscription' } : kind === 'api' || kind === 'native-api' ? { billing: 'metered' } : {};
}
export function withRosterQuota(roster: Roster, quota: QuotaJson[]): Roster {
  for (const item of quota) for (const source of quotaSources(roster, item.name)) { source.quota = item.windows; source.quotaAt = item.at; }
  return roster;
}
// Legacy callers still pass a disabled snapshot while tests/CLI migrate to pauses.
export function rosterForSeats(store: Store, seats?: SeatTable, disabled: ReadonlySet<string> = new Set()): Roster {
  const roster = buildRoster(store, { seats });
  for (const model of roster.models) if (disabled.has(model.seat)) { model.paused = true; model.state = 'paused'; }
  return roster;
}
