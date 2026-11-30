// Anthropic Messages ⇄ OpenAI chat completions, for the free bridge: Claude Code
// speaks the first, the free sources the second. Pure: no network, no secrets.
// A block it cannot carry over is an Unsupported error (the bridge answers 400): nothing
// a turn depends on is dropped unsaid. Server tools (web search and the like, run by
// Anthropic's own API) are left out of the tool list: a free source has none to run.

import { say } from '../l10n/index.ts';

export class Unsupported extends Error {}

type Json = Record<string, unknown>;
export type AnthropicRequest = {
  model: string; max_tokens?: number; system?: string | Json[]; messages: { role: string; content: string | Json[] }[];
  tools?: Json[]; tool_choice?: Json; stream?: boolean; temperature?: number; top_p?: number; stop_sequences?: string[];
};
export type OpenAIMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | Json[] | null; tool_calls?: OpenAIToolCall[]; tool_call_id?: string };
type OpenAIToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type OpenAIChatRequest = Json & { model: string; messages: OpenAIMessage[]; stream: boolean };
export type AnthropicBlock = Json & { type: string };
export type AnthropicUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number };
export type AnthropicMessage = { id: string; type: 'message'; role: 'assistant'; model: string; content: AnthropicBlock[];
  stop_reason: string; stop_sequence: null; usage: AnthropicUsage };
export type AnthropicEvent = { event: string; data: Json };

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : '';

function systemText(system: AnthropicRequest['system']): string {
  if (system === undefined) return '';
  if (typeof system === 'string') return system;
  return system.map(block => {
    if (block.type !== 'text') throw new Unsupported(`system block ${String(block.type)}`);
    return text(block.text);
  }).join('\n\n');
}

function imagePart(block: Json): Json {
  const source = block.source;
  if (isObject(source) && source.type === 'base64' && typeof source.media_type === 'string' && typeof source.data === 'string')
    return { type: 'image_url', image_url: { url: `data:${source.media_type};base64,${source.data}` } };
  if (isObject(source) && source.type === 'url' && typeof source.url === 'string') return { type: 'image_url', image_url: { url: source.url } };
  throw new Unsupported('image source');
}

// A tool's result as the text the model reads; its images go after, as the user's.
function toolResult(block: Json): { content: string; images: Json[] } {
  const images: Json[] = [];
  const parts = typeof block.content === 'string' ? [block.content]
    : Array.isArray(block.content) ? (block.content as unknown[]).map(part => {
      if (!isObject(part)) throw new Unsupported('tool_result part');
      if (part.type === 'text') return text(part.text);
      if (part.type === 'image') { images.push(imagePart(part)); return '[image]'; }
      throw new Unsupported(`tool_result part ${String(part.type)}`);
    }) : [];
  const body = parts.join('\n');
  return { content: block.is_error === true ? `Error: ${body}` : body, images };
}

function userMessages(content: string | Json[]): OpenAIMessage[] {
  if (typeof content === 'string') return [{ role: 'user', content }];
  // The tool results answer the assistant's calls just before: they come first, as
  // `tool` messages, and whatever else the user says follows as one user message.
  const tools: OpenAIMessage[] = [], parts: Json[] = [];
  for (const block of content) {
    if (block.type === 'tool_result') {
      const { content: body, images } = toolResult(block);
      tools.push({ role: 'tool', tool_call_id: String(block.tool_use_id), content: body });
      parts.push(...images);
    } else if (block.type === 'text') parts.push({ type: 'text', text: text(block.text) });
    else if (block.type === 'image') parts.push(imagePart(block));
    else if (block.type === 'document' || block.type === 'search_result') throw new Unsupported(`user block ${block.type}`);
    // thinking and redacted_thinking cannot be in a user turn; anything else unknown:
    else throw new Unsupported(`user block ${String(block.type)}`);
  }
  if (parts.length === 0) return tools;
  const onlyText = parts.every(part => part.type === 'text');
  return [...tools, { role: 'user', content: onlyText ? parts.map(part => text(part.text)).join('\n\n') : parts }];
}

function assistantMessage(content: string | Json[]): OpenAIMessage {
  if (typeof content === 'string') return { role: 'assistant', content };
  const texts: string[] = [], calls: OpenAIToolCall[] = [];
  for (const block of content) {
    if (block.type === 'text') texts.push(text(block.text));
    else if (block.type === 'tool_use') calls.push({ id: String(block.id), type: 'function', function: { name: String(block.name), arguments: JSON.stringify(block.input ?? {}) } });
    // Its own reasoning, which the source does not take back.
    else if (block.type === 'thinking' || block.type === 'redacted_thinking') continue;
    else throw new Unsupported(`assistant block ${String(block.type)}`);
  }
  return { role: 'assistant', content: texts.length ? texts.join('\n\n') : null, ...(calls.length ? { tool_calls: calls } : {}) };
}

