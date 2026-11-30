import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_ID, validateProviders, type ProviderConfig } from '../config/providers.ts';
import { readRaw, type Raw } from '../setup/account.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { credentialFingerprint, providerFamily, validFingerprint } from './identity.ts';
import { keyCommand, type Keychain } from './keychain.ts';
import type { ProviderDeadline } from './deadline.ts';
import { Store } from '../store/index.ts';
import type { Catalog } from '../agents/types.ts';
import { mergeProviderBindings, updateProviderPicks } from './binding-migration.ts';
import type { ProviderSync } from './sync.ts';

type Duplicate = { id: string; keep: string; fingerprint: string; targetFingerprint: string };

export async function readProviderKeys(raw: Raw, keys: Keychain, deadline?: ProviderDeadline, ids = Object.keys(validateProviders(raw.providers) ?? {})): Promise<Map<string, string | undefined>> {
  const result = new Map<string, string | undefined>();
  for (const id of ids) {
    const key = await (deadline ? deadline.run(() => keys.read(id)) : keys.read(id)).catch(() => undefined);
    deadline?.controller.signal.throwIfAborted();
    result.set(id, key || undefined);
  }
  return result;
}

function readCleanup(journal: string): Duplicate[] {
  const pending: Duplicate[] = existsSync(journal) ? JSON.parse(readFileSync(journal, 'utf8')) : [];
  if (!Array.isArray(pending) || pending.some(row => !row || typeof row.id !== 'string' || !PROVIDER_ID.test(row.id)
    || typeof row.keep !== 'string' || !PROVIDER_ID.test(row.keep) || row.keep === row.id
    || typeof row.fingerprint !== 'string' || !validFingerprint(row.fingerprint)
    || typeof row.targetFingerprint !== 'string' || !validFingerprint(row.targetFingerprint))) throw new Error('invalid-cleanup');
  return pending;
}

export function startupProviderCandidates(home: string, providers: Record<string, ProviderConfig>, sync: ProviderSync): string[] {
  const families = new Map<string, string[]>();
  for (const [id, row] of Object.entries(providers)) {
    const family = providerFamily(row);
    if (!family) continue;
    let ids = families.get(family);
    if (!ids) families.set(family, ids = []);
    ids.push(id);
  }
  const candidates = new Set([...families.values()].filter(ids => ids.length > 1).flat());
  for (const { id, keep } of readCleanup(join(home, 'provider-identity-cleanup.json'))) {
    if (!Object.hasOwn(providers, id) && Object.hasOwn(providers, keep)) candidates.add(keep);
  }
  for (const record of sync.snapshot().records) {
    const target = sync.retirementTarget(record);
    if (!target) continue;
    const id = sync.id(record.uid), keep = sync.id(target);
    if (id && keep && Object.hasOwn(providers, id) && Object.hasOwn(providers, keep)) {
      candidates.add(id); candidates.add(keep);
    }
  }
  return [...candidates];
}

