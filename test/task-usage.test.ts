import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { taskDetail } from '../src/channels/app/tasks.ts';
import { resetTaskUsageSaves, taskUsage } from '../src/agent/task-usage.ts';
import { resetUsageCache } from '../src/agent/usage.ts';
import { priceOf, resetSeatModels } from '../src/agent/pricing.ts';

const SID = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const T0 = Date.parse('2026-11-06T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function fixture(t: { after: (fn: () => void) => void }) {
  resetUsageCache(); resetTaskUsageSaves();
  const home = mkdtempSync(join(tmpdir(), 'heya-usage-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = store.createAgentTask({ title: '统计', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'channel:test' }, id => `任务 #${id}`);
  let n = 0;
  const session = (sid: string | null, transcript: string | null, seat = 'claude-opus', model: string | null = 'claude-opus-5-5', kind = 'claude') => {
    n++;
    const row = store.createAgentSession({ logical: `task:${task.id}`, kind, seat, model, agentName: `heya-u${n}`, cwd: home, tokenHash: String(n).repeat(64) }, T0);
    if (sid) store.updateAgentSessionIds(row.id, { sessionId: sid });
    if (transcript) store.setAgentTranscript(row.id, transcript);
    return row;
  };
  return { home, store, task, session };
}

// One Claude message as Claude Code writes it: a line per content block, each with the same usage.
const claudeMessage = (id: string, model: string, usage: Record<string, number>, blocks = 2, sidechain = false) =>
  Array.from({ length: blocks }, (_, i) => JSON.stringify({ type: 'assistant', isSidechain: sidechain, requestId: `req-${id}`, uuid: `${id}-${i}`,
    timestamp: iso(T0), message: { id, model, role: 'assistant', content: [{ type: 'text', text: '好' }], usage } })).join('\n') + '\n';
const turnDuration = (ms: number) => JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: ms, timestamp: iso(T0) }) + '\n';
const u = (input: number, output: number, read = 0, write = 0) =>
  ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write });

test('task usage: several turns of one task add up, a message counted once, subagents included', t => {
  const f = fixture(t);
  const path = join(f.home, `${SID[0]}.jsonl`);
  writeFileSync(path, JSON.stringify({ type: 'user', message: { role: 'user', content: '开始' } }) + '\n'
    + claudeMessage('m1', 'claude-opus-5-5', u(10, 100, 1000, 500), 3) + turnDuration(60_000));
  f.session(SID[0], path);
  let usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.tokens, 10 + 100 + 1000 + 500);
  assert.equal(usage.activeMs, 60_000);
  assert.equal(usage.unknown, 0);
  assert.equal(usage.context, 10 + 1000 + 500);
  assert.equal(usage.contextAt, T0);

  // The second turn, and a subagent of it on another model.
  appendFileSync(path, claudeMessage('m2', 'claude-opus-5-5', u(5, 50, 2000, 0)) + turnDuration(30_000));
  mkdirSync(join(f.home, SID[0], 'subagents'), { recursive: true });
  writeFileSync(join(f.home, SID[0], 'subagents', 'agent-a1.jsonl'), claudeMessage('s1', 'claude-haiku-5-5', u(1, 20, 300, 40), 2, true));
  usage = taskUsage(f.store.db, f.task.id)!;
  assert.deepEqual({ input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite },
    { input: 16, output: 170, cacheRead: 3300, cacheWrite: 540 });
  assert.equal(usage.tokens, 16 + 170 + 3300 + 540);
  assert.equal(usage.activeMs, 90_000);
  const opus = usage.parts.find(p => p.model === 'claude-opus-5-5')!, haiku = usage.parts.find(p => p.model === 'claude-haiku-5-5')!;
  assert.equal(opus.kind, 'task'); assert.equal(opus.seat, 'claude-opus'); assert.equal(opus.tokens, 1610 + 2055); assert.equal(opus.activeMs, 90_000);
  assert.equal(haiku.tokens, 361);
  // The newest session's context: its own latest call, not its subagent's.
  assert.equal(usage.context, 5 + 2000);
  // Reading again changes nothing.
  assert.deepEqual(taskUsage(f.store.db, f.task.id), usage);
});

