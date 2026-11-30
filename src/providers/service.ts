import { setTimeout as delay } from 'node:timers/promises';
import { retirementFamily } from './sync-schema.ts';
import { providerAccountLabel } from './binding-migration.ts';
import { createCredentialFingerprint, credentialFingerprint, providerFamily } from './identity.ts';
import { migrateIdentities, readProviderKeys, startupProviderCandidates } from './identity-migration.ts';
import { isWindows, privateFiles } from '../platform/index.ts';
import { fileKeychain } from './file-keys.ts';
import { ProviderDeadline } from './deadline.ts';
// Heya 自管 API key 供应商；钥匙串先验证，配置一次原子写入。
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, isAbsolute } from 'node:path';
import { accountReferences } from '../agents/account-use.ts';
import type { Catalog } from '../agents/types.ts';
import { MAGPIE_ID } from '../config/accounts.ts';
import { validateProviders, type ProviderTable, type ProviderConfig } from '../config/providers.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { Store } from '../store/index.ts';
import { readRaw, writeRaw, setAccountDisabled, accountsView, AccountError, type Raw } from '../setup/account.ts';
import { SecurityKeychain, keyCommand, type Keychain } from './keychain.ts';
import { migrateProviders, migrationState, migrationFailureView, type MigrationState, type MigrationDeps, type MigrationResult } from './migrate.ts';
import { maskKey, maskKeyEverywhere, ProviderError } from './http.ts';
import { testKey, listModels } from './probe.ts';
import { fetchBalance, supportsBalance, type Balance } from './balance.ts';
import { getPreset, fetchPresets, type Endpoints, type PresetCard } from './presets.ts';
import { ProviderSync, compareClock, confirmationReason, parseSnapshot, type ProviderValues, type Snapshot, type SyncRecord, type SyncState, type SyncWarning } from './sync.ts';
import { captureLocal, pauseBindings } from './sync-local.ts';
import { applyRecords, type FetchKey } from './sync-apply.ts';
import { sealKey } from './key-seal.ts';
import { adoptLegacyKeychains, type LegacyFailure } from './legacy-keychain.ts';
import type { SecurityRunner } from './keychain.ts';
import type { Elsewhere } from './subscriptions.ts';
export type ProviderBinding = { agent: 'claude' | 'codex'; account: string; disabled: boolean; inUse: boolean };
export type ProviderRow = { id: string; uid?: string; name: string; preset?: string; keyMasked?: string;
  /** The provider's API addresses (no key in them), for the details page. */
  endpoints: { chat?: string; responses?: string; anthropic?: string }; agentsAvailable: Array<'claude' | 'codex'>; bound: ProviderBinding[] };
export type LegacyRow = { account: string; label: string; agent: 'claude' | 'codex' | 'pi' | 'native-api'; kind: 'api' | 'native-api'; legacy: true; accounts?: Array<{ account: string; label: string; agent: LegacyRow['agent']; kind: LegacyRow['kind'] }> };
export type ProviderList = { providers: ProviderRow[] | { error: 'unreadable' }; legacy: LegacyRow[]; migration: MigrationState;
  sync: { pending: Array<SyncState & { id?: string; name?: string; source?: string; remoteOnly?: boolean; archiveOnly?: boolean; canDelete?: boolean }>; warnings: SyncWarning[]; legacy: LegacyFailure[]; blocked: Array<{ computer: string; reason: string }> }; elsewhere: Elsewhere[] };

export type AddTarget = { preset: string } | { custom: { name: string; chat?: string; responses?: string; anthropic?: string } };
export type AddAgents = Array<'claude' | 'codex'>;

/** Every refusal and failure the service reports, already classified (see classifyHttp). */
export class ApiProviderError extends Error {
  readonly code: 'bad-key' | 'forbidden' | 'no-balance' | 'network' | 'other' | 'invalid' | 'not-found' | 'in-use' | 'config' | 'exists' | 'no-pending';
  /** For `exists`: the provider already configured that the page can offer to use instead. */
  readonly existing?: string;
  constructor(code: ApiProviderError['code'], message: string, existing?: string) { super(message); this.name = 'ApiProviderError'; this.code = code; if (existing) this.existing = existing; }
}

class IdentityCheckpointChanged extends Error {}

class ConfigRollbackError extends ApiProviderError {
  constructor() { super('config', '配置写入失败且无法撤回；钥匙串条目已保留'); }
}

const AGENTS: AddAgents = ['claude', 'codex'];
function pickProviderId(base: string, taken: ReadonlySet<string>): string {
  const root = base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/[-._]+$/, '').slice(0, 64).replace(/^[^a-z0-9]+/, '') || 'provider';
  if (!MAGPIE_ID.test(root)) throw new ApiProviderError('invalid', '供应商名字起不出合法的 id');
  for (let n = 1; ; n++) {
    const id = n === 1 ? root : `${root.slice(0, 63 - String(n).length)}-${n}`;
    if (!taken.has(id) && MAGPIE_ID.test(id)) return id;
  }
}

/** HTTP failures of the key check (and of `provider test`, through its ✗ line) → one table. */
export function classifyHttp(status: number, body: string): { code: ApiProviderError['code']; message: string } {
  if (status === 401) return { code: 'bad-key', message: '密钥不对：拉取模型清单被拒绝（401）' };
  if (status === 403) return { code: 'forbidden', message: '没有权限（403）' };
  if (status === 402 || /insufficient|balance|余额/i.test(body)) return { code: 'no-balance', message: '余额不够' };
  return { code: 'other', message: `请求被拒绝（${status}）` };
}


export type ApiProviderDeps = { heyaHome: string; changed(): void; keychain?: Keychain; fetch?: typeof fetch; migration?: Omit<MigrationDeps, 'heyaHome' | 'keychain'>;
  device?: string; starting?: () => boolean; now?: () => number; inUse?: (names: string[]) => boolean; notifySync?: (state: (SyncState | SyncWarning) & { name?: string }) => void; legacyRead?: SecurityRunner };
