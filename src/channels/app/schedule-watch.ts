import type { Store } from '../../store/index.ts';
import type { NotifyConfig } from '../../config/index.ts';
import { notifyScheduleWatch } from './notify.ts';
// Persistent claim first, like digest: active readers and failed sends are not retried.
export function pushScheduleWatches(store: Store, config: NotifyConfig | undefined, phoneWatching: boolean, log: (line: string) => void, now: number, watchAlert?: (title: string, body: string) => void): void {
  const rows = store.prepare('SELECT key,title,body,createdAt FROM schedule_watch_notifications WHERE notifiedAt IS NULL ORDER BY createdAt').all() as
    { key: string; title: string; body: string; createdAt: number }[];
  for (const row of rows) {
    const claimed = store.prepare('UPDATE schedule_watch_notifications SET notifiedAt=? WHERE key=? AND notifiedAt IS NULL').run(now, row.key).changes === 1;
    if (claimed && !phoneWatching) {
      if (watchAlert) watchAlert(row.title, row.body);
      else if (config) notifyScheduleWatch(config, { ...row, now: row.createdAt }, log);
      else log('schedule watch: notification waiting; no agent.cliAlert or app.notify to send a Bark');
    }
  }
}