// the header showed the total, which adds every call's whole input, and 老板 read it as the context
// (「会话刚开就 50k，然后马上就上快两百了」). These are #477's first three calls.
test('task usage: the context is the latest call’s input, at every step; the recorded turn end once the transcript is gone', t => {
  const f = fixture(t);
  const path = join(f.home, `${SID[0]}.jsonl`);
  writeFileSync(path, claudeMessage('m1', 'claude-opus-5-5', u(2, 106, 28_963, 20_997)) + claudeMessage('m2', 'claude-opus-5-5', u(4, 826, 49_960, 4127)));
  const row = f.session(SID[0], path);
  let usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.context, 54_091);
  // A step later, mid-turn: the context moves to the new call, the total adds it whole.
  appendFileSync(path, claudeMessage('m3', 'claude-opus-5-5', u(2, 194, 54_087, 3818)));
  usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.context, 57_907);
  assert.equal(usage.tokens, 163_086);
  // A turn's end recorded a number: the transcript still says what the session holds now.
  f.store.recordAgentTurn(row.id, 12_345, T0 + 9);
  assert.equal(taskUsage(f.store.db, f.task.id)!.context, 57_907);
  // The transcript cleaned away: the number recorded at the turn's end, and when.
  unlinkSync(path);
  resetUsageCache();
  usage = taskUsage(f.store.db, f.task.id)!;
  assert.deepEqual([usage.context, usage.contextAt], [12_345, T0 + 9]);
});

// 评审: only a shorter file was taken for a new one, so one put in its place, no shorter, kept the old counts.
test('task usage: a transcript replaced by another file, no shorter, is read again from the start', t => {
  const f = fixture(t);
  const path = join(f.home, `${SID[0]}.jsonl`);
  writeFileSync(path, claudeMessage('m1', 'claude-opus-5-5', u(1, 10, 1000, 0)));
  f.session(SID[0], path);
  assert.equal(taskUsage(f.store.db, f.task.id)!.context, 1001);
  const other = join(f.home, 'other.jsonl');
  writeFileSync(other, claudeMessage('n1', 'claude-opus-5-5', u(2, 20, 5000, 300)) + claudeMessage('n2', 'claude-opus-5-5', u(3, 30, 7000, 0)));
  renameSync(other, path);
  const usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.context, 7003);
  assert.equal(usage.tokens, (2 + 20 + 5000 + 300) + (3 + 30 + 7000));
});

