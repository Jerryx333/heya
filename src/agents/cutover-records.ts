// Convert current routing records once; preserve unknown historical names verbatim.
import type { Store } from '../store/index.ts';
import { resolveName } from './aliases.ts';
import { pickKey } from './catalog.ts';
import type { Use } from './types.ts';

export function cutoverRecords(store: Store): void {
  const use = (lane: unknown): Use => lane === 'review' ? 'check' : lane === 'draft' ? 'research' : 'change';
  const name = (old: string, lane: unknown) => { const found = resolveName(store, old, use(lane)); return found && !found.ceiling ? pickKey(found.pick) : old; };
  for (const row of store.prepare('SELECT id,lane,seats FROM team_rules').all()) {
    const names = (JSON.parse(String(row.seats)) as string[]).map(old => name(old, row.lane));
    store.prepare('UPDATE team_rules SET seats=? WHERE id=?').run(JSON.stringify([...new Set(names)]), row.id);
  }
  for (const table of ['team_swaps', 'team_offer_dismissed'] as const) {
    const rows = store.prepare(`SELECT * FROM ${table}`).all();
    store.prepare(`DELETE FROM ${table}`).run();
    for (const row of rows) {
      if (table === 'team_swaps') store.prepare(`INSERT INTO team_swaps(kind,lane,seat,count,lastAt) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,lane,seat) DO UPDATE SET count=count+excluded.count,lastAt=max(lastAt,excluded.lastAt)`)
        .run(row.kind, row.lane, name(String(row.seat), row.lane), row.count, row.lastAt);
      else store.prepare(`INSERT INTO team_offer_dismissed(kind,lane,seat,at) VALUES(?,?,?,?)
        ON CONFLICT(kind,lane,seat) DO UPDATE SET at=max(at,excluded.at)`)
        .run(row.kind, row.lane, name(String(row.seat), row.lane), row.at);
    }
  }
  for (const row of store.prepare('SELECT taskId,lane,seat FROM team_task_offers').all())
    store.prepare('UPDATE team_task_offers SET seat=? WHERE taskId=?').run(name(String(row.seat), row.lane), row.taskId);
  for (const row of store.prepare('SELECT id,allow,pick FROM agent_tasks').all()) {
    if (row.allow) {
      const allow = JSON.parse(String(row.allow));
      for (const lane of ['write', 'review', 'draft']) {
        const v = allow[lane];
        if (Array.isArray(v)) allow[lane] = v.map(n => name(n, lane));
        else if (typeof v === 'string') allow[lane] = v.split('+').map(n => name(n, lane)).join('+');
      }
      store.prepare('UPDATE agent_tasks SET allow=? WHERE id=?').run(JSON.stringify(allow), row.id);
    }
    if (row.pick) {
      const pick = JSON.parse(String(row.pick));
      for (const [lane, value] of Object.entries(pick.lanes ?? {})) {
        const item = value as { seat?: string }; if (item.seat) item.seat = name(item.seat, lane);
      }
      store.prepare('UPDATE agent_tasks SET pick=? WHERE id=?').run(JSON.stringify(pick), row.id);
    }
  }
}
