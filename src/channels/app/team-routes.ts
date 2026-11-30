import { say } from '../../l10n/index.ts'; import { agentsRequest, AGENTS_ROUTE_NAMES, CHECK_SUGGESTION_PATH } from './agents-routes.ts';
import { seatAnswers, seatFaults } from '../../store/seat-faults.ts';
import { acceptRuleOffer, dismissRuleOffer } from '../../team/offers.ts';
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { jsonObject } from './input.ts';
import { activeCatalogConfig, currentRoster, defaultLead } from '../../team/context.ts';
import { entryFaults, legacyProviderAccounts, providerAccounts } from '../../agents/provider-accounts.ts';
import { withRosterQuota } from '../../team/roster.ts';
import { changePause } from '../../team/service.ts';
import { policy, policyUpdatedAt } from '../../team/policy.ts';
import { changePolicy, changeRule } from '../../team/change.ts';
import { LANES, type GuardId } from '../../team/types.ts';
import { readDispatch } from '../../seats/dispatch.ts';
import { draftRule } from '../../team/classify.ts';
import { usageRequest } from './usage-routes.ts';
const RULE = /^\/app\/team\/rules\/([1-9]\d*)$/;
// Only this Mac's Heya answers the「让它做完把关？」suggestion: it changes who checks and turns a guard on.
export const teamLocalOnly = (request: { pathname: string }): boolean => request.pathname === CHECK_SUGGESTION_PATH;
export const TEAM_ROUTE_NAMES = [...AGENTS_ROUTE_NAMES, 'GET /app/team', 'GET /app/ais', 'GET /app/usage', 'POST /app/team/guard',
  'POST /app/team/rules', 'POST /app/team/rules/:id', 'DELETE /app/team/rules/:id',
  'POST /app/team/offers/accept', 'POST /app/team/offers/dismiss', 'POST /app/team/rules/draft', 'POST /app/team/rules/from-task', 'POST /app/ais/pause'];
