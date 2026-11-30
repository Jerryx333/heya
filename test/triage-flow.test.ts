import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildGuard, matchGuard } from '../src/agent/guard.ts';
import { prepareTaskStart } from '../src/agent/tasks.ts';
import { Store } from '../src/store/index.ts';
import { marker, proposal, triageCursor, type NewProposal } from '../src/store/triage.ts';
import { validateTriage } from '../src/triage/config.ts';
import { GitHubSource, type GhRun } from '../src/triage/github.ts';
import { jevClassifier } from '../src/triage/jev.ts';
import { proposalCardText } from '../src/triage/proposals.ts';
import { proposeForTask } from '../src/triage/start.ts';
import type { RawEvent } from '../src/triage/types.ts';
import { TriageWatcher, type TriageDeps } from '../src/triage/watch.ts';
import { githubWriteLiteral, triageBoundary } from '../scripts/triage-boundary.ts';

const NOW = Date.UTC(2026, 10, 23, 8);
const FAKE_KEY = 'ghp_' + 'TestFakeToken1'.repeat(3);
const oid = 'author';
function item(repo: string, n: number, pr = false, author = oid) {
  return { number: n, title: `item ${n}`, body: FAKE_KEY, created_at: new Date(NOW).toISOString(),
    repository_url: `https://api.github.com/repos/Owner/${repo}`, user: { login: author, type: 'User' },
    ...(pr ? { pull_request: {} } : {}) };
}
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-triage-'));
  let store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  let at = NOW, requests = 0;
  const items: ReturnType<typeof item>[] = [], logs: string[] = [], calls: string[][] = [], comments: { body: string }[] = [];
  const runs: Record<string, unknown>[] = [];
  const reads: string[] = [];
  let latestRun: Record<string, unknown> | undefined, paused = false, cwdFails = false;
  let readStatus = 200, readHeaders: Record<string, string> = {};
  let writeStatus = 0;
  let offline = false, ciRepo = false, crash = false, committedCrash = false, noDraft = false, writeFails = false, missingWrite = false, nextStatus = 200, low = false, invalid = false, staleMeta = false;
  const gh: GhRun = async ([verb, path]) => {
    assert.equal(verb, 'api');
    reads.push(path);
    if (readStatus !== 200) return { status: readStatus, stdout: '{}', headers: readHeaders };
    if (offline) throw new Error(FAKE_KEY);
    const [endpoint] = path.split('?');
    let result: unknown;
    if (endpoint === 'search/issues') result = { items, total_count: items.length };
    else if (endpoint === 'user/repos') result = ciRepo ? [{ full_name: 'Owner/ci', owner: { login: 'Owner' }, pushed_at: new Date(at).toISOString() }] : [];
    else if (/^repos\/Owner\/[^/]+$/.test(endpoint)) result = { owner: { type: 'User', login: endpoint.endsWith('/other') ? 'Other' : 'Owner' },
      private: !endpoint.endsWith('/public') && !(staleMeta && endpoint.endsWith('/changed')), archived: false, fork: endpoint.endsWith('/fork') };
    else if (endpoint.endsWith('/jobs')) result = { jobs: [{ id: 1, conclusion: 'failure', name: 'test', steps: [{ name: 'unit', conclusion: 'failure' }] }] };
    else if (endpoint.endsWith('/logs')) return { status: 404, stdout: '', headers: {} };
    else if (endpoint.endsWith('/actions/runs')) {
      const created = new URLSearchParams(path.split('?')[1]).get('created');
      result = { workflow_runs: created ? runs.filter(row => Date.parse(String(row.created_at)) >= Date.parse(created.slice(2))) : runs };
    }
    else if (endpoint.includes('/actions/workflows/')) result = { workflow_runs: latestRun ? [latestRun] : runs };
    else if (endpoint.endsWith('/comments')) result = comments;
    else if (endpoint.includes('/pulls/')) result = { state: 'open', head: { sha: 'a'.repeat(40) } };
    else if (endpoint.includes('/issues/')) result = { state: 'open' };
    else throw new Error('unexpected fixture path');
    return { status: 200, stdout: JSON.stringify(result), headers: {} };
  };
  const settings = validateTriage({ enabled: true, github: { owner: 'Owner', repos: { 'Owner/pr': { ownerAuthored: 'triage' } } } })!;
  const source = new GitHubSource({ gh, owner: 'Owner', now: () => at, ciActiveDays: 7 });
  const classify = jevClassifier({ key: () => FAKE_KEY, now: () => at, fetch: async (_url, options) => {
    requests++;
    const input = JSON.parse(String(options?.body));
    assert.equal(input.model, 'jev-latest');
    assert.equal(input.state.includes(FAKE_KEY), false);
    const state = JSON.parse(input.state);
    const choice = invalid ? 'wrong' : state.kind === 'pr' ? 'review' : state.title === 'item 90' ? 'reply_close' : 'fix';
    return new Response(JSON.stringify({ answers: { category: { choice, confidence: low ? 0.3 : 0.99 } } }), { status: nextStatus });
  } });
  const deps: TriageDeps = { store, source, classify, policy: settings.policy, cardTtlMs: 100_000,
    startTask: payload => {
      assert.equal(Object.hasOwn(payload, 'machine') || Object.hasOwn(payload, 'place'), false);
      const prepared = prepareTaskStart(payload, { defaultCwd: home, store, kinds: ['claude'], destination: () => 'app', now: () => at, poke: () => {} });
      if ('error' in prepared) return prepared;
      if (committedCrash) return { ...prepared, afterCommit: () => { throw new Error('simulated crash after commit'); } };
      if (!crash) return prepared;
      return { ...prepared, write: () => { prepared.write(); throw new Error('simulated write failure'); } };
    },
    sendToTask: (id, text) => store.sendAgentTask(id, text, at), draft: async () => noDraft ? undefined : 'Draft response', now: () => at, log: line => logs.push(line),
    paused: () => paused, cwd: async () => { if (cwdFails) throw new Error('clone failed'); return home; }, timezone: 'Asia/Jakarta', outlet: 'app', timeoutMs: 3000, pollSeconds: 60, ciPollSeconds: 180,
    gh: async args => {
      calls.push(args);
      if (writeStatus) return { status: writeStatus, stdout: `merge conflict ${FAKE_KEY}` };
      const text = args.at(-1);
      if (missingWrite) { missingWrite = false; throw new Error(FAKE_KEY); }
      if (text?.includes('<!--')) comments.push({ body: text });
      if (writeFails) throw new Error(FAKE_KEY);
      return { status: 0, stdout: '' };
    } };
  let watcher = new TriageWatcher(deps);
  return { get store() { return store; }, get watcher() { return watcher; }, deps, home, items, runs, logs, calls, comments, reads,
    paused: (value: boolean) => { paused = value; }, cwdFails: (value: boolean) => { cwdFails = value; },
    writeStatus: (value: number) => { writeStatus = value; }, latestRun: (value: Record<string, unknown>) => { latestRun = value; },
    readStatus: (value: number, headers = {}) => { readStatus = value; readHeaders = headers; },
    get requests() { return requests; }, at: () => at, advance: (ms: number) => { at += ms; }, ci: () => { ciRepo = true; },
    committedCrash: () => { committedCrash = true; }, noDraft: () => { noDraft = true; }, missingWrite: () => { missingWrite = true; },
    offline: (value: boolean) => { offline = value; }, crash: (value: boolean) => { crash = value; }, failWrite: () => { writeFails = true; },
    result: (status: number, confidence = true, valid = true) => { nextStatus = status; low = !confidence; invalid = !valid; },
    changeMeta: () => { staleMeta = true; },
    async restart() {
      await watcher.stop();
      store.close(); store = new Store(join(home, 'heya.db')); store.setEventOutlets({ ownerUserId: 'owner' });
      deps.store = store; watcher = new TriageWatcher(deps);
    },
    ticks: async (n = 2) => { for (let i = 0; i < n; i++) await watcher.tick(); },
  };
}

