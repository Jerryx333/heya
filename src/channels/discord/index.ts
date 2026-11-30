import { discordInteractionId } from '../../platform/legacy-brand.ts';
import { existsSync } from 'node:fs';
import { RateLimitError } from '@discordjs/rest';
import { Client, GatewayIntentBits, Partials, Events, ChannelType, MessageType } from 'discord.js';
import { allowMessage } from '../guard.ts';
import { EFFORTS, type DiscordConfig } from '../../config/index.ts';
import { approvalResult, decidedMessage, type Store } from '../../store/index.ts';
import { redact, redactValue, rememberSecret } from '../../security/redact.ts';
import { ChannelFatalError, PermanentSendError, TransientSendError, UnknownSendError, type Channel, type InboundMessage, type OutboundAction, type OutboundMessage, type SentMessage } from '../types.ts';

export type DiscordMessage = Omit<InboundMessage, 'requestId'>;
export type ApprovalButtons = { type: 1; components: { type: 2; style: 1 | 2 | 3 | 4; custom_id: string; label: string }[] }[];
export type DiscordInteraction = {
  customId: string; user: { id: string }; isButton(): boolean;
  reply(payload: { content: string; flags: 64 }): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  editReply(payload: { content: string; components: ApprovalButtons }): Promise<unknown>;
};
// A slash command chosen from Discord's menu; `reply` answers privately.
export type DiscordCommand = {
  id: string; userId: string; dm: boolean; channelId?: string; name: string; argument?: string;
  reply(content: string): Promise<unknown>;
};
type SlashOption = { name: string; description: string; required: false } & ({ type: 3; choices?: { name: string; value: string }[] }
  | { type: 4; min_value?: number; max_value?: number });
export type SlashCommand = { name: string; description: string; options?: SlashOption[] };
export type DiscordEvents = {
  message: [DiscordMessage, string?]; interaction: [DiscordInteraction]; command: [DiscordCommand]; ready: []; connected: []; disconnect: [number]; error: [unknown];
};
// heya's own slash commands for agent mode (owner decision 2026-10-21). They are
// the bot's whole command list: anything else registered on it is removed.
export const AGENT_SLASH_COMMANDS: SlashCommand[] = [
  { name: 'status', description: '查看 heya 状态：模型、上下文、队列和待处理项' },
  { name: 'new', description: '换新会话（旧会话先写交接摘要）' },
  { name: 'stop', description: '停下 heya 正在跑的一轮；填任务编号则停那个后台任务', options: [{ type: 4, name: 'task', description: '任务编号，留空停 Main chat', required: false, min_value: 1, max_value: 999_999_999 }] },
  { name: 'tasks', description: '列出 heya 派出的后台任务' },
  { name: 'seat', description: '查看或更换 Main chat 的座位', options: [{ type: 3, name: 'name', description: '座位名，留空只查看', required: false }] },
  { name: 'model', description: '查看或更换 heya 的模型', options: [{ type: 3, name: 'name', description: '模型名，留空只查看', required: false }] },
  { name: 'effort', description: '查看或更换思考档位', options: [{ type: 3, name: 'level', description: '留空只查看', required: false,
    choices: EFFORTS.map(value => ({ name: value, value })) }] },
];
export type DiscordTarget = { userId: string } | { channelId: string };
// A local image uploaded with the message.
export type DiscordFile = { attachment: string; name: string };
/** Gateway events, login, sends, edits, typing and reactions cross the SDK boundary. */
export interface DiscordClient {
  readonly userId: string | undefined;
  on<K extends keyof DiscordEvents>(event: K, listener: (...args: DiscordEvents[K]) => void): void;
  login(token: string): Promise<unknown>;
  sendDM(userId: string, content: string, components?: ApprovalButtons, files?: DiscordFile[]): Promise<unknown>;
  sendChannel(channelId: string, content: string, components?: ApprovalButtons, files?: DiscordFile[]): Promise<unknown>;
  react(channelId: string, messageId: string, emoji: string): Promise<unknown>;
  // Replace the bot's global commands and clear its guild commands.
  setCommands?(commands: SlashCommand[]): Promise<unknown>;
  // Optional so that minimal clients (tests) need not implement progress display.
  editMessage?(target: DiscordTarget, messageId: string, content: string, components?: ApprovalButtons): Promise<unknown>;
  typing?(target: DiscordTarget): Promise<unknown>;
  destroy(): void | Promise<void>;
}

