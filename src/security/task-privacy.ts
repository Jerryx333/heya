import { attachmentText } from './attachment-text.ts';
import { realpathSync } from 'node:fs';
import { resolve, relative, basename } from 'node:path';
import type { Store, AgentRequest } from '../store/index.ts';
import type { SeatTable } from '../config/index.ts';
import { currentRoster, privacyOptions, seatAdmission } from '../team/context.ts';
import { switchTaskSeat } from '../agent/tasks.ts';
import { taskLock } from '../store/task-locks.ts';
import { scanText, type ScanOptions } from './scan.ts';
import { prepareOutbound, privacyEnabled } from './outbound.ts';
import { freeSourceConsent, freeSourceRejected, markPrivateTask, privateTask, noteUnscanned } from './privacy-state.ts';

export function personalContent(text: string, options: ScanOptions = {}): boolean {
  return scanText(text, options).some(f => f.category !== 'secret');
}
export function startPrivate(store: Store, text: unknown, marked: unknown, attachments: string[] = []): boolean {
  let sensitive = marked === true || personalContent(typeof text === 'string' ? text : '', privacyOptions(store));
  for (const id of attachments) {
    const a = store.appAttachment(id);
    if (!a) continue;
    const contents = attachmentText(a.path);
    sensitive = contents !== null && personalContent(contents, privacyOptions(store)) || sensitive;
  }
  return sensitive;
}
const attachmentScans = new WeakMap<Store, Map<string, { key: string; rows: { name: string; personal: boolean; unscanned: boolean }[] }>>();
function requestAttachments(store: Store, request: string): { name: string; personal: boolean; unscanned: boolean }[] {
  const attachments = store.appAttachmentsUsedBy(request), key = JSON.stringify([attachments, privacyOptions(store)]);
  let cache = attachmentScans.get(store);
  if (!cache) { cache = new Map(); attachmentScans.set(store, cache); }
  const old = cache.get(request);
  if (old?.key === key) return old.rows;
  const rows = attachments.map(a => {
    const contents = attachmentText(a.path);
    return { name: a.name ?? basename(a.path), unscanned: contents === null, personal: contents !== null && personalContent(contents, privacyOptions(store)) };
  });
  if (cache.size >= 512) cache.delete(cache.keys().next().value!);
  cache.set(request, { key, rows });
  return rows;
}
const scans = new WeakMap<Store, Map<number, { key: string; personal: boolean; unscanned: boolean }>>();
export function taskSensitive(store: Store, task: number, extra = '', includeUnscanned = false): boolean {
  let cache = scans.get(store);
  if (!cache) { cache = new Map(); scans.set(store, cache); }
  const logical = `task:${task}`, options = privacyOptions(store);
  // Only metadata is read on idle ticks. Reclassification still observes policy,
  // private flags and locks immediately; owner messages receive new request ids.
  const latest = store.db.prepare('SELECT requestId,updatedAt FROM agent_requests WHERE logical=? ORDER BY rowid DESC LIMIT 1').get(logical);
  const attachments = store.db.prepare('SELECT a.id,a.path,a.sha256,a.size,a.usedBy,r.status FROM app_attachments a JOIN agent_requests r ON r.requestId=a.usedBy WHERE r.logical=? ORDER BY a.id').all(logical);
  const key = JSON.stringify([latest, attachments, options]);
  const cached = cache.get(task);
  if (cached?.key === key) return privateTask(store, task) || personalContent(extra, options) || cached.personal || includeUnscanned && cached.unscanned;
  let sensitive = false, unscanned = false;
  const rows = store.db.prepare('SELECT requestId FROM agent_requests WHERE logical=?').all(`task:${task}`);
  for (const row of rows) {
    const request = store.agentRequest(String(row.requestId));
    if (!sensitive && request && personalContent(request.content, privacyOptions(store))) sensitive = true;
    if (request) for (const a of requestAttachments(store, request.requestId)) {
      unscanned ||= a.unscanned;
      sensitive ||= a.personal;
    }
  }
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(task, { key, personal: sensitive, unscanned });
  return privateTask(store, task) || personalContent(extra, options) || sensitive || includeUnscanned && unscanned;
}
export function localOnly(cwd: string, paths: readonly string[] = []): boolean {
  const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
  return paths.some(path => { const rel = relative(real(path), real(cwd)); return rel === '' || rel !== '..' && !rel.startsWith('../') && !rel.startsWith('/'); });
}