test('issue, owner-authored overridden PR and CI create tasks; reply draft appears in App approvals', async t => {
  const f = fixture(t);
  f.items.push(item('issues', 1), item('pr', 2, true, 'Owner'));
  f.ci();
  f.runs.push({ id: 42, workflow_id: 12, head_sha: 'a'.repeat(40), run_attempt: 1, created_at: new Date(NOW).toISOString(), conclusion: 'failure' });
  await f.ticks();
  assert.deepEqual(f.store.triageRecent(10).map(e => [e.kind, e.category, e.outcome?.kind]), [
    ['ci', 'fix', 'task'], ['pr', 'review', 'task'], ['issue', 'fix', 'task']]);
  for (const e of f.store.triageRecent(10)) {
    assert.equal(e.confidence, 0.99); assert.ok(e.jevMs! >= 0);
  }
  f.items.push(item('draft', 90));
  f.advance(60_000);
  await f.ticks();
  const [card] = f.store.appPending(f.at());
  assert.match((card.approval as { detail: string }).detail, /Draft response/);
  assert.equal(card.task, undefined);
  const issue = f.store.triageRecent(10).find(e => e.repo === 'Owner/issues')!;
  assert.equal(issue.outcome?.kind, 'task');
  if (issue.outcome?.kind !== 'task') throw new Error('missing task');
  const taskId = issue.outcome.taskId;
  assert.deepEqual(await proposeForTask(f.store, f.deps.source, { logical: 'task:999' }, { kind: 'merge', pr: 2 }, 9000, f.at, 'app'),
    { ok: false, error: 'triage-task-required' });
  assert.equal((await proposeForTask(f.store, f.deps.source, { logical: `task:${taskId}` }, { kind: 'merge', pr: 2, body: 'fix' }, 9000, f.at, 'app')).ok, true);
  assert.ok(f.store.appPending(f.at()).some(card => card.task === taskId));
  assert.equal(JSON.stringify([f.store.triageRecent(10), logsAndCards()]).includes(FAKE_KEY), false);
  function logsAndCards() { return [f.logs, f.store.appPending(f.at())]; }
});