export const discordOptions = {
  intents: [GatewayIntentBits.DirectMessages], partials: [Partials.Channel],
  rest: { retries: 0, timeout: 5_000, rejectOnRateLimit: () => true },
};
export function optionsForChannels(allowedChannelIds: readonly string[] = []) {
  return { ...discordOptions, intents: allowedChannelIds.length
    ? [...discordOptions.intents, GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
    : discordOptions.intents };
}
export function createDiscordClient(allowedChannelIds: readonly string[] = []): DiscordClient {
  const client = new Client(optionsForChannels(allowedChannelIds));
  const sendable = async (target: DiscordTarget) => {
    const channel = 'userId' in target ? await (await client.users.fetch(target.userId)).createDM() : await client.channels.fetch(target.channelId);
    if (!channel?.isSendable() || !channel.isTextBased()) throw Object.assign(new Error('Unsupported channel'), { status: 400 });
    return channel;
  };
  return {
    get userId() { return client.user?.id; },
    on(event, listener) {
      // Each bridge supplies exactly the tuple declared by DiscordEvents.
      const emit = listener as (...args: never[]) => void;
      if (event === 'message') client.on(Events.MessageCreate, m => emit({
        id: m.id, authorId: m.author.id, dm: m.guildId === null && m.channel.type === ChannelType.DM, content: m.content,
        channelId: m.channel.type === ChannelType.GuildText ? m.channelId : undefined,
        ...(m.type === MessageType.Reply && m.reference?.messageId ? { replyToId: m.reference.messageId } : {}),
        bot: m.author.bot, webhook: m.webhookId !== null,
        system: m.system || (m.type !== MessageType.Default && m.type !== MessageType.Reply),
      } as never, m.channelId as never));
      else if (event === 'interaction') client.on(Events.InteractionCreate, i => { if (i.isButton()) emit(i as never); });
      else if (event === 'command') client.on(Events.InteractionCreate, i => {
        if (!i.isChatInputCommand()) return;
        const option = i.options.data[0]?.value;
        emit({ id: i.id, userId: i.user.id, dm: i.guildId === null, name: i.commandName,
          ...(i.channel?.type === ChannelType.GuildText ? { channelId: i.channelId } : {}),
          ...(typeof option === 'string' && option ? { argument: option } : typeof option === 'number' ? { argument: String(option) } : {}),
          reply: (content: string) => i.reply({ content, flags: 64 }) } as never);
      });
      else if (event === 'ready') client.on(Events.ClientReady, () => emit());
      else if (event === 'connected') {
        client.on(Events.ShardReady, () => emit());
        client.on(Events.ShardResume, () => emit());
      }
      else if (event === 'disconnect') client.on(Events.ShardDisconnect, e => emit(e.code as never));
      else {
        client.on(Events.Error, e => emit(e as never));
        client.on(Events.ShardError, e => emit(e as never));
        client.on(Events.Invalidated, () => emit(new Error('Discord session invalidated') as never));
      }
    },
    login: token => client.login(token),
    async sendDM(userId, content, components, files) {
      const user = await client.users.fetch(userId);
      const dm = await user.createDM();
      // Disable mentions even when the model copies external text.
      return dm.send({ ...(content ? { content } : {}), components, ...(files?.length ? { files } : {}), allowedMentions: { parse: [] } });
    },
    async sendChannel(channelId, content, components, files) {
      const channel = await client.channels.fetch(channelId);
      if (channel?.type !== ChannelType.GuildText) throw Object.assign(new Error('Unsupported channel'), { status: 400 });
      return channel.send({ ...(content ? { content } : {}), components, ...(files?.length ? { files } : {}), allowedMentions: { parse: [], repliedUser: false } });
    },
    async setCommands(commands) {
      if (!client.application) throw new Error('Discord application unavailable');
      await client.application.commands.set(commands);
      for (const guild of client.guilds.cache.values()) await guild.commands.set([]);
    },
    async react(channelId, messageId, emoji) {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isTextBased()) throw new Error('Unsupported channel');
      return channel.messages.react(messageId, emoji);
    },
    async editMessage(target, messageId, content, components) {
      const channel = await sendable(target);
      return channel.messages.edit(messageId, { content, components: components ?? [], allowedMentions: { parse: [], repliedUser: false } });
    },
    async typing(target) { return (await sendable(target)).sendTyping(); },
    destroy: () => client.destroy(),
  };
}

