import { habitsCommand } from '../src/agent/habits-command.ts';
import { shellQuote } from '../src/security/shell.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Store } from '../src/store/index.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard, matchGuard, writeGuard } from '../src/agent/guard.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { settingsRev } from '../src/store/settings-rev.ts';
import type { SeatTable } from '../src/config/index.ts';
import { approvalCard } from '../src/channels/app/event-json.ts';
import { startTask } from '../src/agent/tasks.ts';
import { habitsDiff } from '../src/agent/habits-diff.ts';
import { rememberSecret } from '../src/security/redact.ts';

function fixture(t: TestContext, noSeats = false, outlet = 'app') {
  const home = mkdtempSync(join(tmpdir(), 'heya-habits-hook-')), store = new Store(join(home, 'heya.db'));
  const logs: string[] = [], tokens = new Map<string, string>(); let serial = 0, now = 1000;
  const seats: SeatTable = Object.fromEntries(['paid', 'free'].map(cost => [cost, { cost, adapter: 'claude', private: true, canMain: true, canLead: true }])) as SeatTable;
  const guard = buildGuard({}, [], 60_000);
  store.setEventOutlets({ ownerUserId: 'owner' });
  const server = new AgentHookServer({ store, seats: noSeats ? undefined : seats, guard, pollMs: 1, ownerUserId: 'owner', destination: () => outlet, now: () => now, log: line => logs.push(line) });
  function session(logical: string, seat: string | undefined = noSeats ? undefined : 'paid') {
    const token = generateAgentToken(); tokens.set(logical, token);
    const row = store.createAgentSession({ logical, seat, kind: 'claude', agentName: `habits-${++serial}`, cwd: home, tokenHash: hashAgentToken(token) }, 1000);
    store.setAgentSessionStatus(row.id, 'active', 1000);
    store.updateAgentSessionIds(row.id, { sessionId: `s-${row.id}` });
    return row;
  }
  const main = session('main');
  const task = store.createAgentTask({ title: 'test', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', seat: 'paid' }, () => 'start', 1000);
  const logical = `task:${task.id}`; const taskSession = session(logical);
  function words(where: string, owner = true, original = false) {
    const id = `words-${++serial}`;
    store.enqueueAgentRequest({ requestId: id, logical: where, destination: 'app', replyTo: id, content: 'remember', origin: owner ? 'owner' : 'heya',
      provenance: owner ? { kind: 'owner' } : { kind: 'schedule', job: 'system' }, ...(original ? { originalText: 'remember' } : {}) }, 1000);
    store.db.prepare("UPDATE agent_requests SET status='sent',batchId='batch' WHERE requestId=?").run(id);
    return id;
  }
  const call = (where = 'main', args = ['add', 'remember'], text?: string) => server.handle({ v: 1, op: 'habits', token: tokens.get(where)!, payload: { args, text } }, new AbortController().signal);
  const bash = (command: string, where = 'main', signal = new AbortController().signal, useId = `use-${++serial}`) => server.handle({ v: 1, op: 'pretool', token: tokens.get(where)!, payload: {
    session_id: store.currentAgentSession(where)!.sessionId, tool_name: 'Bash', tool_use_id: useId, tool_input: { command } } }, signal);
  const asked = () => store.list().filter(row => row.approvalId).at(-1)!;
  const permit = async (where = 'main', args = ['add', 'remember'], text?: string) => {
    const command = args[0] === 'set' ? `heya habits set - <<'HABITS'\n${text!.replace(/\n$/, '')}\nHABITS` : `heya habits ${args.map(shellQuote).join(' ')}`;
    const pending = bash(command, where);
    const card = asked();
    if (card && store.approval(card.approvalId!)?.status === 'pending') store.decideApproval(card.approvalId!, 'approve', 'owner', 'owner', 1000);
    return pending;
  };
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store, logs, tokens, guard, main, task, logical, taskSession, session, words, call, server, bash, asked, permit, advance: (ms: number) => { now += ms; } };
}

test('habits daemon authorizes only the current owner turn on a paid unlocked main/task session', async t => {
  const f = fixture(t);
  assert.equal((await f.call()).error, 'habits-denied');
  f.words('main', false); assert.equal((await f.call()).error, 'habits-denied');
  const owner = f.words('main'); assert.equal((await f.call()).error, 'habits-permit-required');
  assert.equal((await f.permit()).decision, 'allow'); assert.equal((await f.call()).ok, true);
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(owner);
  assert.equal((await f.call()).error, 'habits-denied');
  assert.equal((await f.call(f.logical)).error, 'habits-denied');
  f.words(f.logical, false); assert.equal((await f.call(f.logical)).error, 'habits-denied');
  const taskOwner = f.words(f.logical, false, true); await f.permit(f.logical); assert.equal((await f.call(f.logical)).ok, true);
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(taskOwner);
  assert.equal((await f.call(f.logical)).error, 'habits-denied');
  f.words(f.logical); f.store.setAgentSessionOptions(f.taskSession.id, { seat: 'free' });
  assert.equal((await f.call(f.logical)).error, 'habits-denied');
  f.store.setAgentSessionOptions(f.taskSession.id, { seat: 'paid' });
  setTaskLock(f.store.db, f.task.id, { makers: ['deepseek'] }, 1000);
  assert.equal((await f.call(f.logical)).error, 'habits-denied');
  f.words('main'); f.store.setAgentSessionOptions(f.main.id, { seat: 'free' });
  assert.equal((await f.call()).error, 'habits-denied');
  f.store.setAgentSessionOptions(f.main.id, { seat: 'unknown' });
  assert.equal((await f.call()).error, 'habits-denied');
  f.session('channel:1'); f.words('channel:1'); assert.equal((await f.call('channel:1')).error, 'habits-denied');
  for (const token of f.tokens.values()) assert.ok(!f.logs.join().includes(token));
});

test('daemon mutations use the same file validation and expose safe specific errors', async t => {
  const f = fixture(t); f.words('main');
  assert.match(String((await f.permit('main', ['rm', '1'])).reason), /habit-not-found/);
  const bytes = '字'.repeat(4001); writeFileSync(join(f.home, 'habits.md'), bytes);
  assert.match(String((await f.permit()).reason), /habits-invalid/);
  assert.equal(readFileSync(join(f.home, 'habits.md'), 'utf8'), bytes);
  rmSync(join(f.home, 'habits.md'));
  await f.permit('main', ['set', '-'], '- value\n');
  assert.equal((await f.call('main', ['set', '-'], '- value\n')).ok, true);
  await f.permit('main', ['rm', '1']);
  assert.equal((await f.call('main', ['rm', '1'])).ok, true);
  for (const cmd of ['heya habits rm 1', 'heya habits set -']) assert.ok(matchGuard(f.guard, 'Bash', { command: cmd }));
  assert.equal(matchGuard(f.guard, 'Bash', { command: 'heya habits add test' }), undefined);
});

test('CLI writes through the real hook socket and bumps settings; daemon errors remain visible', async t => {
  const f = fixture(t); f.words('main');
  const listener = await listenHookSocket(f.home, () => {}, f.server.handle);
  t.after(() => listener.close());
  const cli = (args: string[], input = '') => new Promise<{ code: number | null; stderr: string }>(resolve => {
    const child = spawn(process.execPath, ['src/cli.ts', 'habits', ...args], { env: { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: f.tokens.get('main')! }, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', bytes => { stderr += bytes; });
    child.on('close', code => resolve({ code, stderr })); child.stdin.end(input);
  });
  const before = settingsRev(f.store.db).rev;
  for (const args of [['add', 'remember'], ['rm', '1'], ['set', '-']]) { const result = await cli(args, 'bad'); assert.equal(result.code, 1); assert.match(result.stderr, /habits-permit-required/); }
  assert.equal(settingsRev(f.store.db).rev, before);
  writeGuard(f.home, f.guard);
  const hook = await new Promise<number | null>(resolve => {
    const child = spawn(process.execPath, ['src/agent/hook-cli.ts', 'PreToolUse'], { env: { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: f.tokens.get('main')! }, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify({ session_id: `s-${f.main.id}`, tool_name: 'Bash', tool_use_id: 'real-hook', tool_input: { command: 'heya habits add remember' } }));
  });
  assert.equal(hook, 0);
  assert.equal((await cli(['add', 'remember'])).code, 0);
  assert.equal(settingsRev(f.store.db).rev, before + 1);
  await f.permit('main', ['rm', '1']);
  assert.equal((await cli(['rm', '1'])).code, 0);
  const missing = await cli(['rm', '1']); assert.equal(missing.code, 1); assert.match(missing.stderr, /habits-permit-required/);
  assert.ok(!missing.stderr.includes(f.tokens.get('main')!));
  await f.permit('main', ['set', '-'], '- stdin\n');
  assert.equal((await cli(['set', '-'], '- stdin\n')).code, 0);
  assert.equal(readFileSync(join(f.home, 'habits.md'), 'utf8'), '- stdin\n');
});

test('permits bind arguments, session, batch and are consumed once; no seat table permits local main', async t => {
 const f = fixture(t, true); f.words('main');
 assert.equal((await f.permit()).decision, 'allow');
 assert.equal((await f.call('main', ['add', 'different'])).error, 'habits-permit-required');
 assert.equal((await f.call()).ok, true);
 assert.equal((await f.call()).error, 'habits-permit-required');
 await f.permit(); f.words('main');
 assert.equal((await f.call()).error, 'habits-permit-required');
 assert.ok(f.logs.some(line => JSON.parse(line).result === 'ok'));
 assert.ok(f.logs.some(line => JSON.parse(line).result === 'habits-permit-required'));
});
test('mixed add, rm and set require owner clicks and preview the actual content', async t => {
 const f = fixture(t); f.words('main'); f.words('main', false);
 const add = f.bash("heya habits add '写短'");
 assert.match(JSON.stringify(f.asked()), /写短/);
 assert.equal((await f.call('main', ['add', '写短'])).error, 'habits-permit-required');
 f.store.decideApproval(f.asked().approvalId!, 'approve', 'owner', 'owner', 1000);
 assert.equal((await add).decision, 'allow');
 assert.equal((await f.call('main', ['add', '写短'])).ok, true);
 const rm = f.bash('heya habits rm 1'); assert.match(JSON.stringify(f.asked()), /写短/);
 f.store.decideApproval(f.asked().approvalId!, 'reject', 'owner', 'owner', 1000);
 assert.equal((await rm).decision, 'deny');
 assert.equal((await f.call('main', ['rm', '1'])).error, 'habits-permit-required');
 const text = '字'.repeat(210) + '\n';
 await f.permit('main', ['set', '-'], text);
 assert.ok(JSON.stringify(f.asked()).includes('字'.repeat(200)));
 assert.equal((await f.call('main', ['set', '-'], 'changed')).error, 'habits-permit-required');
 assert.equal((await f.call('main', ['set', '-'], text)).ok, true);
 await f.permit('main', ['rm', '1']);
 writeFileSync(join(f.home, 'habits.md'), 'changed entry');
 assert.equal((await f.call('main', ['rm', '1'])).error, 'habits-changed');
});
test('habit parser only grants literal top-level commands and immutable stdin', () => {
 assert.deepEqual(habitsCommand("heya habits set - <<'END'\nEND"), { args: ['set', '-'], text: '' });
 assert.deepEqual(habitsCommand("heya habits add ' - 写短 '"), { args: ['add', '写短'] });
 assert.deepEqual(habitsCommand("heya habits set - <<'END'\n全文\nEND"), { args: ['set', '-'], text: '全文\n' });
 for (const cmd of ['sh script', "sh -c 'heya habits add bad'", 'env heya habits add bad', 'echo x | heya habits set -', 'heya habits set - < file', 'heya habits set -', 'heya habits add $(cat file)', "heya habits set - <<'END'\nx\nEND\necho bad\nEND"]) assert.equal(habitsCommand(cmd), undefined, cmd);
});

test('permits expire, reject replay and foreign sessions, and disconnects never grant approval', async t => {
 const f = fixture(t); f.words('main'); f.words(f.logical);
 assert.equal((await f.bash('heya habits add remember', 'main', undefined, 'same-use')).decision, 'allow');
 assert.equal((await f.bash('heya habits add remember', 'main', undefined, 'same-use')).decision, 'deny');
 assert.equal((await f.call(f.logical)).error, 'habits-permit-required');
 f.advance(120_000); assert.equal((await f.call()).error, 'habits-permit-required');
 const abort = new AbortController();
 const pending = f.bash("heya habits set - <<'END'\nx\nEND", 'main', abort.signal);
 assert.ok(f.asked().approvalId); abort.abort();
 assert.equal((await pending).decision, 'deny');
 assert.equal((await f.call('main', ['set', '-'], 'x\n')).error, 'habits-permit-required');
});

test('add normalization is applied once, consistently with the preview', async t => {
 const f = fixture(t); f.words('main');
 await f.permit('main', ['add', '- - literal']);
 assert.equal((await f.call('main', ['add', '- - literal'])).ok, true);
 assert.equal(readFileSync(join(f.home, 'habits.md'), 'utf8'), '- - literal\n');
});

test('set cards show full added and removed lines on App and Discord, including the tail', async t => {
 for (const outlet of ['app', 'owner']) for (const size of [300, 3900]) {
  const f = fixture(t, false, outlet); f.words('main');
  const old = '保留这句\n被删的旧句\n', tail = '结尾特征句';
  const text = `保留这句\n${'字'.repeat(size)}${tail}\n`;
  writeFileSync(join(f.home, 'habits.md'), old);
  const pending = f.bash(`heya habits set - <<'END'\n${text}END`);
  const id = f.asked().approvalId!;
  const event = f.store.db.prepare("SELECT data FROM conversation_events WHERE key=?").get(`out:approval:${id}`)!;
  const card = approvalCard(JSON.parse(String(event.data)).approval)!;
  const expected = `- 被删的旧句\n+ ${'字'.repeat(size)}${tail}`;
  assert.equal(card.detail, expected);
  const chunks = f.store.db.prepare('SELECT content,approvalId FROM outbox WHERE sourceReplyId=? ORDER BY chunk').all(`approval:${id}`);
  const body = chunks.map(row => row.content).join('\n');
  assert.ok(body.includes(tail)); assert.ok(body.includes('- 被删的旧句')); assert.ok(!body.includes('保留这句'));
  if (outlet === 'owner') assert.ok(chunks.every(row => String(row.content).length <= 2000));
  assert.equal(chunks.at(-1)!.approvalId, id);
  assert.ok(chunks.slice(0, -1).every(row => row.approvalId === null));
  assert.equal(f.store.decideApproval(id, 'approve', 'owner', 'owner', 1000, undefined, outlet === 'app' ? 'app' : 'discord'), true);
  assert.equal((await pending).decision, 'allow');
 }
});

test('habit line comparison keeps duplicate counts and reordering visible', () => {
 assert.equal(habitsDiff('same\nold\nsame\n', 'same\nnew\n'), '- old\n- same\n+ new');
 assert.equal(habitsDiff('a\nb\n', 'b\na\n'), '- a\n+ a');
 assert.equal(habitsDiff('same\n', 'same\n'), '');
});

test('unconfirmed add notifies the session outlet only after a successful write, never on replay or failure', async t => {
 for (const outlet of ['app', 'owner']) {
  const f = fixture(t, false, outlet); f.words('main'); f.words(f.logical);
  const notices = () => f.store.db.prepare("SELECT outlet,text FROM conversation_events WHERE json_extract(data,'$.type')='notice'").all();
  for (const logical of ['main', f.logical]) {
   await f.permit(logical, ['add', logical]);
   const before = notices().length;
   assert.equal((await f.call(logical, ['add', logical])).ok, true);
   assert.equal(notices().length, before + 1);
   assert.equal(notices().at(-1)!.outlet, outlet);
   assert.equal(notices().at(-1)!.text, `已记下做事习惯：${logical}（不对就在设置里删）`);
   assert.equal((await f.call(logical, ['add', logical])).error, 'habits-permit-required');
   assert.equal(notices().length, before + 1);
  }
  await f.permit('main', ['add', 'fails']);
  assert.equal(notices().length, 2); // Granting alone does not claim it was saved.
  writeFileSync(join(f.home, 'habits.md'), '\0');
  assert.equal((await f.call('main', ['add', 'fails'])).error, 'habits-invalid');
  assert.equal(notices().length, 2);
 }
});

test('habit notifications redact secrets, split Discord text, and cannot fail a completed write', async t => {
 const f = fixture(t, false, 'owner'); f.words('main');
 const secret = 'fake-habits-secret-791'; rememberSecret(secret);
 const line = '字'.repeat(2100) + secret;
 await f.permit('main', ['add', line]);
 assert.equal((await f.call('main', ['add', line])).ok, true);
 const rows = f.store.list();
 assert.ok(rows.length > 1);
 assert.ok(rows.every(row => row.content.length <= 2000 && !row.content.includes(secret)));
 assert.ok(!f.logs.join().includes(secret));
 await f.permit('main', ['add', 'display failure']);
 f.store.enqueueNotice = () => { throw new Error('display unavailable'); };
 assert.equal((await f.call('main', ['add', 'display failure'])).ok, true);
 assert.ok(readFileSync(join(f.home, 'habits.md'), 'utf8').includes('display failure'));
});

test('new tasks omit habit-writing guidance for the selected or inherited free lead', async t => {
 const f = fixture(t); f.store.setAgentSessionOptions(f.main.id, { seat: 'free' });
 const previousHome = process.env.HEYA_HOME; process.env.HEYA_HOME = f.home;
 t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
 const seats: SeatTable = {
  paid: { label: 'Paid', cost: 'paid', adapter: 'claude', private: true, canMain: true, canLead: true },
  free: { label: 'Free', cost: 'free', adapter: 'claude', private: false, canMain: false, canLead: true },
 };
 const deps = { store: f.store, defaultCwd: f.home, heyaHome: f.home, kinds: ['claude'], seats,
  mainSeat: 'free', destination: () => 'app', now: () => 1000, poke() {} };
 for (const seat of ['free', undefined, 'paid']) {
  const result = await startTask({ title: 'test', prompt: 'write a public example', ...(seat ? { seat } : {}) }, deps);
  assert.ok('id' in result);
  const content = f.store.queuedAgentRequests(`task:${result.id}`)[0]!.content;
  assert.equal(content.includes("heya habits add '<一句>'"), seat === 'paid');
 }
});
