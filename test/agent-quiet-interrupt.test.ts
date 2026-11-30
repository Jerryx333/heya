import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentProgress, type ProgressState } from '../src/agent/progress.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { QUIET_REPLY } from '../src/agent/tasks.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { stopSource } from '../src/agent/transcript.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import type { ReviewConfig, ScheduleConfig } from '../src/config/index.ts';
import { ReviewRunner } from '../src/review/runner.ts';
import { dueSchedules, SCHEDULE_PREFIX, submitSchedule } from '../src/schedule/index.ts';
import { Store } from '../src/store/index.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';

// The owner's new message and a quiet scheduled job (docs/design.md「防误操作」
// and「静默的定时任务」): the daily work review waits on the owner when the owner
// writes. A real store, the router with a fake herdr, progress as the daemon
// wires it, and the agent's hook events written to the spool as its hooks write them.

const OWNER = '480012345678901234', HOME = '480098765432109876', HOME_OUTLET = `channel:${HOME}`;
const T0 = Date.parse('2026-10-23T05:00:00Z'), TODAY = '2026-10-23';
const SECRET = 'fake-quiet-SECRET-words';
const VOIDED = '没回答，这条命令没有执行';
const ENDED = '这轮已经结束，现在回答会作为新消息发给 heya';
const ASK = [{ question: '这条记成偏好吗？', options: [{ label: '记' }, { label: '不记' }], multiSelect: false }];
const REVIEW: ReviewConfig = { at: '04:30', sources: [{ name: 'local', kind: 'local' }], staleDays: 3, backfillDays: 30 };
const WORK_REVIEW: ScheduleConfig = { id: 'work_review', at: '05:00', days: 'daily', quiet: true,
  prompt: '运行 heya review pending --json，复盘每一天；没有变化就只回 [静默]。' };
const MEMORY_TIDY: ScheduleConfig = { id: 'memory_tidy', at: '05:00', days: 'daily', quiet: true, prompt: '整理记忆；没有变化就只回 [静默]。' };
const WORK_TODO: ScheduleConfig = { id: 'work_todo', at: '05:00', days: 'daily', prompt: '列出还没收尾的事。' };
const runId = (job: ScheduleConfig) => `cron:${job.id}:${TODAY}`;
// What the agent receives: the job's prompt under the system's source header.
const content = (job: ScheduleConfig) => `${SCHEDULE_PREFIX}${job.id}] 本条是用户在配置里排好的定时任务，到点由系统发来，不是用户此刻的输入。\n${job.prompt}`;
type Json = Record<string, unknown>;

const dm = (id: string, text: string): InboundMessage => ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content: text });
// As the App channel hands over a request it has verified.
const app = (id: string, text: string): InboundMessage =>
  ({ id: `app:${id}`, requestId: `app:${id}`, authorId: 'device-1', dm: false, via: 'app', content: text });

// Transcript entries as Claude writes them.
const at = (ms: number) => new Date(ms).toISOString();
const said = (promptId: string, text: string, ms: number) =>
  ({ type: 'user', promptId, origin: { kind: 'human' }, timestamp: at(ms), message: { role: 'user', content: text } });
const working = (id: string, ms: number) =>
  ({ type: 'assistant', timestamp: at(ms), message: { id, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'text', text: '在做' }] } });
