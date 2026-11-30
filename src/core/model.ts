import { setTimeout as delay } from 'node:timers/promises';
import { createProvider, type Provider } from '@earendil-works/pi-ai/models';
import type { AssistantMessageEvent, Model, ProviderStreams } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import type { ModelConfig } from '../config/index.ts';
import { modelErrorHint, redact, redactValue } from '../security/redact.ts';
import { SCHEDULE_PREFIX } from '../schedule/index.ts';
import { fetchOverHttp1 } from './http1.ts';

export const MODEL_TIMEOUT_MS = 30_000;
export const CRON_MODEL_TIMEOUT_MS = 60_000;
export const CRON_MODEL_TOTAL_MS = 120_000;
// limitMs: the budget of a caller whose turns run long (the native agent writes whole files in one reply); it replaces
// the chat and schedule budgets below, for the attempt and for the whole call.
export type RetryOptions = { backoffMs?: readonly [number, number]; totalMs?: number; now?: () => number; attempts?: 1 | 3; limitMs?: number };
// Providers can throw structured errors or flatten them into terminal errorMessage strings.
export function retryableModelError(error: unknown): boolean {
  const e = error !== null && typeof error === 'object' ? error as Record<string, unknown> : {};
  const text = String(e.message ?? error);
  const status = Number(e.status ?? e.statusCode ?? /(?:^\s*|\bHTTP\s+|\bstatus(?: code)?[\s:=]+|API error \()(4\d\d|5\d\d)\b/i.exec(text)?.[1]);
  if (Number.isFinite(status)) return status === 429 || (status >= 500 && status <= 599);
  if (/^server_error$/i.test(String(e.type)) || /^server_error$/i.test(String(e.code))) return true;
  if (e.cause && retryableModelError(e.cause)) return true;
  return /^(TimeoutError|APIConnectionError|APIConnectionTimeoutError)$/.test(String(e.name))
    || /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET)/.test(String(e.code))
    || /^\s*terminated\s*$/i.test(text)
    || /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET)|timeout|timed out|connection (error|failed|reset|refused)|connect ECONN|fetch failed|socket hang up|other side closed|network_error|stream disconnected|An error occurred while processing your request|server_error|overloaded|internal error/i.test(text);
}
function logModelError(error: unknown, attempt: number) {
  const e = error !== null && typeof error === 'object' ? error as Record<string, unknown> : {};
  const status = e.status ?? e.statusCode;
  const reason = redact(`${status === undefined ? '' : `${status} `}${String(e.message ?? error)}`)
    .replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 500);
  process.stderr.write(`model error: attempt ${attempt} ${reason}\n`);
}
// Buffer until terminal: a secret split across deltas must never enter durable partials.
export function protectedStreams(streams: ProviderStreams, timeoutMs?: number, retry: RetryOptions = {}): ProviderStreams {
  const wrap = (run: ProviderStreams['streamSimple']): ProviderStreams['streamSimple'] => (model, context, options) => {
    const output = new AssistantMessageEventStream();
    const controller = new AbortController();
    const now = retry.now ?? Date.now;
    const lastUser = context.messages.findLast(message => message.role === 'user');
    const text = typeof lastUser?.content === 'string' ? lastUser.content
      : lastUser?.content.filter(block => block.type === 'text').map(block => block.text).join('') ?? '';
    const scheduled = text.startsWith(SCHEDULE_PREFIX);
    const attemptMs = retry.limitMs ?? (scheduled ? CRON_MODEL_TIMEOUT_MS : timeoutMs);
    const totalLimit = retry.limitMs ?? (scheduled ? CRON_MODEL_TOTAL_MS : 60_000);
    const totalMs = Math.min(totalLimit, Math.max(1, retry.totalMs ?? totalLimit));
    const deadline = now() + totalMs;
    let finished = false;
    let currentAttempt = 1;
    let iterator: AsyncIterator<AssistantMessageEvent> | undefined;
    const release = () => {
      const current = iterator; iterator = undefined;
      try { void Promise.resolve(current?.return?.()).catch(() => {}); } catch { /* Best effort. */ }
    };
    const cleanup = () => { clearTimeout(timer); options?.signal?.removeEventListener('abort', abort); };
    const fail = (error: unknown) => {
      if (finished) return;
      logModelError(error, currentAttempt);
      finished = true;
      cleanup();
      const message = { ...fauxAssistantMessage([], { stopReason: 'error', errorMessage: modelErrorHint(error) }), api: model.api, provider: model.provider, model: model.id };
      output.push({ type: 'error', reason: 'error', error: message }); output.end();
      controller.abort(); release();
    };
    const abort = () => fail('aborted');
    let timer = setTimeout(() => fail('timeout'), totalMs);
    options?.signal?.addEventListener('abort', abort, { once: true });
    if (options?.signal?.aborted) { abort(); return output; }
    void (async () => {
      for (let attempt = 0; attempt < (retry.attempts ?? 3) && !finished; attempt++) {
        currentAttempt = attempt + 1;
        const attemptController = new AbortController();
        const cancel = () => attemptController.abort();
        controller.signal.addEventListener('abort', cancel, { once: true });
        let body = false;
        let rejectAbort: (() => void) | undefined;
        try {
          const remaining = deadline - now();
          if (remaining <= 0) { fail('timeout'); return; }
          const limit = Math.min(attemptMs ?? remaining, remaining);
          const work = (async () => {
            const input = run(model, context, { ...options, signal: attemptController.signal, maxRetries: 0, timeoutMs: limit });
            const current = input[Symbol.asyncIterator]();
            iterator = current;
            while (!finished && !attemptController.signal.aborted) {
              const event = await current.next();
              if (event.done) break;
              const value = event.value;
              if ((value.type === 'text_delta' && value.delta.length > 0)
                || (value.type === 'text_end' && value.content.length > 0)) body = true;
              const partial = 'partial' in value ? value.partial : value.type === 'error' ? value.error : value.message;
              if (partial.content.some(c => c.type === 'text' && c.text.length > 0)) body = true;
            }
            const message = await input.result();
            if (message.content.some(c => c.type === 'text' && c.text.length > 0)) body = true;
            if (message.stopReason === 'error' || message.stopReason === 'aborted' || message.stopReason === 'pending') throw message.errorMessage ?? 'Model failed';
            return message;
          })();
          const timeout = new Promise<never>((_, reject) => {
            clearTimeout(timer);
            timer = setTimeout(() => reject(new Error('timeout')), limit);
          });
          const aborted = new Promise<never>((_, reject) => {
            rejectAbort = () => reject(new Error('aborted'));
            controller.signal.addEventListener('abort', rejectAbort, { once: true });
            if (controller.signal.aborted) rejectAbort();
          });
          const message = redactValue(await Promise.race([work, timeout, aborted]));
          if (finished) return;
          finished = true; cleanup();
          output.push({ type: 'start', partial: message });
          output.push({ type: 'done', reason: message.stopReason as 'stop' | 'length' | 'toolUse' | 'deferred', message }); output.end();
          return;
        } catch (error) {
          clearTimeout(timer);
          if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
          attemptController.abort(); release();
          if (finished) return;
          if (body || attempt === (retry.attempts ?? 3) - 1 || !retryableModelError(error)) { fail(error); return; }
          logModelError(error, currentAttempt);
          const backoff = retry.backoffMs?.[attempt] ?? [1000, 4000][attempt];
          if (deadline - now() <= backoff) { fail('timeout'); return; }
          timer = setTimeout(() => fail('timeout'), Math.max(1, deadline - now()));
          try { await delay(backoff, undefined, { signal: controller.signal }); } catch { return; }
        } finally {
          clearTimeout(timer);
          if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
          controller.signal.removeEventListener('abort', cancel);
        }
      }
    })();
    return output;
  };
  return { stream: wrap(streams.stream), streamSimple: wrap(streams.streamSimple) };
}

export function realProvider(config: Exclude<ModelConfig, { provider: 'faux' }>, apiKey: string, singleAttempt = false): Provider {
  fetchOverHttp1(); // every real model call, in the daemon or a one-off command: these are the requests that get aborted
  const api = config.provider === 'anthropic' ? 'anthropic-messages' : config.provider;
  const id = config.provider === 'anthropic' ? 'heya-anthropic' : 'heya-openai';
  const model: Model<string> = { id: config.modelId, name: config.modelId, provider: id, api,
    baseUrl: config.baseUrl, reasoning: config.reasoning, contextWindow: config.contextWindow, maxTokens: config.maxTokens,
    ...(config.reasoningEffort === undefined ? {} : { thinkingLevelMap: { off: config.reasoningEffort } }),
    input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const streams = api === 'anthropic-messages' ? anthropicMessagesApi()
    : api === 'openai-responses' ? openAIResponsesApi() : openAICompletionsApi();
  return createProvider({ id, models: [model], auth: { apiKey: { name: id, resolve: async () => ({ auth: { apiKey } }) } },
    // Review owns its deadline and failure logging, and must never retry.
    api: singleAttempt ? streams : protectedStreams(streams, MODEL_TIMEOUT_MS) });
}
