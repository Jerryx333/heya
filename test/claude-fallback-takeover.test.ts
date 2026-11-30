import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alertNotice } from '../src/agent/claude-auth.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { TAKEOVER_TTL_MS, takeoverChoice, turnActs } from '../src/agent/main-takeover.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import type { SeatTable } from '../src/config/index.ts';
import type { AccountTable } from '../src/config/accounts.ts';
import { Store, type AgentSession } from '../src/store/index.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';

// main's backups take over in order; only a turn that had not acted is answered again
// at once, one that had acted is asked about, and a backup billed by use is asked about first.
const OWNER = 'owner', HOME = 'home-channel', HOUR = 3_600_000;
const FAKE_KEY = `sk-ant-api03-${'Q'.repeat(40)}`;
const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'low', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex · gpt-6.1-sol', model: 'gpt-6.1-sol', effort: 'medium', private: true, cost: 'paid', canMain: true, canLead: true },
  // Not private: never takes over unasked (until the owner says otherwise).
  open: { adapter: 'codex', label: 'Codex 公用', model: 'gpt-6.1', private: false, cost: 'paid', canMain: true, canLead: true },
  // Claude Code on an API account billed by use.
  metered: { adapter: 'claude', label: 'Kimi 按量', model: 'kimi-k3', private: true, cost: 'paid', canMain: true, canLead: true, account: 'relay' },
};
const accounts: AccountTable = { relay: { kind: 'api', label: '中转站', agent: 'claude', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'] } };

function fixture(t: TestContext, backups: string[], disabled: string[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-takeover-')));
  const previousHome = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  let clock = 10 * HOUR, serial = 0;
  const tokens = new Map<number, string>(), logs: string[] = [];
  const prompts: { agent: string; text: string }[] = [], ended: number[] = [];
  const start = (logical: string, seat: string | null, kind: 'claude' | 'codex') => {
    const token = generateAgentToken();
    const row = store.createAgentSession({ logical, seat, kind, agentName: `heya-${logical}-${++serial}`, cwd: home, tokenHash: hashAgentToken(token) }, clock);
    store.updateAgentSessionIds(row.id, { sessionId: `session-${serial}`, paneId: 'pane', workspaceId: `ws-${serial}` });
    store.setAgentSessionStatus(row.id, 'active', clock);
    tokens.set(row.id, token);
    return store.agentSession(row.id)!;
  };
  start('main', 'claude-opus', 'claude');
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: line => { logs.push(line); }, seats, accounts, seat: 'claude-opus',
    mainBackups: () => backups, mainBackupMetered: name => name === 'metered', disabledSeats: () => new Set(disabled),
    claudeProbe: async () => 'quota', tokenStamp: () => 1,
    herdr: { async prompt(agent, text) { prompts.push({ agent, text }); }, async getAgent() { return { pane_id: 'pane', agent_status: 'idle' }; } },
    sessions: {
      async ensure(logical = 'main') {
        let session = store.currentAgentSession(logical);
        if (!session) {
          const seat = store.previousAgentOptions('main')?.seat ?? 'claude-opus';
          session = start('main', seat, seats[seat]!.adapter as 'claude' | 'codex');
        }
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session: AgentSession) { ended.push(session.id); store.setAgentSessionStatus(session.id, 'ended', clock); },
      async restart() { return true; },
    } });
  t.after(async () => { router.close(); await router.drain(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  const spool = join(home, 'agent', 'spool');
  const hook = (event: string, payload: Record<string, unknown>) => {
    const session = store.currentAgentSession('main')!;
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(5, '0')}.json`), JSON.stringify({
      v: 1, event, token: tokens.get(session.id), receivedAt: clock, payload: { session_id: session.sessionId, ...payload } }), { mode: 0o600 });
    router.ingest();
  };
  const confirm = (id: string) => hook('UserPromptSubmit', { prompt: submitted(store, 'main', store.inFlightAgentRequests('main').map(r => r.content).join('\n\n')), prompt_id: id });
  // The turn as Claude Code writes it: the prompt, each tool call, and its result when it came back.
  const transcript = (promptId: string, calls: { name: string; input: Record<string, unknown>; done?: boolean }[]) => {
    const path = join(home, `t-${promptId}.jsonl`);
    const lines: unknown[] = [{ type: 'user', promptId, message: { role: 'user', content: 'the prompt' } }];
    calls.forEach((call, i) => {
      lines.push({ type: 'assistant', message: { id: `m${i}`, content: [{ type: 'tool_use', id: `tu${i}`, name: call.name, input: call.input }] } });
      if (call.done !== false) lines.push({ type: 'user', promptId, message: { content: [{ type: 'tool_result', tool_use_id: `tu${i}`, content: 'ok' }] } });
    });
    writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
    return path;
  };
  const fail = (promptId: string, path?: string) => hook('StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your usage limit", prompt_id: promptId,
    ...(path ? { transcript_path: path } : {}) });
  const pump = async () => { await router.pump(); await new Promise(resolve => setImmediate(resolve)); await router.drain(); };
  const question = () => {
    const row = store.db.prepare("SELECT id FROM agent_questions WHERE logical='main-takeover' ORDER BY rowid DESC LIMIT 1").get();
    return row ? store.agentQuestion(String(row.id)) : undefined;
  };
  const answer = (choice: number | string) => {
    const q = question()!;
    assert.ok(store.answerQuestion(q.id, 0, clock, 'app', () => typeof choice === 'number' ? { selected: [choice], done: true } : { selected: [], done: true, text: choice }));
  };
  const outbox = () => store.db.prepare('SELECT content FROM outbox').all().map(row => String(row.content));
  const notices = () => store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'agent-notice:claude-down:%'").all().map(row => row.content);
  return { store, router, hook, confirm, transcript, fail, pump, question, answer, outbox, notices, prompts, ended, logs,
    owner: (id: string, content: string) => router.admit({ id, requestId: `discord:${id}`, authorId: OWNER, content, dm: false, channelId: HOME }),
    advance: (ms: number) => { clock += ms; } };
}

test('takeover: a turn that only read is answered again on the backup at once', async t => {
  const f = fixture(t, ['codex']);
  f.owner('m1', '看看今天的日程');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', [{ name: 'Read', input: { file_path: '/x/a.md' } }, { name: 'Grep', input: { pattern: 'todo' } }, { name: 'WebSearch', input: { query: 'x' } }]));
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'queued');
  assert.deepEqual(f.notices(), [alertNotice('quota', 'Codex · gpt-6.1-sol')]);
  await f.pump();
  const codex = f.store.currentAgentSession('main')!;
  assert.deepEqual([codex.kind, codex.seat], ['codex', 'codex']);
  assert.equal(f.prompts.at(-1)!.agent, codex.agentName);
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /看看今天的日程$/);
  assert.equal(f.question(), undefined, 'nobody is asked');
});

test('takeover: a turn that edited and ran is not done again; the owner is asked, told what ran, and「接着做」hands it to the backup', async t => {
  const f = fixture(t, ['codex']);
  f.owner('m1', '把部署脚本改好并发布');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', [{ name: 'Read', input: { file_path: '/repo/deploy.sh' } }, { name: 'Edit', input: { file_path: '/repo/deploy.sh', old_string: 'a', new_string: 'b' } },
    { name: 'Bash', input: { command: `curl -H "Authorization: Bearer ${FAKE_KEY}" https://deploy.example.com/go`, description: '发布' }, done: false }]));
  // Not answered again; the main session still moves to the backup for what comes next.
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, 'fallback');
  await f.pump();
  const q = f.question()!;
  assert.deepEqual(q.questions[0]!.options.map(o => o.label), ['接着做', '不用']);
  const text = q.questions[0]!.question;
  assert.match(text, /Claude 额度或订阅用完了/);
  assert.match(text, /「把部署脚本改好并发布」/);
  assert.match(text, /- Edit：\/repo\/deploy\.sh/);
  assert.match(text, /- Bash：curl -H "Authorization/);
  assert.doesNotMatch(text, /Read：/, 'reading is no acting');
  assert.match(text, /不确定：\n- 最后一个调用有没有跑完不知道：Bash：curl/);
  assert.match(text, /要不要让 Codex · gpt-6\.1-sol 接着做这条？/);
  // The sample the report quotes.
  console.log(`--- takeover question sample ---\n${f.outbox().find(c => c.includes('接着做这条'))}\n---`);
  for (const content of [...f.outbox(), text, JSON.stringify(f.store.readMetadata('main-takeover')), ...f.logs]) assert.ok(!content.includes(FAKE_KEY), content);
  assert.equal(f.prompts.length, 1, 'nothing went to the backup yet');

  f.answer(0);
  await f.pump();
  const codex = f.store.currentAgentSession('main')!;
  assert.deepEqual([codex.kind, codex.seat], ['codex', 'codex']);
  const told = withoutMarker(f.prompts.at(-1)!.text);
  assert.equal(f.prompts.at(-1)!.agent, codex.agentName);
  assert.match(told, /^\[Heya 接着做\] 上一个主 Agent 做这条时出事了（Claude 额度用完）/);
  assert.match(told, /- Edit：\/repo\/deploy\.sh/);
  assert.match(told, /把部署脚本改好并发布$/);
  assert.ok(!told.includes(FAKE_KEY));
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'sending');
  assert.equal(f.store.readMetadata('main-takeover'), undefined);
});

test('takeover: 「不用」 leaves the turn that acted undone, and new messages go to the backup', async t => {
  const f = fixture(t, ['codex']);
  f.owner('m1', '清理旧分支');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', [{ name: 'Bash', input: { command: 'git branch -D old' } }]));
  await f.pump();
  f.answer(1);
  await f.pump();
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.prompts.length, 1);
  f.owner('m2', '在吗');
  await f.pump();
  assert.equal(f.store.currentAgentSession('main')!.seat, 'codex');
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /^在吗$/);
});