const ACTION_PREFIX = 'heya:act:';
const STYLES = { primary: 1, secondary: 2, success: 3, danger: 4 } as const;
// Up to five rows of five buttons; custom IDs stay under Discord's 100 characters.
export function buttons(actions: readonly OutboundAction[] | null | undefined): ApprovalButtons | undefined {
  if (!actions?.length) return;
  const rows: ApprovalButtons = [];
  for (const action of actions.slice(0, 25)) {
    if (!rows.length || rows.at(-1)!.components.length === 5) rows.push({ type: 1, components: [] });
    rows.at(-1)!.components.push({ type: 2, style: STYLES[action.style], custom_id: `${ACTION_PREFIX}${action.id}`.slice(0, 100), label: redact(action.label).slice(0, 80) });
  }
  return rows;
}

const fields = (error: unknown): Record<string, unknown> => error !== null && typeof error === 'object' ? error as Record<string, unknown> : {};
function authenticationError(error: unknown): boolean {
  const e = fields(error);
  return e.code === 'TokenInvalid' || e.code === 4004 || e.status === 401;
}
const authHint = 'Discord authentication failed: please check token';

export function classifyDiscordSendError(error: unknown): Error {
  const e = fields(error), raw = fields(e.rawError);
  if (error instanceof RateLimitError || e.status === 429) {
    // Discord JSON retry_after is seconds; discord.js RateLimitError.retryAfter is milliseconds.
    const ms = error instanceof RateLimitError ? error.retryAfter : Number(e.retry_after ?? raw.retry_after ?? 0) * 1000;
    return new TransientSendError('Discord rate limited', typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, Math.ceil(ms)) : 0);
  }
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) return new PermanentSendError('Discord request rejected');
  // A 5xx or transport error may have happened after Discord accepted the POST.
  return new UnknownSendError('Discord delivery uncertain; automatic retry disabled');
}

export const INBOUND_QUEUE_LIMIT = 100;
export const REJECTION_LOG_LIMIT = 10;
export const DISCORD_RECONNECT_DEADLINE_MS = 300_000;