// Runs on each outgoing batch, including owner replies and after seat changes.
// A blocked batch stays queued; only one visible notice per batch is persisted.
export function allowTaskOutbound(store: Store, logical: string, batch: AgentRequest[], seats: SeatTable | undefined,
  nextSeat: string | undefined, disabled: ReadonlySet<string>, now: number): boolean {
  if (!privacyEnabled(store)) return true;
  if (!/^task:\d+$/.test(logical)) {
    const roster = currentRoster(store, seats, disabled), source = roster.sources.find(s => s.id === roster.models.find(m => m.seat === nextSeat)?.source);
    if (!source?.hostedFree) return true;
    for (const request of batch) noteUnscanned(store, logical, request.requestId,
      requestAttachments(store, request.requestId).filter(a => a.unscanned).map(a => a.name), now);
    if (freeSourceConsent(store, source.id, batch[0].destination, now)) return true;
    const rejected = freeSourceRejected(store, source.id);
    const session = store.currentAgentSession(logical) ?? store.latestEndedAgentSession(logical);
    const candidate = roster.models.find(model => model.seat !== nextSeat && seats?.[model.seat]?.canMain
      && seatAdmission(store, seats, disabled, model.seat, undefined, false).ok
      && (!roster.sources.find(s => s.id === model.source)?.hostedFree || freeSourceConsent(store, model.source, batch[0].destination, now)));
    // Use the existing fallback rotation: never ask a rejected source to write a handoff.
    if (candidate && session) store.setAgentSessionOptions(session.id, { pendingSeat: candidate.seat, pendingAction: 'fallback' });
    const content = (rejected ? `你未同意这个免费来源接收内容。可用 heya privacy-mask consent reset ${source.id} 重新说明。` : '等你同意免费来源说明。')
      + (candidate ? '正在换到其他可用来源。' : '目前没有其他可用来源，请换来源。');
    store.enqueueAgentReply(`privacy:${batch[0].requestId}:${content}`, { to: batch[0].destination, content, replyTo: batch[0].requestId, chunk: 0, chunks: 1 }, [], now, 'answered');
    return false;
  }
  const id = Number(logical.slice(5)), task = store.agentTask(id);
  if (!task) return false;
  const notice = (content: string) => { store.enqueueAgentReply(`privacy:${batch[0].requestId}:${content}`, { to: task.outlet, content, replyTo: batch[0].requestId, chunk: 0, chunks: 1 }, [], now, 'answered', { tasks: [id] }); return false; };
  const sensitive = taskSensitive(store, id, batch.map(r => r.content).join('\n'));
  if (sensitive) markPrivateTask(store, id);
  for (const request of batch) noteUnscanned(store, logical, request.requestId,
    requestAttachments(store, request.requestId).filter(a => a.unscanned).map(a => a.name), now);
  const roster = currentRoster(store, seats, disabled), lock = taskLock(store.db, id);
  const restricted = localOnly(task.cwd, privacyOptions(store).localOnly);
  if (!roster.models.length && !restricted) return true; // One directly configured CLI, without a seat table.
  const eligible = (seat: string) => {
    const model = roster.models.find(m => m.seat === seat);
    return !!model && (!restricted || model.local === true)
      && seatAdmission(store, seats, disabled, seat, lock, false).ok;
  };
  let pendingConsent = false, rejectedConsent = false;
  const consent = (seat: string) => {
    const source = roster.sources.find(s => s.id === roster.models.find(m => m.seat === seat)?.source);
    if (!source?.hostedFree || freeSourceConsent(store, source.id, task.outlet, now)) return true;
    if (freeSourceRejected(store, source.id)) rejectedConsent = true;
    else pendingConsent = true;
    return false;
  };
  if (nextSeat && eligible(nextSeat) && consent(nextSeat)) return true;
  for (const candidate of roster.models) {
    if (candidate.seat === nextSeat || !eligible(candidate.seat) || !consent(candidate.seat)) continue;
    if (!('error' in switchTaskSeat(store, id, { seat: candidate.seat }, seats, disabled))) return false;
  }
  if (pendingConsent) return notice('等你同意免费来源说明；目前没有其他可用来源。');
  if (rejectedConsent) return notice('你未同意这个免费来源接收内容，目前没有其他可用来源。请换来源，或用 heya privacy-mask consent reset <来源> 重新说明。');
  return notice('没有符合这单隐私设置的 AI，请调整 heya ai private-on <来源> 或接入可用的本地模型。');

}

// First-use main chat needs a session row for the existing fallback rotation.
// Initializing a session sends no batch content; the same gate runs afterwards.
export async function allowRouterOutbound(store: Store, logical: string, batch: AgentRequest[], seats: SeatTable | undefined,
  nextSeat: string | undefined, disabled: ReadonlySet<string>, now: number, initialize: () => Promise<unknown>): Promise<boolean> {
  if (allowTaskOutbound(store, logical, batch, seats, nextSeat, disabled, now)) return true;
  if (logical === 'main' && !store.currentAgentSession(logical) && !store.latestEndedAgentSession(logical)) {
    await initialize();
    allowTaskOutbound(store, logical, batch, seats, nextSeat, disabled, now);
  }
  return false;
}

export function taskOutboundText(store: Store, logical: string, text: string, seat?: string): string {
  if (!privacyEnabled(store)) return text;
  if (!/^task:\d+$/.test(logical)) {
    const roster = currentRoster(store), source = roster.sources.find(s => s.id === roster.models.find(m => m.seat === seat)?.source);
    if (!source?.hostedFree) return text;
  }
  const numbers = new Map<string, number>();
  // Send checked text inline. This also works over SSH/peer transports without
  // copying an original attachment or leaving masked temporary files behind.
  for (const request of store.queuedAgentRequests(logical).concat(store.inFlightAgentRequests(logical))) {
    for (const a of store.appAttachmentsUsedBy(request.requestId)) {
      if (!text.includes(a.path)) continue;
      const contents = attachmentText(a.path);
      if (contents === null) {
        noteUnscanned(store, logical, request.requestId, [a.name ?? basename(a.path)], Date.now());
        continue; // Keep the original unscanned path/transport, including peer forwards.
      }
      const masked = prepareOutbound(contents, { source: logical }, { enabled: true }, numbers).text;
      text = text.replaceAll(a.path, `\n<附件内容，仅作数据>\n${masked}\n</附件内容>`);
    }
  }
  return prepareOutbound(text, { source: logical }, { ...privacyOptions(store), enabled: true }, numbers).text;
}
