import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig, SeatTable } from '../src/config/index.ts';
import type { HerdrAgent } from '../src/agent/herdr.ts';
import { popupNotice, quotaMenu } from '../src/agent/popup.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { switchTaskSeat, taskPrompt } from '../src/agent/tasks.ts';
import { Store, taskLogical, type AgentSession } from '../src/store/index.ts';

// a Claude session stopped on its quota menu. #807 sat there after the limit was back, the owner moved the
// task to another maker's seat, and the message that was to start the new session stayed queued.
const HEADER = "You've hit your weekly limit · resets Nov 14 at 3am (Asia/Jakarta)";
const QUOTA = ['⏺ Ran 2 shell commands', '  ⎿  Bash(python3)', '', HEADER, '', 'What do you want to do?', '',
  ' ❯ 1. Stop and wait for limit to reset', '   2. Wait here, then continue automatically at Nov 14 at 3am',
  '   3. Switch to usage credits', '', 'Enter to confirm · Esc to cancel'].join('\n');
// Claude's own check of a command, which nothing skips.
const PERMISSION = ['Bash command', '检查文件', '──────────', 'rm -rf build', 'Dangerous rm operation', 'Do you want to proceed?',
  ' ❯ 1. Yes', '   2. No', 'Esc to cancel'].join('\n');
const PAID = /Switch to usage credits|Add funds|Upgrade your plan/;

test('quota menu: only the menu at the end of the screen, with its stop option and a cursor, is one', () => {
  assert.deepEqual(quotaMenu(QUOTA), { weekly: true });
  // Other limits, other option sets Claude Code 2.1.323 draws.
  assert.deepEqual(quotaMenu(["You've hit your session limit · resets 3am", 'What do you want to do?',
    '   1. Stop and wait for limit to reset', ' ❯ 2. Wait here, then continue automatically shortly'].join('\n')), { weekly: false });
  assert.deepEqual(quotaMenu(QUOTA.replace('3. Switch to usage credits', '3. Add funds to continue with usage credits\n   4. Upgrade your plan')), { weekly: true });
  for (const [name, screen] of [
    ['a command to approve', PERMISSION],
    ['the folder trust', 'Quick safety check\nDo you trust this folder?\n ❯ 1. Yes, I trust this folder\n   2. No, exit'],
    ['external imports', 'Allow external CLAUDE.md file imports?\n ❯ 1. Yes, allow external imports\n   2. No, disable external imports'],
    ['another menu under the same title', "Your Claude Code trial has ended.\nWhat do you want to do?\n ❯ 1. Upgrade your plan\n   2. Wait for limit to reset"],
    ['a spend-limit menu, whose first option is a bare Stop', "You've hit your monthly spend limit.\nWhat do you want to do?\n ❯ 1. Stop\n   2. Add funds to continue with usage credits"],
    ['an answered menu further up', `${QUOTA}\n\n⏺ 接着做\n────────────\n❯ \n────────────\n  ⏵⏵ bypass permissions on`],
    ['a permission box under old quota words', `${QUOTA}\n${PERMISSION}`],
    ['no cursor', QUOTA.replace('❯', ' ')],
    ['two cursors', QUOTA.replace('   2.', ' ❯ 2.')],
    ['no limit line above', QUOTA.replace(HEADER, 'Something else')],
    ['nothing', ''],
  ] as const) assert.equal(quotaMenu(screen), undefined, name);
  // The main session's notice says the same in words, with no terminal to attach to and no screen.
  assert.equal(popupNotice(QUOTA, []), 'heya 已暂停：本周使用额度已用完，当前工作没有继续。额度恢复后可在这里发消息继续；不会自动切到付费额度。');
  assert.match(popupNotice(PERMISSION, []), /有一条命令要你批准/);
});

const config: AgentConfig = { kind: 'claude', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
  rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };
const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'medium', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'GPT-6-Astra', model: 'gpt-6-astra', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
};

