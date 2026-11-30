import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { seatAccount, accountAgent } from '../config/accounts.ts';
import type { Seat, Effort } from '../config/index.ts';
import { modelMaker, toolProvider } from '../team/roster.ts';
import { applySeatModelRows } from '../seats/models.ts';
import { legacySeatModels } from './migration-tables.ts';
import type { Store } from '../store/index.ts';
import type { AccountDef, AgentDef, AiwRunFields, Catalog, Pick, Mode } from './types.ts';
import { catalogCapabilities, efforts, object, pickKey, validateRun, ID } from './catalog.ts';
import type { Alias, LegacyConfig, MigrationReport } from './migration-types.ts';
import type { AiwConfig, AiwDefinition } from './aiw-input.ts';

const slug = (s: string): string => {
  if (ID.test(s)) return s;
  return `${s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 20) || 'account'}-${createHash('sha256').update(s).digest('hex').slice(0, 8)}`;
};
const NATIVE_AGENT = 'claude-api';
const native = (row: AiwDefinition): 'claude' | 'codex' | undefined => row.adapter === 'codex' ? 'codex'
  : row.adapter === 'claude' || row.bin_env === 'CLAUDE_BIN' || row.bin && basename(row.bin) === 'claude' ? 'claude' : undefined;
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : object(value) ? `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}` : JSON.stringify(value) ?? 'null';
function tool(name: string, seat: Seat | undefined, row: AiwDefinition): { id: string; runner: AgentDef['runner']; template?: string } {
  const runner = seat && seat.adapter !== 'aiw' ? seat.adapter : native(row);
  if (runner) return { id: runner === 'claude' ? 'claude-code' : runner === 'native-api' ? NATIVE_AGENT : runner, runner };
  const provider = typeof row.provider === 'string' ? row.provider : typeof row.adapter === 'string' ? row.adapter : name;
  const id = provider === 'workbuddy-cn' || provider === 'workbuddy' ? 'workbuddy'
    : provider === 'qoduck' || provider === 'qoder' ? 'qoder' : provider === 'qwen' ? 'qwen-code'
    // Only chat apps driven through agent-use are apps; pi, OpenCode and the like are CLIs run through it ( dry-run).
    : APPS.has(provider.replace(/-app$/, '')) ? `${provider.replace(/-app$/, '')}-app` : provider.replace(/-app$/, '');
  return { id: slug(id), runner: 'aiw', template: slug(row.kind === 'agent_use' ? 'agent-use' : id) };
}
const APPS = new Set(['doubao', 'qianwen']);
// An account with no credential behind it is named by aiw's own description, up to its note in brackets,
// not by a hashed id ( dry-run showed chatgpt-72f6ed42).
function accountLabel(row: AiwDefinition, fallback: string): string {
  const text = typeof row.label === 'string' ? row.label.split(/[（(]/)[0]!.trim() : '';
  return text && [...text].length <= 40 ? text : fallback;
}
const labels: Record<string, string> = { 'claude-code': 'Claude Code', [NATIVE_AGENT]: 'Heya 直连', codex: 'Codex', pi: 'pi', workbuddy: 'WorkBuddy', qoder: 'Qoder', opencode: 'OpenCode',
  'qwen-code': 'Qwen Code', 'doubao-app': '豆包 App', 'qianwen-app': '千问 App' };
function runFields(row: AiwDefinition): AiwRunFields | undefined {
  const out: Record<string, unknown> = {};
  for (const key of ['provider', 'workspace', 'bin_env', 'free_guard', 'expects_credits', 'require_no_tools', 'local_only', 'max_concurrency', 'account']) if (row[key] !== undefined) out[key] = row[key];
  // Inline values are not copied. Only explicit environment references survive.
  if (object(row.env)) {
    const refs = Object.fromEntries(Object.entries(row.env).filter(([k, v]) => /^[A-Z_][A-Z0-9_]*$/.test(k) && typeof v === 'string' && /^\$\{[A-Z_][A-Z0-9_]*\}$/.test(v)));
    if (Object.keys(refs).length) out.env = refs;
  }
  validateRun(out); return Object.keys(out).length ? out as AiwRunFields : undefined;
}
function credentialFor(seat: Seat | undefined, row: AiwDefinition, config: LegacyConfig, runner: AgentDef['runner']): string | undefined {
  if (!object(row.account)) return seat ? seatAccount(seat, config.accounts) : undefined;
  const reference = row.account;
  // Entire credential reference must match; a shared domain/model is never identity.
  return Object.entries(config.accounts ?? {}).find(([, a]) => {
    if (accountAgent(a) !== runner) return false;
    if ('codex_home' in reference) return a.kind === 'chatgpt' && a.home === (row.account as Record<string, unknown>).codex_home;
    const api = (row.account as Record<string, unknown>).api;
    return a.kind === 'api' && object(api) && api.base_url === a.baseUrl && isDeepStrictEqual(api.key_command, a.apiKeyCommand) && api.small_model === a.smallModel;
  })?.[0];
}
export function migrationCatalog(store: Store, config: LegacyConfig, aiw: AiwConfig): {
  catalog: Catalog; aliases: Alias[]; differences: MigrationReport['differences']; sources: Map<string, Set<string>>; missing: Set<string>;
} {
  const seats = structuredClone(config.seats ?? {});
  if (!Object.keys(seats).length && config.agent) {
    const a = config.agent, name = a.seat ?? a.account ?? a.kind;
    seats[name] = { adapter: a.kind, label: name, model: a.model, effort: a.effort, account: a.account,
      cost: 'paid', private: true, canMain: true, canLead: true };
  }
  applySeatModelRows(seats, legacySeatModels(store));
  const catalog: Catalog = Object.create(null), aliases: Alias[] = [], differences: MigrationReport['differences'] = [];
  const readonly = new Set<string>(), disabled = new Set<string>(), sources = new Map<string, Set<string>>(), missing = new Set<string>();
  const identityAccounts = new Map<string, string>();
  const addSource = (source: string, target: string) => { const set = sources.get(source) ?? new Set(); set.add(target); sources.set(source, set); };
  function add(name: string, seat: Seat | undefined, row: AiwDefinition, model: string | undefined, effort: string | undefined): Pick | undefined {
    if (!model) { missing.add(name); return; }
    const info = tool(name, seat, row), credential = credentialFor(seat, row, config, info.runner), cred = credential ? config.accounts?.[credential] : undefined;
    const executionTemplate = typeof row.template === 'string' ? row.template : info.template ?? (info.runner === 'claude' ? 'claude-code' : info.runner);
    // The native runtime has no aiw recipe: its account carries the credential and nothing to run.
    const run = info.runner === 'native-api' ? undefined : { ...runFields({ ...row, ...(credential ? { account: undefined } : {}) }), template: executionTemplate };
    // Same native tool's default sign-in is one account. Other unlabelled connections
    // remain distinct unless their full explicit account reference is identical.
    const identity = credential ? `credential:${credential}` : row.account ? `aiw:${JSON.stringify(row.account)}`
      : info.runner !== 'aiw' && !seat?.endpoint && seat?.cost !== 'free' && !run?.env ? 'local-sign-in' : `seat:${name}`;
    const connection = canonical({ run, endpoint: seat?.endpoint ?? row.endpoint, freeOnly: row.free_only === true });
    const key = `${info.id}/${identity}/${connection}`;
    let account = identityAccounts.get(key);
    if (!account) {
      account = credential ?? (identity === 'local-sign-in' ? info.runner === 'claude' ? 'claude' : 'chatgpt' : slug(name));
      const taken = new Set([...identityAccounts].filter(([k]) => k.startsWith(`${info.id}/`)).map(([, id]) => id));
      if (taken.has(account)) account = slug(`${account}-${createHash('sha256').update(`${identity}/${connection}`).digest('hex').slice(0, 8)}`);
      identityAccounts.set(key, account);
    }
    const agent = catalog[info.id] ??= { label: labels[info.id] ?? info.id, runner: info.runner, ...(info.template ? { template: info.template } : {}), accounts: Object.create(null) };
    const cost = ['subscription', 'metered', 'credits', 'free'].includes(String(row.cost)) ? row.cost as AccountDef['cost']
      // aiw rows often only say it in the description ("…走 Claude API 月度额度").
      : seat?.cost === 'free' ? 'free' : /额度|credits/i.test(String(row.label ?? '')) ? 'credits' : cred?.kind === 'api' || info.runner === 'native-api' ? 'metered' : info.runner !== 'aiw' ? 'subscription' : 'metered';
    const a = agent.accounts[account] ??= { label: cred?.label ?? accountLabel(row, account), ...(credential ? { credential } : {}), cost,
      private: seat?.private === true, ...(row.free_only === true ? { freeOnly: true } : {}), ...(seat?.endpoint || object(row.endpoint) ? { endpoint: seat?.endpoint ?? row.endpoint as AccountDef['endpoint'] } : {}), models: [], ...(run ? { run } : {}) };
    if (cred?.kind === 'api' && cred.free === 'xhz' || seat?.adapter === 'aiw' && seat.short === '小浣熊') a.modelSource = 'xhz';
    else if (seat && !seat.models && !seat.endpoint && info.runner !== 'aiw' && info.runner !== 'native-api'
      && (cred?.kind !== 'api' || /^(claude-|gpt-|o[134](?:-|$)|codex)/.test(model.split('/').at(-1)!))) a.modelSource = info.runner;
    // Merging models never widens an account's privacy ceiling.
    a.private &&= seat?.private === true;
    const selected = seat?.models?.find(m => m.id === model);
    const tier = efforts.includes(effort as Effort) ? effort as Effort : undefined;
    const options = [{ id: model, label: selected?.label ?? (model === '@default' ? '工具默认' : model), ...selected, ...(tier ? { defaultEffort: tier } : {}) }, ...(seat?.models ?? [])];
    for (const m of options) if (!a.models.some(old => old.id === m.id)) {
      const maker = seat?.maker ?? modelMaker(m.id);
      a.models.push({ ...m, ...(maker ? { maker } : {}) });
    }
    const selectedModel = a.models.find(m => m.id === model)!;
    if (!tier) selectedModel.allowDefaultEffort = true;
    if (tier) {
      selectedModel.efforts = efforts.filter(e => e === tier || selectedModel.efforts?.includes(e));
    }
    const pick = { agent: info.id, account, model, ...(tier ? { effort: tier } : {}) } as Pick;
    if (Array.isArray(row.argv_ro) && row.argv_ro.length > 0 || row.kind === 'agent_use') readonly.add(pickKey(pick));
    if (cred?.disabled) disabled.add(`${info.id}/${account}`);
    const source = credential ? `account:${credential}` : `tool:${toolProvider(name, seat ?? { adapter: 'aiw' }, row)}`;
    addSource(source, `${info.id}/${account}`);
    return pick;
  }
  for (const name of [...new Set([...Object.keys(seats), ...Object.keys(aiw.seats)])].sort()) {
    const seat = seats[name], row = aiw.seats[name] ?? {};
    const heya = seat && add(name, seat, { ...row, account: undefined }, seat.model ?? (seat.adapter === 'aiw' ? row.model : '@default'), seat.effort);
    const dispatchSeat = seat && { ...seat, adapter: native(row) ?? 'aiw' as const };
    const dispatched = aiw.seats[name] && add(name, dispatchSeat, row, row.model || '@default', row.effort);
    const ceiling: Mode | undefined = row.require_no_tools === true || row.force_mode === 'text' ? 'text' : row.ro_only === true || row.force_mode === 'ro' ? 'ro' : undefined;
    const alias = (use: Alias['use'], p: Pick) => aliases.push({ name, use, pickKey: pickKey(p), ...(ceiling ? { ceiling } : {}) });
    if (heya && dispatched && pickKey(heya) !== pickKey(dispatched)) {
      alias('main', heya); for (const use of ['change', 'check', 'research'] as const) alias(use, dispatched);
      if (heya.model !== dispatched.model || heya.effort !== dispatched.effort) differences.push({ name, heya: { model: heya.model, effort: heya.effort }, aiw: { model: dispatched.model, effort: dispatched.effort } });
    } else if (heya || dispatched) alias('*', (heya ?? dispatched)!);
  }
  return { catalog: catalogCapabilities(catalog, { readonly, disabled }), aliases, differences, sources, missing };
}