export class DiscordChannel implements Channel {
  private now: () => number;
  client: DiscordClient; config: DiscordConfig; log: (line: string) => void;
  queue: InboundMessage[] = []; stopped = false; fatal: Error | undefined;
  private closing: Promise<void> | undefined;
  private readonly actionChains = new Map<string, Promise<void>>();
  private rejectionWindow = 0;
  private rejectionLines = 0;
  rejectedMessages = 0;
  private overflowLogAt = -Infinity;
  private connected: boolean | undefined;
  private disconnectedAt: number | undefined;
  private connectionLogAt = -Infinity;
  private connectionErrorsSuppressed = 0;
  private reactionLogAt = -Infinity;
  private reactionErrorsSuppressed = 0;
  private readonly commands: SlashCommand[] | undefined;
  private commandsSet = false;
  // commands: the bot's whole slash-command list, set once connected; undefined leaves it alone.
  constructor(config: DiscordConfig, client: DiscordClient = createDiscordClient(config.allowedChannelIds), log: (line: string) => void = console.log, store?: Store, now: () => number = () => Date.now(),
    commands?: SlashCommand[]) {
    this.commands = commands;
    this.now = now;
    this.config = config; this.client = client; this.log = line => log(redact(`${new Date(this.now()).toISOString()} ${line}`));
    const connectionChanged = (connected: boolean) => {
      const now = this.now();
      if (connected) this.disconnectedAt = undefined;
      else if (this.connected || this.disconnectedAt === undefined) this.disconnectedAt = now;
      if (this.connected === connected) return;
      this.connected = connected;
      try { store?.metadata('discord', { connected, since: new Date(now).toISOString() }); }
      catch { this.log('Discord connection metadata write failed'); }
    };
    client.on('interaction', interaction => {
      void this.handleInteraction(interaction, store).catch(() => this.log('Discord approval interaction failed'));
    });
    client.on('command', command => {
      void this.handleCommand(command).catch(() => this.log('Discord command interaction failed'));
    });
    client.on('message', (message, rawChannelId) => {
      if (this.stopped) return;
      if (!allowMessage(message, config.ownerUserId, () => {}, config.allowedChannelIds) || message.authorId === client.userId) {
        this.rejectedMessages++;
        const now = this.now();
        if (now - this.rejectionWindow >= 60_000) { this.rejectionWindow = now; this.rejectionLines = 0; }
        if (this.rejectionLines++ < REJECTION_LOG_LIMIT) this.log('Discord inbound rejected');
        return;
      }
      if (this.queue.length >= INBOUND_QUEUE_LIMIT) {
        this.queue.shift();
        const now = this.now();
        if (now - this.overflowLogAt >= 60_000) {
          this.overflowLogAt = now;
          this.log('Discord inbound queue full; oldest message dropped');
        }
      }
      this.queue.push(redactValue({ ...message, requestId: `discord:${message.id}` }));
      const channelId = rawChannelId ?? message.channelId;
      if (channelId) void this.reactToMessage(channelId, message.id);
    });
    client.on('ready', () => {
      connectionChanged(true); this.log('Discord ready');
      if (this.commands && !this.commandsSet && client.setCommands) {
        this.commandsSet = true;
        void client.setCommands(this.commands).then(() => this.log(`Discord commands set: ${this.commands!.length}`),
          () => { this.commandsSet = false; this.log('Discord commands update failed'); });
      }
    });
    client.on('connected', () => connectionChanged(true));
    client.on('disconnect', code => {
      connectionChanged(false);
      this.log('Discord disconnect');
      if (code === 4004) this.failAuthentication();
    });
    client.on('error', error => {
      connectionChanged(false);
      if (authenticationError(error)) this.failAuthentication();
      else {
        const now = this.now();
        if (now - this.connectionLogAt < 60_000) { this.connectionErrorsSuppressed++; return; }
        const e = fields(error);
        const category = typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : e.name;
        const safeCategory = typeof category === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(category) ? category : 'unknown';
        const suppressed = this.connectionErrorsSuppressed ? ` (+${this.connectionErrorsSuppressed} suppressed)` : '';
        this.connectionLogAt = now;
        this.connectionErrorsSuppressed = 0;
        this.log(`Discord connection error (${safeCategory})${suppressed}`);
      }
    });
  }
  private async reactToMessage(channelId: string, messageId: string) {
    try { await this.client.react(channelId, messageId, '👀'); }
    catch {
      const now = this.now();
      if (now - this.reactionLogAt < 60_000) { this.reactionErrorsSuppressed++; return; }
      const suppressed = this.reactionErrorsSuppressed ? ` (+${this.reactionErrorsSuppressed} suppressed)` : '';
      this.reactionLogAt = now;
      this.reactionErrorsSuppressed = 0;
      this.log(`Discord reaction failed${suppressed}`);
    }
  }
  // A menu-chosen command becomes the same text the owner could have typed.
  async handleCommand(command: DiscordCommand) {
    if (this.stopped) return;
    const message: DiscordMessage = { id: command.id, authorId: command.userId, dm: command.dm,
      content: `/${command.name}${command.argument ? ` ${command.argument}` : ''}`, ...(command.channelId ? { channelId: command.channelId } : {}) };
    if (command.userId !== this.config.ownerUserId || !allowMessage(message, this.config.ownerUserId, () => {}, this.config.allowedChannelIds)) {
      await command.reply('无权操作');
      return;
    }
    // Discord wants an answer within 3 seconds; the result follows as a normal message.
    await command.reply(`收到 ${message.content}`);
    if (this.queue.length >= INBOUND_QUEUE_LIMIT) this.queue.shift();
    this.queue.push(redactValue({ ...message, requestId: `discord:${message.id}` }));
  }
  async handleInteraction(interaction: DiscordInteraction, store?: Store) {
    const customId = discordInteractionId(interaction.customId);
    if (this.stopped || !interaction.isButton() || !customId.startsWith('heya:')) return;
    if (interaction.user.id !== this.config.ownerUserId) {
      await interaction.reply({ content: '无权操作', flags: 64 });
      return;
    }
    await interaction.deferUpdate();
    if (customId.startsWith(ACTION_PREFIX)) {
      // Presses on one message apply and edit in order, so a slow earlier
      // edit can never restore an older state over a newer one.
      const key = customId.replace(/:[^:]*$/, '');
      const previous = this.actionChains.get(key) ?? Promise.resolve();
      const next = previous.then(async () => {
        if (this.stopped) return;
        const edited = store?.questionAction(customId.slice(ACTION_PREFIX.length), interaction.user.id, this.config.ownerUserId);
        await interaction.editReply(edited ? { content: redact(edited.content).slice(0, 2000), components: buttons(edited.actions) ?? [] }
          : { content: '已过期或已处理', components: [] });
      });
      const settled = next.catch(() => {});
      this.actionChains.set(key, settled);
      void settled.then(() => { if (this.actionChains.get(key) === settled) this.actionChains.delete(key); });
      return next;
    }
    const match = /^heya:(approve|reject):([a-f0-9]{32})$/.exec(customId);
    if (this.stopped) return;
    // Keep what was asked so the decision can be read back later; read it
    // first, since shutdown may close the store right after the decision.
    const original = match ? store?.approvalMessage(match[2]) : undefined;
    const changed = match && store?.decideApproval(match[2], match[1], interaction.user.id, this.config.ownerUserId);
    // Which button Discord says was pressed, so a disputed decision can be checked later.
    if (match) this.log(`Discord approval button ${match[1]} ${match[2].slice(0, 8)}: ${changed ? 'decided' : 'not pending'}`);
    // A decision shows at once what the outbox edit of this message writes again.
    // A late or repeated press shows what was decided, as that edit does (it may
    // be this very press that found the approval expired); only a message from
    // before decisions were kept gets the plain line. The read is guarded, as
    // shutdown may close the store right after a decision.
    let settled: string | undefined;
    if (match && !changed) try { settled = store?.decidedContent(`approval:${match[2]}`); } catch { /* Closed meanwhile. */ }
    const result = changed ? approvalResult(match![1] === 'approve' ? 'approved' : 'rejected') : '已过期或已处理';
    await interaction.editReply({ content: settled !== undefined ? redact(settled).slice(0, 2000)
      : original ? decidedMessage(original, result) : result.replace(/^\S+ /, ''), components: [] });
  }

