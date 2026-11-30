import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../../store/atomic.ts';
import type { Thrown, Sent, ThrowItem } from '../../cloud/circle.ts';

export type CircleLog = { id: string; dir: 'in' | 'out'; peer: { key: string; name: string }; item: ThrowItem; n: number; at: number; seen?: number };
type Entry = { app: string; id: string; delivered: number; acked?: number; pending?: boolean; receipt?: boolean };
const read = (path: string): Record<string, any> => { try { const v = JSON.parse(readFileSync(path, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const key = (app: string, id: string) => `${app}/${id}`;

// Delivery and playback are distinct. Pending cloud acknowledgements survive
// restarts; old flat id->time files already meant "played" and migrate as such.
export class CircleInboxState {
  private path: string;
  private logPath: string;
  private entries: Record<string, Entry> = Object.create(null);
  private legacy: Record<string, number> = Object.create(null);
  private logs: Record<string, CircleLog[]> = Object.create(null);
  private now: () => number;
  constructor(home: string, now = Date.now) {
    this.now = now; this.path = join(home, 'circle-inbox.json'); this.logPath = join(home, 'circle-log.json');
    const data = read(this.path);
    for (const [id, at] of Object.entries(data.legacy ?? data)) if (typeof at === 'number') this.legacy[id] = at;
    for (const [id, e] of Object.entries(data.entries ?? {})) {
      const v = e as Entry;
      if (v && typeof v.app === 'string' && typeof v.id === 'string' && Number.isFinite(v.delivered)) this.entries[id] = v;
    }
    for (const [app, rows] of Object.entries(read(this.logPath))) if (Array.isArray(rows)) this.logs[app] = rows.slice(-50);
  }
  private save(): void {
    const cutoff = this.now() - 25 * 3600_000;
    for (const [id, e] of Object.entries(this.entries)) if (e.delivered < cutoff) delete this.entries[id];
    for (const [id, at] of Object.entries(this.legacy)) if (at < cutoff) delete this.legacy[id];
    atomicWritePrivate(this.path, JSON.stringify({ entries: this.entries, legacy: this.legacy }) + '\n');
  }
  private saveLog(): void { atomicWritePrivate(this.logPath, JSON.stringify(this.logs) + '\n'); }
  delivered(app: string, id: string): boolean { return !!(this.entries[key(app, id)] || this.legacy[id]); }
  acked(app: string, id: string): boolean { return !!(this.entries[key(app, id)]?.acked || this.legacy[id]); }
  log(app: string): CircleLog[] { return (this.logs[app] ?? []).slice(-20).reverse(); }
  record(app: string, row: CircleLog): void {
    const rows = this.logs[app] ??= [];
    const old = rows.find(r => r.id === row.id && r.dir === row.dir);
    if (old) {
      row.seen = Math.max(old.seen ?? 0, row.seen ?? 0) || undefined;
      if (JSON.stringify(old) === JSON.stringify(row)) return;
      Object.assign(old, row);
    } else rows.push(row);
    rows.sort((a, b) => a.at - b.at); this.logs[app] = rows.slice(-50); this.saveLog();
  }
  deliver(app: string, items: Thrown[], legacy: boolean): void {
    for (const t of items) {
      this.record(app, { id: t.id, dir: 'in', peer: t.from, item: t.item, n: t.n, at: t.at, ...(legacy ? { seen: this.now() } : {}) });
      this.entries[key(app, t.id)] = { app, id: t.id, delivered: this.now(), ...(legacy ? { acked: this.now(), pending: true } : {}) };
    }
    this.save();
  }
  ack(app: string, ids: string[]): void {
    for (const id of ids) {
      const e = this.entries[key(app, id)];
      if (!e || e.acked) continue;
      e.acked = this.now(); e.pending = true;
      const row = this.logs[app]?.find(r => r.id === id && r.dir === 'in');
      if (row) row.seen = e.acked;
    }
    this.saveLog(); this.save();
  }
  async flush(app: string, send: (ids: string[]) => Promise<void>): Promise<void> {
    const entries = Object.values(this.entries).filter(e => e.app === app && e.pending).slice(0, 50);
    if (!entries.length) return;
    try { await send(entries.map(e => e.id)); } catch { return; }
    for (const e of entries) e.pending = false;
    this.save();
  }
  receipts(app: string, sent: Sent[]): Sent[] {
    const fresh: Sent[] = [];
    for (const t of sent) {
      this.record(app, { id: t.id, dir: 'out', peer: t.to, item: t.item, n: t.n, at: t.at, ...(t.seen ? { seen: t.seen } : {}) });
      if (!t.seen) continue;
      const k = key(app, `out:${t.id}`), old = this.entries[k];
      if (old?.receipt) continue;
      this.entries[k] = { app, id: t.id, delivered: this.now(), receipt: true };
      fresh.push(t);
    }
    if (fresh.length) this.save();
    return fresh;
  }
}
