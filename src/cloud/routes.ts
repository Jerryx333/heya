// A device joined the account (老板照 Ikaga 定): it is active at once; Heya
// on this Mac tells the owner once, who keeps it or removes it here.
//   GET  /api/cloud/pending                 → {devices:[{device,cloud,name,code,since,joined:true}]}
//     device: its ID here (POST takes it); cloud: its ID in the account (DELETE /v1/devices/<cloud> removes it there)
//   POST /api/cloud/pending {device, accept} → 200 {status}: accept keeps it (told), false revokes it here
// The path and fields stay as before  (six digits to allow): a Heya
// from then asks to allow, and its allowing keeps the device. `code` is still sent for it.
import type { AppRequest, AppResponse } from '../channels/app/http.ts';
import type { Store } from '../store/index.ts';
import { setAppDeviceStatus } from '../store/app.ts';
import { hostPublic, joinCode, readActiveCloudIdentity } from './identity.ts';
import { joinedCloudDevices, markCloudDeviceNoticed } from './roster.ts';

export function cloudPendingRequest(store: Store, path: string | undefined, request: AppRequest, response: AppResponse, now: number): void {
  let identity;
  try { identity = path ? readActiveCloudIdentity(path) : undefined; } catch { identity = undefined; }
  if (!identity) { response.error(404, 'not-found'); return; }
  const host = hostPublic(identity.hostKey);
  const joined = joinedCloudDevices(store);
  if (request.method === 'GET') {
    response.json(200, { devices: joined.map(d => ({ device: d.id, cloud: d.cloud, name: d.name, code: joinCode(d.publicKey, host), since: d.since, joined: true })) });
    return;
  }
  let body: { device?: unknown; accept?: unknown };
  try { body = JSON.parse(request.body.toString('utf8')); } catch { response.error(400, 'invalid'); return; }
  if (typeof body.device !== 'string' || typeof body.accept !== 'boolean') { response.error(400, 'invalid'); return; }
  if (!joined.some(d => d.id === body.device)) { response.error(404, 'not-found'); return; }
  setAppDeviceStatus(store, body.device, body.accept ? 'active' : 'revoked', now);
  markCloudDeviceNoticed(store, body.device, now);
  response.json(200, { status: body.accept ? 'active' : 'revoked' });
}
