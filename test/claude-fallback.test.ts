import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alertNotice, alertViews, claudeFault, probeOutcome, readTokenRecord, tokenDaysLeft, type ProbeResult, FALLBACK_BUSY } from '../src/agent/claude-auth.ts';
import { AgentRouter, CLAUDE_PROBE_MS } from '../src/agent/router.ts';
import { taskPrompt } from '../src/agent/tasks.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import type { SeatTable } from '../src/config/index.ts';
import type { AccountTable } from '../src/config/accounts.ts';
import { claudeTokenCli } from '../src/setup/claude-token.ts';
import { doctor, EMPTY_MANIFEST, type Machine } from '../src/setup/index.ts';
import { Store, taskLogical, type AgentSession } from '../src/store/index.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';

// Claude logged out or out of quota. heya's turn goes to the fallback seat,
// Heya shows a red bar, and once Claude answers again everything goes back.
const OWNER = 'owner', HOME = 'home-channel', HOUR = 3_600_000;
const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'low', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex · gpt-6.1-sol', model: 'gpt-6.1-sol', effort: 'medium', private: true, cost: 'paid', canMain: true, canLead: true },
  // Claude Code on a relay account: no Claude sign-in of the owner's.
  relay: { adapter: 'claude', label: 'Kimi', model: 'kimi-k3', private: true, cost: 'paid', canMain: true, canLead: true, account: 'relay' },
};
const accounts: AccountTable = { relay: { kind: 'api', label: '中转站', agent: 'claude', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'] } };
// What Claude Code 2.1.308 printed for an invalid token (claude -p --output-format json, 2026-11-04).
const BAD_TOKEN_RESULT = '{"type":"result","subtype":"success","is_error":true,"api_error_status":401,"result":"Failed to authenticate. API Error: 401 OAuth access token is invalid."}';

// Main's backups: the router takes the first that can answer.
function fixture(t: TestContext, options: { backups?: string[]; main?: string; claudeApi?: boolean } = { backups: ['codex'] }) {
  let backups = options.backups ?? [];
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-fallback-')));
  const previousHome = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  let clock = 10 * HOUR, serial = 0, probe: ProbeResult = 'auth', stamp = 1;
  // A logged-out Claude sits on its login prompt (hc reports it blocked).
  let agentStatus: 'idle' | 'blocked' = 'idle';
  const tokens = new Map<number, string>();
  const prompts: { agent: string; text: string }[] = [], ended: number[] = [], probes: number[] = [], restarted: number[] = [];
  const start = (logical: string, seat: string | null, kind: 'claude' | 'codex') => {
    const token = generateAgentToken();
    const row = store.createAgentSession({ logical, seat, kind, agentName: `heya-${logical.replace(':', '-')}-${++serial}`, cwd: home, tokenHash: hashAgentToken(token) }, clock);
    store.updateAgentSessionIds(row.id, { sessionId: `session-${serial}`, paneId: 'pane', workspaceId: `ws-${serial}` });
    store.setAgentSessionStatus(row.id, 'active', clock);
    tokens.set(row.id, token);
    return store.agentSession(row.id)!;
  };
  start('main', options.main ?? 'claude-opus', 'claude');
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: () => {}, seats, accounts, seat: options.main ?? 'claude-opus',
    ...(options.claudeApi ? { claudeApi: true } : {}),
    mainBackups: () => backups,
    claudeProbe: async () => { probes.push(clock); return probe; }, tokenStamp: () => stamp,
    herdr: { async prompt(agent, text) { prompts.push({ agent, text }); }, async getAgent() { return { pane_id: 'pane', agent_status: agentStatus }; } },
    sessions: {
      async ensure(logical = 'main') {
        let session = store.currentAgentSession(logical);
        if (!session) {
          if (logical === 'main') {
            const seat = store.previousAgentOptions('main')?.seat ?? options.main ?? 'claude-opus';
            session = start('main', seat, seats[seat]!.adapter as 'claude' | 'codex');
          } else {
            const task = store.agentTask(Number(logical.slice(5)))!;
            session = start(logical, task.seat, task.kind as 'claude' | 'codex');
          }
        }
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session: AgentSession) { ended.push(session.id); store.setAgentSessionStatus(session.id, 'ended', clock); },
      async restart(session: AgentSession) { restarted.push(session.id); return true; },
    } });
  t.after(async () => { router.close(); await router.drain(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  const spool = join(home, 'agent', 'spool');
  const hook = (logical: string, event: string, payload: Record<string, unknown>) => {
    const session = store.currentAgentSession(logical)!;
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    // These tasks fail before acting: their transcript
    // has the prompt and nothing that changes anything. A turn that had acted stops and asks (task-stop.test.ts).
    if (event === 'StopFailure' && logical.startsWith('task:') && !('transcript_path' in payload) && typeof payload.prompt_id === 'string') {
      const path = join(home, `t-${logical.replace(':', '-')}-${payload.prompt_id}.jsonl`);
      writeFileSync(path, `${JSON.stringify({ type: 'user', promptId: payload.prompt_id, message: { role: 'user', content: 'the prompt' } })}\n`);
      payload = { ...payload, transcript_path: path };
    }
    writeFileSync(join(spool, `${String(++serial).padStart(5, '0')}.json`), JSON.stringify({
      v: 1, event, token: tokens.get(session.id), receivedAt: clock, payload: { session_id: session.sessionId, ...payload } }), { mode: 0o600 });
    router.ingest();
  };
  // What the agent submitted: by default the batch alone, else what heya typed (a rebrief in front).
  const confirm = (logical: string, id: string, prompt = store.inFlightAgentRequests(logical).map(request => request.content).join('\n\n')) =>
    hook(logical, 'UserPromptSubmit', { prompt: submitted(store, logical, prompt), prompt_id: id });
  const task = (seat = 'claude-opus') => store.createAgentTask({ seat, title: '修登录页', cwd: home, kind: 'claude', model: 'claude-opus-5-5', effort: 'low', outlet: `channel:${HOME}` },
    id => taskPrompt(id, '把登录页改好'), clock);
  const notices = () => store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'agent-notice:claude-down:%'").all().map(row => row.content);
  const pump = async () => { await router.pump(); await new Promise(resolve => setImmediate(resolve)); await router.drain(); };
  return { home, store, router, hook, confirm, task, notices, prompts, ended, probes, pump,
    owner: (id: string, content: string) => router.admit({ id, requestId: `discord:${id}`, authorId: OWNER, content, dm: false, channelId: HOME }),
    advance: (ms: number) => { clock += ms; }, setBackups: (value: string[]) => { backups = value; }, setStatus: (value: typeof agentStatus) => { agentStatus = value; }, restarted, setProbe: (value: ProbeResult) => { probe = value; }, newToken: () => { stamp++; } };
}

test('claude fault: a lost login and a used-up quota are told apart from other API errors; the probe reads claude -p', () => {
  assert.equal(claudeFault('authentication_failed', ''), 'auth');
  assert.equal(claudeFault('unknown', 'Not logged in · Please run /login'), 'auth');
  assert.equal(claudeFault('unknown', 'Login expired'), 'auth');
  assert.equal(claudeFault('rate_limit', "You've hit your usage limit · resets 3pm"), 'quota');
  assert.equal(claudeFault('billing_error', 'Credit balance is too low'), 'quota');
  assert.equal(claudeFault('server_error', 'API Error: 500 Internal server error'), undefined);
  assert.equal(claudeFault('invalid_request', 'Prompt is too long'), undefined);
  assert.equal(probeOutcome(BAD_TOKEN_RESULT), 'auth');
  assert.equal(probeOutcome('{"type":"result","is_error":false,"result":"OK"}'), 'ok');
  assert.equal(probeOutcome('{"type":"result","is_error":true,"api_error_status":429,"result":"Claude AI usage limit reached"}'), 'quota');
  assert.equal(probeOutcome('zsh: command not found: claude'), 'unknown');
});

test('claude fallback: a task that lost the login goes on on the fallback seat, the owner hears once, and it goes back once Claude answers', async t => {
  const f = fixture(t);
  const one = f.task(), two = f.task();
  await f.pump();
  f.confirm(taskLogical(one.id), 'a1');
  f.confirm(taskLogical(two.id), 'b1');
  const first = f.store.currentAgentSession(taskLogical(one.id))!;
  f.hook(taskLogical(one.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Login expired · Please run /login', prompt_id: 'a1' });
  f.setStatus('blocked');
  // The turn is not lost: it waits for the fallback seat, and the task moves there.
  assert.deepEqual(f.store.queuedAgentRequests(taskLogical(one.id)).map(request => request.status), ['queued']);
  assert.deepEqual([f.store.agentTask(one.id)!.seat, f.store.agentTask(one.id)!.kind], ['codex', 'codex']);
  assert.equal(f.store.agentSession(first.id)!.pendingAction, 'new');
  assert.equal(f.store.claudeAlert()?.kind, 'auth');
  assert.deepEqual(f.notices(), [alertNotice('auth', 'Codex · gpt-6.1-sol')]);
  // The second task fails the same way: no second message.
  f.hook(taskLogical(two.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 'b1' });
  assert.equal(f.notices().length, 1);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM agent_requests WHERE status='uncertain'").get()!.n, 0, 'nothing is given up');

  await f.pump();
  assert.ok(f.ended.includes(first.id), 'not waited on: it never goes idle on its login prompt');
  f.setStatus('idle');
  const fallback = f.store.currentAgentSession(taskLogical(one.id))!;
  assert.deepEqual([fallback.kind, fallback.seat], ['codex', 'codex']);
  const told = f.prompts.filter(prompt => prompt.agent === fallback.agentName);
  assert.equal(told.length, 1);
  assert.match(told[0]!.text, /^\[heya 换了会话\] Claude 登录失效或额度用完，heya 把任务 #1 临时换到备用模型/);
  assert.match(withoutMarker(told[0]!.text), /\] 这是[^\n]*\n\n把登录页改好\n/);
  // What it submitted, rebrief and all, is this batch.
  f.confirm(taskLogical(one.id), 'a2', told[0]!.text);
  assert.deepEqual(f.store.inFlightAgentRequests(taskLogical(one.id)).map(request => request.status), ['sent']);
  // The initial failure notice already explained the switch; reports stay clean.
  f.hook(taskLogical(one.id), 'Stop', { last_assistant_message: '改好了。', prompt_id: 'a2' });
  const report = f.store.db.prepare("SELECT content FROM agent_requests WHERE logical='main' AND replyTo=?").all(taskLogical(one.id)).at(-1)!.content as string;
  assert.ok(report.includes('改好了。'));
  assert.ok(!report.includes('这一轮由备用模型'), report);

  // Not tried again before its time, unless a new token came.
  f.advance(60_000);
  await f.pump();
  assert.deepEqual(f.probes, []);
  f.newToken();
  await f.pump();
  assert.equal(f.probes.length, 1);
  assert.equal(f.store.claudeAlert()?.kind, 'auth', 'still logged out');
  f.setProbe('ok');
  f.advance(CLAUDE_PROBE_MS);
  await f.pump();
  assert.equal(f.store.claudeAlert(), undefined, 'the bar goes');
  await f.pump();
  // Back on Claude before the next turn; a task that never left keeps its session.
  assert.deepEqual([f.store.agentTask(one.id)!.seat, f.store.agentTask(one.id)!.kind], ['claude-opus', 'claude']);
  assert.equal(f.store.agentSession(fallback.id)!.pendingAction, 'new');
  assert.deepEqual(f.store.agentFallbacks(), []);
  f.store.sendAgentTask(one.id, '再看看', 20 * HOUR);
  await f.pump();
  const back = f.store.currentAgentSession(taskLogical(one.id))!;
  assert.deepEqual([back.kind, back.seat], ['claude', 'claude-opus']);
  assert.match(f.prompts.at(-1)!.text, /^\[heya 换了会话\] Claude 恢复了，heya 把任务 #1 从备用模型换回原来的模型/);
  // Claude's own reply says nothing of a fallback.
  f.confirm(taskLogical(one.id), 'a3', f.prompts.at(-1)!.text);
  f.hook(taskLogical(one.id), 'Stop', { last_assistant_message: '看过了。', prompt_id: 'a3' });
  const last = f.store.db.prepare("SELECT content FROM agent_requests WHERE logical='main' AND replyTo=?").all(taskLogical(one.id)).at(-1)!.content as string;
  assert.doesNotMatch(last, /备用模型/);
});

test('claude fallback: the main session out of quota rotates to the fallback seat without a handoff, its replies stay clean, and it hands back to Claude', async t => {
  const f = fixture(t);
  const claude = f.store.currentAgentSession('main')!;
  f.owner('m1', '今天天气怎么样');
  await f.pump();
  f.confirm('main', 'p1');
  // The turn had not acted yet: its transcript shows the prompt and no tool call.
  const transcript = join(f.home, 'main-p1.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', promptId: 'p1', message: { role: 'user', content: '今天天气怎么样' } })}\n`);
  f.hook('main', 'StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your usage limit · resets 3pm", prompt_id: 'p1', transcript_path: transcript });
  assert.equal(f.store.claudeAlert()?.kind, 'quota');
  assert.deepEqual(f.notices(), [alertNotice('quota', 'Codex · gpt-6.1-sol')]);
  await f.pump();
  assert.deepEqual(f.ended, [claude.id]);
  const codex = f.store.currentAgentSession('main')!;
  assert.deepEqual([codex.kind, codex.seat], ['codex', 'codex']);
  // Claude was never asked for a handoff; the owner's words went to the fallback seat.
  assert.ok(!f.prompts.some(prompt => prompt.text.startsWith('[heya 交接]')));
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /今天天气怎么样$/);
  assert.equal(f.prompts.at(-1)!.agent, codex.agentName);
  f.confirm('main', 'p2');
  f.hook('main', 'Stop', { last_assistant_message: '晴。', prompt_id: 'p2' });
  const said = f.store.list().map(row => row.content);
  assert.deepEqual(said.slice(1), ['晴。']);
  // The bar while it lasts.
  const views = alertViews(f.store.claudeAlert(), undefined, 20 * HOUR, 'Codex · gpt-6.1-sol');
  assert.deepEqual(views.map(view => [view.key, view.level]), [['claude-quota', 'error']]);
  assert.match(views[0]!.title, /^Claude 额度或订阅用完了：You've hit your usage limit/);
  assert.match(views[0]!.fix, /备用模型 Codex · gpt-6\.1-sol/);

  f.setProbe('ok');
  f.advance(CLAUDE_PROBE_MS);
  await f.pump();
  await f.pump();
  assert.equal(f.store.claudeAlert(), undefined);
  // The fallback seat writes the handoff, and the next session is Claude again.
  assert.deepEqual([f.store.agentSession(codex.id)!.pendingSeat, f.store.agentSession(codex.id)!.pendingAction], ['claude-opus', 'new']);
  assert.ok(f.prompts.at(-1)!.text.startsWith('[heya 交接]'));
  assert.equal(f.prompts.at(-1)!.agent, codex.agentName);
});

test('claude fallback: the first of main\'s backups that can answer takes over, and going back finds it after the list changed', async t => {
  // The owner's own Claude seat fails the same way and an unknown name is no seat:
  // the relay's Claude Code is the first that can answer.
  const f = fixture(t, { backups: ['claude-opus', 'missing', 'relay', 'codex'] });
  const one = f.task();
  await f.pump();
  f.confirm(taskLogical(one.id), 'a1');
  f.hook(taskLogical(one.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Login expired', prompt_id: 'a1' });
  assert.deepEqual(f.store.queuedAgentRequests(taskLogical(one.id)).map(request => request.status), ['queued']);
  assert.deepEqual([f.store.agentTask(one.id)!.seat, f.store.agentTask(one.id)!.kind], ['relay', 'claude']);
  assert.deepEqual(f.notices(), [alertNotice('auth', 'Kimi')]);
  // The owner empties the list meanwhile: going back still finds the seat it went to.
  f.setBackups([]);
  f.setProbe('ok');
  f.advance(CLAUDE_PROBE_MS);
  await f.pump();
  await f.pump();
  assert.equal(f.store.claudeAlert(), undefined);
  assert.deepEqual([f.store.agentTask(one.id)!.seat, f.store.agentTask(one.id)!.kind], ['claude-opus', 'claude']);
  assert.deepEqual(f.store.agentFallbacks(), []);
});

test('claude fallback: without a fallback seat the turn ends uncertain as before; a Claude reply takes the bar down', async t => {
  const f = fixture(t, {});
  f.owner('m1', '你好');
  await f.pump();
  f.confirm('main', 'p1');
  f.hook('main', 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 'p1' });
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.store.claudeAlert()?.kind, 'auth');
  assert.deepEqual(f.notices(), [alertNotice('auth')]);
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, 'restart');
  f.owner('m2', '在吗');
  await f.pump();
  f.confirm('main', 'p2');
  f.hook('main', 'Stop', { last_assistant_message: '在。', prompt_id: 'p2' });
  assert.equal(f.store.claudeAlert(), undefined);
  assert.equal(f.store.list().at(-1)!.content, '在。');
  // It goes again soon after: the bar is back, but no second message.
  f.owner('m3', '再试');
  await f.pump();
  f.confirm('main', 'p3');
  f.hook('main', 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 'p3' });
  assert.equal(f.store.claudeAlert()?.kind, 'auth');
  assert.equal(f.notices().length, 1);
});

test('claude token: stored through security -i, never in an argument or the output; doctor counts its days', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-token-'));
  // Only the owner, in a terminal: never a session heya started.
  const agentToken = process.env.HEYA_AGENT_TOKEN;
  t.after(() => { rmSync(home, { recursive: true, force: true }); if (agentToken === undefined) delete process.env.HEYA_AGENT_TOKEN; else process.env.HEYA_AGENT_TOKEN = agentToken; });
  process.env.HEYA_AGENT_TOKEN = 'a'.repeat(64);
  const SECRET = `sk-ant-oat01-${'x'.repeat(40)}`;
  const calls: { argv: string[]; input?: string }[] = [], out: string[] = [];
  const run: Machine['run'] = (argv, options = {}) => { calls.push({ argv, ...(options.input === undefined ? {} : { input: options.input }) }); return { status: 0, stdout: '' }; };
  const io = (token: string) => ({ read: async () => token, out: (line: string) => { out.push(line); }, err: (line: string) => { out.push(line); }, now: () => new Date(2026, 10, 4, 12).getTime() });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: { kind: 'claude', runtime: 'hc', claudeTokenCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'heya-claude-oauth', '-w'] } }));
  assert.equal(await claudeTokenCli(home, ['set'], io(SECRET), { run, user: 'at' }), 1);
  delete process.env.HEYA_AGENT_TOKEN;
  // No keychain item in the config: nothing is written.
  writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: { kind: 'claude', runtime: 'hc' } }));
  assert.equal(await claudeTokenCli(home, ['set'], io(SECRET), { run, user: 'at' }), 1);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: { kind: 'claude', runtime: 'hc', claudeTokenCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'heya-claude-oauth', '-w'] } }));
  assert.equal(await claudeTokenCli(home, ['set'], io('not a token'), { run, user: 'at' }), 1);
  assert.equal(calls.length, 0);
  // Pasted as printed: wrapped over two lines.
  assert.equal(await claudeTokenCli(home, ['set'], io(`${SECRET.slice(0, 30)}\n${SECRET.slice(30)}\n`), { run, user: 'at' }), 0);
  assert.deepEqual(calls.map(call => call.argv), [['security', '-i']]);
  assert.match(calls[0]!.input!, /^add-generic-password -U -a "at" -s "heya-claude-oauth" -T \/usr\/bin\/security -w "sk-ant-oat01-x+"\n$/);
  assert.deepEqual(readTokenRecord(home), { expires: '2027-11-04', setAt: new Date(2026, 10, 4, 12).getTime() });
  assert.ok(!out.join('\n').includes(SECRET) && !readFileSync(join(home, 'claude-token.json'), 'utf8').includes(SECRET));
  assert.equal(tokenDaysLeft(readTokenRecord(home)!, new Date(2027, 9, 21, 23).getTime()), 14);

  const m = (now: Date): Machine => ({ home, heyaHome: home, manifest: EMPTY_MANIFEST, run: () => ({ status: 0, stdout: '' }), uid: 1, user: 'at', now: now.getTime() });
  const check = (now: Date) => doctor(m(now)).find(item => item.name.startsWith('Claude 令牌'))!;
  assert.deepEqual([check(new Date(2026, 10, 5)).name, check(new Date(2026, 10, 5)).ok], ['Claude 令牌还剩 364 天（2027-11-04 到期）', true]);
  assert.deepEqual([check(new Date(2027, 9, 21)).ok, check(new Date(2027, 9, 20)).ok], [false, true]);
  assert.match(check(new Date(2027, 9, 25)).fix!, /claude setup-token/);
  const views = alertViews(undefined, readTokenRecord(home), new Date(2027, 9, 25).getTime());
  assert.deepEqual(views.map(view => [view.key, view.level, view.title]), [['claude-token', 'warn', 'Claude 令牌 10 天后（2027-11-04）到期']]);
  rmSync(join(home, 'claude-token.json'));
  assert.deepEqual([check(new Date(2026, 10, 5)).name, check(new Date(2026, 10, 5)).ok], ['Claude 令牌到期日', false]);
});

test('claude fallback: going back respects a seat the owner chose meanwhile, and a main session ended before its fallback one started', async t => {
  const f = fixture(t);
  const task = f.task();
  await f.pump();
  f.confirm(taskLogical(task.id), 't1');
  f.hook(taskLogical(task.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 't1' });
  // The owner moves the task elsewhere while Claude is out.
  f.store.setAgentTaskOptions(task.id, { seat: null, kind: 'claude', model: 'claude-sonnet-5-5', effort: 'high' });
  // The main session failed too, and the daemon stopped after ending it, before the fallback one started.
  const main = f.store.currentAgentSession('main')!;
  f.store.setAgentFallback('main', { seat: 'claude-opus', fault: 'auth', label: 'Codex · gpt-6.1-sol' }, 1);
  f.store.setAgentSessionOptions(main.id, { pendingSeat: 'codex', pendingAction: null });
  f.store.setAgentSessionStatus(main.id, 'ended', 1);
  f.store.clearClaudeAlert();
  await f.pump();
  const back = f.store.agentTask(task.id)!;
  assert.deepEqual([back.seat, back.model, back.effort], [null, 'claude-sonnet-5-5', 'high'], 'the owner\'s choice stays');
  assert.equal(f.store.agentSession(main.id)!.pendingSeat, 'claude-opus');
  assert.deepEqual(f.store.agentFallbacks(), []);
  f.owner('m1', '你好');
  await f.pump();
  assert.deepEqual([f.store.currentAgentSession('main')!.seat, f.store.currentAgentSession('main')!.kind], ['claude-opus', 'claude']);
});

test('claude fallback: Claude back before the task left it restarts the task session, for the token it now reads', async t => {
  const f = fixture(t);
  const task = f.task();
  await f.pump();
  f.confirm(taskLogical(task.id), 't1');
  const session = f.store.currentAgentSession(taskLogical(task.id))!;
  f.hook(taskLogical(task.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 't1' });
  f.store.clearClaudeAlert();
  await f.pump();
  assert.deepEqual(f.restarted, [session.id]);
  assert.equal(f.store.currentAgentSession(taskLogical(task.id))!.id, session.id);
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /\] 这是[^\n]*\n\n把登录页改好\n/);
});

// A main session on a relay account says nothing of the Claude sign-in the tasks run on.
test('claude fallback: with the main session on a relay, a task on the Claude sign-in still falls back; a relay seat\'s failure is no Claude alert', async t => {
  const f = fixture(t, { backups: ['codex'], main: 'relay', claudeApi: true });
  const relayTask = f.task('relay'), claudeTask = f.task();
  await f.pump();
  f.confirm(taskLogical(relayTask.id), 'r1');
  f.confirm(taskLogical(claudeTask.id), 'c1');
  f.hook(taskLogical(relayTask.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 'r1' });
  assert.equal(f.store.claudeAlert(), undefined);
  assert.equal(f.store.agentTask(relayTask.id)!.seat, 'relay');
  f.hook(taskLogical(claudeTask.id), 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Login expired · Please run /login', prompt_id: 'c1' });
  assert.equal(f.store.claudeAlert()?.kind, 'auth');
  assert.equal(f.store.agentTask(claudeTask.id)!.seat, 'codex');
});

test('claude fallback: /new and /seat sent while heya is on its way to the fallback seat leave that move alone', async t => {
  const f = fixture(t);
  f.owner('m1', '你好');
  await f.pump();
  f.confirm('main', 'p1');
  const main = f.store.currentAgentSession('main')!;
  f.hook('main', 'StopFailure', { error: 'authentication_failed', last_assistant_message: 'Not logged in', prompt_id: 'p1' });
  assert.deepEqual([f.store.agentSession(main.id)!.pendingSeat, f.store.agentSession(main.id)!.pendingAction], ['codex', 'fallback']);
  const busy = () => f.store.db.prepare('SELECT COUNT(*) n FROM outbox WHERE content=?').get(FALLBACK_BUSY())!.n;
  const command = (id: string, content: string) => f.router.answer({ id, requestId: `discord:${id}`, authorId: OWNER, content, dm: true });
  assert.equal(command('m2', '/new'), 'command');
  assert.equal(busy(), 1);
  assert.equal(command('m3', '/seat relay'), 'command');
  assert.equal(busy(), 2);
  assert.deepEqual([f.store.agentSession(main.id)!.pendingSeat, f.store.agentSession(main.id)!.pendingAction], ['codex', 'fallback']);
  await f.pump();
  // No handoff prompt went to the Claude that cannot answer; the next session is on the fallback seat.
  assert.deepEqual(f.ended, [main.id]);
  assert.ok(!f.prompts.some(prompt => prompt.text.startsWith('[heya 交接]')));
});