test('task usage: a codex session’s context is its last token_count’s last call, cached input included', t => {
  const f = fixture(t);
  const path = join(f.home, `rollout-2026-11-06T10-00-00-${SID[1]}.jsonl`);
  const count = (ms: number, info: Record<string, unknown> | null) =>
    JSON.stringify({ timestamp: iso(T0 + ms), type: 'event_msg', payload: { type: 'token_count', info } }) + '\n';
  const call = (total: number, last: number) => ({ total_token_usage: { input_tokens: total, cached_input_tokens: total - 500, output_tokens: 20 },
    last_token_usage: { input_tokens: last, cached_input_tokens: last - 300, output_tokens: 10 } });
  writeFileSync(path, JSON.stringify({ timestamp: iso(T0), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) + '\n'
    + count(1000, call(30_000, 30_000)) + count(2000, call(71_000, 41_000)) + count(3000, null));
  f.session(SID[1], path, 'codex', null, 'codex');
  const usage = taskUsage(f.store.db, f.task.id)!;
  assert.deepEqual([usage.context, usage.contextAt], [41_000, T0 + 2000]);
});

test('task usage: a codex session counts its cumulative total once, by model, and its turns’ time', t => {
  const f = fixture(t);
  const path = join(f.home, `rollout-2026-11-06T10-00-00-${SID[1]}.jsonl`);
  const event = (ms: number, payload: Record<string, unknown>) => JSON.stringify({ timestamp: iso(T0 + ms), type: 'event_msg', payload }) + '\n';
  const total = (input: number, cached: number, output: number) => ({ type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } });
  writeFileSync(path, JSON.stringify({ timestamp: iso(T0), type: 'turn_context', payload: { model: 'gpt-6-astra', effort: 'high' } }) + '\n'
    + event(0, { type: 'task_started' }) + event(1000, total(1000, 800, 50)) + event(2000, { type: 'token_count', info: null })
    + event(5000, total(3000, 2000, 120)) + event(10_000, { type: 'task_complete' })
    + JSON.stringify({ timestamp: iso(T0 + 20_000), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) + '\n'
    + event(20_000, { type: 'task_started' }) + event(24_000, total(4000, 2500, 200)) + event(26_000, { type: 'task_complete' }));
  f.session(SID[1], path, 'codex', null, 'codex');
  const usage = taskUsage(f.store.db, f.task.id)!;
  assert.deepEqual({ input: usage.input, cacheRead: usage.cacheRead, output: usage.output }, { input: 1500, cacheRead: 2500, output: 200 });
  assert.equal(usage.activeMs, 16_000);
  const astra = usage.parts.find(p => p.model === 'gpt-6-astra')!, sol = usage.parts.find(p => p.model === 'gpt-6.1-sol')!;
  assert.deepEqual([astra.input, astra.cacheRead, astra.output, astra.activeMs], [1000, 2000, 120, 10_000]);
  assert.deepEqual([sol.input, sol.cacheRead, sol.output, sol.activeMs], [500, 500, 80, 6000]);
});

test('task usage: the runs a task’s sessions dispatched count for that task, unread ones as unknown', t => {
  const f = fixture(t);
  const aiw = join(f.home, 'aiw');
  mkdirSync(aiw);
  // The first session ended; its successor's id is known only from its transcript's name.
  const first = join(f.home, `${SID[0]}.jsonl`), second = join(f.home, `${SID[1]}.jsonl`);
  writeFileSync(first, claudeMessage('m1', 'claude-opus-5-5', u(1, 1, 1, 1)));
  writeFileSync(second, claudeMessage('m2', 'claude-opus-5-5', u(1, 1, 1, 1)));
  const old = f.session(SID[0], first);
  f.store.setAgentSessionStatus(old.id, 'ended', T0);
  f.session(null, second);
  const row = (session: string, more: Record<string, unknown>) => JSON.stringify({ ts: '2026-11-06T17:00:00+07:00', host: 'mac', session,
    seat: 'codex-sol', actual: 'codex-sol', model: 'gpt-6.1-sol', run_dir: `/aiw/runs/${Math.random()}`, kind: 'ok', rc: 0, secs: 100, ...more });
  writeFileSync(join(aiw, 'seat-ledger.jsonl'), [
    row(SID[0], { tokens: { input: 1000, cached: 600, cache_write: 0, output: 30, reasoning: 5, calls: 2, source: 'rollout' } }),
    // Run on another Mac: aiw has only its time.
    row(SID[1].toUpperCase(), { executor: 'forward', model: 'default', secs: 50.5 }),
    // stderr's single number is not broken down: unknown, not a guess.
    row(SID[1], { tokens: { uncached_plus_output: 900, source: 'stderr' }, secs: 10 }),
    // Not this task's, and one aiw skipped.
    row(SID[2], { tokens: { input: 9, cached: 0, output: 9, source: 'rollout' } }),
    row(SID[1], { kind: 'skipped_breaker', secs: 0 }),
  ].join('\n') + '\n');
  const usage = taskUsage(f.store.db, f.task.id, { aiwState: aiw })!;
  const known = usage.parts.find(p => p.kind === 'dispatch' && p.model === 'gpt-6.1-sol')!;
  assert.deepEqual([known.runs, known.unknown, known.input, known.cacheRead, known.output, known.tokens, known.activeMs], [2, 1, 400, 600, 30, 1030, 110_000]);
  const forwarded = usage.parts.find(p => p.kind === 'dispatch' && p.model === null)!;
  assert.deepEqual([forwarded.runs, forwarded.unknown, forwarded.tokens, forwarded.activeMs], [1, 1, null, 50_500]);
  assert.equal(usage.unknown, 2);
  assert.equal(usage.tokens, 8 + 1030);
  assert.equal(usage.parts.filter(p => p.kind === 'task').reduce((sum, p) => sum + p.runs, 0), 2);

  // A run appended later is read too.
  appendFileSync(join(aiw, 'seat-ledger.jsonl'), row(SID[1], { tokens: { input: 10, cached: 0, output: 5, source: 'rollout' }, secs: 1 }) + '\n');
  assert.equal(taskUsage(f.store.db, f.task.id, { aiwState: aiw })!.tokens, 8 + 1030 + 15);
});

test('task usage: unreadable is unknown, not 0, and what was read once stays after the transcript goes', t => {
  const f = fixture(t);
  // A session on another Mac, or before it said anything: nothing to read.
  const gone = f.session(SID[2], join(f.home, 'gone', `${SID[2]}.jsonl`));
  f.store.setAgentSessionStatus(gone.id, 'ended', T0);
  let usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.tokens, null);
  assert.equal(usage.unknown, 1);
  assert.equal(usage.parts[0]!.tokens, null);
  assert.equal(usage.parts[0]!.activeMs, null);

  const path = join(f.home, `${SID[0]}.jsonl`);
  writeFileSync(path, claudeMessage('m1', 'claude-opus-5-5', u(1, 2, 3, 4)) + turnDuration(5000));
  f.session(SID[0], path);
  usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.tokens, 10);
  assert.equal(usage.unknown, 1);
  unlinkSync(path);
  resetUsageCache();
  usage = taskUsage(f.store.db, f.task.id)!;
  assert.equal(usage.tokens, 10);
  assert.equal(usage.activeMs, 5000);
  assert.equal(usage.unknown, 1);
});

