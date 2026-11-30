import { resolveAccountPick } from './account-identity.ts';
import type { Config } from '../config/index.ts';
import { isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { appProvider, connectorForTemplate, connectorRecipe, connectors, type Connector } from './connectors.ts';
import { toolReadOnly } from '../setup/tool-cli.ts';
import { transportName } from './aiw-table.ts';
import { readAiwInput } from './aiw-input.ts';
import { accountAgent, isPoolAccount, POOL_MAKER, POOL_SMALL_MODEL, poolBaseOk, poolCommandOk, validateApi } from '../config/accounts.ts';
import type { Catalog, Pick, Use, Effort } from './types.ts';

export const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const efforts: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\p{Cc}]/u.test(v);
function requireValue(ok: unknown): asserts ok { if (!ok) throw new Error('Invalid config: agents'); }
export function validateRun(value: unknown): void {
  requireValue(object(value));
  for (const [key, v] of Object.entries(value)) {
    if (key === 'provider' || key === 'template') requireValue(typeof v === 'string' && ID.test(v));
    else if (key === 'bin_env') requireValue(typeof v === 'string' && /^[A-Z_][A-Z0-9_]*$/.test(v));
    else if (key === 'env') requireValue(object(v) && Object.entries(v).every(([k, ref]) => /^[A-Z_][A-Z0-9_]*$/.test(k)
      && typeof ref === 'string' && /^\$\{[A-Z_][A-Z0-9_]*\}$/.test(ref)));
    else if (key === 'account') {
      requireValue(object(v) && Object.keys(v).length === 1);
      if (v.codex_home !== undefined) requireValue(text(v.codex_home) && (isAbsolute(v.codex_home) || v.codex_home.startsWith('~/')));
      else {
        requireValue(object(v.api) && Object.keys(v.api).every(k => ['base_url', 'key_command', 'small_model'].includes(k)));
        // aiw expands a leading ~/ in key_command itself (seats.local.json writes it so); check the expanded path.
        const command = Array.isArray(v.api.key_command) && typeof v.api.key_command[0] === 'string' && v.api.key_command[0].startsWith('~/')
          ? [homedir() + v.api.key_command[0].slice(1), ...v.api.key_command.slice(1)] : v.api.key_command;
        validateApi({ baseUrl: v.api.base_url, apiKeyCommand: command, ...(v.api.small_model ? { smallModel: v.api.small_model } : {}) }, 'agents');
      }
    }
    else if (key === 'max_concurrency') requireValue(Number.isSafeInteger(v) && Number(v) > 0);
    else requireValue(['free_guard', 'expects_credits', 'require_no_tools', 'local_only', 'workspace'].includes(key) && typeof v === 'boolean');
  }
  requireValue(!(value.workspace === true && value.require_no_tools === true));
}
export function validateCatalog(value: unknown, accounts: Config['accounts']): Catalog {
  requireValue(object(value) && Object.keys(value).length > 0);
  for (const [id, agent] of Object.entries(value)) {
    requireValue(ID.test(id) && object(agent) && text(agent.label));
    requireValue(Object.keys(agent).every(k => ['label', 'runner', 'template', 'accounts'].includes(k)));
    requireValue(['claude', 'codex', 'agy', 'aiw', 'native-api'].includes(String(agent.runner)));
    requireValue(agent.template === undefined ? agent.runner !== 'aiw' : text(agent.template) && ID.test(agent.template));
    requireValue(object(agent.accounts) && Object.keys(agent.accounts).length > 0);
    const aliases = new Set<string>();
    for (const [id, account] of Object.entries(agent.accounts)) {
      requireValue(ID.test(id) && object(account) && text(account.label));
      requireValue(account.aliases === undefined || Array.isArray(account.aliases) && account.aliases.every(a => typeof a === 'string' && ID.test(a)));
      for (const alias of account.aliases as string[] | undefined ?? []) {
        requireValue(!Object.hasOwn(agent.accounts, alias) && !aliases.has(alias)); aliases.add(alias);
      }
      requireValue(Object.keys(account).every(k => ['aliases', 'label', 'credential', 'keepWithoutCredential', 'credentialFallback', 'cost', 'private', 'freeOnly', 'modelSource', 'endpoint', 'models', 'run'].includes(k)));
      requireValue(account.keepWithoutCredential === undefined || account.keepWithoutCredential === true && agent.runner !== 'native-api');
      if (account.credentialFallback !== undefined) {
        const fallback = account.credentialFallback;
        requireValue(account.keepWithoutCredential === true && object(fallback) && text(fallback.label)
          && ['subscription', 'metered', 'credits', 'free'].includes(String(fallback.cost))
          && Object.keys(fallback).every(k => ['label', 'cost'].includes(k)));
      }
      requireValue(account.modelSource === undefined || ['claude', 'codex', 'agy', 'xhz'].includes(String(account.modelSource)));
      if (account.credential !== undefined) {
        requireValue(typeof account.credential === 'string' && Object.hasOwn(accounts ?? {}, account.credential));
        requireValue(accountAgent(accounts![account.credential]) === agent.runner);
      }
      requireValue(['subscription', 'metered', 'credits', 'free'].includes(String(account.cost)) && typeof account.private === 'boolean');
      requireValue(account.freeOnly === undefined || typeof account.freeOnly === 'boolean');
      // The native runtime needs a key of its own and a named model; it has no tiers, endpoint or aiw recipe.
      if (agent.runner === 'native-api') requireValue(account.credential !== undefined && account.run === undefined && account.endpoint === undefined
        && account.modelSource === undefined && Array.isArray(account.models) && account.models.every(m => object(m) && m.id !== '@default'
          && m.efforts === undefined && m.defaultEffort === undefined));
      if (account.run !== undefined) validateRun(account.run);
      if (account.endpoint !== undefined) {
        const e = account.endpoint;
        requireValue(object(e) && (e.sshHost === undefined ? e.remotePort === undefined : text(e.sshHost)) && Object.keys(e).every(k => ['sshHost', 'remotePort', 'localPort'].includes(k)));
        for (const p of [...e.sshHost === undefined ? [] : [e.remotePort], e.localPort]) requireValue(Number.isSafeInteger(p) && Number(p) > 0 && Number(p) <= 65535);
      }
      requireValue(Array.isArray(account.models) && account.models.length > 0);
      // 小浣熊账号池：只接本机闸门，钥匙只读账号池自己的文件，模型都是它出的。
      if (isPoolAccount(account)) {
        const credential = account.credential === undefined ? undefined : accounts?.[account.credential];
        requireValue(agent.runner === 'claude' && credential?.kind === 'api' && poolBaseOk(credential.baseUrl)
          && poolCommandOk(credential.apiKeyCommand) && credential.smallModel === POOL_SMALL_MODEL);
        requireValue(account.models.every(m => object(m) && m.maker === POOL_MAKER));
        // aiw's recipe must not name another address or key command either.
        const run = account.run, auth = object(run) ? run.account : undefined;
        if (auth !== undefined) requireValue(object(auth) && 'api' in auth && object(auth.api) && typeof auth.api.base_url === 'string'
          && Array.isArray(auth.api.key_command) && auth.api.key_command.every(part => typeof part === 'string')
          && poolBaseOk(auth.api.base_url) && poolCommandOk(auth.api.key_command));
      }
      const ids = new Set<string>();
      for (const m of account.models) {
        requireValue(object(m) && text(m.id) && text(m.label) && !ids.has(m.id)); ids.add(m.id);
        requireValue(Object.keys(m).every(k => ['id', 'label', 'efforts', 'defaultEffort', 'allowDefaultEffort', 'maker'].includes(k)));
        requireValue(m.allowDefaultEffort === undefined || typeof m.allowDefaultEffort === 'boolean');
        requireValue(m.maker === undefined || text(m.maker));
        requireValue(m.efforts === undefined || Array.isArray(m.efforts) && m.efforts.every(e => efforts.includes(e)) && new Set(m.efforts).size === m.efforts.length);
        requireValue(m.defaultEffort === undefined || efforts.includes(m.defaultEffort as Effort)
          && (m.efforts === undefined || (m.efforts as unknown[]).includes(m.defaultEffort)));
      }
    }
  }
  return structuredClone(value) as Catalog;
}
// Runtime facts are deliberately outside the persisted skeleton's structural types.
export type Capabilities = { readonly: ReadonlySet<string>; textResearch?: ReadonlySet<string>; disabled?: ReadonlySet<string> };
const facts = new WeakMap<Catalog, Capabilities>();
export function catalogCapabilities(cat: Catalog, value: Capabilities): Catalog { facts.set(cat, value); return cat; }
export function readOnlyConnectorRow(c: Connector, row: Record<string, unknown> | undefined, model?: string): boolean {
  if (c.app) return !!row && row.disabled !== true && row.kind === 'agent_use' && row.provider === appProvider(c)
    && row.workspace === true && (row.force_mode === 'ro' || row.force_mode === 'text') && toolReadOnly(c, c.bin);
  if (!row || row.disabled === true || row.kind !== c.recipe.kind || typeof row.bin !== 'string' || row.bin_env !== c.binEnv) return false;
  const argv = row.argv_ro;
  if (!Array.isArray(argv)) return false;
  if (c.modelInArgv && (!model || !c.discovery?.accepts(model) || row.model !== ''
    || !Array.isArray(row.model_args) || row.model_args.length || row.adapter != null)) return false;
  const expected = connectorRecipe(c, model ?? '').argv_ro;
  return expected.length === argv.length && expected.every((arg, i) => arg === argv[i]) && toolReadOnly(c, row.bin);
}
export function loadCatalog(config: { agents?: Catalog; accounts?: Config['accounts']; aiwConfig?: string }): Catalog | null {
  if (config.agents === undefined) return null;
  const cat = validateCatalog(config.agents, config.accounts), disabled = new Set<string>();
  for (const [agent, def] of Object.entries(cat)) for (const [account, a] of Object.entries(def.accounts)) {
    if (a.credential && config.accounts?.[a.credential]?.disabled) disabled.add(`${agent}/${account}`);
  }
  const readonly = new Set<string>(), textResearch = new Set<string>();
  if (config.aiwConfig) {
    const input = readAiwInput(config), definitions = input.seats;
    const readOnlyRow = (row: (typeof definitions)[string], agent: string, account: string, model?: string) => {
      if (row.disabled === true || !(row.kind === 'agent_use' || Array.isArray(row.argv_ro) && row.argv_ro.length > 0)) return false;
      const def = cat[agent];
      const template = def?.accounts[account]?.run?.template ?? def?.template ?? agent;
      const c = connectorForTemplate(template, agent);
      // A connector template on an agent the table does not define, and the kinds whose ro and text rows must
      // both check out per pick (App, model in argv), never get read-only from one row here (review of).
      if (!c) return !connectors.some(other => other.template === template);
      return !c.app && !c.modelInArgv && readOnlyConnectorRow(c, row, model);
    };
    for (const row of Object.values(definitions)) {
      const parsed = typeof row.agent_pick === 'string' ? parsePickKey(row.agent_pick) : null;
      const pick = parsed && resolveAccountPick(cat, parsed);
      if (!pick) continue;
      const agent = cat[pick.agent], c = connectorForTemplate(agent?.accounts[pick.account]?.run?.template ?? agent?.template, pick.agent);
      if (c?.app && !c.app.workspace && row === definitions[transportName(pick, 'text')]
        && row.kind === 'agent_use' && row.provider === appProvider(c) && row.workspace === false && row.force_mode === 'text'
        && row.disabled !== true) textResearch.add(pickKey(pick));
      if (c?.modelInArgv || c?.app) {
        const textRow = definitions[transportName(pick, 'text')];
        if (row === definitions[transportName(pick, 'ro')] && ['ro', 'text'].includes(String(row.force_mode))
          && textRow?.force_mode === 'text' && readOnlyConnectorRow(c, row, pick.model)
          && readOnlyConnectorRow(c, textRow, pick.model)) readonly.add(pickKey(pick));
      } else if (readOnlyRow(row, pick.agent, pick.account, pick.model)) readonly.add(pickKey(pick));
    }
    if (!(Array.isArray(input.capabilities) && input.capabilities.includes('agent-runtime-v1'))) for (const [id, agent] of Object.entries(cat)) for (const [account, a] of Object.entries(agent.accounts)) {
      const template = a.run?.template ?? agent.template ?? id;
      const row = definitions[template] ?? (!a.run?.template && agent.runner === 'claude' ? definitions.claude : undefined);
      if (row && readOnlyRow(row, id, account)) readonly.add(`account:${id}/${account}`);
    }
  }
  return catalogCapabilities(cat, { readonly, disabled, textResearch });
}
export function pickKey(p: Pick): string {
  return `${p.agent}/${p.account}:${encodeURIComponent(p.model)}${p.effort ? `@${p.effort}` : ''}`;
}
export function parsePickKey(s: string): Pick | null {
  const match = /^([a-z0-9][a-z0-9-]{0,31})\/([a-z0-9][a-z0-9-]{0,31}):([^@]+)(?:@(low|medium|high|xhigh|max|ultra))?$/.exec(s);
  if (!match) return null;
  try {
    const p = { agent: match[1], account: match[2], model: decodeURIComponent(match[3]), ...(match[4] ? { effort: match[4] } : {}) } as Pick;
    return text(p.model) && pickKey(p) === s ? p : null;
  } catch { return null; }
}
export function validPick(cat: Catalog, p: Pick, use: Use): string | null {
  if (p) p = resolveAccountPick(cat, p);
  if (!p || !['main', 'change', 'check', 'research'].includes(use)) return 'invalid-pick';
  const a = Object.hasOwn(cat, p.agent) ? cat[p.agent] : undefined;
  const account = a && Object.hasOwn(a.accounts, p.account) ? a.accounts[p.account] : undefined;
  if (!account) return 'unknown-account';
  const model = account.models.find(m => m.id === p.model);
  if (!model) return 'unknown-model';
  if (p.effort !== undefined && (!efforts.includes(p.effort) || model.efforts && !model.efforts.includes(p.effort))) return 'invalid-effort';
  const f = facts.get(cat);
  if (f?.disabled?.has(`${p.agent}/${p.account}`)) return 'disabled';
  if (use === 'main' && a!.runner === 'aiw') return 'cannot-main';
  if (a!.runner === 'native-api' || a!.runner === 'agy') return use !== 'main' ? 'cannot-dispatch' : p.effort !== undefined ? 'invalid-effort' : null;
  if (use === 'research' && f?.textResearch?.has(pickKey(p))) return null;
  // In step 1 every read-only claim needs evidence from the effective aiw definitions.
  if ((use === 'check' || use === 'research')
    && !f?.readonly.has(pickKey(p)) && !f?.readonly.has(`account:${p.agent}/${p.account}`)) return 'no-readonly-runner';
  return null;
}
