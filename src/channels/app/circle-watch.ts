import { say } from '../../l10n/index.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../../store/atomic.ts';
import type { CircleClient } from '../../cloud/circle.ts';

export type CircleWatchDeps = {
  home: string; circle: Pick<CircleClient, 'view'>; apps: () => string[];
  notify: (title: string, body: string) => Promise<void>;
  prefs: () => { notifyStarts: boolean; onlineToast?: number }; appTitle: (app: string) => string;
  // online is told when a companion goes from away to here, for Heya's
  // passing banner; at most once in 10 minutes each.
  online?: (name: string, title: string, seconds: number) => void;
  now?: () => Date;
};
export function startCircleWatch(d: CircleWatchDeps): () => void {
  const path = join(d.home, 'circle-notified.json');
  let notified: Record<string, string> = Object.create(null);
  // A damaged record starts over (at worst one extra notice today) rather than switching notices off for good.
  try { if (existsSync(path)) { const read = JSON.parse(readFileSync(path, 'utf8')); if (read && typeof read === 'object' && !Array.isArray(read)) notified = Object.assign(Object.create(null), read); } } catch { /* start over */ }
  const baseline = new Map<string, Map<string, boolean>>();
  const here = new Map<string, Map<string, boolean>>(), lastToast = new Map<string, number>();
  let stopped = false, running = false;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      for (const app of d.apps()) {
        try {
          const { peers } = await d.circle.view(app, false);
          if (stopped) return;
          const previous = baseline.get(app), wasHere = here.get(app);
          baseline.set(app, new Map(peers.map(p => [p.key, p.active])));
          here.set(app, new Map(peers.map(p => [p.key, p.online])));
          if (!previous) continue;
          const seconds = d.prefs().onlineToast ?? 0;
          // Someone new to the list counts as arriving too: a hidden friend who shows himself.
          // Closing and reopening the page, or hiding a while, is not a new arrival: once in 10 minutes each.
          const at = (d.now?.() ?? new Date()).getTime();
          if (d.online && seconds > 0) for (const peer of peers) {
            const key = `${app}/${peer.key}`;
            if (!peer.online || wasHere?.get(peer.key) === true || at - (lastToast.get(key) ?? -Infinity) < 600_000) continue;
            lastToast.set(key, at); d.online(peer.name, d.appTitle(app), seconds);
          }
          for (const peer of peers) {
            if (stopped || !d.prefs().notifyStarts || !peer.active || previous.get(peer.key) !== false) continue;
            const now = d.now?.() ?? new Date();
            const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
            const key = `${app}/${peer.key}`;
            if (notified[key] === today) continue;
            const next: Record<string, string> = Object.create(null); // keep only today's: older days never block again
            for (const [k, v] of Object.entries(notified)) if (v === today) next[k] = v;
            next[key] = today;
            atomicWritePrivate(path, JSON.stringify(next) + '\n');
            notified = next;
            const title = d.appTitle(app);
            await d.notify(title, say().pushCircleStarted(peer.name, title));
          }
        } catch { /* Keep the last successful baseline; no stale view is sent. */ }
      }
    } finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, 60_000); timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
