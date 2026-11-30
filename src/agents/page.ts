import { connectorAccounts, connectors, connectorForTemplate, supportedConnector } from './connectors.ts';
import { modelIdentity } from '../models/identity.ts';
import { modelLabel } from '../models/label.ts';
import { accountIdentity, identityCosts } from './account-identity.ts';
import type { Config } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import type { AccountDef, Catalog, ModelDef, Pick, Team } from './types.ts';
import type { MigrationReport } from './migration-types.ts';
import { pickKey } from './catalog.ts';
import { readTeam } from './team.ts';
import { agentLabel } from './accounts.ts';
import { accountNames, knownModelNames, pickLabel, sourceLabel, type KnownNames } from './pick-label.ts';
import { sourceModels } from '../free/catalog.ts';
import { isWorkBuddyProvider, workBuddyCatalog, workBuddyLabel, type WorkBuddyCatalog, type WorkBuddyProvider } from '../free/workbuddy.ts';

// The catalog with the names Settings shows: the xhz pool's models by the source's own list (「· 1 倍」), else
// 「· 倍率待同步」. The model pickers read their names from it too, so both say the same.
export function displayCatalog(cat: Catalog, workbuddy: (p: WorkBuddyProvider) => WorkBuddyCatalog | undefined = workBuddyCatalog, now = Date.now()): Catalog {
  const display = structuredClone(cat), source = sourceModels();
  for (const def of Object.values(display)) for (const a of Object.values(def.accounts)) if (a.modelSource === 'xhz')
    for (const m of a.models) m.label = source.find(item => item.id === m.id)?.label ?? `${m.label.split(' · ')[0]} · 倍率待同步`;
  // WorkBuddy：倍率、订阅优先/限时免费/夜间折扣，和它应用下拉一样；下拉里已没有的模型照实说。
  for (const def of Object.values(display)) for (const a of Object.values(def.accounts)) {
    if (!isWorkBuddyProvider(a.run?.provider)) continue;
    const wb = workbuddy(a.run.provider);
    for (const m of a.models) {
      const live = wb?.models.find(item => item.id === m.id), name = m.label.split(' · ')[0]!;
      m.label = live ? workBuddyLabel(live, wb!.at, now) : `${name} · ${wb ? 'WorkBuddy 下拉里已没有' : '倍率待同步'}`;
    }
  }
  return display;
}
export type ToolStatus = { id: string; installed: boolean | null; signedIn: boolean | null };
// leadOnly: it chats and leads tasks, never takes a handed job (the native runtime): pickers of the three lanes leave it out.
export type AgentRow = ToolStatus & { label: string; on: boolean; leadOnly?: true; accounts: {
  id: string; label: string; identity?: string; cost: AccountDef['cost']; private: boolean; trusted: boolean; on: boolean;
  freeOnly: boolean; endpoint?: AccountDef['endpoint']; // The /api/accounts name behind it; absent for an account with no credential.
  readOnlyOk?: boolean; textResearch?: boolean; toolAccount?: string; toolKind?: 'app';
  credential?: string; apiHost?: string; default: string;
  models: (ModelDef & { on: boolean; pausedPicks: string[]; aliasOf?: string })[];
}[] };
// 「Agent · 供应商 · 模型」, each part once (pick-label.ts); models are the account's models' labels.
export const modelPickLabel = (agent: string, account: string, model: string, models: readonly string[], known?: KnownNames): string =>
  pickLabel(agent, accountNames(agent, account, models, known), model);
export type Connectable = { kind?: 'app'; id: string; label: string; how: 'free' | 'subscription'; installed?: boolean; signedIn?: boolean | null;
  version?: string; readOnlyOk?: boolean; versionError?: string; installHint?: string; loginHint?: string; dispatchRange?: string };
export type AgentsPage = { team: Team; agents: AgentRow[]; connectable: Connectable[]; labels: Record<string, string>; rev: number };
const known: Connectable[] = [{ id: 'claude-code', label: 'Claude Code', how: 'subscription' },
  { id: 'codex', label: 'Codex', how: 'subscription' }, { id: 'agy', label: 'Antigravity', how: 'subscription' }];