test('offline cursor, overlap, CI reruns, restart and transactional rollback', async t => {
  const f = fixture(t);
  f.items.push(item('issues', 1));
  f.offline(true);
  f.advance(60_000);
  await f.ticks();
  assert.equal(triageCursor(f.store, 'search', f.at()).since, NOW);
  assert.equal(f.store.triageRecent(10).length, 0);
  assert.equal(JSON.stringify(f.logs).includes(FAKE_KEY), false);
  f.offline(false); f.crash(true); f.advance(180_000);
  f.ci();
  const run = { id: 42, workflow_id: 12, head_sha: 'a'.repeat(40), run_attempt: 1, created_at: new Date(NOW).toISOString(), conclusion: 'failure' };
  f.runs.push(run, { ...run, run_attempt: 2 }, { ...run, id: 43 });
  await f.ticks();
  assert.equal(f.store.agentTask(1), undefined);
  assert.equal(f.store.triageRecent(10).length, 2);
  assert.ok(f.store.triageRecent(10).every(e => e.state === 'classified' && e.taskAttempts === 1 && e.retryAt));
  f.crash(false); f.advance(180_000); await f.restart(); await f.ticks();
  assert.ok(f.store.triageRecent(10).every(e => e.outcome?.kind === 'task'));
  assert.ok(f.store.agentTask(1));
  assert.equal(f.store.triageRecent(10).length, 2);
  assert.equal(f.requests, 2);
});

for (const mode of ['http', 'auth', 'low', 'invalid', 'timeout'] as const) test(`Jev ${mode} follows its retry policy`, async t => {
  const f = fixture(t);
  f.items.push(item('issues', 1));
  if (mode === 'timeout') {
    f.deps.timeoutMs = 2;
    f.deps.classify = jevClassifier({ key: () => FAKE_KEY, now: f.at, fetch: async (_url, opts) => {
      await new Promise<void>(resolve => { setTimeout(resolve, 5); });
      opts?.signal?.throwIfAborted();
      throw new Error(FAKE_KEY);
    } });
  } else f.result(mode === 'auth' ? 401 : mode === 'http' ? 503 : 200, mode !== 'low', mode !== 'invalid');
  await f.ticks(); f.advance(60_000); await f.ticks(); f.advance(300_000); await f.ticks();
  const [e] = f.store.triageRecent(1);
  if (mode === 'auth') {
    assert.equal(f.requests, 1);
    assert.equal(f.store.readMetadata('triage:jev-auth'), NOW + 30 * 60_000);
    assert.equal(e.state, 'received');
    assert.equal(e.retryAt, NOW + 30 * 60_000);
    assert.equal(f.logs.filter(row => row.includes('circuit-open')).length, 1);
    return;
  }
  assert.equal(e.attempts, 3);
  assert.equal(e.category, null);
  assert.equal(e.outcome?.kind, 'card');
  assert.equal(f.store.agentTask(1), undefined);
});

