import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../store/atomic.ts';
import { readActiveCloudIdentity, type CloudIdentity } from './identity.ts';
import { signedFetch } from './cli.ts';
import { parseSignal, type Signal } from '../channels/app/signal.ts';

export type CircleView = {
  me: { key: string; name: string; hidden: boolean; named: boolean; throws?: boolean; gifts?: Gifts } | null;
  peers: { key: string; name: string; online: boolean; active: boolean; today: number; streak: number; gifts?: Gifts; seen?: number; away?: boolean }[];
};
// What can be thrown at a companion: heya's one list, heya-relay's ThrowItems says the same.
export const THROW_ITEMS = ['egg', 'leaf', 'tomato', 'flower', 'coffee'] as const;
export const GIFT_ITEMS = ['flower', 'coffee'] as const;
export type Gifts = Partial<Record<typeof GIFT_ITEMS[number], number>>;
export type ThrowItem = typeof THROW_ITEMS[number];
export type Thrown = { id: string; from: { key: string; name: string }; item: ThrowItem; n: number; at: number };
export type Sent = { id: string; to: { key: string; name: string }; item: ThrowItem; n: number; at: number; seen?: number };
export class CircleError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) { super('circle request failed'); this.status = status; this.body = body; }
}
type Pending = { signal: Signal; active: number; last: number; running: boolean; urgent: boolean; timer?: ReturnType<typeof setTimeout> };
export class CircleClient {
  private home: string;
  private fetcher: typeof fetch;
  private now: () => number;
  private pending = new Map<string, Pending>();
  private cache = new Map<string, { at: number; value: CircleView }>();
  private cacheIdentity?: string;
  private stopped = false;
  constructor(home: string, fetcher: typeof fetch = fetch, now: () => number = Date.now) { this.home = home; this.fetcher = fetcher; this.now = now; }
  private identity(): CloudIdentity | undefined {
    try { const id = readActiveCloudIdentity(join(this.home, 'cloud.json')); return id && !id.revoked ? id : undefined; } catch { return undefined; }
  }
  private async request(id: CloudIdentity, method: string, path: string, body?: unknown): Promise<Response> {
    for (const node of id.nodes) {
      try {
        const res = await signedFetch((url, init) => this.fetcher(url, { ...init, signal: AbortSignal.timeout(10_000) }), id, node, method, path, body);
        if (res.status >= 500) { await res.body?.cancel(); continue; }
        if (res.ok) return res;
        let error: unknown = { error: 'unavailable' };
        try { error = await res.json(); } catch {}
        throw new CircleError(res.status >= 400 && res.status < 500 ? res.status : 502, error);
      } catch (error) { if (error instanceof CircleError) throw error; }
    }
    throw new CircleError(502, { error: 'unavailable' });
  }
  report(app: string, s: Signal): void {
    if (this.stopped || !this.identity() || !/^[a-z0-9-]{1,32}$/.test(app)) return;
    // Reconstruct the whitelist even when a caller supplies an object with extra properties.
    const signal = parseSignal(`active=${s.active};day=${s.day};today=${s.today};streak=${s.streak}`);
    if (!signal) return;
    let p = this.pending.get(app);
    if (!p) { p = { signal, active: 0, last: -Infinity, running: false, urgent: false }; this.pending.set(app, p); }
    p.urgent ||= p.active !== signal.active; // starting and stopping both go out at once; only counts are coalesced
    p.active = signal.active; p.signal = signal;
    this.schedule(app, p);
  }
  private schedule(app: string, p: Pending): void {
    if (this.stopped || p.running) return;
    clearTimeout(p.timer);
    const delay = p.urgent ? 0 : Math.max(0, p.last + 20_000 - this.now());
    if (!delay) { void this.send(app, p); return; }
    p.timer = setTimeout(() => { void this.send(app, p); }, delay); p.timer.unref();
  }
  private async send(app: string, p: Pending): Promise<void> {
    const id = this.identity();
    if (this.stopped || !id) { this.pending.delete(app); return; }
    p.running = true; p.urgent = false; p.last = this.now();
    const signal = p.signal;
    let failed = false;
    try {
      const path = join(this.home, 'circle.json');
      const previous = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { seq: number }).seq : 0;
      if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) throw new Error('invalid circle sequence');
      const seq = previous + 1;
      atomicWritePrivate(path, JSON.stringify({ seq }) + '\n');
      // The cloud takes active as a boolean (heya-relay cloud/circle.go); the plugin's header carries 0/1.
      const res = await this.request(id, 'POST', '/v1/circle/activity', { app, active: signal.active === 1, day: signal.day, today: signal.today, streak: signal.streak, seq });
      await res.body?.cancel();
    } catch (error) { failed = !(error instanceof CircleError && error.status >= 400 && error.status < 500); } // a 4xx will not change on retry
    finally { p.running = false; }
    if (failed || p.signal !== signal) this.schedule(app, p);
  }
  // here=true is a foreground page poll: here=1 normally, here=2 when the page
  // is open but the user is idle/locked (the cloud shows them as away).
  // here=false is the background reminder poll: here=0, unchanged for old callers.
  // idle (whole seconds since the last input, 0..86400) is passed on with here=1/2.
  async view(app: string, here: boolean, away = false, idle?: number): Promise<CircleView> {
    const id = this.identity();
    const identity = id ? `${id.account}/${id.device}` : undefined;
    if (identity !== this.cacheIdentity) { this.cache.clear(); this.cacheIdentity = identity; }
    if (!id) return { me: null, peers: [] };
    const cached = this.cache.get(app);
    if (!here && cached && this.now() - cached.at < 30_000) return cached.value;
    const hereValue = here ? (away ? 2 : 1) : 0;
    const res = await this.request(id, 'GET', `/v1/circle?app=${encodeURIComponent(app)}&here=${hereValue}${here && idle !== undefined && Number.isInteger(idle) && idle >= 0 && idle <= 86400 ? `&idle=${idle}` : ''}`);
    const value = await res.json() as CircleView;
    if (!here) this.cache.set(app, { at: this.now(), value });
    return value;
  }
  async setProfile(profile: { name?: string; hidden?: boolean; throws?: boolean }): Promise<void> {
    const id = this.identity();
    if (!id) throw new CircleError(409, { error: 'not-joined' });
    const res = await this.request(id, 'POST', '/v1/circle/profile', {
      ...(profile.name === undefined ? {} : { name: profile.name }), ...(profile.hidden === undefined ? {} : { hidden: profile.hidden }),
      ...(profile.throws === undefined ? {} : { throws: profile.throws }),
    });
    await res.body?.cancel(); this.cache.clear();
  }
  // throw sends one at a companion's key; the same id again is the same throw (a retry on the other node is safe).
  async throw(app: string, to: string, item: ThrowItem, throwId: string, n = 1): Promise<void> {
    const id = this.identity();
    if (!id) throw new CircleError(409, { error: 'not-joined' });
    const res = await this.request(id, 'POST', '/v1/circle/throw', { app, to, item, id: throwId, n });
    await res.body?.cancel();
  }
  // inbox is the last day's throws at me, oldest first; what was shown is the caller's to drop.
  async inbox(app: string): Promise<{ items: Thrown[]; sent: Sent[] }> {
    const id = this.identity();
    if (!id) return { items: [], sent: [] };
    const res = await this.request(id, 'GET', `/v1/circle/inbox?app=${encodeURIComponent(app)}`);
    const { items, sent } = await res.json() as { items?: unknown; sent?: unknown };
    const parse = (values: unknown, peer: 'from' | 'to') => Array.isArray(values) ? values.flatMap(t => {
      if (!t || typeof t.id !== 'string' || typeof t[peer]?.key !== 'string' || typeof t[peer]?.name !== 'string' ||
        !(THROW_ITEMS as readonly unknown[]).includes(t.item) || !Number.isFinite(t.at) ||
        (t.n !== undefined && (!Number.isInteger(t.n) || t.n < 0 || t.n > 10))) return [];
      return [{ id: t.id, [peer]: { key: t[peer].key, name: t[peer].name }, item: t.item, n: t.n || 1, at: t.at,
        ...(peer === 'to' && Number.isFinite(t.seen) && t.seen > 0 ? { seen: t.seen } : {}) }];
    }) : [];
    return { items: parse(items, 'from') as Thrown[], sent: parse(sent, 'to') as Sent[] };
  }
  async seen(app: string, ids: string[]): Promise<void> {
    const id = this.identity();
    if (!id) throw new CircleError(409, { error: 'not-joined' });
    const res = await this.request(id, 'POST', '/v1/circle/seen', { app, ids });
    await res.body?.cancel();
  }
  stop(): void { this.stopped = true; for (const p of this.pending.values()) clearTimeout(p.timer); }
}
