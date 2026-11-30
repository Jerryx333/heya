// ⑥c (需求屏 11; 老板经 #1102 11-22): a task's turn that fails after acting is not done again by another
// model: the task stops, the owner gets a card in it, and carries on by a choice (another model, metered this once,
// once Claude is back, or now), or by new words; a turn that had not acted still goes to the free private backup.
import { seatFaults } from '../src/store/seat-faults.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { taskPrompt } from '../src/agent/tasks.ts';
import { readStop, settleTaskStops, STOP_TTL_MS, stopChoice, stopQuestion, stopTask, type TaskStop } from '../src/agent/task-stop.ts';
import { turnOutcome, settleTurn } from '../src/agent/transcript.ts';
import { taskStopDeps } from '../src/agent/task-stop-deps.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import type { SeatTable } from '../src/config/index.ts';
import type { AccountTable } from '../src/config/accounts.ts';
import { Store, taskLogical, type AgentSession } from '../src/store/index.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';

const OWNER = 'owner', HOME = 'home-channel', HOUR = 3_600_000;
const FAKE_KEY = `sk-ant-api03-${'Z'.repeat(40)}`;
const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'low', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex · gpt-6.1-sol', model: 'gpt-6.1-sol', effort: 'medium', private: true, cost: 'paid', canMain: true, canLead: true },
  // Another sign-in of the same Claude subscription provider.
  'claude-alt': { adapter: 'claude', label: 'Opus 5.5 · 另一个号', model: 'claude-opus-5-5', effort: 'low', private: true, cost: 'paid', canMain: true, canLead: true, account: 'claude-two' },
  // Claude Code on an API key billed by use.
  metered: { adapter: 'claude', label: 'Kimi 按量', model: 'kimi-k3', private: true, cost: 'paid', canMain: true, canLead: true, account: 'relay' },
};
const accounts: AccountTable = { relay: { kind: 'api', label: '中转站', agent: 'claude', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'] } } as AccountTable;

function fixture(t: TestContext, backups: string[] = ['codex', 'metered']) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-task-stop-')));
  const previousHome = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  let clock = 10 * HOUR, serial = 0, probe: 'ok' | 'quota' | 'auth' = 'quota';
  const tokens = new Map<number, string>(), logs: string[] = [];
  const prompts: { agent: string; text: string }[] = [];
  const start = (logical: string, seat: string | null, kind: 'claude' | 'codex') => {
    const token = generateAgentToken();
    const row = store.createAgentSession({ logical, seat, kind, agentName: `heya-${logical.replace(':', '-')}-${++serial}`, cwd: home, tokenHash: hashAgentToken(token) }, clock);
    store.updateAgentSessionIds(row.id, { sessionId: `session-${serial}`, paneId: 'pane', workspaceId: `ws-${serial}` });
    store.setAgentSessionStatus(row.id, 'active', clock);
    tokens.set(row.id, token);
    return store.agentSession(row.id)!;
  };
  start('main', 'claude-opus', 'claude');
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: line => { logs.push(line); }, seats, accounts, seat: 'claude-opus',
    mainBackups: () => backups, mainBackupMetered: name => name === 'metered',
    claudeProbe: async () => probe, tokenStamp: () => 1,
    herdr: { async prompt(agent, text) { prompts.push({ agent, text }); }, async getAgent() { return { pane_id: 'pane', agent_status: 'idle' }; } },
    sessions: {
      async ensure(logical = 'main') {
        let session = store.currentAgentSession(logical);
        if (!session) {
          const task = logical === 'main' ? undefined : store.agentTask(Number(logical.slice(5)))!;
          session = task ? start(logical, task.seat, task.kind as 'claude' | 'codex') : start('main', 'claude-opus', 'claude');
        }
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session: AgentSession) { store.setAgentSessionStatus(session.id, 'ended', clock); },
      async restart() { return true; },
    } });
  t.after(async () => { router.close(); await router.drain(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  const spool = join(home, 'agent', 'spool');
  const hook = (logical: string, event: string, payload: Record<string, unknown>) => {
    const session = store.currentAgentSession(logical)!;
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(5, '0')}.json`), JSON.stringify({
      v: 1, event, token: tokens.get(session.id), receivedAt: clock, payload: { session_id: session.sessionId, ...payload } }), { mode: 0o600 });
    router.ingest();
  };
  const confirm = (logical: string, id: string) => hook(logical, 'UserPromptSubmit', { prompt: submitted(store, logical, store.inFlightAgentRequests(logical).map(r => r.content).join('\n\n')), prompt_id: id });
  // The turn as Claude Code writes it: the prompt and each tool call with its result.
  const transcript = (promptId: string, calls: { name: string; input: Record<string, unknown> }[]) => {
    const path = join(home, `t-${promptId}.jsonl`);
    const lines: unknown[] = [{ type: 'user', promptId, message: { role: 'user', content: 'the prompt' } }];
    calls.forEach((call, i) => {
      lines.push({ type: 'assistant', message: { id: `m${i}`, content: [{ type: 'tool_use', id: `tu${i}`, name: call.name, input: call.input }] } });
      lines.push({ type: 'user', promptId, message: { content: [{ type: 'tool_result', tool_use_id: `tu${i}`, content: 'ok' }] } });
    });
    writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
    return path;
  };
  const task = (seat = 'claude-opus', kind: 'claude' | 'codex' = 'claude') => store.createAgentTask({ seat, title: '修登录页', cwd: home, kind, model: seats[seat]!.model ?? null, effort: 'low', outlet: `channel:${HOME}` },
    id => taskPrompt(id, '把登录页改好'), clock);
  const pump = async () => { await router.pump(); await new Promise(resolve => setImmediate(resolve)); await router.drain(); };
  const question = (id: number) => {
    const row = store.db.prepare('SELECT id FROM agent_questions WHERE logical=? ORDER BY rowid DESC LIMIT 1').get(taskLogical(id));
    return row ? store.agentQuestion(String(row.id)) : undefined;
  };
  const answer = (id: number, choice: number | string) => {
    const q = question(id)!;
    assert.ok(store.answerQuestion(q.id, 0, clock, 'app', () => typeof choice === 'number' ? { selected: [choice], done: true } : { selected: [], done: true, text: choice }));
  };
  const statuses = (id: number) => store.db.prepare('SELECT status FROM agent_requests WHERE logical=? ORDER BY createdAt').all(taskLogical(id)).map(row => String(row.status));
  const sentTo = (id: number) => prompts.filter(p => p.agent.startsWith(`heya-task-${id}-`)).map(p => withoutMarker(p.text));
  return { store, router, hook, confirm, transcript, task, pump, question, answer, statuses, sentTo, logs, prompts,
    advance: (ms: number) => { clock += ms; }, now: () => clock, setProbe: (value: typeof probe) => { probe = value; } };
}

// A Claude task that edited a file, then ran out of quota.
async function actedThenQuota(f: ReturnType<typeof fixture>, seat = 'claude-opus') {
  const one = f.task(seat);
  await f.pump();
  f.confirm(taskLogical(one.id), 'a1');
  f.hook(taskLogical(one.id), 'StopFailure', { error: 'rate_limit', last_assistant_message: `You've hit your usage limit ${FAKE_KEY}`, prompt_id: 'a1',
    transcript_path: f.transcript('a1', [{ name: 'Read', input: { file_path: '/x/a.ts' } }, { name: 'Edit', input: { file_path: '/x/login.ts' } }]) });
  return one;
}

