// Main's backup taking over a turn that failed on Claude ( ④c2). The backups go in order
// (main-backup-seat.ts picks the first that can answer). Only a turn that had not acted yet (no tool that changes
// anything) is answered again on the backup at once. A turn that had acted is not done again: the main session
// still moves to the backup for what comes next, and the owner is asked whether the backup should carry on with
// it, told what it ran and what is not known. A backup billed by use is asked about first: the message waits
// (queued, main's queue held) until the owner says yes (the backup answers), no, or the question runs out.
import { createHash } from 'node:crypto';
import { redact } from '../security/redact.ts';
import type { AgentQuestion, AgentRequest, AgentSession, Store } from '../store/index.ts';
import { say } from '../l10n/index.ts';
import { callName } from './personal.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';
import type { FallbackSeat } from './ingest.ts';
import type { TurnCall } from './transcript.ts';

// Tools that change nothing: a turn that called only these had not acted. Everything else counts as acting,
// Bash included whatever it ran (heya's own commands too: they run through Bash), and so does a subagent.
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch',
  'TodoWrite', 'TodoRead', 'ToolSearch', 'BashOutput', 'AskUserQuestion']);
const LINE_MAX = 160, CALLS_SHOWN = 12;
const one = (value: unknown): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const clip = (text: string, max: number): string => Array.from(text).length > max ? `${Array.from(text).slice(0, max - 1).join('')}…` : text;
// One line per call: the tool and what it touched (the file, the command), masked and cut short.
export function callLine(name: string, input: unknown): string {
  const i = input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const what = one(i.command) || one(i.file_path) || one(i.notebook_path) || one(i.path) || one(i.url) || one(i.description);
  return clip(redact(what ? `${name}：${what}` : name), LINE_MAX);
}

export type TurnActs = { acted: boolean; calls: string[]; unsure: string[] };
// Whether a failed turn had acted, from its tool calls (undefined: the transcript has no such turn) and the
// times its message was continued after errors. Not knowing counts as acted: better asked than done twice.
export function turnActs(calls: TurnCall[] | undefined, continued: number): TurnActs {
  const acting = (calls ?? []).filter(call => !READ_ONLY_TOOLS.has(call.name));
  const unsure: string[] = [];
  if (!calls) unsure.push(say().takeoverUnsureTranscript);
  const last = acting.at(-1);
  if (last && !last.done) unsure.push(say().takeoverUnsureLast(callLine(last.name, last.input)));
  if (continued > 0) unsure.push(say().takeoverUnsureContinued(continued));
  const acted = !calls || continued > 0 || acting.length > 0;
  if (acted) unsure.push(say().takeoverUnsureRest);
  return { acted, calls: acting.map(call => callLine(call.name, call.input)), unsure };
}

// What waits for the owner's word: one at a time, the main session's.
type Takeover = { id: string; requestIds: string[]; seat: string; kind: 'claude' | 'codex'; model: string | null; effort: string | null;
  label: string; fault: 'auth' | 'quota'; acted: boolean; metered: boolean; calls: string[]; unsure: string[];
  destination: string; preview: string; since: number; at: number; question?: string };
const KEY = 'main-takeover', METERED_OK = 'main-metered-ok', METERED_NO = 'main-metered-no';
// How long the question waits; unanswered, it is a no.
export const TAKEOVER_TTL_MS = 24 * 3_600_000;
function read(store: Store): Takeover | undefined {
  try { const value = store.readMetadata(KEY) as Takeover | undefined; return value && typeof value.id === 'string' ? value : undefined; }
  catch { return undefined; }
}
// While a backup billed by use waits for a yes, main sends nothing (its queue waits with the message).
export const takeoverHolds = (store: Store): boolean => read(store)?.metered === true;

// The owner's yes or no to a backup billed by use, for this outage only (the alert's `since`): kept apart from
// a task's yes (models/task-local.ts), it never reaches a task.
function said(store: Store, key: string, seat?: string): boolean {
  let value: { seat?: unknown; since?: unknown } | undefined;
  try { value = store.readMetadata(key) as typeof value; } catch { return false; }
  const since = store.claudeAlert()?.since;
  return !!value && since !== undefined && value.since === since && (seat === undefined || value.seat === seat);
}
export const meteredConsented = (store: Store, seat: string): boolean => said(store, METERED_OK, seat);
export const meteredRefused = (store: Store): boolean => said(store, METERED_NO);