test('task detail: an old task with no sessions opens with usage null, and a broken saved row does not break it', t => {
  const f = fixture(t);
  const detail = taskDetail(f.store, f.task.id, undefined, T0) as { task: Record<string, unknown> };
  assert.equal(detail.task.usage, null);
  const path = join(f.home, `${SID[0]}.jsonl`);
  f.session(SID[0], path);
  f.store.db.prepare("INSERT INTO task_usage(task,part,data,updatedAt) VALUES (?,?,?,?)").run(f.task.id, 'session:1', '{not json', T0);
  f.store.db.prepare("INSERT INTO task_usage(task,part,data,updatedAt) VALUES (?,?,?,?)").run(f.task.id, 'run:/x', '{not json', T0);
  const again = taskDetail(f.store, f.task.id, undefined, T0, undefined, join(f.home, 'no-aiw')) as { task: { usage: { tokens: unknown; unknown: number } } };
  assert.equal(again.task.usage.tokens, null);
  assert.equal(again.task.usage.unknown, 1);
});

test('task usage: priced at list price by model, a forwarded `default` run by its seat’s model, the rest unpriced', t => {
  resetSeatModels();
  const f = fixture(t);
  const aiw = join(f.home, 'state');
  mkdirSync(aiw);
  writeFileSync(join(f.home, 'seats.json'), JSON.stringify({ seats: { 'codex-sol': { model: 'gpt-6.1-sol' }, claude: { model: 'opus' } } }));
  const path = join(f.home, `${SID[0]}.jsonl`);
  // Opus 5.5: $4 in, $20 out, $0.20 cache read, $8 cache write (1 hour) per million.
  writeFileSync(path, claudeMessage('m1', 'claude-opus-5-5', u(1_000_000, 100_000, 10_000_000, 500_000)));
  f.session(SID[0], path);
  const row = (more: Record<string, unknown>) => JSON.stringify({ ts: '2026-11-06T17:00:00+07:00', host: 'mac', session: SID[0],
    seat: 'codex-sol', actual: 'codex-sol', run_dir: `/aiw/runs/${Math.random()}`, kind: 'ok', rc: 0, secs: 10, ...more });
  writeFileSync(join(aiw, 'seat-ledger.jsonl'), [
    // gpt-6.1-sol: $2 in, $0.10 cached, $10 out.
    row({ model: 'gpt-6.1-sol', tokens: { input: 1_000_000, cached: 400_000, cache_write: 0, output: 10_000, source: 'rollout' } }),
    row({ model: 'default', executor: 'forward', tokens: { input: 500_000, cached: 0, cache_write: 0, output: 0, source: 'rollout' } }),
    // No model at all (not `default`): not priced by the seat.
    row({ seat: 'codex-sol', actual: 'codex-sol', model: undefined, tokens: { input: 20, cached: 0, cache_write: 0, output: 0, source: 'rollout' } }),
    // A model with no price: tokens kept, cost null.
    row({ seat: 'qoder', actual: 'qoder', model: 'qwen-free', tokens: { input: 7, cached: 0, cache_write: 0, output: 3, source: 'rollout' } }),
  ].join('\n') + '\n');
  const usage = taskUsage(f.store.db, f.task.id, { aiwState: aiw })!;
  const own = usage.parts.find(p => p.kind === 'task')!;
  assert.deepEqual([own.costUsd, own.costFrom], [4 + 2 + 2 + 4, 'model']);
  const sol = usage.parts.find(p => p.model === 'gpt-6.1-sol')!;
  assert.deepEqual([sol.costUsd, sol.costFrom], [1.2 + 0.04 + 0.1, 'model']);
  const forwarded = usage.parts.find(p => p.seat === 'codex-sol' && p.model === null && p.costFrom === 'seat')!;
  const missing = usage.parts.find(p => p.seat === 'codex-sol' && p.model === null && p.costFrom === null)!;
  assert.deepEqual([missing.tokens, missing.costUsd], [20, null]);
  assert.deepEqual([forwarded.costUsd, forwarded.costFrom], [1, 'seat']);
  const free = usage.parts.find(p => p.seat === 'qoder')!;
  assert.deepEqual([free.tokens, free.costUsd, free.costFrom], [10, null, null]);
  assert.equal(usage.costUsd, 12 + 1.34 + 1);
  assert.equal(usage.unpriced, 10 + 20);
});

test('pricing: model ids are matched loosely, unknown ones are not priced', () => {
  assert.equal(priceOf('claude-opus-5-5[1m]')?.input, 4);
  assert.equal(priceOf('Claude-Opus-5-5-20260401')?.output, 20);
  assert.equal(priceOf('openai/gpt-6.1-sol')?.cacheRead, 0.1);
  assert.equal(priceOf('opus'), undefined);
  assert.equal(priceOf(null), undefined);
});
