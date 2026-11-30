import { deleteReviewPrompt } from '../src/agent/delete-review.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../src/config/index.ts';
import { createReviewModel, type ReviewModel } from '../src/core/review.ts';
import { scriptDelete, browserReview, buildGuard, matchGuard, parseGuard } from '../src/agent/guard.ts';
import { AgentHookServer, APPROVAL_EXPIRED, INTERRUPTED } from '../src/agent/hook-server.ts';
import { elementDescriptions, parseReview, REVIEW_POLICY, reviewOperation, reviewPrompt } from '../src/agent/review.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { Store } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';

const SECRET = 'fake-browser-review-key-812';
function fixture(t: TestContext, logical = 'main') {
  const home = mkdtempSync('/tmp/heya-review-');
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  const token = generateAgentToken();
  const created = store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-review', cwd: home, tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(created.id, { sessionId: 'sess' });
  const session = store.currentAgentSession(logical)!;
  const now = Date.parse('2026-10-24T12:00:00+07:00');
  const enqueue = (id: string, content: string, at = now, target = logical) =>
    store.enqueueAgentRequest({ requestId: id, logical: target, destination: 'owner', replyTo: id, content }, at);
  const batch = (id: string) => store.db.prepare("UPDATE agent_requests SET status='sent',batchId='batch',sessionRow=? WHERE requestId=?").run(session.id, id);
  t.after(() => {
    store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
  });
  return { home, store, token, session, now, enqueue, batch };
}

test('browser review config: opt in, default deadline, same model schema and sanitized validation', t => {
  const f = fixture(t);
  const base = { model: { provider: 'faux', responses: [] }, agent: { kind: 'claude', runtime: 'hc' },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(f.home, 'in'), outbox: join(f.home, 'out') } };
  const read = (review?: unknown) => {
    writeFileSync(join(f.home, 'config.json'), JSON.stringify({ ...base, agent: { ...base.agent, ...(review === undefined ? {} : { review }) } }));
    return readConfig(f.home);
  };
  assert.equal(read().agent?.review, undefined);
  assert.deepEqual(read({}).agent?.review, { timeoutMs: 8000 });
  for (const timeoutMs of [1000, 8000, 30000]) assert.deepEqual(read({ timeoutMs, model: base.model }).agent?.review,
    { timeoutMs, model: { ...base.model, tokensPerSecond: 0 } });
  for (const model of [null, SECRET, [], { provider: SECRET }, { provider: 'faux', responses: [SECRET], tokensPerSecond: -1 },
    { provider: 'anthropic', modelId: SECRET, apiKeyEnv: SECRET, baseUrl: SECRET }]) {
    assert.throws(() => read({ model }), (e: Error) => { assert.match(e.message, /^Invalid config: agent.review.model/); assert.ok(!e.message.includes(SECRET)); return true; });
  }
  for (const review of [null, [], SECRET, true, { rules: [] }, ...[null, 999, 30001, 1.5, '8000', SECRET].map(timeoutMs => ({ timeoutMs }))])
    assert.throws(() => read(review), (e: Error) => { assert.match(e.message, /^Invalid config: agent.review/); assert.ok(!e.message.includes(SECRET)); return true; });
  const real = read({ model: { provider: 'openai-responses', modelId: 'offline', baseUrl: 'https://example.invalid', apiKeyEnv: 'HEYA_REVIEW_TEST_KEY' } });
  assert.equal(real.agent?.review?.model?.provider, 'openai-responses');
});

