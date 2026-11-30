import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { Api, ApiStreamOptions } from '@earendil-works/pi-ai';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, defineExtension, GenerationTask, Harness, hook, UsageDoc, type Conversation, type ConversationId, type Cursor, type JsonObject } from '@earendil-works/pi-durable';
import { openNodeSqliteDatabase, type NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import type { ModelConfig } from '../../config/index.ts';
import { resolveApiKey } from '../../config/key.ts';
import { redact } from '../../security/redact.ts';
import { protectedStreams, realProvider } from '../model.ts';
import { nativeTools, type NativeToolDeps } from './tools.ts';

// One model reply may take minutes (a long file, a long answer); the chat budget of 60 s would cut it off after it was billed.
export const NATIVE_TURN_MS = 600_000;
export type NativeResult = { text: string; ok: boolean; unknown: boolean; contextTokens?: number };
export class NativeCore {
  private readonly models = createModels();
  private readonly conversations = new Map<number, Conversation>();
  private database!: NodeSqliteDatabase;
  private storage!: SqliteStorage;
  private harness!: Harness;
  private deps!: NativeToolDeps;
  static async open(path: string, deps: NativeToolDeps): Promise<NativeCore> {
    const core = new NativeCore(); core.deps = deps;
    core.database = await openNodeSqliteDatabase(path);
    try {
      await core.database.exec('PRAGMA synchronous=FULL');
      core.storage = await SqliteStorage.open(core.database);
      const extension = defineExtension({ name: 'heya.native', tools: nativeTools(deps), hooks: [hook(GenerationTask, {
        beforeRequest: async (_request, api) => {
          const row = deps.state.byConversation(api.conversationId);
          if (!row) throw new Error('原生会话映射缺失');
          try {
            await core.settleCalls(row.session);
            deps.state.assert(row.session);
            // Generation IDs are stable across recovery; a sent request is never transparently retried.
            deps.state.request(row.session, String(api.taskId));
          } catch (error) { deps.state.block(row.session); throw error; }
          return undefined;
        },
        afterResponse: async (_message, api) => {
          const row = deps.state.byConversation(api.conversationId);
          if (row) deps.state.response(row.session, String(api.taskId));
        },
        afterTools: async (_assistant, _results, api) => {
          const row = deps.state.byConversation(api.conversationId);
          if (row) { await core.settleCalls(row.session); deps.state.assert(row.session); }
        },
      })] });
      const registry = createRegistry(); registry.install(extension);
      core.harness = await Harness.open(core.storage, { models: core.models, registry, settings: {
        extensions: [extension], retry: { enabled: false, maxRetries: 0 },
        stream: { maxRetries: 0, timeoutMs: NATIVE_TURN_MS }, compaction: { enabled: false },
      } }, context);
      // Read committed tool results before marking unfinished effects unknown; do not resume here.
      for (const row of deps.state.all()) if (row.conversation !== null) await core.settleCalls(row.session);
      deps.state.recover();
      for (const item of (await core.harness.inspect(context)).tasks) {
        const row = item.record.conversationId && deps.state.byConversation(item.record.conversationId);
        const checkpoint = (item.record.state as { checkpoint?: { phase?: string; replay?: string } }).checkpoint;
        // Includes an approval consumed before our application intent was committed.
        if (row && (checkpoint?.phase === 'request' || checkpoint?.phase === 'execute' && checkpoint.replay !== 'safe')) deps.state.block(row.session);
      }
      return core;
    } catch (error) { if (core.harness) await core.harness.close(context); else await core.database.close(); throw error; }
  }
  async configure(session: number, config: ModelConfig, instructions: string): Promise<void> {
    const row = this.deps.state.assert(session), id = `heya-native-${session}`;
    let provider;
    if (config.provider === 'faux') {
      const faux = fauxProvider({ tokensPerSecond: config.tokensPerSecond });
      const response: FauxResponseFactory = transcript => {
        const item = config.responses[transcript.messages.filter(message => message.role === 'assistant').length];
        if (item === undefined) throw new Error('测试应答已用完');
        return typeof item === 'string' ? fauxAssistantMessage(item)
          : fauxAssistantMessage(fauxToolCall(item.toolCall.name, item.toolCall.arguments as JsonObject), { stopReason: 'toolUse' });
      };
      provider = { ...faux.provider,
        stream: (...args: Parameters<typeof faux.provider.stream>) => { faux.setResponses([response]); return faux.provider.stream(...args); },
        streamSimple: (...args: Parameters<typeof faux.provider.streamSimple>) => { faux.setResponses([response]); return faux.provider.streamSimple(...args); } };
    } else {
      if (config.provider !== 'anthropic') throw new Error('原生入口只接受 Anthropic Messages');
      const key = await resolveApiKey(config);
      if (!key || key.includes('sk-ant-oat')) throw new Error('原生入口需要官方 API 密钥，不接受订阅令牌');
      provider = realProvider(config, key, true);
    }
    const model = { ...provider.getModels()[0], input: ['text', 'image'] as ('text' | 'image')[] };
    // Hooks are observational in pi-durable: exceptions can be swallowed. Enforce the gate at the actual transport boundary too.
    const streams: Pick<typeof provider, 'stream' | 'streamSimple'> = {
      stream: <T extends Api>(model: Parameters<typeof provider.stream<T>>[0], transcript: Parameters<typeof provider.stream<T>>[1], options?: ApiStreamOptions<T>) => {
        this.deps.state.assert(session); return provider.stream(model, transcript, { ...options, maxRetries: 0 } as ApiStreamOptions<T>);
      },
      streamSimple: (model, transcript, options) => { this.deps.state.assert(session); return provider.streamSimple(model, transcript, { ...options, maxRetries: 0 }); },
    };
    this.models.setProvider({ ...provider, ...protectedStreams(streams, NATIVE_TURN_MS, { attempts: 1, limitMs: NATIVE_TURN_MS }), id, getModels: () => [{ ...model, provider: id }] });
    let conversation = row.conversation === null ? undefined : await this.harness.conversation(row.conversation as ConversationId, context);
    if (!conversation && row.conversation !== null) throw new Error('原生执行历史缺失，未新建替代会话');
    if (!conversation) {
      conversation = await this.harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { model: { provider: id, modelId: model.id }, instructions } }, context);
      this.deps.state.bind(session, conversation.id);
    } else await conversation.configure({ model: { provider: id, modelId: model.id }, instructions }, context);
    this.conversations.set(session, conversation);
  }
  private conversation(session: number): Conversation {
    const conversation = this.conversations.get(session);
    if (!conversation) throw new Error('原生会话未准备好');
    return conversation;
  }
  async submit(session: number, requestId: string, prompt: string): Promise<void> {
    this.deps.state.assert(session);
    await this.conversation(session).submit({ type: 'input', content: redact(prompt), requestId }, context);
  }
  async idle(session: number): Promise<void> { await this.conversation(session).waitForIdle(context); }
  async stop(session: number): Promise<void> {
    this.deps.state.stop(session);
    await this.conversation(session).abort(context, { background: true });
    await this.settleCalls(session);
  }
  async recover(): Promise<void> {
    const inspection = await this.harness.inspect(context);
    for (const item of inspection.tasks) {
      const row = item.record.conversationId && this.deps.state.byConversation(item.record.conversationId);
      if (row && !row.blocked && !this.conversations.has(row.session)) this.deps.state.block(row.session);
      const phase = (item.record.state as { checkpoint?: { phase?: string } }).checkpoint?.phase;
      // A model request in flight at process death may have been billed. Never resubmit it.
      if (row && phase === 'request') this.deps.state.block(row.session);
    }
    // abort() resumes the whole scheduler. Persist cancellation for every blocked task first.
    for (const item of inspection.tasks) {
      const row = item.record.conversationId && this.deps.state.byConversation(item.record.conversationId);
      if ((!row || this.deps.state.get(row.session)?.blocked) && item.record.state.status !== 'terminal')
        await this.harness.abortTask(item.record.id, context);
    }
    for (const row of this.deps.state.all()) if (row.blocked && row.conversation !== null) {
      const conversation = await this.harness.conversation(row.conversation as ConversationId, context);
      await conversation?.abort(context, { background: true });
    }
    this.harness.resume();
  }
  async result(session: number, requestId: string): Promise<NativeResult | undefined> {
    const row = this.deps.state.get(session);
    if (!row || row.conversation === null) return;
    let cursor: Cursor | undefined;
    do {
      const page = await this.storage.scanSubmissions({ conversationId: row.conversation as ConversationId }, 100, cursor, context);
      for (const item of page.items) if (item.requestId === requestId) {
        if (item.status === 'done') {
          await this.settleCalls(session);
          const entry = item.answer === undefined ? undefined : await this.storage.entry(item.answer, context), message = entry?.entry.model?.[0];
          if (message?.role !== 'assistant') throw new Error('原生应答缺失');
          const ok = !this.deps.state.get(session)?.blocked && (message.stopReason === 'stop' || message.stopReason === 'length');
          const usage = await this.harness.snapshot(UsageDoc, row.conversation as ConversationId, context);
          this.deps.state.usage(session, usage?.models ?? {}, !ok);
          return { text: ok ? redact(message.content.filter(block => block.type === 'text').map(block => block.text).join(''))
            : 'Claude 接口调用未完成，未自动重试；本轮用量可能未知。', ok, unknown: !ok,
            contextTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite };
        }
        if (item.status === 'unanswered') {
          const usage = await this.harness.snapshot(UsageDoc, row.conversation as ConversationId, context);
          this.deps.state.usage(session, usage?.models ?? {}, true);
          return { text: row.blocked ? '上一步结果未知，已暂停，未自动重做。需要先核实该步骤，再明确决定如何处理。'
            : '本轮未完成，未自动重试。', ok: false, unknown: true };
        }
      }
      cursor = page.next;
    } while (cursor);
  }
  private async settleCalls(session: number): Promise<void> {
    const row = this.deps.state.get(session);
    if (!row || row.conversation === null) return;
    const pending = new Set(this.deps.state.calls(session).filter(call => call.status === 'started').map(call => call.call));
    const copied = Number(this.deps.state.store.prepare('SELECT COALESCE(MAX(entry),0) n FROM native_entries WHERE session=?').get(session)!.n);
    let cursor: Cursor | undefined;
    do {
      const page = await this.storage.scanEntries({ conversationId: row.conversation as ConversationId, order: 'descending' }, 100, cursor, context);
      for (const entry of page.items) {
        if (entry.id <= copied && !pending.size) return;
        const message = entry.model?.[0];
        if (message?.role === 'user') this.deps.state.record(session, entry.id, message.timestamp, '消息', typeof message.content === 'string'
          ? message.content : message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'));
        if (message?.role === 'assistant') {
          const words = message.content.map(block => block.type === 'text' ? block.text : block.type === 'toolCall'
            ? `${block.name}: ${JSON.stringify(block.arguments)}` : '').filter(Boolean).join('\n');
          this.deps.state.record(session, entry.id, message.timestamp, message.content.some(block => block.type === 'toolCall') ? '命令' : '回复', words);
        }
        if (message?.role !== 'toolResult' || !pending.has(message.toolCallId)) continue;
        const outcome = (message.details as { outcome?: string } | undefined)?.outcome;
        this.deps.state.settle(session, message.toolCallId, outcome === 'done' || outcome === 'not_run' ? outcome : 'unknown');
        pending.delete(message.toolCallId);
      }
      cursor = page.next;
    } while (cursor);
  }
  async backup(path: string): Promise<void> { await this.database.run('VACUUM INTO ?', path); }
  async close(): Promise<void> { await this.harness.close(context); }
}