test('takeover: no transcript of the turn counts as acted', () => {
  const acts = turnActs(undefined, 0);
  assert.equal(acts.acted, true);
  assert.match(acts.unsure.join('；'), /会话记录里找不到这一轮/);
  assert.equal(turnActs([{ name: 'TodoWrite', input: {}, done: true }], 0).acted, false);
  assert.equal(turnActs([], 1).acted, true, 'continued after an error: the earlier rounds may have acted');
  assert.equal(turnActs([{ name: 'Task', input: { description: '查' }, done: true }], 0).acted, true, 'a subagent may act');
  // Words typed instead of a button: nothing clear is a no.
  assert.deepEqual(takeoverChoice({ acted: false, metered: true }, { selected: [], done: true, text: '不要' }), { change: false, resume: false });
  assert.deepEqual(takeoverChoice({ acted: false, metered: true }, { selected: [], done: true, text: '好，换吧' }), { change: true, resume: false });
  assert.deepEqual(takeoverChoice({ acted: true, metered: true }, { selected: [], done: true, text: '换过去，这条不用接着做' }), { change: true, resume: false });
  assert.deepEqual(takeoverChoice({ acted: true, metered: false }, { selected: [], done: true, text: '嗯？' }), { change: false, resume: false });
});

test('takeover: a backup billed by use is asked about first; the message and new ones wait, and a yes answers it there', async t => {
  const f = fixture(t, ['metered', 'codex']);
  f.owner('m1', '今天天气怎么样');
  await f.pump();
  f.confirm('p1');
  const claude = f.store.currentAgentSession('main')!;
  f.fail('p1', f.transcript('p1', []));
  // Not lost, not taken yet: the red-bar notice names no backup.
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'queued');
  assert.deepEqual(f.notices(), [alertNotice('quota')]);
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, null);
  await f.pump();
  const q = f.question()!;
  assert.deepEqual(q.questions[0]!.options.map(o => o.label), ['换过去', '不换']);
  assert.match(q.questions[0]!.question, /它还没开始动手。\n下一个备用是 Kimi 按量，按量付费。改用它回答吗？/);
  f.owner('m2', '还有明天');
  await f.pump();
  assert.equal(f.prompts.length, 1, 'main waits for the owner');
  assert.deepEqual(['discord:m1', 'discord:m2'].map(id => f.store.agentRequest(id)!.status), ['queued', 'queued']);

  f.answer(0);
  await f.pump();
  assert.deepEqual(f.ended, [claude.id]);
  const kimi = f.store.currentAgentSession('main')!;
  assert.deepEqual([kimi.kind, kimi.seat], ['claude', 'metered']);
  assert.equal(f.prompts.at(-1)!.agent, kimi.agentName);
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /今天天气怎么样\n\n还有明天$/);
  assert.equal((f.store.readMetadata('main-metered-ok') as { seat: string }).seat, 'metered');
});