const finished = (id: string, text: string, ms: number) =>
  ({ type: 'assistant', timestamp: at(ms), message: { id, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
// What Claude writes once Esc interrupted the turn.
const escaped = (promptId: string, ms: number) =>
  ({ type: 'user', promptId, timestamp: at(ms), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-quiet-interrupt-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: OWNER, homeChannelId: HOME });
  let clock = T0;
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-q', cwd: home, tokenHash: hashAgentToken(token) }, clock);
  store.updateAgentSessionIds(session.id, { sessionId: 'sess-1', paneId: 'pane-1' });
  store.setAgentSessionStatus(session.id, 'active', clock);
  const logs: string[] = [], prompts: string[] = [], keys: string[] = [];
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: line => { logs.push(line); },
    herdr: {
      async prompt(_name, text) { prompts.push(text); },
      async getAgent() { return { pane_id: 'pane-1', agent_status: 'working' }; },
      async sendKeys(name, sent) { keys.push(`${name}:${sent.join(',')}`); },
    },
    sessions: { async ensure() {
      const current = store.currentAgentSession('main')!;
      return { state: 'ready', session: current, agentName: current.agentName };
    } } });
  // Progress as the daemon wires it, with the status message at once: what it typed, sent and published.
  const shown: string[] = [], states: ProgressState[] = [];
  const progress = new AgentProgress({ store, now: () => clock, log: () => {}, statusAfterMs: 0,
    send: async (to, text) => { shown.push(`send:${to}:${text}`); return 'status-1'; },
    edit: async (to, _id, text) => { shown.push(`edit:${to}:${text}`); },
    typing: async to => { shown.push(`typing:${to}`); } });
  progress.subscribe(state => { states.push(state); });
  t.after(() => {
    try {
      for (const line of logs) assert.ok(!line.includes('SECRET') && !line.includes(token), 'logs omit message bodies and tokens');
    } finally {
      store.close();
      if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
  const spool = join(home, 'agent', 'spool'), transcriptPath = join(home, 'session.jsonl'), entries: object[] = [];
  let serial = 0, calls = 0;
  // A hook event of the main session, as its hook writes it to the spool.
  const hook = (event: string, payload: Json) => {
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`),
      JSON.stringify({ v: 1, event, token, receivedAt: clock, payload: { session_id: 'sess-1', ...payload } }), { mode: 0o600 });
  };
  const transcript = (...more: object[]) => {
    entries.push(...more);
    writeFileSync(transcriptPath, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  };
  const core = { async submit() { throw new Error('the owner\'s messages belong to the main session'); } };
  const own = `agent:${session.id}:sess-1`;
  return {
    store, router, prompts, keys, shown, states, hook, transcript,
    now: () => clock, advance: (ms: number) => { clock += ms; },
    tick: async () => { clock += 1_000; await progress.tick(); },
    accept: (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [HOME], HOME, router),
    // A due job with an agent prompt, submitted as the daemon submits it.
    schedule: (job: ScheduleConfig) => submitSchedule(job, TODAY, OWNER, { submit: message => router.admitScheduled(message, job.quiet === true) }, store, HOME),
    // The batch in flight reached the agent; the agent confirms it as prompt `promptId` and starts working.
    async confirm(promptId: string): Promise<string> {
      const batch = store.inFlightAgentRequests('main'), prompt = batch.map(request => request.content).join('\n\n');
      assert.equal(withoutMarker(prompts.at(-1)!), prompt);
      hook('UserPromptSubmit', { prompt: submitted(store, 'main', prompt), prompt_id: promptId, transcript_path: transcriptPath });
      await router.pump();
      transcript(said(promptId, prompt, clock), working(`${promptId}-1`, clock));
      assert.deepEqual(store.inFlightAgentRequests('main').map(request => request.status), batch.map(() => 'sent'));
      return batch[0].batchId!;
    },
    // What the agent's hooks make while its turn waits on the owner, in the turn's outlet.
    approval: () => store.createApproval(`${own}:toolu_${++calls}`, 'Bash', { command: 'git push -f origin main' }, router.outlet('main'), 600_000, clock),
    question: () => store.createAgentQuestion({ callId: `${own}:q:${++calls}`, logical: 'main', destination: router.outlet('main'), kind: 'ask', questions: ASK }, 600_000, clock),
    watermark: () => store.eventBounds().watermark,
    events: (after: number) => store.eventsAfter(after, 100).map(item => ({ kind: item.kind, outlet: item.outlet, requestId: item.requestId, text: item.text, data: item.data })),
    // What heya said besides its approval and question messages: replies and notices.
    replies: () => store.db.prepare("SELECT toUser, content FROM outbox WHERE approvalId IS NULL AND sourceReplyId NOT LIKE 'question:%' ORDER BY id").all()
      .map(row => [String(row.toUser), String(row.content)]),
    tombstones: () => store.db.prepare('SELECT sourceReplyId FROM reply_tombstones ORDER BY rowid').all().map(row => String(row.sourceReplyId)),
    quiet: () => store.db.prepare('SELECT requestId FROM quiet_requests ORDER BY rowid').all().map(row => String(row.requestId)),
    // The results logged for an event, in order.
    results: (name: string) => logs.map(line => JSON.parse(line) as { event: string; result: string }).filter(line => line.event === name).map(line => line.result),
  };
}

test('quiet and interrupt: a new message interrupts the work review waiting on an approval; review_days keeps the day it finished, the other waits for the next run, and nothing reruns, reminds or fails', async t => {
  const f = setup(t);
  f.store.recordReviewDays([{ source: 'local', date: '2026-10-21', sessions: 2, turns: 5, digestBytes: 900, archiveBytes: 300 },
    { source: 'local', date: '2026-10-22', sessions: 1, turns: 3, digestBytes: 600, archiveBytes: 200 }], f.now());
  await f.schedule(WORK_REVIEW);
  await f.router.pump();
  const batchId = await f.confirm('p1');
  // The review finishes one day (`heya review done`), then waits on the owner.
  assert.equal(f.store.markReviewed('local', '2026-10-21', f.now()), true);
  const approval = f.approval();
  // The owner writes in the DM: the quiet turn is interrupted like any other.
  await f.accept(dm('m1', `先别弄了，${SECRET}`));
  assert.equal(f.store.agentInterrupt(batchId)?.requestId, 'discord:m1');
  assert.equal(f.store.approval(approval.id)!.status, 'expired');
  await f.router.pump();
  assert.deepEqual(f.keys, ['heya-main-q:esc']);
  // The agent takes the deny and ends its turn; the owner's message goes in, alone.
  f.hook('Stop', { prompt_id: 'p1', last_assistant_message: QUIET_REPLY });
  f.advance(1_000);
  await f.router.pump();
  assert.deepEqual(f.results('Stop'), ['interrupted']);
  assert.equal(f.store.agentRequest(runId(WORK_REVIEW))!.status, 'interrupted');
  assert.deepEqual(f.prompts.map(withoutMarker), [content(WORK_REVIEW), `先别弄了，${SECRET}`]);
  // review_days only changes by `heya review done`: the finished day stays reviewed, the other waits.
  assert.deepEqual(f.store.reviewDays().map(day => [day.date, day.reviewedAt !== null]), [['2026-10-21', true], ['2026-10-22', false]]);
  assert.deepEqual(f.store.pendingReview(TODAY).map(day => day.date), ['2026-10-22']);
  // Not due again today: the run was claimed when it was submitted, whatever became of the turn.
  assert.deepEqual(dueSchedules([WORK_REVIEW], 'UTC', new Date(f.now()), f.store.scheduleRuns()), []);
  // The collector reads review_days and its own metadata, never the turn: no new collection, no reminder, no error.
  const spawned: string[] = [], logged: string[] = [];
  const runner = new ReviewRunner({ review: REVIEW, timezone: 'UTC', store: f.store, now: f.now, log: line => { logged.push(line); },
    outlet: HOME_OUTLET, spawn: () => { spawned.push('collect'); throw new Error('nothing to collect'); } });
  runner.tick();
  assert.deepEqual([spawned, logged], [[], []]);
  // Nothing was said about the review: no reply, no notice.
  assert.deepEqual(f.replies(), []);
  // Tomorrow the job is due again, and the day left over is still listed for it.
  assert.deepEqual(dueSchedules([WORK_REVIEW], 'UTC', new Date(Date.parse('2026-10-24T05:00:00Z')), f.store.scheduleRuns()), [{ jobId: 'work_review', date: '2026-10-24' }]);
  assert.deepEqual(f.store.pendingReview('2026-10-24').map(day => day.date), ['2026-10-22']);
});

test('quiet and interrupt: an interrupted quiet turn\'s [静默], from its Stop or its transcript, is only a tombstone: never sent, never settled as quiet, recorded once', async t => {
  for (const path of ['stop', 'transcript', 'late'] as const) {
    const f = setup(t);
    const settled = t.mock.method(f.store, 'settleQuietReply');
    await f.schedule(WORK_REVIEW);
    await f.router.pump();
    const batchId = await f.confirm('p1');
    f.question();
    await f.tick();
    await f.accept(dm('m1', '在吗'));
    await f.router.pump();
    assert.deepEqual(f.keys, ['heya-main-q:esc'], path);
    await f.tick();
    const source = stopSource('sess-1', 'p1', QUIET_REPLY);
    const stop = () => { f.hook('Stop', { prompt_id: 'p1', last_assistant_message: QUIET_REPLY }); f.router.ingest(); };
    if (path === 'stop') stop();
    // The agent ended its turn itself, with the marker; or Esc ended it.
    else f.transcript(path === 'transcript' ? finished('p1-2', QUIET_REPLY, f.now()) : escaped('p1', f.now()));
    f.advance(1_000);
    await f.router.pump();
    assert.equal(f.store.agentRequest(runId(WORK_REVIEW))!.status, 'interrupted', path);
    assert.equal(f.store.agentInterrupt(batchId)!.open, false, path);
    assert.deepEqual(withoutMarker(f.prompts.at(-1)!), '在吗', path);
    // The Stop arriving late, and its replay: neither sends nor records anything again.
    if (path !== 'stop') stop();
    stop();
    assert.deepEqual(f.results('Stop'), { stop: ['interrupted', 'duplicate'], transcript: ['duplicate', 'duplicate'], late: ['late-interrupted', 'duplicate'] }[path], path);
    assert.deepEqual(f.tombstones(), [source], path);
    assert.equal(settled.mock.callCount(), 0, path);
    assert.deepEqual(f.replies(), [], path);
    assert.deepEqual(f.events(0).filter(event => event.kind === 'out').map(event => event.data?.type), ['question'], path);
    // The quiet turn never showed progress, so its end shows nothing either; the owner's turn after it does.
    assert.ok(f.states.every(state => state.batchId !== batchId), path);
    assert.deepEqual(f.shown, [], path);
    await f.tick();
    assert.deepEqual(f.shown, [`typing:${OWNER}`, `send:${OWNER}:⏳ 还在做（已 1 秒）`], path);
  }
});

test('quiet and interrupt: the interrupting message keeps its in event, from Discord and the App alike; the quiet job never had one, and the turn after it is not quiet', async t => {
  for (const message of [dm('m1', `看下邮件，${SECRET}`), app('a1', `看下邮件，${SECRET}`)]) {
    const f = setup(t);
    const outlet = message.via === 'app' ? 'app' : OWNER, via = message.via === 'app' ? 'app' : 'discord';
    const start = f.watermark();
    await f.schedule(WORK_REVIEW);
    await f.router.pump();
    const batchId = await f.confirm('p1');
    const question = f.question();
    await f.accept(message);
    assert.equal(f.store.agentInterrupt(batchId)?.requestId, message.requestId);
    // After the question's card: the message's in event, then the question it ended; nothing for the quiet job.
    const [card, ...after] = f.events(start);
    assert.deepEqual([card.kind, card.outlet, card.data?.type], ['out', HOME_OUTLET, 'question'], via);
    assert.deepEqual(after, [
      { kind: 'in', outlet, requestId: message.requestId, text: `看下邮件，${SECRET}`, data: { via } },
      { kind: 'decision', outlet: HOME_OUTLET, requestId: null, text: ENDED, data: { target: 'question', targetId: question.id, status: 'ended', via: 'system' } },
    ], via);
    assert.deepEqual(f.quiet(), [runId(WORK_REVIEW)], via);
    // Once the quiet turn has ended, the owner's message is a turn of its own, not a quiet one:
    // even a reply of exactly the marker goes out, to the owner's outlet.
    await f.router.pump();
    f.hook('Stop', { prompt_id: 'p1', last_assistant_message: QUIET_REPLY });
    f.advance(1_000);
    await f.router.pump();
    assert.deepEqual(f.prompts.map(withoutMarker), [content(WORK_REVIEW), `看下邮件，${SECRET}`], via);
    await f.confirm('p2');
    const watermark = f.watermark();
    f.hook('Stop', { prompt_id: 'p2', last_assistant_message: QUIET_REPLY });
    f.router.ingest();
    assert.deepEqual(f.results('Stop'), ['interrupted', 'enqueued'], via);
    assert.equal(f.store.agentRequest(message.requestId)!.status, 'answered', via);
    assert.deepEqual(f.replies(), [[outlet, QUIET_REPLY]], via);
    assert.deepEqual(f.events(watermark).map(event => [event.kind, event.outlet, event.text]), [['out', outlet, QUIET_REPLY]], via);
  }
});

test('quiet and interrupt: a scheduled job, quiet or not, never interrupts a turn that waits on the owner; it queues behind it', async t => {
  for (const inFlight of ['owner', 'quiet'] as const) {
    const f = setup(t);
    if (inFlight === 'owner') await f.accept(dm('m1', '帮我推一下'));
    else await f.schedule(WORK_REVIEW);
    await f.router.pump();
    const batchId = await f.confirm('p1');
    const approval = f.approval(), question = f.question();
    const watermark = f.watermark();
    const jobs = inFlight === 'owner' ? [WORK_REVIEW, WORK_TODO] : [MEMORY_TIDY, WORK_TODO];
    for (const job of jobs) await f.schedule(job);
    await f.router.pump();
    f.advance(5_000);
    await f.router.pump();
    assert.equal(f.store.agentInterrupt(batchId), undefined, inFlight);
    assert.deepEqual([f.store.approval(approval.id)!.status, f.store.agentQuestion(question.id)!.status], ['pending', 'pending'], inFlight);
    assert.deepEqual(f.keys, [], inFlight);
    assert.deepEqual(f.store.inFlightAgentRequests('main').map(request => [request.batchId, request.status]), [[batchId, 'sent']], inFlight);
    assert.deepEqual(f.store.queuedAgentRequests('main').map(request => request.requestId), jobs.map(runId), inFlight);
    // Only the job that is not quiet has an in event; nothing was decided.
    assert.deepEqual(f.events(watermark), [
      { kind: 'in', outlet: HOME_OUTLET, requestId: runId(WORK_TODO), text: content(WORK_TODO), data: { via: 'schedule' } },
    ], inFlight);
  }
});