test('a Claude task that had acted stops: not moved, not sent again; a card in the task says what it did and what is not known', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  assert.equal(f.store.agentTask(one.id)!.seat, 'claude-opus', 'not moved to the backup');
  assert.equal(f.store.agentTask(one.id)!.status, 'idle');
  assert.deepEqual(f.statuses(one.id), ['uncertain']);
  assert.ok(readStop(f.store, one.id));
  await f.pump();
  const q = f.question(one.id)!;
  assert.equal(q.status, 'pending');
  const text = q.questions[0]!.question;
  assert.match(text, /Claude 订阅额度用完了/);
  assert.match(text, /login\.ts/);
  assert.match(text, /不确定的：/);
  assert.match(text, /恢复时间未知/);
  assert.ok(!text.includes(FAKE_KEY), 'the key in the error never reaches the card');
  assert.deepEqual(q.questions[0]!.options.map(o => o.label), ['换个模型继续这个任务', '这次用按量付费的 Kimi 按量（需要你确认）', 'Claude 恢复后自动继续']);
  // Heya's own card: a daemon restart (which voids the questions hooks wait on) keeps it.
  f.store.voidAgentQuestions();
  assert.equal(f.store.agentQuestion(q.id)!.status, 'pending');
  // Nothing goes out while it waits.
  const before = f.sentTo(one.id).length;
  await f.pump();
  assert.equal(f.sentTo(one.id).length, before);
});