function toolChoice(choice: Json | undefined): unknown {
  if (!choice) return undefined;
  if (choice.type === 'auto') return 'auto';
  if (choice.type === 'any') return 'required';
  if (choice.type === 'none') return 'none';
  if (choice.type === 'tool' && typeof choice.name === 'string') return { type: 'function', function: { name: choice.name } };
  throw new Unsupported('tool_choice');
}

export function toOpenAI(request: AnthropicRequest, model: string): OpenAIChatRequest {
  if (!Array.isArray(request.messages)) throw new Unsupported('messages');
  const messages: OpenAIMessage[] = [];
  const system = systemText(request.system);
  if (system) messages.push({ role: 'system', content: system });
  for (const message of request.messages) {
    if (message.role === 'user') messages.push(...userMessages(message.content));
    else if (message.role === 'assistant') messages.push(assistantMessage(message.content));
    // Claude Code puts some of its instructions in the turns too.
    else if (message.role === 'system') messages.push({ role: 'system', content: systemText(message.content) });
    else throw new Unsupported(`role ${String(message.role)}`);
  }
  const tools = (request.tools ?? []).filter(tool => isObject(tool.input_schema)).map(tool => ({
    type: 'function', function: { name: String(tool.name), ...(typeof tool.description === 'string' ? { description: tool.description } : {}), parameters: tool.input_schema },
  }));
  const stream = request.stream === true;
  const choice = tools.length ? toolChoice(request.tool_choice) : undefined;
  return {
    model, messages, stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(typeof request.max_tokens === 'number' ? { max_tokens: request.max_tokens } : {}),
    ...(typeof request.temperature === 'number' ? { temperature: request.temperature } : {}),
    ...(typeof request.top_p === 'number' ? { top_p: request.top_p } : {}),
    ...(request.stop_sequences?.length ? { stop: request.stop_sequences } : {}),
    ...(tools.length ? { tools } : {}),
    ...(choice === undefined ? {} : { tool_choice: choice }),
  };
}

const STOP: Record<string, string> = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', function_call: 'tool_use', content_filter: 'end_turn' };
const stopReason = (finish: unknown, hasTools: boolean) => hasTools && finish !== 'length' ? 'tool_use' : STOP[String(finish)] ?? 'end_turn';

function usageOf(usage: unknown): AnthropicUsage {
  const u = isObject(usage) ? usage : {};
  const cached = isObject(u.prompt_tokens_details) ? Number(u.prompt_tokens_details.cached_tokens) || 0 : 0;
  const input = Number(u.prompt_tokens) || 0;
  return { input_tokens: Math.max(0, input - cached), output_tokens: Number(u.completion_tokens) || 0, ...(cached ? { cache_read_input_tokens: cached } : {}) };
}

function toolInput(args: unknown): Json {
  const raw = typeof args === 'string' && args.trim() ? args : '{}';
  let input: unknown;
  try { input = JSON.parse(raw); } catch { throw new Unsupported('the source sent tool arguments that are not JSON'); }
  if (!isObject(input)) throw new Unsupported('the source sent tool arguments that are not an object');
  return input;
}

