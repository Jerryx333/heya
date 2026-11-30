// replyToId is the platform ID of the message this one quotes, if any.
// via: 'app' is set only by the App channel: the request has already been
// verified (signature checked) by it.
export type InboundMessage = { id: string; authorId: string; dm: boolean; channelId?: string; bot?: boolean; webhook?: boolean; system?: boolean; content: string; requestId: string; replyToId?: string; via?: 'app'; attachments?: string[]; quote?: { target: 'question'; id: string; index: number } };
// A button. The channel reports a press of `id` back through Store.questionAction.
export type OutboundAction = { id: string; label: string; style: 'primary' | 'secondary' | 'success' | 'danger' };
// An image file under $HEYA_HOME/attachments, uploaded with the message.
export type OutboundFile = { path: string; name: string };
export type OutboundMessage = { to: string; content: string; replyTo: string; chunk: number; chunks: number; approvalId?: string | null; actions?: OutboundAction[] | null; files?: OutboundFile[] | null };
// What a channel reports after a successful send; messageId lets quoted replies find their message.
export type SentMessage = { messageId?: string };
export interface Channel {
  receive(accept: (message: InboundMessage, offset: number) => Promise<void>): Promise<void>;
  send(message: OutboundMessage): Promise<void | SentMessage>;
  stop(): void;
  close?(): Promise<void>;
  // Optional progress display: edit a sent message, show "typing".
  edit?(to: string, messageId: string, content: string): Promise<void>;
  typing?(to: string): Promise<void>;
}
export class TransientSendError extends Error {
  retryAfterMs: number;
  constructor(message?: string, retryAfterMs = 0) { super(message); this.retryAfterMs = retryAfterMs; }
}
export class PermanentSendError extends Error {}
export class UnknownSendError extends Error {}
export class ChannelFatalError extends Error {}
