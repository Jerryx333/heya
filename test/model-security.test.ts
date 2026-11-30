import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateModel } from '../src/config/index.ts';
import { resolveApiKey } from '../src/config/key.ts';
import { redact, redactValue, rememberSecret, modelErrorHint, streamingRedactor } from '../src/security/redact.ts';
import { protectedStreams, realProvider } from '../src/core/model.ts';
import { Core } from '../src/core/index.ts';
import { allowMessage } from '../src/channels/guard.ts';
import { Store } from '../src/store/index.ts';
import { setTimeout as delay } from 'node:timers/promises';

const secret = 'fake-runtime-key-72832';
const config = (extra: Record<string, unknown> = {}) => validateModel({ provider: 'openai-completions', modelId: 'm', baseUrl: 'http://127.0.0.1:9/v1', apiKeyEnv: 'HEYA_UNIT_KEY', ...extra });
test('model config validates providers, key sources, URL and limits without echoing values', () => {
  for (const provider of ['openai-completions', 'openai-responses', 'anthropic']) {
    const m = config({ provider });
    assert.equal(m.provider, provider);
    assert.ok(!JSON.stringify(m).includes(secret));
  }
  const anthropic = validateModel({ provider: 'anthropic', modelId: 'm', apiKeyEnv: 'KEY' });
  if (anthropic.provider === 'faux') throw new Error('Expected anthropic');
  assert.equal(anthropic.baseUrl, 'https://api.anthropic.com');
  for (const extra of [{ apiKeyCommand: ['node'] }, { apiKeyEnv: undefined }, { apiKeyEnv: secret }, { apiKeyEnv: undefined, apiKeyCommand: [] }, { baseUrl: secret }, { modelId: '' }, { contextWindow: 0 }, { maxTokens: 0.5 }, { reasoning: secret }, { contextWindow: 1, maxTokens: 2 }]) {
    assert.throws(() => config(extra), (error: Error) => { assert.ok(!error.message.includes(secret)); return true; });
  }
});
test('apiKeyCommand uses argv, trims stdout, suppresses failed command output', async () => {
  const m = config({ apiKeyEnv: undefined, apiKeyCommand: [process.execPath, '-e', 'process.stdout.write("  " + process.argv[1] + "\\n")', secret] });
  assert.equal(await resolveApiKey(m), secret);
  const fail = config({ apiKeyEnv: undefined, apiKeyCommand: [process.execPath, '-e', 'console.error(process.argv[1]); process.exit(1)', secret] });
  await assert.rejects(resolveApiKey(fail), (error: Error) => { assert.match(error.message, /command node/); assert.ok(!error.message.includes(secret)); return true; });
  const previous = process.env.HEYA_UNIT_KEY;
  try { delete process.env.HEYA_UNIT_KEY; await assert.rejects(resolveApiKey(config()), /HEYA_UNIT_KEY/); process.env.HEYA_UNIT_KEY = ' '; await assert.rejects(resolveApiKey(config()), /HEYA_UNIT_KEY/); }
  finally { if (previous === undefined) delete process.env.HEYA_UNIT_KEY; else process.env.HEYA_UNIT_KEY = previous; }
});
test('apiKeyCommand kills a timed out child and keeps its output private', { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: real ten-second secret-command timeout', }, async () => {
  const m = config({ apiKeyEnv: undefined, apiKeyCommand: [process.execPath, '-e', 'console.log(process.argv[1]); setInterval(() => {}, 1000)', secret] });
  const start = Date.now();
  await assert.rejects(resolveApiKey(m), (error: Error) => { assert.match(error.message, /command node/); assert.ok(!error.message.includes(secret)); return true; });
  assert.ok(Date.now() - start < 12_000);
});
test('redaction covers known values, headers, sk strings, query strings and safe hints', () => {
  rememberSecret(secret);
  const raw = `${secret} Authorization: Bearer other-key\nx-api-key=another-key\nsk-example-value https://127.0.0.1/path?token=private`;
  const clean = redact(raw);
  for (const key of [secret, 'other-key', 'another-key', 'sk-example-value', 'private']) assert.ok(!clean.includes(key));
  const logs: string[] = [];
  allowMessage({ id: secret, authorId: secret, dm: false }, '111', line => logs.push(line));
  assert.ok(!logs.join('').includes(secret));
  assert.deepEqual(redactValue({ Authorization: 'other', nested: [secret] }), { Authorization: '***', nested: ['***'] });
  for (const error of [raw, `401 ${secret}`, `500 ${secret}`, `timeout ${secret}`, `ECONNREFUSED ${secret}`]) {
    const hint = modelErrorHint(error);
    assert.match(hint, /^模型调用失败/); assert.ok(!hint.includes(secret)); assert.ok(!hint.includes('http'));
  }
});
test('redaction masks Cloudflare Access service token headers in text, objects and streams', () => {
  const id = 'fake-access-id-SECRET.access', token = 'fake-access-secret-SECRET-91c2';
  const raw = `curl -H "CF-Access-Client-Id: ${id}" -H 'cf-access-client-secret: ${token}'\n{"CF-Access-Client-Secret":"${token}","x":1}\nCF-ACCESS-CLIENT-ID=${id}\n`;
  const clean = redact(raw);
  for (const value of [id, token]) assert.ok(!clean.includes(value));
  assert.match(clean, /CF-Access-Client-Id: \*\*\*/);
  assert.match(clean, /"CF-Access-Client-Secret":\*\*\*/);
  assert.deepEqual(redactValue({ 'CF-Access-Client-Id': id, 'cf-access-client-secret': token, other: 'kept' }),
    { 'CF-Access-Client-Id': '***', 'cf-access-client-secret': '***', other: 'kept' });
  // One character per chunk: the header name spans chunks.
  let streamed = '';
  const stream = streamingRedactor(text => { streamed += text; });
  for (const char of raw) stream.write(char);
  stream.end();
  for (const value of [id, token]) assert.ok(!streamed.includes(value));
  assert.match(streamed, /CF-Access-Client-Id:\*\*\*/);
  assert.match(streamed, /CF-ACCESS-CLIENT-ID=\*\*\*/);
});
test('interrupted response errors have connection failure hints', () => {
  for (const error of ['terminated', new TypeError('terminated'), ' Terminated ', 'other side closed', 'SocketError: OTHER SIDE CLOSED']) {
    assert.match(modelErrorHint(error), /连接失败/);
  }
  assert.doesNotMatch(modelErrorHint('process terminated by policy'), /连接失败/);
});
test('provider mapping uses isolated IDs and the configured wire API', () => {
  for (const provider of ['openai-responses', 'openai-completions', 'anthropic']) {
    const m = config({ provider });
    if (m.provider === 'faux') throw new Error('Expected real model');
    const p = realProvider(m, secret);
    assert.equal(p.id, provider === 'anthropic' ? 'heya-anthropic' : 'heya-openai');
    assert.equal(p.getModels()[0].api, provider === 'anthropic' ? 'anthropic-messages' : provider);
    assert.ok(!JSON.stringify(p.getModels()).includes(secret));
  }
});
test('model protection bounds stalled streams and suppresses thrown raw errors', async () => {
  // Use the core facade for SDK types, keeping pi imports inside src/core.
  const p = realProvider(config() as Parameters<typeof realProvider>[0], secret);
  const model = p.getModels()[0];
  const streams = protectedStreams({ stream: () => { throw new Error(secret); }, streamSimple: () => { throw new Error(secret); } }, 20, { backoffMs: [1, 2] });
  const message = await streams.streamSimple(model, { messages: [] } as unknown as Parameters<typeof streams.streamSimple>[1]).result();
  assert.ok(!JSON.stringify(message).includes(secret)); assert.equal(message.stopReason, 'error');
  const stalled = protectedStreams({ stream: () => { return { [Symbol.asyncIterator]: async function* () { await new Promise(() => {}); } } as never; }, streamSimple: () => { return { [Symbol.asyncIterator]: async function* () { await new Promise(() => {}); } } as never; } }, 20, { backoffMs: [1, 2] });
  const timeout = await stalled.streamSimple(model, { messages: [] } as unknown as Parameters<typeof streams.streamSimple>[1]).result();
  assert.match(timeout.errorMessage!, /超时/); assert.ok(!JSON.stringify(timeout).includes(secret));
});
test('faux echoed secrets and exhausted replies stay absent from both databases and outbox', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-model-'));
  rememberSecret(secret);
  const store = new Store(join(home, 'heya.db'));
  const core = await Core.open(join(home, 'state.db'), { provider: 'faux', responses: [secret], tokensPerSecond: 0 });
  try {
    core.resume();
    for (const id of ['1', '2']) {
      await core.submit({ id, authorId: '111', dm: true, content: 'hello', requestId: `discord:${id}` });
      for (let tries = 0; tries < 100 && store.due(Date.now()).length < Number(id); tries++) { await delay(20); await core.reconcile(store, '111'); }
    }
    const rows = store.db.prepare('SELECT content FROM outbox ORDER BY id').all();
    assert.equal(rows.length, 2); assert.equal(rows[0].content, '***'); assert.match(String(rows[1].content), /^模型调用失败/);
    assert.ok(!JSON.stringify(rows).includes(secret));
  } finally {
    await core.close(); store.close();
    try { for (const file of ['state.db', 'heya.db']) assert.ok(!readFileSync(join(home, file)).includes(Buffer.from(secret))); }
    finally { rmSync(home, { recursive: true, force: true }); }
  }
});

test('redact keeps link ids and masks only secret-named query values', () => {
  const link = 'https://lanhuapp.com/web/#/item/project/stage?tid=8b1c-2&pid=6b15885f-aaaa-bbbb';
  const raw = `${link} https://s3.example/x?X-Amz-Signature=abc&id=7&access_token=zzz end`;
  const expected = `${link} https://s3.example/x?X-Amz-Signature=***&id=7&access_token=*** end`;
  assert.equal(redact(raw), expected);
  let out = ''; const stream = streamingRedactor(text => { out += text; });
  for (let i = 0; i < raw.length; i += 5) stream.write(raw.slice(i, i + 5));
  stream.end();
  assert.equal(out, expected);
});
