import { accountIdentity, identityCosts } from '../../agents/account-identity.ts';
import { refreshSourceModels } from '../../free/catalog.ts';
import { offeredSeats, offeredShort } from '../../agents/offered.ts';
import { hasFreeSeats, refreshFreeSeatModels } from '../../seats/models.ts';
import { changeFallback, changePause } from '../../team/service.ts';
import { currentRoster } from '../../team/context.ts';
import { pausedSeats } from '../../team/admission.ts';
import { emptySeatRoles, validateSeatRoles, type SeatRoles } from '../../config/index.ts';
import { SeatModelError, setSeatModel, withSeatModels } from '../../seats/models.ts';
import { AiwSeatsError, readAiwSeats } from '../../seats/aiw.ts';
import { DISPATCH_SPANS, switchDispatch, type DispatchSpan } from '../../seats/dispatch.ts';
import type { AppRequest, AppResponse } from './http.ts';
import type { AppChannel, Route } from './index.ts';
import { jsonObject, only } from './input.ts';
import { seatStatus, type SeatStatusJson } from './seat-status.ts';
import type { QuotaJson } from './quota.ts';
import { appModelFacts, appTaskOptions, refreshModelReadiness } from './task-options-routes.ts';
import { modelLabel } from '../../models/label.ts';
import { parsePickKey, pickKey } from '../../agents/catalog.ts';
import { agentLabel } from '../../agents/accounts.ts';
import { resolveName } from '../../agents/aliases.ts';
import { modelIdentity, choiceKey } from '../../models/identity.ts';

// Seats and dispatch: the seat table, its status frame, the roles, each seat's model,
// the owner's seat and dispatch switches. AppChannel keeps one-line delegates for what
// other files call (seatStatusJson, offSeats), so a test double on the channel still applies.

export const SEAT_ROUTES: ReadonlySet<Route> = new Set<Route>(['seats', 'seat-local', 'seat-status', 'seat-roles', 'seat-model', 'seat-switch', 'dispatch-switch']);

export async function seatRequest(app: AppChannel, route: Route, request: AppRequest, response: AppResponse, deviceId: string): Promise<void> {
  if (route === 'seats') { await refreshModelReadiness(app); response.json(200, seatsJson(app)); return; }
  if (route === 'seat-local') { response.json(200, await localSeats(app)); return; }
  if (route === 'seat-status') {
    const value = app.seatStatusJson();
    app.wantsSeats.add(deviceId); app.seatFrame = value; app.push();
    response.json(200, value); return;
  }
  if (route === 'seat-roles') {
    const body = jsonObject(request.body);
    let roles: SeatRoles;
    try {
      if (!body || !only(body, ['roles'])) throw new Error('invalid');
      roles = validateSeatRoles(body.roles, app.options.seats);
      if (Object.values(roles).some(names => names.length > 10 || new Set(names).size !== names.length)) throw new Error('invalid');
    } catch { response.error(400, 'invalid'); return; }
    changeFallback(app.store, roles, app.options.recommendedRoles, app.now());
    response.json(200, { roles }); return;
  }
  if (route === 'seat-model') {
    const body = jsonObject(request.body);
    if (!body || !only(body, ['name', 'model', 'effort']) || typeof body.name !== 'string' || typeof body.model !== 'string' || typeof body.effort !== 'string') { response.error(400, 'invalid'); return; }
    const { name, model, effort } = body as { name: string; model: string; effort: string };
    try {
      const set = await setSeatModel(name, model, effort, { seats: app.options.seats ?? {}, store: app.store, catalog: app.models.list(app.now()), now: app.now(), by: 'app',
        ...(app.options.aiwConfig ? { aiwConfig: app.options.aiwConfig.path, logHome: app.options.aiwConfig.home } : app.options.dispatchLogHome ? { logHome: app.options.dispatchLogHome } : {}) });
      app.log(`app seat-model device=${deviceId} seat=${name} model=${set.model} effort=${set.effort} aiw=${set.aiw}`);
      response.json(200, { name, ...set });
    } catch (error) {
      if (!(error instanceof SeatModelError)) throw error;
      app.log(`app seat-model device=${deviceId} seat=${name} failed=${error.code}`);
      response.error(['aiw-config', 'model-sync', 'seat-busy'].includes(error.code) ? 503 : 400, error.code);
    }
    return;
  }
  if (route === 'seat-switch') {
    const body = jsonObject(request.body);
    if (!body || !only(body, ['name', 'disabled']) || typeof body.name !== 'string' || typeof body.disabled !== 'boolean') { response.error(400, 'invalid'); return; }
    const { name, disabled } = body as { name: string; disabled: boolean };
    if (!app.options.seats || !Object.hasOwn(app.options.seats, name)) { response.error(400, 'seat'); return; }

    try {
      const changed = changePause(app.store, currentRoster(app.store, app.options.seats), { seat: name }, disabled, app.now());
      app.log(`app seat-switch device=${deviceId} seat=${name} disabled=${disabled} changed=${changed}`);
      response.json(200, { name, disabled, changed });
    } catch (error) {
      const code = error instanceof AiwSeatsError ? error.code : 'aiw-config';
      app.log(`app seat-switch device=${deviceId} seat=${name} disabled=${disabled} failed=${code}`);
      response.error(code === 'aiw-config' ? 503 : 400, code);
    }
    return;
  }
  if (route === 'dispatch-switch') {
    const body = jsonObject(request.body);
    const span = body?.for;
    if (!body || typeof body.off !== 'boolean' || !only(body, body.off ? ['off', 'for'] : ['off'])
      || span !== undefined && !(DISPATCH_SPANS as readonly unknown[]).includes(span)) { response.error(400, 'invalid'); return; }
    if (!app.options.aiwState) { response.error(503, 'aiw-state'); return; }
    try {
      const result = switchDispatch(body.off, span as DispatchSpan | undefined, { stateDir: app.options.aiwState, home: app.options.dispatchLogHome ?? app.options.aiwState, now: app.now(), by: 'app' });
      app.log(`app dispatch-switch device=${deviceId} off=${result.off} until=${result.until}`);
      response.json(200, result);
    } catch {
      app.log(`app dispatch-switch device=${deviceId} off=${body.off} failed`);
      response.error(503, 'aiw-state');
    }
    return;
  }
}