// a no to the backup billed by use is "spend nothing this time", not "keep Claude".
test('takeover: a no to the backup billed by use goes on to the next free private one, which answers the message', async t => {
  const f = fixture(t, ['metered', 'codex']);
  f.owner('m1', '今天天气怎么样');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', []));
  await f.pump();
  f.answer(1);
  await f.pump();
  const codex = f.store.currentAgentSession('main')!;
  assert.deepEqual([codex.kind, codex.seat], ['codex', 'codex']);
  assert.equal(f.prompts.at(-1)!.agent, codex.agentName);
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /今天天气怎么样$/);
  assert.ok(f.outbox().some(c => c.startsWith('没用按量付费的 Kimi 按量，改由 Codex · gpt-6.1-sol 回答，那条消息由它重答')));
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM agent_questions WHERE logical='main-takeover'").get()!.n, 1, 'asked once');
  assert.equal(f.store.readMetadata('main-takeover'), undefined);
});

test('takeover: a no with no free private backup left stops and says so; main is not asked about one billed by use again in this outage', async t => {
  const f = fixture(t, ['metered', 'open']);
  f.owner('m1', '今天天气怎么样');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', []));
  await f.pump();
  f.answer(1);
  await f.pump();
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.store.currentAgentSession('main')!.seat, 'claude-opus');
  assert.ok(f.outbox().some(c => c.startsWith('主 Agent 用不了，没换：没用按量付费的 Kimi 按量，也没有不收钱的私密备用可换。那条消息没有回答')));
  assert.equal(f.store.agentFallbacks().length, 0);
  // The next message goes to Claude as before, fails as before, and nobody is asked again.
  f.owner('m2', '在吗');
  await f.pump();
  f.confirm('p2');
  f.fail('p2', f.transcript('p2', []));
  assert.equal(f.store.agentRequest('discord:m2')!.status, 'uncertain');
  await f.pump();
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM agent_questions WHERE logical='main-takeover'").get()!.n, 1);
});

