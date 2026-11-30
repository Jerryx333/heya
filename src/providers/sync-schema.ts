import { createHash } from 'node:crypto';
import { providerFamily } from './identity.ts';
import { readPresets } from './presets.ts';
import type { Field, Retirement, Snapshot, SyncRecord } from './sync.ts';

export function wireField<T>(field: Pick<Field<T>, 'clock'>, value: T): Field<T> {
  const { ms, count, device } = field.clock;
  return { clock: { ms, count, device }, value };
}

export const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
export const generatedID = (value: unknown): value is string => typeof value === 'string'
  && /^(?:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|[a-f0-9]{64})(?![\s\S])/.test(value);
const presetFamilies = new Set(readPresets().map(preset => `preset:${preset.id}`));
export const validRetirementFamily = (value: unknown): value is string => typeof value === 'string'
  && (presetFamilies.has(value) || /^sha256:[a-f0-9]{64}(?![\s\S])/.test(value));

export function retirementFamily(def: SyncRecord['def']['value']): string | undefined {
  const family = providerFamily(def);
  return family && (presetFamilies.has(family) ? family : `sha256:${digest(family)}`);
}

export function wireRetirement({ uid, target, family, fingerprint }: Retirement): Retirement {
  return { uid, target, family, fingerprint };
}

export function tombstoneDevice(device: string): string {
  return generatedID(device) || /^d_[A-Za-z0-9_-]{22}(?![\s\S])/.test(device) ? device : digest(device);
}

function tombstoneField<T>(field: Field<unknown>, value: T): Field<T> {
  const result = wireField(field, value);
  result.clock.device = tombstoneDevice(result.clock.device);
  return result;
}

function wireTombstone({ uid, key, deleted }: SyncRecord): SyncRecord {
  const { keyRev, fingerprint } = key.value;
  // 固定空值维持组结构，墓碑只携带 UID、凭据世代和删除时钟。
  return {
    uid,
    key: tombstoneField(key, { keyRev: generatedID(keyRev) ? keyRev : digest(keyRev), fingerprint, keyMasked: '***' }),
    deleted: tombstoneField(deleted, true),
    def: tombstoneField(deleted, { name: '', endpoints: {} }),
    agents: tombstoneField(deleted, []),
    disabled: tombstoneField(deleted, {}),
    catalog: tombstoneField(deleted, []),
  };
}

export function wireRecord(record: SyncRecord): SyncRecord {
  if (record.deleted.value) return wireTombstone(record);
  const { uid, def, key, agents, disabled, catalog, deleted, settings } = record;
  const { name, preset, endpoints } = def.value;
  const { keyRev, keyMasked, fingerprint } = key.value;
  return {
    uid,
    def: wireField(def, { name, preset, endpoints }),
    key: wireField(key, { keyRev, keyMasked, fingerprint }),
    agents: wireField(agents, agents.value),
    disabled: wireField(disabled, disabled.value),
    catalog: wireField(catalog, catalog.value.map(({ agent, agentId, models }) => ({
      agent, agentId, models: models.map(({ id, label, efforts, defaultEffort, allowDefaultEffort, maker }) =>
        ({ id, label, efforts, defaultEffort, allowDefaultEffort, maker })),
    }))),
    deleted: wireField(deleted, deleted.value),
    ...(settings ? { settings: wireField(settings, Object.fromEntries(Object.entries(settings.value).map(
      ([agent, { webSearch, smallModel }]) => [agent, { webSearch, smallModel }])) ) } : {}),
  };
}

export function wireSnapshot(snapshot: Snapshot): Snapshot {
  return JSON.parse(JSON.stringify({
    version: 1,
    records: snapshot.records.map(wireRecord),
    ...(snapshot.retired ? { retired: snapshot.retired.map(wireRetirement) } : {}),
  })) as Snapshot;
}

// 254d1f71 读盘时要求墓碑也通过活动定义校验。占位不取自供应商。
export function diskRecord(record: SyncRecord): SyncRecord {
  if (!record.deleted.value) return record;
  const tombstone = wireTombstone(record);
  tombstone.def.value = { name: 'Deleted', endpoints: { responses: 'https://deleted.invalid/v1' } };
  return tombstone;
}

// 同步线路只携带最小墓碑。
export function compactRecord(record: SyncRecord) {
  if (!record.deleted.value) return record;
  const { uid, key, deleted } = record;
  const { keyRev, fingerprint } = key.value;
  return { uid, key: { clock: key.clock, value: { keyRev, fingerprint } }, deleted };
}

export function compactSnapshot(snapshot: Snapshot) {
  return { ...snapshot, records: snapshot.records.map(compactRecord) };
}
