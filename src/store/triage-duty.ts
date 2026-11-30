import type { Store } from './index.ts';
import type { Duty } from '../triage/duty.ts';

export type EventSummary = { key: string; state: 'claimed' | 'done'; taskId?: number; proposalId?: number };
export type DutySnapshot = { duty: Duty; seq: number; at: number; started?: number; cursors: Record<string, number>; events: EventSummary[] };

export function ensureTriageDuty(store: Store): void {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS triage_duty (id INTEGER PRIMARY KEY CHECK(id=1), computer TEXT NOT NULL, epoch INTEGER NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS triage_mirror (peer TEXT NOT NULL, epoch INTEGER NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(peer,epoch));
    CREATE TABLE IF NOT EXISTS triage_mirror_sent (peer TEXT NOT NULL, epoch INTEGER NOT NULL, seq INTEGER NOT NULL,
      PRIMARY KEY(peer,epoch));
    CREATE TABLE IF NOT EXISTS triage_event_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE);
    CREATE TRIGGER IF NOT EXISTS triage_event_change_insert AFTER INSERT ON triage_events
      WHEN NEW.state IN ('claimed','done') AND NEW.key NOT LIKE 'trial:%' BEGIN
        DELETE FROM triage_event_changes WHERE key=NEW.key;
        INSERT INTO triage_event_changes(key) VALUES (NEW.key);
      END;
    CREATE TRIGGER IF NOT EXISTS triage_event_change_update AFTER UPDATE ON triage_events
      WHEN NEW.state IN ('claimed','done') AND NEW.key NOT LIKE 'trial:%' BEGIN
        DELETE FROM triage_event_changes WHERE key=NEW.key;
        INSERT INTO triage_event_changes(key) VALUES (NEW.key);
      END;
    INSERT OR IGNORE INTO triage_event_changes(key)
      SELECT key FROM triage_events WHERE state IN ('claimed','done') AND key NOT LIKE 'trial:%'
        AND NOT EXISTS (SELECT 1 FROM triage_event_changes c WHERE c.key=triage_events.key);`);
}

export function dutySnapshot(store: Store, duty: Duty, after: number, at: number, localOnly = false): DutySnapshot {
  const rows = store.prepare(`SELECT c.seq,e.key,e.state,e.outcome,e.taskId FROM triage_event_changes c
    JOIN triage_events e ON e.key=c.key WHERE c.seq>? AND e.state IN ('claimed','done') AND (?=0 OR coalesce(json_extract(e.outcome,'$.kind'),'')<>'elsewhere') ORDER BY c.seq`).all(after, Number(localOnly));
  const events = rows.map(row => {
    const outcome = JSON.parse(String(row.outcome ?? 'null'));
    const taskId = row.taskId ?? outcome?.taskId, proposalId = outcome?.proposalId;
    return { key: String(row.key), state: (outcome?.kind === 'elsewhere' ? outcome.state : row.state) as EventSummary['state'],
      ...(taskId == null ? {} : { taskId: Number(taskId) }), ...(proposalId == null ? {} : { proposalId: Number(proposalId) }) };
  });
  // The local cursor includes durable inbox rows. A peer has only claims and results.
  const cursors = Object.fromEntries(store.prepare(`SELECT c.stream,
    min(c.since,coalesce((SELECT min(json_extract(data,'$.occurredAt')) FROM triage_events
      WHERE state IN ('received','classified','held') AND key NOT LIKE 'trial:%'
      AND (kind='ci')=(c.stream='ci')),c.since)) AS since FROM triage_cursors c`).all()
    .map(row => [String(row.stream), Number(row.since)]));
  const started = store.readMetadata('triage:started');
  return { duty, seq: rows.length ? Number(rows.at(-1)!.seq) : after, at, cursors, events,
    ...(typeof started === 'number' ? { started } : {}) };
}

export function importDutySnapshot(store: Store, from: string, snapshot: DutySnapshot, mode: 'mirror' | 'handover' | 'recovery', now: number): void {
  const insert = store.prepare(`INSERT INTO triage_events
    (key,source,kind,repo,url,title,author,data,state,outcome,receivedAt,updatedAt)
    VALUES (?,'github',?,?,'','','','{}','done',?,?,?)
    ON CONFLICT(key) DO UPDATE SET state='done',outcome=excluded.outcome,updatedAt=excluded.updatedAt
    WHERE (json_extract(triage_events.outcome,'$.kind')='elsewhere'
      AND (json_extract(triage_events.outcome,'$.state')='claimed' OR json_extract(excluded.outcome,'$.state')='done'))
      OR triage_events.state IN ('received','classified','held')`);
  for (const { key, ...summary } of snapshot.events) {
    const [, kind, repo] = /^(issue|pr|ci):([^#:]+)[#:]/.exec(key)!;
    const outcome = JSON.stringify({ kind: 'elsewhere', computer: from, ...summary });
    insert.run(key, kind, repo, outcome, now, now);
  }
  if (mode === 'recovery') return;
  for (const [stream, since] of Object.entries(snapshot.cursors))
    store.prepare('INSERT INTO triage_cursors VALUES (?,?,NULL) ON CONFLICT(stream) DO UPDATE SET since=excluded.since,etag=NULL').run(stream, since);
  if (snapshot.started !== undefined) store.metadata('triage:started', snapshot.started);
  store.prepare(`INSERT INTO triage_mirror VALUES (?,?,?,?) ON CONFLICT(peer,epoch)
    DO UPDATE SET seq=excluded.seq,at=excluded.at`).run(from, snapshot.duty.epoch, snapshot.seq, now);
}
