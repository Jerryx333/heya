import { ensureTaskChanges, pruneTaskChanges } from './task-changes.ts';
import { protectDatabase } from './atomic.ts';
import * as triage from './triage.ts';
import { migrateTaskTopicRoutes } from './task-topic-routes.ts'; import { migrateAppLocal } from './app-local.ts';
import { ensureContinues } from './agent-continues.ts';
import { ensureTaskUndo } from './task-undo.ts';
import type { TaskEvent, TaskScreen } from '../agent/provenance.ts';
import { ensureTeam } from '../team/policy.ts'; import { ensureAgents } from './agents.ts';
import { ensureSettingsRev } from './settings-rev.ts'; import { ensureCodexQuota } from './codex-quota.ts'; import { ensureAgyQuota } from './agy-quota.ts';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { InboundMessage, OutboundFile } from '../channels/types.ts';
import { redactValue } from '../security/redact.ts';
import { fullArgs } from './full-args.ts';
import * as seats from './seats.ts';
import * as place from './device-place.ts';
import * as presence from './owner-presence.ts';
import * as reviews from './reviews.ts';
import * as schedules from './schedules.ts';
import { watchSchema } from './schedule-watch.ts';
import * as outbox from './outbox.ts';
import * as attachments from './app-attachments.ts';
import type { AppAttachment } from './app-attachments.ts';
import type { AgentRequest } from './agent-requests.ts';
import type { AgentTask } from './agent-tasks.ts';
import * as app from './app.ts';
import * as sessions from './agent-sessions.ts';
import * as tasks from './agent-tasks.ts';
import * as requests from './agent-requests.ts';
import * as destinations from './task-destinations.ts';
import * as deliveries from './agent-deliveries.ts';
import * as promptEnters from './agent-prompt-enters.ts';
import * as memory from './memory.ts';
import * as approvals from './approvals.ts';
import { MEMORY_ARCHIVE_DAYS } from './memory.ts';
import { ensureCardTags, expireInferred } from './profile.ts';
export { lockedTaskIds, taskLock } from './task-locks.ts';
export { fullArgs };
import type { Provenance } from '../agent/provenance.ts';
import { categorize } from './categories.ts';
import { attachRequestArchive } from './request-archive.ts'; import { ensureTurnSeats } from './seat-faults.ts'; import { QUESTION_END_KEEP_MS } from '../computers/outbox.ts';
import { isOwnerPrivate, type OutletContext } from '../channels/outlet.ts';
export type { NewReviewDay, OpenItem, ReviewDay } from './reviews.ts';
export type { AgentSchedule } from './schedules.ts';
export type Pragmas = { synchronous: string; journalMode: string };
// The owner's conversation with the agent main session on the owner's private
// outlets. The row ID is the App's event ID: AUTOINCREMENT never reuses one.
export type ConversationEvent = { id: number; kind: 'in' | 'out' | 'session' | 'decision' | 'withdrawn'; outlet: string; requestId: string | null; text: string; data: Record<string, unknown> | null; createdAt: number };
// What an outbound message is, as the App shows it.
export type OutboundType = 'reply' | 'notice' | 'approval' | 'question' | 'image';
// Requests that enter the main session from the owner or a schedule, by request ID prefix.
// What the App shows as an inbound message's source, from the same provenance
// that wrote its header: the owner's channel, or a schedule. Others have no in event.
function inboundVia(requestId: string, provenance: Provenance | undefined): string | undefined {
  if (provenance?.kind === 'schedule' || provenance?.kind === 'later') return 'schedule';
  if (provenance?.kind === 'owner') return requestId.startsWith('discord:') ? 'discord' : requestId.startsWith('app:') ? 'app' : undefined;
}
export { IMAGE_LIMIT, imageHeader, imageType, withoutImagePaths } from './images.ts';
export type InboundData = Pick<InboundMessage, 'quote' | 'attachments'> & { deviceId?: string };
export type { AgentAlert, AgentSession, AgentSessionStatus, HistorySession, NewAgentSession, TranscriptArchive, TranscriptArchiveCandidate } from './agent-sessions.ts';
export { taskLogical } from './agent-tasks.ts';
export type { AgentTask, AgentTaskSnapshot, AgentTaskStatus } from './agent-tasks.ts';
export { requestProvenance } from './agent-requests.ts';
export { TASK_DESTINATIONS, columnsSwitchedAt, effectiveStoredDestination, setColumnsSwitchedAt, setTaskDestination, taskDestinationRow } from './task-destinations.ts';
export type { TaskDestination, TaskDestinationRow } from './task-destinations.ts';
export type { AgentInterrupt, AgentRequest, AgentRequestStatus, AgentUncertainReason, NewAgentRequest } from './agent-requests.ts';
export type { Counts, EditTarget, OutboxEdit, OutboxEditStatus, OutboxRow, OutboxStatus } from './outbox.ts';
export { counts } from './outbox.ts';
export { approvalResult, decidedMessage, questionResult } from './approvals.ts';
export type { AgentQuestion, AgentQuestionItem, ApprovalOutcome, DecisionVia, NewAgentQuestion, QuestionAnswer, QuestionOption, QuestionOutcome } from './approvals.ts';
export { DECISION_VERDICTS, MEMORY_ARCHIVE_DAYS, MEMORY_CONTENT_MAX, MEMORY_KINDS, MEMORY_SUBJECT_MAX, PROJECT_NAME_MAX, PROJECT_PATH_MAX,
  PROJECT_RESOURCES_MAX, PROJECT_SUMMARY_MAX, projectPath } from './memory.ts';
export type { DecisionVerdict, MemoryCard, MemoryCardEdit, MemoryKind, OwnerDecision, ProjectCard } from './memory.ts';
export function readPragmas(db: DatabaseSync): Pragmas {
  const sync = db.prepare('PRAGMA synchronous').get()!;
  const mode = db.prepare('PRAGMA journal_mode').get()!;
  return { synchronous: Number(sync.synchronous) === 2 ? 'FULL' : String(sync.synchronous), journalMode: String(mode.journal_mode) };
}

