import type { TaskSendGate } from './outbound.ts';
import { undoOffers, type UndoPlan, type UndoMode } from '../agent/task-undo.ts';
import { type Store } from '../store/index.ts';
import { taskReportId } from '../store/agent-tasks.ts';
import { releaseUndoneAttachments } from '../store/task-undo.ts';
import { enqueue, type Envelope } from './outbox.ts';
import { peerMachine, peerOf } from './machine.ts';
import type { PeerReply } from './routes.ts';

export type UndoInput = { request: string; revision: string; confirmed: boolean; mode: UndoMode };
export type UndoResult = { status: string; text?: string; error?: string; attachments?: unknown[]; files?: { id: string; name: string; size: number }[] };
export type UndoVisibility = { firstAt: number; lastAt: number; ref?: string; wholeTurn: boolean; ownerText?: string };
type Offers = ReturnType<typeof undoOffers> & { reason?: string };
export function undoTables(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS computer_undo_refs (task INTEGER NOT NULL, request TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY(task,request));
    CREATE TABLE IF NOT EXISTS computer_report_times (task INTEGER NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(task,source));
    CREATE TABLE IF NOT EXISTS computer_undo_applied (task INTEGER NOT NULL, firstAt INTEGER NOT NULL, lastAt INTEGER NOT NULL, PRIMARY KEY(task,firstAt,lastAt));
    CREATE TABLE IF NOT EXISTS computer_undo_cuts (task INTEGER NOT NULL, firstAt INTEGER NOT NULL, lastAt INTEGER NOT NULL);`);
}
export function applyUndoVisibility(store: Store, id: number, v: UndoVisibility, now: number): void {
  store.transaction(() => {
    if (!store.prepare('INSERT OR IGNORE INTO computer_undo_applied VALUES (?,?,?)').run(id, v.firstAt, v.lastAt).changes) return;
    store.prepare('INSERT INTO computer_undo_cuts VALUES (?,?,?)').run(id, v.firstAt, v.lastAt);
    // Remote timestamps select remote reports; local timestamps select the owner's messages and notices.
    const owner = v.ref ? store.agentRequest(v.ref) : store.taskTimelineRequests(id, -1).findLast(r => r.logical === `task:${id}` && (r.originalText ?? r.content) === v.ownerText);
    const ref = owner?.requestId;
    const first = v.wholeTurn && owner ? owner.createdAt : v.firstAt;
    store.prepare('INSERT INTO task_undo_cuts VALUES (?,?,?)').run(id, first, now);
    for (const r of store.taskTimelineRequests(id, -1, true)) {
      const remote = store.prepare('SELECT at FROM computer_report_times WHERE task=? AND source=?').get(id, r.requestId);
      if (remote ? Number(remote.at) >= v.firstAt && Number(remote.at) <= v.lastAt
        : r.requestId === ref ? v.wholeTurn : r.createdAt >= first && r.createdAt <= now)
        store.prepare('INSERT OR IGNORE INTO task_undo_hidden VALUES (?,?,?)').run(r.requestId, id, now);
    }
    store.setAgentTaskStatus(id, 'idle', now);
  });
}
export function remoteReportHidden(store: Store, task: number, source: string, at: number): boolean {
  store.prepare('INSERT OR IGNORE INTO computer_report_times VALUES (?,?,?)').run(task, taskReportId(source), at);
  return !!store.prepare('SELECT 1 FROM computer_undo_cuts WHERE task=? AND firstAt<=? AND lastAt>=?').get(task, at, at);
}
export class ComputerUndo {
  constructor(privateStore: Store, call: (peer: string, path: string, body: unknown, timeout: number) => Promise<PeerReply>,
    run: (id: number, input: UndoInput) => Promise<UndoResult>, now: () => number, canQueue?: TaskSendGate) {
    this.store = privateStore; this.call = call; this.run = run; this.now = now; this.canQueue = canQueue; undoTables(privateStore);
  }
  private store: Store;
  private readonly canQueue?: TaskSendGate;
  private call: (peer: string, path: string, body: unknown, timeout: number) => Promise<PeerReply>;
  private run: (id: number, input: UndoInput) => Promise<UndoResult>;
  private now: () => number;
  private offerCache = new Map<number, { state: string; at: number; offers: Offers }>();
  private checking = new Set<number>();
  private unavailable(id: number): string | undefined {
    const task = this.store.agentTask(id);
    if (!task) return 'task-missing';
    if (!['running', 'idle'].includes(task.status)) return 'task-inactive';
    if (this.store.taskTimelineRequests(id, -1).some(r => r.logical === `task:${id}` && ['queued', 'sending'].includes(r.status))) return 'running-queued';
    if (!this.away(id)) return 'remote-unreachable';
    return undefined;
  }
  cachedOffers(id: number, changed: () => void): Offers {
    const reason = this.unavailable(id);
    if (reason) { const no = { supported: false, tools: [], reason }; return { ...no, step: no, turn: no }; }
    const state = JSON.stringify(this.away(id)), cached = this.offerCache.get(id);
    if (!this.checking.has(id)) {
      this.checking.add(id);
      void this.offers(id).then(offers => {
        if (JSON.stringify(this.away(id)) !== state) return;
        this.offerCache.set(id, { state, at: this.now(), offers });
        if (!cached || cached.state !== state || this.now() - cached.at > 30_000 || JSON.stringify(cached.offers) !== JSON.stringify(offers)) changed();
      }).finally(() => { this.checking.delete(id); }).catch(() => { /* Notification must not reject in the background. */ });
    }
    if (cached && cached.state === state && this.now() - cached.at <= 30_000) return cached.offers;
    const no = { supported: false, tools: [], reason: 'undo-checking' };
    return { ...no, step: no, turn: no };
  }
  private away(id: number) {
    const task = this.store.agentTask(id);
    const row = this.store.prepare('SELECT peer,epoch FROM computer_away WHERE task=?').get(id) as { peer: string; epoch: number } | undefined;
    const pending = this.store.taskTimelineRequests(id, -1).some(r => r.logical === `task:${id}` && ['queued', 'sending'].includes(r.status));
    return task && row && ['running', 'idle'].includes(task.status) && !pending && task.machine === peerMachine(row.peer) ? row : undefined;
  }
  private async request(id: number, path: string, input: object, timeout: number) {
    const away = this.away(id);
    if (!away) throw new Error('undo-unavailable');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = await Promise.race([this.call(peerOf(this.store.agentTask(id)!.machine!), path, { task: id, epoch: away.epoch, ...input }, timeout),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('undo-timeout')), timeout); })]);
      if (JSON.stringify(this.away(id)) !== JSON.stringify(away)) throw new Error('undo-state');
      return reply;
    } finally { clearTimeout(timer); }
  }
  async offers(id: number): Promise<ReturnType<typeof undoOffers> & { reason?: string }> {
    try {
      const unavailable = this.unavailable(id);
      if (unavailable) { const no = { supported: false, tools: [], reason: unavailable }; return { ...no, step: no, turn: no }; }
      const reply = await this.request(id, '/api/computer/undo-offer', {}, 3000);
      if (reply.status !== 200) throw new Error('undo-unavailable');
      return reply.body as ReturnType<typeof undoOffers>;
    } catch (e) {
      const reason = e instanceof Error && ['undo-timeout', 'undo-unavailable'].includes(e.message) ? e.message : 'remote-unreachable';
      const no: UndoPlan & { reason: string } = { supported: false, tools: [], reason };
      return { ...no, step: no, turn: no };
    }
  }
  async execute(id: number, input: UndoInput): Promise<UndoResult> {
    try {
      const reply = await this.request(id, '/api/computer/undo', input, 15_000);
      const result = reply.body as UndoResult & { visibility?: UndoVisibility };
      if (reply.status !== 200 || result.error || !result.visibility) return { status: this.store.agentTask(id)?.status ?? 'missing', error: result.error ?? 'undo-state' };
      applyUndoVisibility(this.store, id, result.visibility, this.now());
      const owner = result.visibility.ref ? this.store.agentRequest(result.visibility.ref) : undefined;
      // The App uploaded the images here: the other computer's attachment ids mean nothing to it.
      const files = owner && result.visibility.wholeTurn ? this.store.transaction(() => releaseUndoneAttachments(this.store, owner.requestId, this.now())) : { attachments: [] };
      return { status: result.status, text: owner ? this.store.ownerRequestText(owner) : result.text, ...files };
    } catch { return { status: this.store.agentTask(id)?.status ?? 'missing', error: 'undo-unavailable' }; }
  }
  async handle(from: string, body: unknown, execute = false): Promise<PeerReply> {
    const b = body as { task: number; epoch: number } & UndoInput;
    if (!Number.isSafeInteger(b?.task) || !Number.isSafeInteger(b?.epoch) || b.epoch < 0 || execute &&
      (typeof b.request !== 'string' || typeof b.revision !== 'string' || typeof b.confirmed !== 'boolean' || !['step', 'turn'].includes(b.mode)))
      return { status: 400, body: { error: 'invalid' } };
    const host = this.store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=? AND epoch=?').get(from, b.task, b.epoch) as { task: number } | undefined;
    if (!host) return { status: 409, body: { error: 'undo-state' } };
    if (!execute) return { status: 200, body: undoOffers(this.store, host.task) };
    if (this.canQueue && !this.canQueue(from, { task: b.task, epoch: b.epoch, kind: 'undo' }))
      return { status: 409, body: { error: 'computer-old' } };
    const result = await this.run(host.task, b);
    if (result.error) return { status: 409, body: result };
    const cut = this.store.prepare('SELECT firstAt,lastAt FROM task_undo_cuts WHERE task=? ORDER BY rowid DESC LIMIT 1').get(host.task) as { firstAt: number; lastAt: number };
    const ref = this.store.prepare('SELECT ref FROM computer_undo_refs WHERE task=? AND request=?').get(host.task, b.request)?.ref as string | undefined
      ?? (b.request === `task:${host.task}:1` ? `task:${b.task}:1` : undefined);
    const wholeTurn = !!this.store.prepare('SELECT 1 FROM task_undo_hidden WHERE requestId=?').get(b.request);
    const visibility = { ...cut, ref, wholeTurn, ownerText: result.text };
    // Durable visibility follows the reports even when the synchronous response is lost.
    this.store.transaction(() => {
      if (!this.canQueue || this.canQueue(from, { task: b.task, epoch: b.epoch, kind: 'undo' }, 'hold')) enqueue(this.store.db, from, { task: b.task, epoch: b.epoch, kind: 'undo', visibility }, this.now());
      this.store.prepare('UPDATE computer_hosted SET sent=NULL WHERE task=?').run(host.task);
    });
    return { status: 200, body: { ...result, visibility } };
  }
}
export function applyUndoEnvelope(store: Store, e: Envelope, now: number): void {
  const v = e.visibility as UndoVisibility;
  if (v && Number.isFinite(v.firstAt) && Number.isFinite(v.lastAt) && typeof v.wholeTurn === 'boolean') applyUndoVisibility(store, e.task, v, now);
}