// Preview uses converted choices/preferences in memory; it never seeds the database.
export function agentsPage(store: Store, cat: Catalog, status: ToolStatus[], preview?: MigrationReport, credentials?: Config['accounts']): AgentsPage {
  const team = preview?.team ?? readTeam(store, cat), labels: Record<string, string> = {};
  const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(r => String(r.target)));
  for (const p of preview?.pauses ?? []) pauses.add(p.target);
  const costs = identityCosts(cat, credentials), modelNames = knownModelNames(cat);
  const agents = Object.entries(cat).map(([id, def]): AgentRow => {
    const name = agentLabel(def), on = !pauses.has(`agent:${id}`); labels[id] = name;
    return { id, label: name, installed: status.find(s => s.id === id)?.installed ?? null,
      signedIn: status.find(s => s.id === id)?.signedIn ?? null, on, ...((def.runner === 'native-api' || def.runner === 'agy') ? { leadOnly: true as const } : {}),
      accounts: Object.entries(def.accounts).map(([account, a]) => {
        const label = a.credential && credentials?.[a.credential]?.label || a.label;
        const source = `${id}/${account}`, enabled = on && !pauses.has(`account:${source}`);
        const pref = preview?.prefs.find(p => p.source === source);
        labels[source] = sourceLabel(name, accountNames(name, label, a.models.map(m => m.label), modelNames));
        const credential = a.credential ? credentials?.[a.credential] : undefined;
        let apiHost: string | undefined;
        if (credential?.kind === 'api' || credential?.kind === 'native-api') {
          try { apiHost = new URL(credential.baseUrl).hostname; } catch { /* invalid URL has no display host */ }
        }
        const stored = !preview && store.prepare('SELECT value FROM agent_choice WHERE key=?').get(`default:${source}`)?.value;
        const localTool = connectorForTemplate(a.run?.template ?? def.template, id);
        return { id: account, label, ...(localTool ? { toolAccount: account, ...(localTool.app ? { toolKind: 'app' as const } : {}) } : {}), identity: accountIdentity(id, account, def, a, credentials), cost: costs.get(accountIdentity(id, account, def, a, credentials))!, private: a.private,
          ...(a.credential ? { credential: a.credential } : {}), ...(apiHost ? { apiHost } : {}),
          trusted: pref?.trusted ?? store.prepare('SELECT trusted FROM source_prefs WHERE source=?').get(source)?.trusted === 1,
          on: enabled, freeOnly: a.freeOnly ?? false, ...(a.endpoint ? { endpoint: a.endpoint } : {}),
          default: stored ? String(stored) : `${encodeURIComponent(a.models[0].id)}${a.models[0].defaultEffort ? `@${a.models[0].defaultEffort}` : ''}`,
          models: a.models.map(m => {
            const key = pickKey({ agent: id, account, model: m.id } as Pick);
            labels[key] = modelPickLabel(name, label, m.label, a.models.map(o => o.label), modelNames);
            const pausedPicks = [...pauses].filter(p => p === `model:${key}` || p.startsWith(`model:${key}@`)).map(p => p.slice(6));
            const identity = ['opus', 'sonnet', 'fable', 'haiku'].includes(m.id) ? modelIdentity(m, a, def, credentials) : null;
            const target = identity && a.models.find(candidate => candidate.id !== m.id && candidate.id === identity.id
              && modelIdentity(candidate, a, def, credentials)?.ns === identity.ns);
            return { ...m, label: modelLabel(m), ...(target ? { aliasOf: target.id } : {}), on: enabled && !pauses.has(`model:${key}`), pausedPicks };
          }) };
      }) };
  });
  // Tools this system does not support stay listed, marked so, with nothing to add ( 第 4 步: 界面如实写).
  const external = connectors.filter(c => !connectorAccounts(cat, c).length);
  return { team, agents, connectable: [...known.filter(k => !Object.hasOwn(cat, k.id)),
    ...external.map(c => {
      const { id, label, installHint, loginHint, dispatchRange, kind } = c;
      return { id, label, how: 'free' as const, installHint, loginHint, dispatchRange, kind, ...(supportedConnector(c) ? {} : { unsupported: true }) };
    })], labels, rev: team.rev };
}
