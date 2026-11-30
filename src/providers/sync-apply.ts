import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRaw, type Raw } from '../setup/account.ts';
import { reconcileAgentAccounts } from '../agents/accounts.ts';
import type { Catalog } from '../agents/types.ts';
import type { ProviderConfig } from '../config/providers.ts';
import type { Keychain } from './keychain.ts';
import { credentialFingerprint } from './identity.ts';
import { maskKey } from './http.ts';
import { canonical, type Agent, type ProviderSync, type SyncRecord, type SyncState, type SyncWarning } from './sync.ts';
import { bindings, catalogAccounts, mainReferences, pauseBindings, syncBusy, pauseCheckpoint } from './sync-local.ts';
export type ApplyDeps = { home: string; sync: ProviderSync; keys: Keychain; commit(raw: Raw): void;
  addAccounts(raw: Raw, id: string, row: ProviderConfig, agents: Agent[]): unknown; changed(): void;
  inUse?: (names: string[]) => boolean; notify?: (state: SyncState | SyncWarning) => void };
export type FetchKey = (uid: string, keyRev: string) => Promise<string | undefined>;
function applyCatalog(raw: Raw, id: string, record: SyncRecord): void {
  const agents = raw.agents as Catalog;
  for (const entry of catalogAccounts(raw, bindings(raw, id).map(([name]) => name))) {
    const agent = raw.accounts![entry.credential]!.agent;
    const catalog = record.catalog.value.find(c => c.agent === agent);
    if (!catalog) continue;
    const account = agents[entry.agentId]!.accounts[entry.id]!;
    const models = structuredClone(catalog.models);
    account.models = entry.agentId === catalog.agentId ? models
      : [...new Map([...account.models, ...models].map(model => [model.id, model])).values()];
  }
}
export async function applyRecords(d: ApplyDeps, fetchKey: FetchKey, onlyUID?: string): Promise<boolean> {
  let complete = true;
  for (const record of d.sync.snapshot().records) {
    if (onlyUID && record.uid !== onlyUID) continue;
    const mapped = d.sync.id(record.uid);
    const applied = d.sync.applied(record.uid);
    if (applied && canonical(applied) === canonical(record) && !d.sync.pending(record.uid)) continue;
    const configPath = join(d.home, 'config.json'), before = readFileSync(configPath, 'utf8');
    const confirming = d.sync.awaitingConfirmation(record.uid);
    if (confirming) {
      const key = mapped && await d.keys.read(mapped).catch(() => undefined);
      if (!d.sync.resumeLegacyDelete(record, key) || readFileSync(configPath, 'utf8') !== before) {
        complete = false;
        continue;
      }
    }
    let id = mapped;
    if (!id) { id = `sync-${randomUUID()}`; d.sync.map(record.uid, id); }
    let stage: SyncState['state'] = 'config', previous: string | undefined, keyTouched = false, configTouched = false;
    let succeeded = false, warning: SyncWarning | undefined;
    let mainReference = false;
    const original = readRaw(d.home);
    const restorePauses = pauseCheckpoint(d.home, original, bindings(original, id).map(([name]) => name));
    d.sync.begin(record.uid); // 配置 rename 后、applied 落盘前崩溃，也不能把远端版本重新记成本机编辑。
    try {
      const oldBound = bindings(original, id);
      const stopping = oldBound.filter(([, a]) => record.deleted.value || !record.agents.value.includes(a) || record.disabled.value[a]).map(([name]) => name);
      if (stopping.length) {
        pauseBindings(d.home, original, stopping, true);
        mainReference = mainReferences(d.home, original, oldBound.filter(([, a]) => record.deleted.value || !record.agents.value.includes(a)).map(([name]) => name));
        if (mainReference) { stage = 'in-use'; throw new Error('main-reference'); }
        if ((d.inUse ?? (() => syncBusy(d.home)))(stopping)) { stage = 'in-use'; throw new Error('pending'); }
      }
      let raw = structuredClone(original);
      if (!record.deleted.value) {
        const fingerprint = record.key.value.fingerprint;
        const actual = fingerprint ? await d.keys.read(id) : undefined;
        if (fingerprint ? !actual || credentialFingerprint(actual, fingerprint) !== fingerprint : !applied || applied.key.value.keyRev !== record.key.value.keyRev) {
          stage = 'key-pending';
          const key = await fetchKey(record.uid, record.key.value.keyRev);
          if (!key) throw new Error('pending');
          if (key.length > 1000 || /[\s\p{Cc}"\\]/u.test(key) || maskKey(key) !== record.key.value.keyMasked) throw new Error('invalid-key');
          // 同步元数据不可夹带这次明文 key。
          if (fingerprint && credentialFingerprint(key, fingerprint) !== fingerprint || JSON.stringify(record).includes(key)) throw new Error('invalid-key');
          stage = 'keychain'; previous = await d.keys.read(id); keyTouched = true;
          await d.keys.write(id, key); if (await d.keys.read(id) !== key) throw new Error('readback');
        }
        const { name, preset, endpoints } = record.def.value;
        const row = { name, preset, endpoints, keyMasked: record.key.value.keyMasked };
        raw.providers = { ...(raw.providers as Record<string, ProviderConfig>), [id]: row };
        for (const [name, agent] of oldBound) {
          if (!record.agents.value.includes(agent)) delete raw.accounts![name];
          else raw.accounts![name] = { ...raw.accounts![name], baseUrl: agent === 'claude' ? row.endpoints.anthropic : row.endpoints.responses };
        }
        d.addAccounts(raw, id, row, record.agents.value.filter(a => !oldBound.some(([, b]) => a === b)));
        // 对方带了账号级设置才写；旧版对端没有这一组、或组里没有这个 Agent 的行，本机已有值不动；空行是明确清除。false 只写给 codex。
        // 同 Agent 多个账号只写第一个（和发方取值的规则一致），其余账号不动。
        const written = new Set<Agent>();
        for (const [name, agent] of record.settings ? bindings(raw, id) : []) {
          if (written.has(agent)) continue;
          written.add(agent);
          const settings = record.settings!.value[agent];
          if (!settings) continue;
          const { webSearch: _w, smallModel: _s, ...account } = raw.accounts![name]!;
          raw.accounts![name] = { ...account, ...(typeof settings.webSearch === 'boolean' && (settings.webSearch || agent === 'codex') ? { webSearch: settings.webSearch } : {}),
            ...(typeof settings.smallModel === 'string' ? { smallModel: settings.smallModel } : {}) };
        }
        raw = reconcileAgentAccounts(raw) as Raw;
        applyCatalog(raw, id, record);
      } else {
        for (const [name] of oldBound) delete raw.accounts![name];
        const providers = { ...(raw.providers as Record<string, ProviderConfig>) }; delete providers[id]; raw.providers = providers;
      }
      stage = 'config';
      // 钥匙串和网络 await 期间外部 CLI 的配置修改不能被覆盖。
      if (readFileSync(configPath, 'utf8') !== before) throw new Error('config-changed');
      configTouched = true; d.commit(raw);
      for (const [name, agent] of bindings(raw, id)) pauseBindings(d.home, readRaw(d.home), [name], record.disabled.value[agent] === true);
      if (record.deleted.value) {
        stage = 'keychain'; previous = await d.keys.read(id); keyTouched = true; await d.keys.delete(id);
      }
      warning = d.sync.keyWinner(record);
      d.sync.markApplied(record); succeeded = true;
    } catch (error) {
      complete = false;
      // 先撤配置，再撤 key；无法撤配置时保留供新配置读取的 key。
      let restored = true;
      if (configTouched && readFileSync(configPath, 'utf8') !== before) { try { d.commit(original); } catch { restored = false; stage = 'config'; } }
      if (keyTouched && restored) {
        try { if (previous === undefined) await d.keys.delete(id); else { await d.keys.write(id, previous); if (await d.keys.read(id) !== previous) throw new Error('readback'); } }
        catch { stage = 'keychain'; }
      }
      if (restored && stage !== 'in-use') restorePauses();
      d.sync.restoreApplied(record.uid, applied);
      const reason = mainReference ? '待删除：请先让本机主聊天改用其他账号'
        : error instanceof Error && error.message === 'provider-busy' ? '对方忙，稍后自动重试'
        : ({ 'key-pending': '这台还没拿到密钥，要两台同时在线', keychain: '钥匙串写入或撤回失败', config: '配置写入失败，等待重试', 'in-use': record.deleted.value ? '待删除：正在使用，空闲后生效' : '待停用：正在使用，空闲后生效' })[stage];
      if (!confirming && d.sync.fail(record.uid, stage, reason)) d.notify?.(d.sync.states().find(s => s.uid === record.uid)!);
    }
    // 提醒/安排重启不参与配置事务；通知失败不能把已确认的 key 回滚。
    if (succeeded) { d.changed(); if (warning) d.notify?.(warning); }
  }
  return complete;
}