test('a task that had not acted still goes to the free private backup and is answered again, as before', async t => {
  const f = fixture(t);
  const one = f.task();
  await f.pump();
  f.confirm(taskLogical(one.id), 'a1');
  f.hook(taskLogical(one.id), 'StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your usage limit", prompt_id: 'a1',
    transcript_path: f.transcript('a1', [{ name: 'Grep', input: { pattern: 'x' } }]) });
  assert.equal(f.store.agentTask(one.id)!.seat, 'codex');
  assert.deepEqual(f.statuses(one.id), ['queued']);
  assert.equal(readStop(f.store, one.id), undefined);
});

test('"once Claude is back": waits for the probe, then the message goes back in with words saying it is not new', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  await f.pump();
  f.answer(one.id, 2);
  await f.pump();
  assert.equal(readStop(f.store, one.id)?.waiting, 'recover');
  assert.deepEqual(f.statuses(one.id), ['uncertain'], 'still waiting while Claude is out');
  f.setProbe('ok'); f.advance(11 * 60_000);
  await f.pump(); await f.pump(); await f.pump();
  assert.equal(f.store.claudeAlert(), undefined);
  assert.equal(readStop(f.store, one.id), undefined);
  const last = f.sentTo(one.id).at(-1)!;
  assert.match(last, /\[Heya 接着做\]/);
  assert.match(last, /login\.ts/);
  assert.match(last, /做完的别再做一遍/);
  assert.match(last, /把登录页改好/);
});

test('"another model": the owner switches in Heya, and that carries on; a locked task offers neither switch nor metered', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  await f.pump();
  f.answer(one.id, 0);
  await f.pump();
  assert.equal(readStop(f.store, one.id)?.waiting, 'switch');
  f.store.setAgentTaskOptions(one.id, { seat: 'codex', kind: 'codex', model: 'gpt-6.1-sol', effort: 'medium' });
  await f.pump();
  assert.equal(readStop(f.store, one.id), undefined);
  assert.notEqual(f.statuses(one.id)[0], 'uncertain', 'the failed message goes back in');
  assert.ok(f.logs.some(line => line.includes('"resume:switched"')));

  const two = f.task();
  setTaskLock(f.store.db, two.id, { makers: ['anthropic'] }, f.now());
  await f.pump();
  f.confirm(taskLogical(two.id), 'b1');
  f.hook(taskLogical(two.id), 'StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your usage limit", prompt_id: 'b1',
    transcript_path: f.transcript('b1', [{ name: 'Bash', input: { command: 'npm test' } }]) });
  await f.pump();
  assert.deepEqual(f.question(two.id)!.questions[0]!.options.map(o => o.label), ['Claude 恢复后自动继续']);
});