test('live scope wins and task/Jev budgets defer work', async t => {
  const f = fixture(t);
  f.items.push(item('fork', 1), item('other', 2), item('mine', 3, false, 'owner'), item('bot', 4, false, 'robot[bot]'),
    item('public', 5), item('changed', 6), item('a', 7), item('a', 8), item('b', 9), item('c', 10), item('d', 11));
  await f.ticks(1); f.changeMeta(); await f.ticks(1);
  const rows = () => f.store.triageRecent(20).reverse();
  assert.ok(rows().slice(0, 4).every(e => e.outcome?.kind === 'ignored'));
  assert.ok(rows().slice(4, 6).every(e => e.outcome?.kind === 'card'));
  assert.deepEqual(rows().slice(6).map(e => e.state), ['done', 'held', 'done', 'done', 'held']);
  f.advance(3_600_001); await f.ticks(3);
  assert.ok(rows().slice(6).every(e => e.outcome?.kind === 'task'));
  f.deps.policy.limits.jevPerHour = 1;
  f.store.triageJevCall(f.at(), 5, true);
  f.items.push(item('new', 12));
  const before = f.requests;
  f.advance(60_000); await f.ticks();
  assert.equal(f.requests, before);
});

test('approval deny, expire, allow once, trial and crash reconciliation', async t => {
  const f = fixture(t);
  const raw = { source: 'github', kind: 'issue', key: 'issue:owner/x#1', repo: 'Owner/x', url: 'https://github.com/Owner/x/issues/1',
    title: 'issue', body: '', author: 'someone', authorIsBot: false, repoPrivate: true, repoFork: false, repoOwner: 'Owner', occurredAt: NOW } satisfies RawEvent;
  f.store.triageReceive([raw], 'trial', { since: NOW }, NOW);
  const [e] = f.store.triageRecent(1);
  f.store.triageAdvance(e.id, 'received', { state: 'done' }, NOW);
  const card = (trial = false) => {
    const p: NewProposal = { eventId: e.id, kind: 'reply', args: { repo: e.repo, number: 1, body: 'Safe draft' }, trial };
    return f.store.proposalCreate(p, proposalCardText(p, e), 100_000, f.at(), 'app');
  };
  const answer = (id: string, decision: 'approve' | 'reject') => f.store.decideApproval(id, decision, 'owner', 'owner', f.at());
  const denied = card(); answer(denied.approvalId, 'reject'); await f.ticks();
  assert.equal(proposal(f.store, denied.id)?.state, 'rejected');
  const expired = card(); f.advance(100_001); await f.ticks();
  assert.equal(proposal(f.store, expired.id)?.state, 'expired');
  const trial = card(true); answer(trial.approvalId, 'approve'); await f.ticks();
  assert.equal(proposal(f.store, trial.id)?.state, 'executed');
  assert.equal(f.calls.length, 0);
  const allowed = card(); assert.equal(answer(allowed.approvalId, 'approve'), true); assert.equal(answer(allowed.approvalId, 'approve'), false);
  await f.ticks(3); assert.equal(f.calls.length, 1);
  assert.equal(proposal(f.store, allowed.id)?.state, 'executed');
  f.failWrite();
  const interrupted = card(); answer(interrupted.approvalId, 'approve'); await f.ticks(1);
  assert.equal(proposal(f.store, interrupted.id)?.state, 'uncertain');
  assert.ok(f.comments.at(-1)?.body.endsWith(marker(interrupted.id, 0)));
  await f.restart(); await f.ticks();
  assert.equal(proposal(f.store, interrupted.id)?.state, 'uncertain');
  f.advance(60_000); await f.ticks();
  assert.equal(proposal(f.store, interrupted.id)?.state, 'executed');
  assert.equal(f.calls.length, 2);
});

