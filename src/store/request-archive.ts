import { privateFiles } from '../platform/index.ts';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

// Old request text moves out of heya.db (docs/design/core.md「备份与清理」).
// agent_requests rows stay where they are, every column but the text: what the
// queue, crash recovery, batches and the App's timeline key on is untouched. A
// request answered over 30 days ago, of a task that has ended, has its `content`
// deflated into heya-archive.db beside heya.db, and its row keeps '' plus `archivedAt`.
// Readers get the text back through restoreRequest (rows read with *) or the SQL
// function heya_request_content(requestId,content,archivedAt).
export const ARCHIVE_FILE = 'heya-archive.db';
export const ARCHIVE_DAYS = 30;
export const ARCHIVE_MISSING = '（这条记录已归档，归档库里没找到它的原文）';
const FINAL = "('answered','uncertain','interrupted','withdrawn')";
const ENDED = "('closed','stopped')";
const BATCH = 500;
// A preset dictionary (the newest task start and report being archived) makes short
// texts with the same task rules compress about a third better; one lasts 30 days.
const DICT_MAX = 32_768, DICT_DAYS = 30;

type Reader = { db?: DatabaseSync; get?: StatementSync; dict?: StatementSync; dicts: Map<string, Buffer> };
const homes = new WeakMap<DatabaseSync, { home: string; reader: Reader }>();

// On every connection the Store opens: the column, and the SQL function.
export function attachRequestArchive(db: DatabaseSync, home: string): void {
  if (!db.prepare('PRAGMA table_info(agent_requests)').all().some(row => row.name === 'archivedAt'))
    db.exec('ALTER TABLE agent_requests ADD COLUMN archivedAt INTEGER');
  homes.set(db, { home, reader: { dicts: new Map() } });
  db.function('heya_request_content', { deterministic: false, directOnly: true },
    (requestId, content, archivedAt) => archivedAt === null || archivedAt === undefined ? content : archivedContent(db, String(requestId)));
}

