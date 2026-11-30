import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { classifyHttp, listModels, testKey } from '../src/providers/probe.ts';
import { ProviderError } from '../src/providers/http.ts';

const endpoints = { anthropic: 'https://vendor.test/anthropic', responses: 'https://vendor.test/v1', chat: 'https://vendor.test/chat/v1' };
const key = randomUUID();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

test('测 key：每个 Agent 各测，Claude 版本头及 Codex Bearer 正确', async () => {
  const urls: string[] = [];
  await testKey({ endpoints, key, agents: ['claude', 'codex'] }, { fetch: async (url, init) => {
    urls.push(String(url));
    const headers = new Headers(init?.headers);
    if (String(url).includes('/anthropic/')) {
      assert.equal(headers.get('x-api-key'), key);
      assert.equal(headers.get('anthropic-version'), '2023-06-01');
      assert.equal(headers.get('authorization'), null);
    } else {
      assert.equal(headers.get('authorization'), `Bearer ${key}`);
      assert.equal(headers.get('x-api-key'), null);
    }
    return json({ data: [{ id: 'offline-model' }] });
  } });
  assert.deepEqual(urls, ['https://vendor.test/anthropic/v1/models', 'https://vendor.test/v1/models']);
});

test('测 key：404/405 逐级改试，最后只请求 1 token', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    await testKey({ endpoints, key, agents: [agent], model: 'offline-model' }, { fetch: async (url, init) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (calls.length === 1) return json({}, 404);
      if (calls.length === 2) return json({}, 405);
      return json(agent === 'claude' ? { content: [{ type: 'text', text: 'x' }] } : { choices: [{ message: { content: 'x' } }] });
    } });
    assert.equal(calls.length, 3);
    assert.equal(calls[1].url, 'https://vendor.test/chat/v1/models');
    assert.equal(calls[2].method, 'POST');
    assert.deepEqual(calls[2].body, { model: 'offline-model', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1 });
  }
});

test('测 key：chat 清单成功即可结束；只有 Responses 时使用该协议的 token 字段', async () => {
  let count = 0;
  await testKey({ endpoints, key, agents: ['claude'], model: 'offline-model' }, { fetch: async () => ++count === 1 ? json({}, 405) : json({ data: [] }) });
  assert.equal(count, 2);
  count = 0;
  await testKey({ endpoints: { responses: endpoints.responses }, key, agents: ['codex'], model: 'offline-model' }, { fetch: async (url, init) => {
    if (++count === 1) return json({}, 404);
    assert.equal(String(url), 'https://vendor.test/v1/responses');
    assert.equal(JSON.parse(String(init?.body)).max_output_tokens, 1);
    return json({ output: [] });
  } });
  assert.equal(count, 2);
  let missingModelCalls = 0;
  await assert.rejects(testKey({ endpoints, key, agents: ['claude'] }, { fetch: async () => {
    missingModelCalls++;
    return json({}, 404);
  } }), /地址不对（404）/);
  assert.equal(missingModelCalls, 2);
});

test('测 key：分类表及网络故障，不用改试掩盖认证/余额错误', async () => {
  for (const [status, body, code] of [
    [401, 'balance', 'bad-key'], [403, '余额', 'forbidden'], [402, '', 'no-balance'],
    [429, 'insufficient quota', 'no-balance'], [500, 'balance exhausted', 'no-balance'],
    [400, '余额不足', 'no-balance'], [404, '', 'other'], [502, '', 'other'],
  ] as const) {
    assert.equal(classifyHttp(status, body).code, code);
    let calls = 0;
    await assert.rejects(testKey({ endpoints, key, agents: ['claude'], model: 'offline-model' }, { fetch: async () => {
      calls++;
      return new Response(body + key, { status });
    } }), error => error instanceof ProviderError && error.code === code && !String(error).includes(key));
    assert.equal(calls, status === 404 ? 3 : 1);
  }
  assert.match(classifyHttp(404, '').message, /地址不对/);
  assert.equal(classifyHttp(404, 'balance endpoint not found').code, 'other');
  await assert.rejects(testKey({ endpoints, key, agents: ['claude'], model: 'offline-model' }, { fetch: async () => { throw new Error(key); } }),
    error => error instanceof ProviderError && error.code === 'network' && !String(error).includes(key));
});

test('模型清单：解析 data[].id、去重、加供应商前缀，坏 JSON/假成功明确失败', async () => {
  const result = await listModels({ id: 'sample', endpoints }, key, { fetch: async () => json({ data: [{ id: 'a' }, {}, { id: 7 }, { id: 'a' }, { id: 'b/c' }] }) });
  assert.deepEqual(result, ['sample/a', 'sample/b/c']);
  let calls = 0;
  assert.deepEqual(await listModels({ id: 'sample', endpoints }, key, { fetch: async () => ++calls < 3 ? json({}, 404) : json({ data: [{ id: 'a' }] }) }), ['sample/a']);
  for (const body of ['not-json', '{"success":false,"code":1000}', '{"success":false,"data":[]}', '{"data":{}}']) {
    await assert.rejects(listModels({ id: 'sample', endpoints }, key, { fetch: async () => new Response(body) }), ProviderError);
    await assert.rejects(testKey({ endpoints, key, agents: ['claude'], model: 'offline-model' }, { fetch: async () => new Response(body) }), ProviderError);
  }
  await assert.rejects(testKey({ endpoints: {}, key, agents: ['claude'], model: 'offline-model' }, { fetch: async () => assert.fail('无接口不可请求') }), /地址不对/);
});


test('兜底选预设模型或已读清单首项；无模型保留上次状态且不 POST', async () => {
  for (const supplied of [undefined, 'preset-model']) {
    const bodies: any[] = [];
    await testKey({ endpoints: { anthropic: endpoints.anthropic, responses: endpoints.responses }, key,
      agents: ['claude', 'codex'], model: supplied }, { fetch: async (url, init) => {
      if (String(url).includes('/anthropic/')) return json({ data: [{ id: 'listed-first' }, { id: 'second' }] });
      if (!init?.body) return json({}, 405);
      bodies.push(JSON.parse(String(init.body))); return json({ output: [] });
    } });
    assert.equal(bodies[0].model, supplied ?? 'listed-first');
    assert.equal(bodies[0].max_output_tokens, 1);
  }
  let calls = 0;
  await assert.rejects(testKey({ endpoints, key, agents: ['codex'] }, { fetch: async (_, init) => {
    calls++; assert.notEqual(init?.method, 'POST'); return json({}, 405);
  } }), /请求被拒绝（405）/);
  assert.equal(calls, 2);
});