export { AttachmentError, AttachmentQuotaError, attachmentLine } from './app-attachments.ts';
export type { AppAttachment } from './app-attachments.ts';
export { appCodeHash } from './app.ts';
export type { AppDevice, AppDeviceStatus } from './app.ts';
// A domain file's function's parameters after the store: its Store delegate's.
type Rest<F> = F extends (store: Store, ...rest: infer R) => unknown ? R : never;
type DbRest<F> = F extends (db: DatabaseSync, ...rest: infer R) => unknown ? R : never;
export class Store {
  db: DatabaseSync;
  // Where each Heya device last said it was (channels/app/place.ts), in memory only: a place is
  // told for ten minutes, and the request carrying the owner's words carries it again.
  readonly devicePlaces = new Map<string, { label: string; at: number }>();
  notePlace(...a: Rest<typeof place.notePlace>) { return place.notePlace(this, ...a); }
  noteOwnerDevice(...a: Rest<typeof presence.noteOwnerDevice>) { return presence.noteOwnerDevice(this, ...a); }
  ownerPresence() { return presence.ownerPresence(this); }
  noteFence(...a: Rest<typeof presence.noteFence>) { return presence.noteFence(this, ...a); }
  phoneFences() { return presence.phoneFences(this); }
  placeProbes(places?: place.PlaceConfig[]) { return place.placeProbes(places); }
  devicePlace(deviceId: string, now: number): string | undefined {
    const place = this.devicePlaces.get(deviceId);
    return place && now >= place.at && now - place.at <= 10 * 60_000 ? place.label : undefined;
  }
  // Connection-local, default-option statements only. FIFO bounds dynamic SQL
  // variants too; eviction drops our reference (StatementSync has no finalize).
  // The domain files (seats.ts, …) prepare through it as well.
  private readonly statements = new Map<string, StatementSync>();
  prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      if (this.statements.size >= 512) this.statements.delete(this.statements.keys().next().value!);
      this.statements.set(sql, statement);
    }
    return statement;
  }
  // Changes whenever heya.db may have: rows this connection changed, or a commit
  // by another connection (a CLI). Equal tokens mean equal contents.
  changeToken(): string {
    const row = this.prepare('SELECT total_changes() AS changes, data_version AS version FROM pragma_data_version').get()!;
    return `${row.changes}:${row.version}`;
  }
  // Images the agent sends live beside heya.db until their outbox rows are cleaned.
  readonly attachmentsDir: string;
  // Images uploaded by the owner's App devices.
  readonly inboxDir: string;
  // Conversation events are written only once the daemon names the owner's outlets.
  eventOutlets: (OutletContext & { alertOutlet?: string }) | undefined;
  readonly taskReportListeners = new Set<(request: AgentRequest, task: AgentTask) => void>();
  // Answers true for a report it carried elsewhere: it then goes to no main session here.
  // A task this heya runs for another computer (computers/handoff.ts): its notices go there, not to this main session.
  hostedForOther(id: number): boolean { try { return this.prepare('SELECT 1 FROM computer_hosted WHERE task=?').get(id) !== undefined; } catch { return false; } }
  readonly taskReportRelays = new Set<(task: AgentTask, content: string, status: 'answered' | 'uncertain', event: TaskEvent, screen?: TaskScreen,
    reason?: import('./agent-requests.ts').AgentUncertainReason, source?: string, startExit?: boolean) => boolean>();
  // Called at the write; consumers must confirm the enclosing transaction committed.
  onTaskReport(listener: (request: AgentRequest, task: AgentTask) => void): () => void {
    this.taskReportListeners.add(listener);
    return () => { this.taskReportListeners.delete(listener); };
  }
  // How many transaction() calls are open on this connection.
  private depth = 0;
  constructor(path: string, options: { owner?: boolean } = {}) {
    this.attachmentsDir = join(dirname(path), 'attachments');
    this.inboxDir = join(dirname(path), 'agent', 'inbox');
    protectDatabase(path);
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY, sourceReplyId TEXT NOT NULL, toUser TEXT NOT NULL, content TEXT NOT NULL,
        replyTo TEXT NOT NULL, chunk INTEGER NOT NULL, chunks INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','unknown','failed','dropped')),
        attempts INTEGER NOT NULL DEFAULT 0, nextRetry INTEGER NOT NULL DEFAULT 0, lastError TEXT, createdAt INTEGER,
        UNIQUE(sourceReplyId,chunk));
      CREATE TABLE IF NOT EXISTS inbox_offsets (path TEXT PRIMARY KEY, offset INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS request_destinations (requestId TEXT PRIMARY KEY, destination TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS accepted_requests (requestId TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS quiet_requests (requestId TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS reply_tombstones (sourceReplyId TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS schedule_runs (jobId TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY(jobId,date));
      CREATE TABLE IF NOT EXISTS faux_baselines (
        conversationId TEXT NOT NULL, scriptHash TEXT NOT NULL, assistantCount INTEGER NOT NULL,
        PRIMARY KEY(conversationId, scriptHash));
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    if (!this.db.prepare('PRAGMA table_info(outbox)').all().some(row => row.name === 'lastError')) this.db.exec('ALTER TABLE outbox ADD COLUMN lastError TEXT');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const schema = String(this.db.prepare("SELECT sql FROM sqlite_master WHERE name='outbox'").get()!.sql);
      if (!schema.includes("'sending'") || !schema.includes("'dropped'")) this.db.exec(`
        CREATE TABLE outbox_migration (
          id INTEGER PRIMARY KEY, sourceReplyId TEXT NOT NULL, toUser TEXT NOT NULL, content TEXT NOT NULL,
          replyTo TEXT NOT NULL, chunk INTEGER NOT NULL, chunks INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','unknown','failed','dropped')),
          attempts INTEGER NOT NULL DEFAULT 0, nextRetry INTEGER NOT NULL DEFAULT 0, lastError TEXT, createdAt INTEGER,
          UNIQUE(sourceReplyId,chunk));
        INSERT INTO outbox_migration(id,sourceReplyId,toUser,content,replyTo,chunk,chunks,status,attempts,nextRetry,lastError) SELECT id,sourceReplyId,toUser,content,replyTo,chunk,chunks,status,attempts,nextRetry,lastError FROM outbox;
        DROP TABLE outbox;
        ALTER TABLE outbox_migration RENAME TO outbox;`);
      if (!this.db.prepare('PRAGMA table_info(outbox)').all().some(row => row.name === 'createdAt')) this.db.exec('ALTER TABLE outbox ADD COLUMN createdAt INTEGER');
      this.db.prepare('UPDATE outbox SET createdAt=? WHERE createdAt IS NULL').run(Date.now());
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
    if (!this.db.prepare('PRAGMA table_info(outbox)').all().some(row => row.name === 'approvalId')) this.db.exec('ALTER TABLE outbox ADD COLUMN approvalId TEXT');
    this.db.exec(`CREATE TABLE IF NOT EXISTS companion_requests (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, content TEXT NOT NULL, createdAt INTEGER NOT NULL,
      answer TEXT, source TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY, callId TEXT NOT NULL UNIQUE, tool TEXT NOT NULL, argsDigest TEXT NOT NULL,
      preview TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired','used')),
      createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, decidedAt INTEGER, decidedBy TEXT);
      CREATE TABLE IF NOT EXISTS memory_cards (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('preference','fact','event')),
      subject TEXT NOT NULL, content TEXT NOT NULL, createdAt INTEGER NOT NULL, archivedAt INTEGER);
      CREATE TABLE IF NOT EXISTS agent_sessions (
        id INTEGER PRIMARY KEY, logical TEXT NOT NULL, kind TEXT NOT NULL, model TEXT,
        agentName TEXT NOT NULL UNIQUE CHECK(length(agentName) BETWEEN 1 AND 32
          AND agentName GLOB '[a-z]*' AND agentName NOT GLOB '*[^a-z0-9_-]*'),
        paneId TEXT, workspaceId TEXT, terminalId TEXT, sessionId TEXT, cwd TEXT NOT NULL,
        tokenHash TEXT NOT NULL UNIQUE CHECK(length(tokenHash)=64 AND tokenHash NOT GLOB '*[^0-9a-f]*'),
        status TEXT NOT NULL CHECK(status IN ('starting','active','ended')),
        createdAt INTEGER NOT NULL, endedAt INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS agent_sessions_current ON agent_sessions(logical) WHERE status!='ended';
      CREATE TABLE IF NOT EXISTS agent_requests (
        requestId TEXT PRIMARY KEY, logical TEXT NOT NULL, destination TEXT NOT NULL, replyTo TEXT NOT NULL,
        content TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','answered','uncertain','interrupted')),
        batchId TEXT, sessionRow INTEGER, promptId TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS agent_requests_reply ON agent_requests(logical, replyTo, createdAt);
      CREATE INDEX IF NOT EXISTS agent_requests_status ON agent_requests(logical, status); CREATE INDEX IF NOT EXISTS agent_requests_created ON agent_requests(logical, createdAt);`);
    // A separate table, not a column: older code inserts approvals positionally,
    // so the approvals table keeps its shape for a code-only rollback.
    this.db.exec(`CREATE TABLE IF NOT EXISTS app_digests (date TEXT NOT NULL, slot TEXT NOT NULL, PRIMARY KEY(date,slot));
      CREATE TABLE IF NOT EXISTS owner_session_seen (id TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS app_task_seen (taskId INTEGER PRIMARY KEY, reportId TEXT NOT NULL)`);
    this.db.exec('CREATE TABLE IF NOT EXISTS app_rotations (sessionId INTEGER PRIMARY KEY, reason TEXT NOT NULL)');
    this.db.exec('CREATE TABLE IF NOT EXISTS approval_reasons (id TEXT PRIMARY KEY, reason TEXT NOT NULL)');
    this.db.exec(`CREATE TABLE IF NOT EXISTS project_cards (path TEXT PRIMARY KEY, name TEXT NOT NULL, summary TEXT NOT NULL,
      resources TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS owner_decisions (id INTEGER PRIMARY KEY, verdict TEXT NOT NULL CHECK(verdict IN ('do','dont')),
      subject TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL, createdAt INTEGER NOT NULL, archivedAt INTEGER)`);
    // A command the owner handed from a task to the main session by a click (handoff.ts).
    this.db.exec(`CREATE TABLE IF NOT EXISTS task_handoffs (requestId TEXT PRIMARY KEY, task INTEGER NOT NULL, command TEXT NOT NULL,
      createdAt INTEGER NOT NULL, usedAt INTEGER)`);
    // Requests handed to a busy task session in a hook's additionalContext: each once.
    // A Stop's hand-over counts once a later hook of the session shows it went on (confirmedAt);
    // one nobody saw taken up goes back to the queue for the terminal (revertedAt).
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_hook_deliveries (requestId TEXT PRIMARY KEY, sessionRow INTEGER NOT NULL,
      event TEXT NOT NULL, deliveredAt INTEGER NOT NULL, confirmedAt INTEGER, revertedAt INTEGER)`);
    const cardColumns = new Set(this.db.prepare('PRAGMA table_info(memory_cards)').all().map(row => row.name));
    for (const [column, type] of [['recallWhen', 'TEXT'], ['hits', 'INTEGER NOT NULL DEFAULT 0'], ['lastHitAt', 'INTEGER']])
      if (!cardColumns.has(column)) this.db.exec(`ALTER TABLE memory_cards ADD COLUMN ${column} ${type}`);
    const sessionColumns = new Set(this.db.prepare('PRAGMA table_info(agent_sessions)').all().map(row => row.name));
    for (const column of ['workspaceId', 'terminalId']) if (!sessionColumns.has(column)) this.db.exec(`ALTER TABLE agent_sessions ADD COLUMN ${column} TEXT`);
    ensureCardTags(this.db); // The memory digest below reads it (docs/design/memory.md「越用越了解老板」).
    for (const [column, type] of [['origin', "TEXT NOT NULL DEFAULT 'heya'"], ['originalText', 'TEXT'], ['provenance', 'TEXT']])
      if (!this.db.prepare('PRAGMA table_info(agent_requests)').all().some(row => row.name === column))
        this.db.exec(`ALTER TABLE agent_requests ADD COLUMN ${column} ${type}`);
    if (!this.db.prepare('PRAGMA table_info(agent_requests)').all().some(row => row.name === 'promptId'))
      this.db.exec('ALTER TABLE agent_requests ADD COLUMN promptId TEXT');
    for (const [column, type] of [['uncertainReason', 'TEXT'], ['uncertainSource', 'TEXT'], ['autoRetryAt', 'INTEGER']])
      if (!this.db.prepare('PRAGMA table_info(agent_requests)').all().some(row => row.name === column))
        this.db.exec(`ALTER TABLE agent_requests ADD COLUMN ${column} ${type}`);
    deliveries.ensureDeliveryTables(this.db); ensureCodexQuota(this.db); ensureAgyQuota(this.db); // The Usage page's ChatGPT limits (codex-quota.ts).
    promptEnters.ensurePromptEnterTables(this.db);
    attachRequestArchive(this.db, dirname(path)); // Text of old requests lives in heya-archive.db (request-archive.ts).
    if (!this.db.prepare('PRAGMA table_info(agent_sessions)').all().some(row => row.name === 'startGen'))
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN startGen INTEGER NOT NULL DEFAULT 0');
    for (const [column, type] of [['seat', 'TEXT'], ['pendingSeat', 'TEXT'], ['effort', 'TEXT'], ['pendingAction', 'TEXT'], ['contextTokens', 'INTEGER'], ['lastTurnAt', 'INTEGER'], ['transcriptPath', 'TEXT'], ['background', 'TEXT'], ['promptAt', 'INTEGER'], ['activePromptId', 'TEXT'], ['taskNotificationEndedAt', 'INTEGER'], ['launchFingerprint', 'TEXT']])
      if (!this.db.prepare('PRAGMA table_info(agent_sessions)').all().some(row => row.name === column))
        this.db.exec(`ALTER TABLE agent_sessions ADD COLUMN ${column} ${type}`);
    for (const column of ['actions', 'platformId', 'attachments'])
      if (!this.db.prepare('PRAGMA table_info(outbox)').all().some(row => row.name === column)) this.db.exec(`ALTER TABLE outbox ADD COLUMN ${column} TEXT`);
    // Edits of sent messages (phase 2a). A table of their own rather than rows in
    // outbox: code from before it (78a427f and earlier) never reads it, so after a
    // rollback no edit goes out as a new message, and the outbox's per-outlet
    // order never waits on one. Rolled back, pending edits simply stay; the
    // messages keep their buttons until this code runs again and edits them.
    this.db.exec(`CREATE TABLE IF NOT EXISTS outbox_edits (
        id INTEGER PRIMARY KEY, sourceReplyId TEXT NOT NULL UNIQUE, targetId INTEGER NOT NULL, toUser TEXT NOT NULL, content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','dropped')),
        attempts INTEGER NOT NULL DEFAULT 0, nextRetry INTEGER NOT NULL DEFAULT 0, lastError TEXT, createdAt INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS outbox_edits_target ON outbox_edits(targetId);`);
    // Delivery asks for due rows every 50 ms; these keep it off the sent ones
    // (its queries order by +id, or the planner walks the whole table by rowid).
    this.db.exec(`CREATE INDEX IF NOT EXISTS outbox_due ON outbox(nextRetry) WHERE status='pending';
      CREATE INDEX IF NOT EXISTS outbox_edits_due ON outbox_edits(nextRetry) WHERE status='pending';`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS outbox_platform ON outbox(platformId) WHERE platformId IS NOT NULL;
      CREATE TABLE IF NOT EXISTS agent_questions (
        id TEXT PRIMARY KEY, callId TEXT NOT NULL UNIQUE, logical TEXT NOT NULL, destination TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('ask','plan')), questions TEXT NOT NULL, answers TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','answered','expired','ended')),
        createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, answeredAt INTEGER);
      CREATE TABLE IF NOT EXISTS agent_tasks (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, cwd TEXT NOT NULL, kind TEXT NOT NULL, model TEXT, effort TEXT, outlet TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('running','idle','closing','stopping','closed','stopped')),
        turns INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, closedAt INTEGER);
      CREATE TABLE IF NOT EXISTS agent_task_snapshots (
        taskId INTEGER PRIMARY KEY, root TEXT, baseTree TEXT, failure TEXT, createdAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_handoffs (
        id INTEGER PRIMARY KEY, logical TEXT NOT NULL, sessionRow INTEGER NOT NULL, content TEXT NOT NULL, createdAt INTEGER NOT NULL);`);
    // heya's own gzip copy of an ended main session's transcript (docs/design.md「旧会话原文」):
    // `name` lives in $HEYA_HOME/agent/transcripts; a pruned row keeps the session from being copied again.
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_transcript_archives (
      sessionRow INTEGER PRIMARY KEY, name TEXT NOT NULL, sourcePath TEXT NOT NULL, sourceSize INTEGER NOT NULL,
      bytes INTEGER NOT NULL, archivedAt INTEGER NOT NULL, prunedAt INTEGER)`);
    const taskColumns = this.db.prepare('PRAGMA table_info(agent_tasks)').all().map(row => row.name);
    for (const [column, type] of [...['seat', 'allow', 'machine', 'via', 'cwdAuto', 'selection'].map(c => [c, 'TEXT']), ...['titlePending', 'parent', 'web'].map(c => [c, 'INTEGER'])])
      if (!taskColumns.includes(column)) this.db.exec(`ALTER TABLE agent_tasks ADD COLUMN ${column} ${type}`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_schedules (
      id INTEGER PRIMARY KEY, title TEXT NOT NULL, rule TEXT NOT NULL, prompt TEXT NOT NULL, ownerWords TEXT,
      destination TEXT NOT NULL, createdAt INTEGER NOT NULL, cancelledAt INTEGER, doneAt INTEGER, missedAt INTEGER);
      CREATE TABLE IF NOT EXISTS agent_schedule_runs (
      scheduleId INTEGER NOT NULL, date TEXT NOT NULL, PRIMARY KEY(scheduleId,date));`);
    // The task that set it, whose page its runs go to while it stays open.
    watchSchema(this.db);
    if (!this.db.prepare('PRAGMA table_info(agent_schedules)').all().some(row => row.name === 'task')) this.db.exec('ALTER TABLE agent_schedules ADD COLUMN task INTEGER');
    // Once, rows from before the column: a task's session asked for the card the row was
    // made on, decided within the permit's 120 seconds before it, naming the same title.
    if (!this.db.prepare("SELECT 1 FROM metadata WHERE key='agent_schedules_task_backfill'").get()) this.transaction(() => {
      this.db.exec(`UPDATE agent_schedules SET task=(SELECT CAST(substr(s.logical,6) AS INTEGER) FROM approvals a
          JOIN agent_sessions s ON s.id=CAST(substr(a.callId,7,instr(substr(a.callId,7),':')-1) AS INTEGER)
        WHERE a.callId LIKE 'agent:%' AND a.status='used' AND a.preview LIKE '%schedule add%' AND s.logical LIKE 'task:%'
          AND a.decidedAt BETWEEN agent_schedules.createdAt-120000 AND agent_schedules.createdAt AND instr(a.preview,agent_schedules.title)>0
        ORDER BY a.decidedAt DESC LIMIT 1) WHERE task IS NULL`);
      this.db.exec(`INSERT INTO metadata VALUES ('agent_schedules_task_backfill','true')`);
    });
    // When the owner last switched a seat on or off, and which main session was told.
    this.db.exec('CREATE TABLE IF NOT EXISTS seat_switch (id INTEGER PRIMARY KEY CHECK(id=1), updatedAt INTEGER NOT NULL, rolesAt INTEGER, notifiedSession INTEGER)');
    if (!this.db.prepare('PRAGMA table_info(seat_switch)').all().some(row => row.name === 'rolesAt')) this.db.exec('ALTER TABLE seat_switch ADD COLUMN rolesAt INTEGER');
    // The dispatch switch (aiw off) as last told to which main session: 'on', or 'off:<until ms|forever>'.
    this.db.exec('CREATE TABLE IF NOT EXISTS dispatch_notice (id INTEGER PRIMARY KEY CHECK(id=1), session INTEGER NOT NULL, state TEXT NOT NULL)');
    // Claude out of order: a login that failed or a quota used up, until a turn or a probe gets through.
    this.db.exec('CREATE TABLE IF NOT EXISTS agent_alerts (key TEXT PRIMARY KEY, kind TEXT NOT NULL, detail TEXT NOT NULL, since INTEGER NOT NULL, updatedAt INTEGER NOT NULL)');
    // A session moved to the fallback seat meanwhile, and what it goes back to (JSON).
    this.db.exec('CREATE TABLE IF NOT EXISTS agent_fallbacks (logical TEXT PRIMARY KEY, original TEXT NOT NULL, since INTEGER NOT NULL)');
    // heya App (phase 1): new tables only, so older code still opens a newer database.
    // A pairing ID is never reused (AUTOINCREMENT): its devices keep naming it after cleanup removes it.
    this.db.exec(`CREATE TABLE IF NOT EXISTS app_devices (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, publicKey TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','active','revoked')), pairingId INTEGER,
        createdAt INTEGER NOT NULL, lastUsedAt INTEGER, revokedAt INTEGER);
      CREATE TABLE IF NOT EXISTS app_pairings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, codeHash TEXT NOT NULL UNIQUE, expiresAt INTEGER NOT NULL, usedAt INTEGER, deviceId TEXT, createdAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, outlet TEXT NOT NULL,
        requestId TEXT, text TEXT NOT NULL, data TEXT, createdAt INTEGER NOT NULL);`);
    // Heya cloud account (heya-relay docs/design/cloud-account.md §2.3): which
    // app device a cloud device is, and cloud tombstones that never come back.
    this.db.exec(`CREATE TABLE IF NOT EXISTS app_cloud_devices (
        cloudId TEXT PRIMARY KEY, deviceId TEXT, publicKey TEXT, revokedAt INTEGER, linkedAt INTEGER NOT NULL)`);
    // noticedAt: when the owner saw on the Mac that this device joined the account; NULL = not yet told.
    if (!this.db.prepare('PRAGMA table_info(app_cloud_devices)').all().some(row => row.name === 'noticedAt')) {
      this.db.exec('ALTER TABLE app_cloud_devices ADD COLUMN noticedAt INTEGER');
      // Signing in is enough from  on: phones of the account left waiting for the six digits are usable now
      // (they stay un-noticed, so the Mac still tells the owner of them).
      this.db.exec(`UPDATE app_devices SET status='active' WHERE status='pending' AND id IN (
        SELECT deviceId FROM app_cloud_devices WHERE revokedAt IS NULL AND deviceId IS NOT NULL)`);
    }
    presence.ensureOwnerPresence(this);
    this.db.exec(`CREATE TABLE IF NOT EXISTS app_attachments (
      id TEXT PRIMARY KEY, direction TEXT NOT NULL CHECK(direction IN ('in','out')), deviceId TEXT,
      path TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      createdAt INTEGER NOT NULL, usedBy TEXT, usedAt INTEGER);`);
    const attachmentColumns = this.db.prepare('PRAGMA table_info(app_attachments)').all().map(row => row.name);
    for (const column of ['name', 'kind']) if (!attachmentColumns.includes(column)) this.db.exec(`ALTER TABLE app_attachments ADD COLUMN ${column} TEXT`);
    // New tables only: older code can still open this database.
    this.db.exec(`CREATE TABLE IF NOT EXISTS review_days (
        source TEXT NOT NULL, date TEXT NOT NULL, sessions INTEGER NOT NULL, turns INTEGER NOT NULL,
        digestBytes INTEGER NOT NULL, archiveBytes INTEGER NOT NULL, collectedAt INTEGER NOT NULL, reviewedAt INTEGER,
        PRIMARY KEY(source,date));
      CREATE TABLE IF NOT EXISTS open_items (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, detail TEXT NOT NULL, origin TEXT,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, closedAt INTEGER, closeNote TEXT);`);
    // A turn interrupted by the owner's new message (docs/design.md「防误操作」):
    // its requests end as `interrupted`, its questions as `ended`. Older
    // databases get the values by a rebuild; older code (a code-only rollback)
    // looks only for pending, queued, sending and sent rows, never these.
    // `withdrawn` (the owner took a queued message back, docs/design.md「 实现方案」)
    // comes in the same rebuild, so an older database is rebuilt once.
    this.widenStatusCheck('agent_requests', ['interrupted', 'withdrawn']);
    this.widenStatusCheck('agent_questions', ['ended']);
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_interrupts (
        batchId TEXT PRIMARY KEY, logical TEXT NOT NULL, requestId TEXT NOT NULL,
        createdAt INTEGER NOT NULL, keysAt INTEGER, keys INTEGER NOT NULL DEFAULT 0);`);
    ensureTaskUndo(this);
    triage.ensureTriage(this);
    migrateTaskTopicRoutes(this); migrateAppLocal(this);
    this.db.exec('CREATE TABLE IF NOT EXISTS agent_queue_holds (logical TEXT PRIMARY KEY, since INTEGER NOT NULL);');
    // A database from before  (a restored backup, `heya migrate import`) may still queue task
    // messages for the main session: recorded as taken, as enqueueAgentRequest records them since.
    this.db.exec("UPDATE agent_requests SET status='answered' WHERE logical='main' AND replyTo GLOB 'task:[1-9]*' AND status='queued'");
    // Tables nothing reads or writes any more: `agent_resends` went with the full resend
    // removed, `app_task_reviews` with 's Done. Dropping is idempotent, so old databases
    // lose them once and new ones never create them.
    if (options.owner) this.db.exec('DROP TABLE IF EXISTS agent_resends; DROP TABLE IF EXISTS app_task_reviews;');
    ensureTeam(this.db, options.owner); ensureAgents(this.db, options.owner);
    ensureSettingsRev(this.db);
    ensureContinues(this);
    ensureTurnSeats(this.db); // The seat each turn runs on; after widenStatusCheck, which makes agent_requests again.
    this.transaction(() => ensureTaskChanges(this.db)); // last: a rebuilt table loses its triggers
  }
  // SQLite cannot change a CHECK constraint, so a table whose status check
  // lacks a value is rebuilt with it, as outbox was. Its stored CREATE text,
  // which lists the columns in their order (ALTER-added ones last), gets the
  // value; every row keeps its rowid (queue order), and the table's own indexes
  // are made again. Once the schema text holds the value, nothing is done.
  private widenStatusCheck(table: 'agent_requests' | 'agent_questions', values: string[]): void {
    const schema = () => String(this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)!.sql);
    const missing = () => values.filter(value => !schema().includes(`'${value}'`));
    if (!missing().length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const sql = schema(), added = missing();
      if (added.length) {
        const check = /(CHECK\s*\(\s*status\s+IN\s*\([^)]*)\)/i, name = /^CREATE TABLE\s+(?:"[^"]+"|\w+)/i;
        if (!check.test(sql) || !name.test(sql)) throw new Error(`Unexpected ${table} schema`);
        const indexes = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table).map(row => String(row.sql));
        const columns = this.db.prepare(`PRAGMA table_info(${table})`).all().map(row => `"${String(row.name)}"`).join(',');
        this.db.exec(`${sql.replace(check, `$1,${added.map(value => `'${value}'`).join(',')})`).replace(name, `CREATE TABLE ${table}_migration`)};
          INSERT INTO ${table}_migration(rowid,${columns}) SELECT rowid,${columns} FROM ${table};
          DROP TABLE ${table};
          ALTER TABLE ${table}_migration RENAME TO ${table};`);
        for (const index of indexes) this.db.exec(index);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
  }
  // From here on the store records the conversation on these owner outlets.
  // Without it (tests, CLI processes) no event is written.
  setEventOutlets(context: OutletContext & { alertOutlet?: string }): void {
    this.eventOutlets = { ...context };
  }
  // fn's writes as one unit: the outermost call holds BEGIN IMMEDIATE, a call
  // inside it a savepoint, so methods using it join a caller's transaction(). An
  // error rolls back to where the call began and is rethrown. fn must not await.
  // Methods that act after their commit (cleanup deletes files) keep their own
  // BEGIN IMMEDIATE, which fails inside a transaction.
  transaction<T>(fn: () => T): T {
    // Inside a transaction already, this one's or a caller's own SAVEPOINT (reportAgentTask): nested.
    const savepoint = this.depth || this.db.isTransaction ? `nested_${this.depth}` : undefined;
    this.db.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = fn();
      this.db.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
      return result;
    } catch (error) {
      this.db.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
      throw error;
    } finally { this.depth--; }
  }
  // Inside the caller's transaction. The key makes a retry write nothing; the
  // NOT EXISTS keeps a duplicate from using up an event ID.
  writeEvent(key: string, kind: ConversationEvent['kind'], outlet: string, requestId: string | null, text: string,
    data: Record<string, unknown> | null, createdAt: number): void {
    this.prepare(`INSERT OR IGNORE INTO conversation_events(key,kind,outlet,requestId,text,data,createdAt)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM conversation_events WHERE key=?)`)
      .run(key, kind, outlet, requestId, text, data === null ? null : JSON.stringify(data), createdAt, key);
  }
  // An `in` event: the owner's words (from Discord or the App) or a scheduled job,
  // on an owner outlet, as written, once per request.
  writeInEvent(requestId: string, outlet: string, content: string, now: number, inbound?: InboundData, provenance?: Provenance): void {
    const via = inboundVia(requestId, provenance);
    if (via && this.eventOutlets && isOwnerPrivate(outlet, this.eventOutlets))
      this.writeEvent(`in:${requestId}`, 'in', outlet, requestId, content, { via, ...(inbound?.quote ? { quote: inbound.quote } : {}), ...(inbound?.attachments?.length ? this.attachmentFields(inbound.attachments) : {}) }, now);
  }
  // An outbound message on an owner outlet, its text whole (never split) and redacted; an approval or a question carries what the App draws its card from.
  // Its category for Heya's 要事 page goes with it (src/store/categories.ts).
  writeOutEvent(source: string, to: string, content: string, type: OutboundType, createdAt: number, card?: Record<string, unknown>, replyTo?: string): void {
    if (this.eventOutlets && isOwnerPrivate(to, this.eventOutlets)) this.writeEvent(`out:${source}`, 'out', to, null, content, { type, ...card, ...categorize(this.db, { source, type, content, card, replyTo }, createdAt) }, createdAt);
  }
  appDecisionText(...a: Rest<typeof app.appDecisionText>) { return app.appDecisionText(this, ...a); }
  decisionTarget(...a: Rest<typeof approvals.decisionTarget>) { return approvals.decisionTarget(this, ...a); }
  decidedContent(...a: Rest<typeof approvals.decidedContent>) { return approvals.decidedContent(this, ...a); }
  endApprovals(...a: Rest<typeof approvals.endApprovals>) { return approvals.endApprovals(this, ...a); }
  endQuestion(...a: Rest<typeof approvals.endQuestion>) { return approvals.endQuestion(this, ...a); }
  triageReceive(...a: Rest<typeof triage.triageReceive>) { return triage.triageReceive(this, ...a); }
  triageAdvance(...a: Rest<typeof triage.triageAdvance>) { return triage.triageAdvance(this, ...a); }
  triageDue(...a: Rest<typeof triage.triageDue>) { return triage.triageDue(this, ...a); }
  triageCounts(...a: Rest<typeof triage.triageCounts>) { return triage.triageCounts(this, ...a); }
  triageJevCall(...a: Rest<typeof triage.triageJevCall>) { return triage.triageJevCall(this, ...a); }
  triageRecent(...a: Rest<typeof triage.triageRecent>) { return triage.triageRecent(this, ...a); }
  proposalCreate(...a: Rest<typeof triage.proposalCreate>) { return triage.proposalCreate(this, ...a); }
  proposalSettle(...a: Rest<typeof triage.proposalSettle>) { return triage.proposalSettle(this, ...a); }
  publishStep(...a: Rest<typeof triage.publishStep>) { return triage.publishStep(this, ...a); }
  taskOfCall(...a: Rest<typeof approvals.taskOfCall>) { return approvals.taskOfCall(this, ...a); }
  beginAppRotation(...a: Rest<typeof app.beginAppRotation>) { return app.beginAppRotation(this, ...a); }
  recordRotation(...a: Rest<typeof app.recordRotation>) { return app.recordRotation(this, ...a); }
  appRotationReason(...a: Rest<typeof app.appRotationReason>) { return app.appRotationReason(this, ...a); }
  appApproval(...a: Rest<typeof app.appApproval>) { return app.appApproval(this, ...a); }
  appQuestion(...a: Rest<typeof app.appQuestion>) { return app.appQuestion(this, ...a); }
  decideAppApproval(...a: Rest<typeof app.decideAppApproval>) { return app.decideAppApproval(this, ...a); }
  answerAppQuestion(...a: Rest<typeof app.answerAppQuestion>) { return app.answerAppQuestion(this, ...a); }
  appQuestionStatus(...a: Rest<typeof app.appQuestionStatus>) { return app.appQuestionStatus(this, ...a); }
  appPending(...a: Rest<typeof app.appPending>) { return app.appPending(this, ...a); }
  createAgentSession(...a: Rest<typeof sessions.createAgentSession>) { return sessions.createAgentSession(this, ...a); }
  currentAgentSession(...a: Rest<typeof sessions.currentAgentSession>) { return sessions.currentAgentSession(this, ...a); }
  agentLogicalBySessionId(...a: Rest<typeof sessions.agentLogicalBySessionId>) { return sessions.agentLogicalBySessionId(this, ...a); }
  agentSession(...a: Rest<typeof sessions.agentSession>) { return sessions.agentSession(this, ...a); }
  latestAgentSession(...a: Rest<typeof sessions.latestAgentSession>) { return sessions.latestAgentSession(this, ...a); }
  previousAgentOptions(...a: Rest<typeof sessions.previousAgentOptions>) { return sessions.previousAgentOptions(this, ...a); }
  agentPendingCounts(...a: Rest<typeof sessions.agentPendingCounts>) { return sessions.agentPendingCounts(this, ...a); }
  hasPendingAgentDecisions(...a: Rest<typeof sessions.hasPendingAgentDecisions>) { return sessions.hasPendingAgentDecisions(this, ...a); }
  agentSessionByTokenHash(...a: Rest<typeof sessions.agentSessionByTokenHash>) { return sessions.agentSessionByTokenHash(this, ...a); }
  rotateAgentSessionToken(...a: Rest<typeof sessions.rotateAgentSessionToken>) { return sessions.rotateAgentSessionToken(this, ...a); }
  updateAgentSessionIds(...a: Rest<typeof sessions.updateAgentSessionIds>) { return sessions.updateAgentSessionIds(this, ...a); }
  forgetAgentSessionId(...a: Rest<typeof sessions.forgetAgentSessionId>) { return sessions.forgetAgentSessionId(this, ...a); }
  setAgentSessionStatus(...a: Rest<typeof sessions.setAgentSessionStatus>) { return sessions.setAgentSessionStatus(this, ...a); }
  beginAgentStart(...a: Rest<typeof sessions.beginAgentStart>) { return sessions.beginAgentStart(this, ...a); }
  setAgentSessionOptions(...a: Rest<typeof sessions.setAgentSessionOptions>) { return sessions.setAgentSessionOptions(this, ...a); }
  dropAgentPendingSeat(...a: Rest<typeof sessions.dropAgentPendingSeat>) { return sessions.dropAgentPendingSeat(this, ...a); }
  agentSessionUsed(...a: Rest<typeof sessions.agentSessionUsed>) { return sessions.agentSessionUsed(this, ...a); }
  firstAgentRequest(...a: Rest<typeof sessions.firstAgentRequest>) { return sessions.firstAgentRequest(this, ...a); }
  setAgentTranscript(...a: Rest<typeof sessions.setAgentTranscript>) { return sessions.setAgentTranscript(this, ...a); }
  recordAgentTurn(...a: Rest<typeof sessions.recordAgentTurn>) { return sessions.recordAgentTurn(this, ...a); }
  noteAgentPrompt(...a: Rest<typeof sessions.noteAgentPrompt>) { return sessions.noteAgentPrompt(this, ...a); }
  setAgentBackground(...a: Rest<typeof sessions.setAgentBackground>) { return sessions.setAgentBackground(this, ...a); }
  writeAgentHandoff(...a: Rest<typeof sessions.writeAgentHandoff>) { return sessions.writeAgentHandoff(this, ...a); }
  completeAgentHandoff(...a: Rest<typeof sessions.completeAgentHandoff>) { return sessions.completeAgentHandoff(this, ...a); }
  seatRoles(...a: Rest<typeof seats.seatRoles>) { return seats.seatRoles(this, ...a); }
  replaceSeatRoles(...a: Rest<typeof seats.replaceSeatRoles>) { return seats.replaceSeatRoles(this, ...a); }
  pendingSeatRolesNotice(...a: Rest<typeof seats.pendingSeatRolesNotice>) { return seats.pendingSeatRolesNotice(this, ...a); }
  markSeatRolesNotified(...a: Rest<typeof seats.markSeatRolesNotified>) { return seats.markSeatRolesNotified(this, ...a); }
  setSeatModel(...a: Rest<typeof seats.setSeatModel>) { return seats.setSeatModel(this, ...a); }
  markSeatSwitched(...a: Rest<typeof seats.markSeatSwitched>) { return seats.markSeatSwitched(this, ...a); }
  pendingSeatSwitchNotice(...a: Rest<typeof seats.pendingSeatSwitchNotice>) { return seats.pendingSeatSwitchNotice(this, ...a); }
  attachSeatRolesNotice(...a: Rest<typeof seats.attachSeatRolesNotice>) { return seats.attachSeatRolesNotice(this, ...a); }
  dispatchNoticeState(...a: Rest<typeof seats.dispatchNoticeState>) { return seats.dispatchNoticeState(this, ...a); }
  attachDispatchNotice(...a: Rest<typeof seats.attachDispatchNotice>) { return seats.attachDispatchNotice(this, ...a); }
  createAgentTask(...a: Rest<typeof tasks.createAgentTask>) { return tasks.createAgentTask(this, ...a); }
  saveAgentTaskSnapshot(...a: Rest<typeof tasks.saveAgentTaskSnapshot>) { return tasks.saveAgentTaskSnapshot(this, ...a); }
  agentTaskSnapshot(...a: Rest<typeof tasks.agentTaskSnapshot>) { return tasks.agentTaskSnapshot(this, ...a); }
  agentTask(...a: Rest<typeof tasks.agentTask>) { return tasks.agentTask(this, ...a); }
  moveAgentTask(...a: Rest<typeof tasks.moveAgentTask>) { return tasks.moveAgentTask(this, ...a); }
  agentTaskOwnerSpoke(...a: Rest<typeof tasks.agentTaskOwnerSpoke>) { return tasks.agentTaskOwnerSpoke(this, ...a); }
  openAgentTasks(...a: Rest<typeof tasks.openAgentTasks>) { return tasks.openAgentTasks(this, ...a); }
  setAgentTaskAllow(...a: Rest<typeof tasks.setAgentTaskAllow>) { return tasks.setAgentTaskAllow(this, ...a); }
  enableAgentTaskWeb(...a: Rest<typeof tasks.enableAgentTaskWeb>) { return tasks.enableAgentTaskWeb(this, ...a); }
  nameAgentTask(...a: Rest<typeof tasks.nameAgentTask>) { return tasks.nameAgentTask(this, ...a); }
  agentTaskDirs(...a: Rest<typeof tasks.agentTaskDirs>) { return tasks.agentTaskDirs(this, ...a); }
  childAgentTasks(...a: Rest<typeof tasks.childAgentTasks>) { return tasks.childAgentTasks(this, ...a); }
  agentTasksSince(...a: Rest<typeof tasks.agentTasksSince>) { return tasks.agentTasksSince(this, ...a); }
  allAgentTasks() { return tasks.allAgentTasks(this); }
  agentTasksListed(...a: Rest<typeof tasks.agentTasksListed>) { return tasks.agentTasksListed(this, ...a); }
  sendAgentTask(...a: Rest<typeof tasks.sendAgentTask>) { return tasks.sendAgentTask(this, ...a); }
  abandonAgentRequests(...a: Rest<typeof requests.abandonAgentRequests>) { return requests.abandonAgentRequests(this, ...a); }
  claudeAlert(...a: Rest<typeof sessions.claudeAlert>) { return sessions.claudeAlert(this, ...a); }
  setClaudeAlert(...a: Rest<typeof sessions.setClaudeAlert>) { return sessions.setClaudeAlert(this, ...a); }
  clearClaudeAlert(...a: Rest<typeof sessions.clearClaudeAlert>) { return sessions.clearClaudeAlert(this, ...a); }
  agentFallback(...a: Rest<typeof sessions.agentFallback>) { return sessions.agentFallback(this, ...a); }
  agentFallbacks(...a: Rest<typeof sessions.agentFallbacks>) { return sessions.agentFallbacks(this, ...a); }
  setAgentFallback(...a: Rest<typeof sessions.setAgentFallback>) { return sessions.setAgentFallback(this, ...a); }
  clearAgentFallback(...a: Rest<typeof sessions.clearAgentFallback>) { return sessions.clearAgentFallback(this, ...a); }
  requeueAgentRequests(...a: Rest<typeof requests.requeueAgentRequests>) { return requests.requeueAgentRequests(this, ...a); }
  beginAgentDelivery(...a: Rest<typeof deliveries.beginAgentDelivery>) { return deliveries.beginAgentDelivery(this, ...a); }
  agentDeliveryReceipt(...a: Rest<typeof deliveries.agentDeliveryReceipt>) { return deliveries.agentDeliveryReceipt(this, ...a); }
  agentDeliveryMarkers(...a: Rest<typeof deliveries.agentDeliveryMarkers>) { return deliveries.agentDeliveryMarkers(this, ...a); }
  claimAgentDeliveries(...a: Rest<typeof deliveries.claimAgentDeliveries>) { return deliveries.claimAgentDeliveries(this, ...a); }
  recordPromptEnter(...a: Rest<typeof promptEnters.recordPromptEnter>) { return promptEnters.recordPromptEnter(this, ...a); }
  promptEnter(...a: Rest<typeof promptEnters.promptEnter>) { return promptEnters.promptEnter(this, ...a); }
  markPromptEnter(...a: Rest<typeof promptEnters.markPromptEnter>) { return promptEnters.markPromptEnter(this, ...a); }
  setAgentTaskOptions(...a: Rest<typeof tasks.setAgentTaskOptions>) { return tasks.setAgentTaskOptions(this, ...a); }
  setAgentTaskStatus(...a: Rest<typeof tasks.setAgentTaskStatus>) { return tasks.setAgentTaskStatus(this, ...a); }
  reportAgentTask(...a: Rest<typeof tasks.reportAgentTask>) { return tasks.reportAgentTask(this, ...a); }
  latestAgentHandoff(...a: Rest<typeof sessions.latestAgentHandoff>) { return sessions.latestAgentHandoff(this, ...a); }
  latestEndedAgentSession(...a: Rest<typeof sessions.latestEndedAgentSession>) { return sessions.latestEndedAgentSession(this, ...a); }
  historySessions(...a: Rest<typeof sessions.historySessions>) { return sessions.historySessions(this, ...a); }
  historySession(...a: Rest<typeof sessions.historySession>) { return sessions.historySession(this, ...a); }
  transcriptArchiveCandidates(...a: Rest<typeof sessions.transcriptArchiveCandidates>) { return sessions.transcriptArchiveCandidates(this, ...a); }
  recordTranscriptArchive(...a: Rest<typeof sessions.recordTranscriptArchive>) { return sessions.recordTranscriptArchive(this, ...a); }
  transcriptArchives(...a: Rest<typeof sessions.transcriptArchives>) { return sessions.transcriptArchives(this, ...a); }
  pruneTranscriptArchive(...a: Rest<typeof sessions.pruneTranscriptArchive>) { return sessions.pruneTranscriptArchive(this, ...a); }
  historyHandoffs(...a: Rest<typeof sessions.historyHandoffs>) { return sessions.historyHandoffs(this, ...a); }
  appAttachment(...a: Rest<typeof attachments.appAttachment>) { return attachments.appAttachment(this, ...a); }
  attachReportImages(...a: Rest<typeof attachments.attachReportImages>) { return attachments.attachReportImages(this, ...a); }
  reportImages(...a: Rest<typeof attachments.reportImages>) { return attachments.reportImages(this, ...a); }
  appAttachmentsUsedBy(...a: Rest<typeof attachments.appAttachmentsUsedBy>) { return attachments.appAttachmentsUsedBy(this, ...a); }
  uploadAppAttachment(...a: Rest<typeof attachments.uploadAppAttachment>) { return attachments.uploadAppAttachment(this, ...a); }
  saveAppUpload(...a: Rest<typeof attachments.saveAppUpload>) { return attachments.saveAppUpload(this, ...a); }
  attachmentFields(...a: Rest<typeof attachments.attachmentFields>) { return attachments.attachmentFields(this, ...a); }
  openAppAttachment(...a: Rest<typeof attachments.openAppAttachment>) { return attachments.openAppAttachment(this, ...a); }
  checkAppAttachments(...a: Rest<typeof attachments.checkAppAttachments>) { return attachments.checkAppAttachments(this, ...a); }
  useAppAttachments(...a: Rest<typeof attachments.useAppAttachments>) { return attachments.useAppAttachments(this, ...a); }
  downloadAppAttachment(...a: Rest<typeof attachments.downloadAppAttachment>) { return attachments.downloadAppAttachment(this, ...a); }
  enqueueAgentRequest(...a: Rest<typeof requests.enqueueAgentRequest>) { return requests.enqueueAgentRequest(this, ...a); }
  isQuietRequest(...a: Rest<typeof requests.isQuietRequest>) { return requests.isQuietRequest(this, ...a); }
  settleQuietReply(...a: Rest<typeof requests.settleQuietReply>) { return requests.settleQuietReply(this, ...a); }
  interruptAgentTurn(...a: Rest<typeof requests.interruptAgentTurn>) { return requests.interruptAgentTurn(this, ...a); }
  agentInterrupt(...a: Rest<typeof requests.agentInterrupt>) { return requests.agentInterrupt(this, ...a); }
  openAgentInterrupt(...a: Rest<typeof requests.openAgentInterrupt>) { return requests.openAgentInterrupt(this, ...a); }
  agentInterruptSince(...a: Rest<typeof requests.agentInterruptSince>) { return requests.agentInterruptSince(this, ...a); }
  noteInterruptKeys(...a: Rest<typeof requests.noteInterruptKeys>) { return requests.noteInterruptKeys(this, ...a); }
  endInterruptedTurn(...a: Rest<typeof requests.endInterruptedTurn>) { return requests.endInterruptedTurn(this, ...a); }
  interruptedAgentPrompt(...a: Rest<typeof requests.interruptedAgentPrompt>) { return requests.interruptedAgentPrompt(this, ...a); }
  agentRequest(...a: Rest<typeof requests.agentRequest>) { return requests.agentRequest(this, ...a); }
  taskReplyEvents(...a: Rest<typeof requests.taskReplyEvents>) { return requests.taskReplyEvents(this, ...a); }
  scheduleReplies(...a: Rest<typeof requests.scheduleReplies>) { return requests.scheduleReplies(this, ...a); }
  taskWordsAfter(...a: Rest<typeof requests.taskWordsAfter>) { return requests.taskWordsAfter(this, ...a); }
  setTaskDestination(...a: DbRest<typeof destinations.setTaskDestination>) { return destinations.setTaskDestination(this.db, ...a); }
  taskDestination(...a: DbRest<typeof destinations.taskDestinationRow>) { return destinations.taskDestinationRow(this.db, ...a); }
  effectiveTaskDestination(...a: DbRest<typeof destinations.effectiveStoredDestination>) { return destinations.effectiveStoredDestination(this.db, ...a); }
  taskTimelineRequests(...a: Rest<typeof requests.taskTimelineRequests>) { return requests.taskTimelineRequests(this, ...a); }
  queuedAgentRequests(...a: Rest<typeof requests.queuedAgentRequests>) { return requests.queuedAgentRequests(this, ...a); }
  holdAgentQueue(...a: Rest<typeof requests.holdAgentQueue>) { return requests.holdAgentQueue(this, ...a); }
  releaseAgentQueue(...a: Rest<typeof requests.releaseAgentQueue>) { return requests.releaseAgentQueue(this, ...a); }
  agentQueueHeld(...a: Rest<typeof requests.agentQueueHeld>) { return requests.agentQueueHeld(this, ...a); }
  dispatchableAgentRequests(...a: Rest<typeof requests.dispatchableAgentRequests>) { return requests.dispatchableAgentRequests(this, ...a); }
  agentRequestRowid(...a: Rest<typeof requests.agentRequestRowid>) { return requests.agentRequestRowid(this, ...a); }
  agentRequestByRowid(...a: Rest<typeof requests.agentRequestByRowid>) { return requests.agentRequestByRowid(this, ...a); }
  requestAttachmentIds(...a: Rest<typeof requests.requestAttachmentIds>) { return requests.requestAttachmentIds(this, ...a); }
  inEventOf(...a: Rest<typeof requests.inEventOf>) { return requests.inEventOf(this, ...a); }
  ownerRequestText(...a: Rest<typeof requests.ownerRequestText>) { return requests.ownerRequestText(this, ...a); }
  withdrawAgentRequest(...a: Rest<typeof requests.withdrawAgentRequest>) { return requests.withdrawAgentRequest(this, ...a); }
  agentRequestsInBatch(...a: Rest<typeof requests.agentRequestsInBatch>) { return requests.agentRequestsInBatch(this, ...a); }
  agentRequestSince(...a: Rest<typeof requests.agentRequestSince>) { return requests.agentRequestSince(this, ...a); }
  inFlightAgentRequests(...a: Rest<typeof requests.inFlightAgentRequests>) { return requests.inFlightAgentRequests(this, ...a); }
  inFlightAgentRequestsFor(...a: Rest<typeof requests.inFlightAgentRequestsFor>) { return requests.inFlightAgentRequestsFor(this, ...a); }
  newestInFlightAgentRequests(...a: Rest<typeof requests.newestInFlightAgentRequests>) { return requests.newestInFlightAgentRequests(this, ...a); }
  hookDeliveredBatch(...a: Rest<typeof requests.hookDeliveredBatch>) { return requests.hookDeliveredBatch(this, ...a); }
  deliverAgentRequests(...a: Rest<typeof requests.deliverAgentRequests>) { return requests.deliverAgentRequests(this, ...a); }
  confirmHookDeliveries(...a: Rest<typeof requests.confirmHookDeliveries>) { return requests.confirmHookDeliveries(this, ...a); }
  unconfirmedStopDelivery(...a: Rest<typeof requests.unconfirmedStopDelivery>) { return requests.unconfirmedStopDelivery(this, ...a); }
  agentHookPending(...a: Rest<typeof requests.agentHookPending>) { return requests.agentHookPending(this, ...a); }
  revertHookDelivery(...a: Rest<typeof requests.revertHookDelivery>) { return requests.revertHookDelivery(this, ...a); }
  reviewOwnerRequests(...a: Rest<typeof requests.reviewOwnerRequests>) { return requests.reviewOwnerRequests(this, ...a); }
  transitionAgentRequests(...a: Rest<typeof requests.transitionAgentRequests>) { return requests.transitionAgentRequests(this, ...a); }
  markAgentRequestsUncertain(...a: Rest<typeof requests.markAgentRequestsUncertain>) { return requests.markAgentRequestsUncertain(this, ...a); }
  recordReviewDays(...a: Rest<typeof reviews.recordReviewDays>) { return reviews.recordReviewDays(this, ...a); }
  reviewDays(...a: Rest<typeof reviews.reviewDays>) { return reviews.reviewDays(this, ...a); }
  markReviewed(...a: Rest<typeof reviews.markReviewed>) { return reviews.markReviewed(this, ...a); }
  pendingReview(...a: Rest<typeof reviews.pendingReview>) { return reviews.pendingReview(this, ...a); }
  addOpenItem(...a: Rest<typeof reviews.addOpenItem>) { return reviews.addOpenItem(this, ...a); }
  openItems(...a: Rest<typeof reviews.openItems>) { return reviews.openItems(this, ...a); }
  updateOpenItem(...a: Rest<typeof reviews.updateOpenItem>) { return reviews.updateOpenItem(this, ...a); }
  closeOpenItem(...a: Rest<typeof reviews.closeOpenItem>) { return reviews.closeOpenItem(this, ...a); }
  removeOpenItem(...a: Rest<typeof reviews.removeOpenItem>) { return reviews.removeOpenItem(this, ...a); }
  addCard(...a: Rest<typeof memory.addCard>) { return memory.addCard(this, ...a); }
  cards(...a: Rest<typeof memory.cards>) { return memory.cards(this, ...a); }
  card(...a: Rest<typeof memory.card>) { return memory.card(this, ...a); }
  archivedCards(...a: Rest<typeof memory.archivedCards>) { return memory.archivedCards(this, ...a); }
  editCard(...a: Rest<typeof memory.editCard>) { return memory.editCard(this, ...a); }
  restoreCard(...a: Rest<typeof memory.restoreCard>) { return memory.restoreCard(this, ...a); }
  trimArchivedCards(...a: Rest<typeof memory.trimArchivedCards>) { return memory.trimArchivedCards(this, ...a); }
  searchCards(...a: Rest<typeof memory.searchCards>) { return memory.searchCards(this, ...a); }
  noteCardHits(...a: Rest<typeof memory.noteCardHits>) { return memory.noteCardHits(this, ...a); }
  archiveCard(...a: Rest<typeof memory.archiveCard>) { return memory.archiveCard(this, ...a); }
  removeCard(...a: Rest<typeof memory.removeCard>) { return memory.removeCard(this, ...a); }
  memoryVersion(...a: Rest<typeof memory.memoryVersion>) { return memory.memoryVersion(this, ...a); }
  bumpMemoryVersion(...a: Rest<typeof memory.bumpMemoryVersion>) { return memory.bumpMemoryVersion(this, ...a); }
  memoryDigest(...a: Rest<typeof memory.memoryDigest>) { return memory.memoryDigest(this, ...a); }
  setProject(...a: Rest<typeof memory.setProject>) { return memory.setProject(this, ...a); }
  projects(...a: Rest<typeof memory.projects>) { return memory.projects(this, ...a); }
  findProjects(...a: Rest<typeof memory.findProjects>) { return memory.findProjects(this, ...a); }
  searchProjects(...a: Rest<typeof memory.searchProjects>) { return memory.searchProjects(this, ...a); }
  removeProject(...a: Rest<typeof memory.removeProject>) { return memory.removeProject(this, ...a); }
  addHandoff(...a: Rest<typeof memory.addHandoff>) { return memory.addHandoff(this, ...a); }
  useHandoff(...a: Rest<typeof memory.useHandoff>) { return memory.useHandoff(this, ...a); }
  addDecision(...a: Rest<typeof memory.addDecision>) { return memory.addDecision(this, ...a); }
  decisions(...a: Rest<typeof memory.decisions>) { return memory.decisions(this, ...a); }
  searchDecisions(...a: Rest<typeof memory.searchDecisions>) { return memory.searchDecisions(this, ...a); }
  archiveDecision(...a: Rest<typeof memory.archiveDecision>) { return memory.archiveDecision(this, ...a); }
  projectDigest(...a: Rest<typeof memory.projectDigest>) { return memory.projectDigest(this, ...a); }
  approval(...a: Rest<typeof approvals.approval>) { return approvals.approval(this, ...a); }
  approvalForCall(...a: Rest<typeof approvals.approvalForCall>) { return approvals.approvalForCall(this, ...a); }
  approvalsOf(...a: Rest<typeof approvals.approvalsOf>) { return approvals.approvalsOf(this, ...a); }
  createApproval(...a: Rest<typeof approvals.createApproval>) { return approvals.createApproval(this, ...a); }
  voidApproval(...a: Rest<typeof approvals.voidApproval>) { return approvals.voidApproval(this, ...a); }
  voidAgentApprovals(...a: Rest<typeof approvals.voidAgentApprovals>) { return approvals.voidAgentApprovals(this, ...a); }
  expireApprovals(...a: Rest<typeof approvals.expireApprovals>) { return approvals.expireApprovals(this, ...a); }
  expireApproval(...a: Rest<typeof approvals.expireApproval>) { return approvals.expireApproval(this, ...a); }
  decideApproval(...a: Rest<typeof approvals.decideApproval>) { return approvals.decideApproval(this, ...a); }
  approvalVia(...a: Rest<typeof approvals.approvalVia>) { return approvals.approvalVia(this, ...a); }
  approvalReason(...a: Rest<typeof approvals.approvalReason>) { return approvals.approvalReason(this, ...a); }
  approvalMessage(...a: Rest<typeof approvals.approvalMessage>) { return approvals.approvalMessage(this, ...a); }
  decideApprovalByText(...a: Rest<typeof approvals.decideApprovalByText>) { return approvals.decideApprovalByText(this, ...a); }
  useApproval(...a: Rest<typeof approvals.useApproval>) { return approvals.useApproval(this, ...a); }
  agentQuestion(...a: Rest<typeof approvals.agentQuestion>) { return approvals.agentQuestion(this, ...a); }
  createAgentQuestion(...a: Rest<typeof approvals.createAgentQuestion>) { return approvals.createAgentQuestion(this, ...a); }
  answerQuestion(...a: Rest<typeof approvals.answerQuestion>) { return approvals.answerQuestion(this, ...a); }
  questionAction(...a: Rest<typeof approvals.questionAction>) { return approvals.questionAction(this, ...a); }
  answerQuestionByReply(...a: Rest<typeof approvals.answerQuestionByReply>) { return approvals.answerQuestionByReply(this, ...a); }
  answerQuestionByText(...a: Rest<typeof approvals.answerQuestionByText>) { return approvals.answerQuestionByText(this, ...a); }
  expireAgentQuestion(...a: Rest<typeof approvals.expireAgentQuestion>) { return approvals.expireAgentQuestion(this, ...a); }
  voidAgentQuestion(...a: Rest<typeof approvals.voidAgentQuestion>) { return approvals.voidAgentQuestion(this, ...a); }
  voidAgentQuestions(...a: Rest<typeof approvals.voidAgentQuestions>) { return approvals.voidAgentQuestions(this, ...a); }
  questionReanswerable(...a: Rest<typeof approvals.questionReanswerable>) { return approvals.questionReanswerable(this, ...a); }
  endedQuestionMessage(...a: Rest<typeof approvals.endedQuestionMessage>) { return approvals.endedQuestionMessage(this, ...a); }
  quotedMessage(...a: Rest<typeof approvals.quotedMessage>) { return approvals.quotedMessage(this, ...a); }
  metadata(key: string, value: unknown) { this.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run(key, JSON.stringify(redactValue(value))); }
  fauxBaseline(conversationId: string, scriptHash: string, assistantCount: number): number {
    this.prepare('INSERT OR IGNORE INTO faux_baselines VALUES (?,?,?)').run(conversationId, scriptHash, assistantCount);
    return Number(this.prepare('SELECT assistantCount FROM faux_baselines WHERE conversationId=? AND scriptHash=?').get(conversationId, scriptHash)!.assistantCount);
  }
  readMetadata(key: string): unknown {
    const row = this.prepare('SELECT value FROM metadata WHERE key=?').get(key);
    return row ? JSON.parse(String(row.value)) : undefined;
  }
  agentSchedules(...a: Rest<typeof schedules.agentSchedules>) { return schedules.agentSchedules(this, ...a); }
  agentTaskHasOpenSchedule(...a: Rest<typeof schedules.agentTaskHasOpenSchedule>) { return schedules.agentTaskHasOpenSchedule(this, ...a); }
  agentScheduleRuns(...a: Rest<typeof schedules.agentScheduleRuns>) { return schedules.agentScheduleRuns(this, ...a); }
  activeAgentScheduleCount(...a: Rest<typeof schedules.activeAgentScheduleCount>) { return schedules.activeAgentScheduleCount(this, ...a); }
  createAgentSchedule(...a: Rest<typeof schedules.createAgentSchedule>) { return schedules.createAgentSchedule(this, ...a); }
  cancelAgentSchedule(...a: Rest<typeof schedules.cancelAgentSchedule>) { return schedules.cancelAgentSchedule(this, ...a); }
  missAgentSchedule(...a: Rest<typeof schedules.missAgentSchedule>) { return schedules.missAgentSchedule(this, ...a); }
  deliverAgentSchedule(...a: Rest<typeof schedules.deliverAgentSchedule>) { return schedules.deliverAgentSchedule(this, ...a); }
  scheduleRuns(...a: Rest<typeof schedules.scheduleRuns>) { return schedules.scheduleRuns(this, ...a); }
  claimSchedule(...a: Rest<typeof schedules.claimSchedule>) { return schedules.claimSchedule(this, ...a); }
  cleanup(now: number, localDate: string) {
    const cutoff = now - 90 * 86_400_000;
    // Shift calendar dates independently of timezone offsets and DST.
    const date = new Date(`${localDate}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - 90);
    const cutoffDate = date.toISOString().slice(0, 10);
    const removed: string[] = [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const completedReplies = `
        SELECT sourceReplyId FROM outbox GROUP BY sourceReplyId
        HAVING SUM(CASE WHEN status IN ('sent','dropped') THEN 0 ELSE 1 END)=0
          AND COUNT(createdAt)=COUNT(*) AND MAX(createdAt)<? AND sourceReplyId NOT IN (${approvals.pendingApprovalMessages})`;
      this.prepare(`INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) ${completedReplies}`).run(cutoff);
      for (const row of this.prepare(`SELECT attachments FROM outbox WHERE attachments IS NOT NULL AND sourceReplyId IN (${completedReplies})`).all(cutoff))
        for (const file of JSON.parse(String(row.attachments)) as OutboundFile[]) removed.push(file.path);
      this.prepare(`DELETE FROM outbox WHERE sourceReplyId IN (${completedReplies})`).run(cutoff);
      // Edits keep the outbox's 90 days: a finished one goes then, and any edit goes with its message.
      this.prepare("DELETE FROM outbox_edits WHERE (status IN ('sent','dropped') AND createdAt<?) OR targetId NOT IN (SELECT id FROM outbox)").run(cutoff);
      approvals.pruneApprovals(this, cutoff);
      this.db.exec('DELETE FROM approval_reasons WHERE id NOT IN (SELECT id FROM approvals)');
      this.prepare('DELETE FROM schedule_runs WHERE date<?').run(cutoffDate);
      expireInferred(this.db, now); // unconfirmed guesses: archived after 30 days, deleted 15 days later
      this.prepare('DELETE FROM memory_cards WHERE archivedAt IS NOT NULL AND archivedAt<?').run(now - MEMORY_ARCHIVE_DAYS * 86_400_000);
      this.trimArchivedCards();
      pruneTaskChanges(this.db, now);
      this.prepare('DELETE FROM open_items WHERE closedAt<?').run(now - 30 * 86_400_000);
      // A question's end kept against its card coming after it, while that card still could (computers/outbox.ts).
      if (this.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_question_ends'").get()) this.prepare('DELETE FROM computer_question_ends WHERE at<?').run(now - QUESTION_END_KEEP_MS);
      // The App's history reaches back 90 days; its event IDs stay unique (AUTOINCREMENT).
      const stale = this.prepare("SELECT * FROM app_attachments WHERE (direction='in' AND ((usedBy IS NULL AND COALESCE(usedAt,createdAt)<?) OR (usedBy IS NOT NULL AND usedAt < CASE WHEN kind='file' THEN ? ELSE ? END))) OR (direction='out' AND createdAt<?)").all(now - 86_400_000, now - 14 * 86_400_000, cutoff, cutoff) as AppAttachment[];
      for (const a of stale) {
        if (a.direction === 'in') removed.push(a.path);
        this.prepare('DELETE FROM app_attachments WHERE id=?').run(a.id);
      }
      this.prepare(`DELETE FROM conversation_events WHERE createdAt<? AND key NOT IN (SELECT 'out:'||source FROM (${approvals.pendingApprovalMessages}))`).run(cutoff);
      // A pairing code matters only while the terminal waits; devices, revoked ones too, stay.
      this.prepare('DELETE FROM app_pairings WHERE expiresAt<?').run(now - 86_400_000);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    // Files go only after their rows are gone; either directory's sweep retries orphan unlinks.
    for (const path of removed) {
      if (dirname(path) === this.inboxDir) { try { unlinkSync(path); } catch {} }
      else this.unlinkAttachment(path);
    }
    this.sweepAttachments(now);
    this.sweepInbox(now);
  }
  sweepInbox(...a: Rest<typeof attachments.sweepInbox>) { return attachments.sweepInbox(this, ...a); }
  unlinkAttachment(...a: Rest<typeof attachments.unlinkAttachment>) { return attachments.unlinkAttachment(this, ...a); }
  sweepAttachments(...a: Rest<typeof attachments.sweepAttachments>) { return attachments.sweepAttachments(this, ...a); }
  enqueueImage(...a: Rest<typeof attachments.enqueueImage>) { return attachments.enqueueImage(this, ...a); }
  backup(path: string) { this.prepare('VACUUM INTO ?').run(path); }
  offset(path: string): number { return Number(this.prepare('SELECT offset FROM inbox_offsets WHERE path=?').get(path)?.offset ?? 0); }
  setOffset(path: string, offset: number) { this.prepare('INSERT OR REPLACE INTO inbox_offsets VALUES (?,?)').run(path, offset); }
  hasRequest(requestId: string): boolean { return this.prepare('SELECT 1 FROM accepted_requests WHERE requestId=?').get(requestId) !== undefined; }
  recordDestination(requestId: string, destination: string) { this.prepare('INSERT OR REPLACE INTO request_destinations(requestId,destination) VALUES (?,?)').run(requestId, destination); }
  destination(requestId: string): string | undefined { return this.prepare('SELECT destination FROM request_destinations WHERE requestId=?').get(requestId)?.destination as string | undefined; }
  recordRequest(requestId: string) { this.prepare('INSERT OR IGNORE INTO accepted_requests(requestId) VALUES (?)').run(requestId); }
  // The `in` event of an owner message as it arrives: inside acceptMessage's
  // transaction, before the message is answered, so it comes before anything heya
  // writes in reply. A message that is no answer rolls it back with the rest.
  recordInEvent(requestId: string, outlet: string, content: string, now = Date.now(), inbound?: InboundData): void {
    this.useAppAttachments(requestId, inbound, now);
    this.writeInEvent(requestId, outlet, content, now, inbound, { kind: 'owner' });
  }
  // Inside acceptMessage's transaction, once answering took the message: what
  // it did (a command, an approval decided, a question answered) on its in
  // event, if it has one. Rolled back with it.
  recordHandled(requestId: string, handled: string | boolean): void {
    const key = `in:${requestId}`, row = this.prepare('SELECT data FROM conversation_events WHERE key=?').get(key);
    if (!row) return;
    const data = row.data === null ? {} : JSON.parse(String(row.data)) as Record<string, unknown>;
    this.prepare('UPDATE conversation_events SET data=? WHERE key=?').run(JSON.stringify({ ...data, handled }), key);
  }
  hasReply(...a: Rest<typeof outbox.hasReply>) { return outbox.hasReply(this, ...a); }
  enqueue(...a: Rest<typeof outbox.enqueue>) { return outbox.enqueue(this, ...a); }
  enqueueNotice(...a: Rest<typeof outbox.enqueueNotice>) { return outbox.enqueueNotice(this, ...a); }
  enqueueAgentReply(...a: Rest<typeof outbox.enqueueAgentReply>) { return outbox.enqueueAgentReply(this, ...a); }
  writeOutbox(...a: Rest<typeof outbox.writeOutbox>) { return outbox.writeOutbox(this, ...a); }
  due(...a: Rest<typeof outbox.due>) { return outbox.due(this, ...a); }
  recordPlatformId(...a: Rest<typeof outbox.recordPlatformId>) { return outbox.recordPlatformId(this, ...a); }
  dueEdits(...a: Rest<typeof outbox.dueEdits>) { return outbox.dueEdits(this, ...a); }
  edits(...a: Rest<typeof outbox.edits>) { return outbox.edits(this, ...a); }
  editTarget(...a: Rest<typeof outbox.editTarget>) { return outbox.editTarget(this, ...a); }
  editPending(...a: Rest<typeof outbox.editPending>) { return outbox.editPending(this, ...a); }
  dropEdit(...a: Rest<typeof outbox.dropEdit>) { return outbox.dropEdit(this, ...a); }
  beginEdit(...a: Rest<typeof outbox.beginEdit>) { return outbox.beginEdit(this, ...a); }
  finishEdit(...a: Rest<typeof outbox.finishEdit>) { return outbox.finishEdit(this, ...a); }
  beginSend(...a: Rest<typeof outbox.beginSend>) { return outbox.beginSend(this, ...a); }
  recoverSending(...a: Rest<typeof outbox.recoverSending>) { return outbox.recoverSending(this, ...a); }
  list(...a: Rest<typeof outbox.list>) { return outbox.list(this, ...a); }
  resolve(...a: Rest<typeof outbox.resolve>) { return outbox.resolve(this, ...a); }
  finishSend(...a: Rest<typeof outbox.finishSend>) { return outbox.finishSend(this, ...a); }
  update(...a: Rest<typeof outbox.update>) { return outbox.update(this, ...a); }
  createAppPairing(...a: Rest<typeof app.createAppPairing>) { return app.createAppPairing(this, ...a); }
  appPairing(...a: Rest<typeof app.appPairing>) { return app.appPairing(this, ...a); }
  endAppPairing(...a: Rest<typeof app.endAppPairing>) { return app.endAppPairing(this, ...a); }
  claimAppPairing(...a: Rest<typeof app.claimAppPairing>) { return app.claimAppPairing(this, ...a); }
  appPairingDevice(...a: Rest<typeof app.appPairingDevice>) { return app.appPairingDevice(this, ...a); }
  appDevice(...a: Rest<typeof app.appDevice>) { return app.appDevice(this, ...a); }
  ownerSessionSeen(...a: Rest<typeof app.ownerSessionSeen>) { return app.ownerSessionSeen(this, ...a); }
  seeOwnerSession(...a: Rest<typeof app.seeOwnerSession>) { return app.seeOwnerSession(this, ...a); }
  claimAppDigest(...a: Rest<typeof app.claimAppDigest>) { return app.claimAppDigest(this, ...a); }
  appDigestReports(...a: Rest<typeof app.appDigestReports>) { return app.appDigestReports(this, ...a); }
  latestAppTaskReport(...a: Rest<typeof app.latestAppTaskReport>) { return app.latestAppTaskReport(this, ...a); }
  appTaskSeen(...a: Rest<typeof app.appTaskSeen>) { return app.appTaskSeen(this, ...a); }
  seeAppTask(...a: Rest<typeof app.seeAppTask>) { return app.seeAppTask(this, ...a); }
  appDevices(...a: Rest<typeof app.appDevices>) { return app.appDevices(this, ...a); }
  setAppDeviceStatus(...a: Rest<typeof app.setAppDeviceStatus>) { return app.setAppDeviceStatus(this, ...a); }
  touchAppDevice(...a: Rest<typeof app.touchAppDevice>) { return app.touchAppDevice(this, ...a); }
  eventsAfter(...a: Rest<typeof app.eventsAfter>) { return app.eventsAfter(this, ...a); }
  eventsBefore(...a: Rest<typeof app.eventsBefore>) { return app.eventsBefore(this, ...a); }
  eventBounds(...a: Rest<typeof app.eventBounds>) { return app.eventBounds(this, ...a); }
  close() { this.statements.clear(); this.db.close(); }
}