// An active catalog's table is keyed by pick keys and transport names; a config carried over
// from the old seat table keeps plain names and its own (unchanged) App contract.
const catalogShaped = (seats: Record<string, unknown> | undefined) => Object.keys(seats ?? {}).some(name => name.includes(':') || name.includes('/'));
export function seatsJson(app: AppChannel) {
  const table = app.options.seats;
  if (hasFreeSeats(table)) {
    refreshFreeSeatModels(table);
    void refreshSourceModels().then(() => refreshFreeSeatModels(table));
  }
  if (!table) return { seats: [], main: null, roles: emptySeatRoles() };
  // Between a rotation and the next message there is no session: the next
  // one takes the seat the last one handed on (a /seat change included).
  const session = app.store.currentAgentSession('main') ?? app.store.previousAgentOptions('main');
  const name = session?.seat ?? app.options.mainSeat;
  const seat = name ? table[name] : undefined;
  // An active Agent catalog lists each choice under several names: offer one per account.
  const facts = appModelFacts(app), options = appTaskOptions(app, { privateWork: false });
  const offered = catalogShaped(table) ? offeredSeats(app.store, table, name) : undefined;
  const displayLabel = (name: string, fallback: string) => {
    const p = resolveName(app.store, name, 'main')?.pick;
    const agent = p && facts.catalog[p.agent], account = p && agent?.accounts[p.account];
    const model = p && account?.models.find(m => m.id === p.model);
    const credential = account?.credential && facts.accounts?.[account.credential]?.label;
    return credential && agent && model ? `${agentLabel(agent)} · ${credential} · ${modelLabel(model)}` : fallback;
  };
  // How the account behind each seat bills: the switch menus mark a metered one and ask before moving there.
  const costs = identityCosts(facts.catalog, facts.accounts);
  return { seats: Object.entries(table).map(([name, seat]) => {
    const pick = resolveName(app.store, name, 'main')?.pick;
    const agent = pick && facts.catalog[pick.agent], account = pick && agent?.accounts[pick.account];
    const identity = pick && agent && account ? accountIdentity(pick.agent, pick.account, agent, account, facts.accounts) : undefined;
    const billing = identity ? costs.get(identity) : undefined;
    const model = pick && account?.models.find(m => m.id === pick.model);
    const ref = model && account && agent ? modelIdentity(model, account, agent, facts.accounts) : null;
    const onlyHere = !ref || !options.cells.some(c => c.choice === choiceKey(ref) && c.effort === (pick?.effort ?? null) && c.computer !== 'local' && c.state !== 'blocked');
    const label = displayLabel(name, seat.label);
    const short = seat.short ?? (offered ? offeredShort(label) : undefined), shown = !offered || offered.lead.has(name);
    // pick ( 后续): the full name an alias row ('claude-opus') stands for, so a task on that account finds the row.
    return { name, ...(identity ? { identity } : {}), ...(pick && pickKey(pick) !== name ? { pick: pickKey(pick) } : {}), label, ...(short === undefined ? {} : { short }), adapter: seat.adapter,
      model: seat.model ?? null, effort: seat.effort ?? null, cost: seat.cost, ...(billing ? { billing } : {}), private: seat.private,
      canMain: name === (session?.seat ?? app.options.mainSeat) || seat.canMain && (!offered || offered.main.has(name)),
      canLead: seat.canLead && shown, local: !!seat.endpoint, hereOnly: onlyHere };
  }),
    main: seat ? { seat: name, label: displayLabel(name!, seat.label), model: session?.model ?? seat.model ?? null,
      effort: session?.effort ?? seat.effort ?? null } : null, roles: app.store.seatRoles(app.options.seatRoles),
    ...(app.options.recommendedRoles ? { recommended: app.options.recommendedRoles } : {}), models: withSeatModels(app.models.list(app.now()), app.options.seats) };
}

