import { notifyCircle } from './notify.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../../store/atomic.ts';
import { CircleError, THROW_ITEMS, type ThrowItem } from '../../cloud/circle.ts';
import { newThrowId } from './circle-throw.ts';
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';

// onlineToast is how many seconds Heya shows "someone came online" over its
// window, 0 for never.
export type CirclePrefValues = { notifyStarts: boolean; onlineToast: number };
export const ONLINE_TOAST_MAX = 60;
const validToast = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= ONLINE_TOAST_MAX;
export class CirclePrefs {
  private path: string;
  private value: CirclePrefValues = { notifyStarts: true, onlineToast: 5 };
  constructor(home: string) {
    this.path = join(home, 'circle-prefs.json');
    try {
      if (existsSync(this.path)) {
        const v = JSON.parse(readFileSync(this.path, 'utf8'));
        if (typeof v.notifyStarts === 'boolean') this.value.notifyStarts = v.notifyStarts;
        if (validToast(v.onlineToast)) this.value.onlineToast = v.onlineToast;
      }
    } catch { /* Missing or invalid preferences use the default. */ }
  }
  get(): CirclePrefValues { return { ...this.value }; }
  set(change: boolean | Partial<CirclePrefValues>): void {
    const next = { ...this.value, ...(typeof change === 'boolean' ? { notifyStarts: change } : change) };
    atomicWritePrivate(this.path, JSON.stringify(next) + '\n');
    this.value = next;
  }
}
// Called synchronously during SSE admission, before any inbox tick can run.
export function registerCircleVersion(app: AppChannel, deviceId: string, names: string[]): void {
  for (const name of names) {
    const devices = app.circleVersions.get(name) ?? new Set<string>();
    devices.add(deviceId); app.circleVersions.set(name, devices);
  }
}
export async function circleRequest(app: AppChannel, request: AppRequest, response: AppResponse, deviceId = ''): Promise<void> {
  if (!app.circle || !app.circlePrefs) { response.error(404, 'not-found'); return; }
  try {
    if (request.method === 'GET') {
      const name = request.query.get('app');
      if (!app.options.plugins?.some(p => p.name === name)) { response.error(404, 'not-found'); return; }
      if ([...request.query.keys()].some(k => k !== 'app' && k !== 'v' && k !== 'away' && k !== 'idle') || request.query.getAll('app').length !== 1 || request.query.getAll('v').length > 1 || (request.query.has('v') && request.query.get('v') !== '2') || request.query.getAll('away').length > 1 || (request.query.has('away') && request.query.get('away') !== '1' && request.query.get('away') !== '0') || request.query.getAll('idle').length > 1 || (request.query.has('idle') && !/^(0|[1-9]\d{0,4})$/.test(request.query.get('idle')!)) || Number(request.query.get('idle') ?? 0) > 86400 || request.body.length) { response.error(400, 'invalid'); return; }
      if (request.query.get('v') === '2') {
        registerCircleVersion(app, deviceId, [name!]);
      }
      // away=1 is a foreground page that is idle/locked; the cloud records it as
      // here=2. Old clients omit it and keep the original here=1 behaviour.
      const away = request.query.get('away') === '1';
      // idle is seconds since the last keyboard/mouse input; the cloud keeps
      // report time minus idle as Seen, so idle polls do not move it.
      const idle = request.query.has('idle') ? Number(request.query.get('idle')) : undefined;
      response.json(200, { log: app.circleState?.log(name!) ?? [], ...await app.circle.view(name!, true, away, idle), prefs: app.circlePrefs.get(), ...(app.circleAmmo ? { ammo: app.circleAmmo.count(name!) } : {}) });
      return;
    }
    let p: Record<string, unknown>;
    try { p = JSON.parse(request.body.toString('utf8')); } catch { response.error(400, 'invalid'); return; }
    if (!p || typeof p !== 'object' || Array.isArray(p)) { response.error(400, 'invalid'); return; }
    if (request.pathname.endsWith('/seen')) {
      if (!app.circleState || Object.keys(p).some(k => k !== 'app' && k !== 'ids') || typeof p.app !== 'string' ||
        !app.options.plugins?.some(x => x.name === p.app) || !Array.isArray(p.ids) || p.ids.length > 50 ||
        p.ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id))) { response.error(400, 'invalid'); return; }
      app.circleState.ack(p.app, p.ids as string[]);
      await app.circleState.flush(p.app, ids => app.circle!.seen(p.app as string, ids));
      response.json(200, {});
    } else if (request.pathname.endsWith('/earn')) {
      // POST /api/circle/earn {app}: a screen typed right, one more to throw.
      const ammo = app.circleAmmo;
      if (!ammo || Object.keys(p).some(k => k !== 'app') || typeof p.app !== 'string' || !app.options.plugins?.some(x => x.name === p.app)) { response.error(400, 'invalid'); return; }
      ammo.earn(p.app); response.json(200, { ammo: ammo.count(p.app) });
    } else if (request.pathname.endsWith('/throw')) {
      // POST /api/circle/throw {app,to,item,n?}: take the batch, refund if the cloud did not take it.
      const ammo = app.circleAmmo;
      if (!ammo || Object.keys(p).some(k => k !== 'app' && k !== 'to' && k !== 'item' && k !== 'n') || typeof p.app !== 'string' || !app.options.plugins?.some(x => x.name === p.app) ||
        typeof p.to !== 'string' || !/^[0-9a-f]{12}$/.test(p.to) || !(THROW_ITEMS as readonly unknown[]).includes(p.item) || (p.n !== undefined && (!Number.isInteger(p.n) || (p.n as number) < 1 || (p.n as number) > 10))) { response.error(400, 'invalid'); return; }
      const n = p.n === undefined ? 1 : p.n as number;
      if (!ammo.take(p.app, n)) { response.json(409, { error: 'no-ammo', ammo: ammo.count(p.app) }); return; }
      const id = newThrowId();
      try { await app.circle.throw(p.app, p.to, p.item as ThrowItem, id, n); } catch (error) { ammo.refund(p.app, n); throw error; }
      let name = p.to;
      try { name = (await app.circle.view(p.app, false)).peers.find(peer => peer.key === p.to)?.name ?? p.to; } catch { /* key is enough until sent refreshes the name */ }
      app.circleState?.record(p.app, { id, dir: 'out', peer: { key: p.to, name }, item: p.item as ThrowItem, n, at: Date.now() });
      response.json(200, { ammo: ammo.count(p.app) });
    } else if (request.pathname.endsWith('/prefs')) {
      const keys = Object.keys(p);
      if (!keys.length || keys.some(k => k !== 'notifyStarts' && k !== 'onlineToast') || (p.notifyStarts !== undefined && typeof p.notifyStarts !== 'boolean') || (p.onlineToast !== undefined && !validToast(p.onlineToast))) { response.error(400, 'invalid'); return; }
      app.circlePrefs.set(p as Partial<CirclePrefValues>); response.json(200, app.circlePrefs.get());
    } else {
      if (Object.keys(p).some(k => k !== 'name' && k !== 'hidden' && k !== 'throws') || (p.name !== undefined && typeof p.name !== 'string') || (p.hidden !== undefined && typeof p.hidden !== 'boolean') || (p.throws !== undefined && typeof p.throws !== 'boolean')) { response.error(400, 'invalid'); return; }
      await app.circle.setProfile(p as { name?: string; hidden?: boolean; throws?: boolean }); response.json(200, {});
    }
  } catch (error) {
    if (error instanceof CircleError) response.json(error.status, error.body);
    else response.error(502, 'unavailable');
  }
}

export function notifyCircleMessage(app: AppChannel, title: string, body: string, fallback: () => void): void {
  if (app.options.config.notify) notifyCircle(app.options.config.notify, { title, body, now: app.now() }, app.log);
  else fallback();
}
