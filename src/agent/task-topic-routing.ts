import type { Store } from '../store/index.ts';
import { TOPIC_BUDGET_MS, pendingTopics, readTopicGate, releaseHeldAttachments, settleTopicOriginal, topicMaterial, topicMessage,
  type TopicAttempt, type TopicOptions, type TopicResolution, type OwnerTaskMessage } from '../store/task-topic-routes.ts';
import { classifyTaskTopic, classifierSource, type Classifier, type TopicVerdict } from '../team/classify.ts';
import { prepareTaskStart, type PreparedTaskStart, type TaskStartDeps } from './tasks.ts';
import { hasFreeSourceConsent } from '../security/privacy-state.ts';
import { prepareOutbound } from '../security/outbound.ts';
import { redact } from '../security/redact.ts';
import { privacyOptions } from '../team/context.ts';

const splitPermit = Symbol('current topic split');
type CurrentSplitPermit = { [splitPermit]: number; parent: number; deadline: number };
export function createTopicChild(store: Store, permit: CurrentSplitPermit, plan: PreparedTaskStart, now: number, _recentSibling?: number) {
  if (!store.db.isTransaction) throw new Error('Topic split requires a transaction');
  const { id: childId } = plan.write(permit.deadline);
  if (Date.now() >= permit.deadline) throw new Error('Topic split deadline elapsed');
  if (store.agentTask(childId)?.parent !== permit.parent) throw new Error('Invalid topic child parent');
  const firstRequestId = `task:${childId}:1`;
  const changed = store.prepare("UPDATE task_topic_routes SET state='child', input=NULL, childId=?, finalRequestId=? WHERE seq=? AND deadlineAt>? AND state='pending' AND eligible=1")
    .run(childId, firstRequestId, permit[splitPermit], now).changes;
  if (changed !== 1) throw new Error('Topic split permit expired');
  return { childId, firstRequestId };
}

export function settleTaskTopic(store: Store, attempt: TopicAttempt, verdict: TopicVerdict, now: number,
  opts?: TopicOptions, prepare?: (m: OwnerTaskMessage) => PreparedTaskStart | { error: string }): TopicResolution | undefined {
  let afterCommit: (() => void) | undefined;
  const settle = (allowSplit: boolean): TopicResolution | undefined => store.transaction(() => {
    const row = topicMessage(store, attempt.requestId);
    if (!row || row.taskId !== attempt.taskId || row.revision !== attempt.revision || row.attemptId !== attempt.attemptId) return;
    if (row.state === 'withdrawn') return { kind: 'withdrawn' };
    if (row.state === 'original') return { kind: 'original', requestId: row.finalRequestId! };
    if (row.state === 'child') return { kind: 'child', childId: row.childId!, firstRequestId: row.finalRequestId! };
    const started = performance.now();
    if (allowSplit && verdict === 'clear-new-topic' && row.eligible && now < row.deadlineAt && prepare) {
      const message = JSON.parse(row.input!) as OwnerTaskMessage;
      if (readTopicGate(store, message, now, opts).kind === 'eligible') {
        const plan = prepare(message);
        if (!('error' in plan)) {
          const remaining = row.deadlineAt - now - (performance.now() - started);
          if (remaining <= 0) return settleTopicOriginal(store, row, now);
          const permit: CurrentSplitPermit = { [splitPermit]: row.seq, parent: row.taskId, deadline: Date.now() + remaining };
          releaseHeldAttachments(store, row.requestId, now); // the child's first request takes them; a rollback keeps the hold
          const result = createTopicChild(store, permit, plan, now);
          afterCommit = () => plan.afterCommit(result.childId);
          return { kind: 'child', ...result };
        }
      }
    }
    return settleTopicOriginal(store, row, now);
  });
  let result: TopicResolution | undefined;
  try { result = settle(true); }
  catch (error) {
    if (!prepare || verdict !== 'clear-new-topic') throw error;
    result = settle(false);
  }
  if (!store.db.isTransaction) afterCommit?.();
  return result;
}

export function recoverTaskTopics(store: Store, now: number): void {
  store.transaction(() => {
    for (const row of pendingTopics(store)) settleTopicOriginal(store, row, now);
  });
}

