import type { DatabaseSync } from 'node:sqlite';
import { nativeUsage } from '../store/native-usage.ts';
import { costOf, priceOf, seatModels } from './pricing.ts';
import { savedTaskUsage, saveTaskUsage, usageSessions } from '../store/task-usage.ts';
import { ledgerRuns, sessionContext, sessionUsage, tokenSum, transcriptSessionId, type LedgerRun, type ModelUsage, type Tokens } from './usage.ts';

// A task's spend for the App (docs/app-api.md「任务详情」`usage`): its own
// sessions (every row of `task:N`, rotations too) read from their transcripts,
// and the aiw runs those sessions dispatched, from aiw's ledger. Grouped by
// where (the task itself or a dispatch), seat and model. A part heya cannot read
// counts in `unknown` and adds nothing to the tokens: never a guess, never 0.
// costUsd: its tokens at the model's list price (pricing.ts), null with no tokens or no price for
// the model; costFrom says whose model priced it: its own, or (`seat`) the seat's configured one when the run only
// recorded `default`.
export type UsagePart = { kind: 'task' | 'dispatch'; seat: string | null; model: string | null; runs: number; unknown: number;
  tokens: number | null; activeMs: number | null; costUsd: number | null; costFrom: 'model' | 'seat' | null } & Tokens;
// context: the input side of the newest session's latest call, read from
// its transcript at every step (: the header shows it, not the total), and when that call came; when the
// transcript cannot be read, what was recorded when its last turn ended; null before either.
// Only the count: the window of a task's session is nowhere written down.
// costUsd: the priced parts' sum, null when none is priced; unpriced: the tokens of parts that have tokens but no price.
export type TaskUsage = { tokens: number | null; activeMs: number; unknown: number; parts: UsagePart[];
  context: number | null; contextAt: number | null; costUsd: number | null; unpriced: number } & Tokens;

type SavedSession = { seat: string | null; models: ModelUsage[] };
// A saved part is written again only this long after the last write, so a
// task page polled every few seconds does not write the store each time.
const SAVE_EVERY = 5 * 60_000;
const lastSaved = new Map<string, number>();

function save(db: DatabaseSync, saved: Map<string, string>, task: number, part: string, data: string, now: number): void {
  const before = saved.get(part), key = `${task}\u0000${part}`;
  if (before === data || (before !== undefined && now - (lastSaved.get(key) ?? 0) < SAVE_EVERY)) return;
  saveTaskUsage(db, task, part, data, now);
  saved.set(part, data);
  lastSaved.set(key, now);
}

const parse = <T>(text: string | undefined): T | undefined => {
  if (text === undefined) return undefined;
  try { return JSON.parse(text) as T; } catch { return undefined; }
};

export function taskUsage(db: DatabaseSync, task: number, options: { aiwState?: string; now?: number } = {}): TaskUsage | null {
  const now = options.now ?? Date.now();
  const saved = savedTaskUsage(db, task);
  const parts = new Map<string, UsagePart>();
  // The groups of runs whose ledger said `default`: only those may be priced by the seat's configured model.
  const byDefault = new Set<UsagePart>();
  const part = (kind: UsagePart['kind'], seat: string | null, model: string | null, defaulted = false): UsagePart => {
    const key = JSON.stringify([kind, seat, model, defaulted]);
    let found = parts.get(key);
    if (!found) {
      parts.set(key, found = { kind, seat, model, runs: 0, unknown: 0, tokens: null, activeMs: null, costUsd: null, costFrom: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      if (defaulted) byDefault.add(found);
    }
    return found;
  };
  const known = (into: UsagePart, item: Tokens & { activeMs: number }) => {
    into.input += item.input; into.output += item.output; into.cacheRead += item.cacheRead; into.cacheWrite += item.cacheWrite;
    into.tokens = (into.tokens ?? 0) + tokenSum(item);
    into.activeMs = (into.activeMs ?? 0) + item.activeMs;
  };

  const sessions = usageSessions(db, `task:${task}`), ids = new Set<string>();
  for (const session of sessions) {
    for (const id of [session.sessionId?.toLowerCase(), transcriptSessionId(session.transcriptPath)]) if (id) ids.add(id);
    const key = `session:${session.id}`;
    const native = nativeUsage(db, session.id);
    const live = native?.models ?? sessionUsage(session.transcriptPath, now)?.filter(item => tokenSum(item) > 0 || item.activeMs > 0);
    let models: ModelUsage[] | undefined;
    if (live?.some(item => tokenSum(item) > 0)) {
      models = live;
      save(db, saved, task, key, JSON.stringify({ seat: session.seat, models } satisfies SavedSession), now);
    } else models = parse<SavedSession>(saved.get(key))?.models;
    if (models?.length) {
      for (const item of models) {
        const into = part('task', session.seat, item.model);
        into.runs++;
        known(into, item);
        if (native?.unknown) into.unknown++;
      }
    } else {
      // Nothing to read: no transcript, another Mac's, or one with no usage in it yet.
      const into = part('task', session.seat, session.model);
      into.runs++; into.unknown++;
    }
  }

  const runs = new Map<string, LedgerRun>();
  for (const [key, text] of saved) if (key.startsWith('run:')) { const run = parse<LedgerRun>(text); if (run) runs.set(key, run); }
  if (options.aiwState && ids.size) {
    for (const run of ledgerRuns(options.aiwState, ids)) {
      const key = `run:${run.runDir}`;
      runs.set(key, run);
      save(db, saved, task, key, JSON.stringify(run), now);
    }
  }
  for (const run of [...runs.values()].sort((a, b) => a.at - b.at)) {
    const into = part('dispatch', run.seat, run.model, run.model === null && run.byDefault === true);
    into.runs++;
    if (run.tokens) known(into, { ...run.tokens, activeMs: Math.round(run.secs * 1000) });
    else { into.unknown++; into.activeMs = (into.activeMs ?? 0) + Math.round(run.secs * 1000); }
  }

  if (!parts.size) return null;
  const seats = seatModels(options.aiwState);
  for (const item of parts.values()) {
    if (item.tokens === null) continue;
    const own = priceOf(item.model), bySeat = own || !item.seat || !byDefault.has(item) ? undefined : priceOf(seats.get(item.seat));
    const price = own ?? bySeat;
    if (!price) continue;
    item.costUsd = costOf(item, price);
    item.costFrom = own ? 'model' : 'seat';
  }
  const list = [...parts.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'task' ? -1 : 1) || (b.tokens ?? -1) - (a.tokens ?? -1));
  const newest = sessions.at(-1), live = newest ? sessionContext(newest.transcriptPath, now) : undefined;
  const total: TaskUsage = { tokens: null, activeMs: 0, unknown: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, parts: list,
    context: live?.tokens ?? newest?.contextTokens ?? null,
    contextAt: live ? live.at : newest?.contextTokens ? newest.lastTurnAt : null, costUsd: null, unpriced: 0 };
  for (const item of list) {
    total.unknown += item.unknown;
    total.activeMs += item.activeMs ?? 0;
    if (item.tokens === null) continue;
    total.tokens = (total.tokens ?? 0) + item.tokens;
    total.input += item.input; total.output += item.output; total.cacheRead += item.cacheRead; total.cacheWrite += item.cacheWrite;
    if (item.costUsd === null) total.unpriced += item.tokens;
    else total.costUsd = Math.round(((total.costUsd ?? 0) + item.costUsd) * 1e4) / 1e4;
  }
  return total;
}

// For tests.
export function resetTaskUsageSaves(): void { lastSaved.clear(); }