// The session goes to the fallback seat before its next turn, and remembers what it goes back to. Raw
// statements: ingest holds its own transaction. The main session rotates without a handoff (its Claude
// cannot write one); a task's starts anew on the fallback seat and is told what the task is (router.ts).
export function moveToFallback(store: Store, session: AgentSession, fallback: FallbackSeat, fault: string, now: number): void {
  if (isTaskLogical(session.logical)) {
    const task = store.agentTask(taskIdOf(session.logical));
    if (!task) return;
    // `to`: the backup it went to, so going back finds it whatever the backups list says by then ( ④c1).
    store.setAgentFallback(session.logical, { seat: task.seat, kind: task.kind, model: task.model, effort: task.effort, fault, label: fallback.label, to: fallback.seat }, now);
    store.setAgentTaskOptions(task.id, { seat: fallback.seat, kind: fallback.kind, model: fallback.model, effort: fallback.effort });
    store.db.prepare("UPDATE agent_sessions SET pendingAction='new' WHERE id=?").run(session.id);
  } else {
    store.setAgentFallback(session.logical, { seat: session.seat, fault, label: fallback.label, to: fallback.seat }, now);
    store.db.prepare("UPDATE agent_sessions SET pendingSeat=?,pendingAction='fallback' WHERE id=?").run(fallback.seat, session.id);
  }
}