test('takeover: a question about the backup billed by use that runs out is a no: the next free private one answers', async t => {
  const f = fixture(t, ['metered', 'codex']);
  f.owner('m1', '今天天气怎么样');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', []));
  await f.pump();
  assert.equal(f.question()!.status, 'pending');
  f.advance(TAKEOVER_TTL_MS);
  await f.pump();
  assert.equal(f.question()!.status, 'expired');
  assert.equal(f.store.currentAgentSession('main')!.seat, 'codex');
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /今天天气怎么样$/);
  assert.equal(f.store.readMetadata('main-metered-ok'), undefined);
});

test('takeover: acted, a no to the one billed by use: the owner is asked once about the free one carrying on; a typed「接着做」stands', async t => {
  const f = fixture(t, ['metered', 'codex']);
  f.owner('m1', '发版');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', [{ name: 'Write', input: { file_path: '/repo/CHANGELOG.md', content: 'x' } }]));
  await f.pump();
  const first = f.question()!;
  f.answer(2);
  await f.pump();
  await f.pump(); // The card about the free one goes up on the next pass.
  // Moved to the free one; the turn that acted is not done again until the owner says so, on a card about that one.
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.prompts.length, 1);
  const q = f.question()!;
  assert.notEqual(q.id, first.id);
  assert.deepEqual(q.questions[0]!.options.map(o => o.label), ['接着做', '不用']);
  assert.match(q.questions[0]!.question, /要不要让 Codex · gpt-6\.1-sol 接着做这条？/);
  f.answer(0);
  await f.pump();
  assert.equal(f.store.currentAgentSession('main')!.seat, 'codex');
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /^\[Heya 接着做\][\s\S]*发版$/);

  // Typed on the first card: no to the one billed by use, yes to carrying on. Not asked again.
  const g = fixture(t, ['metered', 'codex']);
  g.owner('m1', '发版');
  await g.pump();
  g.confirm('p1');
  g.fail('p1', g.transcript('p1', [{ name: 'Write', input: { file_path: '/repo/CHANGELOG.md', content: 'x' } }]));
  await g.pump();
  g.answer('不换，这条接着做');
  await g.pump();
  assert.equal(g.store.db.prepare("SELECT count(*) n FROM agent_questions WHERE logical='main-takeover'").get()!.n, 1);
  assert.equal(g.store.currentAgentSession('main')!.seat, 'codex');
  assert.match(withoutMarker(g.prompts.at(-1)!.text), /^\[Heya 接着做\][\s\S]*发版$/);
});

