// 解析依据：magpie internal/provider/balance.go，MIT，见 MAGPIE-LICENSE。
import { createHttp, isObject, maskKeyEverywhere, parseJson, ProviderError, type HttpDeps, type ProviderHttp } from './http.ts';
import { requireOk } from './probe.ts';
import type { Endpoints } from './presets.ts';

export type Balance = { provider: string; balance: string; error?: string; at: string; name?: string };
export type BalanceProvider = { id: string; name?: string; endpoints: Endpoints };
type Source = { url: string; kind: 'deepseek' | 'kimi' | 'zhipu'; sign: string; payg?: boolean };
export type BalanceDeps = HttpDeps & { http?: ProviderHttp; now?: () => Date };

function sourceOf(endpoints: Endpoints): Source | undefined {
  const urls = Object.values(endpoints).flatMap(base => {
    try {
      const url = new URL(base);
      return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.search && !url.hash ? [url] : [];
    } catch { return []; }
  });
  const zhipu = urls.filter(url => ['open.bigmodel.cn', 'api.z.ai'].includes(url.hostname));
  // 与 magpie 一致：Coding Plan 不查现金余额。
  if (zhipu.some(url => url.pathname.includes('/api/coding/'))) return undefined;
  for (const url of urls) {
    const path = url.pathname.replace(/\/+$/, '');
    if (url.hostname === 'api.deepseek.com' && ['', '/v1', '/anthropic'].includes(path)) {
      return { url: 'https://api.deepseek.com/user/balance', kind: 'deepseek', sign: '' };
    }
    if (['api.moonshot.cn', 'api.moonshot.ai'].includes(url.hostname) && ['/v1', '/anthropic'].includes(path)) {
      return { url: `${url.origin}/v1/users/me/balance`, kind: 'kimi', sign: url.hostname.endsWith('.cn') ? '¥' : '$' };
    }
    if (zhipu.includes(url) && ['/api/paas/v4', '/api/anthropic', '/api/v1'].includes(path)) {
      return { url: `${url.origin}/api/biz/account/query-customer-account-report`, kind: 'zhipu',
        sign: url.hostname === 'api.z.ai' ? '$' : '¥',
        payg: zhipu.some(candidate => candidate.origin === url.origin && candidate.pathname.replace(/\/+$/, '') === '/api/paas/v4') };
    }
  }
  return undefined;
}
function number(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
function amount(value: unknown): number {
  const result = number(value);
  if (result === undefined) throw new ProviderError('other', '余额响应缺少有效金额');
  return result;
}
function currency(code: string): string {
  if (code === 'CNY' || code === 'RMB') return '¥';
  if (code === 'USD') return '$';
  return code ? `${code} ` : '';
}
function parseBalance(source: Source, text: string): string {
  const parsed = parseJson(text);
  if (!isObject(parsed)) throw new ProviderError('other', '余额响应格式不对');
  if (parsed.success === false || parsed.status === false) {
    const code = number(parsed.code);
    if (source.kind === 'zhipu' && code !== undefined && code >= 1000 && code <= 1005) throw new ProviderError('bad-key', '密钥不对');
    throw new ProviderError('other', '余额接口拒绝请求');
  }
  if (source.kind === 'deepseek') {
    if (!Array.isArray(parsed.balance_infos)) throw new ProviderError('other', '余额响应缺少 balance_infos');
    const rows = parsed.balance_infos.flatMap(row => {
      if (!isObject(row) || number(row.total_balance) === undefined) return [];
      return [{ code: typeof row.currency === 'string' ? row.currency.toUpperCase() : '', total: amount(row.total_balance) }];
    });
    if (!rows.length) throw new ProviderError('other', '余额响应缺少有效金额');
    rows.sort((a, b) => Number(b.total > 0) - Number(a.total > 0) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return rows.map(row => `${currency(row.code)}${row.total.toFixed(2)}`).join(' · ');
  }
  if (!isObject(parsed.data)) throw new ProviderError('other', '余额响应缺少 data');
  const data = parsed.data, value = amount(source.kind === 'kimi' ? data.available_balance : data.availableBalance);
  if (source.kind === 'zhipu' && !source.payg && value === 0
    && !(number(data.balance) ?? 0) && !(number(data.rechargeAmount) ?? 0) && !(number(data.giveAmount) ?? 0)) {
    throw new ProviderError('other', 'unsupported');
  }
  return `${source.sign}${value.toFixed(2)}`;
}

export const supportsBalance = (endpoints: Endpoints): boolean => sourceOf(endpoints) !== undefined;

export async function fetchBalance(provider: BalanceProvider, key: string, deps: BalanceDeps = {}): Promise<Balance> {
  const result: Balance = { provider: provider.id, balance: '', at: (deps.now?.() ?? new Date()).toISOString(),
    ...(provider.name ? { name: provider.name } : {}) };
  const source = sourceOf(provider.endpoints);
  if (!source) return { ...result, error: 'unsupported' };
  try {
    const response = await (deps.http ?? createHttp(deps))(source.url, { key });
    requireOk(response);
    return { ...result, balance: maskKeyEverywhere(parseBalance(source, response.text), key) };
  } catch (error) {
    return { ...result, error: maskKeyEverywhere(error instanceof Error ? error.message : String(error), key) };
  }
}