// Inside ingest's transaction, for the main session's failed turn with a backup that can answer. Returns the
// result to log, or undefined when the turn is to be told as any failed one (it acted while another takeover
// already waits for the owner). `source`: the failure's key, tombstoned so a replay finds it done.
export function takeOver(store: Store, session: AgentSession, batch: readonly AgentRequest[], fallback: FallbackSeat,
  fault: 'auth' | 'quota', source: string, acts: TurnActs, destination: string, now: number): string | undefined {
  const ids = batch.map(request => request.requestId), waiting = read(store);
  if (waiting && acts.acted) return undefined;
  for (const id of ids) store.prepare('DELETE FROM agent_continue_members WHERE requestId=?').run(id);
  store.prepare('INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
  // Not acted: answered again, on the backup now, or once the owner has said yes to one billed by use.
  if (!acts.acted) {
    if (!waiting && !fallback.metered) moveToFallback(store, session, fallback, fault, now);
    store.requeueAgentRequests(ids, now);
    if (waiting || !fallback.metered) return waiting ? 'takeover-waits' : 'fallback';
  } else {
    const update = store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason='execution',uncertainSource=?,updatedAt=? WHERE requestId=? AND status IN ('sending','sent')");
    for (const id of ids) update.run(source, now, id);
    if (!fallback.metered) moveToFallback(store, session, fallback, fault, now);
  }
  const preview = clip(redact(one(batch[0]?.content ?? '')), 40);
  store.metadata(KEY, { id: source, requestIds: ids, seat: fallback.seat, kind: fallback.kind, model: fallback.model, effort: fallback.effort,
    label: fallback.label, fault, acted: acts.acted, metered: fallback.metered, calls: acts.calls, unsure: acts.unsure, destination, preview,
    since: store.claudeAlert()?.since ?? now, at: now } satisfies Takeover);
  return fallback.metered ? 'takeover-ask-metered' : 'takeover-ask';
}

// The question the owner gets: what failed, on which message, what it ran and what is not known, and the choice.
export function takeoverQuestion(t: Pick<Takeover, 'fault' | 'preview' | 'acted' | 'metered' | 'calls' | 'unsure' | 'label'>): { question: string; options: string[] } {
  const s = say(), what = t.fault === 'auth' ? s.noticeClaudeSignedOut : s.noticeClaudeQuotaUsed;
  const parts = [s.takeoverMessage(what, t.preview)];
  if (t.acted) {
    if (t.calls.length) parts.push(s.takeoverActed(t.calls.slice(0, CALLS_SHOWN), Math.max(0, t.calls.length - CALLS_SHOWN)));
    if (t.unsure.length) parts.push(s.takeoverUnsure(t.unsure));
  } else parts.push(s.takeoverNotStarted);
  parts.push(!t.metered ? s.takeoverAskResume(t.label) : t.acted ? s.takeoverAskMeteredResume(t.label) : s.takeoverAskMetered(t.label));
  const options = !t.metered ? [s.takeoverResume, s.takeoverSkip] : t.acted ? [s.takeoverSwitchResume, s.takeoverSwitchOnly, s.takeoverStay] : [s.takeoverSwitch, s.takeoverStay];
  return { question: parts.join('\n'), options };
}

// What an answer says: switch to the backup billed by use, and carry on with the turn that had acted.
// Words typed instead of a button are read carefully: nothing clear is a no.
const NO_SWITCH = /不换|别换|不要换|不用换|don'?t switch|no switch/i, NO_RESUME = /(不用|不要|别|不)再?接着|no need|not this/i;
const NO = /不|别|算了|\bno\b|don'?t|\bnot\b/i, YES = /接着|继续|换|好|行|可以|同意|是|要|yes|ok|sure|carry|continue|switch|go/i;
export function takeoverChoice(t: Pick<Takeover, 'acted' | 'metered'>, answer: AgentQuestion['answers'][number] | undefined): { change: boolean; resume: boolean } {
  const picked = answer?.selected[0], text = one(answer?.text);
  if (picked !== undefined) return !t.metered ? { change: false, resume: picked === 0 } : { change: picked < (t.acted ? 2 : 1), resume: t.acted && picked === 0 };
  const yes = YES.test(text) && !NO.test(text);
  if (!t.metered) return { change: false, resume: yes };
  if (NO_SWITCH.test(text)) return { change: false, resume: false };
  if (t.acted && NO_RESUME.test(text) && /换|switch/i.test(text)) return { change: true, resume: false };
  return { change: yes, resume: yes && t.acted };
}

// The words a resumed message goes back in with: it is not new, part of it may be done.
const resumeNote = (t: Takeover): string => [`[Heya 接着做] 上一个主 Agent 做这条时出事了（${t.fault === 'auth' ? 'Claude 登录失效' : 'Claude 额度用完'}），${callName()}让你接着做。`,
  ...t.calls.length ? ['它已经调用过这些会改东西的工具：', ...t.calls.map(line => `- ${line}`)] : [],
  ...t.unsure.length ? ['不确定：', ...t.unsure.map(item => `- ${item}`)] : [],
  `先核实已经做到哪一步（看文件、git status、进程），做完的别再做一遍，再接着做。下面是${callName()}的原话。`, ''].join('\n');

// A typed answer to a card about a turn that acted may say whether to carry on with it even when it says no to
// the backup billed by use ("不换，这条接着做"): kept for the free backup that answers instead. Buttons say nothing of it.
function resumeSaid(answer: AgentQuestion['answers'][number] | undefined): boolean | undefined {
  const text = one(answer?.text);
  if (!text || answer?.selected.length) return undefined;
  if (NO_RESUME.test(text)) return false;
  return /接着|继续|carry on|continue/i.test(text) ? true : undefined;
}

type Deps = { store: Store; now(): number; log(line: string): void };
// On each router pass, outside any transaction: the question goes up, and its answer (or its running out)
// is carried out. `fallback`: main's next backup as ingest picks it (main-backup-seat.ts); after a no to one
// billed by use it skips all of those (: the no means "spend nothing this time", not "keep Claude").
export function settleTakeover(deps: Deps, fallback?: (session: AgentSession) => FallbackSeat | undefined): void {
  const { store } = deps, now = deps.now(), t = read(store);
  if (!store.claudeAlert()) store.prepare('DELETE FROM metadata WHERE key IN (?,?)').run(METERED_OK, METERED_NO);
  if (!t) return;
  const log = (result: string) => deps.log(JSON.stringify({ event: 'claude', logical: 'main', result }));
  const tell = (key: string, content: string) => store.enqueueNotice(`agent-notice:takeover-${key}:${hash(t.id)}`,
    { to: t.destination, content, replyTo: `agent-notice:takeover-${key}:${hash(t.id)}`, chunk: 0, chunks: 1 }, now);
  const callId = `takeover:${hash(t.id)}`;
  let question = t.question ? store.agentQuestion(t.question) : undefined;
  // Claude back before the owner chose: nothing to switch to, and a card about a backup carrying on is out of date.
  // A turn that had acted stays uncertain, never done again by itself: the owner says whether to redo it.
  if (!store.claudeAlert() && (t.metered || question?.status !== 'answered')) {
    store.transaction(() => {
      if (question?.status === 'pending') store.endQuestion(question, 'ended', 'system', now);
      if (t.acted) tell('back', say().takeoverBack);
      store.prepare('DELETE FROM metadata WHERE key=?').run(KEY);
    });
    log('takeover:claude-back');
    return;
  }
  if (!question) {
    const found = store.prepare('SELECT id FROM agent_questions WHERE callId=?').get(callId);
    const { question: text, options } = takeoverQuestion(t);
    question = found ? store.agentQuestion(String(found.id))! : store.createAgentQuestion({ callId, logical: 'main-takeover', destination: t.destination, kind: 'ask',
      questions: [{ question: text, header: say().takeoverHeader, multiSelect: false, options: options.map(label => ({ label })) }] }, TAKEOVER_TTL_MS, now);
    store.metadata(KEY, { ...t, question: question.id });
    log('takeover:asked');
    return;
  }
  if (question.status === 'pending' && question.expiresAt > now) return;
  const choice = question.status === 'answered' ? takeoverChoice(t, question.answers[0]) : { change: false, resume: false };
  const resume = (note: Takeover) => {
    const update = store.prepare(`UPDATE agent_requests SET status='queued',batchId=NULL,sessionRow=NULL,promptId=NULL,uncertainReason=NULL,
      uncertainSource=NULL,content=?||content,updatedAt=? WHERE requestId=? AND status='uncertain' AND archivedAt IS NULL`);
    for (const id of t.requestIds) update.run(resumeNote(note), now, id);
  };
  let result = `takeover:${choice.change ? 'switch' : 'stay'}${choice.resume ? ':resume' : ''}`;
  store.transaction(() => {
    if (question.status === 'pending') store.endQuestion(question, 'expired', 'timeout', now);
    store.prepare('DELETE FROM metadata WHERE key=?').run(KEY);
    if (t.metered && choice.change) {
      store.metadata(METERED_OK, { seat: t.seat, since: t.since });
      const session = store.currentAgentSession('main');
      if (session) moveToFallback(store, session, t, t.fault, now);
    } else if (t.metered) {
      // A no, or no answer: nothing billed by use this outage, but the next free private backup still takes over.
      store.metadata(METERED_NO, { seat: t.seat, since: t.since });
      const session = store.currentAgentSession('main'), next = session && fallback?.(session);
      if (session && next && !next.metered) {
        moveToFallback(store, session, next, t.fault, now);
        tell('stay', say().takeoverSwitchedFree(t.label, next.label, !t.acted));
        result = `takeover:next:${next.seat}`;
        // Not acted: the message waits queued and the free backup answers it. Acted: the owner's word on carrying on
        // from this same card stands; with none, the owner is asked about the free backup, once.
        if (t.acted) {
          const said = question.status === 'answered' ? resumeSaid(question.answers[0]) : undefined;
          if (said === true) { resume({ ...t, label: next.label }); result += ':resume'; }
          else if (said === undefined) {
            const rest: Takeover = { ...t }; delete rest.question;
            store.metadata(KEY, { ...rest, id: `${t.id}:next`, seat: next.seat, kind: next.kind, model: next.model, effort: next.effort,
              label: next.label, metered: false, at: now } satisfies Takeover);
          }
        }
      } else {
        // The message that waited is not answered: nothing is going to answer it now.
        const update = store.prepare("UPDATE agent_requests SET status='uncertain',uncertainReason='execution',uncertainSource=?,updatedAt=? WHERE requestId=? AND status='queued'");
        if (!t.acted) for (const id of t.requestIds) update.run(t.id, now, id);
        tell('stay', say().takeoverNotSwitched(t.label, !t.acted));
      }
    }
    if (t.acted && choice.resume && (!t.metered || choice.change)) resume(t);
  });
  log(result);
}
const hash = (id: string): string => createHash('sha256').update(id).digest('hex').slice(0, 16);
