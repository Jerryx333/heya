import { connectorForTemplate } from './connectors.ts';
import { resolveAccountPick, accountIdentity, identityCosts } from './account-identity.ts';
import { accountNames, knownModelNames, pickLabel } from './pick-label.ts';
import { sourceNoPrivate } from '../security/privacy-state.ts';
import type { Store } from '../store/index.ts';
import type { Config } from '../config/index.ts';
import type { Roster } from '../team/types.ts';
import { activeSeats } from './compat.ts';
import { loadCatalog, readOnlyConnectorRow, parsePickKey, pickKey, validPick } from './catalog.ts';
import { resolveName } from './aliases.ts';
import { readAiwInput } from './aiw-input.ts';
import { transportName } from './aiw-table.ts';
import { pickMaker } from './maker.ts';
import { accountBilling } from '../team/roster.ts';
import { agentLabel } from './accounts.ts';
import { privacyEnabled } from '../security/outbound.ts';

export function activeRoster(store: Store, config: Config): Roster {
  const cat = config.agents!, costs = identityCosts(config.agents!, config.accounts);
  const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
  // A missing or broken table only drops its explicit rows: the daemon still starts.
  let definitions: ReturnType<typeof readAiwInput>['seats'];
  try { definitions = readAiwInput(config).seats; } catch { definitions = {}; }
  const sources = Object.entries(cat).flatMap(([agent, def]) => Object.entries(def.accounts).map(([account, a]) => {
    const id = `${agent}/${account}`, pref = store.prepare('SELECT trusted FROM source_prefs WHERE source=?').get(id);
    const credential = a.credential ? config.accounts?.[a.credential] : undefined;
    // Claude Code's or Codex's own login on this Mac (~/.claude, ~/.codex): the one the quota caches read.
    // Several accounts can name that one login; one on another home or a key is another account and gets none.
    const own = ['claude', 'codex'].includes(def.runner)
      && accountIdentity(agent, account, def, a, config.accounts) === accountIdentity(agent, '', def, { label: '', cost: 'subscription', private: false, models: [] }, {});
    return { id, label: `${agentLabel(def)} · ${a.label}`, kind: 'account' as const, vendor: def.runner,
      trusted: a.private && pref?.trusted === 1, noPrivate: sourceNoPrivate(store, id),
      ...(privacyEnabled(store) ? { hostedFree: a.modelSource === 'xhz' || credential?.kind === 'api' && !!credential.free } : {}),
      // How it is paid for: the credential's kind when there is one, else the catalog's cost.
      ...(credential ? accountBilling(credential.kind) : a.cost === 'subscription' || a.cost === 'metered' ? { billing: a.cost } : {}),
      paused: pauses.has(`agent:${agent}`) || pauses.has(`account:${id}`) || !!(a.credential && config.accounts?.[a.credential]?.disabled),
      ...(own ? { own: true as const } : {}) };
  }));
  let capabilities: ReturnType<typeof loadCatalog> | undefined;
  const models: Roster['models'] = [];
  const names = new Set([...Object.keys(activeSeats(store, cat)), ...Object.keys(definitions)]), known = knownModelNames(cat);
  for (const name of names) {
    const explicit = definitions[name];
    const parsed = typeof explicit?.agent_pick === 'string' ? parsePickKey(explicit.agent_pick) : parsePickKey(name) ?? resolveName(store, name, 'main')?.pick;
    const p = parsed && resolveAccountPick(cat, parsed);
    if (!p || !cat[p.agent]?.accounts[p.account]) continue;
    const source = `${p.agent}/${p.account}`, a = cat[p.agent].accounts[p.account];
    const row = explicit ?? definitions[transportName(p, 'rw')];
    const paused = row?.disabled === true || sources.find(s => s.id === source)?.paused === true || pauses.has(`model:${pickKey(p)}`) || pauses.has(`model:${pickKey({ ...p, effort: undefined })}`);
    const readonly = row?.ro_only === true || row?.force_mode === 'ro' || row?.force_mode === 'text' || row?.kind === 'agent_use' && row.workspace !== true;
    const model = a.models.find(m => m.id === p.model);
    const connector = connectorForTemplate(a.run?.template ?? cat[p.agent].template, p.agent);
    if (connector && capabilities === undefined) {
      try { capabilities = loadCatalog(config); } catch { capabilities = null; }
    }
    const dispatchNames = Object.fromEntries((['write', 'review', 'draft'] as const).flatMap(lane => {
      if (connector && lane !== 'write' && (!capabilities || validPick(capabilities, p, lane === 'review' ? 'check' : 'research'))) return [];
      const mode = lane === 'write' ? 'rw' : lane === 'review' ? 'ro' : 'text';
      const transport = transportName(p, mode);
      // Old aliases keep their original execution ceiling; canonical choices use lane-specific rows.
      if (connector?.modelInArgv && lane !== 'write'
        && !readOnlyConnectorRow(connector, explicit ?? definitions[transport], p.model)) return [];
      return definitions[transport] ? [[lane, explicit ? name : transport]] : [];
    }));
    models.push({ seat: name, source, maker: pickMaker(cat, p), label: pickLabel(agentLabel(cat[p.agent]), accountNames(agentLabel(cat[p.agent]), a.label, a.models.map(m => m.label), known), model?.label ?? p.model), cost: costs.get(accountIdentity(p.agent, p.account, cat[p.agent], a, config.accounts))!, ...(privacyEnabled(store) ? { local: !!a.endpoint } : {}),
      dispatchNames, compatibilityOnly: !parsePickKey(name) || !!(parsed && pickKey(parsed) !== pickKey(p)),
      canWrite: !!row && !readonly, readOnly: readonly, dispatchable: !!row, state: paused ? 'paused' : 'idle', paused });
  }
  return { sources, models };
}