export class ApiProviders {
  private readonly deps: ApiProviderDeps;
  private readonly keys: Keychain;
  private busy = false;
  private writeEpoch = 0;
  private syncStore?: ProviderSync;
  private sharedStore?: Store;
  private captured = '';
  private syncStamp = '';
  private unverified = new Map<string, { record: SyncRecord; id: string; state: SyncState }>();
  private startupFailures: MigrationState['failed'] = [];
  private store(): Store { return this.sharedStore ??= new Store(join(this.deps.heyaHome, 'heya.db')); }
  close(): void { this.sharedStore?.close(); this.sharedStore = undefined; }
  startupFailure(stage: string, reason: string): void {
    this.startupFailures = this.startupFailures.filter(f => f.id !== stage);
    this.startupFailures.push({ id: stage, name: '供应商', reason, at: new Date().toISOString() });
  }
  private migrationView(): MigrationState {
    return { failed: [...migrationState(this.deps.heyaHome).failed, ...this.startupFailures].map(migrationFailureView) };
  }
  private stamp(file: string): string {
    try { const s = statSync(join(this.deps.heyaHome, file)); return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; } catch { return ''; }
  }
  private legacyFailures: LegacyFailure[] = [];
  private syncView: () => { elsewhere: Elsewhere[]; blocked: Array<{ computer: string; reason: string }> } = () => ({ elsewhere: [], blocked: [] });
  private syncPeer?: { name(device: string): string | undefined; retry(peer: string, uid: string): Promise<void> };
  constructor(deps: ApiProviderDeps) { this.deps = deps; this.keys = deps.keychain ?? (isWindows ? fileKeychain(deps.heyaHome, privateFiles) : new SecurityKeychain()); }
  private sync(): ProviderSync {
    const stamp = this.stamp('provider-sync.json');
    if (!this.syncStore || stamp !== this.syncStamp) {
      try { this.syncStore = new ProviderSync(this.deps.heyaHome, this.deps.device, this.deps.now); this.syncStamp = stamp; }
      catch { throw new ApiProviderError('config', '供应商同步记录读不懂，请检查文件后重试'); }
    }
    return this.syncStore;
  }
  private recordLocal(keyId?: string, changedId?: string, force: Array<keyof ProviderValues> = [], fingerprints?: ReadonlyMap<string, string | undefined>): void {
    const sync = this.sync(), store = this.store();
    const pauses = JSON.stringify(store.prepare('SELECT target FROM pauses ORDER BY target').all());
    const fingerprint = () => `${this.stamp('config.json')}|${this.stamp('provider-sync.json')}|${pauses}`;
    if (!fingerprints && !keyId && !changedId && fingerprint() === this.captured) return;
    captureLocal(this.deps.heyaHome, sync, keyId, changedId, force, store, fingerprints);
    this.syncStamp = this.stamp('provider-sync.json'); this.captured = fingerprint();
  }
  configureSync(device: string, view: typeof this.syncView, peer?: typeof this.syncPeer): void {
    this.deps.device = device; this.syncStore = undefined; this.syncView = view; this.syncPeer = peer;
  }
  async retrySync(id: string): Promise<{ id: string; sync: ProviderList['sync'] }> {
    const sync = this.sync(), waiting = [...this.unverified.values()].find(row => row.id === id);
    const pending = waiting?.state ?? sync.states().find(state => sync.id(state.uid) === id);
    if (!pending) throw new ApiProviderError('no-pending', '没有待处理的同步');
    const record = waiting?.record ?? sync.snapshot().records.find(r => r.uid === pending.uid)!;
    const clocks = [record.key.clock, record.def.clock, record.agents.clock, record.disabled.clock, record.catalog.clock, record.deleted.clock, ...(record.settings ? [record.settings.clock] : [])];
    const peer = record.key.clock.device !== this.deps.device ? record.key.clock.device
      : clocks.filter(clock => clock.device !== this.deps.device).sort((a, b) => compareClock(b, a))[0]?.device;
    if (!peer || !this.syncPeer) throw new ApiProviderError('network', '暂时连不上来源电脑，请稍后重试');
    try { await this.syncPeer.retry(peer, pending.uid); }
    catch { throw new ApiProviderError('network', '同步重试失败，请稍后重试'); }
    return { id, sync: this.list().sync };
  }
  keepQuarantined(id: string): Promise<{ id: string; sync: ProviderList['sync'] }> {
    return this.mutate(async () => {
      const sync = this.sync();
      if (!sync.archiveUnresolved(id)) {
        this.recordLocal();
        if (!this.sync().keepQuarantine(id)) throw new ApiProviderError('no-pending', '没有待处理的同步');
      }
      return { id, sync: this.list().sync };
    }, '', false);
  }
  async deletePendingProvider(id: string): Promise<{ id: string; sync: ProviderList['sync'] }> {
    await this.remove(id, true);
    return { id, sync: this.list().sync };
  }
  snapshot(): { providersRev: string; snapshot: Snapshot } {
    if (this.deps.starting?.()) return { providersRev: '', snapshot: { version: 1, records: [] } };
    try {
      if (!this.busy) this.recordLocal();
      const sync = this.sync(); return { providersRev: sync.rev(), snapshot: sync.snapshot() };
    } catch {
      this.startupFailure('sync-state', '供应商同步记录读写失败，请检查文件后重试');
      return { providersRev: '', snapshot: { version: 1, records: [] } };
    }
  }
  hasPendingSync(): boolean {
    if (this.deps.starting?.()) return false;
    if (!this.busy) this.recordLocal();
    const sync = this.sync();
    return this.unverified.size > 0 || sync.snapshot().records.some(record => sync.pending(record.uid));
  }
  adoptLegacy(timeoutMs = 10_000, capture = true): Promise<void> {
    return this.mutate(async () => {
      const result = await adoptLegacyKeychains(this.deps.heyaHome, isWindows ? this.keys : this.deps.keychain, this.deps.legacyRead, new ProviderDeadline(timeoutMs));
      this.legacyFailures = result.failed;
      if (capture) this.recordLocal();
    }, '', capture, !capture);
  }
  applyRemote(snapshot: unknown, fetchKey: FetchKey, onlyUID?: string): Promise<boolean> {
    return this.mutate(async () => {
      this.recordLocal();
      const sync = this.sync(), remote = parseSnapshot(snapshot);
      const verified = new Set<string>();
      const opened = new Map<string, string>(), ready: SyncRecord[] = [];
      let accepted = true;
      const configPath = join(this.deps.heyaHome, 'config.json'), before = readFileSync(configPath, 'utf8');
      const localKeys = new Map<string, string>();
      const localSnapshot = sync.snapshot(), locals = localSnapshot.records;
      const localsByUID = new Map(locals.map(row => [row.uid, row]));
      for (const local of locals) {
        const id = sync.id(local.uid);
        if (!id || local.deleted.value) continue;
        const key = await this.keys.read(id).catch(() => undefined);
        if (key) localKeys.set(local.uid, key);
        if (key && local.key.value.fingerprint && credentialFingerprint(key, local.key.value.fingerprint) === local.key.value.fingerprint) verified.add(local.uid);
      }
      const waitForProof = (record: SyncRecord, state: SyncState['state'], reason: string) => {
        accepted = false;
        const prior = this.unverified.get(record.uid);
        const pending: SyncState = { uid: record.uid, state, reason, at: Date.now() };
        this.unverified.set(record.uid, { record, id: prior?.id ?? sync.id(record.uid) ?? `sync-${randomUUID()}`, state: pending });
        if (!prior || prior.state.reason !== reason) this.deps.notifySync?.(pending);
      };
      const noIncomingDeletes = new Map<string, SyncRecord>();
      const remoteDeletes = new Map(remote.records.filter(row => row.deleted.value).map(row => [row.uid, row]));
      // Cached proofs can skip the key request only when all relevant tombstones
      // are already local. New tombstones must pass the normal metadata checks.
      for (const record of remote.records) {
        const cached = sync.quarantine(record.uid);
        if (cached && !sync.id(record.uid) && cached.proof === sync.legacyProof(record, noIncomingDeletes)
          && cached.proof === sync.legacyProof(record, remoteDeletes)) continue;
        if (cached) sync.clearQuarantine(record.uid);
        const fingerprint = record.key.value.fingerprint;
        // Independently salted fingerprints cannot be indexed by credential before opening the peer key.
        const old = localsByUID.get(record.uid);
        let key = old && localKeys.get(old.uid);
        const matchesLocal = key !== undefined && (fingerprint
          ? verified.has(record.uid) && old?.key.value.fingerprint === fingerprint || credentialFingerprint(key, fingerprint) === fingerprint
          : old?.key.value.keyRev === record.key.value.keyRev);
        if (!matchesLocal) key = undefined;
        let reason = '这台还没拿到密钥，要两台同时在线';
        if (!key && !record.deleted.value) {
          try { key = await fetchKey(record.uid, record.key.value.keyRev); }
          catch (error) { if (error instanceof Error && error.message === 'provider-busy') reason = '对方忙，稍后自动重试'; }
        }
        if (!key && !record.deleted.value) {
          waitForProof(record, 'key-pending', reason);
          continue;
        }
        const metadata = JSON.stringify(record);
        if ([...localKeys.values()].some(secret => maskKeyEverywhere(metadata, secret) !== metadata) || key && (!record.deleted.value && (key.length > 1000 || /[\s\p{Cc}"\\]/u.test(key)
          || maskKey(key) !== record.key.value.keyMasked || fingerprint && !matchesLocal && credentialFingerprint(key, fingerprint) !== fingerprint)
          || maskKeyEverywhere(metadata, key) !== metadata)) {
          accepted = false; this.unverified.delete(record.uid); continue;
        }
        const previouslyOpened = opened.get(record.key.value.keyRev);
        if (key && previouslyOpened && previouslyOpened !== key) { accepted = false; continue; }
        if (key) opened.set(record.key.value.keyRev, key);
        ready.push(record);
      }
      if (readFileSync(configPath, 'utf8') !== before) throw new ApiProviderError('config', '供应商配置已变化，请重试');
      const incomingDeletes = new Map(ready.filter(row => row.deleted.value).map(row => [row.uid, row]));
      const eligible = ready.filter(record => {
        const key = !record.deleted.value && opened.get(record.key.value.keyRev);
        const legacy = key && sync.legacyActivity(record, key, incomingDeletes);
        if (legacy === 'deleted') { this.unverified.delete(record.uid); return false; }
        if (legacy === 'confirm') {
          const proof = !sync.id(record.uid) && sync.legacyProof(record, incomingDeletes);
          if (proof) {
            sync.quarantineProof(record.uid, proof, record.def.value.name);
            this.deps.notifySync?.({ uid: record.uid, name: record.def.value.name, state: 'confirmation-pending',
              reason: confirmationReason, at: Date.now() });
            this.unverified.delete(record.uid);
          } else waitForProof(record, 'confirmation-pending', confirmationReason);
          return false;
        }
        return true;
      });
      const readyByUID = new Map(eligible.map(row => [row.uid, row]));
      const knownRetirements = localSnapshot.retired ?? [];
      const proof = (uid: string) => {
        const local = localsByUID.get(uid), row = local ? sync.applied(uid) : readyByUID.get(uid);
        if (!row || row.deleted.value || !row.key.value.fingerprint) return;
        const key = local ? localKeys.get(uid) : opened.get(row.key.value.keyRev);
        const fingerprint = row.key.value.fingerprint;
        if (!key || local && !(local.key.value.fingerprint === fingerprint ? verified.has(uid)
          : credentialFingerprint(key, fingerprint) === fingerprint)) return;
        return { key, fingerprint, family: retirementFamily(row.def.value) };
      };
      sync.merge({ ...remote, records: eligible }, (local, incoming) => verified.has(local.uid) && !!incoming.key.value.fingerprint
        && !!providerFamily(local.def.value) && providerFamily(local.def.value) === providerFamily(incoming.def.value)
        && localKeys.get(local.uid) === opened.get(incoming.key.value.keyRev), local => verified.has(local.uid), edge => {
        if (knownRetirements.some(row => row.uid === edge.uid && row.target === edge.target
          && row.family === edge.family && row.fingerprint === edge.fingerprint)) return true;
        const source = proof(edge.uid), target = proof(edge.target);
        if (source?.fingerprint !== edge.fingerprint || source.family !== edge.family
          || target?.family !== edge.family || source.key !== target.key) return false;
        const metadata = JSON.stringify(edge);
        return maskKeyEverywhere(metadata, source.key) === metadata
          && [...localKeys.values()].every(key => maskKeyEverywhere(metadata, key) === metadata);
      });
      for (const record of eligible) {
        const waiting = this.unverified.get(record.uid), uid = sync.resolve(record.uid);
        if (waiting && !sync.id(uid) && sync.snapshot().records.some(row => row.uid === uid)) sync.map(uid, waiting.id);
        this.unverified.delete(record.uid);
      }
      const complete = await applyRecords({ home: this.deps.heyaHome, sync, keys: this.keys, commit: raw => this.commit(raw),
        addAccounts: (raw, id, row, agents) => this.addAccounts(raw, id, row, agents), changed: this.deps.changed,
        inUse: this.deps.inUse, notify: state => this.deps.notifySync?.({ ...state,
          name: sync.snapshot().records.find(r => r.uid === state.uid)?.def.value.name }) }, async (_uid, keyRev) => opened.get(keyRev),
        onlyUID ? sync.resolve(onlyUID) : undefined);
      if (complete) await this.deduplicate();
      return complete && accepted;
    });
  }
  async provideKey(from: string, to: string, input: unknown): Promise<{ status: number; body: unknown }> {
    if (this.busy || this.deps.starting?.()) return { status: 423, body: { error: 'provider-busy' } };
    return this.mutate(async () => {
      const request = input as { uid?: unknown; keyRev?: unknown; publicKey?: unknown };
      if (!request || typeof request.uid !== 'string' || typeof request.keyRev !== 'string' || typeof request.publicKey !== 'string') return { status: 400, body: { error: 'invalid' } };
      this.recordLocal(); const sync = this.sync(), record = sync.snapshot().records.find(r => r.uid === request.uid);
      const applied = record && sync.applied(record.uid), id = record && sync.id(record.uid);
      if (!record || record.deleted.value || record.key.value.keyRev !== request.keyRev || applied?.key.value.keyRev !== request.keyRev || !id)
        return { status: 409, body: { error: 'key-revision' } };
      const key = await this.keys.read(id);
      if (!key || maskKey(key) !== record.key.value.keyMasked || record.key.value.fingerprint && credentialFingerprint(key, record.key.value.fingerprint) !== record.key.value.fingerprint) return { status: 409, body: { error: 'key-pending' } };
      try { return { status: 200, body: sealKey(key, request.publicKey, { uid: record.uid, keyRev: request.keyRev, from, to }) }; }
      catch { return { status: 400, body: { error: 'invalid-seal' } }; }
    });
  }
  private async deduplicate(limit: number | AbortSignal = 10_000, announce = true, phase: 'all' | 'startup' | 'fingerprints' = 'all'): Promise<string[]> {
    const background = typeof limit !== 'number';
    let deadline = new ProviderDeadline(limit);
    const startupKeys = () => this.deps.keychain || isWindows ? this.keys : new SecurityKeychain({ signal: deadline.controller.signal });
    try {
      const path = join(this.deps.heyaHome, 'config.json'), before = readFileSync(path, 'utf8');
      const raw = readRaw(this.deps.heyaHome), sync = this.sync();
      let epoch = this.writeEpoch;
      let syncStamp = this.stamp('provider-sync.json');
      const providers = validateProviders(raw.providers) ?? {};
      const candidates = phase === 'startup' && !isWindows ? startupProviderCandidates(this.deps.heyaHome, providers, sync) : undefined;
      const secrets = await readProviderKeys(raw, startupKeys(), deadline, candidates);
      const first = new Map<string, string>(), duplicates = new Set<string>();
      for (const [id, secret] of secrets) {
        const family = providerFamily(providers[id]!);
        if (!family || !secret) continue;
        const identity = JSON.stringify([family, secret]), prior = first.get(identity);
        if (prior) { duplicates.add(prior); duplicates.add(id); }
        else first.set(identity, id);
      }
      const fingerprints = new Map<string, string>();
      const check = () => {
        deadline.controller.signal.throwIfAborted();
        if (readFileSync(path, 'utf8') !== before || this.stamp('provider-sync.json') !== syncStamp || this.writeEpoch !== epoch) {
          if (background) throw new IdentityCheckpointChanged();
          throw new ApiProviderError('config', '供应商配置或同步记录已变化，请重试');
        }
      };
      const saveFingerprints = () => {
        check();
        if (fingerprints.size) {
          this.recordLocal(undefined, undefined, [], fingerprints);
          syncStamp = this.stamp('provider-sync.json');
        }
        fingerprints.clear();
      };
      const checkpoint = async () => {
        if (!background) { saveFingerprints(); return; }
        await this.identityWrite(limit, async () => {
          saveFingerprints();
          epoch++;
        });
      };
      for (const [id, secret] of secrets) {
        const uid = sync.uid(id);
        if (uid && sync.pending(uid)) continue;
        const previous = sync.applied(uid ?? '')?.key.value.fingerprint;
        if (!secret || phase === 'startup' && !isWindows && !duplicates.has(id)) continue;
        const reference = previous?.startsWith('s1.') ? previous : undefined;
        // Duplicates are about to be removed. Validate their current key against the cleanup journal's fingerprint.
        if (reference && !duplicates.has(id)) continue;
        if (background) { deadline.close(); deadline = new ProviderDeadline(limit, true); }
        const fingerprint = await deadline.run(() => createCredentialFingerprint(secret, reference));
        if (fingerprint === previous) continue;
        fingerprints.set(id, fingerprint);
        if (fingerprints.size === 8) await checkpoint();
      }
      if (fingerprints.size) await checkpoint();
      if (phase === 'fingerprints') return [];
      const finish = async () => {
        check();
        if (background) { deadline.close(); deadline = new ProviderDeadline(limit, true); }
        const migrated = await migrateIdentities(this.deps.heyaHome, startupKeys(), this.sync(), raw => {
          this.commit(raw);
          if (announce) this.deps.changed();
        }, secrets, deadline);
        deadline.controller.signal.throwIfAborted();
        this.recordLocal();
        return migrated;
      };
      return background ? await this.identityWrite(limit, finish) : await finish();
    } finally { deadline.close(); }
  }
  private async identityWrite<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    while (this.busy) await delay(25, undefined, { signal });
    signal.throwIfAborted();
    this.busy = true;
    try { return await work(); }
    finally { this.writeEpoch++; this.busy = false; }
  }
  async migrateIdentity(limit?: number | AbortSignal, phase: 'all' | 'startup' | 'fingerprints' = 'all'): Promise<void> {
    if (typeof limit !== 'object') {
      await this.mutate(async () => { await this.deduplicate(limit, phase === 'all', phase); }, '', true, phase === 'startup');
      return;
    }
    await this.identityWrite(limit, async () => this.recordLocal());
    for (let attempt = 0; ; attempt++) {
      try { await this.deduplicate(limit, phase === 'all', phase); return; }
      catch (error) {
        if (!(error instanceof IdentityCheckpointChanged) || attempt === 4) throw error;
        await this.identityWrite(limit, async () => this.recordLocal());
      }
    }
  }
  presets(): Promise<PresetCard[]> { return fetchPresets(); }
  migrate(): Promise<MigrationResult> {
    return this.mutate(async () => {
      const deadline = Date.now() + Math.min(10_000, this.deps.migration?.timeoutMs ?? 10_000);
      const result = await migrateProviders({ ...this.deps.migration, heyaHome: this.deps.heyaHome, keychain: this.deps.keychain });
      const legacy = await adoptLegacyKeychains(this.deps.heyaHome, isWindows ? this.keys : this.deps.keychain, this.deps.legacyRead, new ProviderDeadline(deadline - Date.now()));
      this.legacyFailures = legacy.failed; const merged = await this.deduplicate(deadline - Date.now(), false); this.startupFailures = [];
      if (result.migrated.length || legacy.migrated.length || merged.length) this.deps.changed();
      return { ...result, failed: result.failed.map(migrationFailureView), migrated: [...result.migrated, ...legacy.migrated, ...merged] };
    });
  }
  private providers(raw = readRaw(this.deps.heyaHome)): ProviderTable { return validateProviders(raw.providers) ?? {}; }
  private row(id: string): ProviderConfig & { id: string } {
    const providers = this.providers();
    if (!Object.hasOwn(providers, id)) throw new ApiProviderError('not-found', '没有这个供应商');
    return { ...providers[id]!, id };
  }
  list(): ProviderList {
    const view = this.syncView();
    let sync: ProviderSync | undefined;
    try { if (!this.deps.starting?.()) sync = this.sync(); } catch { this.startupFailure('sync-state', '供应商同步记录读写失败，请检查文件后重试'); }
    const snapshot = sync?.snapshot();
    const pending: ProviderList['sync']['pending'] = (sync?.states() ?? []).map(state => {
      const record = snapshot?.records.find(r => r.uid === state.uid);
      const device = record?.key.clock.device;
      const source = device && device !== this.deps.device ? this.syncPeer?.name(device) : undefined;
      return { ...state, id: sync!.id(state.uid), ...(sync!.canDeletePending(state.uid) ? { canDelete: true } : {}), name: (record?.deleted.value ? sync!.applied(state.uid) : record)?.def.value.name, ...(source ? { source } : {}) };
    });
    pending.push(...(sync?.unresolvedActions() ?? []));
    pending.push(...[...this.unverified.values()].map(({ record, id, state }) => {
      const source = this.syncPeer?.name(record.key.clock.device);
      return { ...state, id, name: state.state === 'confirmation-pending' ? record.def.value.name : undefined, ...(source ? { source } : {}) };
    }));
    pending.push(...(sync?.quarantines() ?? []).filter(row => !row.kept && !sync?.id(row.uid)).map(({ uid, id, at, name }) =>
      ({ uid, id, at, name, state: 'confirmation-pending' as const, reason: confirmationReason, remoteOnly: true })));
    const extra = { sync: { pending, warnings: (sync?.warnings() ?? []).map(w => ({ ...w, name: snapshot?.records.find(r => r.uid === w.uid)?.def.value.name })), legacy: this.legacyFailures, blocked: view.blocked }, elsewhere: view.elsewhere };
    let raw: Raw;
    try { raw = readRaw(this.deps.heyaHome); } catch { return { ...extra, providers: { error: 'unreadable' }, legacy: [], migration: this.migrationView() }; }
    const accounts = raw.accounts ?? {};
    const legacy: LegacyRow[] = [];
    const groups = new Map<string, LegacyRow>();
    for (const [name, value] of Object.entries(accounts)) {
      const entry = value as { kind?: unknown; label?: unknown; agent?: unknown; magpie?: unknown; provider?: unknown; apiKeyCommand?: unknown };
      if (entry.kind !== 'native-api' && (entry.kind !== 'api' || typeof entry.magpie === 'string' || typeof entry.provider === 'string')) continue;
      const member = { account: name, label: String(entry.label ?? name),
        agent: (entry.kind === 'native-api' ? 'native-api' : entry.agent) as LegacyRow['agent'], kind: entry.kind as LegacyRow['kind'] };
      // Compare argv literally; never execute a secret reader or return it in the API.
      const command = entry.apiKeyCommand;
      const file = Array.isArray(command) && command.length === 2 && ['/bin/cat', '/usr/bin/cat'].includes(command[0])
        && typeof command[1] === 'string' && isAbsolute(command[1]) ? normalize(command[1]) : undefined;
      const key = file ? `file:${file}` : Array.isArray(command) && command.length > 0 ? JSON.stringify(command) : `account:${name}`;
      const existing = groups.get(key);
      if (existing) existing.accounts!.push(member);
      else {
        const row: LegacyRow = { ...member, legacy: true, accounts: [member] };
        groups.set(key, row);
        legacy.push(row);
      }
    }

    try {
      const disabled = raw.agentCatalogVersion === 1 ? new Map(accountsView(this.deps.heyaHome).accounts.map(row => [row.name, row.disabled])) : undefined;
      return { ...extra, providers: Object.entries(this.providers(raw)).map(([id, row]) => ({
        id, uid: sync?.uid(id), name: row.name, ...(row.preset ? { preset: row.preset } : {}), keyMasked: row.keyMasked,
        endpoints: shownEndpoints(row.endpoints), agentsAvailable: this.available(row.endpoints),
        bound: this.boundAccounts(id, raw).map(([account, agent]) => ({ account, agent,
          disabled: disabled?.get(account) ?? accounts[account]?.disabled === true, inUse: accountInUse(this.deps.heyaHome, account, this.store(), raw) })),
      })), legacy, migration: this.migrationView() };
    } catch { return { ...extra, providers: { error: 'unreadable' }, legacy, migration: this.migrationView() }; }
  }
  private available(endpoints: Endpoints): AddAgents { return AGENTS.filter(agent => agent === 'claude' ? !!endpoints.anthropic : !!endpoints.responses); }
  private checkAgents(agents: AddAgents, endpoints?: Endpoints): AddAgents {
    if (!Array.isArray(agents) || !agents.length || !agents.every(agent => AGENTS.includes(agent)) || new Set(agents).size !== agents.length)
      throw new ApiProviderError('invalid', 'agents 要是 claude、codex 的非空列表');
    if (endpoints && agents.some(agent => !this.available(endpoints).includes(agent))) throw new ApiProviderError('invalid', '这个供应商没有所选 Agent 的接口');
    return agents;
  }
  private checkKey(key: string): void {
    if (typeof key !== 'string' || !key || key.length > 1000 || /[\s\p{Cc}"\\]/u.test(key)) throw new ApiProviderError('invalid', '密钥格式不对');
  }
  private boundAccounts(id: string, raw = readRaw(this.deps.heyaHome)): Array<[string, 'claude' | 'codex']> {
    return Object.entries(raw.accounts ?? {}).filter(([, entry]) => entry.kind === 'api' && entry.provider === id && AGENTS.includes(entry.agent as 'claude' | 'codex'))
      .map(([name, entry]) => [name, entry.agent as 'claude' | 'codex']);
  }
  private assertUnused(names: string[]): void {
    for (const name of names) if (accountInUse(this.deps.heyaHome, name)) throw new ApiProviderError('in-use', `${name} 正被座位或主会话用着，先换掉再删`);
  }
  // 所有写操作共用忙锁：网络 / 钥匙串 await 期间，第二个请求不能覆盖同一份 key 或配置。
  private async mutate<T>(work: () => Promise<T>, key = '', capture = true, startup = false): Promise<T> {
    if (this.busy || !startup && this.deps.starting?.()) throw new ApiProviderError('config', '供应商正在修改，请稍后重试');
    this.busy = true;
    try {
      if (capture) this.recordLocal(); else this.sync();
      return await work();
    }
    catch (error) {
      if (error instanceof ApiProviderError) throw new ApiProviderError(error.code, maskKeyEverywhere(error.message, key), error.existing);
      if (error instanceof ProviderError) throw new ApiProviderError(error.code, maskKeyEverywhere(error.message, key));
      if (error instanceof AccountError) throw new ApiProviderError('config', '供应商配置写入失败');
      throw new ApiProviderError('config', '供应商操作失败，请检查配置和钥匙串');
    } finally { this.writeEpoch++; this.busy = false; }
  }
  private commit(raw: Raw): void {
    const path = join(this.deps.heyaHome, 'config.json'), before = readFileSync(path, 'utf8');
    try { writeRaw(this.deps.heyaHome, raw); }
    catch (error) {
      // 原子 rename 已完成、目录 fsync 仍可能失败；先恢复配置，再让调用方撤回钥匙串。
      try { if (readFileSync(path, 'utf8') !== before) atomicWritePrivate(path, before); }
      catch { throw new ConfigRollbackError(); }
      throw error;
    }
  }
  private addAccounts(raw: Raw, id: string, row: ProviderConfig, agents: AddAgents): string[] {
    const accounts = raw.accounts = { ...raw.accounts }, names: string[] = [];
    const model = row.preset ? getPreset(row.preset)?.model : undefined;
    for (const agent of agents) {
      let name = 'api';
      for (let n = 2; Object.hasOwn(accounts, name) || existsSync(join(this.deps.heyaHome, 'accounts', name)); n++) name = `api-${n}`;
      const smallModel = typeof model === 'string' ? model : model?.[agent];
      accounts[name] = { kind: 'api', agent, provider: id, apiKeyCommand: keyCommand(id),
        baseUrl: accountBase(agent === 'claude' ? row.endpoints.anthropic! : row.endpoints.responses!),
        ...(smallModel ? { smallModel } : {}),
        label: providerAccountLabel(row.name, agent) };
      names.push(name);
    }
    return names;
  }
  private async findAccount(current: ProviderTable, row: Pick<ProviderConfig, 'preset' | 'endpoints'>, key: string, except?: string) {
    const family = providerFamily(row);
    if (!family) return;
    for (const [id, candidate] of Object.entries(current)) {
      if (id !== except && providerFamily(candidate) === family && await this.keys.read(id).catch(() => undefined) === key) return [id, candidate] as const;
    }
  }
  add(target: AddTarget, key: string, agents: AddAgents): Promise<{ id: string; accounts: string[] }> {
    return this.mutate(async () => {
      this.checkKey(key); this.checkAgents(agents);
      const preset = 'preset' in target ? getPreset(target.preset) : undefined;
      if ('preset' in target && !preset) throw new ApiProviderError('invalid', '没有这个预设');
      const source = preset ?? ('custom' in target ? target.custom : undefined)!;
      const endpoints: Endpoints = {};
      for (const kind of ['chat', 'responses', 'anthropic'] as const) if (source[kind]) endpoints[kind] = accountBase(source[kind]);
      if (!source.name?.trim() || [...source.name].length > 40 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(source.name) || !Object.keys(endpoints).length)
        throw new ApiProviderError('invalid', '自定义供应商要写名字和至少一个接口地址');
      // 用户可编辑的元数据也不能夹带本次明文 key。
      if (maskKeyEverywhere(JSON.stringify(source), key) !== JSON.stringify(source)) throw new ApiProviderError('invalid', '供应商信息不能包含密钥');
      const current = this.providers();
      const same = await this.findAccount(current, { preset: preset?.id, endpoints }, key);
      if (same) {
        const [id, existing] = same;
        const combined = { ...existing, endpoints: { ...endpoints, ...existing.endpoints } };
        this.checkAgents(agents, combined.endpoints);
        const before = readFileSync(join(this.deps.heyaHome, 'config.json'), 'utf8');
        const raw = readRaw(this.deps.heyaHome), bound = this.boundAccounts(id, raw);
        const missing = agents.filter(agent => !bound.some(([, present]) => present === agent));
        if (missing.length || Object.keys(combined.endpoints).length !== Object.keys(existing.endpoints).length) {
          await testKey({ endpoints: combined.endpoints, key, agents, model: preset?.model }, { fetch: this.deps.fetch });
          if (readFileSync(join(this.deps.heyaHome, 'config.json'), 'utf8') !== before) throw new ApiProviderError('config', '供应商配置已变化，请重试');
          const accounts = this.addAccounts(raw, id, combined, missing);
          this.commit({ ...raw, providers: { ...this.providers(raw), [id]: combined } });
          this.recordLocal(undefined, id, ['def', 'agents', 'catalog']);
          this.deps.changed();
          return { id, accounts };
        }
        throw new ApiProviderError('exists', `已经有 ${existing.name}，可以直接用它，或者给它换密钥`, id);
      }
      this.checkAgents(agents, endpoints);
      const id = pickProviderId(preset?.id ?? source.name, new Set(Object.keys(current)));
      await testKey({ endpoints, key, agents, model: preset?.model }, { fetch: this.deps.fetch });
      if (await this.keys.read(id) !== undefined) throw new ApiProviderError('config', '钥匙串已有同名条目，未覆盖');
      const row: ProviderConfig = { name: source.name.trim(), endpoints, keyMasked: maskKey(key), ...(preset ? { preset: preset.id } : {}) };
      let names: string[];
      try {
        await this.keys.write(id, key);
        if (await this.keys.read(id) !== key) throw new ApiProviderError('config', '钥匙串写入后读回不一致');
        const raw = readRaw(this.deps.heyaHome);
        names = this.addAccounts(raw, id, row, agents);
        this.commit({ ...raw, providers: { ...this.providers(raw), [id]: row } });
      } catch (error) {
        if (error instanceof ConfigRollbackError) throw error;
        try { await this.keys.delete(id); } catch { throw new ApiProviderError('config', '添加失败，钥匙串撤回失败'); }
        throw error;
      }
      pauseBindings(this.deps.heyaHome, readRaw(this.deps.heyaHome), names, false);
      this.recordLocal(id, undefined, [], new Map([[id, credentialFingerprint(key)]])); this.deps.changed(); return { id, accounts: names };
    }, key);
  }
  changeKey(id: string, key: string): Promise<void> {
    return this.mutate(async () => {
      this.checkKey(key);
      const row = this.row(id), bound = this.boundAccounts(id).map(([, agent]) => agent);
      const same = await this.findAccount(this.providers(), row, key, id);
      if (same) throw new ApiProviderError('exists', `已经有 ${same[1].name}，可以直接用它`, same[0]);
      await testKey({ endpoints: row.endpoints, key, agents: bound.length ? bound : this.available(row.endpoints), model: row.preset ? getPreset(row.preset)?.model : undefined }, { fetch: this.deps.fetch });
      if (maskKeyEverywhere(JSON.stringify(row), key) !== JSON.stringify(row)) throw new ApiProviderError('invalid', '供应商信息不能包含密钥');
      const previous = await this.keys.read(id);
      try {
        await this.keys.write(id, key);
        if (await this.keys.read(id) !== key) throw new ApiProviderError('config', '钥匙串写入后读回不一致');
        const raw = readRaw(this.deps.heyaHome), providers = this.providers(raw);
        providers[id] = { ...providers[id]!, keyMasked: maskKey(key) };
        this.commit({ ...raw, providers });
      } catch (error) {
        if (error instanceof ConfigRollbackError) throw error;
        try { if (previous === undefined) await this.keys.delete(id); else await this.keys.write(id, previous); }
        catch { throw new ApiProviderError('config', '换密钥失败，恢复旧钥匙串条目失败'); }
        throw error;
      }
      this.recordLocal(id, undefined, [], new Map([[id, credentialFingerprint(key)]])); this.deps.changed();
    }, key);
  }
  refreshModels(id: string): Promise<string[]> {
    return this.mutate(async () => {
      const row = this.row(id), key = await this.keys.read(id);
      if (!key) throw new ApiProviderError('config', '钥匙串里取不到 API 密钥');
      return listModels(row, key, { fetch: this.deps.fetch });
    });
  }
  setAgents(id: string, agents: AddAgents): Promise<void> {
    return this.mutate(async () => {
      const row = this.row(id); this.checkAgents(agents, row.endpoints);
      const raw = readRaw(this.deps.heyaHome), bound = this.boundAccounts(id, raw);
      const dropped = bound.filter(([, agent]) => !agents.includes(agent)).map(([name]) => name);
      this.assertUnused(dropped);
      for (const name of dropped) delete raw.accounts![name];
      const added = this.addAccounts(raw, id, row, agents.filter(agent => !bound.some(([, existing]) => existing === agent)));
      writeRaw(this.deps.heyaHome, raw);
      pauseBindings(this.deps.heyaHome, readRaw(this.deps.heyaHome), added, false);
      this.recordLocal(undefined, id, ['agents', 'catalog']); this.deps.changed();
    });
  }
  remove(id: string, confirmation = false): Promise<void> {
    return this.mutate(async () => {
      const sync = this.sync(), uid = sync.uid(id);
      if (confirmation && (!uid || !sync.canDeletePending(uid))) throw new ApiProviderError('no-pending', '没有待处理的同步');
      this.row(id);
      const raw = readRaw(this.deps.heyaHome), names = this.boundAccounts(id, raw).map(([name]) => name);
      this.assertUnused(names);
      this.sync().intendDelete(id);
      for (const name of names) delete raw.accounts![name];
      // 先移除账号；保留供应商记录至钥匙串删除成功，失败时可重试删除。
      writeRaw(this.deps.heyaHome, raw);
      try {
        await this.keys.delete(id);
        const latest = readRaw(this.deps.heyaHome), providers = this.providers(latest);
        delete providers[id]; writeRaw(this.deps.heyaHome, { ...latest, providers }); this.sync().deleteLocal(id); this.recordLocal();
      } finally {
        // changed 会安排 daemon 重启；钥匙串操作结束后才通知，失败也要使已删除的账号生效。
        this.deps.changed();
      }
    });
  }
  setDisabled(id: string, disabled: boolean): void {
    if (this.busy || this.deps.starting?.()) throw new ApiProviderError('config', '供应商正在修改，请稍后重试');
    this.recordLocal();
    this.row(id);
    for (const [account] of this.boundAccounts(id)) setAccountDisabled(this.deps.heyaHome, account, disabled);
    this.recordLocal(undefined, id, ['disabled']);
    this.deps.changed();
  }
  async balances(timeoutMs: number): Promise<Array<Balance & { label: string }>> {
    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const checkDeadline = () => { if (Date.now() >= deadline) throw new ApiProviderError('network', '余额读取超时'); };
    const work = async () => {
      const rows: Array<Balance & { label: string }> = [];
      const representatives = new Map<string, { id: string; row: ProviderConfig; canRead: boolean }>();
      const sync = this.sync();
      for (const [id, row] of Object.entries(this.providers())) {
        checkDeadline();
        const uid = sync.uid(id), fingerprint = uid ? sync.applied(uid)?.key.value.fingerprint : undefined;
        const family = providerFamily(row);
        const identity = fingerprint && family ? JSON.stringify([family, fingerprint]) : `id:${id}`;
        const canRead = supportsBalance(row.endpoints);
        const previous = representatives.get(identity);
        // 替换代表时保留该身份在配置中首次出现的位置。
        if (!previous || (canRead && !previous.canRead)) representatives.set(identity, { id, row, canRead });
      }
      for (const { id, row, canRead } of representatives.values()) {
        checkDeadline();
        let balance: Balance;
        try {
          // 不支持余额的供应商不需要解锁钥匙串。
          const key = canRead ? await this.keys.read(id) ?? '' : '';
          checkDeadline();
          balance = await fetchBalance({ ...row, id }, key, { fetch: this.deps.fetch, timeoutMs: Math.max(1, deadline - Date.now()) });
        } catch { balance = { provider: id, balance: '', error: 'unreadable', at: new Date().toISOString() }; }
        checkDeadline();
        rows.push({ ...balance, label: row.name });
      }
      return rows;
    };
    try {
      return await Promise.race([work(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ApiProviderError('network', '余额读取超时')), Math.max(1, timeoutMs));
      })]);
    } finally { clearTimeout(timer); }
  }
}
export function shownEndpoints(endpoints: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(endpoints)) {
    if (!value) continue;
    try { const url = new URL(value); url.search = ''; url.hash = ''; url.username = ''; url.password = ''; out[name] = url.toString(); } catch { /* not a URL: not shown */ }
  }
  return out;
}

