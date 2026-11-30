// Keep credential lifecycle and catalog membership together in the same config write.
import { accountIdentity, costRank } from './account-identity.ts';
import { accountAgent } from '../config/accounts.ts';
import type { Config } from '../config/index.ts';
import type { Catalog } from './types.ts';
import { modelMaker } from '../team/roster.ts';
import { object } from './catalog.ts';

// What Heya calls itself when it runs the Anthropic API without a CLI; the models it starts with (no tiers: the native runtime takes none).
// The Agent's name, not the vendor's (decided via): 「Heya 直连」. Configs written
// before keep the old default label; it shows as the new one and is not migrated.
export const NATIVE_LABEL = 'Heya 直连';
export const OLD_NATIVE_LABEL = 'Claude API 直连';
export function agentLabel(def: { runner: string; label: string }): string {
  return def.runner === 'native-api' && def.label === OLD_NATIVE_LABEL ? NATIVE_LABEL : def.label;
}
const NATIVE_MODELS = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' }, { id: 'claude-haiku-5-5', label: 'Haiku 5.5' }];
export function reconcileAgentAccounts(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.agentCatalogVersion !== 1 || !object(raw.agents)) return raw;
  const catalog = structuredClone(raw.agents) as Catalog, credentials = (raw.accounts ?? {}) as NonNullable<Config['accounts']>;
  for (const [agent, def] of Object.entries(catalog)) {
    for (const [id, a] of Object.entries(def.accounts)) {
      if (!a.credential) continue;
      const credential = credentials[a.credential];
      if (!credential) {
        if (a.keepWithoutCredential) {
          if (a.credentialFallback) Object.assign(a, a.credentialFallback);
          delete a.credential; delete a.keepWithoutCredential; delete a.credentialFallback;
        }
        else delete def.accounts[id];
        continue;
      }
      a.label = credential.label;
    }
    if (!Object.keys(def.accounts).length) delete catalog[agent];
  }
  for (const [id, credential] of Object.entries(credentials)) {
    if (Object.values(catalog).some(def => Object.values(def.accounts).some(a => a.credential === id))) continue;
    const runner = accountAgent(credential), agent = runner === 'claude' ? 'claude-code' : runner === 'native-api' ? 'claude-api' : runner === 'aiw' ? 'pi' : 'codex';
    // pi runs through aiw's pi template: only dispatched work, never a main session.
    const def = catalog[agent] ??= runner === 'aiw' ? { runner, template: 'pi', label: 'pi', accounts: {} }
      : { runner, label: runner === 'claude' ? 'Claude Code' : runner === 'native-api' ? NATIVE_LABEL : 'Codex', accounts: {} };
    const candidate = { label: credential.label, credential: id, private: true, cost: credential.kind === 'api' || credential.kind === 'native-api' ? 'metered' as const : 'subscription' as const, models: [] };
    const identity = accountIdentity(agent, id, def, candidate, credentials);
    const existing = Object.entries(def.accounts).find(([name, a]) => accountIdentity(agent, name, def, a, credentials) === identity);
    if (existing) {
      if (!existing[1].credential) {
        existing[1].credentialFallback = { label: existing[1].label, cost: existing[1].cost };
        existing[1].credential = id; existing[1].keepWithoutCredential = true;
      }
      existing[1].label = credential.label;
      if (costRank[candidate.cost] > costRank[existing[1].cost]) existing[1].cost = candidate.cost;
      continue;
    }
    let accountId = id;
    for (let n = 2; def.accounts[accountId]; n++) accountId = `${id.slice(0, 26)}-${n}`;
    if (credential.kind === 'native-api') {
      def.accounts[accountId] = { label: credential.label, credential: id, private: true, cost: 'metered', models: NATIVE_MODELS.map(model => ({ ...model, maker: 'anthropic' })) };
      continue;
    }
    const model = credential.kind === 'api' ? credential.smallModel ?? '@default' : '@default';
    def.accounts[accountId] = { label: credential.label, credential: id, private: credential.kind !== 'api' || !credential.free,
      ...(credential.kind !== 'api' ? { modelSource: runner as 'claude' | 'codex' } : credential.free === 'xhz' ? { modelSource: 'xhz' as const } : {}),
      ...(runner === 'aiw' ? { run: { template: 'pi' } } : {}),
      cost: credential.kind === 'api' ? credential.free ? 'free' : 'metered' : 'subscription',
      models: [{ id: model, label: model === '@default' ? '工具默认' : model, ...(modelMaker(model) ? { maker: modelMaker(model)! } : {}) }] };
  }
  return { ...raw, agents: catalog };
}
