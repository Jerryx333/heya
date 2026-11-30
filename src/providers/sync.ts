import { compactSnapshot, digest, diskRecord, generatedID, retirementFamily, tombstoneDevice, validRetirementFamily, wireField, wireRecord, wireRetirement, wireSnapshot } from './sync-schema.ts';
// 无密钥的同步账本。desired 与 applied 分开，重试不能把尚未应用的远端值当成本机编辑。
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../store/atomic.ts';
import { validateProviders, type ProviderConfig } from '../config/providers.ts';
import type { ModelDef } from '../agents/types.ts';
import { validateCatalog } from '../agents/catalog.ts';
import { credentialFingerprint, providerFamily, validFingerprint } from './identity.ts';
export const PROVIDER_SYNC_FEATURE = 'provider-sync-v4';
export type Agent = 'claude' | 'codex';
export type Hlc = { ms: number; count: number; device: string };
export type Field<T> = { value: T; clock: Hlc };
type CoreValues = { def: Omit<ProviderConfig, 'keyMasked'>; key: { keyRev: string; keyMasked: string; fingerprint?: string };
  agents: Agent[]; disabled: Partial<Record<Agent, boolean>>; catalog: Array<{ agent: Agent; agentId: string; models: ModelDef[] }>; deleted: boolean };
/** 每个 Agent 绑定的账号级非密钥设置；整组可缺（旧版对端），缺就是不改动。 */
export type AccountSettings = Partial<Record<Agent, { webSearch?: boolean; smallModel?: string }>>;
export type ProviderValues = CoreValues & { settings?: AccountSettings };
export type SyncRecord = { uid: string } & { [K in keyof CoreValues]: Field<CoreValues[K]> } & { settings?: Field<AccountSettings> };
export type SyncState = { uid: string; state: 'key-pending' | 'keychain' | 'config' | 'in-use' | 'local-missing' | 'confirmation-pending'; reason: string; at: number };
export type SyncWarning = { uid: string; reason: string; at: number };
export type Retirement = { uid: string; target: string; family: string; fingerprint: string };
export type Snapshot = { version: 1; records: SyncRecord[]; retired?: Retirement[] };
type LegacyRetirement = Pick<Retirement, 'uid' | 'target'> & Partial<Pick<Retirement, 'family' | 'fingerprint'>>;
type Quarantine = { proof: string; id: string; at: number; kept: boolean; name?: string };
export const confirmationReason = '待确认：旧版同步记录缺少凭据世代证明';
type Ledger = { version: 1; verifiedMetadata?: true; verifiedRetirements?: true; device: string; clock: Hlc; records: SyncRecord[]; ids: Record<string, string>;
  applied: Record<string, SyncRecord>; states: SyncState[]; aliases?: Record<string, string>; localDeletes?: string[]; applying?: string[]; warnings?: Array<SyncWarning & { keyRev: string }>;
  /** 本机真正写进账号的 settings。旧版会把没写的 settings 也记进 applied，所以单独记。 */
  quarantine?: Record<string, Quarantine>;
  settingsApplied?: Record<string, Field<AccountSettings>>; retired?: Retirement[]; legacyRetired?: LegacyRetirement[] };
type DiskConfirmation = { state: SyncState; archived?: true; deferred?: { deletion: SyncRecord; appliedKeyRev: string } };
type DiskLedger = Ledger & { pendingConfirmations?: DiskConfirmation[] };
const groups = ['def', 'key', 'agents', 'disabled', 'catalog', 'deleted'] as const;
export const compareClock = (a: Hlc, b: Hlc): number => a.ms - b.ms || a.count - b.count || (a.device < b.device ? -1 : a.device > b.device ? 1 : 0);
export function tick(local: Hlc, device: string, now: number, remote?: Hlc): Hlc {
  const ms = Math.max(now, local.ms, remote?.ms ?? 0);
  return { ms, count: ms === local.ms && ms === remote?.ms ? Math.max(local.count, remote.count) + 1
    : ms === local.ms ? local.count + 1 : ms === remote?.ms ? remote.count + 1 : 0, device };
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
export function providersRev(snapshot: Snapshot): string { return createHash('sha256').update(canonical(compactSnapshot({ ...snapshot, records: [...snapshot.records].sort((a, b) => a.uid < b.uid ? -1 : 1) }))).digest('hex'); }
export function mergeRecord(a: SyncRecord, b: SyncRecord): SyncRecord {
  if (a.uid !== b.uid) throw new Error('invalid-sync');
  if (a.deleted.value && b.deleted.value) {
    const left = wireRecord(a), right = wireRecord(b);
    const order = compareClock(left.deleted.clock, right.deleted.clock) || compareClock(left.key.clock, right.key.clock);
    return order > 0 || order === 0 && canonical(left.key.value) >= canonical(right.key.value) ? left : right;
  }
  if (a.deleted.value || b.deleted.value) return wireRecord(a.deleted.value ? a : b);
  const out = structuredClone({ ...b, ...a });
  for (const group of groups) {
    const winner = compareClock(a[group].clock, b[group].clock) >= 0 ? a : b;
    Object.assign(out, { [group]: structuredClone(winner[group]) });
  }
  const settings = a.settings && b.settings ? (compareClock(a.settings.clock, b.settings.clock) >= 0 ? a.settings : b.settings) : a.settings ?? b.settings;
  if (settings) out.settings = structuredClone(settings);
  return out;
}
const token = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{1,128}$/.test(v) && !['__proto__', 'constructor', 'prototype'].includes(v);
function check(ok: unknown): asserts ok { if (!ok) throw new Error('invalid-sync'); }
function checkMetadata(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    check(!['apikey', 'api_key', 'secret', 'password', 'token', '__proto__', 'constructor', 'prototype'].includes(key.toLowerCase()));
    checkMetadata(item);
  }
}
const validClock = (c: Hlc | undefined): boolean => !!c && token(c.device) && Number.isSafeInteger(c.ms) && c.ms >= 0 && Number.isSafeInteger(c.count) && c.count >= 0;
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
// 与 config/accounts.ts 的账号校验一致：webSearch:false 只对 codex 合法。未知附加字段原样保留。
function checkSettings(field: Field<AccountSettings> | undefined): void {
  if (field === undefined) return;
  check(plain(field) && validClock(field.clock) && plain(field.value));
  for (const [agent, row] of Object.entries(field.value)) {
    check((agent === 'claude' || agent === 'codex') && plain(row));
    check(row.webSearch === undefined || typeof row.webSearch === 'boolean' && (row.webSearch || agent === 'codex'));
    check(row.smallModel === undefined || typeof row.smallModel === 'string' && row.smallModel.length > 0 && row.smallModel.length <= 100 && !/[\s\p{Cc}]/u.test(row.smallModel));
  }
}
function checkRetirement(row: Retirement): void {
  check(row && generatedID(row.uid) && generatedID(row.target) && row.uid !== row.target
    && validRetirementFamily(row.family) && typeof row.fingerprint === 'string' && row.fingerprint.trim() === row.fingerprint && validFingerprint(row.fingerprint));
}

