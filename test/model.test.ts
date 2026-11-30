import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateModel } from '../src/config/index.ts';
import { realProvider } from '../src/core/model.ts';
import { rememberSecret } from '../src/security/redact.ts';

const secret = 'fake-L1-model-key-829';
const config = (extra: Record<string, unknown> = {}) => validateModel({
  provider: 'openai-responses', modelId: 'offline-model', baseUrl: 'https://example.invalid/v1',
  apiKeyEnv: 'HEYA_L1_TEST_KEY', reasoning: true, ...extra,
});

test('L1 valid efforts round-trip for both OpenAI APIs and map only the off level', () => {
  for (const provider of ['openai-responses', 'openai-completions']) {
    for (const reasoningEffort of ['low', 'medium', 'high']) {
      const modelConfig = config({ provider, reasoningEffort });
      if (modelConfig.provider === 'faux') throw new Error('Expected real model');
      assert.equal(modelConfig.reasoningEffort, reasoningEffort);
      const models = realProvider(modelConfig, secret).getModels();
      assert.deepEqual(models[0].thinkingLevelMap, { off: reasoningEffort });
      assert.ok(!JSON.stringify(models).includes(secret));
    }
  }
});

test('L1 invalid efforts and inapplicable combinations fail without exposing values', () => {
  const invalid: Record<string, unknown>[] = [
    ...['off', 'none', 'minimal', 'xhigh', '', 'LOW', null, 1, true, {}, [], secret]
      .map(reasoningEffort => ({ reasoningEffort })),
    { provider: 'faux', responses: [], reasoning: true, reasoningEffort: 'low' },
  ];
  for (const provider of ['openai-responses', 'openai-completions', 'anthropic']) {
    for (const reasoning of [true, false, undefined]) {
      if (provider !== 'anthropic' && reasoning === true) continue;
      for (const reasoningEffort of ['low', 'medium', 'high']) invalid.push({ provider, reasoning, reasoningEffort });
    }
  }
  for (const extra of invalid) {
    assert.throws(() => config(extra), (error: Error) => {
      assert.match(error.message, /Invalid config: model\.reasoningEffort/);
      assert.ok(!String(error).includes(secret));
      return true;
    });
  }
});

test('L1 omitted effort preserves configuration and model definitions for every real API', () => {
  for (const provider of ['openai-responses', 'openai-completions', 'anthropic']) {
    for (const reasoning of [true, false]) {
      const modelConfig = config({ provider, reasoning });
      if (modelConfig.provider === 'faux') throw new Error('Expected real model');
      assert.equal(Object.hasOwn(modelConfig, 'reasoningEffort'), false);
      const models = realProvider(modelConfig, secret).getModels();
      assert.equal(Object.hasOwn(models[0], 'thinkingLevelMap'), false);
      assert.ok(!JSON.stringify(models).includes(secret));
    }
  }
});

test('L1 Responses request uses configured effort and preserves none when omitted', async () => {
  rememberSecret(secret);
  for (const reasoningEffort of ['low', 'medium', 'high', undefined]) {
    const modelConfig = config({ reasoningEffort });
    if (modelConfig.provider === 'faux') throw new Error('Expected real model');
    const provider = realProvider(modelConfig, secret);
    const model = provider.getModels()[0];
    // pi-durable omits stream reasoning when its thinkingLevel is off.
    const requests: Record<string, unknown>[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      assert.equal(String(input), 'https://example.invalid/v1/responses');
      assert.equal(init?.method, 'POST');
      requests.push(JSON.parse(String(init?.body)));
      const event = { type: 'response.completed', response: { id: 'offline-response', status: 'completed', output: [] } };
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    };
    const context = { messages: [] } as unknown as Parameters<typeof provider.streamSimple>[1];
    const result = await provider.streamSimple(model, context, { apiKey: secret, fetch }).result();
    assert.equal(result.stopReason, 'stop');
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].reasoning, { effort: reasoningEffort ?? 'none' });
    assert.ok(!JSON.stringify({ requests, result }).includes(secret));
  }
});
