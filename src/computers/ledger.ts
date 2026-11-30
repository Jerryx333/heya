import { LEDGER_ERRORS } from '../cli-text.ts';
// The owner's ledger is one, on the computer the task started on (docs/design/computers.md「账本只有一个」,
//): a task run here for another computer that starts a task, speaks to another task, or sets a
// schedule asks that computer to do it, the way its own tasks do there, and waits for the answer (the new
// task's number). One path for all of them; nothing of the kind is refused for being run elsewhere.
import { randomBytes } from 'node:crypto';
import type { Store } from '../store/index.ts';
import { taskLogical } from '../store/agent-tasks.ts';
import { peerMachine } from './machine.ts';
import type { PeerReply } from './routes.ts';

// What a hosted task's session asks of its ledger. Close, reopen, allow stay the main session's, as for a
// task anywhere.
export type LedgerOp =
  | { op: 'task.start'; payload: Record<string, unknown> }      // heya task start, as given (title, prompt, cwd, model …)
  | { op: 'triage.propose'; payload: Record<string, unknown> }
  | { op: 'task.send'; payload: Record<string, unknown> }       // heya task send <id>: the id is the origin's number
  | { op: 'schedule.list' }
  | { op: 'schedule.result'; payload: Record<string, unknown> }
  | { op: 'schedule.resume'; id: number }
  | { op: 'schedule.add'; payload: Record<string, unknown>; ownerWords: string | null } // approved here by the owner's card
  | { op: 'schedule.cancel'; id: number };

// Sent to the origin. `idem` is made once per call and kept until answered: a resend after a crash or a lost
// reply gets the first answer back, never a second task. `cause` is the origin's request id of the owner's
// words this turn answers (computer_heard): the origin checks it, the host's say-so is not enough.
export type LedgerCall = { idem: string; task: number; epoch: number; cause: string | null; call: LedgerOp };

export type LedgerAnswer = { ok: true; result: Record<string, unknown> } | { ok: false; error: string };

// At the origin: what the hook server does for one of its own tasks, done for the task `task` named by its
// number here. `cause` is checked before this is called.
export type LedgerRun = (task: number, cause: string | null, call: LedgerOp) => Promise<LedgerAnswer>;

export type LedgerDeskDeps = { store: Store; now: () => number; run: LedgerRun; log?: (line: string) => void };

// The owner's words a call may rest on: said to that task, at most this long ago (a call held while the
// origin was away is sent again later).
export const CAUSE_MS = 24 * 3_600_000;
// A call that could not be sent is tried again this often, and given up after CAUSE_MS.
export const RESEND_MS = 30_000;
const OPS = new Set(['triage.propose', 'task.start', 'task.send', 'schedule.list', 'schedule.add', 'schedule.cancel', 'schedule.result', 'schedule.resume']);
const NEEDS_OWNER = new Set(['task.start', 'schedule.add', 'schedule.resume']);
const CLAIMED = '"claimed"';