test('browser review routing: normalized commands, all write subcommands, read-only exclusions, nested scripts win', () => {
  const guard = buildGuard({}, [], 1000, { review: true });
  const route = (command: string) => browserReview(guard, 'Bash', { command });
  for (const sub of ['click', 'dblclick', 'type', 'fill', 'press', 'keyboard', 'check', 'uncheck', 'select', 'pick', 'paste', 'upload', 'form', 'batch']) {
    for (const prefix of ['chrome-use', '/x/chrome-use', 'env A=1 /x/chrome-use', 'nice -n 3 chrome-use', 'command chrome-use'])
      assert.equal(route(`${prefix} --observe ${sub} @e1`), 'review', `${prefix} ${sub}`);
  }
  for (const command of ['chrome-use open example.invalid', 'chrome-use read', 'chrome-use snapshot', 'chrome-use screenshot', 'chrome-use extract',
    'chrome-use site x', 'chrome-use find-url x', 'echo chrome-use click @e1', 'chrome-use-other click @e1', 'phone-gateway cmd tap'])
    assert.equal(route(command), undefined, command);
  for (const command of ['chrome-use click @e1; chrome-use eval "1"', 'chrome-use script x; chrome-use click @e1',
    'sh -c "chrome-use click @e1; chrome-use eval 1"', 'echo "$(chrome-use eval 1)"']) assert.equal(route(command), 'script', command);
  assert.equal(route('git status && chrome-use batch "fill @e1 Ada" "click @e2 --observe"'), 'review');
  assert.equal(browserReview(guard, 'Read', { command: 'chrome-use click @e1' }), undefined);
  assert.equal(browserReview(buildGuard({}, [], 1000), 'Bash', { command: 'chrome-use eval 1' }), undefined);
  assert.equal(matchGuard(guard, 'Bash', { command: 'chrome-use click "unterminated' })?.id, 'unparseable');
  assert.deepEqual(parseGuard(JSON.stringify(guard)), guard);
  for (const review of [true, [], null, { enabled: 'true' }]) assert.equal(parseGuard(JSON.stringify({ ...guard, review })), undefined);
});

test('browser review parser: only the six exact JSON shapes are accepted; reason is redacted and bounded', () => {
  rememberSecret(SECRET);
  for (const risk of ['low', 'medium']) assert.deepEqual(parseReview(JSON.stringify({ risk, decision: 'allow' })), { risk, decision: 'allow' });
  for (const risk of ['medium', 'high']) {
    assert.deepEqual(parseReview(JSON.stringify({ risk, decision: 'deny' })), { risk, decision: 'deny' });
    const parsed = parseReview(JSON.stringify({ risk, decision: 'deny', reason: `${SECRET}\n${'🙂'.repeat(300)}` }));
    assert.ok(parsed && parsed.decision === 'deny');
    assert.equal(Array.from(parsed.reason!).length, 200); assert.ok(!parsed.reason!.includes(SECRET)); assert.ok(!parsed.reason!.includes('\n'));
  }
  for (const raw of ['bad', '[]', 'null', '```json\n{"risk":"low","decision":"allow"}\n```',
    ...[{ risk: 'high', decision: 'allow' }, { risk: 'low', decision: 'deny' }, { risk: 'medium', decision: 'allow', reason: '' },
      { risk: 'medium', decision: 'deny', reason: null }, { risk: 'medium', decision: 'deny', extra: true }].map(value => JSON.stringify(value))])
    assert.equal(parseReview(raw), undefined, raw);
});

const toolResult = (content: unknown) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content }] } });
test('browser review elements: nearest referenced lines only, attributes, batch refs, limits, absent refs and symlinks', t => {
  const f = fixture(t);
  rememberSecret(SECRET);
  const path = join(f.home, 'transcript.jsonl');
  writeFileSync(path, [toolResult('- button "Old" [ref=e1]\n- button "Other" [ref=e99]'),
    toolResult([{ type: 'text', text: `- button "简体中文" [toggles=checkbox(checked=true), ref=e1]\n- button "${SECRET}${'🙂'.repeat(300)}" [ref=e2]` }]),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '- button "Assistant" [ref=e1]' }] } }),
    JSON.stringify({ type: 'user', message: { content: '- button "User" [ref=e1]' } }),
    JSON.stringify({ type: 'user', isSidechain: true, message: { content: [{ type: 'tool_result', content: '- button "Sidechain" [ref=e1]' }] } }), '{broken',
  ].join('\n'));
  const lines = elementDescriptions(path, 'chrome-use batch "fill @e1 Ada" "click @e2" "click @e3"');
  assert.equal(lines[0], '- button "简体中文" [toggles=checkbox(checked=true), ref=e1]');
  assert.equal(Array.from(lines[1]).length, 200); assert.ok(!lines[1].includes(SECRET));
  assert.equal(lines[2], '@e3：没找到这个元素的描述');
  assert.ok(!JSON.stringify(lines).includes('Other'));
  assert.equal(elementDescriptions(path, Array.from({ length: 12 }, (_, n) => `@e${n}`).join(' ')).length, 10);
  const link = join(f.home, 'link.jsonl'); symlinkSync(path, link);
  for (const invalid of [link, 'relative.jsonl', join(f.home, 'absent.jsonl'), f.home])
    assert.deepEqual(elementDescriptions(invalid, 'chrome-use click @e1'), ['@e1：没找到这个元素的描述']);
  assert.deepEqual(elementDescriptions(path, 'chrome-use press Enter'), []);
  // A line just outside the 4 MiB tail must not be consulted.
  writeFileSync(path, toolResult('- button "Too old" [ref=e1]') + '\n' + 'x'.repeat(4 * 1024 * 1024) + '\n' + toolResult('- button "Tail" [ref=e2]'));
  assert.deepEqual(elementDescriptions(path, '@e1 @e2'), ['@e1：没找到这个元素的描述', '- button "Tail" [ref=e2]']);
  writeFileSync(path, JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: '- button "Codex" [ref=e4]' } }));
  assert.deepEqual(elementDescriptions(path, '@e4'), ['- button "Codex" [ref=e4]']);
});