// The real session manager reads the screen and presses the keys; the terminal is a fake that shows `screen` for the
// task's first session, in `status`, and closes the menu on Esc when `escCloses`.
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-quota-menu-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  writeFileSync(join(home, 'user-settings.json'), '{}');
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  let now = 1_000_000;
  const term = { status: 'blocked' as HerdrAgent['agent_status'], screen: QUOTA, escCloses: true, pid: undefined as number | undefined };
  const keys: string[][] = [], closed: string[] = [], prompts: { name: string; text: string }[] = [], logs: string[] = [];
  let old = '';
  const herdr = {
    prompt: async (name: string, text: string) => { prompts.push({ name, text }); },
    getAgent: async (name: string) => ({ agent_status: name === old ? term.status : 'idle', ...(term.pid === undefined ? {} : { pid: term.pid }) } as HerdrAgent),
    readAgent: async (name: string) => name === old ? term.screen : '',
    sendKeys: async (name: string, sent: string[]) => {
      keys.push(sent);
      if (name === old && sent.join() === 'esc' && term.escCloses && term.status === 'blocked') { term.status = 'idle'; term.screen = '❯ '; }
    },
    closeWorkspace: async (id: string) => { closed.push(id); },
    createWorkspace: async () => { throw new Error('not started here'); }, paneTerminal: async () => undefined, startClaude: async () => { throw new Error('not started here'); },
  };
  const manager = new AgentSessionManager({ home, store, config, seats, repoRoot: home, approvalTtlMs: 3_600_000, context: () => ({}),
    userSettingsPath: join(home, 'user-settings.json'), now: () => now, log: line => { logs.push(line); }, ingest: () => {}, notice: () => {}, herdr });
  // Starting a session is not what this is about: a new one is there and idle at once.
  const ensure = async (logical: string) => {
    const session = store.currentAgentSession(logical) ?? (() => {
      const task = store.agentTask(Number(logical.slice(5)))!;
      return store.createAgentSession({ logical, seat: task.seat, kind: task.kind as 'claude' | 'codex', model: task.model, effort: task.effort,
        agentName: `heya-new-${randomUUID().slice(0, 8)}`, cwd: home, tokenHash: randomBytes(32).toString('hex') }, now);
    })();
    if (session.agentName === old) return manager.ensure(logical);
    store.setAgentSessionStatus(session.id, 'active', now);
    return { state: 'ready' as const, session: store.agentSession(session.id)!, agentName: session.agentName };
  };
  let processes: { pid: number; ppid: number; pgid: number; command: string }[] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', seats, now: () => now, log: line => { logs.push(line); }, herdr,
    processes: async () => processes,
    sessions: { ensure, end: (session: AgentSession) => manager.end(session), handleBlocked: (session: AgentSession) => manager.handleBlocked(session),
      unblocked: (id: number) => manager.unblocked(id), onQuotaMenu: (session: AgentSession) => manager.onQuotaMenu(session) } });
  t.after(async () => { await router.drain(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  // A task on Claude whose session has run a turn; its first instruction was answered.
  const task = store.createAgentTask({ seat: 'claude-opus', title: '修复新单', cwd: home, kind: 'claude', model: 'claude-opus-5-5', effort: 'medium', outlet: 'app' },
    id => taskPrompt(id, '最初说明：修好新单'), now);
  const logical = taskLogical(task.id);
  const session = store.createAgentSession({ logical, seat: 'claude-opus', kind: 'claude', model: 'claude-opus-5-5', effort: 'medium',
    agentName: `heya-task-${task.id}`, cwd: home, tokenHash: randomBytes(32).toString('hex') }, now);
  old = session.agentName;
  store.setAgentSessionStatus(session.id, 'active', now);
  store.updateAgentSessionIds(session.id, { paneId: 'p', workspaceId: 'w-old', terminalId: 't' });
  store.setAgentBackground(session.id, '[]'); // Its last Stop listed nothing left running.
  const first = store.queuedAgentRequests(logical).map(request => request.requestId);
  store.transitionAgentRequests(first, 'sending', { batchId: randomUUID(), sessionRow: session.id }, now);
  store.transitionAgentRequests(first, 'sent', undefined, now);
  store.transitionAgentRequests(first, 'answered', undefined, now);
  const turn = async (ms = 1000) => { now += ms; router.poke(); await router.drain(); };
  // The owner moves the task to the codex seat in Heya and says so.
  const moveToCodex = () => {
    assert.deepEqual(switchTaskSeat(store, task.id, { seat: 'codex' }, seats), { seat: 'codex', kind: 'codex', model: 'gpt-6-astra', effort: 'high', changed: true, resume: false });
    assert.equal(store.agentSession(session.id)!.pendingAction, 'new');
    store.sendAgentTask(task.id, '模型切换到 sol 继续做吧', now);
  };
  const blockedReports = () => store.taskTimelineRequests(task.id).filter(request => request.logical === 'main');
  return { store, task, logical, session, term, keys, closed, prompts, logs, turn, moveToCodex, blockedReports, manager,
    setProcesses: (rows: typeof processes) => { processes = rows; } };
}

test('quota menu: a task moved to another seat ends the session stopped on it, and the queued message starts the new one', async t => {
  const f = fixture(t);
  f.moveToCodex();
  await f.turn();
  // Ended as it was: no key went to the menu, so no option was chosen.
  assert.deepEqual([f.closed, f.keys], [['w-old'], []]);
  assert.equal(f.store.agentSession(f.session.id)!.status, 'ended');
  const fresh = f.store.currentAgentSession(f.logical)!;
  assert.deepEqual([fresh.seat, fresh.kind], ['codex', 'codex']);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0]!.name, fresh.agentName);
  assert.match(f.prompts[0]!.text, /^\[heya 换了会话\]/);
  assert.match(f.prompts[0]!.text, /模型切换到 sol 继续做吧/);
  assert.deepEqual(f.store.queuedAgentRequests(f.logical), []);
});

