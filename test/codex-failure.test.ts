import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settleTurn, stopSource, turnOutcome } from '../src/agent/transcript.ts';
import { HANDOFF_OUTLET } from '../src/agent/rotation.ts';
import { taskErrorText, taskPresentation } from '../src/channels/app/tasks.ts';
import { Store, requestProvenance } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { ingestSpool } from '../src/agent/ingest.ts';
import { sayIn } from '../src/l10n/index.ts';
import { hashAgentToken } from '../src/agent/token.ts';

const NOW = Date.parse('2026-01-01T00:02:00Z');
const TOKEN = 'fake-codex-failure-hook-token';
const originalHome = process.env.HEYA_HOME, testHome = mkdtempSync(join(tmpdir(), 'heya-codex-failure-home-'));
process.env.HEYA_HOME = testHome;
test.after(() => {
  if (originalHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = originalHome;
  rmSync(testHome, { recursive: true, force: true });
});
const rateLimit = { message: 'exceeded retry limit, last status: 429 Too Many Requests',
  codex_error_info: { response_too_many_failed_attempts: { http_status_code: 429 } } };

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-codex-failure-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const path = join(home, 'rollout.jsonl');
  const outcome = (error: unknown = rateLimit, text: unknown = null, turn = 't1', now = NOW) => {
    writeFileSync(path, JSON.stringify({ timestamp: new Date(NOW - 70_000).toISOString(), type: 'event_msg',
      payload: { type: 'task_complete', turn_id: 't1', last_agent_message: text, error } }) + '\n');
    return turnOutcome(path, { promptId: turn, prompt: 'hello' }, now);
  };
  const task = store.createAgentTask({ title: '测试任务', cwd: home, kind: 'codex', model: null, effort: null, outlet: 'app:test' }, () => 'hello', NOW - 90_000);
  const logical = `task:${task.id}`;
  const session = store.createAgentSession({ logical, kind: 'codex', agentName: 'heya-test', cwd: home, tokenHash: hashAgentToken(TOKEN) }, NOW - 90_000);
  store.updateAgentSessionIds(session.id, { sessionId: 'session-test' });
  store.setAgentSessionStatus(session.id, 'active', NOW - 90_000);
  const sent = (id: string, turn = 't1') => {
    store.transitionAgentRequests([id], 'sending', { batchId: `batch-${turn}`, sessionRow: session.id }, NOW - 80_000);
    store.transitionAgentRequests([id], 'sent', undefined, NOW - 79_000);
    store.prepare('UPDATE agent_requests SET promptId=? WHERE requestId=?').run(turn, id);
    return [store.agentRequest(id)!];
  };
  const batch = sent(`${logical}:1`);
  const current = store.agentSession(session.id)!;
  const reports = () => store.prepare("SELECT requestId FROM agent_requests WHERE requestId LIKE 'task-report:%'").all()
    .map(row => store.agentRequest(String(row.requestId))!);
  const stop = (turn: string, reply: string) => {
    const spool = join(home, 'agent', 'spool');
    mkdirSync(spool, { recursive: true });
    writeFileSync(join(spool, 'late-stop.json'), JSON.stringify({ v: 1, event: 'Stop', token: TOKEN, receivedAt: NOW,
      payload: { session_id: 'session-test', turn_id: turn, last_assistant_message: reply } }));
    ingestSpool(home, store, { now: () => NOW, log: () => {}, defaultDestination: () => 'app:test' });
  };
  return { home, path, store, task, logical, session: current, batch, outcome, sent, reports, stop };
}

test('Codex failed task_complete reports the 429 instead of an empty success', t => {
  const f = fixture(t);
  const outcome = f.outcome();
  assert.equal(outcome.state, 'failed');
  assert.equal(settleTurn(f.store, f.home, f.session, f.batch, outcome, NOW), true);
  assert.equal(f.store.agentRequest(f.batch[0].requestId)!.status, 'uncertain');
  assert.equal(f.store.inFlightAgentRequests(f.logical).length, 0);
  assert.equal(f.store.queuedAgentRequests(f.logical).length, 0, 'no automatic retry');
  assert.equal(f.reports().length, 1);
  const report = f.reports()[0];
  const provenance = requestProvenance(report);
  assert.ok(provenance?.kind === 'task');
  assert.equal(provenance.event, 'error');
  assert.match(report.content, /429/);
  assert.doesNotMatch(report.content, /没有文字回复/);
  assert.match(taskErrorText(f.task.id, report.content), /429/);
  assert.equal(taskPresentation(f.store, f.store.agentTask(f.task.id)!, NOW, false).displayState, 'error');
  settleTurn(f.store, f.home, f.session, f.batch, outcome, NOW + 1);
  assert.equal(f.reports().length, 1, 'reconciliation replay is deduplicated');
  assert.ok(f.store.hasReply(stopSource('session-test', 't1', '')), 'late empty Stop uses the same key');
  f.stop('t1', '');
  assert.equal(f.reports().length, 1, 'a real late Stop cannot overwrite failure with an empty success');

  f.store.enqueueAgentRequest({ requestId: 'followup', logical: f.logical, destination: 'app:test', replyTo: f.logical, content: 'next' }, NOW + 2);
  const next = f.sent('followup', 't2');
  assert.equal(settleTurn(f.store, f.home, f.session, next, outcome, NOW + 3), true);
  assert.equal(f.reports().length, 2, 'the same error on a different turn is not suppressed');
  assert.equal(f.store.agentRequest('followup')!.status, 'uncertain');
  f.store.enqueueAgentRequest({ requestId: 'recovered', logical: f.logical, destination: 'app:test', replyTo: f.logical, content: 'next' }, NOW + 4);
  const recovered = f.sent('recovered', 't3');
  settleTurn(f.store, f.home, f.session, recovered, { state: 'complete', text: '完成了' }, NOW + 5);
  assert.equal(f.store.agentRequest('recovered')!.status, 'answered');
  assert.equal(taskPresentation(f.store, f.store.agentTask(f.task.id)!, NOW + 5, false).displayState, 'done');
});