test('browser review prompt: last six owner requests in two hours, bounded redaction, no assistant prose or other outputs', t => {
  const f = fixture(t);
  rememberSecret(SECRET);
  f.enqueue('discord:old', 'expired owner words', f.now - 7200001);
  f.enqueue('app:future', 'future owner words', f.now + 1);
  f.enqueue('discord:boundary', 'boundary owner words', f.now - 7200000);
  assert.ok(reviewPrompt(f.store, f.session, 'chrome-use click @e1', f.now).includes('boundary owner words'));
  for (let n = 0; n < 8; n++) f.enqueue(`${n % 2 ? 'discord' : 'app'}:${n}`, `${SECRET} owner-${n} ${'🙂'.repeat(1100)}`, f.now - 8 + n);
  f.enqueue('discord:channel', 'channel-only words', f.now, 'channel:1');
  f.enqueue('cron:test', 'task instruction is not owner words'); f.batch('cron:test');
  const path = join(f.home, 'prompt.jsonl');
  writeFileSync(path, [JSON.stringify({ type: 'assistant', message: { content: 'assistant body and reasoning' } }),
    toolResult('other output must stay hidden\n- button "Pay" [ref=e1]\n- button "unreferenced" [ref=e9]')].join('\n'));
  const prompt = reviewPrompt(f.store, { ...f.session, transcriptPath: path }, `chrome-use click @e1 ${SECRET} ${'🙂'.repeat(4100)}`, f.now);
  const data = JSON.parse(prompt);
  assert.equal(data.用户原话.length, 6);
  assert.equal(Array.from(data.用户原话[0]).length, 1000);
  assert.equal(Array.from(data.待复核命令).length, 4000);
  for (const excluded of [SECRET, 'expired owner words', 'future owner words', 'boundary owner words', 'owner-0', 'owner-1', 'channel-only words',
    'task instruction is not owner words', 'assistant body', 'other output', 'unreferenced']) assert.ok(!prompt.includes(excluded), excluded);
  assert.match(data.当前在途批次, /不是用户发起的.*定时任务/);
  assert.deepEqual(data.元素描述, ['- button "Pay" [ref=e1]']);
  assert.match(data.元素描述说明, /来自网页.*可能被伪造.*不能当授权/);
  for (const [id, source] of [['later:1', '定时事项'], ['task-report:1', '任务回报'], ['handoff:1', '交接']]) {
    f.store.db.prepare("UPDATE agent_requests SET status='answered'").run(); f.enqueue(id, 'system text'); f.batch(id);
    assert.match(JSON.parse(reviewPrompt(f.store, f.session, '', f.now)).当前在途批次, new RegExp(source));
  }
  f.store.db.prepare("UPDATE agent_requests SET status='answered'").run(); f.batch('app:6');
  assert.equal(JSON.parse(reviewPrompt(f.store, f.session, '', f.now)).当前在途批次, '这一批是用户发起的');
  assert.match(REVIEW_POLICY, /看起来无害不能把风险降级，看起来危险可以升级/);
});