  failAuthentication() { this.fatal = new ChannelFatalError(authHint); this.log(authHint); }
  async start(token: string) {
    rememberSecret(token);
    try { await this.client.login(token); }
    catch (error) {
      if (authenticationError(error)) { this.failAuthentication(); throw this.fatal; }
      throw new Error('Discord connection failed');
    }
    if (this.fatal) throw this.fatal;
  }
  async receive(accept: (message: InboundMessage, offset: number) => Promise<void>) {
    if (this.fatal) throw this.fatal;
    if (this.disconnectedAt !== undefined && this.now() - this.disconnectedAt >= DISCORD_RECONNECT_DEADLINE_MS) {
      this.fatal = new ChannelFatalError('Discord connection lost; restarting');
      this.log(this.fatal.message);
      throw this.fatal;
    }
    // Drain a snapshot so a busy gateway cannot starve outbox delivery.
    const count = this.queue.length;
    for (let i = 0; i < count && !this.stopped; i++) {
      const message = this.queue.shift();
      if (!message) break;
      await accept(message, 0);

    }
  }
  private target(to: string): DiscordTarget {
    const channelId = to.startsWith('channel:') ? to.slice(8) : undefined;
    if (to === this.config.ownerUserId) return { userId: to };
    if (!channelId || !this.config.allowedChannelIds?.includes(channelId)) throw new PermanentSendError('Discord destination is not allowed');
    return { channelId };
  }
  async send(message: OutboundMessage): Promise<SentMessage | undefined> {
    const target = this.target(message.to);
    const channelId = 'channelId' in target ? target.channelId : undefined;
    const isDM = channelId === undefined;
    // The owner's private home channel takes approvals too (owner decision 2026-10-21).
    if (!isDM && message.approvalId && channelId !== this.config.homeChannelId) throw new PermanentSendError('Approvals require owner DM or home channel');
    // Images only reach the owner: the DM or the private home channel.
    if (!isDM && message.files?.length && channelId !== this.config.homeChannelId) throw new PermanentSendError('Images require owner DM or home channel');
    const files: DiscordFile[] | undefined = message.files?.length ? message.files.map(file => ({ attachment: file.path, name: file.name })) : undefined;
    if (files?.some(file => !existsSync(file.attachment))) throw new PermanentSendError('Image file missing');
    if (this.stopped || this.fatal) throw new TransientSendError('Discord unavailable');
    const components: ApprovalButtons | undefined = message.approvalId ? [{ type: 1, components: [
      { type: 2, style: 3, custom_id: `heya:approve:${message.approvalId}`, label: '批准' },
      { type: 2, style: 4, custom_id: `heya:reject:${message.approvalId}`, label: '拒绝' },
    ] }] : buttons(message.actions);
    let sent: unknown;
    try {
      if (isDM) sent = await this.client.sendDM(this.config.ownerUserId, redact(message.content), components, files);
      else sent = await this.client.sendChannel(channelId!, redact(message.content), components, files);
    }
    catch (error) {
      if (authenticationError(error)) this.failAuthentication();
      throw classifyDiscordSendError(error);
    }
    const id = sent !== null && typeof sent === 'object' ? (sent as { id?: unknown }).id : undefined;
    return typeof id === 'string' ? { messageId: id } : undefined;
  }
  // Best effort, used for progress display only: errors are classified like sends.
  async edit(to: string, messageId: string, content: string): Promise<void> {
    const target = this.target(to);
    if (this.stopped || this.fatal || !this.client.editMessage) throw new TransientSendError('Discord unavailable');
    try { await this.client.editMessage(target, messageId, redact(content).slice(0, 2000)); }
    catch (error) { throw classifyDiscordSendError(error); }
  }
  async typing(to: string): Promise<void> {
    const target = this.target(to);
    if (this.stopped || this.fatal || !this.client.typing) return;
    try { await this.client.typing(target); }
    catch (error) { throw classifyDiscordSendError(error); }
  }
  stop() { this.stopped = true; this.queue = []; }
  close(): Promise<void> {
    this.stop();
    this.closing ??= (async () => {
      try { await this.client.destroy(); }
      catch { this.log('Discord close failed'); }
    })();
    return this.closing;
  }
}
