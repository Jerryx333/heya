import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { atomicWritePrivate } from '../../store/atomic.ts';
import { CircleInboxState } from './circle-state.ts';
import type { SseConnection } from './sse.ts';
import type { CircleClient, Thrown, Sent } from '../../cloud/circle.ts';

// Throwing things at companions (; docs/design/english-throw.md).

export const AMMO_MAX = 10;
const readJson = (path: string): Record<string, unknown> => {
  try { if (existsSync(path)) { const v = JSON.parse(readFileSync(path, 'utf8')); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } } catch { /* start over */ }
  return {};
};

// Ammo is one shared count per app: Heya posts /api/circle/earn for every
// screen typed right (a word, a phrase, the sentence;), up to
// AMMO_MAX. Node runs one thing at a time, so two Heyas throwing at once
// cannot take it below 0. Kept on this Mac only, $HEYA_HOME/circle-ammo.json
// ({app:{count}}; older files also carry day/today, read past).
type AmmoState = { count: number };
export class Ammo {
  private path: string;
  private state: Record<string, AmmoState> = Object.create(null);
  constructor(home: string) {
    this.path = join(home, 'circle-ammo.json');
    for (const [app, v] of Object.entries(readJson(this.path))) {
      const n = (v as Partial<AmmoState>)?.count;
      if (Number.isSafeInteger(n)) this.state[app] = { count: Math.min(AMMO_MAX, Math.max(0, n!)) };
    }
  }
  private save(): void { atomicWritePrivate(this.path, JSON.stringify(this.state) + '\n'); }
  earn(app: string): void {
    const s = this.state[app] ??= { count: 0 };
    if (s.count >= AMMO_MAX) return;
    s.count++; this.save();
  }
  count(app: string): number { return this.state[app]?.count ?? 0; }
  take(app: string, n = 1): boolean {
    const s = this.state[app];
    if (!s || !Number.isSafeInteger(n) || n < 1 || s.count < n) return false;
    s.count -= n; this.save(); return true;
  }
  refund(app: string, n: number): void {
    if (!Number.isSafeInteger(n) || n < 1) return;
    const s = this.state[app] ??= { count: 0 };
    s.count = Math.min(AMMO_MAX, s.count + n); this.save();
  }
}

export const newThrowId = (): string => randomBytes(8).toString('hex');

// Poll while a Heya is connected. Replays go only to v2 connections; old
// clients retain broadcast-as-ack behavior. Each connection gets one replay.
export type CircleInboxDeps = {
  home: string; circle: Pick<CircleClient, 'inbox'> & Partial<Pick<CircleClient, 'seen'>>;
  apps: () => string[]; clients: () => number; state?: CircleInboxState;
  connections?: (app: string) => SseConnection[];
  broadcast: (app: string, items: Thrown[], late: boolean) => void;
  receipts?: (app: string, items: Sent[]) => void; now?: () => number; every?: number;
};
export function startCircleInbox(d: CircleInboxDeps): () => void {
  const now = d.now ?? Date.now, state = d.state ?? new CircleInboxState(d.home, now);
  const replayed = new Map<string, WeakSet<SseConnection>>();
  let stopped = false, running = false;
  const tick = async () => {
    if (stopped || running || d.clients() === 0) return;
    running = true;
    try {
      for (const app of d.apps()) {
        let box: { items: Thrown[]; sent: Sent[] };
        try { box = await d.circle.inbox(app); } catch { continue; }
        if (stopped) return;
        const connections = d.connections?.(app) ?? [];
        const known = replayed.get(app) ?? new WeakSet<SseConnection>(); replayed.set(app, known);
        const pending = box.items.filter(t => state.delivered(app, t.id) && !state.acked(app, t.id));
        for (const connection of connections) {
          if (known.has(connection) || !connection.writable) continue;
          if (!pending.length || connection.send({ event: 'circle-throw', data: { app, items: pending, late: true } })) known.add(connection);
        }
        const fresh = box.items.filter(t => !state.delivered(app, t.id));
        if (fresh.length) {
          state.deliver(app, fresh, connections.length === 0);
          d.broadcast(app, fresh, now() - Math.min(...fresh.map(t => t.at)) > 30_000);
        }
        const receipts = state.receipts(app, box.sent);
        if (receipts.length) d.receipts?.(app, receipts);
        if (d.circle.seen) await state.flush(app, ids => d.circle.seen!(app, ids));
      }
    } catch { /* Keep persisted state; retry on the next poll, including disk failures. */ }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, d.every ?? 3000); timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