test('takeover: Claude back while a card asks whether the free backup carries on: the card goes, the message stays uncertain, and the owner is told', async t => {
  const f = fixture(t, ['codex']);
  f.owner('m1', '清理旧分支');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', [{ name: 'Bash', input: { command: 'git branch -D old' } }]));
  await f.pump();
  assert.equal(f.question()!.status, 'pending');
  f.store.clearClaudeAlert();
  await f.pump();
  assert.equal(f.question()!.status, 'ended');
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.ok(f.outbox().includes('Claude 已恢复。那条之前动过手，没有接着做；要不要重做请直接说。'));
  assert.equal(f.store.readMetadata('main-takeover'), undefined);
  assert.equal(f.prompts.length, 1, 'nothing done again by itself');
  assert.equal(f.store.agentFallbacks().length, 0, 'main goes back to Claude');
});

test('takeover: acted and the next one billed by use: one question asks both', async t => {
  const f = fixture(t, ['metered']);
  f.owner('m1', '发版');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', [{ name: 'Write', input: { file_path: '/repo/CHANGELOG.md', content: 'x' } }]));
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.equal(f.store.currentAgentSession('main')!.pendingAction, null, 'not switched before the yes');
  await f.pump();
  const q = f.question()!;
  assert.deepEqual(q.questions[0]!.options.map(o => o.label), ['换过去，接着做这条', '换过去，这条不用接着做', '不换']);
  assert.match(q.questions[0]!.question, /- Write：\/repo\/CHANGELOG\.md/);
  f.answer(0);
  await f.pump();
  const kimi = f.store.currentAgentSession('main')!;
  assert.equal(kimi.seat, 'metered');
  assert.match(withoutMarker(f.prompts.at(-1)!.text), /^\[Heya 接着做\][\s\S]*发版$/);
});

test('takeover: a backup that is not private or is stopped is skipped for the next in the list; none left is as before', async t => {
  const f = fixture(t, ['open', 'metered', 'codex'], ['metered']);
  f.owner('m1', '你好');
  await f.pump();
  f.confirm('p1');
  f.fail('p1', f.transcript('p1', []));
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'queued');
  assert.equal(f.store.currentAgentSession('main')!.pendingSeat, 'codex');
  assert.ok(f.logs.some(line => line.includes('backup-skipped:not-private') && line.includes('"open"')));

  const g = fixture(t, ['open']);
  g.owner('m1', '你好');
  await g.pump();
  g.confirm('p1');
  g.fail('p1', g.transcript('p1', []));
  assert.equal(g.store.agentRequest('discord:m1')!.status, 'uncertain');
  assert.deepEqual(g.notices(), [alertNotice('quota')]);
  assert.equal(g.question(), undefined);
});
