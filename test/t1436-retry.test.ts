import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { APP_OUTLET } from '../src/channels/outlet.ts';
import { retryPrompt } from '../src/agent/approval-retry.ts';
import { Store } from '../src/store/index.ts';

const cli = new URL('../bin/heya-hook', import.meta.url).pathname;
const OWNER = '111';

for (const rotate of [false, true]) test(`Bash retry ignores presentation arguments (rotation=${rotate})`, async t => {
  const root = mkdtempSync('/tmp/heya-rv-');
  const home = join(root, 'home');
  const store = new Store(join(root, 'heya.db'));
  let token = generateAgentToken(), runtime = 'sess-1';
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-x', cwd: home, tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'sess-1' });
  store.setEventOutlets({ ownerUserId: OWNER });
  const guard = buildGuard({}, [], 60_000);
  writeGuard(home, guard);
  const server = new AgentHookServer({ store, ownerUserId: OWNER, guard, now: () => Date.now(), log: () => {}, pollMs: 10, destination: () => 'app' });
  const listener = await listenHookSocket(home, () => {}, server.handle);
  t.after(async () => { await listener.close().catch(() => {}); store.close(); rmSync(root, { recursive: true, force: true }); });
  const hook = (id: string, input: Record<string, unknown>) => new Promise<unknown>(resolve => {
    const child = spawn(cli, ['PreToolUse'], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, HEYA_HOME: home, HEYA_AGENT_TOKEN: token, HEYA_TEST_PRETOOL_RESTART_MS: '0', TMPDIR: '/tmp/' } });
    let out = ''; child.stdout.on('data', c => { out += c; });
    child.stdin.end(JSON.stringify({ session_id: runtime, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: input }));
    child.on('close', () => resolve(out ? (JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision : undefined));
  });
  const first = await hook('t1', { command: 'git reset --hard', description: 'Reset worktree' });
  const rows = () => store.prepare('SELECT id,status FROM approvals ORDER BY createdAt').all();
  assert.equal(first, 'deny');
  const [{ id }] = rows() as { id: string }[];
  assert.equal(store.decideAppApproval(id, 'approve', undefined, Date.now()), 'approved');
  if (rotate) {
    const pending = store.createApproval(`agent:${session.id}:sess-1:retry:other:call`, 'Write', {}, APP_OUTLET, 60_000, Date.now(), undefined, { noDeadline: true });
    store.beginAppRotation(session.id, 'new');
    store.setAgentSessionStatus(session.id, 'ended', Date.now());
    token = generateAgentToken();
    runtime = 'sess-2';
    const next = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-new', cwd: home, tokenHash: hashAgentToken(token) });
    store.updateAgentSessionIds(next.id, { sessionId: runtime });
    assert.ok(store.approval(id)?.callId.startsWith(`agent:${next.id}:`));
    assert.ok(store.approval(pending.id)?.callId.startsWith(`agent:${next.id}:`));
    assert.equal(await hook('t1', { command: 'git reset --hard' }), 'deny', 'the original call cannot consume the grant');
    assert.equal(await hook('other-dir', { command: 'git reset --hard', workdir: root }), 'deny');
    assert.equal(store.approval(id)?.status, 'approved', 'a different directory cannot consume the migrated grant');
  }

  const retry = await hook('t2', { command: 'git reset --hard', description: 'Discard local changes', timeout: 120_000, run_in_background: true });
  assert.equal(retry, 'allow');
  assert.equal(store.approval(id)?.status, 'used');
  assert.equal(rows().length, rotate ? 3 : 1);
  const exact = await hook('t3', { command: 'git reset --hard', description: 'Reset worktree' });
  assert.equal(exact, 'deny');
});

test('wake messages include question and plan arguments and summarize large writes', t => {
  const root = mkdtempSync('/tmp/heya-rv-');
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  for (const kind of ['ask', 'plan'] as const) {
    const questions = [{ question: '逐字内容\n第二行', options: [], multiSelect: false }];
    const tool = kind === 'ask' ? 'AskUserQuestion' : 'ExitPlanMode';
    const input = kind === 'ask' ? { questions } : { plan: questions[0]!.question };
    const card = store.createAgentQuestion({ callId: `agent:1:s:permission:${kind}`, logical: 'main', destination: APP_OUTLET,
      kind, questions, retryPrompt: retryPrompt(tool, input, undefined, true) }, undefined, 1);
    store.answerQuestion(card.id, 0, 2, 'app', () => ({ done: true, selected: [], decision: 'approve' }));
    assert.ok(store.agentRequest(`permission-answer:${card.id}`)?.content.includes(`${tool} ${JSON.stringify(input)}`));
  }
  const content = '完整内容'.repeat(2000);
  const write = retryPrompt('Write', { file_path: 'notes.md', content });
  assert.match(write, /notes\.md/);
  assert.match(write, /SHA-256 [a-f0-9]{64}/);
  assert.ok(!write.includes(content));
});

test('cleanup drops answered and approved grants plus their metadata after 90 days', t => {
  const root = mkdtempSync('/tmp/heya-rv-');
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const now = Date.UTC(2026, 10, 29), old = now - 90 * 86_400_000 - 1;
  const grant = store.createApproval('agent:1:s:retry:approved', 'Bash', {}, APP_OUTLET, 60_000, old, undefined,
    { retry: { logical: 'main', destination: APP_OUTLET, command: 'test-command' } });
  store.prepare("UPDATE approvals SET status='approved',decidedAt=? WHERE id=?").run(old, grant.id);
  const pending = store.createApproval('agent:1:s:retry:pending', 'Bash', {}, APP_OUTLET, 60_000, old, undefined, { noDeadline: true });
  const card = store.createAgentQuestion({ callId: 'agent:1:s:permission:answered', logical: 'main', destination: APP_OUTLET,
    kind: 'plan', questions: [{ question: '计划', options: [], multiSelect: false }], retryPrompt: 'ExitPlanMode' }, undefined, old);
  store.answerQuestion(card.id, 0, old, 'app', () => ({ done: true, selected: [], decision: 'revise' }));
  store.metadata('approval-retry-used:agent:1:s:used', grant.id);
  store.cleanup(now, '2026-11-29');
  assert.equal(store.approval(grant.id), undefined);
  assert.equal(store.approval(pending.id)?.status, 'pending');
  assert.equal(store.agentQuestion(card.id), undefined);
  for (const key of [`approval-retry:${grant.id}`, 'approval-retry-used:agent:1:s:used', `permission-used:${card.id}`, `permission-retry:${card.id}`])
    assert.equal(store.readMetadata(key), undefined);
});
