import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fetchBalance } from '../src/providers/balance.ts';

const key = randomUUID(), at = '2026-11-23T00:00:00.000Z';
const now = () => new Date(at);
const report = { code: 200, success: true, data: { balance: 15.5, availableBalance: 12.5, rechargeAmount: 20, giveAmount: 0, frozenBalance: 3 } };

test('余额：三家实际样例、路径、币种和 Bearer，智谱只读可用额', async () => {
  for (const [chat, path, body, expected] of [
    ['https://api.deepseek.com/v1', '/user/balance', { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '110.00' }] }, '¥110.00'],
    ['https://api.moonshot.cn/v1', '/v1/users/me/balance', { code: 0, data: { available_balance: 49.58 }, status: true }, '¥49.58'],
    ['https://api.moonshot.ai/v1', '/v1/users/me/balance', { code: 0, data: { available_balance: '3.20' }, status: true }, '$3.20'],
    ['https://open.bigmodel.cn/api/paas/v4', '/api/biz/account/query-customer-account-report', report, '¥12.50'],
    ['https://api.z.ai/api/paas/v4', '/api/biz/account/query-customer-account-report', report, '$12.50'],
  ] as const) {
    const result = await fetchBalance({ id: 'sample', name: 'Sample', endpoints: { chat } }, key, { now, fetch: async (url, init) => {
      assert.equal(String(url), new URL(path, chat).href);
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${key}`);
      return Response.json(body);
    } });
    assert.deepEqual(result, { provider: 'sample', name: 'Sample', balance: expected, at });
    assert.ok(!JSON.stringify(result).includes(key));
  }
});

test('余额：DeepSeek 多币种稳定排序，零额有效，缺字段不可误报零', async () => {
  const ds = { id: 'ds', endpoints: { chat: 'https://api.deepseek.com/v1' } };
  const entries = [{ currency: 'CNY', total_balance: '0' }, { currency: 'USD', total_balance: '10.30' }];
  for (const rows of [entries, [...entries].reverse()]) {
    assert.equal((await fetchBalance(ds, key, { now, fetch: async () => Response.json({ balance_infos: rows }) })).balance, '$10.30 · ¥0.00');
  }
  const zhipu = { id: 'zhipu', endpoints: { chat: 'https://open.bigmodel.cn/api/paas/v4' } };
  const zero = await fetchBalance(zhipu, key, { now, fetch: async () => new Response('{"code":200,"success":true,"data":{"availableBalance":0E-9}}') });
  assert.equal(zero.balance, '¥0.00');
  for (const availableBalance of [undefined, null, '', true, 'NaN', 'Infinity', '0x10']) {
    const result = await fetchBalance(zhipu, key, { now, fetch: async () => Response.json({ data: { availableBalance } }) });
    assert.equal(result.balance, '');
    assert.ok(result.error);
  }
});

test('余额：智谱业务拒绝/纯 Anthropic 零账户；HTTP/网络错误不泄漏 key', async () => {
  const provider = { id: 'zhipu', endpoints: { chat: 'https://open.bigmodel.cn/api/paas/v4' } };
  const refused = await fetchBalance(provider, key, { now, fetch: async () => Response.json({ code: 1000, success: false, msg: key }) });
  assert.match(refused.error!, /密钥不对/);
  const onlyAnthropic = await fetchBalance({ id: 'zhipu', endpoints: { anthropic: 'https://open.bigmodel.cn/api/anthropic' } }, key, {
    now, fetch: async () => Response.json({ data: { availableBalance: 0, balance: 0, rechargeAmount: 0, giveAmount: 0 } }),
  });
  assert.equal(onlyAnthropic.error, 'unsupported');
  for (const status of [401, 403, 402, 500]) {
    const result = await fetchBalance(provider, key, { now, fetch: async () => new Response(key, { status }) });
    assert.ok(result.error);
    assert.ok(!JSON.stringify(result).includes(key));
  }
  const result = await fetchBalance(provider, key, { now, fetch: async () => { throw new Error(key); } });
  assert.ok(result.error);
  assert.ok(!JSON.stringify(result).includes(key));
});

test('余额：未知家、冒用名字的自定义地址、Coding Plan 均 unsupported 且不请求', async () => {
  for (const endpoints of [
    {}, { chat: 'https://unknown.test/v1' }, { chat: 'https://api.deepseek.com.evil.test/v1' },
    { chat: 'http://api.deepseek.com/v1' }, { chat: 'https://api.deepseek.com/custom' },
    { chat: 'https://api.deepseek.com:8443/v1' }, { chat: 'https://open.bigmodel.cn/api/coding/paas/v4', anthropic: 'https://open.bigmodel.cn/api/anthropic' },
  ]) {
    const result = await fetchBalance({ id: 'deepseek', name: 'DeepSeek', endpoints }, key, { now, fetch: async () => assert.fail('unsupported 不可请求') });
    assert.equal(result.error, 'unsupported');
    assert.equal(result.balance, '');
  }
});