test('a used-up quota does not carry on on another sign-in of the same provider ; another provider does', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  await f.pump();
  assert.match(f.question(one.id)!.questions[0]!.options[0]!.description ?? '', /同一家的另一个号不行/);
  assert.deepEqual(readStop(f.store, one.id)!.blocked, ['claude-alt'], 'Heya greys it in its menu ');
  f.store.setAgentTaskOptions(one.id, { seat: 'claude-alt', kind: 'claude', model: 'claude-opus-5-5', effort: 'low' });
  await f.pump(); await f.pump();
  assert.ok(readStop(f.store, one.id), 'still stopped');
  assert.deepEqual(f.statuses(one.id), ['uncertain']);
  assert.equal(f.logs.filter(line => line.includes('"same-provider"')).length, 1, 'told once');
  f.store.setAgentTaskOptions(one.id, { seat: 'codex', kind: 'codex', model: 'gpt-6.1-sol', effort: 'medium' });
  await f.pump();
  assert.equal(readStop(f.store, one.id), undefined);
  assert.ok(f.logs.some(line => line.includes('"resume:switched"')));
});

test('"metered this once": the task moves to the named backup with its yes kept for this task, and carries on', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  await f.pump();
  f.answer(one.id, 1);
  await f.pump();
  assert.equal(f.store.agentTask(one.id)!.seat, 'metered');
  assert.equal(readStop(f.store, one.id), undefined);
  assert.ok(f.logs.some(line => line.includes('"resume:metered"')));
});

test('new words to a stopped task end the stop: they go out, what failed is not sent again', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  await f.pump();
  f.advance(1000);
  f.store.sendAgentTask(one.id, '先别管了，改做注册页', f.now());
  await f.pump(); await f.pump();
  assert.equal(readStop(f.store, one.id), undefined);
  assert.equal(f.question(one.id)!.status, 'ended');
  assert.equal(f.statuses(one.id)[0], 'uncertain');
  assert.match(f.sentTo(one.id).at(-1)!, /改做注册页/);
  assert.ok(!f.sentTo(one.id).at(-1)!.includes('[Heya 接着做]'));
});

test('no choice in a day: the task waits no longer, and the owner is told the failed message is not redone', async t => {
  const f = fixture(t);
  const one = await actedThenQuota(f);
  await f.pump();
  f.advance(STOP_TTL_MS + 1);
  await f.pump();
  assert.equal(readStop(f.store, one.id), undefined);
  assert.deepEqual(f.statuses(one.id), ['uncertain']);
  assert.ok(f.logs.some(line => line.includes('"expired"')));
});

test('an API key out of balance stops even before acting, with no "once back" (nothing says when) and a retry', async t => {
  const f = fixture(t, []);
  const one = f.task('metered');
  await f.pump();
  f.confirm(taskLogical(one.id), 'k1');
  f.hook(taskLogical(one.id), 'StopFailure', { error: 'billing_error', last_assistant_message: 'API Error: 402 Insufficient Balance', prompt_id: 'k1',
    transcript_path: f.transcript('k1', []) });
  assert.equal(f.store.claudeAlert(), undefined, 'a key is no Claude alert');
  const stop = readStop(f.store, one.id)!;
  assert.deepEqual(stop.fault, { kind: 'quota', source: 'api' });
  await f.pump();
  assert.deepEqual(f.question(one.id)!.questions[0]!.options.map(o => o.label), ['换个模型继续这个任务', '再试一次']);
  f.answer(one.id, 1);
  await f.pump();
  assert.equal(readStop(f.store, one.id), undefined);
  assert.match(f.sentTo(one.id).at(-1)!, /\[Heya 接着做\][\s\S]*上次还没开始动手/);
});

