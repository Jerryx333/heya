import { noteWaitSchemaReady, waitRoundOf } from './task-wait-state.ts';
import { cleanWaitReason } from '../agent/wait-reason.ts';
import type { Store } from '../store/index.ts';
import type { BackgroundItem } from '../agent/background.ts';
import { redact } from '../security/redact.ts';
import { peerMachine } from './machine.ts';

export type TaskStep = { summary: string; at: number };
// What the origin shows of a moved task's background: as background.ts lists it, without the
// id or the process key (both mean nothing there)..
export type RemoteBackgroundItem = Pick<BackgroundItem, 'kind' | 'label' | 'startedAt' | 'service' | 'activeAt'>;
const MAX_BACKGROUND = 50;
const MAX_LABEL = 200;

// What a state may say a task left running: an array of the background fields, labels redacted and
// clipped, or null when the sender has no such field (an older heya) or the task has no turn.
// A start in the future is brought to now: else a wrong clock on that computer would keep the item
// from ever ageing out here.
export function cleanBackground(value: unknown, now = Date.now()): RemoteBackgroundItem[] | null {
  if (!Array.isArray(value)) return null;
  const items: RemoteBackgroundItem[] = [];
  for (const raw of value.slice(0, MAX_BACKGROUND)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const kind = item.kind === 'agent' ? 'agent' : item.kind === 'command' ? 'command' : undefined;
    if (!kind || typeof item.label !== 'string' || typeof item.startedAt !== 'number'
      || !Number.isSafeInteger(item.startedAt) || item.startedAt < 0) continue;
    const label = Array.from(redact(item.label).replace(/\s+/g, ' ').trim()).slice(0, MAX_LABEL).join('');
    if (!label) continue;
    items.push({ kind, label, startedAt: Math.min(item.startedAt, now), ...(item.service === true ? { service: true } : {}),
      ...(typeof item.activeAt === 'number' && Number.isSafeInteger(item.activeAt) && item.activeAt >= 0 ? { activeAt: Math.min(item.activeAt, now) } : {}) });
  }
  return items;
}
type ReceivedBackgroundItem = RemoteBackgroundItem & { observedAt?: number };

export function readTaskBackground(json: string | null, now: number): ReceivedBackgroundItem[] {
  const raw = JSON.parse(json ?? 'null') as ReceivedBackgroundItem[] | null;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_BACKGROUND).flatMap(item => {
    const at = Number.isSafeInteger(item?.observedAt) && item.observedAt! >= 0 ? item.observedAt : undefined;
    const clean = cleanBackground([item], Math.min(now, at ?? now))?.[0];
    return clean ? [{ ...clean, ...(at === undefined ? {} : { observedAt: at }) }] : [];
  });
}

function receivedBackground(store: Store, task: number, peer: string, background: unknown, now: number): string | null {
  const items = cleanBackground(background, Infinity);
  if (!items) return null;
  const previous = store.prepare('SELECT COALESCE(background, priorBackground) AS background FROM computer_task_steps WHERE task=? AND peer=?')
    .get(task, peer)?.background;
  const receipts = new Map<string, number[]>();
  if (typeof previous === 'string') {
    try {
      const prior = JSON.parse(previous) as ReceivedBackgroundItem[];
      for (const item of prior) {
        const clean = cleanBackground([item], Infinity)?.[0];
        if (!clean || typeof item.observedAt !== 'number' || !Number.isSafeInteger(item.observedAt)) continue;
        const key = JSON.stringify(clean);
        const times = receipts.get(key);
        if (times) times.push(item.observedAt);
        else receipts.set(key, [item.observedAt]);
      }
    } catch { /* Treat unreadable snapshots as absent. */ }
  }
  return JSON.stringify(items.map(item =>
    ({ ...item, observedAt: receipts.get(JSON.stringify(item))?.shift() ?? now })));
}