function tables(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS computer_ledger (peer TEXT NOT NULL, idem TEXT NOT NULL, at INTEGER NOT NULL, reply TEXT NOT NULL, PRIMARY KEY(peer, idem));
    CREATE TABLE IF NOT EXISTS computer_ledger_out (idem TEXT PRIMARY KEY, task INTEGER NOT NULL, origin TEXT NOT NULL, body TEXT NOT NULL,
      at INTEGER NOT NULL, tried INTEGER NOT NULL, answered INTEGER)`);
}

const validOp = (call: unknown): call is LedgerOp => {
  const c = call as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || !OPS.has(String(c.op))) return false;
  if (c.op === 'triage.propose' || c.op === 'task.start' || c.op === 'task.send' || c.op === 'schedule.result') return !!c.payload && typeof c.payload === 'object' && !Array.isArray(c.payload);
  if (c.op === 'schedule.add') return !!c.payload && typeof c.payload === 'object' && !Array.isArray(c.payload) && (typeof c.ownerWords === 'string' || c.ownerWords === null);
  if (c.op === 'schedule.cancel' || c.op === 'schedule.resume') return Number.isSafeInteger(c.id) && (c.id as number) > 0;
  return true;
};

// Where the task came from: POST /api/computer/ledger.
// Invariants: only the computer the task runs on now, at its epoch; each (peer, idem) is done once and its
// answer kept (computer_ledger); start/schedule.add need `cause` to be an owner request of that task.
export class LedgerDesk {
  private readonly deps: LedgerDeskDeps;
  // The same call arriving twice at once (a resend racing a slow first try) waits for the first.
  private readonly running = new Map<string, Promise<PeerReply>>();
  constructor(deps: LedgerDeskDeps) { this.deps = deps; tables(deps.store); }

  handle(from: string, body: unknown): Promise<PeerReply> {
    const b = body as Partial<LedgerCall> | null;
    if (!b || typeof b.idem !== 'string' || !/^[\w-]{8,64}$/.test(b.idem)) return Promise.resolve({ status: 400, body: { error: 'invalid' } });
    const key = `${from}\0${b.idem}`;
    const on = this.running.get(key);
    if (on) return on;
    const done = this.once(from, b).finally(() => this.running.delete(key));
    this.running.set(key, done);
    return done;
  }

  private async once(from: string, b: Partial<LedgerCall>): Promise<PeerReply> {
    const { store, now } = this.deps;
    const kept = store.prepare('SELECT at, reply FROM computer_ledger WHERE peer=? AND idem=?').get(from, b.idem!) as { at: number; reply: string } | undefined;
    // Claimed and never answered: this heya stopped while doing it. Done or not is not known; it is not done twice.
    if (kept?.reply === CLAIMED) return { status: 200, body: this.inDoubt(from, b.idem!, kept.at, b) };
    if (kept) return { status: 200, body: JSON.parse(kept.reply) };
    if (!Number.isSafeInteger(b.task) || !Number.isSafeInteger(b.epoch) || !validOp(b.call) || !(b.cause === null || typeof b.cause === 'string'))
      return { status: 400, body: { error: 'invalid' } };
    const task = store.agentTask(b.task!);
    const away = store.prepare('SELECT epoch FROM computer_away WHERE task=?').get(b.task!) as { epoch: number } | undefined;
    // Only the computer running the task now speaks for it, and only for its current stay there.
    if (!task || task.machine !== peerMachine(from) || !away || away.epoch !== b.epoch) return { status: 403, body: { error: 'task' } };
    let answer: LedgerAnswer;
    if (task.status !== 'running' && task.status !== 'idle') answer = { ok: false, error: 'closed' };
    else if ((NEEDS_OWNER.has(b.call!.op) || (b.call!.op === 'task.send' && b.cause !== null)) && !this.ownerSaid(task.id, b.cause ?? null)) answer = { ok: false, error: 'not-asked' };
    else {
      // Claimed first, in its own commit: a crash between the work and its answer leaves the claim, and a resend
      // finds it (inDoubt) instead of doing the work again (codex-sol review: a second task after a crash).
      store.prepare('INSERT INTO computer_ledger(peer,idem,at,reply) VALUES (?,?,?,?)').run(from, b.idem!, now(), CLAIMED);
      try { answer = await this.deps.run(task.id, b.cause ?? null, b.call!); }
      catch (error) {
        this.deps.log?.(`computers: ledger ${b.call!.op} of #${task.id} failed: ${(error as Error).message}`);
        answer = { ok: false, error: 'failed' };
      }
    }
    store.prepare('INSERT INTO computer_ledger(peer,idem,at,reply) VALUES (?,?,?,?) ON CONFLICT(peer,idem) DO UPDATE SET reply=excluded.reply').run(from, b.idem!, now(), JSON.stringify(answer));
    this.deps.log?.(JSON.stringify({ event: 'computer-ledger', from: from.slice(0, 8), task: task.id, op: b.call!.op, ok: answer.ok, ...(answer.ok ? {} : { error: answer.error }) }));
    return { status: 200, body: answer };
  }

  // The owner's latest words to this task, here, recently: what the host names must be them. Words the owner
  // has said something after no longer carry a call (a held call sent after that is refused, and the task told).
  private ownerSaid(task: number, cause: string | null): boolean {
    if (!cause) return false;
    const latest = this.deps.store.prepare(`SELECT requestId, createdAt FROM agent_requests WHERE logical=? AND (origin='owner' OR originalText IS NOT NULL)
      ORDER BY createdAt DESC, rowid DESC LIMIT 1`).get(taskLogical(task)) as { requestId: string; createdAt: number } | undefined;
    return !!latest && latest.requestId === cause && this.deps.now() - latest.createdAt <= CAUSE_MS;
  }

  // A call claimed and never answered. A task start is found by what it left (a task this one started since);
  // anything else is said to be in doubt, kept so, and never done again.
  private inDoubt(from: string, idem: string, at: number, b: Partial<LedgerCall>): LedgerAnswer {
    const { store, now } = this.deps;
    const child = b.call?.op === 'task.start' && Number.isSafeInteger(b.task)
      ? store.prepare('SELECT id FROM agent_tasks WHERE parent=? AND createdAt>=? ORDER BY id LIMIT 1').get(b.task!, at) as { id: number } | undefined : undefined;
    const answer: LedgerAnswer = child ? { ok: true, result: { id: child.id } } : { ok: false, error: 'in-doubt' };
    store.prepare('UPDATE computer_ledger SET reply=?, at=? WHERE peer=? AND idem=?').run(JSON.stringify(answer), now(), from, idem);
    return answer;
  }
}

