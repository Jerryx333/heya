import { callName } from '../agent/personal.ts';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { Harness, ProviderDoc, createRegistry, type Conversation, type ConversationId, type Cursor, type EntryId, type JsonObject } from '@earendil-works/pi-durable';
import { openNodeSqliteDatabase, type NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import { commandTools, type ToolOutcome } from './tools.ts';
import { lightShadow } from '../agent/shadow-hook.ts';
import { protectedStreams, realProvider, MODEL_TIMEOUT_MS } from './model.ts';
import { redact, modelErrorHint } from '../security/redact.ts';
import type { Config } from '../config/index.ts';
import type { InboundMessage } from '../channels/types.ts';
import { localTime } from '../schedule/index.ts';
import { Store, type Pragmas } from '../store/index.ts';
// Keep durable/provider access behind the core boundary, including offline test adapters.
export { context, Harness };
export { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';

export type MemoryOptions = { digestChars: number; timezone: string };
const withMemory = (instructions: string | undefined, digest: string) => [instructions, digest].filter(Boolean).join('\n\n') || undefined;
const renderMemory = (store: Store, memory: MemoryOptions) =>
  store.memoryDigest(memory.digestChars, ms => localTime(new Date(ms), memory.timezone).date);

export class Core {
  harness: Harness; root: Conversation; storage: SqliteStorage; pragmas: Pragmas;
  private channels = new Map<string, Conversation>();
  private homeChannelId?: string;
  private allowedChannels = new Set<string>();
  private toolLevels = new Map<string, string>();
  private ownedStore?: Store;
  private database?: NodeSqliteDatabase;
  private memory?: MemoryOptions & { store: Store; base?: string; applied: number };
  // Whether durable committed since reconcile last read the submissions: the
  // daemon loop calls reconcile every 50 ms, and an idle pass reads nothing.
  private unreconciled = true;
  constructor(harness: Harness, root: Conversation, storage: SqliteStorage, pragmas: Pragmas) {
    this.harness = harness; this.root = root; this.storage = storage; this.pragmas = pragmas;
    harness.subscribeCommits(() => { this.unreconciled = true; });
  }
  static async open(path: string, model: Config['model'], apiKey?: string, store?: Store, tools: NonNullable<Config['tools']> = {},
    approval?: { owner: string; ttlMs: number }, instructions?: string, allowedChannelIds: readonly string[] = [], memory?: MemoryOptions, homeChannelId?: string): Promise<Core> {
    const db = await openNodeSqliteDatabase(path);
    let storage: SqliteStorage | undefined;
    let harness: Harness | undefined;
    let ownedStore: Store | undefined;
    const providerConversations = new Map<string, string>();
    try {
      await db.exec('PRAGMA synchronous=FULL');
      const sync = await db.get<{ synchronous: number }>('PRAGMA synchronous');
      const mode = await db.get<{ journal_mode: string }>('PRAGMA journal_mode');
      if (sync?.synchronous !== 2 || mode?.journal_mode !== 'wal') throw new Error('state.db requires WAL + FULL');
      const pragmas = { synchronous: 'FULL', journalMode: mode.journal_mode };
      storage = await SqliteStorage.open(db);
      const routingStore = store ?? (ownedStore = new Store(join(dirname(path), 'heya.db')));
      const models = createModels();
      let ref: { provider: string; modelId: string };
      if (model.provider === 'faux') {
        const baselineStore = routingStore;
        const scriptHash = createHash('sha256').update(JSON.stringify(model.responses)).digest('hex');
        const faux = fauxProvider({ tokensPerSecond: model.tokensPerSecond });
        const response: FauxResponseFactory = (transcript, options) => {
          if (!options?.sessionId) throw new Error('Faux provider session missing');
          const conversationId = providerConversations.get(options.sessionId);
          if (!conversationId) throw new Error('Faux conversation mapping missing');
          const count = transcript.messages.filter(message => message.role === 'assistant').length;
          const index = count - baselineStore.fauxBaseline(conversationId, scriptHash, count);
          const item = model.responses[index];
          if (item === undefined) throw new Error('No more faux responses');
          return typeof item === 'string' ? fauxAssistantMessage(item)
            : fauxAssistantMessage(fauxToolCall(item.toolCall.name, item.toolCall.arguments as JsonObject), { stopReason: 'toolUse' });
        };
        // The provider consumes a queue entry per request; enqueue the same context-based factory each time.
        const streams = {
          stream: (...args: Parameters<typeof faux.provider.stream>) => { faux.setResponses([response]); return faux.provider.stream(...args); },
          streamSimple: (...args: Parameters<typeof faux.provider.streamSimple>) => { faux.setResponses([response]); return faux.provider.streamSimple(...args); },
        };
        models.setProvider({ ...faux.provider, ...protectedStreams(streams, MODEL_TIMEOUT_MS) });
        ref = { provider: faux.getModel().provider, modelId: faux.getModel().id };
      } else {
        if (!apiKey) throw new Error('Model key unavailable');
        const provider = realProvider(model, apiKey);
        models.setProvider(provider);
        ref = { provider: provider.id, modelId: model.modelId };
      }
      const approvalStore = store ?? ownedStore;
      const extension = commandTools(tools, approval && approvalStore ? { ...approval, store: approvalStore } : undefined, lightShadow(dirname(path), routingStore));
      const registry = createRegistry();
      registry.install(extension);
      harness = await Harness.open(storage, { models, registry, settings: {
        extensions: [extension],
        retry: { enabled: false, maxRetries: 0 },
        stream: { maxRetries: 0, timeoutMs: MODEL_TIMEOUT_MS },
      } }, context);
      const root = await harness.root(context, { agent: { model: ref } });
      // Read the version before rendering so a card added meanwhile still triggers a refresh.
      const memoryVersion = routingStore.memoryVersion();
      const rootInstructions = withMemory(instructions, memory ? renderMemory(routingStore, memory) : '');
      // Configure before resume/reconcile; prepared requests retain their existing context.
      if ((await root.agent(context)).instructions !== rootInstructions) {
        await root.configure({ instructions: rootInstructions ?? null }, context);
      }
      const core = new Core(harness, root, storage, pragmas);
      if (memory) core.memory = { ...memory, store: routingStore, base: instructions, applied: memoryVersion };
      core.homeChannelId = homeChannelId;
      core.allowedChannels = new Set(allowedChannelIds);
      core.toolLevels = new Map(Object.entries(tools).map(([name, tool]) => [name, tool.level]));
      const saved = routingStore.readMetadata('discord-conversations') ?? {};
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid Discord conversation mapping');
      const mappings = saved as Record<string, number>;
      const seen = new Set<string>([String(root.id)]);
      for (const [channelId, id] of Object.entries(mappings)) {
        if (!/^[1-9]\d{16,19}$/.test(channelId) || !Number.isSafeInteger(id) || id <= 0 || seen.has(String(id))) throw new Error('Invalid Discord conversation mapping');
        seen.add(String(id));
        const conversation = await harness.conversation(id as ConversationId, context);
        if (!conversation) throw new Error('Discord conversation missing');
        core.channels.set(channelId, conversation);
      }
      for (const channelId of allowedChannelIds) {
        if (channelId === homeChannelId) continue;
        let conversation = core.channels.get(channelId);
        if (!conversation) {
          conversation = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { model: ref } }, context);
          mappings[channelId] = conversation.id;
          // Persist routing before admitting input. A crash here can only leave an empty orphan.
          routingStore.metadata('discord-conversations', mappings);
          core.channels.set(channelId, conversation);
        }
        const sharedInstructions = [instructions, `当前对话位于 Discord 共享频道，回复对频道成员可见。只根据本频道上下文回答；不要主动查询或披露私聊、邮件、短信或其他私人资料。需要私人资料时请${callName()}改用私聊。危险操作审批仍发送${callName()}私聊。`].filter(Boolean).join('\n\n');
        if ((await conversation.agent(context)).instructions !== sharedInstructions) {
          await conversation.configure({ instructions: sharedInstructions }, context);
        }
      }
      for (const conversation of [root, ...core.channels.values()]) {
        const providerState = await harness.snapshot(ProviderDoc, conversation.id, context)
          ?? await harness.commit(async tx => ({ ...await tx.doc(ProviderDoc, conversation.id) }), context);
        providerConversations.set(providerState.sessionId, String(conversation.id));
      }
      core.ownedStore = ownedStore;
      core.database = db;
      return core;
    } catch (error) {
      if (harness) await harness.close(context);
      else if (storage) await storage.close(context);
      else await db.close();
      ownedStore?.close();
      throw error;
    }
  }
  resume() { this.harness.resume(); }
  // Memory changes apply between turns; only the root (owner) conversation carries the digest.
  async refreshMemory() {
    const memory = this.memory;
    if (!memory) return;
    const version = memory.store.memoryVersion();
    if (version === memory.applied) return;
    const next = withMemory(memory.base, renderMemory(memory.store, memory));
    if ((await this.root.agent(context)).instructions !== next) await this.root.configure({ instructions: next ?? null }, context);
    memory.applied = version;
  }
  async backup(path: string) {
    if (!this.database) throw new Error('Core database unavailable');
    // Use durable's owning facade and its operation queue, outside a transaction.
    await this.database.run('VACUUM INTO ?', path);
  }
  async submit(message: InboundMessage) {
    const conversation = message.dm || (this.homeChannelId !== undefined && message.channelId === this.homeChannelId) ? this.root
      : message.channelId && this.allowedChannels.has(message.channelId) ? this.channels.get(message.channelId) : undefined;
    if (!conversation) throw new Error('Conversation destination is not allowed');
    await conversation.submit({ type: 'input', content: redact(message.content), requestId: message.requestId }, context);
  }
  async reconcile(store: Store, owner: string) {
    if (!this.unreconciled) return;
    // Cleared before reading, so a commit during the pass brings another one.
    this.unreconciled = false;
    try { await this.reconcileAll(store, owner); }
    catch (error) { this.unreconciled = true; throw error; }
  }
  private async reconcileAll(store: Store, owner: string) {
    for (const [to, conversation] of [[owner, this.root], ...[...this.channels].map(([id, c]) => [`channel:${id}`, c] as const)] as const) {
      let cursor: Cursor | undefined;
      do {
        const page = await this.storage.scanSubmissions({ conversationId: conversation.id }, 100, cursor, context);
        for (const s of page.items) {
          if (s.type !== 'input' || !(s.requestId?.startsWith('discord:') || s.requestId?.startsWith('cron:'))) continue;
          let source: string, content: string;
          if (s.status === 'done') {
            // Skip settled replies before reading history: this runs on every daemon loop.
            if (store.hasReply(`assistant:${s.answer}`)) continue;
            const answer = await this.storage.entry(s.answer, context);
            const message = answer?.entry.model?.[0];
            if (!message || message.role !== 'assistant') continue;
            source = `assistant:${s.answer}`;
            content = message.stopReason === 'error'
              ? await this.failureNotice(modelErrorHint(message.errorMessage), conversation.id, s.entry, s.answer)
              : message.content.filter(b => b.type === 'text').map(b => b.text).join('');
          } else if (s.status === 'unanswered') {
            if (store.hasReply(`unanswered:${s.id}`)) continue;
            const hint = modelErrorHint(s.reason === 'model_error' && typeof s.detail === 'string' ? s.detail : 'unanswered');
            source = `unanswered:${s.id}`; content = await this.failureNotice(hint, conversation.id, s.entry);
          } else continue;
          store.enqueue(source, { to: conversation === this.root ? store.destination(s.requestId) ?? owner : to, content, replyTo: s.requestId.startsWith('cron:') ? s.requestId : s.requestId.slice(8), chunk: 0, chunks: 1 });
        }
        cursor = page.next;
      } while (cursor);
    }
  }
  // Name side-effecting tools already run for this request: names only, never arguments or output.
  private async failureNotice(hint: string, conversationId: ConversationId, from?: EntryId, to?: EntryId) {
    if (from === undefined) return hint;
    const done: string[] = [], unknown: string[] = [], settled = new Set<string>(), calls: string[][] = [];
    let cursor: Cursor | undefined;
    scan: do {
      const page = await this.storage.scanEntries({ conversationId, minEntryId: from, maxEntryId: to, order: 'ascending' }, 100, cursor, context);
      for (const entry of page.items) {
        const message = entry.model?.[0];
        // An unanswered input has no answer bound; stop at the next input instead.
        if (to === undefined && entry.id !== from && message?.role === 'user') break scan;
        if (message?.role === 'assistant') {
          for (const block of message.content) if (block.type === 'toolCall') calls.push([block.id, block.name]);
        } else if (message?.role === 'toolResult') {
          settled.add(message.toolCallId);
          const codes = ((entry.data as { diagnostics?: { code?: string }[] } | undefined)?.diagnostics ?? []).map(d => d.code);
          // Interrupted/aborted results carry the slot's last details: `started` is committed before spawning,
          // so its absence means the process never started (pi-durable also aborts calls it never began).
          const outcome = (message.details as { heya?: ToolOutcome } | undefined)?.heya;
          const cut = codes.includes('interrupted') || codes.includes('aborted');
          if (outcome === 'not_run' || (outcome === undefined && (cut || codes.some(code => code !== 'truncated')))) continue;
          if (outcome === 'done' && !cut) done.push(message.toolName);
          else unknown.push(message.toolName);
        }
      }
      cursor = page.next;
    } while (cursor);
    // A call with no settled result may still be running or have run.
    for (const [id, name] of calls) if (!settled.has(id)) unknown.push(name);
    const list = (names: string[]) => {
      const counts = new Map<string, number>();
      for (const name of names) if (this.toolLevels.get(name) !== 'read') counts.set(name, (counts.get(name) ?? 0) + 1);
      return [...counts].map(([name, n]) => n > 1 ? `${name}×${n}` : name).join('、');
    };
    const lines = [hint];
    if (list(done)) lines.push(`失败前本次请求已执行：${list(done)}。`);
    if (list(unknown)) lines.push(`结果未知（可能已执行）：${list(unknown)}。`);
    return redact(lines.join('\n'));
  }
  async close() {
    try { await this.harness.close(context); }
    finally { this.ownedStore?.close(); }
  }
}