// How late a 100 ms timer fires is how long the loop was held. Kept for the last minute; only while topics are judged.
const loopLag = (() => {
  const marks: { at: number; late: number }[] = [];
  let timer: ReturnType<typeof setInterval> | undefined, expected = 0, users = 0;
  return {
    start(): void {
      if (users++ > 0) return;
      expected = Date.now() + 100;
      timer = setInterval(() => {
        const at = Date.now();
        marks.push({ at, late: Math.max(0, at - expected) }); expected = at + 100;
        while (marks.length && marks[0]!.at < at - 60_000) marks.shift();
      }, 100);
      timer.unref();
    },
    stop(): void { if (--users === 0) { clearInterval(timer); timer = undefined; } },
    maxSince(since: number): number { return marks.reduce((max, mark) => mark.at >= since ? Math.max(max, mark.late) : max, 0); },
  };
})();

export type TaskTopicRouting = ReturnType<typeof taskTopicRouting>;
export function taskTopicRouting(deps: {
  store: Store; now(): number; enabled(): boolean; classifier?: Classifier;
  pausedSeats?(): ReadonlySet<string>; start(): TaskStartDeps; changed(): void; stop: AbortSignal;
  log?(line: string): void;
}) {
  const { store, classifier, now } = deps;
  const active = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const options = (): TopicOptions => {
    const enabled = deps.enabled();
    if (!enabled) return { enabled, available: false };
    try {
      const source = classifierSource(classifier);
      return { enabled, available: !!classifier && !source?.paused && (!source?.hostedFree || hasFreeSourceConsent(store, source.id)), pausedSeats: deps.pausedSeats?.() };
    } catch { return { enabled, available: false }; }
  };
  function finish(row: TopicAttempt, verdict: TopicVerdict): void {
    if (deps.stop.aborted) return;
    settleTaskTopic(store, row, verdict, now(), options(), m => prepareTaskStart({ prompt: m.text },
      { ...deps.start(), place: undefined, namer: undefined, byOwner: true, untitled: true, via: 'app', parent: m.taskId }, { deviceId: m.deviceId, ...(m.attachments?.length ? { attachments: m.attachments } : {}) }));
    deps.changed();
  }
  async function judge(row: (ReturnType<typeof pendingTopics>)[number]): Promise<void> {
    loopLag.start();
    try { await judgeOnce(row); } finally { loopLag.stop(); }
  }
  async function judgeOnce(row: (ReturnType<typeof pendingTopics>)[number]): Promise<void> {
    const began = now();
    let verdict: TopicVerdict = 'unsure', modelMs = -1, settleAt = began;
    try {
      const message = JSON.parse(row.input!) as OwnerTaskMessage;
      if (readTopicGate(store, message, began, options()).kind === 'eligible') {
        const mask = (text: string | undefined, limit: number) => text === undefined ? undefined :
          redact(prepareOutbound(text, { source: 'task-topic' }, { ...privacyOptions(store), enabled: true }).text).slice(0, limit);
        const material = topicMaterial(store, row.taskId);
        const input = { message: mask(message.text, 3000)!, title: mask(material.title, 300), taskStart: mask(material.taskStart, 1200),
          recentReport: mask(material.recentReport, 1200), recentOwnerTurn: mask(material.recentOwnerTurn, 800) };
        const timeoutMs = row.deadlineAt - now();
        if (timeoutMs > 0) {
          const asked = now();
          verdict = await classifyTaskTopic(input, { classifier, timeoutMs });
          modelMs = now() - asked;
        }
      }
    } catch { /* Unavailable context or source leaves the message in its original task. */ }
    settleAt = now();
    // waitedMs: receipt to this judgment starting; modelMs: the classifier call as the loop saw it (-1: not called),
    // which a held loop lengthens; lagMs: the longest the loop was held meanwhile, so the two can be told apart;
    // settleMs: finish (the write, notices, push).  复查: 6 of 8 hit the 5 s cap.
    try { finish(row, verdict); }
    finally { deps.log?.(`task topic verdict=${verdict} elapsedMs=${now() - began} waitedMs=${began - (row.deadlineAt - TOPIC_BUDGET_MS)} modelMs=${modelMs} lagMs=${loopLag.maxSince(began)} settleMs=${now() - settleAt}`); }
  }
  function poke(): void {
    if (timer !== undefined || deps.stop.aborted) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (deps.stop.aborted) return;
      try {
        let waiting = false;
        for (const row of pendingTopics(store)) {
          if (!row.eligible || row.deadlineAt <= now() || !options().available) { finish(row, 'unsure'); continue; }
          waiting = true;
          if (active.has(row.requestId) || active.size >= 2) continue;
          active.add(row.requestId);
          void judge(row).catch(() => deps.log?.('task topic settlement deferred')).finally(() => { active.delete(row.requestId); poke(); });
        }
        if (waiting) poke();
      } catch { deps.log?.('task topic scan deferred'); poke(); }
    }, 25);
    timer.unref();
  }
  deps.stop.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return { options, poke };
}
