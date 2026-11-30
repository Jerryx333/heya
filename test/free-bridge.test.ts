import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StreamTranslator, toOpenAI, fromOpenAI, upstreamError, Unsupported } from '../src/free/translate.ts';
import { startFreeBridge, bridgeKey, type Bridge } from '../src/free/bridge.ts';
import { FREE_SOURCES, readToken } from '../src/free/sources.ts';

const MODEL = 'sn-deepseek-v4-1-flash-1017';
const TOKEN = 'xhz-fake-token-must-not-leak-0123456789';

test('toOpenAI: system, tool calls and their results in OpenAI order', () => {
  const out = toOpenAI({
    model: MODEL, max_tokens: 100, stream: true,
    system: [{ type: 'text', text: 'be brief', cache_control: { type: 'ephemeral' } }],
    tools: [{ name: 'Read', description: 'read a file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }, { type: 'web_search_20250305', name: 'web_search' }],
    messages: [
      { role: 'system', content: 'more rules' },
      { role: 'user', content: 'read a.txt' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: '' }, { type: 'text', text: 'ok' }, { type: 'tool_use', id: 'call_1', name: 'Read', input: { path: 'a.txt' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: 'hello' }] }, { type: 'text', text: 'now count' }] },
    ],
  }, MODEL);
  assert.deepEqual(out.messages, [
    { role: 'system', content: 'be brief' },
    { role: 'system', content: 'more rules' },
    { role: 'user', content: 'read a.txt' },
    { role: 'assistant', content: 'ok', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'hello' },
    { role: 'user', content: 'now count' },
  ]);
  assert.equal((out.tools as unknown[]).length, 1, 'the server tool is left out');
  assert.deepEqual(out.stream_options, { include_usage: true });
  assert.throws(() => toOpenAI({ model: MODEL, messages: [{ role: 'user', content: [{ type: 'document', source: {} }] }] }, MODEL), Unsupported);
});

test('fromOpenAI: tool calls become tool_use, and bad arguments are no success', () => {
  const message = fromOpenAI({ choices: [{ finish_reason: 'tool_calls', message: { content: 'reading', tool_calls: [{ id: 'c1', function: { name: 'Read', arguments: '{"path":"a"}' } }] } }],
    usage: { prompt_tokens: 10, completion_tokens: 3 } }, MODEL);
  assert.equal(message.stop_reason, 'tool_use');
  assert.deepEqual(message.content, [{ type: 'text', text: 'reading' }, { type: 'tool_use', id: 'c1', name: 'Read', input: { path: 'a' } }]);
  assert.deepEqual(message.usage, { input_tokens: 10, output_tokens: 3 });
  assert.throws(() => fromOpenAI({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'c1', function: { name: 'Read', arguments: '{"pa' } }] } }] }, MODEL), Unsupported);
});

test('StreamTranslator: text streams on, interleaved tool calls come out whole and in order', () => {
  const t = new StreamTranslator(MODEL, 'msg_1');
  const events = [
    ...t.push({ choices: [{ delta: { reasoning_content: 'think' } }] }),
    ...t.push({ choices: [{ delta: { content: 'He' } }] }),
    ...t.push({ choices: [{ delta: { content: 'llo' } }] }),
    ...t.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'Read', arguments: '{"pa' } }] } }] }),
    ...t.push({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'b', function: { name: 'Write', arguments: '{}' } }] } }] }),
    ...t.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"x"}' } }] }, finish_reason: 'tool_calls' }] }),
    ...t.push({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } }),
    ...t.end(),
  ];
  assert.deepEqual(events.map(e => e.event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta',
    'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop',
    'message_delta', 'message_stop']);
  const starts = events.filter(e => e.event === 'content_block_start').map(e => [e.data.index, (e.data.content_block as { type: string }).type]);
  assert.deepEqual(starts, [[0, 'thinking'], [1, 'text'], [2, 'tool_use'], [3, 'tool_use']]);
  assert.deepEqual(events[9]!.data.delta, { type: 'input_json_delta', partial_json: '{"path":"x"}' });
  assert.equal((events.at(-2)!.data.delta as { stop_reason: string }).stop_reason, 'tool_use');
  assert.equal((events.at(-2)!.data.usage as { output_tokens: number }).output_tokens, 2);
});

test('StreamTranslator: a stream cut short ends with an error, not a finished message', () => {
  const t = new StreamTranslator(MODEL);
  t.push({ choices: [{ delta: { content: 'half' } }] });
  const end = t.end();
  assert.equal(end.at(-1)!.event, 'error');
  assert.ok(!end.some(e => e.event === 'message_stop'));
});

test('upstreamError: says what it means, and that nothing paid was used', () => {
  assert.match(upstreamError(401, '', '小浣熊').message, /登录失效.*没有换用别的模型/);
  const limited = upstreamError(429, '{"error":{"code":"user_model_rate_limited"}}', '小浣熊');
  assert.equal(limited.status, 400, 'Claude Code does not retry it for minutes');
  assert.match(limited.message, /半小时.*没有花钱/);
  assert.equal(upstreamError(503, '', '小浣熊').status, 529);
});

