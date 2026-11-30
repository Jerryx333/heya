import { jsonObject, pairInput } from './input.ts';
import { randomBytes } from 'node:crypto';
import { appCodeHash } from '../../store/index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import type { AppChannel } from './index.ts';

// Pairing: the Mac App on this machine claiming the code `heya app pair --local` printed. Inviting another device from
// a paired one  went with the old phone pairing: phones sign in to the Heya account.

// After the source gate, check the rate limit, then the signature with the body's key, then
// the body, then the code: used once, before it expires, for an unused key.
export function pairRequest(app: AppChannel, request: AppRequest, response: AppResponse): void {
  if (!app.limiter!.allowed()) { response.error(429, 'rate-limited'); return; }
  const body = jsonObject(request.body);
  const publicKey = typeof body?.publicKey === 'string' ? body.publicKey : '';
  // An absent key fails as invalid, after the header and time checks.
  const auth = app.verifier!.verifyPairing(request, publicKey);
  if (!auth.ok) { response.error(auth.status, auth.error, auth.retryAfter); return; }
  const input = request.path === request.pathname ? pairInput(body) : undefined;
  if (!input) { response.error(400, 'invalid'); return; }
  const deviceId = randomBytes(16).toString('base64url');
  const device = app.store.claimAppPairing(appCodeHash(input.code), { id: deviceId, name: input.name, publicKey, fingerprint: auth.fingerprint }, app.now());
  if (!device) {
    app.limiter!.fail();
    response.error(410, 'pairing-invalid');
    return;
  }
  app.log(`app: device ${deviceId} paired, waiting for the owner to confirm`);
  response.json(200, { deviceId, fingerprint: auth.fingerprint, status: 'pending' });
}