export const messageId = () => `msg_free_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export function fromOpenAI(response: Json, model: string): AnthropicMessage {
  const choice = Array.isArray(response.choices) && isObject(response.choices[0]) ? response.choices[0] : undefined;
  const message = choice && isObject(choice.message) ? choice.message : undefined;
  if (!message) throw new Unsupported('the source sent no message');
  const content: AnthropicBlock[] = [];
  if (typeof message.reasoning_content === 'string' && message.reasoning_content) content.push({ type: 'thinking', thinking: message.reasoning_content, signature: '' });
  if (typeof message.content === 'string' && message.content) content.push({ type: 'text', text: message.content });
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls as Json[] : [];
  for (const call of calls) {
    const fn = isObject(call.function) ? call.function : {};
    content.push({ type: 'tool_use', id: String(call.id ?? `toolu_${content.length}`), name: String(fn.name), input: toolInput(fn.arguments) });
  }
  if (content.length === 0) content.push({ type: 'text', text: '' });
  return { id: messageId(), type: 'message', role: 'assistant', model, content, stop_reason: stopReason(choice!.finish_reason, calls.length > 0), stop_sequence: null, usage: usageOf(response.usage) };
}

// OpenAI stream chunks in, Anthropic stream events out, one request each. Text and
// reasoning go on as they come; a tool call is held until the stream ends and then sent
// whole, so calls the source interleaves (by index) still come out one block after
// another, as Anthropic's stream has them. A stream that ends without saying why it
// finished is not a finished message: end() then says so with an error event.
export class StreamTranslator {
  private index = 0;
  private open: 'text' | 'thinking' | undefined;
  private started = false;
  private finish: unknown;
  private usage: unknown;
  private readonly tools = new Map<number, { id: string; name: string; args: string }>();
  private readonly model: string;
  private readonly id: string;
  constructor(model: string, id = messageId()) { this.model = model; this.id = id; }

  private start(): AnthropicEvent[] {
    if (this.started) return [];
    this.started = true;
    return [{ event: 'message_start', data: { type: 'message_start', message: { id: this.id, type: 'message', role: 'assistant', model: this.model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } } }];
  }
  private close(): AnthropicEvent[] {
    if (!this.open) return [];
    this.open = undefined;
    return [{ event: 'content_block_stop', data: { type: 'content_block_stop', index: this.index++ } }];
  }
  private delta(kind: 'text' | 'thinking', piece: string): AnthropicEvent[] {
    const out: AnthropicEvent[] = [];
    if (this.open !== kind) {
      out.push(...this.close());
      this.open = kind;
      out.push({ event: 'content_block_start', data: { type: 'content_block_start', index: this.index,
        content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '', signature: '' } } });
    }
    out.push({ event: 'content_block_delta', data: { type: 'content_block_delta', index: this.index,
      delta: kind === 'text' ? { type: 'text_delta', text: piece } : { type: 'thinking_delta', thinking: piece } } });
    return out;
  }

  push(chunk: Json): AnthropicEvent[] {
    // Its own words are not passed on (codex-sol): they may echo anything.
    if (chunk.error !== undefined) throw new Unsupported('the source failed mid-stream');
    const out = this.start();
    if (chunk.usage) this.usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) && isObject(chunk.choices[0]) ? chunk.choices[0] : undefined;
    if (!choice) return out;
    const delta = isObject(choice.delta) ? choice.delta : {};
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) out.push(...this.delta('thinking', delta.reasoning_content));
    if (typeof delta.content === 'string' && delta.content) out.push(...this.delta('text', delta.content));
    if (Array.isArray(delta.tool_calls)) for (const call of delta.tool_calls as Json[]) {
      const at = Number(call.index ?? 0), fn = isObject(call.function) ? call.function : {};
      const tool = this.tools.get(at) ?? { id: '', name: '', args: '' };
      if (typeof call.id === 'string' && call.id) tool.id = call.id;
      if (typeof fn.name === 'string' && fn.name) tool.name = fn.name;
      if (typeof fn.arguments === 'string') tool.args += fn.arguments;
      this.tools.set(at, tool);
    }
    if (choice.finish_reason) this.finish = choice.finish_reason;
    return out;
  }

  end(): AnthropicEvent[] {
    const out = [...this.start(), ...this.close()];
    if (this.finish === undefined) {
      out.push({ event: 'error', data: { type: 'error', error: { type: 'api_error', message: say().freeStreamCut } } });
      return out;
    }
    for (const [at, tool] of [...this.tools].sort(([a], [b]) => a - b)) {
      if (!tool.name) throw new Unsupported('the source sent a tool call without a name');
      const input = toolInput(tool.args);
      out.push({ event: 'content_block_start', data: { type: 'content_block_start', index: this.index, content_block: { type: 'tool_use', id: tool.id || `toolu_free_${at}`, name: tool.name, input: {} } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: this.index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: this.index++ } });
    }
    const usage = usageOf(this.usage);
    out.push({ event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: stopReason(this.finish, this.tools.size > 0), stop_sequence: null },
      usage: { output_tokens: usage.output_tokens, input_tokens: usage.input_tokens, ...(usage.cache_read_input_tokens ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}) } } },
      { event: 'message_stop', data: { type: 'message_stop' } });
    return out;
  }
}

// What the friend reads in the task when the source says no (Claude Code shows the
// message after「API Error」). The source's own words are not passed on: only what its
// status means, and that nothing was switched to a paid model. Not 401 or 429: Claude
// Code retries those for minutes, and with a key helper (the sessions have one) it takes
// 403 too for a stale key and asks again, without end; a sign-in that is gone or a limit
// of half an hour does not come back meanwhile. A 400 it shows at once (checked).
export function upstreamError(status: number, body: string, label: string): { status: number; type: string; message: string } {
  const code = /"code"\s*:\s*"([a-z_]+)"/.exec(body)?.[1] ?? '';
  const t = say(), refuse = (message: string) => ({ status: 400, type: 'invalid_request_error', message });
  if (status === 401 || status === 403) return refuse(t.freeExpired(label));
  if (status === 429) return refuse(t.freeLimited(label, code === 'user_model_rate_limited'));
  if (status === 404 || code.includes('model')) return refuse(t.freeModelGone(label));
  if (status === 402) return refuse(t.freePaid(label));
  return { status: status >= 500 ? 529 : 502, type: status >= 500 ? 'overloaded_error' : 'api_error', message: t.freeUpstreamDown(label, status) };
}
