import { redact } from '../security/redact.ts';
import { isOwnerPrivate, outletOf } from './outlet.ts';
import type { InboundMessage } from './types.ts';

type AdmissionStore = {
  hasRequest(requestId: string): boolean;
  recordRequest(requestId: string): void;
  recordDestination(requestId: string, destination: string): void;
  // Optional so that minimal admission stores (tests) need not record conversation
  // events or hold transactions; without transaction() the steps run one by one.
  recordInEvent?(requestId: string, outlet: string, content: string, now?: number, inbound?: { quote?: InboundMessage['quote']; attachments?: string[]; deviceId?: string }): void;
  recordHandled?(requestId: string, handled: Handled | true): void;
  transaction?<T>(fn: () => T): T;
};
// What answering a message did: ran one of heya's commands, decided an
// approval, answered a question, or went to the task whose line it quotes.
// Kept on its in event as `handled`.
export type Handled = 'command' | 'approval' | 'question' | 'task';
// With answer(), a message that is no answer enters the main session in the
// same transaction as the answering it was tried for, so admit() must not await.
type AdmissionAgent = { rootBound(message: InboundMessage): boolean } & (
  | { answer(message: InboundMessage): Handled | boolean; admit(message: InboundMessage): void }
  | { answer?: undefined; admit(message: InboundMessage): void | Promise<void> });
// Rolls back the savepoint of a message that is neither a command nor an answer.
class NotAnswered extends Error {}
type InputCore = { submit(message: InboundMessage): Promise<void> };
type Log = (line: string) => void;

// Whether the owner sent this message: the App channel marks the requests it
// has verified; anything else must come from the owner's Discord account.
export function isOwnerMessage(message: Pick<Partial<InboundMessage>, 'authorId' | 'via'>, ownerUserId: string): boolean {
  return message.via === 'app' || (!!ownerUserId && message.authorId === ownerUserId);
}

// The channel allowlist is for Discord channels; it does not apply to the App.
export function allowMessage(message: Partial<InboundMessage>, ownerUserId: string, log: Log = console.log, allowedChannelIds: readonly string[] = []): boolean {
  const reason = message.bot || message.webhook || message.system ? 'automated'
    : !message.content?.trim() && !message.attachments?.length ? 'empty'
    : message.via !== 'app' && message.dm !== true && !allowedChannelIds.includes(message.channelId ?? '') ? 'not-allowed-channel'
    : !isOwnerMessage(message, ownerUserId) ? 'not-owner' : undefined;
  if (!reason) return true;
  log(redact(JSON.stringify({ event: 'inbound-rejected', id: message.id, authorId: message.authorId, reason })));
  return false;
}

export async function acceptMessage(message: InboundMessage, ownerUserId: string, store: AdmissionStore, core: InputCore, log: Log = console.log, allowedChannelIds: readonly string[] = [], homeChannelId?: string,
  agent?: AdmissionAgent): Promise<void> {
  if (!allowMessage(message, ownerUserId, log, allowedChannelIds) || store.hasRequest(message.requestId)) return;
  const outlets = { ownerUserId, homeChannelId }, outlet = outletOf(message, outlets), ownerPrivate = isOwnerPrivate(outlet, outlets);
  // In agent mode a message is taken in one transaction. Answering is tried in
  // a savepoint: first the owner's words as an in event (owner outlets only),
  // so they come before heya's notice in reply, then what answering writes (a
  // decision, an answer, a notice, session options), what it did (`handled`, on
  // the in event), then the acceptance. A message that is neither a command nor
  // an answer rolls back to the savepoint, in event included, and if it is for
  // the main session enters it in the same transaction (its in event is written
  // as it is queued), where admit() decides whether it interrupts a turn that
  // waits on the owner (docs/design.md「防误操作」). An error anywhere leaves
  // none of it, so a retry under the same request ID takes effect once. Not in
  // the transaction: what answer() queues in memory to run later (/stop, which
  // then calls herdr). An error after answer() returned rolls back the
  // acceptance but leaves that queued, and a retry queues it again.
  if (agent?.answer) {
    const answers = agent.answer.bind(agent), admit = agent.admit.bind(agent);
    const take = () => {
      if (ownerPrivate) store.recordInEvent?.(message.requestId, outlet, message.content, undefined, { quote: message.quote, attachments: message.attachments, deviceId: message.authorId });
      const handled = answers(message);
      if (!handled) throw new NotAnswered();
      if (ownerPrivate) store.recordHandled?.(message.requestId, handled);
      store.recordRequest(message.requestId);
    };
    if (!store.transaction) {
      try { take(); return; } catch (error) { if (!(error instanceof NotAnswered)) throw error; }
    } else if (store.transaction(() => {
      try { store.transaction!(take); return true; } catch (error) { if (!(error instanceof NotAnswered)) throw error; }
      if (!agent.rootBound(message)) return false;
      if (ownerPrivate) store.recordDestination(message.requestId, outlet);
      admit(message);
      store.recordRequest(message.requestId);
      return true;
    })) return;
  }
  if (ownerPrivate) store.recordDestination(message.requestId, outlet);
  if (agent?.rootBound(message)) await agent.admit(message);
  else {
    // pi-durable deduplicates if a crash happens after submit but before heya.db records admission.
    await core.submit(message);
  }
  store.recordRequest(message.requestId);
}