type Hosted = { origin: string; originTask: number; epoch: number };
const hostedRow = (store: Store, task: number): Hosted | undefined => {
  try { return store.prepare('SELECT origin, originTask, epoch FROM computer_hosted WHERE task=?').get(task) as Hosted | undefined; } catch { return undefined; }
};

// The origin's request id of the owner's words this turn answers: the latest owner request in flight here,
// as the origin named it (computer_heard; the first words of a task the origin started, its request 1).
export function causeOf(store: Store, task: number): string | null {
  const asked = store.inFlightAgentRequests(taskLogical(task)).filter(request => request.origin === 'owner' || request.originalText != null);
  for (const request of asked.reverse()) {
    const heard = store.prepare('SELECT ref FROM computer_heard WHERE task=? AND request=?').get(task, request.requestId) as { ref: string } | undefined;
    if (heard) return heard.ref;
  }
  return null;
}

type Send = (origin: string, body: LedgerCall) => Promise<LedgerAnswer>;

// Check both immediate and retried answers. The compensating cancel has a stable idempotency key,
// so a lost cancel reply can be retried with the original add without creating another schedule.
async function sendChecked(send: Send, origin: string, body: LedgerCall): Promise<LedgerAnswer> {
  let answer: LedgerAnswer;
  try { answer = await send(origin, body); }
  catch (error) {
    if (!(error as { refused?: boolean }).refused || (body.call.op !== 'schedule.result' && body.call.op !== 'schedule.resume')) throw error;
    answer = { ok: false, error: (error as Error).message };
  }
  if (!answer.ok && (body.call.op === 'schedule.result' || body.call.op === 'schedule.resume')
    && ['invalid', 'http-400', 'old-origin'].includes(answer.error)) {
    return { ok: false, error: 'watch-old-origin' };
  }
  if (answer.ok && body.call.op === 'schedule.add' && body.call.payload.until !== undefined && answer.result.watch !== true) {
    const id = answer.result.id;
    if (!Number.isSafeInteger(id) || (id as number) < 1) return { ok: false, error: 'watch-old-origin-no-id' };
    let cancelled: LedgerAnswer;
    try { cancelled = await send(origin, { ...body, idem: `${body.idem}-cancel`, call: { op: 'schedule.cancel', id: id as number } }); }
    catch (error) {
      if (!(error as { refused?: boolean }).refused) throw Object.assign(
        new Error('watch-old-origin-cancel-pending'), { watchCancelPending: true });
      cancelled = { ok: false, error: (error as Error).message };
    }
    return { ok: false, error: cancelled.ok
      ? 'watch-old-origin-cancelled'
      : 'watch-old-origin-cancel-failed' };
  }
  return answer;
}