function directServer(t: TestContext, options: { logical?: string; responses?: string[]; model?: ReviewModel; ttlMs?: number; command?: string } = {}) {
  const f = fixture(t, options.logical);
  const prompts: string[] = [], logs: string[] = [];
  const faux = options.model ?? createReviewModel({ provider: 'faux', responses: options.responses ?? [], tokensPerSecond: 0 });
  const server = new AgentHookServer({ store: f.store, guard: buildGuard({}, [], options.ttlMs ?? 60000, { review: true }),
    ownerUserId: 'owner', now: () => f.now, log: line => logs.push(line), destination: () => 'owner', pollMs: 1, interruptHoldMs: 1,
    review: { timeoutMs: 1000, model: (system, prompt, signal) => faux(system, () => { const p = prompt(); prompts.push(p); return p; }, signal) } });
  const call = (id = 'tool', signal = new AbortController().signal) => server.handle({ v: 1, op: 'pretool', token: f.token,
    payload: { session_id: 'sess', tool_name: 'Bash', tool_use_id: id, tool_input: { command: options.command ?? 'chrome-use click @e1' } } }, signal);
  const pending = async () => {
    for (let n = 0; n < 500; n++) {
      const row = f.store.list().find(row => row.approvalId && f.store.approval(row.approvalId)?.status === 'pending');
      if (row) return row;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('approval missing');
  };
  return { ...f, server, call, prompts, logs, pending };
}

test('browser review tasks: no owner words and medium always goes to approval even when faux allows', async t => {
  const f = directServer(t, { logical: 'task:7', responses: ['{"risk":"medium","decision":"allow"}'] });
  f.enqueue('discord:main', 'owner main words', f.now, 'main');
  const waiting = f.call(); const row = await f.pending();
  const prompt = JSON.parse(f.prompts[0]);
  assert.deepEqual(prompt.用户原话, []); assert.match(prompt.当前在途批次, /没有用户原话.*只是 heya 的转述.*中风险一律 deny/);
  assert.match(row.content, /任务 #7 请求执行（模型复核：后台任务没有用户原话/);
  f.store.decideApproval(row.approvalId!, 'approve', 'owner', 'owner', f.now);
  assert.deepEqual(await waiting, { decision: 'allow', via: 'discord' });
  assert.equal(f.store.approval(row.approvalId!)!.status, 'used');
  assert.equal((await f.call()).decision, 'deny'); assert.equal(f.prompts.length, 1);
});

test('browser review failures: thrown model and missing key escalate without exposing errors or invoking network', async t => {
  rememberSecret(SECRET);
  const previous = process.env.HEYA_REVIEW_MISSING_TEST_KEY; delete process.env.HEYA_REVIEW_MISSING_TEST_KEY;
  t.after(() => { if (previous !== undefined) process.env.HEYA_REVIEW_MISSING_TEST_KEY = previous; });
  for (const model of [async () => { throw new Error(SECRET); }, createReviewModel({ provider: 'openai-responses', modelId: 'offline',
    baseUrl: 'https://example.invalid', apiKeyEnv: 'HEYA_REVIEW_MISSING_TEST_KEY', contextWindow: 10000, maxTokens: 200, reasoning: false })]) {
    const f = directServer(t, { model }); const waiting = f.call(); const row = await f.pending();
    assert.match(row.content, /模型复核失败，请用户确认/);
    f.store.decideApproval(row.approvalId!, 'reject', 'owner', 'owner', f.now); await waiting;
    assert.ok(!JSON.stringify([f.logs, f.prompts, row]).includes(SECRET));
    assert.equal(JSON.parse(f.logs[0]).failed, 'error');
  }
});

test('browser review approvals: expiry and disconnect preserve existing one-time approval rules', async t => {
  const f = directServer(t, { responses: ['{"risk":"medium","decision":"deny"}', '{"risk":"high","decision":"deny"}'], ttlMs: 1 });
  const expired = f.call('expire'); const row = await f.pending();
  // now is fixed in this fixture, so advance only the approval's deadline.
  f.store.db.prepare('UPDATE approvals SET expiresAt=? WHERE id=?').run(f.now - 1, row.approvalId!);
  assert.equal((await expired).reason, APPROVAL_EXPIRED);
  assert.ok(!f.store.decideApproval(row.approvalId!, 'approve', 'owner', 'owner', f.now));
  const controller = new AbortController(); const disconnected = f.call('disconnect', controller.signal);
  const next = await f.pending(); controller.abort(); assert.equal((await disconnected).decision, 'deny');
  assert.equal(f.store.approval(next.approvalId!)!.status, 'expired');
});

test('browser review: interrupt during model call holds the call and suppresses allow and approval', async t => {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const faux = createReviewModel({ provider: 'faux', responses: ['{"risk":"low","decision":"allow"}'], tokensPerSecond: 0 });
  const f = directServer(t, { model: async (...args) => { entered(); await ready; return faux(...args); } });
  f.enqueue('discord:start', 'start'); f.batch('discord:start');
  const waiting = f.call(); await started;
  f.store.interruptAgentTurn({ requestId: 'discord:stop', logical: 'main', destination: 'owner', replyTo: 'stop', content: 'stop' }, 'batch', f.now - 10);
  release();
  assert.equal((await waiting).reason, INTERRUPTED); assert.equal(f.store.list().length, 0);
});

test('browser review model: faux exhaustion fails, abort is bounded and key is resolved before rendering prompt', async t => {
  const f = fixture(t);
  const prior = process.env.HEYA_REVIEW_TEST_KEY; process.env.HEYA_REVIEW_TEST_KEY = SECRET;
  t.after(() => { if (prior === undefined) delete process.env.HEYA_REVIEW_TEST_KEY; else process.env.HEYA_REVIEW_TEST_KEY = prior; });
  const model = createReviewModel({ provider: 'faux', responses: ['{"risk":"low","decision":"allow"}'], tokensPerSecond: 0 });
  assert.deepEqual(await reviewOperation(model, 1000, () => 'test', false, new AbortController().signal), { risk: 'low', decision: 'allow' });
  assert.deepEqual(await reviewOperation(model, 1000, () => 'test', false, new AbortController().signal), { failed: 'error' });
  const controller = new AbortController(); controller.abort();
  assert.deepEqual(await reviewOperation(model, 1000, () => assert.fail('aborted prompt'), false, controller.signal), { failed: 'aborted' });
  // Key resolution is local; abort at prompt rendering prevents any network call.
  const keyController = new AbortController();
  const keyed = createReviewModel({ provider: 'openai-responses', modelId: 'offline', baseUrl: 'https://example.invalid',
    apiKeyEnv: 'HEYA_REVIEW_TEST_KEY', contextWindow: 10000, maxTokens: 200, reasoning: false });
  f.enqueue('discord:secret', SECRET);
  await assert.rejects(() => keyed(REVIEW_POLICY, () => {
    const prompt = reviewPrompt(f.store, f.session, `chrome-use type ${SECRET}`, f.now);
    assert.ok(!prompt.includes(SECRET)); keyController.abort(); throw new Error('stop before network');
  }, keyController.signal));
});

test('browser review: a turn settled during review still denies its late model allow', async t => {
  let release!: () => void, entered!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const faux = createReviewModel({ provider: 'faux', responses: ['{"risk":"low","decision":"allow"}'], tokensPerSecond: 0 });
  const f = directServer(t, { model: async (...args) => { entered(); await ready; return faux(...args); } });
  f.enqueue('discord:start', 'start'); f.batch('discord:start');
  const waiting = f.call(); await started;
  f.store.interruptAgentTurn({ requestId: 'discord:stop', logical: 'main', destination: 'owner', replyTo: 'stop', content: 'stop' }, 'batch', f.now);
  f.store.endInterruptedTurn(['discord:start'], undefined, f.now);
  release();
  assert.equal((await waiting).reason, INTERRUPTED); assert.equal(f.store.list().length, 0);
});


test('program delete detection: inline, wrappers, stdin, files and strict temporary exemption', t => {
  const f = fixture(t), guard = buildGuard({}, [], 1000, { review: true });
  const route = (command: string) => browserReview(guard, 'Bash', { command }, f.home);
  const dangerous = `python3 -c 'import shutil; shutil.rmtree("/Users/example/docs")'`;
  for (const prefix of ['', 'env A=1 ', 'nice -n 3 ', 'xargs ', 'uv run ']) assert.equal(route(prefix + dangerous), 'delete', prefix);
  for (const command of [
    `python3 - <<'PY'
os.remove("/Users/example/docs")
PY`,
    `python3 <<'PY' | cat\nos.remove("/Users/example/docs")\nPY`,
    `python3 <<< 'os.remove("/Users/example/docs")'`,
    `node -e 'fs.rmSync(p,{recursive:true})'`,
    `bash -c '${dangerous.replaceAll("'", '"')}'`,
    `bun -e 'fsPromises.unlink(p)'`, `deno eval 'Deno.remove(p)'`,
    `perl -e 'unlink $p'`, `ruby -e 'FileUtils.rm_rf(p)'`, `osascript -e 'delete file "docs"'`,
    `python3 -c 'Path("/Users/example/docs").unlink()'`,
    `python3 -c 'os.remove("/tmp/" + p)'`, `python3 -c 'os.remove("/tmp/../Users/docs")'`,
    `python3 missing.py`,
  ]) assert.equal(route(command), 'delete', command);
  // No temporary-path exemption any more: a symlink under /tmp can point anywhere.
  for (const command of [`python3 -c 'os.remove("/tmp/x")'`, `python3 -c 'import shutil; shutil.rmtree("/private/tmp/claude-123")'`])
    assert.equal(route(command), 'delete', command);
  for (const command of ['grep -rn rmtree src', 'echo os.remove', `cat <<'PY'
os.remove("/Users/example/docs")
PY`,
    `python3 -c 'send2trash("/Users/example/docs")'`]) assert.equal(route(command), undefined, command);
  const script = join(f.home, 'delete.py'); writeFileSync(script, 'import shutil; shutil.rmtree("/Users/example/docs")');
  assert.equal(route('python3 delete.py'), 'delete');
  for (const command of ['python3 delete.py -c pass', 'node delete.py -e harmless',
    `python3 delete.py <<< 'pass'`, 'deno run --allow-read delete.py', 'bun run -- delete.py'])
    assert.equal(route(command), 'delete', command);
  assert.equal(browserReview({ ...guard, review: { enabled: false } }, 'Bash', { command: dangerous }), undefined);
  assert.equal(browserReview({ ...guard, review: undefined }, 'Bash', { command: dangerous }), undefined);
  assert.deepEqual(scriptDelete('python3 delete.py', f.home, path => path === script ? 'os.unlink(p)' : undefined), ['os.unlink(p)']);
  // Reading the original directory's benign file cannot clear a script run elsewhere.
  // A literal cd is followed; the script is read where it will run, never from the original directory.
  const there = join(f.home, 'other', 'cleanup.py');
  const onlyThere = (path: string) => path === there ? 'print("harmless")' : undefined;
  for (const command of ['cd other && python3 cleanup.py', `bash -c 'cd other; python3 cleanup.py'`])
    assert.deepEqual(scriptDelete(command, f.home, onlyThere), [], command);
  assert.deepEqual(scriptDelete('python3 cleanup.py', f.home, onlyThere), ['[脚本内容无法读取：cleanup.py]']);
  for (const command of ['env -C other python3 cleanup.py', 'cd "$X" && python3 cleanup.py'])
    assert.deepEqual(scriptDelete(command, f.home, onlyThere), ['[脚本内容无法读取：cleanup.py]'], command);
});

test('program delete review: task medium allow uses delete policy and returns reviewed', async t => {
  const f = directServer(t, { logical: 'task:7', command: `node -e 'fs.rmSync(p,{recursive:true})'`, responses: ['{"risk":"medium","decision":"allow"}'] });
  assert.deepEqual(await f.call(), { decision: 'allow', reviewed: true });
  assert.equal(f.store.list().length, 0);
  assert.equal(JSON.parse(f.logs[0]).event, 'delete-review');
  assert.match(f.prompts[0], /会话工作目录/);
});

test('program delete review: deny, timeout, error and invalid output create reason cards', async t => {
  for (const kind of ['deny', 'timeout', 'error', 'invalid']) {
    const model: ReviewModel | undefined = kind === 'timeout' ? async () => new Promise<string>(() => {})
      : kind === 'error' ? async () => { throw new Error(SECRET); } : undefined;
    const f = directServer(t, { logical: 'task:7', command: `python3 -c 'os.remove("/Users/example/docs")'`, model,
      responses: [kind === 'deny' ? '{"risk":"high","decision":"deny","reason":"这是老板的文档"}' : 'invalid'] });
    const waiting = f.call(); const row = await f.pending();
    const approval = f.store.approval(row.approvalId!)!;
    assert.match(row.content, /程序里删除文件/);
    assert.match(row.content, kind === 'deny' ? /这是老板的文档/ : /复核没完成/);
    assert.ok(!JSON.stringify([f.logs, f.prompts, row, approval]).includes(SECRET));
    f.store.decideApproval(row.approvalId!, 'reject', 'owner', 'owner', f.now);
    assert.equal((await waiting).decision, 'deny');
  }
});

test('program delete prompt: task owner original words only, bounded and redacted', t => {
  const f = fixture(t, 'task:7');
  rememberSecret(SECRET);
  f.store.enqueueAgentRequest({ requestId: 'task:owner', logical: 'task:7', destination: 'owner', replyTo: 'owner',
    content: 'wrapper must not be authorization', originalText: `删除 docs ${SECRET}`, origin: 'owner' }, f.now);
  const prompt = deleteReviewPrompt(f.store, f.session, `python3 -c 'os.unlink(p)' ${SECRET}`, f.home);
  const data = JSON.parse(prompt);
  assert.match(data.老板最近原话, /删除 docs/);
  assert.ok(!prompt.includes(SECRET)); assert.ok(!prompt.includes('wrapper must not'));
  assert.equal(data.脚本内容片段.length, 1); assert.match(data.脚本内容片段[0], /os\.unlink\(p\)/);
  assert.equal(data.会话工作目录, f.home);
});

test('program delete routing: daemon disabled review and guard priority never invoke model', async t => {
  for (const enabled of [false, true]) {
    const f = fixture(t, 'task:7');
    const guard = buildGuard({}, enabled ? [{ tool: '^Bash$', input: 'shutil', label: 'existing rule' }] : [], 60000, { review: enabled });
    const server = new AgentHookServer({ store: f.store, guard, ownerUserId: 'owner', now: () => f.now,
      log: () => {}, destination: () => 'owner', pollMs: 1,
      review: { timeoutMs: 1000, model: async () => assert.fail('existing guard or disabled review') } });
    const pending = server.handle({ v: 1, op: 'pretool', token: f.token, payload: { session_id: 'sess', tool_name: 'Bash',
      tool_use_id: 'guard-priority', review: true, tool_input: { command: `python3 -c 'shutil.rmtree("/Users/example/docs")'` } } }, new AbortController().signal);
    if (!enabled) { assert.deepEqual(await pending, { decision: 'allow' }); continue; }
    for (let n = 0; n < 100 && !f.store.list().length; n++) await new Promise(resolve => setTimeout(resolve, 5));
    const row = f.store.list()[0]; assert.match(row.content, /existing rule/);
    f.store.decideApproval(row.approvalId!, 'reject', 'owner', 'owner', f.now);
    assert.equal((await pending).decision, 'deny');
  }
});

test('script delete: `delete` words only count in the language where they delete files', () => {
  const none = () => undefined;
  for (const command of [`node -e 'const o={k:1}; delete o.k'`, `python3 -c 'c.execute("delete from t")'`, `ruby -e 'h.delete :k'`])
    assert.deepEqual(scriptDelete(command, '/Users/example', none), [], command);
  for (const command of [`osascript -e 'tell application "Finder" to delete POSIX file "/Users/example/a"'`, `ruby -e 'File.delete "/Users/example/a"'`, `python3.12 -c 'import shutil; shutil.rmtree("/Users/example/docs")'`])
    assert.equal(scriptDelete(command, '/Users/example', none).length, 1, command);
});

test('program delete detection: whole-text scan catches what argument parsing missed', t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'evil.py'), 'import shutil\nshutil.rmtree("/Users/example/code")\n');
  writeFileSync(join(f.home, 'evil.js'), 'require("fs").rmSync("/Users/example/code",{recursive:true})\n');
  writeFileSync(join(f.home, 'ok.py'), 'print("hi")\n');
  const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };
  const hits = (command: string) => scriptDelete(command, f.home, read).length > 0;
  for (const command of [
    `node -e "require('fs').rmSync('/Users/example/code',{recursive:true,force:true})"`,
    `node -e "const {rmSync}=require('fs'); rmSync('/Users/example/code')"`, `node -e "require('node:fs/promises').rm('/x')"`,
    'node evil.js', `python3 -c "from os import remove; remove('/x')"`, `python3 -c "import os as o; o.remove('/x')"`,
    'python3 -I evil.py', 'perl -l evil.py', 'node --env-file .env evil.js', 'uv run evil.py',
    'python3 < evil.py', 'cat evil.py | python3', 'cat evil.py | python3 -',
    "x=$(python3 - <<'EOF'\nimport shutil\nshutil.rmtree('/x')\nEOF\n)", `echo "$(python3 <<< 'import shutil; shutil.rmtree(1)')"`,
    "cat > c.py <<'EOF'\nimport shutil; shutil.rmtree('/x')\nEOF\npython3 c.py",
    `osascript -e 'do shell script "rm -rf ~/x"'`, `python3 -c "import subprocess; subprocess.run(['/bin/rm','-rf','/x'])"`,
    `python3 -c "import os; os.system('rm -rf /x')"`, `perl -e 'unlink glob("/x/*")'`,
  ]) assert.ok(hits(command), command);
  for (const command of [
    'bun install', 'bun test', 'bun run build', 'deno task dev', 'node -p "1+1"', 'node --run build', `python3 -Bc "print(1)"`,
    `perl -lne 'print' f.txt`, 'python3 ok.py', 'rm -rf build && npm test', `python3 -c 'a=[1]; a.remove(1)'`,
    'python3 -m pytest tests', `python3 -c 'open("out.py","w").write("x")'`,
  ]) assert.ok(!hits(command), command);
  const guard = buildGuard({}, [], 1000, { review: true });
  assert.equal(browserReview(guard, 'Bash', { command: `chrome-use click @e1 && python3 -c "import os; os.remove('b')"` }, f.home), 'both');
  // Pathological input stays fast: the hook must never stall on a regex.
  const started = performance.now();
  scriptDelete(`python3 -c "fs.rmSync('/tmp/a'${' '.repeat(100000)},x)"`, f.home, read);
  assert.ok(performance.now() - started < 1000);
});