test('a Codex task that lost its sign-in stops (from its rollout): the card offers another model or "signed in, continue"', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-task-stop-codex-')));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const now = 10 * HOUR;
  const task = store.createAgentTask({ seat: 'codex', title: 'x', cwd: home, kind: 'codex', model: 'gpt-6.1-sol', effort: 'low', outlet: `channel:${HOME}` }, id => taskPrompt(id, '做 x'), now);
  const batch = store.queuedAgentRequests(taskLogical(task.id));
  for (const r of batch) store.db.prepare("UPDATE agent_requests SET status='sent',batchId='b1',promptId='turn-1' WHERE requestId=?").run(r.requestId);
  const sent = batch.map(r => store.agentRequest(r.requestId)!);
  const path = join(home, 'rollout-2026-11-22T10-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee.jsonl');
  writeFileSync(path, [
    { type: 'session_meta', payload: { id: '0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee', originator: 'codex_cli_rs' } },
    { type: 'event_msg', timestamp: new Date(now - 120_000).toISOString(), payload: { type: 'task_complete', turn_id: 'turn-1', last_agent_message: null,
      error: { message: 'Your access token could not be refreshed. Please sign in again.', codex_error_info: 'unauthorized' } } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
  const outcome = turnOutcome(path, { promptId: 'turn-1', prompt: '' }, now);
  assert.equal(outcome.state, 'failed');
  assert.ok(settleTurn(store, home, { id: 1, sessionId: 's' }, sent, outcome, now));
  const stop = readStop(store, task.id)!;
  assert.deepEqual(stop.fault, { kind: 'auth', source: 'codex' });
  assert.equal(stop.acted, true);
  const card = stopQuestion(stop, { switch: true }, now);
  assert.deepEqual(card.options, ['换个模型继续这个任务', '我登录好了，继续']);
  assert.match(card.question, /不确定做到哪一步/);
  assert.match(card.question, /重新登录/);
});

test('the card: a Codex quota with its own reset time waits for it; without one it says unknown; typed words count only when plain', () => {
  const now = 1_000_000;
  const base: TaskStop = { id: 's', task: 1, requestIds: [], seat: 'codex', fault: { kind: 'quota', source: 'codex', resetAt: now + HOUR }, acted: true,
    calls: [], unsure: [], detail: '', preview: 'x', destination: 'd', at: now };
  const timed = stopQuestion(base, { switch: true }, now);
  assert.deepEqual(timed.actions, ['switch', 'recover']);
  assert.match(timed.question, /预计 .* 恢复/);
  const unknown = stopQuestion({ ...base, fault: { kind: 'quota', source: 'codex' } }, { switch: true }, now);
  assert.deepEqual(unknown.actions, ['switch', 'continue']);
  assert.match(unknown.question, /恢复时间未知/);
  const actions = { actions: ['switch', 'recover'] as TaskStop['actions'] };
  assert.equal(stopChoice(actions, { selected: [1] }), 'recover');
  assert.equal(stopChoice(actions, { selected: [], text: '继续' }), 'recover');
  assert.equal(stopChoice(actions, { selected: [], text: '换个模型吧' }), 'switch');
  assert.equal(stopChoice(actions, { selected: [], text: '你看着办，不过别花钱' }), undefined);
});

// The review's scenarios, on the stop's own functions and an in-memory store.
function reviewed(kind: 'other' | 'quota' = 'other', same = false) {
  const store = new Store(':memory:');
  let now = 1000;
  const task = store.createAgentTask({ title: 'x', cwd: '/nonexistent', kind: 'codex', seat: 'a', model: null, effort: null, outlet: 'channel:x' }, () => '旧操作', now);
  const logical = taskLogical(task.id), batch = store.queuedAgentRequests(logical);
  const deps = { store, now: () => now, log: () => {}, canSwitch: () => true, meteredBackup: () => undefined, switchMetered: () => undefined, sameProvider: () => same, sameProviderSeats: () => same ? ['b'] : [] };
  return { store, task, logical, deps, day: () => { now += STOP_TTL_MS + 1; },
    stop() {
      store.prepare("UPDATE agent_requests SET status='uncertain' WHERE logical=?").run(logical);
      stopTask(store, task.id, batch, 'a', { kind, source: 'codex' }, { acted: true, calls: [], unsure: [] }, '', 'f', now);
      settleTaskStops(deps);
    },
    switchSeat() { store.setAgentTaskOptions(task.id, { seat: 'b', kind: 'codex', model: null, effort: null }); } };
}

test('review A: a switch and new words while stopped: the new words win, the old message is not done again', t => {
  const f = reviewed();
  t.after(() => f.store.close());
  f.stop();
  f.store.sendAgentTask(f.task.id, '取消旧操作，改做别的', 1001);
  f.switchSeat();
  settleTaskStops(f.deps);
  assert.equal(readStop(f.store, f.task.id), undefined);
  assert.deepEqual(f.store.queuedAgentRequests(f.logical).map(r => r.content.includes('[Heya 接着做]')), [false]);
});

test('review B: after a refused switch to the same provider, new words still end the stop, and so does a day with none', t => {
  const f = reviewed('quota', true);
  t.after(() => f.store.close());
  f.stop();
  f.switchSeat();
  f.store.sendAgentTask(f.task.id, '处理新问题', 1001);
  settleTaskStops(f.deps);
  assert.equal(readStop(f.store, f.task.id), undefined, 'new words end it');
  assert.equal(f.store.queuedAgentRequests(f.logical).length, 1);

  const g = reviewed('quota', true);
  t.after(() => g.store.close());
  g.stop();
  g.switchSeat();
  settleTaskStops(g.deps);
  const stop = readStop(g.store, g.task.id)!;
  assert.equal(stop.refusedSeat, 'b', 'the refusal is told once and kept');
  g.day();
  settleTaskStops(g.deps);
  assert.equal(readStop(g.store, g.task.id), undefined, 'a day with no choice ends it');
  assert.equal(g.store.agentQuestion(stop.question!)!.status, 'expired');
});

test('review C: a Codex failure nobody can name keeps the provider words on the card', t => {
  const f = reviewed();
  t.after(() => f.store.close());
  f.store.prepare("UPDATE agent_requests SET status='sent',batchId='b',promptId='p' WHERE logical=?").run(f.logical);
  settleTurn(f.store, '/nonexistent', { id: 1, sessionId: 's' }, f.store.inFlightAgentRequests(f.logical),
    { state: 'failed', text: 'report', reply: '', fault: { kind: 'other', source: 'codex' }, detail: `UPSTREAM_SENTINEL: service overloaded ${FAKE_KEY}` }, 1000);
  settleTaskStops(f.deps);
  const stop = readStop(f.store, f.task.id)!;
  const card = f.store.agentQuestion(stop.question!)!.questions[0]!.question;
  assert.match(card, /UPSTREAM_SENTINEL: service overloaded/);
  assert.ok(!card.includes(FAKE_KEY), 'redacted');
});

// Re-review: every way of carrying on keeps, not only the switch itself.
function sameProviderStop(source: 'codex' | 'claude') {
  const store = new Store(':memory:'), logs: string[] = [];
  const seats = { a: { adapter: 'codex', account: 'one', label: 'A', cost: 'subscription' }, b: { adapter: 'codex', account: 'two', label: 'B', cost: 'subscription' } } as never;
  const task = store.createAgentTask({ title: 'x', cwd: '/nonexistent', kind: 'codex', seat: 'a', model: null, effort: null, outlet: 'channel:x' }, () => '旧操作', 1000);
  const logical = taskLogical(task.id), batch = store.queuedAgentRequests(logical);
  store.prepare("UPDATE agent_requests SET status='uncertain' WHERE logical=?").run(logical);
  stopTask(store, task.id, batch, 'a', { kind: 'quota', source }, { acted: true, calls: [], unsure: [] }, '', 'f', 1000);
  const deps = taskStopDeps({ store, now: () => 1000, log: line => { logs.push(JSON.parse(line).result); }, seats, accounts: { one: { kind: 'codex' }, two: { kind: 'codex' } } as never });
  settleTaskStops(deps);
  const pick = (action: string) => {
    const stop = readStop(store, task.id)!;
    assert.ok(store.answerQuestion(stop.question!, 0, 1000, 'app', () => ({ selected: [stop.actions!.indexOf(action as never)], done: true })));
  };
  const resumed = () => store.queuedAgentRequests(logical).filter(r => r.content.includes('[Heya 接着做]')).length;
  return { store, task, deps, logs, pick, resumed, seat: (name: string) => store.setAgentTaskOptions(task.id, { seat: name, kind: 'codex', model: null, effort: null }) };
}

test('re-review: "try again" on another sign-in of the same provider does not carry on; back on the first one it does', t => {
  const f = sameProviderStop('codex');
  t.after(() => f.store.close());
  f.seat('b');
  settleTaskStops(f.deps);
  f.pick('continue');
  settleTaskStops(f.deps);
  assert.equal(f.resumed(), 0, 'the old message is not handed to the other sign-in');
  assert.ok(readStop(f.store, f.task.id), 'still stopped');
  assert.ok(f.logs.includes('resume-refused:continue'));
  settleTaskStops(f.deps);
  assert.ok(readStop(f.store, f.task.id)!.question, 'a new card asks again');
  f.seat('a');
  settleTaskStops(f.deps);
  f.pick('continue');
  settleTaskStops(f.deps);
  assert.equal(f.resumed(), 1);
  assert.equal(readStop(f.store, f.task.id), undefined);
});

test('re-review: "once Claude is back" while on another sign-in of the same provider does not carry on there', t => {
  const f = sameProviderStop('claude');
  t.after(() => f.store.close());
  f.seat('b');
  settleTaskStops(f.deps);
  f.pick('recover');
  settleTaskStops(f.deps);
  assert.equal(f.store.claudeAlert(), undefined, 'Claude counts as back');
  settleTaskStops(f.deps);
  assert.equal(f.resumed(), 0);
  assert.ok(readStop(f.store, f.task.id));
  assert.ok(f.logs.includes('resume-refused:recovered'));
});

test('re-review: a Codex task that stops says in its failure notice that it waits for the owner', t => {
  const f = reviewed();
  t.after(() => f.store.close());
  f.store.prepare("UPDATE agent_requests SET status='sent',batchId='b',promptId='p' WHERE logical=?").run(f.logical);
  settleTurn(f.store, '/nonexistent', { id: 1, sessionId: 's' }, f.store.inFlightAgentRequests(f.logical),
    { state: 'failed', text: 'Heya 这一轮因为 API 出错中断，未完成，没有自动重做。', reply: '', fault: { kind: 'other', source: 'codex' }, detail: 'x' }, 1000);
  const report = f.store.db.prepare("SELECT content FROM agent_requests WHERE logical='main' ORDER BY createdAt DESC LIMIT 1").get() as { content?: string } | undefined;
  const all = JSON.stringify(f.store.db.prepare('SELECT * FROM agent_requests').all()) + JSON.stringify(f.store.db.prepare('SELECT * FROM outbox').all());
  assert.match(report?.content ?? all, /停下来等你选怎么办/);
});

// a task stopped for a fault notes it on its seat, for the 号's 「上次使用时发现」.
// It is the seat the turn went in on (the request's turnSeat), not the task's seat now: here the task moved to b.
test('a stopped task notes the fault on the seat its turn ran on', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const task = store.createAgentTask({ title: 'x', cwd: '/nonexistent', kind: 'codex', seat: 'a', model: null, effort: null, outlet: 'channel:x' }, () => '旧操作', 1000);
  const logical = taskLogical(task.id);
  const session = store.createAgentSession({ logical, seat: 'a', kind: 'codex', agentName: 'heya-task-a', cwd: '/tmp', tokenHash: hashAgentToken('fake-stop-seat') });
  const ids = store.queuedAgentRequests(logical).map(request => request.requestId);
  store.transitionAgentRequests(ids, 'sending', { batchId: 'b1', sessionRow: session.id }, 1000);
  store.transitionAgentRequests(ids, 'sent', undefined, 1000);
  store.setAgentTaskOptions(task.id, { seat: 'b', kind: 'codex', model: null, effort: null });
  stopTask(store, task.id, ids.map(id => store.agentRequest(id)!), 'b', { kind: 'quota', source: 'codex' }, { acted: true, calls: [], unsure: [] }, '', 'f', 1000);
  assert.deepEqual([...seatFaults(store, 1000)], [['a', { kind: 'quota', at: 1000 }]]);
});