export function teamRoute(method: string, path: string): boolean {
  if (method === 'GET') return path === '/app/team' || path === '/app/ais' || path === '/app/agents' || path === '/app/usage' || path === '/app/models/picks';
  if (method === 'PUT') return path === '/app/agents/team' || path === '/app/models/favorites';
  if (method === 'POST' && (path === '/app/models/recent' || path === CHECK_SUGGESTION_PATH)) return true;
  if (method === 'DELETE') return RULE.test(path);
  return method === 'POST' && (['/app/team/offers/accept', '/app/team/offers/dismiss', '/app/team/guard', '/app/team/rules', '/app/team/rules/draft', '/app/team/rules/from-task', '/app/ais/pause'].includes(path) || RULE.test(path));
}
export async function teamRequest(app: AppChannel, request: AppRequest, response: AppResponse): Promise<void> {
  if (AGENTS_ROUTE_NAMES.includes(`${request.method} ${request.pathname}`)) return agentsRequest(app, response, request);
  if (request.method === 'GET' && request.pathname === '/app/usage') return usageRequest(app, response);
  const store = app.store, now = app.now(), current = policy(store), roster = currentRoster(store, app.options.seats);
  if (request.method === 'GET') {
    if (request.pathname === '/app/team') {
      response.json(200, { ...current, updatedAt: policyUpdatedAt(store), dispatchOn: !readDispatch(app.options.aiwState, now).off,
        dispatchNote: say().teamDispatchNote,
        fallbackLabel: say().teamDefaultRoles,
        // Without the small model nothing can write a draft or tell what kind of work a task is, so the App hides its rule entry.
        draftOn: !!app.options.taskStart?.classifier,
        recent: store.db.prepare("SELECT id,title,pick FROM agent_tasks WHERE pick IS NOT NULL ORDER BY id DESC LIMIT 50").all()
          .map(row => ({ taskId: row.id, title: row.title, pick: JSON.parse(String(row.pick)) })).filter(row => row.pick.by === 'auto').slice(0, 20) });
    } else {
      const statuses = app.seatStatusJson(); withRosterQuota(roster, statuses.quota);
      const main = store.currentAgentSession('main')?.seat ?? app.options.mainSeat ?? defaultLead(store);
      const seatState = (seat: string) => roster.models.find(model => model.seat === seat)?.paused ? 'paused' : statuses.seats.find(row => row.name === seat)?.state ?? 'idle';
      const catalog = activeCatalogConfig(store);
      // One item a 号 for Settings → AI → 供应商; sources and models keep their shape for the other pages.
      // 「上次使用时发现」: the seats' last faults, folded by the catalog entry each seat is.
      const known = new Set(Object.keys(app.options.seats ?? {})); // a seat gone from the table: its rows dropped
      const faults = entryFaults(seatFaults(store, app.now(), known), seatAnswers(store, app.now(), known), app.options.seats);
      const accounts = catalog?.agents ? providerAccounts(catalog.agents, catalog.accounts, roster, seatState, faults) : legacyProviderAccounts(roster, seatState);
      response.json(200, { accounts, sources: roster.sources.map(source => ({ ...source,
        paused: source.paused ?? !!store.db.prepare('SELECT 1 FROM pauses WHERE target=?').get(`source:${source.id}`),
        models: roster.models.filter(model => model.source === source.id && !model.compatibilityOnly).map(model => ({ ...model, costLabel: model.cost ?? say().teamUnverified,
          state: model.paused ? 'paused' : statuses.seats.find(row => row.name === model.seat)?.state ?? model.state,
          pauseReason: store.db.prepare('SELECT 1 FROM pauses WHERE target=?').get(`source:${source.id}`) ? say().teamSourcePaused : null,
          usedBy: [...current.rules.filter(rule => rule.seats.includes(model.seat)).map(rule => rule.kind),
            ...LANES.some(lane => current.fallback[lane].includes(model.seat)) ? [say().teamDefaultRoles] : [], ...main === model.seat ? [say().teamChat] : []],
          recent: recentWork(app, model.seat, statuses.dispatches) })) })) });
    }
    return;
  }
  const body = jsonObject(request.body);
  if (!body) { response.error(400, 'invalid'); return; }
  try {
    if (request.pathname === '/app/team/offers/accept' || request.pathname === '/app/team/offers/dismiss') {
      if (!Number.isSafeInteger(body.taskId) || Number(body.taskId) < 1) throw new Error('invalid');
      const result = request.pathname.endsWith('/accept')
        ? acceptRuleOffer(store, Number(body.taskId), body.expectedRevision as number | null, now, roster)
        : dismissRuleOffer(store, Number(body.taskId), now);
      response.json('conflict' in result ? 409 : 200, result);
      if (!('conflict' in result)) app.push();
      return;
    }
    if (request.pathname === '/app/team/rules/draft') {
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000) throw new Error('rule');
      response.json(200, await draftRule(body.text, roster, app.options.taskStart?.classifier,
        { kinds: current.rules.map(rule => rule.kind) })); return;
    }
    if (request.pathname === '/app/ais/pause') {
      if (typeof body.paused !== 'boolean' || body.source !== undefined && typeof body.source !== 'string' || body.seat !== undefined && typeof body.seat !== 'string') throw new Error('pause');
      response.json(200, { changed: changePause(store, roster, body as { source?: string; seat?: string }, body.paused, now) }); return;
    }
    const ruleId = RULE.exec(request.pathname)?.[1];
    if (request.pathname.includes('/rules')) {
      if (body.expectedRevision !== null && (!Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 1)) throw new Error('revision');
      const fromTask = request.pathname === '/app/team/rules/from-task' || body.fromTask !== undefined ? Number(body.taskId ?? body.fromTask) : undefined;
      const result = changeRule(store, roster, { ...(ruleId ? { id: Number(ruleId) } : {}), ...(request.method === 'DELETE' ? { delete: true as const } : {}),
        ...(Object.hasOwn(body, 'before') ? { before: body.before } : {}), kind: body.kind, lane: body.lane, seats: body.seats, ...(fromTask === undefined ? {} : { fromTask }) },
      body.expectedRevision as number | null, now);
      response.json('conflict' in result ? 409 : 200, result); return;
    }
    if (request.pathname !== '/app/team/guard') throw new Error('invalid');
    const change = { guard: body.guard as GuardId, enabled: body.enabled as boolean };
    if (!Number.isSafeInteger(body.expectedUpdatedAt)) { const latest = { ...policy(store), updatedAt: policyUpdatedAt(store) }; response.json(409, { conflict: latest }); return; }
    const result = changePolicy(store, change, Number(body.expectedUpdatedAt), now);
    response.json('conflict' in result ? 409 : 200, result);
  } catch (error) {
    const code = error instanceof Error ? error.message : 'invalid';
    response.error(code === 'not-found' ? 404 : code === 'source-paused' ? 409 : 400, ['not-found', 'source-paused', 'pause', 'revision', 'seats', 'rule', 'source', 'guard'].includes(code) ? code : 'invalid');
  }
}
function recentWork(app: AppChannel, seat: string, dispatches: ReturnType<AppChannel['seatStatusJson']>['dispatches']) {
  const task = app.store.db.prepare('SELECT id,title,updatedAt FROM agent_tasks WHERE seat=? ORDER BY updatedAt DESC LIMIT 1').get(seat);
  const dispatch = dispatches.filter(item => item.seat === seat).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (dispatch && (!task || dispatch.startedAt > Number(task.updatedAt))) return { dispatch: { owner: dispatch.owner, state: dispatch.state, startedAt: dispatch.startedAt } };
  return task ? { id: task.id, title: task.title } : null;
}
