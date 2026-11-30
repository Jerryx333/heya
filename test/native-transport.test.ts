import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeCore } from '../src/core/native/index.ts';
import { NativeState } from '../src/store/native-state.ts';
import { Store } from '../src/store/index.ts';
import { showHistory } from '../src/agent/history.ts';
import { nativeUsage } from '../src/store/native-usage.ts';

// Not the old sk-ant-api prefix on purpose: official keys change shape; only a subscription token is refused (below).
const key = 'sk-ant-example-native-test-only-not-a-real-key';
function sse(blocks: Record<string, unknown>[], reason = 'end_turn'): Response {
  const events: Record<string, unknown>[] = [{ type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 21, output_tokens: 0 } } }];
  blocks.forEach((block, index) => {
    events.push({ type: 'content_block_start', index, content_block: block });
    if (block.type === 'tool_use') events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 12 } }, { type: 'message_stop' });
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}
test('official Messages identity, redaction, no retries and multi-tool unknown gate', { timeout: 15000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-native-wire-')), store = new Store(join(home, 'heya.db')), state = new NativeState(store);
  const previousFetch = globalThis.fetch, oldKey = process.env.HEYA_TEST_API_KEY;
  process.env.HEYA_TEST_API_KEY = key;
  let requests = 0, mode = 'answer';
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4i8AAAAASUVORK5CYII=';
  writeFileSync(join(home, 'image.png'), Buffer.from(png, 'base64'));
  let transportFailure: unknown;
  globalThis.fetch = async (input, init) => {
    try {
    requests++;
    assert.ok(requests <= 5, '意外重复请求');
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, 'https://api.anthropic.com/v1/messages');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-api-key'), key);
    assert.equal(headers.get('x-app'), null);
    assert.doesNotMatch(headers.get('user-agent') ?? '', /claude-cli/i);
    assert.doesNotMatch(headers.get('anthropic-beta') ?? '', /claude-code|oauth/i);
    const body = JSON.parse(String(init?.body));
    assert.ok(body.tools.some((tool: { name: string }) => tool.name === 'Bash'));
    assert.ok(!JSON.stringify(body).includes(key));
    if (mode === 'image') {
      mode = 'image-result';
      return sse([{ type: 'tool_use', id: 'read-image', name: 'Read', input: { file_path: 'image.png' } }], 'tool_use');
    }
    if (mode === 'image-result') {
      assert.ok(JSON.stringify(body.messages).includes(png));
      assert.ok(JSON.stringify(body.messages).includes('image/png'));
      return sse([{ type: 'text', text: '已看到图片' }]);
    }
    if (mode === 'failure') return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'offline failure' } }), { status: 529, headers: { 'content-type': 'application/json' } });
    if (mode === 'tools') return sse([
      { type: 'tool_use', id: 'timeout', name: 'Bash', input: { command: 'sleep 1', timeout: 10 } },
      { type: 'tool_use', id: 'never', name: 'Write', input: { file_path: 'sentinel', content: 'bad', expected_sha256: 'missing' } },
    ], 'tool_use');
    return sse([{ type: 'text', text: `回复含假密钥 ${key}` }]);
    } catch (error) { transportFailure = error; throw error; }
  };
  const core = await NativeCore.open(join(home, 'agent-api.db'), { state, session: id => store.agentSession(id)!, authorize: async () => ({ decision: 'allow' }), environment: () => ({ PATH: '/usr/bin:/bin' }) });
  const config = { provider: 'anthropic' as const, modelId: 'claude-opus-5-5', baseUrl: 'https://api.anthropic.com', apiKeyEnv: 'HEYA_TEST_API_KEY', reasoning: false, contextWindow: 200000, maxTokens: 1024 };
  const session = () => {
    const row = store.createAgentSession({ logical: `task:${requests + 1}`, kind: 'native-api', agentName: `wire-${requests}`, cwd: home, tokenHash: String(requests).padStart(64, 'd') });
    state.create(row.id, 'test'); return row;
  };
  try {
    const first = session(); await core.configure(first.id, config, '中文'); await core.submit(first.id, 'answer', '问候'); await core.idle(first.id);
    const result = await core.result(first.id, 'answer');
    if (transportFailure) throw transportFailure;
    assert.equal(result?.ok, true); assert.ok(!result?.text.includes(key)); assert.equal(requests, 1);
    const usage = nativeUsage(store.db, first.id)!;
    assert.equal(usage.unknown, false);
    assert.equal(usage.models[0].model, config.modelId);
    assert.equal(usage.models[0].input, 21); assert.equal(usage.models[0].output, 12);
    assert.match(showHistory(store, first.id, 1, { timezone: 'UTC' }), /问候|回复含假密钥/);
    mode = 'image'; await core.submit(first.id, 'image', '查看图片'); await core.idle(first.id);
    if (transportFailure) throw transportFailure;
    assert.equal((await core.result(first.id, 'image'))?.ok, true); assert.equal(requests, 3);
    mode = 'tools'; await core.submit(first.id, 'tools', '执行'); await core.idle(first.id);
    assert.equal(requests, 4); assert.equal(existsSync(join(home, 'sentinel')), false);
    assert.equal((await core.result(first.id, 'tools'))?.ok, false);
    mode = 'failure'; const second = session(); await core.configure(second.id, config, '中文');
    await core.submit(second.id, 'failure', '问候'); await core.idle(second.id);
    assert.equal(requests, 5); assert.equal((await core.result(second.id, 'failure'))?.unknown, true);
    process.env.HEYA_TEST_API_KEY = 'sk-ant-oat-test-only';
    await assert.rejects(core.configure(second.id, config, '中文'), /订阅令牌/);
    assert.equal(requests, 5);
    await core.close();
    for (const file of readdirSync(home).filter(name => /\.db/.test(name))) assert.equal(readFileSync(join(home, file)).includes(Buffer.from(key)), false);
  } finally {
    globalThis.fetch = previousFetch;
    if (oldKey === undefined) delete process.env.HEYA_TEST_API_KEY; else process.env.HEYA_TEST_API_KEY = oldKey;
    await core.close(); store.close(); rmSync(home, { recursive: true, force: true });
  }
});
