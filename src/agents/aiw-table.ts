// Deterministic execution recipes; generated files are not a second source of choices.
import { appProvider, connectorForTemplate, connectorRecipe, supportedConnector } from './connectors.ts';
import { toolReadOnly } from '../setup/tool-cli.ts';
import { resolveAccountPick } from './account-identity.ts';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Config } from '../config/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { object, pickKey, parsePickKey } from './catalog.ts';
import type { Catalog, Pick, Mode } from './types.ts';
import type { Alias } from './migration-types.ts';
import type { AiwDefinition } from './aiw-input.ts';

const stable = (v: unknown): string => Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : object(v) ? `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v) ?? 'null';
const hash = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex');
export const transportName = (p: Pick, mode: Mode): string => `agent-${hash([pickKey(p), mode]).slice(0, 32)}`;
export type RuntimeTable = { version: string; capabilities: string[]; seats: Record<string, AiwDefinition>; fallback: Record<string, string[]>;
  self_seats: Record<string, string[]>; substitute_limit: Record<string, number>; panel_default: string[]; panel_free: string[] };
export function buildRuntimeTable(cat: Catalog, aliases: Alias[], tools: unknown, accounts?: Config['accounts'], pauses: ReadonlySet<string> = new Set(), execution: Record<string, unknown> = {}, retired: Record<string, AiwDefinition> = {}): RuntimeTable {
  if (!object(tools) || tools.version !== 1 || !Array.isArray(tools.capabilities) || !tools.capabilities.includes('tool-templates-v1') || !object(tools.tools)) throw new Error('runtime-capability-missing');
  const definitions = tools.tools, seats: Record<string, AiwDefinition> = Object.create(null);
  function supportsMode(agent: string, template: string, mode: Mode): boolean {
    const c = connectorForTemplate(template, agent), def = definitions[template];
    // A table template that does not match the connector's recipe (say aiw one day ships its own of the same name)
    // leaves that tool's seats out rather than failing the whole table (review of).
    if (c?.app && (!object(def) || def.kind !== 'agent_use')) return false;
    if (c?.modelInArgv && !(object(def) && supportedConnector(c) && def.kind === c.recipe.kind && def.bin_env === c.binEnv
      && isDeepStrictEqual(def.argv_ro, c.recipe.argv_ro) && isDeepStrictEqual(def.argv_rw, c.recipe.argv_rw))) return false;
    if (mode === 'rw') return true;
    if (c?.id === 'opencode' && c.readOnlyVersions.length === 0) return false;
    if (!c?.app) return true;
    return c.app.workspace ? toolReadOnly(c, c.bin) : mode === 'text';
  }
  function row(p: Pick, mode: Mode): AiwDefinition {
    p = resolveAccountPick(cat, p);
    const agent = cat[p.agent], account = agent?.accounts[p.account];
    if (!account || !account.models.some(m => m.id === p.model)) throw new Error('runtime-invalid-pick');
    const template = account.run?.template ?? agent.template ?? (agent.runner === 'claude' ? 'claude-code' : agent.runner), def = definitions[template];
    if (!object(def)) throw new Error('runtime-template-missing');
    const runner = def.kind === 'cli' && def.adapter === 'codex' ? 'codex'
      : def.kind === 'cli' && (def.adapter === 'claude' || def.bin_env === 'CLAUDE_BIN' || typeof def.bin === 'string' && basename(def.bin) === 'claude') ? 'claude' : 'aiw';
    if (agent.runner !== runner) throw new Error('runtime-runner-mismatch');
    if (mode !== 'rw' && def.kind !== 'agent_use' && (!Array.isArray(def.argv_ro) || !def.argv_ro.length)) throw new Error('runtime-no-readonly');
    const credential = account.credential ? accounts?.[account.credential] : undefined;
    if (account.credential && !credential) throw new Error('runtime-credential-missing');
    if (account.run?.account && (runner === 'aiw' || 'codex_home' in account.run.account && runner !== 'codex')) throw new Error('runtime-credential-mismatch');
    const auth = credential?.kind === 'chatgpt' && credential.home ? { codex_home: credential.home }
      : credential?.kind === 'api' ? { api: { base_url: credential.baseUrl, key_command: credential.apiKeyCommand, ...(credential.smallModel ? { small_model: credential.smallModel } : {}) } } : undefined;
    const { template: _template, ...run } = account.run ?? {};
    // aiw's account schema has no webSearch; carry the policy in its existing argv recipes.
    const searchArgs: Record<string, string[]> = {};
    if (credential?.kind === 'api' && runner === 'codex' && credential.webSearch === false) {
      for (const key of ['argv_rw', 'argv_ro']) {
        const recipe = def[key];
        if (!Array.isArray(recipe) || !recipe.every(value => typeof value === 'string') || !recipe.includes('exec')) throw new Error('runtime-codex-recipe-invalid');
        const index = recipe.indexOf('exec') + 1;
        searchArgs[key] = [...recipe.slice(0, index), '-c', 'web_search="disabled"', ...recipe.slice(index)];
      }
    }
    const connector = connectorForTemplate(template, p.agent);
    const app = connector?.app;
    if (app && (def.kind !== 'agent_use' || !supportsMode(p.agent, template, mode))) throw new Error('runtime-app-recipe-invalid');
    const baked = connector?.modelInArgv && supportedConnector(connector)
      && def.kind === connector.recipe.kind && def.bin_env === connector.binEnv
      && isDeepStrictEqual(def.argv_ro, connector.recipe.argv_ro) && isDeepStrictEqual(def.argv_rw, connector.recipe.argv_rw)
      ? connectorRecipe(connector, p.model) : undefined;
    if (connector?.modelInArgv && !baked) throw new Error('runtime-connector-recipe-invalid');
    const ceiling = def.require_no_tools === true || def.force_mode === 'text' ? 'text' : def.ro_only === true || def.force_mode === 'ro' ? 'ro' : 'rw';
    const effectiveMode = app && !app.workspace ? 'text' : ceiling === 'text' || mode === 'text' ? 'text' : ceiling === 'ro' || mode === 'ro' ? 'ro' : 'rw';
    return { ...structuredClone(def), ...structuredClone(run), ...searchArgs,
      ...(baked ? { argv_ro: baked.argv_ro, argv_rw: baked.argv_rw, model_args: baked.model_args } : {}),
      ...(app ? { provider: appProvider(connector), workspace: app.workspace && toolReadOnly(connector, connector.bin) } : {}),
      model: baked || p.model === '@default' ? '' : p.model, effort: p.effort ?? '', force_mode: effectiveMode,
      ...(account.freeOnly !== undefined ? { free_only: account.freeOnly } : {}),
      ...(auth ? { account: auth } : {}), disabled: credential?.disabled === true ||
        [`agent:${p.agent}`, `account:${p.agent}/${p.account}`, `model:${pickKey(p)}`, `model:${pickKey({ ...p, effort: undefined })}`].some(key => pauses.has(key)),
      agent_pick: pickKey(p), label: `${agent.label} · ${account.label}` };
  }
  for (const [agent, def] of Object.entries(cat)) for (const [account, a] of Object.entries(def.accounts)) for (const m of a.models) {
    if (def.runner === 'native-api' || def.runner === 'agy') continue; // In-process only: aiw has no recipe for it.
    const levels = new Set([...(m.efforts ?? []), ...(!m.efforts?.length ? [m.defaultEffort] : []), ...(m.allowDefaultEffort ? [undefined] : [])]);
    for (const effort of levels) for (const mode of ['rw', 'ro', 'text'] as const) {
      const p = { agent, account, model: m.id, ...(effort ? { effort } : {}) } as Pick;
      const templateName = a.run?.template ?? def.template ?? (def.runner === 'claude' ? 'claude-code' : def.runner);
      if (!supportsMode(agent, templateName, mode)) continue;
      const template = definitions[templateName];
      if (mode !== 'rw' && object(template) && template.kind !== 'agent_use' && (!Array.isArray(template.argv_ro) || !template.argv_ro.length)) continue;
      const name = transportName(p, mode);
      if (seats[name]) throw new Error('runtime-transport-collision');
      seats[name] = row(p, mode);
    }
  }
  // A shell invocation is a dispatch use, never the native main recipe.
  for (const name of [...new Set(aliases.map(a => a.name))].sort()) {
    const candidates = aliases.filter(a => a.name === name);
    const alias = candidates.find(a => a.use === 'change') ?? candidates.find(a => a.use === '*') ?? candidates.find(a => a.use === 'check') ?? candidates.find(a => a.use === 'research');
    if (!alias) continue;
    const p = parsePickKey(alias.pickKey); if (!p || seats[name]) throw new Error('runtime-alias-collision');
    const resolved = resolveAccountPick(cat, p);
    if (!cat[resolved.agent]?.accounts[resolved.account]) continue; // Historical dangling aliases cannot block the table.
    if (cat[p.agent]?.runner === 'native-api' || cat[p.agent]?.runner === 'agy') continue; // An old name of a native seat: nothing for aiw to run.
    const agent = cat[resolved.agent], template = agent?.accounts[resolved.account]?.run?.template ?? agent?.template ?? resolved.agent;
    const mode = alias.ceiling ?? 'rw';
    if (supportsMode(resolved.agent, template, mode)) seats[name] = row(p, mode);
  }
  for (const [name, row] of Object.entries(retired)) {
    if (seats[name] || row.disabled !== true) throw new Error('runtime-retired-invalid');
    seats[name] = structuredClone(row);
  }
  const fallback = Object.fromEntries(Object.keys(seats).map(name => [name, [] as string[]]));
  const { seats: _seats, fallback: _fallback, version: _version, capabilities: _capabilities, ...rest } = execution;
  const contents = { breaker: {}, self_seats: {}, substitute_limit: {}, panel_default: [], panel_free: [],
    ...withoutGone(structuredClone(rest), seats), seats, fallback, capabilities: ['agent-runtime-v1'] };
  return { ...contents, version: hash(contents) };
}
// aiw's own settings (seats.local.json: who its roles, panels and map go to) name seats, and aiw
// refuses the whole table for one name that is no seat (seats_config.py「引用悬空」). An account taken
// out of the catalog takes its old names with it, so they leave these lists too: on 2026-11-17 two
// removed accounts left `roles` and the panels naming them, and no task could hand anything over.
const AIW_ROLES = new Set(['write', 'review', 'draft']);
function withoutGone(settings: Record<string, unknown>, seats: Record<string, unknown>): Record<string, unknown> {
  const known = (name: unknown) => typeof name === 'string' && name in seats;
  if (object(settings.roles)) for (const lanes of Object.values(settings.roles)) {
    if (object(lanes)) for (const [lane, names] of Object.entries(lanes)) if (Array.isArray(names)) lanes[lane] = names.filter(known);
  }
  for (const key of ['panel_default', 'panel_free']) if (Array.isArray(settings[key])) settings[key] = (settings[key] as unknown[]).filter(known);
  if (object(settings.substitute_limit)) for (const name of Object.keys(settings.substitute_limit)) if (!known(name)) delete settings.substitute_limit[name];
  if (typeof settings.map_default === 'string' && !AIW_ROLES.has(settings.map_default) && !known(settings.map_default)) delete settings.map_default;
  return settings;
}
export function writeRuntimeTable(path: string, table: RuntimeTable): void {
  atomicWritePrivate(path, `${JSON.stringify(table, null, 2)}\n`);
}
export function checkRuntimeTable(path: string, expected: string): boolean {
  return readRuntimeTable(path, expected) !== null;
}
export function readRuntimeTable(path: string, expected: string): RuntimeTable | null {
  try {
    return verifiedRuntimeTable(JSON.parse(readFileSync(path, 'utf8')), expected);
  } catch { return null; }
}
export function verifiedRuntimeTable(value: unknown, expected: string): RuntimeTable | null {
  if (!object(value)) return null;
  const { version, ...contents } = value;
  return version === expected && hash(contents) === expected && object(value.seats) && object(value.fallback)
    && Array.isArray(value.capabilities) && value.capabilities.includes('agent-runtime-v1')
    && Object.values(value.seats).every(row => object(row) && row.template === undefined && row.base === undefined)
    ? value as RuntimeTable : null;
}