function openArchive(path: string): DatabaseSync {
  const archive = new DatabaseSync(path);
  archive.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS dictionaries (id TEXT PRIMARY KEY, bytes BLOB NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS archived_requests (requestId TEXT PRIMARY KEY, dict TEXT, body BLOB NOT NULL, archivedAt INTEGER NOT NULL);`);
  try { privateFiles.protect(path, 0o600); } catch {}
  return archive;
}

function reader(db: DatabaseSync): Reader | undefined {
  const found = homes.get(db);
  if (!found) return;
  const r = found.reader;
  if (!r.db) {
    const path = join(found.home, ARCHIVE_FILE);
    if (!existsSync(path)) return;
    r.db = openArchive(path);
    r.get = r.db.prepare('SELECT dict, body FROM archived_requests WHERE requestId=?');
    r.dict = r.db.prepare('SELECT bytes FROM dictionaries WHERE id=?');
  }
  return r;
}

function inflate(body: Uint8Array, dictionary: Buffer | undefined): string {
  return inflateRawSync(body, dictionary ? { dictionary } : {}).toString('utf8');
}

// The text of an archived request; a fixed notice when the archive lacks it
// (a lost or older file): reading history never fails on it.
export function archivedContent(db: DatabaseSync, requestId: string): string {
  try {
    const r = reader(db);
    const row = r?.get!.get(requestId) as { dict: string | null; body: Uint8Array } | undefined;
    if (!r || !row) return ARCHIVE_MISSING;
    let dictionary: Buffer | undefined;
    if (row.dict !== null) {
      dictionary = r.dicts.get(row.dict);
      if (!dictionary) {
        const found = r.dict!.get(row.dict) as { bytes: Uint8Array } | undefined;
        if (!found) return ARCHIVE_MISSING;
        dictionary = Buffer.from(found.bytes);
        r.dicts.set(row.dict, dictionary);
      }
    }
    return inflate(row.body, dictionary);
  } catch { return ARCHIVE_MISSING; }
}

// A row read with SELECT *: its text back in place, and no archivedAt, so it
// looks as it did before archiving.
export function restoreRequest<T extends { requestId: string; content: string }>(db: DatabaseSync, row: T): T;
export function restoreRequest<T extends { requestId: string; content: string }>(db: DatabaseSync, row: T | undefined): T | undefined;
export function restoreRequest<T extends { requestId: string; content: string }>(db: DatabaseSync, row: T | undefined): T | undefined {
  if (!row) return row;
  const { archivedAt, ...rest } = row as T & { archivedAt?: number | null };
  return (archivedAt === null || archivedAt === undefined ? rest : { ...rest, content: archivedContent(db, row.requestId) }) as T;
}

// What may move: answered (or otherwise finished) over `days` ago, in a batch
// with nothing still open, and, for a task's requests and its reports to the
// main session, only once the task has ended.
const ELIGIBLE = `r.archivedAt IS NULL AND r.content<>'' AND r.status IN ${FINAL} AND r.updatedAt<? AND r.createdAt<?
    AND (r.batchId IS NULL OR r.batchId NOT IN (SELECT batchId FROM agent_requests WHERE batchId IS NOT NULL AND status NOT IN ${FINAL}))
    AND r.logical NOT IN (SELECT 'task:' || id FROM agent_tasks WHERE status NOT IN ${ENDED})
    AND r.replyTo NOT IN (SELECT 'task:' || id FROM agent_tasks WHERE status NOT IN ${ENDED})`;
const CANDIDATES = `SELECT r.requestId, r.content FROM agent_requests r WHERE ${ELIGIBLE} ORDER BY r.rowid LIMIT ${BATCH}`;

export type ArchiveResult = { archived: number; bytesIn: number; bytesOut: number; vacuumed: boolean };

// Daily, after the backup (src/backup/index.ts). Each batch is written to the
// archive and committed, read back and compared, and only then cleared in heya.db
// in a transaction of its own that checks the row did not change meanwhile. A
// crash in between leaves the text in heya.db; the next run writes it again.
export function archiveRequests(db: DatabaseSync, now: number, days = ARCHIVE_DAYS): ArchiveResult {
  const found = homes.get(db);
  if (!found) throw new Error('Request archive is not attached');
  const result: ArchiveResult = { archived: 0, bytesIn: 0, bytesOut: 0, vacuumed: false };
  const cutoff = now - days * 86_400_000;
  const select = db.prepare(CANDIDATES);
  // Delivery receipts go with the requests they stand for: an old
  // receipt whose requests all left heya.db can neither be claimed nor recovered.
  const delivered = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_delivery_receipts'").get() !== undefined;
  let archive: DatabaseSync | undefined;
  try {
    for (;;) {
      const rows = select.all(cutoff, cutoff) as { requestId: string; content: string }[];
      if (!rows.length) break;
      archive ??= openArchive(join(found.home, ARCHIVE_FILE));
      const dict = dictionary(archive, rows, now);
      const put = archive.prepare('INSERT OR REPLACE INTO archived_requests(requestId,dict,body,archivedAt) VALUES (?,?,?,?)');
      archive.exec('BEGIN IMMEDIATE');
      try {
        for (const row of rows) {
          const text = Buffer.from(row.content, 'utf8');
          const body = deflateRawSync(text, { level: 9, ...(dict ? { dictionary: dict.bytes } : {}) });
          put.run(row.requestId, dict?.id ?? null, body, now);
          result.bytesIn += text.length; result.bytesOut += body.length;
        }
        archive.exec('COMMIT');
      } catch (error) { archive.exec('ROLLBACK'); throw error; }
      const check = archive.prepare('SELECT body FROM archived_requests WHERE requestId=?');
      const clear = db.prepare("UPDATE agent_requests SET content='', archivedAt=? WHERE requestId=? AND content=? AND archivedAt IS NULL");
      let cleared = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        // The whole choice again, once, inside the write: a task reopened or a batch grown since the pick keeps its text.
        const still = new Set(db.prepare(`SELECT r.requestId FROM agent_requests r WHERE r.requestId IN (SELECT value FROM json_each(?)) AND ${ELIGIBLE}`)
          .all(JSON.stringify(rows.map(row => row.requestId)), cutoff, cutoff).map(row => String(row.requestId)));
        for (const row of rows) {
          if (!still.has(row.requestId)) continue;
          const stored = check.get(row.requestId) as { body: Uint8Array } | undefined;
          if (!stored || inflate(stored.body, dict?.bytes) !== row.content) throw new Error('Request archive read-back mismatch');
          cleared += Number(clear.run(now, row.requestId, row.content).changes);
        }
        if (delivered) {
          db.prepare(`DELETE FROM agent_delivery_receipts WHERE createdAt<?
            AND NOT EXISTS (SELECT 1 FROM agent_delivery_requests d JOIN agent_requests r ON r.requestId=d.requestId
              WHERE d.marker=agent_delivery_receipts.marker AND r.archivedAt IS NULL)`).run(cutoff);
          db.prepare('DELETE FROM agent_delivery_requests WHERE NOT EXISTS (SELECT 1 FROM agent_delivery_receipts r WHERE r.marker=agent_delivery_requests.marker)').run();
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      result.archived += cleared;
      // Rows changed meanwhile stay as they are; stop rather than pick them again forever.
      if (cleared < rows.length) break;
    }
  } finally { archive?.close(); }
  // Give the space back: the freed text sits mostly inside pages that stay in use, which
  // the free page count does not show. About 0.1 s on a 21 MB heya.db (2026-11-08). VACUUM
  // keeps the rowids the App and the queue order rely on (test/request-archive.test.ts).
  if (result.archived) {
    try { db.exec('VACUUM'); result.vacuumed = true; } catch { /* Busy now; the space is reused, tried again next time. */ }
  }
  return result;
}

function dictionary(archive: DatabaseSync, rows: { requestId: string; content: string }[], now: number): { id: string; bytes: Buffer } | undefined {
  const latest = archive.prepare('SELECT id, bytes, createdAt FROM dictionaries ORDER BY createdAt DESC, rowid DESC LIMIT 1').get() as
    { id: string; bytes: Uint8Array; createdAt: number } | undefined;
  if (latest && latest.createdAt > now - DICT_DAYS * 86_400_000) return { id: latest.id, bytes: Buffer.from(latest.bytes) };
  const newest = (prefix: RegExp) => rows.findLast(row => prefix.test(row.requestId))?.content ?? '';
  const sample = Buffer.from([newest(/^task-report:/), newest(/^task:\d+:1$/)].filter(Boolean).join('\n'), 'utf8');
  if (sample.length < 256) return latest && { id: latest.id, bytes: Buffer.from(latest.bytes) };
  const bytes = sample.subarray(Math.max(0, sample.length - DICT_MAX));
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  archive.prepare('INSERT OR IGNORE INTO dictionaries(id,bytes,createdAt) VALUES (?,?,?)').run(id, bytes, now);
  return { id, bytes };
}

// Before rolling back to code that knows no archive (docs/deploy.md「回滚」): every
// archived text back into heya.db, with the daemon stopped. Rows the archive lacks stay.
export function unarchiveRequests(db: DatabaseSync): { restored: number; missing: number } {
  const rows = db.prepare('SELECT requestId FROM agent_requests WHERE archivedAt IS NOT NULL').all().map(row => String(row.requestId));
  const put = db.prepare('UPDATE agent_requests SET content=?, archivedAt=NULL WHERE requestId=? AND archivedAt IS NOT NULL');
  let restored = 0, missing = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of rows) {
      const text = archivedContent(db, id);
      if (text === ARCHIVE_MISSING) missing++;
      else restored += Number(put.run(text, id).changes);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { restored, missing };
}

// The archive's copy for the daily backup; false when there is no archive yet.
export function backupRequestArchive(home: string, path: string): boolean {
  const source = join(home, ARCHIVE_FILE);
  if (!existsSync(source)) return false;
  const archive = openArchive(source);
  try { archive.prepare('VACUUM INTO ?').run(path); } finally { archive.close(); }
  return true;
}
