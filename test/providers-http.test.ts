import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHttp, maskKey, maskKeyEverywhere, ProviderError } from '../src/providers/http.ts';

test('HTTP：跳转一律不跟随，不向另一 host 发送凭据', async () => {
  let calls = 0;
  const key = randomUUID();
  const http = createHttp({ fetch: async (url, init) => {
    calls++;
    assert.equal(String(url), 'https://vendor.test/models');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${key}`);
    return new Response('', { status: 302, headers: { location: 'https://other.test/steal' } });
  } });
  const result = await http('https://vendor.test/models', { key });
  assert.equal(result.status, 302);
  assert.equal(calls, 1);
});

test('HTTP：响应大小按字节限制，取消超大流且不返回截断的 JSON', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode('中'.repeat(30))); },
    cancel() { cancelled = true; },
  });
  const http = createHttp({ maxBytes: 50, fetch: async () => new Response(body) });
  await assert.rejects(http('https://vendor.test', { key: 'dummy' }), /响应过大/);
  assert.equal(cancelled, true);
});

test('HTTP：等待响应和读响应体都受超时约束', async () => {
  for (const body of [false, true]) {
    let signal: AbortSignal | undefined;
    const http = createHttp({ timeoutMs: 15, fetch: async (_url, init) => {
      signal = init?.signal ?? undefined;
      return body ? new Response(new ReadableStream()) : new Promise<Response>(() => {});
    } });
    await assert.rejects(http('https://vendor.test', { key: 'dummy' }), (error: unknown) => error instanceof ProviderError && error.code === 'network');
    assert.equal(signal?.aborted, true);
  }
});

test('HTTP：响应和异常打码，密钥不能藏在 URL 或 body', async () => {
  const key = randomUUID();
  assert.equal(maskKey(key), `${key.slice(0, 4)}…${key.slice(-4)}`);
  assert.equal(maskKey('short'), '***');
  assert.equal(maskKeyEverywhere(`${key} ${key}`, key), `${maskKey(key)} ${maskKey(key)}`);
  const http = createHttp({ fetch: async () => new Response(key, { status: 500 }) });
  assert.equal((await http('https://vendor.test', { key })).text, maskKey(key));
  const failed = createHttp({ fetch: async () => { throw new Error(`failed ${key}`); } });
  await assert.rejects(failed('https://vendor.test', { key }), error => !String(error).includes(key));
  const unused = createHttp({ fetch: async () => { assert.fail('非法凭据传递不可请求'); } });
  for (const url of [`https://vendor.test/?key=${key}`, 'https://user:password@vendor.test']) {
    await assert.rejects(unused(url, { key }));
  }
  await assert.rejects(unused('https://vendor.test', { key, body: JSON.stringify({ key }) }));
});