export function parseSnapshot(input: unknown): Snapshot {
  const v = input as Snapshot;
  check(v?.version === 1 && Array.isArray(v.records) && v.records.length <= 10000);
  const seen = new Set<string>();
  for (const r of v.records) {
    check(r && token(r.uid) && !seen.has(r.uid)); seen.add(r.uid);
    check(validClock(r.deleted?.clock) && typeof r.deleted.value === 'boolean');
    check(r.key?.value && token(r.key.value.keyRev));
    check(r.key.value.fingerprint === undefined || typeof r.key.value.fingerprint === 'string' && r.key.value.fingerprint.trim() === r.key.value.fingerprint && validFingerprint(r.key.value.fingerprint));
    if (r.deleted.value) {
      check(generatedID(r.uid) && validClock(r.key.clock));
      continue;
    }
    checkMetadata(r);
    for (const group of groups) {
      check(r[group] && validClock(r[group].clock));
    }
    checkSettings(r.settings);
    validateProviders({ valid: { name: r.def.value?.name, preset: r.def.value?.preset, endpoints: r.def.value?.endpoints, keyMasked: r.key.value.keyMasked } });
    check(Array.isArray(r.agents.value) && r.agents.value.length <= 2 && new Set(r.agents.value).size === r.agents.value.length && r.agents.value.every(a => a === 'claude' || a === 'codex'));
    check(r.disabled.value && Object.entries(r.disabled.value).every(([a, d]) => ['claude', 'codex'].includes(a) && typeof d === 'boolean'));
    check(typeof r.deleted.value === 'boolean' && Array.isArray(r.catalog.value) && r.catalog.value.length <= 2);
    for (const c of r.catalog.value) {
      check(c && ['claude', 'codex'].includes(c.agent) && token(c.agentId) && Array.isArray(c.models) && c.models.length <= 1000);
      // 已知字段沿目录校验；新版本附加字段原样保存在账本中。
      const models = c.models.map(m => Object.fromEntries(Object.entries(m).filter(([k]) =>
        ['id', 'label', 'efforts', 'defaultEffort', 'allowDefaultEffort', 'maker'].includes(k))));
      validateCatalog({ [c.agentId]: { runner: c.agent, label: c.agent, accounts: { synced: { label: '同步', private: true, cost: 'metered', models } } } }, {});
    }
  }
  check(v.retired === undefined || Array.isArray(v.retired) && v.retired.length <= 10000);
  for (const row of v.retired ?? []) checkRetirement(row);
  return structuredClone(wireSnapshot(v));
}
function validateLedger(data: Ledger): void {
  parseSnapshot(data); // 损坏时拒绝，不能清空墓碑。
  check(token(data.device) && data.ids && !Array.isArray(data.ids) && data.applied && !Array.isArray(data.applied) && Array.isArray(data.states));
  const uids = new Set(data.records.map(r => r.uid)), c = data.clock;
  check(validClock(c));
  check(data.quarantine === undefined || plain(data.quarantine) && Object.entries(data.quarantine).every(([uid, row]) =>
    generatedID(uid) && row && /^[a-f0-9]{64}$/.test(row.proof) && typeof row.id === 'string' && row.id.startsWith('sync-') && generatedID(row.id.slice(5)) && row.id.length === 41
    && Number.isSafeInteger(row.at) && typeof row.kept === 'boolean' && (row.name === undefined || typeof row.name === 'string' && [...row.name].length <= 40 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(row.name))));
  // 旧版对齐 uid 时不会跟着改这张表，所以不要求 uid 还在。
  check(data.settingsApplied === undefined || plain(data.settingsApplied) && Object.entries(data.settingsApplied).every(([uid, field]) => token(uid) && field !== undefined));
  for (const field of Object.values(data.settingsApplied ?? {})) checkSettings(field);
  check(Object.entries(data.ids).every(([uid, id]) => uids.has(uid) && typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)));
  check(Object.entries(data.applied).every(([uid, r]) => r && uid === r.uid && uids.has(uid)));
  parseSnapshot({ version: 1, records: Object.values(data.applied) });
  check(data.states.every(s => s && uids.has(s.uid) && ['key-pending', 'keychain', 'config', 'in-use', 'local-missing', 'confirmation-pending'].includes(s.state)
    && typeof s.reason === 'string' && Number.isSafeInteger(s.at)));
  for (const values of [data.applying, data.localDeletes]) check(values === undefined || Array.isArray(values) && values.every(uid => uids.has(uid)));
  check(data.aliases === undefined || data.aliases && !Array.isArray(data.aliases) && Object.entries(data.aliases).every(([uid, target]) => generatedID(uid) && generatedID(target) && !uids.has(uid) && uids.has(target)));
  check(data.legacyRetired === undefined || Array.isArray(data.legacyRetired) && data.legacyRetired.every(row =>
    row && generatedID(row.uid) && generatedID(row.target) && row.uid !== row.target
    && (row.family === undefined && row.fingerprint === undefined || validRetirementFamily(row.family)
      && typeof row.fingerprint === 'string' && validFingerprint(row.fingerprint))));
  check(data.warnings === undefined || Array.isArray(data.warnings) && data.warnings.every(w => w && uids.has(w.uid) && token(w.keyRev) && typeof w.reason === 'string' && Number.isSafeInteger(w.at)));
}
export class ProviderSync {
  readonly path: string;
  private data: Ledger;
  private unresolvedConfirmations: DiskConfirmation[] = [];
  private saved = '';
  private cachedRev?: string;
  private readonly now: () => number;
  constructor(home: string, device?: string, now = Date.now) {
    this.path = join(home, 'provider-sync.json'); this.now = now;
    if (existsSync(this.path)) {
      const old = JSON.parse(readFileSync(this.path, 'utf8')) as DiskLedger;
      const legacy = old.verifiedRetirements !== true;
      const normalized = { ...old, ...(legacy ? { retired: undefined, aliases: undefined } : {}) };
      const uncertainDeletes = new Set<string>();
      if (legacy) {
        // 历史版本接受任意 token UID；旧的非生成 UID 用确定性摘要保留删除状态。
        const remapped = new Map(old.records.filter(row => row.deleted?.value === true && !generatedID(row.uid))
          .map(row => [row.uid, digest(row.uid)]));
        const aliasTargets = new Set(Object.values(old.aliases ?? {}));
        for (const row of old.records) {
          const applied = old.applied[row.uid];
          if (!row.deleted?.value || !aliasTargets.has(row.uid) || applied?.deleted.value !== false
            || old.localDeletes?.includes(row.uid)) continue;
          // 旧版跨 UID 接管会把源 applied 原样搬到目标上。别名本身无法说明墓碑命中了哪个凭据世代。
          if (!row.key.value.fingerprint || row.key.value.fingerprint !== applied.key.value.fingerprint
            || row.key.value.keyRev !== applied.key.value.keyRev || compareClock(row.key.clock, applied.key.clock) !== 0
            || compareClock(row.deleted.clock, applied.deleted.clock) <= 0) uncertainDeletes.add(remapped.get(row.uid) ?? row.uid);
        }
        const uid = (value: string) => remapped.get(value) ?? value;
        const remap = <T>(rows: Record<string, T>, change: (row: T) => T) =>
          Object.fromEntries(Object.entries(rows).map(([id, row]) => [uid(id), change(row)]));
        normalized.records = old.records.map(row => ({ ...row, uid: uid(row.uid) }));
        normalized.ids = remap(old.ids, id => id);
        normalized.applied = remap(old.applied, row => ({ ...row, uid: uid(row.uid) }));
        normalized.states = old.states.map(row => ({ ...row, uid: uid(row.uid) }));
        normalized.warnings = old.warnings?.map(row => ({ ...row, uid: uid(row.uid) }));
        normalized.localDeletes = old.localDeletes?.map(uid);
        normalized.applying = old.applying?.map(uid);
        normalized.settingsApplied = old.settingsApplied && remap(old.settingsApplied, row => row);
        const hints: LegacyRetirement[] = [];
        for (const { uid, target, family, fingerprint } of Array.isArray(old.retired) ? old.retired.filter(Boolean) : []) {
          if (!generatedID(uid) || !generatedID(target) || uid === target) continue;
          const projected = validRetirementFamily(family) ? family
            : typeof family === 'string' && /^(?:address|addresses):/.test(family) ? `sha256:${digest(family)}` : undefined;
          hints.push(projected && typeof fingerprint === 'string' && validFingerprint(fingerprint)
            ? { uid, target, family: projected, fingerprint } : { uid, target });
        }
        for (const [uid, target] of Object.entries(old.aliases ?? {})) {
          if (generatedID(uid) && generatedID(target) && uid !== target && !hints.some(row => row.uid === uid && row.target === target))
            hints.push({ uid, target });
        }
        normalized.legacyRetired = hints.length ? hints : undefined;
      }
      if (old.pendingConfirmations !== undefined) {
        check(Array.isArray(old.pendingConfirmations));
        const records = new Map(normalized.records.map(row => [row.uid, row]));
        const direct = (row: DiskConfirmation) => Number(records.has(row?.state?.uid));
        const restored = new Set<string>();
        const confirmations = [...old.pendingConfirmations].sort((a, b) => direct(b) - direct(a));
        for (const { state, deferred, archived } of confirmations) {
          check(state?.state === 'confirmation-pending' && token(state.uid) && typeof state.reason === 'string'
            && Number.isSafeInteger(state.at) && (!deferred || token(deferred.appliedKeyRev)
              && deferred.deletion?.uid === state.uid && deferred.deletion.deleted?.value === true));
          check(archived === undefined || archived === true);
          const deletion = deferred && parseSnapshot({ version: 1, records: [deferred.deletion] }).records[0]!;
          // 254d1f71 搬移已应用记录时会压平别名，但不会改顶层的待确认项。
          const uid = records.has(state.uid) ? state.uid : old.aliases?.[state.uid];
          const current = uid && records.get(uid), applied = uid && normalized.applied[uid];
          const original = current && current.uid === state.uid;
          const active = current && !current.deleted.value && !normalized.localDeletes?.includes(current.uid);
          if (!archived && current && original && !active && !restored.has(current.uid)) continue;
          const sameGeneration = active && generatedID(current.uid) && Object.hasOwn(normalized.ids, current.uid) && applied && !applied.deleted.value && deferred && deletion
            && applied.key.value.keyRev === deferred.appliedKeyRev && current.key.value.keyRev === deferred.appliedKeyRev
            && current.key.value.fingerprint === applied.key.value.fingerprint && compareClock(current.key.clock, applied.key.clock) === 0
            && (original || compareClock(deletion.deleted.clock, applied.deleted.clock) > 0);
          if (!archived && current && active && !restored.has(current.uid) && sameGeneration) {
            restored.add(current.uid);
            if (deletion) records.set(current.uid, { ...deletion, uid: current.uid });
            normalized.states = [...normalized.states.filter(row => row.uid !== current.uid), { ...state, uid: current.uid }];
            continue;
          }
          this.unresolvedConfirmations.push({ state: { uid: state.uid, state: state.state, reason: state.reason, at: state.at }, ...(archived ? { archived } : {}), ...(deferred && deletion
            ? { deferred: { appliedKeyRev: deferred.appliedKeyRev, deletion: diskRecord(deletion) } } : {}) });
        }
        normalized.records = [...records.values()];
      }
      validateLedger(normalized);
      const { device: owner, clock, ids, applied, states, aliases, localDeletes, applying, warnings, settingsApplied } = normalized;
      const unchecked = new Set(old.verifiedMetadata ? [] : [...applying ?? [], ...states
        .filter(state => state.state === 'key-pending').map(state => state.uid)]);
      for (const uid of uncertainDeletes) unchecked.delete(uid);
      const removed = new Set([...unchecked].filter(uid => !applied[uid]));
      const records = normalized.records.flatMap(record => removed.has(record.uid) ? []
        : [unchecked.has(record.uid) ? applied[record.uid]! : record]);
      this.data = { ...wireSnapshot({ ...normalized, records }), verifiedMetadata: true, verifiedRetirements: true, device: owner,
        clock: wireField({ clock }, null).clock, ids: Object.fromEntries(Object.entries(ids).filter(([uid]) => !removed.has(uid))),
        applied: Object.fromEntries(Object.entries(applied).map(([uid, r]) => [uid, wireRecord(r)])),
        states: [...states.filter(state => !unchecked.has(state.uid) && !uncertainDeletes.has(state.uid)).map(({ uid, state, reason, at }) => ({ uid, state, reason, at })),
          ...[...uncertainDeletes].map((uid): SyncState => ({ uid, state: 'confirmation-pending', reason: confirmationReason, at: this.now() }))],
        quarantine: normalized.quarantine && Object.fromEntries(Object.entries(normalized.quarantine).map(
          ([uid, { proof, id, at, kept, name }]) => [uid, { proof, id, at, kept, name }])),
        legacyRetired: normalized.legacyRetired?.map(({ uid, target, family, fingerprint }) => ({ uid, target, family, fingerprint })),
        aliases: aliases && Object.fromEntries(Object.entries(aliases).filter(([, uid]) => !removed.has(uid))),
        localDeletes: localDeletes?.filter(uid => !removed.has(uid)), applying: applying?.filter(uid => !unchecked.has(uid) && !uncertainDeletes.has(uid)),
        warnings: warnings?.filter(w => !removed.has(w.uid)).map(({ uid, reason, at, keyRev }) => ({ uid, reason, at, keyRev })),
        settingsApplied: settingsApplied && Object.fromEntries(Object.entries(settingsApplied).filter(([uid]) => !applied[uid]?.deleted.value).map(([uid, field]) =>
          [uid, wireField(field, Object.fromEntries(Object.entries(field.value).map(
            ([agent, { webSearch, smallModel }]) => [agent, { webSearch, smallModel }])))])) };
      this.saved = JSON.stringify(old);
      this.save();
    } else {
      const id = device ?? randomUUID();
      this.data = { version: 1, verifiedMetadata: true, verifiedRetirements: true, device: id, clock: { ms: 0, count: 0, device: id }, records: [], ids: {}, applied: {}, states: [] };
    }
    this.saved = JSON.stringify(this.diskLedger());
    if (device) this.data.device = device;
  }
  snapshot(): Snapshot {
    const retired = this.data.retired?.slice().sort((a, b) => canonical(a).localeCompare(canonical(b)));
    return structuredClone(wireSnapshot({ version: 1, records: this.data.records, ...(retired?.length ? { retired } : {}) }));
  }
  rev(): string { return this.cachedRev ??= providersRev(this.snapshot()); }
  resolve(uid: string): string {
    let resolved = uid;
    const visited = new Set<string>();
    while (!visited.has(resolved)) {
      visited.add(resolved);
      if (this.data.records.some(row => row.uid === resolved)) return resolved;
      const next = this.data.aliases?.[resolved] ?? this.data.retired?.find(row => row.uid === resolved)?.target;
      if (!next) break;
      resolved = next;
    }
    return uid;
  }
  id(uid: string): string | undefined { return this.data.ids[this.resolve(uid)]; }
  uid(id: string): string | undefined { return Object.keys(this.data.ids).find(uid => this.data.ids[uid] === id
    && (!this.data.records.find(r => r.uid === uid)?.deleted.value || this.data.applied[uid]?.deleted.value === false)); }
  // settings 只认本机真正写过的那份；旧版记下的不算，升级后要重新应用一次。
  applied(uid: string): SyncRecord | undefined {
    const record = structuredClone(this.data.applied[uid]), settings = this.data.settingsApplied?.[uid];
    if (!record) return;
    if (settings) record.settings = structuredClone(settings); else delete record.settings;
    return record;
  }
  private setApplied(uid: string, record: SyncRecord | undefined): void {
    if (record) this.data.applied[uid] = wireRecord(record); else delete this.data.applied[uid];
    if (record && !record.deleted.value && record.settings) (this.data.settingsApplied ??= {})[uid] = structuredClone(record.settings); else delete this.data.settingsApplied?.[uid];
  }
  unresolvedStates(): SyncState[] { return structuredClone(this.unresolvedConfirmations.filter(row => !row.archived).map(row => row.state)); }
  private unresolvedActionId(uid: string): string { return digest(`provider-archive\0${uid}`); }
  unresolvedActions(): Array<SyncState & { id: string; archiveOnly: true }> {
    return this.unresolvedStates().map(state => ({ ...state, id: this.unresolvedActionId(state.uid), archiveOnly: true }));
  }
  archiveUnresolved(id: string): boolean {
    const rows = this.unresolvedConfirmations.filter(row => !row.archived && this.unresolvedActionId(row.state.uid) === id);
    if (!rows.length) return false;
    for (const row of rows) row.archived = true;
    try { this.save(); }
    catch (error) { for (const row of rows) delete row.archived; throw error; }
    return true;
  }
  states(): SyncState[] { return structuredClone(this.data.states); }
  pending(uid: string): boolean { return this.data.applying?.includes(uid) === true || this.data.states.some(s => s.uid === uid); }
  awaitingConfirmation(uid: string): boolean { return this.data.states.some(row => row.uid === uid && row.state === 'confirmation-pending'); }
  canDeletePending(uid: string): boolean {
    const applied = this.data.applied[uid];
    return this.awaitingConfirmation(uid) && this.id(uid) !== undefined && applied?.deleted.value === false;
  }
  resumeLegacyDelete(record: SyncRecord, key: string | undefined): boolean {
    const applied = this.data.applied[record.uid];
    const fingerprint = applied?.key.value.fingerprint;
    const hints = this.data.legacyRetired?.filter(row => row.target === record.uid);
    // v3 接管墓碑时会改写 applied.uid，保留被接管源的凭据。只有已应用的规范世代才可续跑。
    const family = applied && retirementFamily(applied.def.value);
    if (!record.deleted.value || !applied || applied.deleted.value || !fingerprint || !family || !key || !hints?.length
      || hints.some(hint => hint.family !== family || !hint.fingerprint || hint.fingerprint === fingerprint)
      || tombstoneDevice(applied.key.clock.device) !== record.key.clock.device || record.key.clock.device !== record.deleted.clock.device
      || compareClock({ ...applied.key.clock, device: record.key.clock.device }, record.key.clock) >= 0 || compareClock(record.key.clock, record.deleted.clock) >= 0
      || credentialFingerprint(key, fingerprint) !== fingerprint
      || !hints.some(hint => credentialFingerprint(key, hint.fingerprint!) === hint.fingerprint)) return false;
    return true;
  }
  quarantines(): Array<Quarantine & { uid: string }> {
    return Object.entries(this.data.quarantine ?? {}).map(([uid, row]) => ({ uid, ...row }));
  }
  quarantine(uid: string): Quarantine | undefined { return this.data.quarantine?.[uid]; }
  quarantineProof(uid: string, proof: string, name: string): void {
    const prior = this.quarantine(uid);
    (this.data.quarantine ??= {})[uid] = { proof, id: prior?.proof === proof ? prior.id : `sync-${randomUUID()}`, at: this.now(), kept: false, name };
    this.save();
  }
  keepQuarantine(id: string): boolean {
    const entry = Object.entries(this.data.quarantine ?? {}).find(([uid, row]) => row.id === id && !row.kept && !this.id(uid));
    if (!entry) return false;
    entry[1].kept = true;
    this.save();
    return true;
  }
  clearQuarantine(uid: string): void {
    if (!this.quarantine(uid)) return;
    delete this.data.quarantine![uid];
    this.save();
  }
  legacyProof(record: SyncRecord, incomingDeletes: ReadonlyMap<string, SyncRecord>): string | undefined {
    const targets = this.legacyTargets(record, incomingDeletes);
    if (!targets?.size) return;
    return digest(canonical([record.key, retirementFamily(record.def.value), [...targets.values()]
      .sort((a, b) => a.record.uid.localeCompare(b.record.uid))
      .map(({ record: target, proofs }) => [target.uid, target.key, target.deleted, this.awaitingConfirmation(target.uid), [...proofs].sort()])]));
  }
  private legacyTargets(record: SyncRecord, incomingDeletes: ReadonlyMap<string, SyncRecord>) {
    const hints = this.data.legacyRetired;
    if (record.deleted.value || !hints?.length || this.data.records.some(row => row.uid === record.uid && row.deleted.value)) return;
    const bySource = new Map<string, LegacyRetirement[]>();
    for (const hint of hints) {
      const list = bySource.get(hint.uid);
      if (list) list.push(hint); else bySource.set(hint.uid, [hint]);
    }
    const candidates = bySource.get(record.uid);
    if (!candidates) return;
    const localRecords = new Map(this.data.records.map(row => [row.uid, row]));
    const deletedTargets = (uid: string): SyncRecord[] => {
      const seen = new Set([record.uid]), pending = [uid], deleted: SyncRecord[] = [];
      while (pending.length) {
        const current = pending.pop()!;
        if (seen.has(current)) continue;
        seen.add(current);
        const local = localRecords.get(current), incoming = incomingDeletes.get(current);
        const target = incoming && local ? mergeRecord(local, incoming) : local ?? incoming;
        if (target?.deleted.value) deleted.push(target);
        else if (!target) for (const edge of bySource.get(current) ?? []) pending.push(edge.target);
      }
      return deleted;
    };
    const family = retirementFamily(record.def.value), fingerprint = record.key.value.fingerprint;
    const targets = new Map<string, { record: SyncRecord; proofs: Set<string> }>();
    for (const hint of candidates) {
      for (const target of deletedTargets(hint.target)) {
        let entry = targets.get(target.uid);
        if (!entry) { entry = { record: target, proofs: new Set() }; targets.set(target.uid, entry); }
        if (hint.fingerprint && family && hint.family === family && fingerprint) entry.proofs.add(hint.fingerprint);
      }
    }
    return targets;
  }
  legacyActivity(record: SyncRecord, key: string, incomingDeletes: ReadonlyMap<string, SyncRecord>): 'deleted' | 'confirm' | undefined {
    const targets = this.legacyTargets(record, incomingDeletes);
    if (!targets) return;
    const fingerprint = record.key.value.fingerprint;
    const matches = (reference: string) => reference === fingerprint || credentialFingerprint(key, reference) === reference;
    let confirm = false;
    for (const { record: target, proofs } of targets.values()) {
      if (!proofs.size) { confirm = true; continue; }
      if (![...proofs].some(matches)) continue; // 源已独立换钥。
      const reference = target.key.value.fingerprint;
      if (!this.awaitingConfirmation(target.uid) && reference && matches(reference)) return 'deleted';
      confirm = true;
    }
    return confirm ? 'confirm' : undefined;
  }
  begin(uid: string): void { if (this.pending(uid)) return; this.data.applying = [...new Set([...(this.data.applying ?? []), uid])]; this.save(); }
  warnings(): SyncWarning[] { return (this.data.warnings ?? []).map(({ uid, reason, at }) => ({ uid, reason, at })); }
  keyWinner(record: SyncRecord): SyncWarning | undefined {
    const old = this.data.applied[record.uid];
    if (!old || old.key.clock.device !== this.data.device || old.key.value.keyRev === record.key.value.keyRev
      || this.data.warnings?.some(w => w.uid === record.uid && w.keyRev === record.key.value.keyRev)) return;
    const warning = { uid: record.uid, reason: '密钥已采用另一台的较新版本', at: this.now(), keyRev: record.key.value.keyRev };
    (this.data.warnings ??= []).push(warning); this.save();
    return { uid: warning.uid, reason: warning.reason, at: warning.at };
  }
  private diskLedger() {
    const confirmations = new Map(this.data.states.filter(state => state.state === 'confirmation-pending').map(state => [state.uid, state]));
    const pendingConfirmations = [...this.unresolvedConfirmations];
    const records = this.data.records.map(record => {
      const state = confirmations.get(record.uid), applied = this.data.applied[record.uid];
      if (state && record.deleted.value && applied && !applied.deleted.value) {
        pendingConfirmations.push({ state, deferred: { deletion: diskRecord(record), appliedKeyRev: applied.key.value.keyRev } });
        return applied;
      }
      if (state) pendingConfirmations.push({ state });
      return diskRecord(record);
    });
    return { ...this.data, records, states: this.data.states.filter(state => !confirmations.has(state.uid)),
      ...(pendingConfirmations.length ? { pendingConfirmations } : {}),
      applied: Object.fromEntries(Object.entries(this.data.applied).map(([uid, record]) => [uid, diskRecord(record)])) };
  }
  save(): void {
    validateLedger(this.data);
    const ledger = this.diskLedger(), next = JSON.stringify(ledger);
    if (next === this.saved) return;
    atomicWritePrivate(this.path, `${JSON.stringify(ledger, null, 2)}\n`);
    this.saved = next; this.cachedRev = undefined;
  }
  deleteLocal(id: string): void {
    const uid = this.uid(id), old = uid && this.applied(uid);
    if (!uid || !old) return;
    this.data.localDeletes = [...new Set([...(this.data.localDeletes ?? []), uid])];
    this.local(id, { def: old.def.value, key: old.key.value, agents: [], disabled: old.disabled.value, catalog: [], deleted: true });
  }
  intendDelete(id: string): void {
    const uid = this.uid(id);
    if (uid) { this.data.localDeletes = [...new Set([...(this.data.localDeletes ?? []), uid])]; this.save(); }
  }
  deletionIntended(uid: string): boolean { return this.data.localDeletes?.includes(uid) === true; }
  map(uid: string, id: string): void { this.data.ids[uid] = id; this.save(); }
  markApplied(r: SyncRecord): void {
    this.setApplied(r.uid, r); this.data.states = this.data.states.filter(s => s.uid !== r.uid);
    this.data.applying = this.data.applying?.filter(uid => uid !== r.uid); this.save();
  }
  restoreApplied(uid: string, record: SyncRecord | undefined): void {
    this.setApplied(uid, record); this.save();
  }
  fail(uid: string, state: SyncState['state'], reason: string): boolean {
    this.data.applying = this.data.applying?.filter(id => id !== uid);
    if (this.data.states.some(s => s.uid === uid && s.state === state && s.reason === reason)) { this.save(); return false; }
    this.data.states = this.data.states.filter(s => s.uid !== uid); this.data.states.push({ uid, state, reason, at: this.now() }); this.save(); return true;
  }
  local(id: string, values: ProviderValues, forceKey = false, force: Array<keyof ProviderValues> = []): SyncRecord {
    let uid = this.uid(id) ?? randomUUID();
    let old = this.data.records.find(r => r.uid === uid);
    const fingerprint = values.key.fingerprint;
    // v1 对端可能把不同凭据对齐到一个 UID。首次确认凭据时，为本机实际持有的账号建立新世代。
    if (old && !old.deleted.value && !old.key.value.fingerprint && fingerprint && !this.pending(uid)) {
      const nextUid = createHash('sha256').update(`heya-provider-uid-v2\0${uid}\0${fingerprint}`).digest('hex');
      this.removeRecord(uid);
      uid = nextUid;
      old = undefined;
    }
    const applied = this.data.applied[uid];
    const confirmation = forceKey && this.data.states.find(row => row.uid === uid && row.state === 'confirmation-pending');
    if (confirmation && applied && !applied.deleted.value) {
      // An explicit rotation invalidates confirmation for the old local generation.
      this.unresolvedConfirmations.push({ state: confirmation, ...(old?.deleted.value
        ? { deferred: { deletion: diskRecord(old), appliedKeyRev: applied.key.value.keyRev } } : {}) });
      this.data.states = this.data.states.filter(state => state !== confirmation);
      old = applied;
    }
    const settings = this.data.settingsApplied?.[uid];
    const next = old ? structuredClone(old) : { uid } as SyncRecord;
    let changed = false;
    for (const group of groups) if (!old || canonical(values[group]) !== canonical(applied?.[group].value) || group === 'key' && forceKey || force.includes(group)) {
      this.data.clock = tick(this.data.clock, this.data.device, this.now());
      Object.assign(next, { [group]: { value: structuredClone(values[group]), clock: this.data.clock } }); changed = true;
    }
    // 不给 settings 就是不改动：本机从没设过、也没应用过对方的值时不发这一组。
    const ownSettings = values.settings !== undefined && canonical(values.settings) !== canonical(settings?.value);
    if (ownSettings) {
      this.data.clock = tick(this.data.clock, this.data.device, this.now());
      next.settings = { value: structuredClone(values.settings!), clock: this.data.clock }; changed = true;
    }
    if (changed) {
      this.data.records = this.data.records.filter(r => r.uid !== uid); this.data.records.push(wireRecord(next)); this.data.ids[uid] = id;
      // applied 是实际本机值，不把远端尚未应用的字段冒充成本机值。
      if (values.deleted && this.deletionIntended(uid)) {
        this.data.states = this.data.states.filter(state => state.uid !== uid || state.state !== 'confirmation-pending');
      }
      this.setApplied(uid, { ...Object.fromEntries([['uid', uid], ...groups.map(g => [g, { value: structuredClone(values[g]), clock: next[g].clock }])]) as SyncRecord,
        ...(ownSettings ? { settings: next.settings } : settings ? { settings } : {}) });
      this.save();
    }
    return next;
  }
  retireDuplicate(id: string, keep: string): void {
    const uid = this.uid(id), target = this.uid(keep);
    const source = this.data.records.find(r => r.uid === uid);
    const retained = this.data.records.find(r => r.uid === target);
    if (!source || !retained || source.uid === retained.uid) return;
    if (source.deleted.value || retained.deleted.value || providerFamily(source.def.value) !== providerFamily(retained.def.value) && this.retirementTarget(source) !== retained.uid)
      throw new Error('identity-changed');
    this.retire(source, retained);
    this.save();
  }
  retirementTarget(source: SyncRecord): string | undefined {
    if (source.deleted.value) return;
    const fingerprint = source.key.value.fingerprint, family = retirementFamily(source.def.value);
    if (!fingerprint || !family) return;
    const edges = (this.data.retired ?? []).filter(row => row.family === family);
    let uid = source.uid;
    const seen = new Set<string>();
    while (!seen.has(uid)) {
      seen.add(uid);
      const targets = new Set(edges.filter(row => row.uid === uid && (uid !== source.uid || row.fingerprint === fingerprint))
        .map(row => row.target));
      if (targets.size !== 1) return;
      uid = [...targets][0]!;
      if (this.data.records.some(row => row.uid === uid) || !edges.some(row => row.uid === uid)) return uid;
    }
  }
  private retire(source: SyncRecord, target: SyncRecord): void {
    this.rememberRetirement(source, target.uid);
    this.removeRecord(source.uid);
  }
  private rememberRetirement(source: SyncRecord, target: string): void {
    const { uid } = source, family = retirementFamily(source.def.value), fingerprint = source.key.value.fingerprint;
    if (!family || !fingerprint || !generatedID(uid) || !generatedID(target)) return;
    this.addRetirement({ uid, target, family, fingerprint });
  }
  private addRetirement(row: Retirement): void {
    checkRetirement(row);
    const retired = this.data.retired ??= [];
    const edges = retired.filter(edge => edge.family === row.family);
    if (edges.some(edge => edge.uid === row.uid && edge.fingerprint === row.fingerprint)) return;
    const pending = [row.target], seen = new Set<string>();
    while (pending.length) {
      const target = pending.pop()!;
      if (target === row.uid) return;
      if (seen.has(target)) continue;
      seen.add(target);
      pending.push(...edges.filter(edge => edge.uid === target).map(edge => edge.target));
    }
    retired.push(wireRetirement(row));
  }
  private removeRecord(uid: string): void {
    this.data.records = this.data.records.filter(r => r.uid !== uid);
    delete this.data.ids[uid];
    this.setApplied(uid, undefined);
    this.data.states = this.data.states.filter(row => row.uid !== uid);
    this.data.warnings = this.data.warnings?.filter(row => row.uid !== uid);
    this.data.applying = this.data.applying?.filter(value => value !== uid);
    this.data.localDeletes = this.data.localDeletes?.filter(value => value !== uid);
    for (const alias of Object.keys(this.data.aliases ?? {})) {
      if (this.data.aliases![alias] === uid) delete this.data.aliases![alias];
    }
  }
  merge(input: unknown, canAlign: (record: SyncRecord, incoming: SyncRecord) => boolean = sameProviderAccount, canDelete: (record: SyncRecord) => boolean = () => true,
    canRetire: (edge: Retirement) => boolean = () => false): Snapshot {
    const remote = parseSnapshot(input);
    const align = (record: SyncRecord, incoming: SyncRecord) =>
      generatedID(record.uid) && generatedID(incoming.uid) && canAlign(record, incoming);
    for (const row of remote.retired ?? []) if (canRetire(row)) this.addRetirement(row);
    for (const incoming of remote.records) {
      if (this.data.retired?.some(row => row.uid === incoming.uid && row.fingerprint === incoming.key.value.fingerprint && !incoming.deleted.value && row.family === retirementFamily(incoming.def.value))
        && !this.data.ids[incoming.uid]) continue;
      const alias = this.data.aliases?.[incoming.uid] ?? incoming.uid;
      const target = this.data.records.find(row => row.uid === alias);
      if (alias !== incoming.uid && (!target || !align(target, incoming) || incoming.deleted.value)) {
        if (incoming.deleted.value) continue;
        delete this.data.aliases![incoming.uid];
      }
      let r = { ...incoming, uid: this.data.aliases?.[incoming.uid] ?? incoming.uid };
      let old = this.data.records.find(item => item.uid === r.uid);
      if (!old) old = this.data.records.find(item => !item.deleted.value
        && (canDelete(item) && this.retirementTarget(item) === r.uid || !r.deleted.value && align(item, r)));
      if (old && old.uid !== r.uid) {
        const uid = r.deleted.value || this.retirementTarget(old) === r.uid ? r.uid
          : this.retirementTarget(r) === old.uid ? old.uid : [old.uid, r.uid].sort()[0]!;
        const other = uid === old.uid ? r.uid : old.uid;
        this.rememberRetirement(other === old.uid ? old : r, uid);
        const aliases = this.data.aliases ??= {};
        for (const key of Object.keys(aliases)) if (aliases[key] === other) aliases[key] = uid;
        aliases[other] = uid;
        if (this.data.ids[old.uid]) this.data.ids[uid] = this.data.ids[old.uid]!;
        const applied = this.data.applied[old.uid];
        if (applied) this.data.applied[uid] = { ...applied, uid };
        const written = this.data.settingsApplied?.[old.uid];
        if (written) this.data.settingsApplied![uid] = written;
        if (other !== uid) { delete this.data.ids[other]; delete this.data.applied[other]; delete this.data.settingsApplied?.[other]; }
        this.data.states = this.data.states.map(state => state.uid === other ? { ...state, uid } : state);
        this.data.warnings = this.data.warnings?.map(w => w.uid === other ? { ...w, uid } : w);
        this.data.applying = this.data.applying?.map(v => v === other ? uid : v);
        this.data.localDeletes = this.data.localDeletes?.map(v => v === other ? uid : v);
        this.data.records = this.data.records.filter(item => item.uid !== old!.uid);
        if (r.deleted.value) {
          old = undefined;
          r = { ...r, uid };
        } else {
          const preferred = old.def.value.preset && !r.def.value.preset ? old
            : r.def.value.preset && !old.def.value.preset ? r : old.uid === uid ? old : r;
          const combined = mergeRecord({ ...old, uid }, { ...r, uid });
          const def = { ...preferred.def.value,
            endpoints: { ...old.def.value.endpoints, ...r.def.value.endpoints, ...preferred.def.value.endpoints } };
          const agents = [...new Set([...old.agents.value, ...r.agents.value])].sort();
          const catalog = [...new Map([...old.catalog.value, ...r.catalog.value, ...preferred.catalog.value].map(entry => [entry.agent, entry])).values()]
            .sort((a, b) => a.agent.localeCompare(b.agent));
          for (const [group, value] of Object.entries({ def, agents, catalog }) as Array<['def' | 'agents' | 'catalog', unknown]>) {
            if (canonical(combined[group].value) === canonical(value)) continue;
            this.data.clock = tick(this.data.clock, this.data.device, this.now(), combined[group].clock);
            Object.assign(combined, { [group]: { value, clock: this.data.clock } });
          }
          old = undefined; r = combined;
        }
      }
      const merged = old ? mergeRecord(old, r) : r;
      if (!old || canonical(merged) !== canonical(old)) {
        for (const clock of [...groups.map(group => r[group].clock), ...(r.settings ? [r.settings.clock] : [])]) if (compareClock(clock, this.data.clock) > 0)
          this.data.clock = tick(this.data.clock, this.data.device, this.now(), clock);
      }
      this.data.records = this.data.records.filter(item => item.uid !== r.uid); this.data.records.push(merged);
    }
    this.save(); return this.snapshot();
  }
}

export function sameProviderAccount(a: SyncRecord, b: SyncRecord): boolean {
  const family = providerFamily(a.def.value);
  return !!family && family === providerFamily(b.def.value) && !!a.key.value.fingerprint
    && a.key.value.fingerprint === b.key.value.fingerprint;
}