export function cleanTaskStep(value: unknown): TaskStep | null {
  if (!value || typeof value !== 'object') return null;
  const { summary, at } = value as Record<string, unknown>;
  if (typeof summary !== 'string' || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null;
  const text = Array.from(redact(summary).replace(/\s+/g, ' ').trim()).slice(0, 200).join('');
  return text ? { summary: text, at } : null;
}

export function ensureTaskSteps(store: Store): void {
  store.db.exec('CREATE TABLE IF NOT EXISTS computer_task_steps (task INTEGER PRIMARY KEY, peer TEXT NOT NULL, epoch INTEGER NOT NULL, step TEXT, background TEXT)');
  // A database from before  has no background column.
  if (!store.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='background'").get())
    store.db.exec('ALTER TABLE computer_task_steps ADD COLUMN background TEXT');
  //: whether the task still has an unfinished schedule of its own on that computer (an
  // `external` destination counts only while it does; the origin keeps no schedule row for it).
  if (!store.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='scheduled'").get())
    store.db.exec('ALTER TABLE computer_task_steps ADD COLUMN scheduled INTEGER');
  for (const [name, type] of [['priorBackground', 'TEXT'], ['waitReason', 'TEXT'], ['waitAt', 'INTEGER'], ['waitRound', 'TEXT'], ['waitStale', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!store.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name=?").get(name))
      store.db.exec(`ALTER TABLE computer_task_steps ADD COLUMN ${name} ${type}`);
  }
  noteWaitSchemaReady(store);
}

// Called only after the handoff's authenticated peer, epoch and sequence checks.
// `background` null means the snapshot does not apply (not running or idle, or an older heya's state).
// `scheduled` null means an older heya that does not send it (no view of the task's schedules there).
export function saveTaskStep(store: Store, task: number, peer: string, epoch: number, value: unknown, background: unknown = null, now = Date.now(), scheduled: unknown = null, waitReason?: unknown, waitRound: unknown = null): void {
  const reason = cleanWaitReason(waitReason);
  // Preserve receipts across an inapplicable snapshot without exposing its background as live work.
  store.prepare(`INSERT INTO computer_task_steps(task,peer,epoch,step,background,scheduled,waitReason,waitAt,waitRound,waitStale)
    VALUES (?,?,?,?,?,?,?,?,?,0) ON CONFLICT(task) DO UPDATE SET
      priorBackground=CASE WHEN excluded.background IS NULL AND peer=excluded.peer THEN COALESCE(background, priorBackground) END,
      peer=excluded.peer,epoch=excluded.epoch,step=excluded.step,background=excluded.background,scheduled=excluded.scheduled,
      waitReason=excluded.waitReason,waitAt=excluded.waitAt,waitRound=excluded.waitRound,waitStale=0`)
    .run(task, peer, epoch, JSON.stringify(cleanTaskStep(value)), receivedBackground(store, task, peer, background, now),
      typeof scheduled === 'boolean' ? (scheduled ? 1 : 0) : null, reason ? JSON.stringify(reason) : null, waitReason === undefined ? null : now, JSON.stringify(waitRoundOf(waitRound) ?? null));
}

// Whether the computer running a moved task says it still has an unfinished schedule of its own
//. Only while the stand-in names that computer at the snapshot's epoch. False from an
// older heya that sends nothing; the origin's own schedules still count by the caller.
export function remoteTaskScheduled(store: Store, taskId: number): boolean {
  const task = store.agentTask(taskId);
  if (!task || task.machine === null || task.machine === undefined) return false;
  // No handoff has run on this database yet (no other computer): nothing was ever reported from one.
  try {
    const row = store.prepare('SELECT s.peer,s.scheduled FROM computer_task_steps s JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch WHERE s.task=?')
      .get(taskId) as { peer: string; scheduled: number | null } | undefined;
    return !!row && task.machine === peerMachine(row.peer) && row.scheduled === 1;
  } catch { return false; }
}

export function remoteTaskStep(store: Store, logical: string): TaskStep | null {
  if (!/^task:[1-9]\d*$/.test(logical)) return null;
  const id = Number(logical.slice(5)), task = store.agentTask(id);
  if (task?.status !== 'running') return null;
  const row = store.prepare('SELECT s.peer,s.step FROM computer_task_steps s JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch WHERE s.task=?')
    .get(id) as { peer: string; step: string } | undefined;
  if (!row || task.machine !== peerMachine(row.peer)) return null;
  return cleanTaskStep(JSON.parse(row.step));
}

// What the computer running a moved task left running: read only while the stand-in still
// names that computer at the epoch the snapshot came from. Empty for an older heya
// that sends no background field, and for a task that is not running or idle here.
export function remoteTaskBackground(store: Store, logical: string, now = Date.now()): RemoteBackgroundItem[] | null {
  if (!/^task:[1-9]\d*$/.test(logical)) return null;
  const id = Number(logical.slice(5)), task = store.agentTask(id);
  if (!task || (task.status !== 'running' && task.status !== 'idle')) return null;
  // Older stores may not have received any peer state yet.
  if (!store.prepare("SELECT 1 FROM pragma_table_info('computer_task_steps') WHERE name='background'").get()
    || !store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_away'").get()) return [];
  const row = store.prepare('SELECT s.peer,s.background FROM computer_task_steps s JOIN computer_away a ON a.task=s.task AND a.peer=s.peer AND a.epoch=s.epoch WHERE s.task=?')
    .get(id) as { peer: string; background: string | null } | undefined;
  if (!row || task.machine !== peerMachine(row.peer) || row.background === null) return [];
  // Also clamps a start stored in the future by an older build.
  try { return readTaskBackground(row.background, now).map(({ observedAt: _, ...item }) => item); } catch { return []; }
}
