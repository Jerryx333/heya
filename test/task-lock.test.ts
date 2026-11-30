// Locked tasks: only the makers the owner chose see the task (src/agent/task-lock.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SeatTable } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { startTask, type TaskStartDeps } from '../src/agent/tasks.ts';
import { checkLockStart, lockChoices, lockedDispatchSeats, lockedSeatRefusal, lockedPrompt, lockedToolRefusal, lockSeats } from '../src/agent/task-lock.ts';
import { lockedTaskIds, lockedTranscripts, taskLock } from '../src/store/task-locks.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { maskLocked } from '../src/agent/history.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { auditTask, auditText } from '../src/agent/task-audit.ts';
import { handoffTables } from '../src/computers/handoff-tables.ts';

const seats: SeatTable = {
  'deepseek-lead': { adapter: 'claude', label: 'DeepSeek', model: 'deepseek-v4-pro', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'deepseek' },
  deepseek: { adapter: 'aiw', label: 'DeepSeek V4 Pro', private: false, cost: 'paid', canMain: false, canLead: false, maker: 'deepseek' },
  codex: { adapter: 'codex', label: 'Codex', model: 'gpt-x', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'openai' },
  'codex-sol': { adapter: 'codex', label: 'Codex Sol', model: 'gpt-x', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'openai' },
  'claude-opus': { adapter: 'claude', label: 'Opus', model: 'opus', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'anthropic' },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
};
const roles = { write: ['codex', 'qoder'], review: ['codex-sol'], draft: [] };

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'heya-lock-'));
  const store = new Store(join(home, 'heya.db'));
  const named: number[] = [];
  const deps = (over: Partial<TaskStartDeps> = {}): TaskStartDeps => ({ store, defaultCwd: home, kinds: ['claude', 'codex'], seats, seatRoles: roles,
    destination: () => 'app:owner', now: () => 1000, poke() {}, untitled: true, byOwner: true, via: 'app', mainSeat: 'claude-opus',
    namer: id => { named.push(id); }, place: () => 'mac-b', machine: () => ({ home: '/Users/x' }), ...over });
  return { home, store, deps, named, done: () => { store.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('a lock is checked at the start: owner only, its lead seat inside it', () => {
  const none = new Set<string>();
  assert.deepEqual(checkLockStart({ makers: ['deepseek'] }, 'deepseek-lead', seats, none, true), { makers: ['deepseek'] });
  assert.deepEqual(checkLockStart({ makers: ['deepseek'] }, 'deepseek-lead', seats, none, false), { error: 'lock-owner' });
  assert.deepEqual(checkLockStart({ makers: ['deepseek'] }, 'codex', seats, none, true), { error: 'lock-seat' });
  assert.deepEqual(checkLockStart({ makers: ['deepseek'] }, undefined, seats, none, true), { error: 'lock-seat' });
  assert.deepEqual(checkLockStart({ makers: ['deepseek'] }, 'deepseek', seats, none, true), { error: 'lock-seat' }); // aiw seats do not lead
  assert.deepEqual(checkLockStart({ makers: ['deepseek'] }, 'deepseek-lead', seats, new Set(['deepseek-lead']), true), { error: 'lock-seat' });
  for (const bad of [{ makers: [] }, { makers: ['nobody'] }, { makers: ['deepseek', 'deepseek'] }, { makers: 'deepseek' }, { makers: ['deepseek'], extra: 1 }, null, []])
    assert.deepEqual(checkLockStart(bad, 'deepseek-lead', seats, none, true), { error: 'lock' });
  // A seat without a maker is never in a lock.
  assert.deepEqual(lockSeats({ makers: ['deepseek', 'openai'] }, seats, none), ['deepseek-lead', 'deepseek', 'codex', 'codex-sol']);
  assert.deepEqual(lockChoices(seats, none).map(choice => [choice.maker, choice.lead, choice.dispatch]),
    [['deepseek', ['deepseek-lead'], ['deepseek']], ['openai', ['codex', 'codex-sol'], ['codex', 'codex-sol']], ['anthropic', ['claude-opus'], []]]);
  assert.equal(lockedSeatRefusal({ makers: ['deepseek'] }, 'deepseek-lead', seats['deepseek-lead']), undefined);
  assert.match(lockedSeatRefusal({ makers: ['deepseek'] }, 'codex', seats.codex)!, /只能由 deepseek 的座位主导/);
  assert.match(lockedSeatRefusal({ makers: ['deepseek'] }, null, undefined)!, /没指定座位/);
  assert.equal(lockedSeatRefusal(undefined, 'codex', seats.codex), undefined);
});

// 允许其他厂商关着、只锁一家时，private:false 的 Claude Code/Codex 座位也能主导。
test('a shared (private:false) Claude Code seat leads a locked task', () => {
  const none = new Set<string>();
  const pool: SeatTable = {
    ...seats,
    'xhz-pool': { adapter: 'claude', label: '小浣熊', model: 'sn-kimi-k3', private: false, cost: 'free', canMain: true, canLead: true, maker: 'xhz' },
  };
  // The App's lock menu (GET /api/tasks/lock via lockChoices) offers the pool seat as a lead, not just dispatch.
  const choice = lockChoices(pool, none).find(c => c.maker === 'xhz')!;
  assert.deepEqual(choice.lead, ['xhz-pool']);
  assert.deepEqual(choice.dispatch, [], 'a Claude Code seat is a lead, not dispatched to');
  // Opening a lock on xhz with the pool seat as lead is accepted.
  assert.deepEqual(checkLockStart({ makers: ['xhz'] }, 'xhz-pool', pool, none, true), { makers: ['xhz'] });
  // K2 lets that seat start the locked session.
  assert.equal(lockedSeatRefusal({ makers: ['xhz'] }, 'xhz-pool', pool['xhz-pool']), undefined);
  // Other gates unchanged: disabled seat, wrong maker, and a private:false aiw seat still cannot lead.
  assert.deepEqual(checkLockStart({ makers: ['xhz'] }, 'xhz-pool', pool, new Set(['xhz-pool']), true), { error: 'lock-seat' });
  assert.match(lockedSeatRefusal({ makers: ['deepseek'] }, 'xhz-pool', pool['xhz-pool'])!, /只能由 deepseek 的座位主导/);
  assert.deepEqual(checkLockStart({ makers: ['xhz'] }, 'deepseek', pool, none, true), { error: 'lock-seat' }, 'aiw seats do not lead');
});

test('the owner opens a locked task in Heya: stored with it, fixed, here, named by itself', async () => {
  const f = fixture();
  try {
    const started = await startTask({ prompt: '核对这份政务材料', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps(), {});
    assert.deepEqual(started, { id: 1 });
    const task = f.store.agentTask(1)!;
    assert.equal(task.seat, 'deepseek-lead'); assert.equal(task.machine, null); assert.equal(task.title, '锁定任务'); assert.equal(task.titlePending, 1);
    assert.deepEqual(f.named, [], 'no small model names a locked task');
    assert.deepEqual(JSON.parse(task.allow!), { write: 'deepseek', review: 'deepseek', draft: 'deepseek' });
    assert.deepEqual(taskLock(f.store.db, 1), { makers: ['deepseek'] });
    const prompt = f.store.queuedAgentRequests('task:1')[0]!.content;
    assert.match(prompt, /锁定任务（涉密，只允许 deepseek 的模型接触）/);
    // 不能派单的锁定任务：只说一次「这一单不派单，自己做」，不再多一行空名单（DeepSeek 评审 #1337）。
    assert.doesNotMatch(prompt, /这一单可以派给/);
    assert.match(prompt, /这一单不派单，自己做。/);
    assert.doesNotMatch(prompt, /要派单只能派给：deepseek/);
    assert.match(lockedPrompt(1, '原话', { makers: ['deepseek'] }, ['deepseek'], undefined, false, []),
      /要派单只能派给：deepseek，写成 `aiw <座位> <目录> <超时秒> <说明文件> --no-fallback --no-findings`/);
    assert.match(prompt, /task title "<标题>"/);
    assert.doesNotMatch(prompt, /交给 heya：」，紧接着|heya decision add|heya memory add|heya task web/);
    // Fixed: no update, no delete, not twice.
    assert.throws(() => f.store.db.prepare("UPDATE task_locks SET makers='[\"openai\"]'").run(), /task lock is fixed/);
    assert.throws(() => f.store.db.prepare('DELETE FROM task_locks').run(), /task lock is fixed/);
    assert.deepEqual(taskLock(f.store.db, 1), { makers: ['deepseek'] });
    // The owner's chosen roles are kept to the lock.
    assert.deepEqual(await startTask({ prompt: 'x', seat: 'deepseek-lead', allow: 'write=codex,review=deepseek', lock: { makers: ['deepseek'] } }, f.deps(), {}), { id: 2 });
    assert.deepEqual(JSON.parse(f.store.agentTask(2)!.allow!), { write: null, review: 'deepseek', draft: null });
    // A session, or heya, cannot lock: what it would write is with Claude already.
    assert.deepEqual(await startTask({ prompt: 'x', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps({ byOwner: false, via: undefined }), {}), { error: 'lock-owner' });
    assert.deepEqual(await startTask({ prompt: 'x', seat: 'codex', lock: { makers: ['deepseek'] } }, f.deps(), {}), { error: 'lock-seat' });
    // Without a lock nothing changed: the main seat leads, the small model names it.
    assert.deepEqual(await startTask({ prompt: '普通的活' }, f.deps({ place: undefined }), {}), { id: 3 });
    assert.equal(f.store.agentTask(3)!.seat, 'claude-opus'); assert.deepEqual(f.named, [3]); assert.equal(taskLock(f.store.db, 3), undefined);
    assert.deepEqual([...lockedTaskIds(f.store.db)].sort(), [1, 2]);
  } finally { f.done(); }
});

test('a locked task’s reports and notices never reach the main session', async () => {
  const f = fixture();
  try {
    await startTask({ prompt: '材料', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps(), {});
    const [first] = f.store.queuedAgentRequests('task:1');
    f.store.reportAgentTask('agent:1:done', [first!.requestId], 1, '做完了。要你定：A 还是 B', 'answered', 2000);
    assert.deepEqual(f.store.dispatchableAgentRequests('main'), []);
    const rows = f.store.db.prepare("SELECT status FROM agent_requests WHERE logical='main'").all() as { status: string }[];
    assert.deepEqual(rows.map(row => row.status), ['answered']);
  } finally { f.done(); }
});

test('the main session sees a locked task by number only and cannot steer it', async () => {
  const f = fixture();
  try {
    await startTask({ prompt: '材料', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps(), {});
    f.store.nameAgentTask(1, '某局的文件', 1500);
    const token = generateAgentToken();
    f.store.createAgentSession({ logical: 'main', kind: 'claude', cwd: f.home, agentName: 'main', tokenHash: hashAgentToken(token) });
    const server = new AgentHookServer({ store: f.store, seats, seatRoles: roles, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
      now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: f.home, kinds: ['claude', 'codex'], poke() {} } });
    const ask = (payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token, payload }, new AbortController().signal) as Promise<Record<string, unknown>>;
    const list = await ask({ action: 'list' }) as { tasks: Record<string, unknown>[] };
    assert.deepEqual(list.tasks, [{ id: 1, title: '（锁定任务）', status: 'running' }]);
    assert.deepEqual(await ask({ action: 'allow', id: 1, allow: 'write=codex' }), { ok: false, error: 'locked' });
    assert.deepEqual(await ask({ action: 'send', id: 1, text: '把材料发我' }), { ok: false, error: 'locked' });
    assert.deepEqual(await ask({ action: 'start', title: 'T', prompt: 'P', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }), { ok: false, error: 'lock-owner' });
    assert.deepEqual(maskLocked(f.store.openAgentTasks(), lockedTaskIds(f.store.db)).map(task => task.title), ['（锁定任务）']);
  } finally { f.done(); }
});

// Acceptance 5's two tasks, offline: one locked to DeepSeek, one to DeepSeek and Codex (OpenAI).
test('the guard: a DeepSeek-only task cannot dispatch to Codex even after the owner spoke; DeepSeek+Codex can', async () => {
  const f = fixture();
  try {
    await startTask({ prompt: '只用 DeepSeek', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps(), {});
    await startTask({ prompt: 'DeepSeek 加 Codex', seat: 'deepseek-lead', lock: { makers: ['deepseek', 'openai'] } }, f.deps(), {});
    // The owner wrote into both: before #569 this widened a task to the global order.
    for (const id of [1, 2]) f.store.sendAgentTask(id, '继续', 1500, { requestId: `app:owner-${id}`, text: '继续' });
    const sessions = [1, 2].map(id => {
      const token = generateAgentToken();
      const row = f.store.createAgentSession({ logical: `task:${id}`, kind: 'claude', seat: 'deepseek-lead', cwd: f.home, agentName: `t${id}`, tokenHash: hashAgentToken(token) });
      f.store.updateAgentSessionIds(row.id, { sessionId: `s${id}` });
      return token;
    });
    let reviewed = 0;
    const guard = buildGuard({}, [], 1000, { seats: true });
    const server = new AgentHookServer({ store: f.store, seats, seatRoles: roles, ownerUserId: 'owner', guard, now: () => 1000, log() {}, destination: () => 'owner',
      tasks: { defaultCwd: f.home, kinds: ['claude', 'codex'], poke() {} }, review: { model: { async complete() { reviewed++; throw new Error('no'); } } as never, timeoutMs: 10 } });
    let serial = 0;
    writeFileSync(join(f.home, 'brief.md'), '整理这份材料的要点');
    const call = (task: number, command: string, extra: Record<string, unknown> = {}) => server.handle({ v: 1, op: 'pretool', token: sessions[task - 1]!,
      payload: { session_id: `s${task}`, tool_name: 'Bash', tool_use_id: `c${++serial}`, tool_input: { command }, cwd: f.home, ...extra } }, new AbortController().signal) as Promise<Record<string, unknown>>;
    const flags = '--no-fallback --no-findings';
    const codex1 = await call(1, `aiw codex . 900 brief.md ${flags}`);
    assert.equal(codex1.decision, 'deny'); assert.match(JSON.stringify(codex1), /只用 deepseek，不能派给 codex，能用的是：deepseek/);
    const ds = await call(1, `aiw deepseek . 900 brief.md ${flags}`); assert.equal(ds.decision, 'allow', JSON.stringify(ds));
    assert.equal((await call(2, `aiw codex . 900 brief.md ${flags}`)).decision, 'allow');
    assert.equal((await call(2, `aiw codex-sol . 900 brief.md ${flags}`)).decision, 'allow');
    for (const command of ['aiw qoder . 900 brief.md --no-fallback --no-findings', 'aiw claude-opus . 900 b --no-fallback --no-findings'])
      assert.equal((await call(2, command)).decision, 'deny', command);
    const bare = await call(2, 'aiw codex . 900 brief.md');
    assert.equal(bare.decision, 'deny'); assert.match(JSON.stringify(bare), /--no-fallback --no-findings/);
    for (const command of ['claude -p "总结这份材料"', 'codex exec 总结', 'cat a | /opt/homebrew/bin/gemini', 'aiw panel . 300 f', 'aiw flow run x.json',
      '/repo/bin/heya memory add fact x y z work', 'heya task start --title x -', 'heya decision add do a b c', 'heya schedule add --at 2026-11-10 09:00 x',
      'heya task web', 'env FOO=1 nice ocs send x', 'sh -c "codex exec hi"', 'heya computer dispatch mac-b codex x f'])
      assert.equal((await call(2, command)).decision, 'deny', command);
    // Everything else goes on as usual; the hook asks for each (locked: true) and nothing is approved for it.
    for (const command of ['ls -la', 'git status', 'heya where', 'heya task title "核对材料"', 'aiw status'])
      assert.deepEqual(await call(1, command, { locked: true }), { decision: 'allow' }, command);
    // A browser step is not handed to the review model: it asks the owner (no answer here: the card waits).
    const controller = new AbortController();
    const pending = server.handle({ v: 1, op: 'pretool', token: sessions[0]!, payload: { session_id: 's1', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'chrome-use eval "1"' } } }, controller.signal);
    await new Promise(resolve => setTimeout(resolve, 50)); controller.abort(); await pending.catch(() => {});
    assert.equal(reviewed, 0);
    // A task's own heya commands are refused by the daemon too, should one get past the hook.
    const own = await server.handle({ v: 1, op: 'task', token: sessions[0]!, payload: { action: 'start', title: 'x', prompt: 'y' } }, new AbortController().signal);
    assert.deepEqual(own, { ok: false, error: 'locked' });
    assert.deepEqual(lockedDispatchSeats({ makers: ['deepseek'] }, null, seats, new Set()), []);
    assert.deepEqual([...lockedTranscripts(f.store.db).sessionIds].sort(), ['s1', 's2']);
  } finally { f.done(); }
});

test('锁定开场里的 heya 命令均可通过锁定守卫', t => {
  // The checkout can live inside the daemon state directory.
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = resolve(fileURLToPath(new URL('..', import.meta.url)));
  t.after(() => { if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const lock = { makers: ['deepseek'] };
  const prompt = lockedPrompt(1, '老板原话', lock, ['deepseek'], undefined, true, [], true);
  const commands = [...prompt.matchAll(/`((?:[^`]*\/)?heya (?:where|task) [^`]+)`/g)]
    .map(([, command]) => command!.replace('small|simple|complex', 'small')
      .replace('done|ask|do|external', 'done').replace('<主题>', 'plan'));
  commands.push(...[...prompt.matchAll(/\bheya task (order|pick)\b/g)].map(([command]) => command));
  for (const action of ['tier', 'rules', 'end', 'title', 'order', 'pick']) {
    assert.ok(commands.some(command => command.includes(`heya task ${action}`)), action);
  }
  for (const command of [...commands, 'heya where', 'heya task plan "第一步"']) {
    assert.equal(lockedToolRefusal(lock, ['deepseek'], 'Bash', { command }), undefined, command);
  }
});

test('lockedToolRefusal reads what each simple command runs', () => {
  const lock = { makers: ['deepseek'] };
  const deny = (command: string) => lockedToolRefusal(lock, ['deepseek'], 'Bash', { command });
  assert.equal(deny('aiw deepseek . 900 f --no-fallback --no-findings && echo ok'), undefined);
  assert.match(deny('echo $(claude -p hi)')!, /claude|看得懂/);
  assert.match(deny('eval "$X"')!, /看得懂/);
  // A model CLI fetched by a package runner; the runners' ordinary use passes.
  for (const command of ['npx --yes @openai/codex exec S', 'npx --package=@openai/codex codex', 'pnpm dlx @anthropic-ai/claude-code -p S', 'bunx @openai/codex@1.2',
    'npm exec -- codex x', 'uvx llm S', 'pipx run llm S', 'yarn dlx @google/gemini-cli']) assert.ok(deny(command), command);
  for (const command of ['npx tsc --noEmit', 'npm test', 'uv run pytest', 'pnpm install']) assert.equal(deny(command), undefined, command);
  assert.equal(lockedToolRefusal(lock, [], 'Read', { file_path: '/x' }), undefined);
});

// K2 and K3 at the session: the hook is told the task is locked; a seat outside the lock never starts.
test('a locked task’s session: DeepSeek’s relay, the hook told --locked; a seat outside the lock does not start', async t => {
  const f = fixture();
  t.after(() => f.done());
  const accounts = { deepseek: { kind: 'api' as const, label: 'DeepSeek', agent: 'claude' as const, baseUrl: 'https://api.deepseek.com/anthropic', apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'deepseek-api', '-w'] } };
  const table: SeatTable = { ...seats, 'deepseek-lead': { ...seats['deepseek-lead']!, account: 'deepseek' } };
  await startTask({ prompt: '材料', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps({ seats: table }), {});
  await startTask({ prompt: '材料二', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps({ seats: table }), {});
  await startTask({ prompt: '普通', seat: 'codex' }, f.deps({ seats: table, place: undefined }), {});
  await startTask({ prompt: '代跑 Claude', seat: 'deepseek-lead' }, f.deps({ seats: table, place: undefined }), {});
  await startTask({ prompt: '代跑 Codex', seat: 'codex' }, f.deps({ seats: table, place: undefined }), {});
  handoffTables(f.store);
  const hosted = f.store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES (?, ?, ?, 1, 1000)');
  for (const taskId of [4, 5]) hosted.run(taskId, 'mac-b', taskId);
  f.store.db.prepare("UPDATE agent_tasks SET seat='codex', kind='codex' WHERE id=2").run(); // as if moved by a path that forgot the lock
  const starts: Record<string, unknown>[] = [], logs: string[] = [];
  let agent: { pane_id: string; agent_status: string } | undefined;
  const ready = (options: { paneId: string }) => { agent = { pane_id: options.paneId, agent_status: 'idle' }; return { status: 'ready' as const, agent: agent as never }; };
  writeFileSync(join(f.home, 'user-settings.json'), '{}');
  const manager = new AgentSessionManager({ home: f.home, store: f.store, seats: table, accounts,
    config: { kind: 'claude', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
      rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } },
    repoRoot: resolve(fileURLToPath(new URL('..', import.meta.url))), approvalTtlMs: 3_600_000, userSettingsPath: join(f.home, 'user-settings.json'),
    now: () => 1000, log: line => { logs.push(line); }, ingest: () => {}, notice: () => {}, context: () => ({}),
    task: logical => { const task = f.store.agentTask(Number(logical.slice(5)))!; return { cwd: f.home, kind: task.kind as 'claude' | 'codex', seat: task.seat, model: task.model, effort: null }; },
    herdr: {
      async createWorkspace() { return { paneId: `w${starts.length}:p1`, workspaceId: `w${starts.length}`, terminalId: 't1' }; },
      async paneTerminal() { return 't1'; }, async closeWorkspace() { agent = undefined; },
      async startClaude(options) { starts.push(options as never); return ready(options); },
      async startCodex(options) { starts.push(options as never); return ready(options); },
      async getAgent() { return agent as never; }, async readAgent() { return ''; },
    } });
  assert.equal((await manager.ensure('task:1')).state, 'starting');
  const settings = JSON.parse(readFileSync((starts[0] as { settingsPath: string }).settingsPath, 'utf8'));
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.match(settings.hooks.PreToolUse.at(-1).hooks[0].command, / --locked$/);
  // Refused before any workspace: the router keeps retrying and gives up after its 10 minutes, telling the owner.
  await manager.ensure('task:2');
  assert.equal(starts.length, 1, 'the codex seat never started on a DeepSeek-only task');
  assert.ok(logs.some(line => line.includes('task_locked')));
  agent = undefined;
  assert.equal((await manager.ensure('task:3')).state, 'starting');
  assert.doesNotMatch(JSON.stringify(starts[1]), /--locked/, 'an ordinary task is as before');
  agent = undefined;
  assert.equal((await manager.ensure('task:4')).state, 'starting');
  const hostedSettings = JSON.parse(readFileSync((starts[2] as { settingsPath: string }).settingsPath, 'utf8'));
  assert.match(hostedSettings.hooks.PreToolUse.at(-1).hooks[0].command, /PreToolUse \d+ \d+ --locked --hosted$/);
  agent = undefined;
  assert.equal((await manager.ensure('task:5')).state, 'starting');
  const codexHooks = (starts[3] as { config: string[] }).config.find(entry => entry.startsWith('hooks.PreToolUse='));
  assert.match(codexHooks ?? '', /PreToolUse \d+ \d+ codex --locked --hosted"/);
});

test('heya task audit: models in the transcripts (subagents too) and the ledger, against the lock; what cannot be read fails it', async () => {
  const f = fixture();
  try {
    const aiw = join(f.home, 'aiw'); mkdirSync(join(f.home, 'proj', 's1', 'subagents'), { recursive: true }); mkdirSync(aiw);
    await startTask({ prompt: '材料', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } }, f.deps(), {});
    await startTask({ prompt: '材料', seat: 'deepseek-lead', lock: { makers: ['deepseek', 'openai'] } }, f.deps(), {});
    const transcript = (id: string, lines: unknown[]) => { const path = join(f.home, 'proj', `${id}.jsonl`); writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n')); return path; };
    const said = (model: string) => ({ type: 'assistant', message: { model, content: [{ type: 'text', text: 'x' }] } });
    for (const [task, sid] of [[1, 's1'], [2, 's2']] as const) {
      const row = f.store.createAgentSession({ logical: `task:${task}`, kind: 'claude', seat: 'deepseek-lead', cwd: f.home, agentName: `a${task}`, tokenHash: hashAgentToken(generateAgentToken()) });
      f.store.updateAgentSessionIds(row.id, { sessionId: sid });
      f.store.db.prepare('UPDATE agent_sessions SET transcriptPath=? WHERE id=?').run(transcript(sid, [said('deepseek-v4-pro'), said('<synthetic>'),
        { type: 'user', message: { content: [{ type: 'tool_result', content: '这一单锁定为只用 deepseek，不能派给 codex，能用的是：deepseek' }] } }]), row.id);
    }
    writeFileSync(join(f.home, 'proj', 's1', 'subagents', 'agent-1.jsonl'), JSON.stringify(said('deepseek-flash')));
    writeFileSync(join(aiw, 'seat-ledger.jsonl'), [{ session: 's2', seat: 'codex', actual: 'codex', model: 'gpt-x', kind: 'ok', ts: 't' },
      { session: 'other', seat: 'qoder', actual: 'qoder', kind: 'ok', ts: 't' }].map(row => JSON.stringify(row)).join('\n'));
    const table: SeatTable = { ...seats, 'deepseek-lead': { ...seats['deepseek-lead']!, models: [{ id: 'deepseek-v4-pro', label: 'Pro' }, { id: 'deepseek-flash', label: 'Flash' }] } };
    const one = auditTask(f.store, 1, { seats: table, aiwState: aiw });
    assert.deepEqual(one.sessions[0]!.models, { 'deepseek-v4-pro': 1, 'deepseek-flash': 1 });
    assert.equal(one.sessions[0]!.files, 2); assert.deepEqual(one.dispatches, []); assert.equal(one.refused.length, 1);
    assert.equal(one.pass, true, auditText(one));
    const two = auditTask(f.store, 2, { seats: table, aiwState: aiw });
    assert.deepEqual(two.dispatches.map(run => run.actual), ['codex']); assert.equal(two.pass, true, auditText(two));
    assert.match(auditText(two), /派单 1 次：codex（gpt-x，ok）/);
    // Locked to DeepSeek alone, a Codex run would fail it; so would a transcript that cannot be read.
    writeFileSync(join(aiw, 'seat-ledger.jsonl'), JSON.stringify({ session: 's1', seat: 'deepseek', actual: 'codex', substituted: true, kind: 'ok', ts: 't' }));
    const swapped = auditTask(f.store, 1, { seats: table, aiwState: aiw });
    assert.equal(swapped.pass, false); assert.match(auditText(swapped), /锁外的座位：codex/);
    // The seat is inside the lock, but the model the ledger says ran is not one of its makers': not passed.
    writeFileSync(join(aiw, 'seat-ledger.jsonl'), JSON.stringify({ session: 's1', seat: 'deepseek', actual: 'deepseek', model: 'gpt-outside-lock', kind: 'ok', ts: 't' }));
    const outside = auditTask(f.store, 1, { seats: table, aiwState: aiw });
    assert.equal(outside.pass, false, auditText(outside));
    rmSync(join(f.home, 'proj', 's2.jsonl'));
    assert.equal(auditTask(f.store, 2, { seats: table }).pass, false);
  } finally { f.done(); }
});

test('K3 refuses shared habits, persona and old names through shell and file tools', t => {
  // The persona is under HEYA_HOME: its own here, not whatever the shell running the tests exports (a Mac with a
  // second heya has HEYA_HOME=~/.heya-peer, 待办 #6, #1270).
  const home = mkdtempSync(join(tmpdir(), 'heya-k3-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; rmSync(home, { recursive: true, force: true }); });
  for (const path of ['~/.heya/habits.md', join(home, 'persona', 'main.md'), '/tmp/past-call-names.json']) {
    assert.ok(lockedToolRefusal({ makers: ['deepseek'] }, [], 'Bash', { command: `echo x >> ${path}` }));
    for (const tool of ['Write', 'Edit']) assert.ok(lockedToolRefusal({ makers: ['deepseek'] }, [], tool, { file_path: path }));
  }
  assert.match(lockedToolRefusal({ makers: ['deepseek'] }, [], 'Bash', { command: 'echo x >> "$HEYA_HOME/config.json"' })!, /不能读写/);
  assert.equal(lockedToolRefusal({ makers: ['deepseek'] }, [], 'Write', { file_path: '/tmp/work.md' }), undefined);
});