test('Codex failure matching preserves age, turn ID, null error and normal completion', t => {
  const f = fixture(t);
  assert.deepEqual(f.outcome(rateLimit, null, 'other'), { state: 'unknown' });
  assert.deepEqual(f.outcome(rateLimit, null, 't1', NOW - 60_000), { state: 'unknown' });
  assert.deepEqual(f.outcome(null, 'answer'), { state: 'complete', text: 'answer' });
  assert.deepEqual(f.outcome(null, ''), { state: 'complete', text: '' });
  assert.equal(f.outcome({}, 'partial answer').state, 'failed', 'an error wins over partial text');
  assert.equal(f.outcome({ message: 'service unavailable' }).state, 'failed');
  writeFileSync(f.path, [
    { type: 'event_msg', timestamp: new Date(NOW - 80_000).toISOString(), payload: { type: 'task_complete', turn_id: 't0', error: rateLimit } },
    { type: 'event_msg', timestamp: new Date(NOW - 75_000).toISOString(), payload: { type: 'error', turn_id: 't1', message: 'retrying' } },
    { type: 'event_msg', timestamp: new Date(NOW - 70_000).toISOString(), payload: { type: 'task_complete', turn_id: 't1', error: null, last_agent_message: 'recovered' } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
  assert.deepEqual(turnOutcome(f.path, { promptId: 't1', prompt: 'hello' }, NOW), { state: 'complete', text: 'recovered' });
});

test('Codex failure details are redacted before truncation and errors without messages remain failures', t => {
  const f = fixture(t), secret = 'fake-private-value-for-codex-failure';
  rememberSecret(secret);
  const outcome = f.outcome({ message: 'x'.repeat(290) + secret + 'x'.repeat(900) });
  assert.equal(outcome.state, 'failed');
  assert.ok(!JSON.stringify(outcome).includes(secret.slice(0, 10)), 'do not leak a truncated credential');
  settleTurn(f.store, f.home, f.session, f.batch, outcome, NOW);
  assert.ok(f.reports()[0].content.length < 1000, 'bounded error report');
  assert.equal(f.outcome({ codex_error_info: 'stream_disconnected' }).state, 'failed');
  assert.equal(f.outcome('unknown shape').state, 'failed');
});

test('Codex failure during handoff or an interrupted turn does not send a report', t => {
  const f = fixture(t);
  f.store.prepare('UPDATE agent_requests SET destination=? WHERE requestId=?').run(HANDOFF_OUTLET, f.batch[0].requestId);
  settleTurn(f.store, f.home, f.session, [f.store.agentRequest(f.batch[0].requestId)!], f.outcome(rateLimit, 'partial summary'), NOW);
  assert.equal(f.reports().length, 0);
  assert.equal(f.store.latestAgentHandoff(f.logical), undefined);
  assert.equal(f.store.agentRequest(f.batch[0].requestId)!.status, 'uncertain');
  const g = fixture(t);
  g.store.interruptAgentTurn({ requestId: 'new-question', logical: g.logical, destination: 'app:test', replyTo: g.logical, content: 'new' }, g.batch[0].batchId!, NOW);
  settleTurn(g.store, g.home, g.session, g.batch, g.outcome(rateLimit, 'partial answer'), NOW + 1);
  g.stop('t1', 'partial answer');
  assert.equal(g.reports().length, 0);
  assert.equal(g.store.agentRequest(g.batch[0].requestId)!.status, 'interrupted');
  assert.equal(g.store.agentRequest('new-question')!.status, 'queued');
});

test('Codex 主导回合拒绝联网搜索参数时提示账号设置，其他故障维持原提示', t => {
  const f = fixture(t);
  const hint = sayIn('zh-Hans').codexRelayWebSearchUnsupported;
  const outcome = f.outcome({ message: 'HTTP 400: web_search_options: Extra inputs are not permitted' });
  assert.equal(outcome.state, 'failed');
  assert.ok(outcome.state === 'failed' && outcome.text.includes(hint));
  const unrelated = f.outcome({ message: 'web_search_options: The value must be an object' });
  assert.ok(unrelated.state === 'failed' && !unrelated.text.includes(hint));
});