test('crash after task commit keeps the task and does not reopen it', async t => {
  const f = fixture(t);
  f.items.push(item('issues', 1));
  f.committedCrash();
  await f.ticks();
  const [event] = f.store.triageRecent(1);
  assert.equal(event.outcome?.kind, 'task');
  // Persist a claim with the task already committed to exercise in-doubt recovery.
  f.store.prepare("UPDATE triage_events SET state='claimed',outcome=NULL WHERE id=?").run(event.id);
  await f.restart();
  await f.ticks();
  assert.deepEqual(f.store.triageRecent(1)[0].outcome, event.outcome);
  assert.ok(f.store.agentTask(1));
  assert.equal(f.store.agentTask(2), undefined);
});

test('without a draft, the owner can close an issue without posting a comment', async t => {
  const f = fixture(t);
  f.noDraft();
  f.items.push(item('draft', 90));
  await f.ticks();
  const [card] = f.store.appPending(f.at());
  const q = f.store.agentQuestion(card.id)!;
  assert.deepEqual(q.questions[0].options.map(option => option.label), ['开任务处理', '关闭', '略过']);
  assert.equal(f.store.answerAppQuestion(q.id, 0, { selected: [1] }, f.at()), true);
  await f.ticks(2);
  assert.deepEqual(f.calls, [['issue', 'close', '90', '--repo', 'Owner/draft']]);
  assert.deepEqual(f.comments, []);
});

test('reconcile resumes a proven missing comment once under the original approval', async t => {
  const f = fixture(t);
  f.items.push(item('draft', 90));
  await f.ticks();
  const [card] = f.store.appPending(f.at());
  f.missingWrite();
  assert.equal(f.store.decideApproval(card.id, 'approve', 'owner', 'owner', f.at()), true);
  await f.ticks(1);
  assert.equal(f.comments.length, 0);
  await f.restart();
  f.advance(60_000); await f.ticks(2);
  assert.deepEqual(f.calls.map(call => call.slice(0, 2)), [['issue', 'comment'], ['issue', 'comment'], ['issue', 'close']]);
  assert.equal(f.comments.length, 1);
  assert.equal(f.store.appPending(f.at()).length, 0);
});

test('guard normalizes equivalent GitHub writes and recognizes explicit reads', () => {
  const guard = buildGuard({}, [], 1000);
  for (const command of ['env FOO=1 /opt/bin/gh issue "edit" 1', 'gh -R Owner/x pr merge 1', 'gh api /path -XPOST',
    'gh api --method=PATCH /path', 'gh api /path -X DELETE', 'gh api /path -Fcount=1', 'gh api /path --raw-field x=1', 'gh api /path --method PUT'])
    assert.equal(matchGuard(guard, 'Bash', { command })?.id, 'github-write', command);
  for (const command of ['gh pr view 1', 'gh api /path', 'gh api /path -X GET -f k=v', 'echo gh pr merge 1'])
    assert.equal(matchGuard(guard, 'Bash', { command }), undefined, command);
  for (const sample of ["'gh issue edit 1'", "['pr', 'merge', '1']", "['api', '/path', '-X', 'POST']"])
    assert.equal(githubWriteLiteral(sample), true, sample);
  assert.deepEqual(triageBoundary(), []);
});


async function approvedProposal(t: TestContext, kind: 'merge' | 'open-task') {
  const f = fixture(t);
  f.items.push(item('issues', 1));
  await f.ticks();
  const [e] = f.store.triageRecent(1);
  const p = f.store.proposalCreate({ eventId: e.id, kind, trial: false, args: {
    repo: e.repo, number: 1, ...(kind === 'merge' ? { headSha: 'a'.repeat(40) } : { role: 'fix' as const }),
  } }, { title: 't', body: 'b' }, 7 * 86_400_000, f.at(), 'app');
  assert.equal(f.store.decideApproval(p.approvalId, 'approve', 'owner', 'owner', f.at()), true);
  f.reads.length = 0;
  return { f, p };
}