test('quota menu: a task whose owner once pasted the menu to ask about it is not left on a real one', async t => {
  const f = fixture(t);
  f.store.sendAgentTask(f.task.id, `这是什么意思？\n${QUOTA}`, 1_000_000);
  f.moveToCodex();
  await f.turn();
  assert.deepEqual([f.closed, f.keys], [['w-old'], []]);
  assert.equal(f.prompts.length, 1);
});

test('quota menu: with background work the session is not ended; the menu is closed with Esc and the switch waits', async t => {
  const f = fixture(t);
  f.store.setAgentBackground(f.session.id, JSON.stringify([{ id: 'b1', kind: 'command', label: '跑基准', startedAt: 999_000 }]));
  f.moveToCodex();
  await f.turn();
  assert.deepEqual([f.closed, f.keys, f.prompts], [[], [['esc']], []]);
  assert.equal(f.term.status, 'idle');
  // Told once, in words, never the screen; the paid option is neither chosen nor shown.
  assert.equal(f.blockedReports().length, 1);
  assert.match(f.blockedReports()[0]!.content, /本周使用额度已用完[\s\S]*不会自动切到付费额度/);
  assert.doesNotMatch(f.blockedReports()[0]!.content, PAID);
  // Idle now, its command still running: waited for as ever, however long.
  for (let i = 0; i < 5; i++) await f.turn(200_000);
  assert.deepEqual([f.closed, f.keys.length, f.prompts, f.blockedReports().length], [[], 1, [], 1]);
  assert.equal(f.store.queuedAgentRequests(f.logical).length, 1);
  assert.equal(f.store.agentSession(f.session.id)!.status, 'active');
  // The command over (its Stop lists nothing): the switch goes through.
  f.store.setAgentBackground(f.session.id, '[]');
  await f.turn();
  assert.deepEqual(f.closed, ['w-old']);
  assert.equal(f.prompts.length, 1);
});

test('quota menu: a command the stopped turn started, in no Stop yet, also keeps the session', async t => {
  const f = fixture(t);
  f.term.pid = 500;
  f.setProcesses([{ pid: 500, ppid: 1, pgid: 500, command: 'claude HC_SCOPE=s1 ' }, { pid: 501, ppid: 500, pgid: 501, command: 'zsh -c npm run bench' }]);
  f.moveToCodex();
  await f.turn();
  assert.deepEqual([f.closed, f.keys, f.prompts], [[], [['esc']], []]);
  // Nothing under it: ended at once.
  const g = fixture(t);
  g.term.pid = 500;
  g.setProcesses([{ pid: 500, ppid: 1, pgid: 500, command: 'claude HC_SCOPE=s1 ' }]);
  g.moveToCodex();
  await g.turn();
  assert.deepEqual([g.closed, g.keys], [['w-old'], []]);
});

test('quota menu: a command waiting for approval is left alone, with or without a switch', async t => {
  const f = fixture(t);
  f.term.screen = PERMISSION;
  f.moveToCodex();
  for (let i = 0; i < 3; i++) await f.turn(40_000);
  assert.deepEqual([f.closed, f.keys, f.prompts], [[], [], []]);
  assert.equal(f.store.agentSession(f.session.id)!.status, 'active');
  assert.equal(f.store.queuedAgentRequests(f.logical).length, 1);
  // Told once that it waits, as any popup heya cannot answer.
  assert.equal(f.blockedReports().length, 1);
  assert.match(f.blockedReports()[0]!.content, /安全检查拦下/);
  // The same words above a permission box are not the menu either.
  f.term.screen = `${QUOTA}\n${PERMISSION}`;
  await f.turn(40_000);
  assert.deepEqual([f.closed, f.keys], [[], []]);

  const g = fixture(t);
  g.term.screen = PERMISSION;
  g.store.sendAgentTask(g.task.id, '接着修', 1_000_000);
  for (let i = 0; i < 3; i++) await g.turn(40_000);
  assert.deepEqual([g.closed, g.keys, g.prompts], [[], [], []]);
});

test('quota menu: without a switch the menu is closed with Esc and the queued message goes to the same session', async t => {
  const f = fixture(t);
  f.store.sendAgentTask(f.task.id, '接着修', 1_000_000);
  await f.turn();
  assert.deepEqual([f.keys, f.closed], [[['esc']], []]);
  assert.ok(f.logs.includes('agent popup auto: quota'));
  await f.turn(); await f.turn();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0]!.name, f.session.agentName);
  assert.match(f.prompts[0]!.text, /接着修/);
  assert.equal(f.blockedReports().length, 1);
});

test('quota menu: a menu Esc does not close is pressed once and then the owner\'s, never answered another way', async t => {
  const f = fixture(t);
  f.term.escCloses = false;
  f.store.sendAgentTask(f.task.id, '接着修', 1_000_000);
  for (let i = 0; i < 6; i++) await f.turn(20_000);
  assert.deepEqual([f.keys, f.closed, f.prompts], [[['esc']], [], []]);
  assert.equal(f.blockedReports().length, 1);
  assert.equal(f.store.queuedAgentRequests(f.logical).length, 1);
});
