import { compactSnapshot } from '../providers/sync-schema.ts';
// 供应商不走 computer_outbox；唯一含密钥的回复是一次性封装的内存响应。
import { compatibility } from './compatibility.ts';
import type { ApiProviders } from '../providers/service.ts';
import { keyReceiver, openKey, type SealedKey } from '../providers/key-seal.ts';
import { PROVIDER_SYNC_FEATURE, parseSnapshot, providersRev } from '../providers/sync.ts';
import type { Directory } from './directory.ts';
import type { ComputerStatus } from './types.ts';
import type { PeerResponse } from './peer.ts';
import type { PeerHandler } from './routes.ts';
export type ProviderPeer = { request(method: string, path: string, body?: object): Promise<PeerResponse> };
export function providerHandlers(service: ApiProviders, self: string, allowed: (from: string) => boolean): Record<string, PeerHandler> {
  return {
    'GET /api/computer/providers-v4': from => {
      if (!allowed(from)) return { status: 403, body: { error: 'provider-sync-disabled' } };
      const { providersRev, snapshot } = service.snapshot();
      return { status: 200, body: { providersRev, snapshot: compactSnapshot(snapshot) } };
    },
    'POST /api/computer/provider-key-v4': (from, body) => allowed(from) ? service.provideKey(self, from, body) : { status: 403, body: { error: 'provider-sync-disabled' } },
  };
}
export async function pullProviders(service: ApiProviders, self: string, peer: string, status: ComputerStatus,
  session: ProviderPeer, lastRev?: string, allowed: () => boolean = () => true, onlyUID?: string): Promise<string | undefined> {
  if (!allowed() || compatibility(status) !== 'compatible' || !status.features?.includes(PROVIDER_SYNC_FEATURE) || typeof status.providersRev !== 'string') return lastRev;
  if (status.providersRev === lastRev && !service.hasPendingSync()) return lastRev;
  const response = await session.request('GET', '/api/computer/providers-v4');
  if (response.status === 404 && !onlyUID) return lastRev;
  if (response.status !== 200 || !allowed()) throw new Error('provider-sync');
  const body = JSON.parse(response.body.toString()), snapshot = parseSnapshot(body.snapshot);
  if (body.providersRev !== providersRev(snapshot)) throw new Error('provider-sync');
  if (onlyUID && !snapshot.records.some(record => record.uid === onlyUID)) throw new Error('provider-missing');
  const selected = onlyUID ? { ...snapshot, records: snapshot.records.filter(record => record.uid === onlyUID),
    retired: snapshot.retired?.filter(row => row.target === onlyUID || row.uid === onlyUID) } : snapshot;
  const complete = await service.applyRemote(selected, async (uid, keyRev) => {
    if (!allowed()) return undefined;
    const receiver = keyReceiver();
    const response = await session.request('POST', '/api/computer/provider-key-v4', { uid, keyRev, publicKey: receiver.publicKey });
    if (response.status === 423) throw new Error('provider-busy');
    if (response.status === 404 || response.status === 409 || !allowed()) return undefined;
    if (response.status !== 200) throw new Error('provider-key');
    return openKey(JSON.parse(response.body.toString()) as SealedKey, receiver.privateKey, { uid, keyRev, from: peer, to: self });
  }, onlyUID);
  return complete ? body.providersRev : undefined;
}

// 手动入口始终重新读状态和快照，不用周期拍的 rev 缓存；仍走同一 peer 权限检查。
export async function retryProviders(service: ApiProviders, self: string, peer: string, uid: string,
  directory: Pick<Directory, 'providerAllowed' | 'session'>): Promise<void> {
  const allowed = () => directory.providerAllowed(peer);
  if (!allowed()) throw new Error('provider-sync-disabled');
  const session = await directory.session(peer);
  if (!allowed()) throw new Error('provider-sync-disabled');
  const response = await session.request('GET', '/api/computer/status');
  if (response.status !== 200 || !allowed()) throw new Error('provider-sync');
  const status = JSON.parse(response.body.toString()) as ComputerStatus;
  if (compatibility(status) !== 'compatible') throw new Error('computer-protocol');
  if (!status.features?.includes(PROVIDER_SYNC_FEATURE) || typeof status.providersRev !== 'string') throw new Error('provider-sync-unsupported');
  await pullProviders(service, self, peer, status, session, undefined, allowed, uid);
}