function homes(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'heya-free-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), heyaHome = join(root, 'heya');
  const auth = FREE_SOURCES.xhz.authFile(home);
  mkdirSync(dirname(auth), { recursive: true });
  return { home, heyaHome, auth, signIn: (token: string) => writeFileSync(auth, JSON.stringify({ access_token: token }), { mode: 0o600 }) };
}

test('readToken: afresh each time; a link, an empty token or a half file is no sign-in', t => {
  const h = homes(t);
  assert.deepEqual(readToken(FREE_SOURCES.xhz, h.home), { ok: false, why: 'missing' });
  h.signIn('one');
  assert.deepEqual(readToken(FREE_SOURCES.xhz, h.home), { ok: true, token: 'one' });
  h.signIn('two');
  assert.deepEqual(readToken(FREE_SOURCES.xhz, h.home), { ok: true, token: 'two' });
  h.signIn('');
  assert.deepEqual(readToken(FREE_SOURCES.xhz, h.home), { ok: false, why: 'missing' });
  writeFileSync(h.auth, '{"access_tok');
  assert.deepEqual(readToken(FREE_SOURCES.xhz, h.home), { ok: false, why: 'unreadable' });
  rmSync(h.auth);
  const other = join(dirname(h.auth), 'other.json');
  writeFileSync(other, JSON.stringify({ access_token: 'x' }));
  symlinkSync(other, h.auth);
  assert.deepEqual(readToken(FREE_SOURCES.xhz, h.home), { ok: false, why: 'unreadable' });
});