test('t1: a nonzero GitHub write fails once and shows a redacted card', async t => {
  const { f, p } = await approvedProposal(t, 'merge');
  f.writeStatus(1);
  for (let i = 0; i < 30; i++) { await f.ticks(1); f.advance(1000); }
  const state = proposal(f.store, p.id)?.state;
  t.diagnostic(`30 秒内 gh 写调用次数 ${f.calls.length}，提议 ${state}`);
  assert.equal(f.calls.length, 1);
  assert.equal(state, 'failed');
  assert.equal(f.store.prepare('SELECT state FROM triage_publish_steps WHERE proposalId=?').get(p.id)?.state, 'failed');
  const cards = JSON.stringify(f.store.appPending(f.at()));
  assert.match(cards, /merge conflict/);
  assert.equal(cards.includes(FAKE_KEY), false);
});

test('t2: paused or over-quota approved task does not read GitHub', async t => {
  const { f, p } = await approvedProposal(t, 'open-task');
  f.paused(true);
  for (let i = 0; i < 60; i++) { await f.ticks(1); f.advance(1000); }
  f.paused(false);
  f.deps.policy.limits.tasksPerHour = 0;
  await f.ticks(5);
  const reads = f.reads.filter(path => path.startsWith('repos/')).length;
  t.diagnostic(`暂停及配额受限期间提议的 GitHub 读次数 ${reads}`);
  assert.equal(reads, 0);
  assert.equal(proposal(f.store, p.id)?.state, 'open');
});

test('t3: clone failure before commit retries and opens exactly one task', async t => {
  const f = fixture(t);
  f.items.push(item('issues', 1));
  f.cwdFails(true);
  await f.ticks(3);
  f.cwdFails(false);
  f.advance(60_000);
  await f.ticks(3);
  const [e] = f.store.triageRecent(1);
  t.diagnostic(`${e.state} ${JSON.stringify(e.outcome)}，任务数 ${Number(!!f.store.agentTask(1))}`);
  assert.equal(e.outcome?.kind, 'task');
  assert.ok(f.store.agentTask(1));
  assert.equal(f.store.agentTask(2), undefined);
});

function ciRun(created: number, updated = created) {
  return { id: 9, workflow_id: 3, head_sha: 'b'.repeat(40), run_attempt: 1, created_at: new Date(created).toISOString(),
    updated_at: new Date(updated).toISOString(), conclusion: 'failure' };
}

test('t4: CI failure is collected after a 15-minute run', async t => {
  const f = fixture(t);
  f.ci();
  await f.ticks(1);
  for (let i = 0; i < 5; i++) { f.advance(180_000); await f.ticks(1); }
  f.runs.push(ciRun(NOW, f.at()));
  f.advance(180_000);
  await f.ticks(4);
  const count = f.store.triageRecent(10).filter(e => e.kind === 'ci').length;
  t.diagnostic(`收到的 CI 事件数 ${count}`);
  assert.equal(count, 1);
});

test('t5: secondary rate limit honors Retry-After and search resumes', async t => {
  const f = fixture(t);
  f.readStatus(403, { 'retry-after': '120', 'x-ratelimit-remaining': '4000' });
  await f.ticks(1);
  const first = String(f.store.readMetadata('triage:search'));
  f.readStatus(200);
  f.items.push(item('issues', 1));
  f.advance(60_000); await f.ticks(1);
  assert.equal(f.store.triageRecent(10).length, 0);
  f.advance(60_000); await f.ticks(1);
  const count = f.store.triageRecent(10).length;
  t.diagnostic(`${first}，恢复后事件数 ${count}`);
  assert.match(first, /rate-limited/);
  assert.equal(count, 1);
});

