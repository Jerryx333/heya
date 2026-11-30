import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import type { JsonObject } from '@earendil-works/pi-durable';
import type { ModelConfig } from '../config/index.ts';
import { resolveApiKey } from '../config/key.ts';
import { realProvider } from './model.ts';

// Prompt construction happens after key resolution, so redact knows the key.
export type ReviewModel = (system: string, user: () => string, signal: AbortSignal) => Promise<string>;
export function createReviewModel(config: ModelConfig): ReviewModel {
  const faux = config.provider === 'faux' ? fauxProvider({ tokensPerSecond: config.tokensPerSecond }) : undefined;
  if (faux && config.provider === 'faux') faux.setResponses(config.responses.map(item => typeof item === 'string'
    ? fauxAssistantMessage(item) : fauxAssistantMessage(fauxToolCall(item.toolCall.name, item.toolCall.arguments as JsonObject), { stopReason: 'toolUse' })));
  return async (system, user, signal) => {
    signal.throwIfAborted();
    const apiKey = await resolveApiKey(config);
    signal.throwIfAborted();
    if (!faux && !apiKey) throw new Error('Review key unavailable');
    const provider = faux?.provider ?? realProvider(config as Exclude<ModelConfig, { provider: 'faux' }>, apiKey!, true);
    const context = normalizeContext({ systemPrompt: system, messages: [{ role: 'user', content: user(), timestamp: Date.now() }] });
    const message = await provider.streamSimple(provider.getModels()[0], context,
      // Reasoning tokens count toward the output limit; the JSON answer itself is tiny.
      { signal, apiKey, reasoning: 'low', maxTokens: 1024, maxRetries: 0 }).result();
    signal.throwIfAborted();
    if (message.stopReason !== 'stop') throw new Error('Review model failed');
    const last = message.content.filter(block => block.type === 'text').at(-1);
    if (!last || last.type !== 'text') throw new Error('Review text missing');
    return last.text;
  };
}