type Seen = { url: string; auth: string; body: Record<string, unknown> };
async function bridge(t: import('node:test').TestContext, answer: (seen: Seen) => Response) {
  const h = homes(t), seen: Seen[] = [], logs: string[] = [];
  const fake = (async (url: string | URL, init?: RequestInit) => {
    const s = { url: String(url), auth: String((init?.headers as Record<string, string>).authorization), body: JSON.parse(String(init?.body)) };
    seen.push(s);
    return answer(s);
  }) as typeof fetch;
  const b: Bridge = await startFreeBridge({ port: 0, home: h.home, heyaHome: h.heyaHome, fetch: fake, log: line => logs.push(line) });
  t.after(() => b.close());
  const key = bridgeKey(h.heyaHome);
  const call = (body: unknown, headers: Record<string, string> = { 'x-api-key': key }, path = '/free/xhz/v1/messages') =>
    fetch(`http://127.0.0.1:${b.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { ...h, seen, logs, key, call };
}
const ask = (extra: Record<string, unknown> = {}) => ({ model: MODEL, max_tokens: 50, messages: [{ role: 'user', content: 'hi' }], ...extra });

test('bridge: its own key, no browsers, and the free model only', async t => {
  const b = await bridge(t, () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'hi' } }] }));
  b.signIn(TOKEN);
  assert.equal((await b.call(ask(), { 'x-api-key': 'wrong' })).status, 401);
  assert.equal((await b.call(ask(), { authorization: `Bearer ${b.key}`, origin: 'https://evil.example' })).status, 403);
  const paid = await b.call(ask({ model: 'claude-opus-4' }));
  assert.equal(paid.status, 400);
  assert.match(((await paid.json()) as { error: { message: string } }).error.message, /小浣熊的模型目录里没有/);
  assert.equal(b.seen.length, 0, 'nothing went to the source');
  const ok = await b.call(ask(), { authorization: `Bearer ${b.key}` });
  assert.equal(ok.status, 200);
  assert.deepEqual(((await ok.json()) as { content: unknown }).content, [{ type: 'text', text: 'hi' }]);
  assert.equal(b.seen[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(b.seen[0]!.body.model, MODEL);
  const count = await b.call(ask(), { 'x-api-key': b.key }, '/free/xhz/v1/messages/count_tokens');
  assert.ok(((await count.json()) as { input_tokens: number }).input_tokens > 0);
});

test('bridge: signed out, revoked or limited, it says so and never tries another model', async t => {
  let status = 401;
  const b = await bridge(t, () => new Response(`{"error":{"code":"user_model_rate_limited","token":"${TOKEN}"}}`, { status }));
  const out = await b.call(ask());
  assert.equal(out.status, 400, 'not 401 or 403: Claude Code would retry those without end');
  assert.match(await out.text(), /还没登录/);
  assert.equal(b.seen.length, 0);
  b.signIn(TOKEN);
  const revoked = await b.call(ask());
  assert.equal(revoked.status, 400);
  assert.match(await revoked.text(), /登录失效/);
  status = 429;
  const limited = await b.call(ask());
  assert.equal(limited.status, 400);
  const text = await limited.text();
  assert.match(text, /半小时/);
  assert.ok(!text.includes(TOKEN) && !b.logs.join('\n').includes(TOKEN), 'the source\'s words and the sign-in stay out');
  assert.deepEqual(b.seen.map(s => s.body.model), [MODEL, MODEL], 'the same free model, once each');
  b.signIn('fresh-token');
  await b.call(ask());
  assert.equal(b.seen.at(-1)!.auth, 'Bearer fresh-token', 'a new sign-in is used at once');
});

test('bridge: a streamed answer, cut anywhere, comes out as Anthropic events', async t => {
  const sse = [
    { choices: [{ delta: { content: '好的' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Write', arguments: '{"file_path":"count.txt",' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"3"}' } }] }, finish_reason: 'tool_calls' }] },
  ].map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join('') + 'data: [DONE]\n\n';
  const b = await bridge(t, () => new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(sse);
      for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  b.signIn(TOKEN);
  const out = await b.call(ask({ stream: true }));
  assert.equal(out.status, 200);
  const body = await out.text();
  const events = [...body.matchAll(/^event: (\S+)$/gm)].map(m => m[1]);
  assert.deepEqual(events, ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.ok(body.includes(JSON.stringify(JSON.stringify({ file_path: 'count.txt', content: '3' }))));
  assert.equal(b.seen[0]!.body.stream, true);
});

test('bridge: one request at a time goes to the source', async t => {
  let inFlight = 0, most = 0;
  const b = await bridge(t, () => {
    inFlight++; most = Math.max(most, inFlight);
    return new Response(new ReadableStream({ async start(controller) {
      await new Promise(resolve => setTimeout(resolve, 30));
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'x' } }] })));
      inFlight--; controller.close();
    } }), { headers: { 'content-type': 'application/json' } });
  });
  b.signIn(TOKEN);
  const answers = await Promise.all([1, 2, 3].map(() => b.call(ask())));
  for (const a of answers) assert.equal(a.status, 200);
  assert.equal(most, 1);
});

test('heya init --free and the probe: the files are checked, not its word', async t => {
  const { init } = await import('../src/setup/init.ts');
  const { probeFree, PROBE_LINE } = await import('../src/free/probe.ts');
  const { readFileSync, writeFileSync: write } = await import('node:fs');
  const h = homes(t);
  init(h.heyaHome, { agent: 'claude', home: h.home, port: 18790, free: 'xhz' });
  const config = JSON.parse(readFileSync(join(h.heyaHome, 'config.json'), 'utf8'));
  assert.deepEqual({ ...config.accounts.main, apiKeyCommand: undefined }, { kind: 'api', label: '小浣熊 · 免费', agent: 'claude', free: 'xhz',
    baseUrl: 'http://127.0.0.1:18797/free/xhz', apiKeyCommand: undefined, smallModel: 'sn-sensenova-6-8-flash' });
  assert.equal(config.agent.model, 'sn-sensenova-6-8-flash');
  assert.throws(() => init(join(h.heyaHome, 'x'), { agent: 'codex', home: h.home, free: 'xhz' }), /只给 Claude Code/);
  let seen: string[] = [];
  const honest = async (args: string[], cwd: string) => {
    seen = args;
    const file = join(cwd, 'input.txt');
    write(file, readFileSync(file, 'utf8') + `${PROBE_LINE}\n`);
    write(join(cwd, 'result.txt'), '4\n');
    return { code: 0, out: 'done' };
  };
  assert.equal((await probeFree(h.heyaHome, honest)).ok, true);
  assert.ok(readFileSync(join(h.heyaHome, 'free', 'probe-ok'), 'utf8'), 'the guide is done only with this');
  assert.deepEqual(seen.slice(0, 5), ['-p', '--tools', 'Read,Edit,Write', '--allowedTools', 'Read,Edit,Write']);
  const settings = JSON.parse(seen[seen.indexOf('--settings') + 1]!);
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18797/free/xhz');
  assert.equal(settings.disableAllHooks, true);
  const boaster = async () => ({ code: 0, out: 'done, all good' });
  assert.match(((await probeFree(h.heyaHome, boaster)) as { why: string }).why, /没有把文件改对/);
  const signedOut = async () => ({ code: 1, out: 'API Error: 400 小浣熊还没登录：打开小浣熊用你的账号登录。' });
  assert.match(((await probeFree(h.heyaHome, signedOut)) as { why: string }).why, /^小浣熊还没登录/);
});

test('a free account goes only through the bridge, and the source\'s words stay out of a stream', async () => {
  const { validateAccounts } = await import('../src/config/accounts.ts');
  const ok = { kind: 'api', agent: 'claude', label: '小浣熊 · 免费', free: 'xhz', baseUrl: 'http://127.0.0.1:8797/free/xhz', apiKeyCommand: ['/bin/cat', '/x/.heya/free/bridge-key'], smallModel: MODEL };
  assert.equal(validateAccounts({ main: ok })!.main!.kind, 'api');
  for (const bad of [{ baseUrl: 'https://paid.example' }, { apiKeyCommand: ['/bin/echo', 'k'] }, { smallModel: 'paid-model' }, { baseUrl: 'http://127.0.0.1:8797/free/other' }])
    assert.throws(() => validateAccounts({ main: { ...ok, ...bad } }), /free bridge/, JSON.stringify(bad));
  assert.throws(() => new StreamTranslator(MODEL).push({ error: { code: TOKEN } }), (e: Error) => !e.message.includes(TOKEN));
});
