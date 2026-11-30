import { createHttp, isObject, parseJson, ProviderError, type ErrorCode, type HttpDeps, type HttpResponse, type ProviderHttp } from './http.ts';
import type { Agent, Endpoints } from './presets.ts';

export type ProbeDeps = HttpDeps & { http?: ProviderHttp };
export function classifyHttp(status: number, body: string): { code: ErrorCode; message: string } {
  if (status === 401) return { code: 'bad-key', message: '密钥不对：拉取模型清单被拒绝（401）' };
  if (status === 403) return { code: 'forbidden', message: '没有权限（403）' };
  if (status === 404) return { code: 'other', message: '地址不对（404）' };
  if (status === 402 || /insufficient|balance|余额/i.test(body)) return { code: 'no-balance', message: '余额不够' };
  return { code: 'other', message: `请求被拒绝（${status}）` };
}
export function requireOk(response: HttpResponse): void {
  if (response.ok) return;
  const why = classifyHttp(response.status, response.text);
  throw new ProviderError(why.code, why.message);
}
function unavailable(response: HttpResponse): boolean { return response.status === 404 || response.status === 405; }

export function endpoint(base: string, suffix: string): string {
  let url: URL;
  try { url = new URL(base); } catch { throw new ProviderError('other', '地址不对'); }
  if (url.search || url.hash || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) {
    throw new ProviderError('other', '地址不对');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + suffix;
  return url.href;
}
function modelsFrom(response: HttpResponse): string[] {
  requireOk(response);
  const parsed = parseJson(response.text);
  if (!isObject(parsed) || parsed.error || parsed.success === false || !Array.isArray(parsed.data)) throw new ProviderError('other', '模型清单格式不对');
  return [...new Set(parsed.data.flatMap(row => isObject(row) && typeof row.id === 'string' && row.id.trim() ? [row.id] : []))];
}

export type TestKeyOptions = {
  endpoints: Endpoints; key: string; agents: Agent[];
  /** 调用方给出要试的模型；不猜兼容站支持哪个模型，仅在清单接口缺失时使用。 */
  model?: string | Partial<Record<Agent, string>>;
  models?: readonly string[];
};
/** 每个所选 Agent 都独立验证；401/403/余额/网络故障立即失败，不用别的接口掩盖。 */
export async function testKey(options: TestKeyOptions, deps: ProbeDeps = {}): Promise<void> {
  const http = deps.http ?? createHttp(deps);
  const { endpoints, key } = options;
  if (!options.agents.length || options.agents.some(agent => agent !== 'claude' && agent !== 'codex')) {
    throw new ProviderError('other', '请选择要验证的 Agent');
  }
  let knownModels = options.models ?? [];
  for (const agent of new Set(options.agents)) {
    const base = agent === 'claude' ? endpoints.anthropic : endpoints.responses;
    if (!base) throw new ProviderError('other', `地址不对：缺少 ${agent} 接口`);
    let response = await http(endpoint(base, agent === 'claude' ? '/v1/models' : '/models'), {
      key, auth: agent === 'claude' ? 'anthropic' : 'bearer',
    });
    if (!unavailable(response)) { knownModels = modelsFrom(response); continue; }
    if (endpoints.chat) {
      const chatUrl = endpoint(endpoints.chat, '/models');
      // 同一个地址的第二次 GET 没有新增信息。
      if (chatUrl !== endpoint(base, agent === 'claude' ? '/v1/models' : '/models')) {
        response = await http(chatUrl, { key });
        if (!unavailable(response)) { knownModels = modelsFrom(response); continue; }
      }
    }
    const preferred = typeof options.model === 'string' ? options.model : options.model?.[agent];
    const model = preferred?.trim() || knownModels.find(value => value.trim());
    if (!model) { requireOk(response); continue; }
    const messages = [{ role: 'user', content: 'Hi' }];
    if (agent === 'claude') {
      response = await http(endpoint(base, '/v1/messages'), {
        key, auth: 'anthropic', method: 'POST', body: JSON.stringify({ model, messages, max_tokens: 1 }),
      });
    } else if (endpoints.chat) {
      response = await http(endpoint(endpoints.chat, '/chat/completions'), {
        key, method: 'POST', body: JSON.stringify({ model, messages, max_tokens: 1 }),
      });
    } else {
      // Responses 协议的同义字段是 max_output_tokens。
      response = await http(endpoint(base, '/responses'), {
        key, method: 'POST', body: JSON.stringify({ model, input: 'Hi', max_output_tokens: 1 }),
      });
    }
    requireOk(response);
    const parsed = parseJson(response.text);
    if (!isObject(parsed) || parsed.error || parsed.success === false
      || !(agent === 'claude' ? Array.isArray(parsed.content)
        : endpoints.chat ? Array.isArray(parsed.choices) : Array.isArray(parsed.output))) {
      throw new ProviderError('other', '试用响应格式不对');
    }
  }
}

/** 只拉清单，不用生成请求假装清单；404/405 时尝试另一个已有接口。 */
export async function listModels(provider: { id: string; endpoints: Endpoints }, key: string, deps: ProbeDeps = {}): Promise<string[]> {
  const http = deps.http ?? createHttp(deps), tried = new Set<string>();
  for (const kind of ['chat', 'responses', 'anthropic'] as const) {
    const base = provider.endpoints[kind];
    if (!base) continue;
    const url = endpoint(base, kind === 'anthropic' ? '/v1/models' : '/models');
    if (tried.has(url)) continue;
    tried.add(url);
    const response = await http(url, { key, auth: kind === 'anthropic' ? 'anthropic' : 'bearer' });
    if (unavailable(response)) continue;
    return modelsFrom(response).map(model => `${provider.id}/${model}`);
  }
  throw new ProviderError('other', '地址不对：没有可用的模型清单接口');
}
