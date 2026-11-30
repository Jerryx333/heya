import { OwnerSessions, ownerSessionsSeen, type OwnerSessionsJson } from './owner-sessions.ts';
import { index, jsonObject, only } from './input.ts';
import type { AppRequest, AppResponse } from './http.ts';
import type { AppChannel, Route } from './index.ts';

// The owner's own sessions: the list and its frame, one session, its messages and
// images, marking one seen. AppChannel keeps refreshSessions as a delegate for its timer and streams.

type Match = RegExpExecArray | null;
export const SESSION_ROUTES: ReadonlySet<Route> = new Set<Route>(['sessions', 'session-detail', 'session-image', 'session-messages', 'session-seen']);

export async function sessionRequest(app: AppChannel, route: Route, { sessionDetail, sessionImage, sessionMessages, sessionSeen }: { sessionDetail: Match; sessionImage: Match; sessionMessages: Match; sessionSeen: Match },
  request: AppRequest, response: AppResponse, deviceId: string, signal: AbortSignal): Promise<void> {
  if (route === 'sessions' || route === 'session-detail') {
    if (sessionDetail && !/^[a-f0-9]{16}$/.test(sessionDetail[1]!)) { response.error(400, 'invalid'); return; }
    const active = app.anyStream();
    const single = sessionDetail ? await owners(app).readOne(sessionDetail[1]!) : undefined;
    const value = sessionDetail ? { sessions: single ? [single] : [], unreachable: [] } : await owners(app).read(active);
    if (signal.aborted) return;
    if (app.stopped) { response.error(503, 'busy'); return; }
    if (app.store.appDevice(deviceId)?.status !== 'active') { response.error(403, 'revoked'); return; }
    if (sessionDetail && !single) { response.error(404, 'not-found'); return; }
    const seen = ownerSessionsSeen(value, id => app.store.ownerSessionSeen(id));
    // The device reads the list, so it gets the frame from now on; what
    // this read found goes out as one too.
    if (!sessionDetail) { app.wantsSessions.add(deviceId); if (active) setSessions(app, value); }
    response.json(200, sessionDetail ? seen.sessions[0] : seen); return;
  }
  if (route === 'session-image') {
    const [, id, ref, n] = sessionImage!;
    const transcript = await owners(app).transcriptOf(id!);
    if (signal.aborted) return;
    if (app.stopped) { response.error(503, 'busy'); return; }
    if (app.store.appDevice(deviceId)?.status !== 'active') { response.error(403, 'revoked'); return; }
    const image = transcript.found ? app.sessionMessages.image(transcript.path, transcript.home, ref!, Number(n)) : undefined;
    if (!image) { response.error(404, 'not-found'); return; }
    response.raw.writeHead(200, { 'Content-Type': image.type, 'Content-Length': image.data.length,
      'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    response.raw.end(image.data); return;
  }
  if (route === 'session-messages') {
    const id = sessionMessages![1]!;
    if (!/^[a-f0-9]{16}$/.test(id)) { response.error(400, 'invalid'); return; }
    const transcript = await owners(app).transcriptOf(id);
    if (signal.aborted) return;
    if (app.stopped) { response.error(503, 'busy'); return; }
    if (app.store.appDevice(deviceId)?.status !== 'active') { response.error(403, 'revoked'); return; }
    if (!transcript.found) { response.error(404, 'not-found'); return; }
    const { value, etag } = app.sessionMessages.read(transcript.path, transcript.home);
    if (ifNoneMatch(request.headers['if-none-match'], etag)) {
      response.raw.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store' }); response.raw.end(); return;
    }
    response.json(200, value, { ETag: etag }); return;
  }
  if (route === 'session-seen') {
    const body = jsonObject(request.body), id = sessionSeen![1]!;
    if (!/^[a-f0-9]{16}$/.test(id) || !body || !only(body, ['since']) || !index(body.since)) { response.error(400, 'invalid'); return; }
    app.store.seeOwnerSession(id, body.since);
    response.raw.writeHead(204); response.raw.end();
    if (app.ownerValue) setSessions(app, app.ownerValue);
    return;
  }
}

export function owners(app: AppChannel): OwnerSessions {
  return app.ownerReader ??= new OwnerSessions({ remotes: app.options.config.ownerSessions?.remotes, ...app.options.ownerSessions, now: app.now });
}

export function setSessions(app: AppChannel, value: OwnerSessionsJson): void {
  app.ownerValue = value;
  app.sessionsFrame = ownerSessionsSeen(value, id => app.store.ownerSessionSeen(id));
  app.push();
}

// Read at the list's own 15-second pace while a device that gets the frame
// has a stream open; with none, nothing is read and nothing kept.
export async function refreshSessions(app: AppChannel): Promise<void> {
  if (app.stopped) return;
  if (!app.wanted(app.wantsSessions)) { app.ownerValue = app.sessionsFrame = undefined; return; }
  try {
    const value = await owners(app).read(true, 0);
    if (!app.stopped && app.wantsSessions.size) setSessions(app, value);
  } catch { app.failed('sessions read'); }
}

// Whether If-None-Match names this entity tag: one tag or a list, weak or
// not, or *.
function ifNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  if (typeof header !== 'string') return false;
  return header.split(',').some(tag => { const t = tag.trim(); return t === '*' || t.replace(/^W\//, '') === etag; });
}