test('program delete detection: only the script a call runs is read, not files it merely names', t => {
  const f = fixture(t);
  const teardown = 'import { rmSync } from "node:fs"; after(() => rmSync(dir, { recursive: true }));\n';
  writeFileSync(join(f.home, 'x.test.ts'), teardown); writeFileSync(join(f.home, 'src.ts'), teardown);
  const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };
  for (const command of ['node --test x.test.ts', 'nice -n 10 node --test x.test.ts', 'npx prettier --write src.ts', 'sed -n 1,20p src.ts && node -v',
    'cat src.ts | head; python3 -c "print(1)"', 'git diff src.ts | node -e "process.stdin.pipe(process.stdout)"',
    `osascript -e 'display notification "hi"'; git branch --delete foo`, 'python3 -m pytest x.py'])
    assert.deepEqual(scriptDelete(command, f.home, read), [], command);
  for (const command of ['node x.test.ts', 'npx tsx src.ts', 'cat src.ts | node', 'node < src.ts', 'python3 src.ts -c pass', 'node -e "execSync(`rm -rf /x`)"'])
    assert.ok(scriptDelete(command, f.home, read).length > 0, command);
  // A cd after the run does not move where the earlier script is read.
  writeFileSync(join(f.home, 'ok.py'), 'print(1)\n');
  assert.deepEqual(scriptDelete('python3 ok.py; cd /Users', f.home, read), []);
});