export function seatStatusJson(app: AppChannel): SeatStatusJson & { quota: QuotaJson[] } {
  const quota = app.quota?.read(app.now()) ?? [], table = app.options.seats;
  const round = app.options.progress?.current();
  const busy = round && (round.phase === 'working' || round.phase === 'waiting');
  const status = seatStatus({ seats: table ?? {}, roles: app.store.seatRoles(app.options.seatRoles), now: app.now(),
    mainBusy: busy ? app.store.currentAgentSession('main')?.seat ?? app.options.mainSeat : undefined,
    tasks: (app.options.taskData?.() ?? []) as { status: string; seat?: string | null }[], aiwState: app.options.aiwState, aiwSeats: { listed: dispatchListed(app), disabled: app.offSeats() },
    logicalBySessionId: id => app.store.agentLogicalBySessionId(id), ownerSessions: app.options.ownerSessions,
    // Only this route reads the working seat's session record; seatStatus()'s other callers do not.
    activity: true });
  return { ...status, seats: status.seats.map(seat => seat.disabled ? { ...seat, state: 'paused' as const } : seat), quota };
}

// The rows a task's Dispatch menu offers: those aiw lists, one per account under an active catalog.
export function dispatchListed(app: AppChannel): Set<string> {
  const listed = aiwSeats(app)?.listed ?? new Set<string>();
  const table = app.options.seats;
  if (!table || !catalogShaped(table)) return listed;
  const { dispatch } = offeredSeats(app.store, table);
  return new Set([...listed].filter(name => dispatch.has(name)));
}

export function aiwSeats(app: AppChannel) {
  if (!app.options.aiwConfig) return undefined;
  try { return readAiwSeats(app.options.aiwConfig.path); } catch { return undefined; }
}

export function localSeats(app: AppChannel) {
  if (app.localCache && app.now() >= app.localCache.at && app.now() - app.localCache.at < 60_000) return Promise.resolve(app.localCache.value);
  return app.localPending ??= Promise.all(Object.entries(app.options.seats ?? {}).filter(([, seat]) => seat.endpoint).map(async ([name, seat]) => {
    try {
      const result = await (app.options.localStatus?.(seat) ?? app.options.endpoints?.status(seat));
      return { name, state: result?.state ?? 'unreachable' as const };
    } catch { return { name, state: 'unreachable' as const }; }
  })).then(seats => {
    const value = { seats }; app.localCache = { at: app.now(), value }; return value;
  }).finally(() => { app.localPending = undefined; });
}

export function offSeats(app: AppChannel): Set<string> { return pausedSeats(app.store, currentRoster(app.store, app.options.seats)); }
