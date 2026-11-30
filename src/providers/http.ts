// 独立的供应商 HTTP 边界：凭据只进请求头，错误和响应只出打码文本。
export type ErrorCode = 'bad-key' | 'forbidden' | 'no-balance' | 'network' | 'other';
export class ProviderError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.name = 'ProviderError'; this.code = code; }
}

export function maskKey(key: string): string {
  return key.length < 12 ? '***' : `${key.slice(0, 4)}…${key.slice(-4)}`;
}
export function maskKeyEverywhere(text: string, key: string): string {
  if (!key) return text;
  // 同时覆盖 URL / JSON 转义后被服务端或 fetch 错误回显的密钥。
  const variants = [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)].sort((a, b) => b.length - a.length);
  for (const variant of new Set(variants)) text = text.split(variant).join(maskKey(key));
  return text;
}

export type HttpOptions = { key: string; auth?: 'bearer' | 'anthropic'; method?: 'GET' | 'POST'; body?: string };
export type HttpResponse = { status: number; ok: boolean; text: string };
export type ProviderHttp = (url: string, options: HttpOptions) => Promise<HttpResponse>;
export type HttpDeps = { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number };

export function createHttp(deps: HttpDeps = {}): ProviderHttp {
  const request = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? 15_000, maxBytes = deps.maxBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('HTTP 超时和大小上限必须是正整数');
  }
  return async (raw, options) => {
    const { key } = options;
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let url: URL;
      try { url = new URL(raw); } catch { throw new ProviderError('other', '地址不对'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || !key
        || /[\r\n\0]/.test(key) || maskKeyEverywhere(raw, key) !== raw
        || maskKeyEverywhere(options.body ?? '', key) !== (options.body ?? '')) {
        throw new ProviderError('other', '地址或请求不合法：密钥只能放在请求头');
      }
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (options.auth === 'anthropic') {
        headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
      } else headers.Authorization = `Bearer ${key}`;
      if (options.body !== undefined) headers['Content-Type'] = 'application/json';
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new ProviderError('network', '请求超时')); controller.abort(); }, timeoutMs);
      });
      const work = async (): Promise<HttpResponse> => {
        const response = await request(url.href, {
          method: options.method ?? 'GET', headers, body: options.body,
          signal: controller.signal, redirect: 'manual',
        });
        // 即使注入的 fetch 忽略 signal 并在超时后返回，也释放其流。
        reader = response.body?.getReader();
        if (controller.signal.aborted) {
          void reader?.cancel().catch(() => {});
          throw new ProviderError('network', '请求超时');
        }
        const length = response.headers.get('content-length');
        if (length !== null && Number(length) > maxBytes) throw new ProviderError('other', '响应过大');
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (reader) for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) throw new ProviderError('other', '响应过大');
          chunks.push(value);
        }
        const text = new TextDecoder().decode(Buffer.concat(chunks, size));
        return { status: response.status, ok: response.ok, text: maskKeyEverywhere(text, key) };
      };
      return await Promise.race([work(), timeout]);
    } catch (error) {
      throw new ProviderError(error instanceof ProviderError ? error.code : 'network',
        maskKeyEverywhere(error instanceof Error ? error.message : String(error), key));
    } finally {
      clearTimeout(timer);
      controller.abort();
      // 取消不合作的流也不能延长整个请求的期限。
      void reader?.cancel().catch(() => {});
    }
  };
}

export function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new ProviderError('other', '响应不是合法 JSON'); }
}
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