export async function migrateIdentities(home: string, keys: Keychain, sync: ProviderSync, commit: (raw: Raw) => void,
  secrets: ReadonlyMap<string, string | undefined>, deadline?: ProviderDeadline): Promise<string[]> {
  const path = join(home, 'config.json'), journal = join(home, 'provider-identity-cleanup.json');
  const before = readFileSync(path, 'utf8'), raw = readRaw(home);
  const providers = validateProviders(raw.providers) ?? {};
  const pending = readCleanup(journal).filter(row => !Object.hasOwn(providers, row.id));
  const available = (id: string) => !sync.pending(sync.uid(id) ?? '');
  const groups = new Map<string, string>();
  const duplicates: Duplicate[] = [];
  const merge = (id: string, keep: string, fingerprint: string, targetFingerprint: string) => {
    duplicates.push({ id, keep, fingerprint, targetFingerprint });
    providers[keep]!.endpoints = { ...providers[id]!.endpoints, ...providers[keep]!.endpoints };
    delete providers[id];
    for (const account of Object.values(raw.accounts ?? {})) {
      if (account.provider === id) Object.assign(account, { provider: keep, apiKeyCommand: keyCommand(keep) });
    }
  };
  for (const source of sync.snapshot().records) {
    if (source.deleted.value || sync.pending(source.uid)) continue;
    const id = sync.id(source.uid), target = sync.retirementTarget(source), keep = target && sync.id(target);
    const fingerprint = source.key.value.fingerprint, targetFingerprint = target && sync.applied(target)?.key.value.fingerprint;
    const sourceKey = id && secrets.get(id), targetKey = keep && secrets.get(keep);
    if (!id || !keep || id === keep || !providers[id] || !providers[keep] || !fingerprint || !targetFingerprint) continue;
    if (!sourceKey || !targetKey || credentialFingerprint(sourceKey, fingerprint) !== fingerprint
      || credentialFingerprint(targetKey, targetFingerprint) !== targetFingerprint || sync.pending(target!)) continue;
    const targetRecord = sync.applied(target!);
    if (!targetRecord || targetRecord.deleted.value || sync.retirementTarget(targetRecord)) continue;
    merge(id, keep, fingerprint, targetFingerprint);
  }
  const retained = new Set(duplicates.map(row => row.keep));
  for (const id of Object.keys(providers).sort((a, b) => Number(retained.has(b)) - Number(retained.has(a))
    || Number(!!providers[b]!.preset) - Number(!!providers[a]!.preset) || a.localeCompare(b))) {
    const row = providers[id]!, family = providerFamily(row), secret = secrets.get(id);
    if (!family || !secret || !available(id)) continue;
    const identity = JSON.stringify([family, secret]), keep = groups.get(identity);
    if (!keep) { groups.set(identity, id); continue; }
    if (!retained.has(id)) {
      const source = sync.uid(id), target = sync.uid(keep);
      merge(id, keep, sync.applied(source ?? '')?.key.value.fingerprint ?? credentialFingerprint(secret),
        sync.applied(target ?? '')?.key.value.fingerprint ?? credentialFingerprint(secret));
    }
  }
  const bindingsChanged = mergeProviderBindings(raw, Object.fromEntries(Object.entries(providers)
    .filter(([id]) => available(id))));
  if (duplicates.length || bindingsChanged) {
    const backup = join(home, 'config.json.pre-provider-identity');
    if (!existsSync(backup)) atomicWritePrivate(backup, before);
    if (duplicates.length) atomicWritePrivate(journal, JSON.stringify([...pending, ...duplicates]));
    if (readFileSync(path, 'utf8') !== before) throw new Error('config-changed');
    commit({ ...raw, providers });
  }
  const catalog = raw.agentCatalogVersion === 1 ? raw.agents as Catalog : undefined;
  if (catalog && Object.values(catalog).some(agent => Object.values(agent.accounts).some(account => account.aliases?.length))) {
    const store = new Store(join(home, 'heya.db'));
    try { updateProviderPicks(store, catalog); } finally { store.close(); }
  }
  const committed = readFileSync(path, 'utf8');
  for (const { id, keep, fingerprint, targetFingerprint } of [...pending, ...duplicates]) {
    if (Object.hasOwn(providers, id)) continue;
    if (!Object.hasOwn(providers, keep) || !secrets.get(keep)) throw new Error('cleanup-pending');
    const prior = await (deadline ? deadline.run(() => keys.read(id)) : keys.read(id));
    if (prior !== undefined && credentialFingerprint(prior, fingerprint) !== fingerprint) throw new Error('cleanup-pending');
    const kept = await (deadline ? deadline.run(() => keys.read(keep)) : keys.read(keep));
    if (!kept || kept !== secrets.get(keep)) throw new Error('cleanup-pending');
    if (readFileSync(path, 'utf8') !== committed) throw new Error('config-changed');
    deadline?.controller.signal.throwIfAborted();
    const sourceUID = sync.uid(id), source = sourceUID && sync.applied(sourceUID);
    const proven = source && sync.retirementTarget(source) === sync.uid(keep);
    if (prior === undefined && source && !proven) throw new Error('cleanup-pending');
    if (prior !== undefined && prior !== kept && !proven
      && credentialFingerprint(prior, targetFingerprint) !== targetFingerprint) throw new Error('cleanup-pending');
    sync.retireDuplicate(id, keep);
    if (prior !== undefined) await keys.delete(id);
    deadline?.controller.signal.throwIfAborted();
  }
  if (existsSync(journal)) unlinkSync(journal);
  return duplicates.map(d => d.id);
}