// Where the task runs: the hook server's ledger call for a session of a hosted task.
// The call is written (computer_ledger_out) before it is sent; unreachable leaves it there and answers
// { ok: false, error: 'pending' }: the tick sends it again and, once answered, tells the task what came of it.
export async function ledgerForTask(store: Store, task: number, call: LedgerOp, send: Send, now: () => number = Date.now): Promise<LedgerAnswer> {
  tables(store);
  const row = hostedRow(store, task);
  if (!row) return { ok: false, error: 'not-moved' };
  const body: LedgerCall = { idem: randomBytes(12).toString('hex'), task: row.originTask, epoch: row.epoch, cause: causeOf(store, task), call };
  // Asking only reads: nothing to keep for later.
  const keep = call.op !== 'schedule.list';
  if (keep) store.prepare('INSERT INTO computer_ledger_out(idem,task,origin,body,at,tried) VALUES (?,?,?,?,?,?)').run(body.idem, task, row.origin, JSON.stringify(body), now(), now());
  let answer: LedgerAnswer;
  try { answer = await sendChecked(send, row.origin, body); }
  catch (error) {
    if ((error as { refused?: boolean }).refused) { // An answer that it will not do it (an older heya, not its task): not tried again.
      if (keep) store.prepare('DELETE FROM computer_ledger_out WHERE idem=?').run(body.idem);
      return { ok: false, error: (error as Error).message };
    }
    if ((error as { watchCancelPending?: boolean }).watchCancelPending) return { ok: false, error: (error as Error).message };
    return keep ? { ok: false, error: 'pending' } : { ok: false, error: 'unreachable' };
  }
  if (keep) store.prepare('UPDATE computer_ledger_out SET answered=? WHERE idem=?').run(now(), body.idem);
  return answer;
}

const WHAT: Record<LedgerOp['op'], string> = { 'triage.propose': '提交 GitHub 提议', 'task.start': '开新任务', 'task.send': '给别的任务补话', 'schedule.list': '查定时', 'schedule.add': '排定时', 'schedule.cancel': '取消定时', 'schedule.result': '报定时结果', 'schedule.resume': '恢复定时' };

// The tick: calls still pending, sent again; an answer arriving late goes to the task as a note.
export async function resendLedger(store: Store, send: Send, now: () => number = Date.now): Promise<void> {
  tables(store);
  const rows = store.prepare('SELECT idem, task, origin, body, at, tried FROM computer_ledger_out WHERE answered IS NULL AND tried<=? ORDER BY at').all(now() - RESEND_MS) as
    { idem: string; task: number; origin: string; body: string; at: number; tried: number }[];
  for (const row of rows) {
    const body = JSON.parse(row.body) as LedgerCall;
    const what = WHAT[body.call.op];
    // Its task moved on or ended here: nothing to tell, nothing to do for it.
    const hosted = hostedRow(store, row.task);
    if (!hosted || hosted.epoch !== body.epoch) { store.prepare('DELETE FROM computer_ledger_out WHERE idem=?').run(row.idem); continue; }
    // The answer and the note to the task in one commit: a crash before the note leaves the call to send again,
    // and the origin answers it as before (idem), so the note is never lost and the work never done twice.
    const close = (note: string) => store.transaction(() => {
      store.prepare('UPDATE computer_ledger_out SET answered=? WHERE idem=?').run(now(), row.idem);
      store.sendAgentTask(row.task, note, now());
    });
    if (now() - row.at > CAUSE_MS) {
      close(body.call.op === 'schedule.add' && body.call.payload.until !== undefined
        ? `（系统说明）之前那次「${what}」一直连不上发起任务的电脑，已放弃补发。发起那台可能已经排上了这条定时，但没有停止条件。请在发起那台核对并取消，再在那台更新后重排。`
        : `（系统说明）之前那次「${what}」一直连不上发起任务的电脑，已放弃，没有办成。要的话请重新做一次。`);
      continue;
    }
    store.prepare('UPDATE computer_ledger_out SET tried=? WHERE idem=?').run(now(), row.idem);
    let answer: LedgerAnswer;
    try { answer = await sendChecked(send, row.origin, body); }
    catch (error) {
      if (!(error as { refused?: boolean }).refused) continue;
      answer = { ok: false, error: (error as Error).message };
    }
    const result = answer.ok ? answer.result : undefined;
    const id = result && Number.isSafeInteger(result.id) ? ` #${result.id as number}` : '';
    close(answer.ok ? `（系统说明）之前连不上、先存着的那次「${what}」现在办好了${id}。`
      : answer.error === 'in-doubt' ? `（系统说明）之前那次「${what}」发起任务的电脑办到一半重启过，不知道办成没有；它不会再办第二次。请核对后再决定要不要重做。`
      : `（系统说明）之前连不上、先存着的那次「${what}」后来送到了，但没有办成（${answer.error.startsWith('watch-old-origin') ? LEDGER_ERRORS[answer.error] ?? answer.error : answer.error}）。`);
  }
}
