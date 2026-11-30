import { settleFeedback } from '../../store/feedback.ts';
import type { Store } from '../../store/index.ts';
import type { AppRequest, AppResponse } from './http.ts';

// The drafts the agent made for Heya for friends' card (src/store/feedback.ts):
// GET /api/feedback lists the ones waiting, the same as the `feedback` frame;
// POST /api/feedback/<id> {"status":"sent"|"dismissed"} is Heya's word once the relay
// took it or the friend said 不发. A heya that is not the friends' build has neither (404).
const DRAFT = /^\/api\/feedback\/([1-9][0-9]{0,15})$/;
export const feedbackRoute = (method: string, pathname: string): boolean =>
  method === 'GET' ? pathname === '/api/feedback' : method === 'POST' && DRAFT.test(pathname);

// True when a draft was settled, so the frames go out again.
// `body`: the request's JSON object, undefined when it is not one.
export function feedbackRequest(store: Store, drafts: (() => unknown[]) | undefined, request: AppRequest, body: Record<string, unknown> | undefined, response: AppResponse, now: number): boolean {
  if (!drafts) { response.error(404, 'not-found'); return false; }
  if (request.method === 'GET') { response.json(200, { drafts: drafts() }); return false; }
  const id = Number(DRAFT.exec(request.pathname)![1]);
  const status = body?.status;
  if (!Number.isSafeInteger(id) || !body || Object.keys(body).some(key => key !== 'status') || (status !== 'sent' && status !== 'dismissed')) {
    response.error(400, 'invalid'); return false;
  }
  const result = settleFeedback(store, id, status, now);
  if (result === 'not-found') { response.error(404, 'not-found'); return false; }
  if (result !== 'ok') { response.json(409, { error: 'decided', status: result.conflict }); return false; }
  response.raw.writeHead(204); response.raw.end();
  return true;
}