// The address an account calls: one with a query, fragment or user:password is refused with a
// reason, as the account checks would refuse it anyway (the key comes from the keychain).
function accountBase(url: string): string {
  let parsed: URL | undefined;
  try { parsed = new URL(url); } catch { /* checked below */ }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new ApiProviderError('invalid', '这个供应商的接口地址带了参数或账号密码，Heya 接不了；换成不带这些的地址再试');
  }
  return url;
}

export const PROVIDER_STATUS_CODES: Record<string, number> = { exists: 409, 'no-pending': 409, 'bad-key': 400, forbidden: 403, 'no-balance': 402, network: 502, other: 502, invalid: 400, 'not-found': 404, 'in-use': 409, config: 500 };

// The same judgement `removeAccount` makes (a seat, a catalog pick or the main chat naming the
// account): a bound account that is in use refuses to be removed or dropped.
export function accountInUse(heyaHome: string, name: string, sharedStore?: Store, config?: Raw): boolean {
  let raw: Record<string, unknown>;
  try { raw = config ?? JSON.parse(readFileSync(join(heyaHome, 'config.json'), 'utf8')) as Record<string, unknown>; } catch { return false; }
  if (raw.agentCatalogVersion === 1) {
    const store = sharedStore ?? new Store(join(heyaHome, 'heya.db'));
    try { return accountReferences(store, raw.agents as Catalog, name).length > 0; } finally { if (!sharedStore) store.close(); }
  }
  const seats = Object.values((raw.seats as Record<string, { account?: unknown }> | undefined) ?? {});
  return (raw.agent as { account?: unknown } | undefined)?.account === name || seats.some(seat => seat?.account === name);
}