test('t6: Jev auth circuit survives restart and closes after a successful probe', async t => {
  const f = fixture(t);
  f.items.push(item('issues', 1));
  f.result(401);
  await f.ticks(1);
  f.result(200);
  await f.restart();
  f.advance(20 * 60_000); await f.ticks(3);
  assert.equal(f.requests, 1);
  f.advance(10 * 60_000); await f.ticks(3);
  const [e] = f.store.triageRecent(1);
  t.diagnostic(`jev-auth ${f.store.readMetadata('triage:jev-auth')}，${e.category}/${e.outcome?.kind}`);
  assert.equal(f.requests, 2);
  assert.equal(e.outcome?.kind, 'task');
  assert.equal(f.store.readMetadata('triage:jev-auth'), false);
});

test('t7: CI rerun in progress waits and can still become a task', async t => {
  const f = fixture(t);
  f.ci();
  const run = ciRun(NOW);
  f.runs.push(run);
  await f.ticks(1);
  f.latestRun({ ...run, run_attempt: 2, conclusion: null, status: 'in_progress' });
  await f.ticks(3);
  const waiting = f.store.triageRecent(1)[0];
  f.latestRun({ ...run, run_attempt: 2 });
  f.advance(300_000); await f.ticks(3);
  const [e] = f.store.triageRecent(1);
  t.diagnostic(`重跑中 ${waiting.state}，再次失败后 ${e.state}/${e.outcome?.kind}`);
  assert.equal(waiting.state, 'classified');
  assert.ok(waiting.retryAt);
  assert.equal(e.outcome?.kind, 'task');
});

test('t9: GitHub guard covers additional writes and permits GraphQL reads', t => {
  const guard = buildGuard({}, [], 1000);
  const writes = ['pr edit', 'pr reopen', 'pr ready', 'issue reopen', 'issue delete', 'issue lock',
    'issue transfer', 'issue create', 'release create', 'repo delete'].map(cmd => `gh ${cmd} 5`);
  writes.push("gh api graphql -f query='mutation { x }'");
  const reads = ["gh api graphql -f query='query { viewer { login } }'",
    'gh api repos/o/r -f k=v -X GET', 'gh api repos/o/r -F k=v --method GET',
    `gh api graphql -f query='query mutation { search(query:"mutation") { mutation } }'`];
  const matches = (command: string) => matchGuard(guard, 'Bash', { command })?.id === 'github-write';
  const blocked = writes.filter(matches).length, allowed = reads.filter(command => !matches(command)).length;
  t.diagnostic(`拦截写命令 ${blocked}/${writes.length}，放行读命令 ${allowed}/${reads.length}`);
  assert.equal(blocked, writes.length);
  assert.equal(allowed, reads.length);
});

test('uncertain publication backs off across restart and never writes a third time', async t => {
  const { f, p } = await approvedProposal(t, 'merge');
  f.deps.gh = async args => {
    f.calls.push(args);
    throw new Error('missing GitHub response');
  };
  const read = f.deps.source.read.bind(f.deps.source);
  f.deps.source.read = (path, text) => path.includes('/pulls/')
    ? Promise.resolve({ state: 'open', head: { sha: 'a'.repeat(40) }, merged: false })
    : read(path, text);
  await f.ticks(1);
  assert.equal(f.calls.length, 1);
  await f.restart();
  f.advance(59_000); await f.ticks();
  assert.equal(f.calls.length, 1);
  f.advance(1000); await f.ticks();
  assert.equal(f.calls.length, 2);
  f.advance(119_000); await f.ticks();
  assert.equal(f.calls.length, 2);
  f.advance(1000); await f.ticks();
  f.advance(240_000); await f.ticks();
  assert.equal(f.calls.length, 2);
  assert.equal(proposal(f.store, p.id)?.state, 'uncertain');
});

test('GitHub authentication failure is retried after 30 minutes', async t => {
  const f = fixture(t);
  f.readStatus(401);
  await f.ticks(1);
  const status = JSON.parse(String(f.store.readMetadata('triage:search')));
  assert.equal(status.error, 'auth');
  assert.equal(status.retryAt, NOW + 30 * 60_000);
  await f.restart();
  f.readStatus(200);
  f.items.push(item('issues', 1));
  f.advance(29 * 60_000); await f.ticks(1);
  assert.equal(f.store.triageRecent(1).length, 0);
  f.advance(60_000); await f.ticks(1);
  assert.equal(f.store.triageRecent(1).length, 1);
});
