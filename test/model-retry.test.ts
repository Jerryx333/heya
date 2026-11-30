import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_TIMEOUT_MS, protectedStreams, realProvider, retryableModelError } from '../src/core/model.ts';
import { rememberSecret } from '../src/security/redact.ts';

const secret = 'fake-model-retry-key-481';
rememberSecret(secret);
const model = realProvider({ provider: 'openai-completions', modelId: 'offline', baseUrl: 'https://example.invalid', apiKeyEnv: 'HEYA_TEST_KEY', reasoning: false, contextWindow: 1000, maxTokens: 100 }, secret).getModels()[0];
type Streams = Parameters<typeof protectedStreams>[0];
type Message = Awaited<ReturnType<Streams['streamSimple']>['result'] extends () => infer R ? R : never>;
const message = (error?: string, text = ''): Message => ({ role: 'assistant', content: text ? [{ type: 'text', text }] : [], api: model.api, provider: model.provider, model: model.id, stopReason: error ? 'error' : 'stop', ...(error ? { errorMessage: error } : {}), timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const context = { messages: [] } as unknown as Parameters<Streams['streamSimple']>[1];
function fake(result: Message, body = false): ReturnType<Streams['streamSimple']> {
  return { async *[Symbol.asyncIterator]() {
    if (body) yield { type: 'text_delta', contentIndex: 0, delta: 'body', partial: message(undefined, 'body') };
    yield result.stopReason === 'error' ? { type: 'error', reason: 'error', error: result } : { type: 'done', reason: 'stop', message: result };
  }, async result() { return result; } } as unknown as ReturnType<Streams['streamSimple']>;
}
function runWith(run: Streams['streamSimple'], options: Parameters<typeof protectedStreams>[2] = {}, timeout = 20) {
  return protectedStreams({ stream: run, streamSimple: run }, timeout, { backoffMs: [1, 2], ...options });
}
test('last user input selects scheduled or ordinary timeout budgets on each invocation', async () => {
  const user = (content: string | { type: 'text'; text: string }[]) => ({ role: 'user' as const, content, timestamp: 0 });
  const cases = [
    { messages: [user('[定时任务 x] prompt'), message()], scheduled: true },
    { messages: [user([{ type: 'text', text: '[定时' }, { type: 'text', text: '任务 x] prompt' }]), message()], scheduled: true },
    { messages: [user('ordinary'), message()], scheduled: false },
    { messages: [user('[定时任务 x] earlier'), message(), user('ordinary'), message()], scheduled: false },
    { messages: [user('[定时任务 x] earlier'), user([{ type: 'text', text: 'ordinary' }])], scheduled: false },
    { messages: [], scheduled: false },
  ];
  for (const method of ['stream', 'streamSimple'] as const) {
    for (const totalMs of [undefined, 200_000]) {
      let clock = 0;
      let scheduled = false;
      const limits: (number | undefined)[] = [];
      const run: Streams['streamSimple'] = (_m, _c, options) => {
        limits.push(options?.timeoutMs);
        if (limits.length === 1) {
          clock += scheduled ? 65_000 : 35_000;
          return fake(message('503 temporary failure'));
        }
        return fake(message(undefined, 'ok'));
      };
      const streams = protectedStreams({ stream: run, streamSimple: run }, MODEL_TIMEOUT_MS,
        { now: () => clock, totalMs, backoffMs: [0, 0] });
      for (const entry of cases) {
        scheduled = entry.scheduled;
        limits.length = 0;
        const result = await streams[method](model, { ...context, messages: entry.messages }).result();
        assert.equal(result.stopReason, 'stop');
        assert.deepEqual(limits, scheduled ? [60_000, 55_000] : [30_000, 25_000]);
      }
    }
  }
});
test('a long-turn caller sets its own budget for chat and scheduled prompts alike, in one attempt', async () => {
  const user = (content: string) => ({ role: 'user' as const, content, timestamp: 0 });
  for (const prompt of ['ordinary', '[定时任务 x] prompt']) {
    const limits: (number | undefined)[] = [];
    const run: Streams['streamSimple'] = (_m, _c, options) => { limits.push(options?.timeoutMs); return fake(message(undefined, 'ok')); };
    const messages = { ...context, messages: [user(prompt)] };
    // A fixed clock: with the real one a busy machine let a millisecond pass and the budget read 599999.
    const now = () => 0;
    assert.equal((await protectedStreams({ stream: run, streamSimple: run }, 600_000, { attempts: 1, limitMs: 600_000, now }).streamSimple(model, messages).result()).stopReason, 'stop');
    // Without it the same long budget is cut to the chat's 60 s (or the schedule's own).
    assert.equal((await protectedStreams({ stream: run, streamSimple: run }, 600_000, { attempts: 1, now }).streamSimple(model, messages).result()).stopReason, 'stop');
    assert.deepEqual(limits, [600_000, 60_000]);
  }
});
test('injected short total budget also bounds scheduled attempts', async () => {
  const limits: (number | undefined)[] = [];
  const run: Streams['streamSimple'] = (_m, _c, options) => {
    limits.push(options?.timeoutMs);
    return fake(message());
  };
  const streams = protectedStreams({ stream: run, streamSimple: run }, MODEL_TIMEOUT_MS,
    { totalMs: 100, now: () => 0 });
  const result = await streams.streamSimple(model, { ...context,
    messages: [{ role: 'user', content: '[定时任务 x] prompt', timestamp: 0 }] }).result();
  assert.equal(result.stopReason, 'stop');
  assert.deepEqual(limits, [100]);
});
test('upstream temporary failures retry with status codes taking precedence', () => {
  for (const text of ['stream disconnected', 'An error occurred while processing your request', 'server_error', 'overloaded', 'internal error']) {
    assert.equal(retryableModelError(text), true);
    assert.equal(retryableModelError(new Error(text.toUpperCase())), true);
    assert.equal(retryableModelError(`HTTP 400 ${text}`), false);
  }
  for (const field of ['type', 'code']) {
    assert.equal(retryableModelError({ [field]: 'server_error' }), true);
    assert.equal(retryableModelError({ [field]: 'SERVER_ERROR', status: 400 }), false);
  }
  assert.equal(retryableModelError({ message: 'HTTP 400 server_error', type: 'server_error' }), false);
});
test('interrupted response errors retry without matching unrelated termination messages', () => {
  for (const error of ['terminated', new TypeError('terminated'), ' Terminated ', 'other side closed', 'SocketError: OTHER SIDE CLOSED']) {
    assert.equal(retryableModelError(error), true);
  }
  assert.equal(retryableModelError('process terminated by policy'), false);
});
test('terminated before any body retries successfully and logs only the failed attempt', async (t) => {
  const lines: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; });
  for (const method of ['stream', 'streamSimple'] as const) {
    lines.length = 0;
    let attempts = 0;
    const streams = runWith(() => ++attempts === 1 ? fake(message('terminated')) : fake(message(undefined, 'ok')));
    const events = [];
    for await (const event of streams[method](model, context)) events.push(event);
    assert.equal(attempts, 2);
    assert.equal(events.at(-1)?.type, 'done');
    assert.deepEqual(lines, ['model error: attempt 1 terminated\n']);
  }
});
test('model diagnostics are single-line, bounded, redact secrets and include each attempt', async (t) => {
  const lines: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; });
  const key = 'sk-test-SECRET123';
  const raw = `upstream\r\n${key} ${'x'.repeat(600)}`;
  for (const run of [() => { throw Object.assign(new Error(raw), { status: 503 }); }, () => fake(message(`503 ${raw}`))]) {
    lines.length = 0;
    const result = await runWith(run).streamSimple(model, context).result();
    assert.equal(result.stopReason, 'error');
    assert.equal(lines.length, 3);
    lines.forEach((line, index) => {
      const prefix = `model error: attempt ${index + 1} `;
      assert.ok(line.startsWith(prefix));
      assert.ok(line.includes('503 upstream ***'));
      assert.ok(!line.includes(key));
      assert.equal(line.split('\n').length, 2);
      assert.ok(!line.includes('\r'));
      assert.equal(line.slice(prefix.length, -1).length, 500);
    });
    assert.ok(!JSON.stringify(result).includes(key));
  }
  lines.length = 0;
  await runWith(() => { throw new Error('timeout'); }).streamSimple(model, context).result();
  assert.equal(lines.length, 3);
  assert.ok(lines.every(line => /model error: attempt \d timeout\n/.test(line)));
  lines.length = 0;
  const controller = new AbortController(); controller.abort();
  await runWith(() => { assert.fail('provider called after abort'); }).streamSimple(model, context, { signal: controller.signal }).result();
  assert.deepEqual(lines, ['model error: attempt 1 aborted\n']);
});
for (const error of [Object.assign(new Error(secret), { code: 'ECONNRESET' }), new TypeError('fetch failed'), new Error('timeout'), { status: 429 }, { status: 503 }, '429: rate limit', 'HTTP 502: failed']) {
  test(`H8 retries eligible failure ${typeof error === 'string' ? error : JSON.stringify(error)} then succeeds`, async () => {
    let attempts = 0;
    const streams = runWith(() => { if (++attempts < 3) { if (typeof error === 'string') return fake(message(error)); throw error; } return fake(message(undefined, 'ok')); });
    const result = await streams.streamSimple(model, context).result();
    assert.equal(attempts, 3); assert.equal(result.stopReason, 'stop');
    assert.ok(!JSON.stringify(result).includes(secret));
  });
}
test('H8 4xx except 429 and unknown errors fail immediately', async () => {
  for (const error of [{ status: 400 }, { status: 401 }, { status: 403 }, { status: 404 }, '401: timeout', new Error(secret)]) {
    let attempts = 0;
    const result = await runWith(() => { attempts++; throw error; }).streamSimple(model, context).result();
    assert.equal(attempts, 1); assert.equal(result.stopReason, 'error');
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});
test('H8 three failed attempts terminate and redact raw errors', async () => {
  let attempts = 0;
  const result = await runWith(() => { attempts++; return fake(message(`503: ${secret}`)); }).streamSimple(model, context).result();
  assert.equal(attempts, 3); assert.equal(result.stopReason, 'error'); assert.ok(!JSON.stringify(result).includes(secret));
});
test('H8 stream body before failure forbids retries for both stream entry points', async () => {
  for (const method of ['stream', 'streamSimple'] as const) {
    let attempts = 0;
    const streams = runWith(() => { attempts++; return fake(message(`503: ${secret}`, 'body'), true); });
    const result = await streams[method](model, context).result();
    assert.equal(attempts, 1); assert.equal(result.stopReason, 'error'); assert.ok(!JSON.stringify(result).includes(secret));
  }
});
test('H8 stalled attempts timeout and retry at most three times', async () => {
  let attempts = 0, aborted = 0;
  const streams = runWith((_m, _c, options) => {
    attempts++; assert.equal(options?.maxRetries, 0);
    options?.signal?.addEventListener('abort', () => aborted++);
    return { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, result: () => new Promise(() => {}) } as never;
  }, {}, 5);
  const result = await streams.streamSimple(model, context).result();
  assert.equal(attempts, 3); assert.equal(aborted, 3); assert.match(result.errorMessage!, /超时/);
});
test('H8 total deadline bounds a stalled stream and external abort ends backoff immediately', async () => {
  let attempts = 0;
  const streams = runWith(() => { attempts++; return { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, result: () => new Promise(() => {}) } as never; }, { totalMs: 15 }, 100);
  const start = Date.now();
  assert.equal((await streams.streamSimple(model, context).result()).stopReason, 'error');
  assert.ok(Date.now() - start < 500); assert.equal(attempts, 1);
  const controller = new AbortController();
  const output = runWith(() => { throw new Error('timeout'); }, { backoffMs: [1000, 4000] }).streamSimple(model, context, { signal: controller.signal });
  controller.abort();
  assert.equal((await output.result()).stopReason, 'error');
});
test('H8 default backoff is 1s then 4s and injected clock stops retries beyond budget', { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: real 1s + 4s production backoff', }, async () => {
  const times: number[] = [];
  const streams = protectedStreams({ stream: () => { throw new Error('timeout'); }, streamSimple: () => { times.push(Date.now()); if (times.length < 3) throw new Error('timeout'); return fake(message()); } });
  assert.equal((await streams.streamSimple(model, context).result()).stopReason, 'stop');
  assert.ok(times[1] - times[0] >= 990); assert.ok(times[2] - times[1] >= 3990);
  let clock = 0, attempts = 0;
  const budget = runWith(() => { attempts++; clock = 59_999; throw new Error('timeout'); }, { now: () => clock, backoffMs: [1000, 4000] });
  assert.equal((await budget.streamSimple(model, context).result()).stopReason, 'error'); assert.equal(attempts, 1);
  assert.equal(retryableModelError({ status: 600 }), false);
});
