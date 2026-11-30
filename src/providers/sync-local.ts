import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readRaw, type Raw } from '../setup/account.ts';
import { validateProviders } from '../config/providers.ts';
import type { Catalog } from '../agents/types.ts';
import { Store } from '../store/index.ts';
import { setPause } from '../team/policy.ts';
import { busy } from '../daemon/restart.ts';
import { accountReferences } from '../agents/account-use.ts';
import { ProviderSync, type AccountSettings, type Agent, type ProviderValues } from './sync.ts';

// 只沿用未知扩展；已知字段被本机删除时不能从旧值补回来。
function extensions(value: object | undefined, known: string[]): object {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => !known.includes(key)));
}
export function bindings(raw: Raw, id: string): Array<[string, Agent]> {
  return Object.entries(raw.accounts ?? {}).filter(([, a]) => a.provider === id && a.kind === 'api' && (a.agent === 'claude' || a.agent === 'codex'))
    .map(([name, a]) => [name, a.agent as Agent]);
}
export function catalogAccounts(raw: Raw, names: string[]): Array<{ agentId: string; id: string; credential: string }> {
  return Object.entries(raw.agents as Catalog ?? {}).flatMap(([agentId, def]) => Object.entries(def.accounts)
    .filter(([, a]) => a.credential && names.includes(a.credential)).map(([id, a]) => ({ agentId, id, credential: a.credential! })));
}
export function captureLocal(home: string, sync: ProviderSync, changedKey?: string, changedId?: string, force: Array<keyof ProviderValues> = [], sharedStore?: Store, fingerprints?: ReadonlyMap<string, string | undefined>): void {
  const raw = readRaw(home), providers = validateProviders(raw.providers) ?? {};
  const store = sharedStore ?? new Store(join(home, 'heya.db'));
  try {
    const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(r => r.target));
    for (const [id, row] of Object.entries(providers)) {
      const uid = sync.uid(id), previous = uid ? sync.applied(uid) : undefined;
      if (uid && sync.pending(uid) && changedKey !== id && changedId !== id) continue;
      const bound = bindings(raw, id), entries = catalogAccounts(raw, bound.map(([name]) => name));
      const { keyMasked, ...def } = row;
      const fingerprint = fingerprints?.get(id) ?? previous?.key.value.fingerprint;
      const keyChanged = changedKey === id || previous?.key.value.keyMasked !== keyMasked
        || previous.key.value.fingerprint !== undefined && fingerprint !== undefined && fingerprint !== previous.key.value.fingerprint;
      const values: ProviderValues = { def: { ...extensions(previous?.def.value, ['name', 'preset', 'endpoints']), ...def }, key: { ...extensions(previous?.key.value, ['keyMasked', 'keyRev', 'fingerprint']), keyMasked, ...(fingerprint ? { fingerprint } : {}), keyRev: keyChanged ? randomUUID() : previous!.key.value.keyRev },
        agents: [...new Set(bound.map(([, agent]) => agent))].sort(), disabled: structuredClone(previous?.disabled.value ?? {}), catalog: [], deleted: false };
      for (const [name, agent] of bound) {
        const entry = entries.find(e => e.credential === name);
        values.disabled[agent] = entry ? pauses.has(`account:${entry.agentId}/${entry.id}`) : raw.accounts?.[name]?.disabled === true;
        if (entry) values.catalog.push({ agent, agentId: entry.agentId, models: structuredClone((raw.agents as Catalog)[entry.agentId]!.accounts[entry.id]!.models) });
      }
      // 账号级非密钥设置只带 webSearch、smallModel；同 Agent 多个账号只同步第一个。读取命令不带，地址由 endpoints 推。
      // 按 Agent 出行：本机确有值，或上次发过/应用过这个 Agent 的行（现在要清，发空行）才出；从没设过的不出行，收方就不动它。
      const settings: AccountSettings = {}, seen = new Set<Agent>();
      for (const [name, agent] of bound) if (!seen.has(agent)) {
        seen.add(agent);
        const { webSearch, smallModel } = raw.accounts![name]!, before = previous?.settings?.value[agent];
        const own = { ...(typeof webSearch === 'boolean' && (webSearch || agent === 'codex') ? { webSearch } : {}), ...(typeof smallModel === 'string' ? { smallModel } : {}) };
        if (before || Object.keys(own).length) settings[agent] = { ...extensions(before, ['webSearch', 'smallModel']), ...own };
      }
      // 从没设过也没应用过对方的值：不发这组，免得用「没设」盖掉另一台的设置。
      if (previous?.settings || Object.keys(settings).length) values.settings = settings;
      // 同 Agent 多个旧账号保留本地名字，只发一份能力清单。
      values.catalog = values.catalog.filter((v, i, all) => all.findIndex(x => x.agent === v.agent) === i)
        .sort((a, b) => a.agent.localeCompare(b.agent));
      values.catalog = values.catalog.map(entry => {
        const old = previous?.catalog.value.find(c => c.agent === entry.agent);
        return { ...extensions(old, ['agent', 'agentId', 'models']), ...entry, models: entry.models.map(model => ({
          ...extensions(old?.models.find(m => m.id === model.id), ['id', 'label', 'efforts', 'defaultEffort', 'allowDefaultEffort', 'maker']), ...model })) };
      });
      if (uid && sync.pending(uid) && previous) {
        for (const group of ['def', 'key', 'agents', 'disabled', 'catalog', 'deleted'] as const)
          if (!(changedId === id && force.includes(group)) && !(changedKey === id && group === 'key')) Object.assign(values, { [group]: previous[group].value });
        values.settings = previous.settings?.value;
      }
      sync.local(id, values, changedKey === id, changedId === id ? force : []);
    }
    for (const r of sync.snapshot().records) {
      const id = sync.id(r.uid), applied = sync.applied(r.uid);
      if (id && applied && !providers[id] && !r.deleted.value) {
        if (sync.deletionIntended(r.uid)) sync.deleteLocal(id);
        else sync.fail(r.uid, 'local-missing', '这台的配置缺少这家供应商，等待从另一台补回');
      }
    }
  } finally { if (!sharedStore) store.close(); }
}
// 不走人工停用的「主聊天正在用」拒绝分支。pauses 是派新活的即时门禁，已在跑的会话不动。
export function pauseBindings(home: string, raw: Raw, names: string[], disabled: boolean): void {
  const entries = catalogAccounts(raw, names), store = new Store(join(home, 'heya.db'));
  try { store.transaction(() => { for (const e of entries) setPause(store, `account:${e.agentId}/${e.id}`, disabled, Date.now()); }); }
  finally { store.close(); }
}
export function pauseCheckpoint(home: string, raw: Raw, names: string[]): () => void {
  const entries = catalogAccounts(raw, names), store = new Store(join(home, 'heya.db'));
  const before = new Set(store.prepare('SELECT target FROM pauses').all().map(r => r.target));
  store.close();
  return () => {
    const store = new Store(join(home, 'heya.db'));
    try { store.transaction(() => {
      for (const e of entries) {
        const target = `account:${e.agentId}/${e.id}`;
        setPause(store, target, before.has(target), Date.now());
      }
    }); } finally { store.close(); }
  };
}
export function syncBusy(home: string): boolean {
  const store = new Store(join(home, 'heya.db'));
  try { const b = busy(store.db, Date.now()); return b.sending + b.approvals + b.questions > 0; }
  finally { store.close(); }
}
export function mainReferences(home: string, raw: Raw, names: string[]): boolean {
  if (raw.agentCatalogVersion !== 1) return names.includes(String(raw.agent?.account));
  const store = new Store(join(home, 'heya.db'));
  try { return names.some(name => accountReferences(store, raw.agents as Catalog, name).includes('main')); }
  finally { store.close(); }
}
