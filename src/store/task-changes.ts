import type { DatabaseSync } from 'node:sqlite';

const timestamp = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

export function ensureTaskChanges(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_task_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, taskId INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('status','destination','report')),
      value TEXT NOT NULL, prev TEXT, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_task_changes_task ON agent_task_changes(taskId,id);
    CREATE INDEX IF NOT EXISTS agent_task_changes_at ON agent_task_changes(at);
    CREATE TRIGGER IF NOT EXISTS task_change_insert AFTER INSERT ON agent_tasks BEGIN
      INSERT INTO agent_task_changes(taskId,kind,value,at) VALUES (NEW.id,'status',NEW.status,${timestamp});
    END;
    CREATE TRIGGER IF NOT EXISTS task_change_status AFTER UPDATE OF status ON agent_tasks
    WHEN NEW.status IS NOT OLD.status BEGIN
      INSERT INTO agent_task_changes(taskId,kind,value,prev,at) VALUES (NEW.id,'status',NEW.status,OLD.status,${timestamp});
    END;
    CREATE TRIGGER IF NOT EXISTS task_change_report AFTER INSERT ON agent_requests
    WHEN NEW.logical='main' AND NEW.replyTo='task:' || CAST(substr(NEW.replyTo,6) AS INTEGER)
      AND CAST(substr(NEW.replyTo,6) AS INTEGER)>0
      AND CASE WHEN json_valid(NEW.provenance) THEN json_extract(NEW.provenance,'$.event')='report' ELSE 0 END
    BEGIN
      INSERT INTO agent_task_changes(taskId,kind,value,at) VALUES (CAST(substr(NEW.replyTo,6) AS INTEGER),'report',NEW.requestId,${timestamp});
    END;
  `);
  // An upgraded database can already have the lazily created table.
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='agent_task_destinations'").get())
    ensureDestinationChanges(db);
}

export function ensureDestinationChanges(db: DatabaseSync): void {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS task_change_destination_insert AFTER INSERT ON agent_task_destinations BEGIN
      INSERT INTO agent_task_changes(taskId,kind,value,at) VALUES (NEW.taskId,'destination',NEW.destination,${timestamp});
    END;
    CREATE TRIGGER IF NOT EXISTS task_change_destination_update AFTER UPDATE ON agent_task_destinations BEGIN
      INSERT INTO agent_task_changes(taskId,kind,value,prev,at) VALUES (NEW.taskId,'destination',NEW.destination,OLD.destination,${timestamp});
    END;
  `);
}

// Called inside the daily cleanup transaction. A durable watermark also catches
// a completely emptied log and out-of-order timestamps from a wall-clock change.
export function pruneTaskChanges(db: DatabaseSync, now: number): void {
  const cutoff = now - 30 * 86_400_000;
  db.prepare(`INSERT INTO metadata(key,value)
    SELECT 'taskChangesPrunedThrough', CAST(MAX(id) AS TEXT) FROM agent_task_changes WHERE at<?
    HAVING MAX(id) IS NOT NULL
    ON CONFLICT(key) DO UPDATE SET value=CAST(MAX(CAST(metadata.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`).run(cutoff);
  db.prepare('DELETE FROM agent_task_changes WHERE at<?').run(cutoff);
}
