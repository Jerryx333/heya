import { UnknownSendError, PermanentSendError, TransientSendError, type Channel, type SentMessage } from '../channels/types.ts';
import { channelOf, type ChannelKind } from '../channels/outlet.ts';
import type { OutboxEdit, Store } from '../store/index.ts';
/** attempts is the number of started sends; jitter adds up to ten percent. */
export function retryDelay(retryBaseMs: number, attempts: number, random = Math.random): number {
  return Math.ceil(retryBaseMs * 2 ** (attempts - 1) * (1 + random() * 0.1));
}
// An edit that did not go through. Editing a message twice shows the same, so
// an uncertain edit is tried again like a transient one, with the outbox's
// backoff and its 8 starts; only a rejected one fails at once.
function editFailed(store: Store, id: number, error: unknown, attempts: number, retryBaseMs: number, now: number | undefined, random: () => number): void {
  const permanent = error instanceof PermanentSendError;
  const status = permanent || attempts >= 8 ? 'failed' : 'pending';
  const lastError = permanent ? 'Outbox edit permanently failed' : status === 'failed' ? 'Outbox edit failed after 8 attempts' : 'Outbox edit failed; retrying';
  const backoff = Math.max(retryDelay(retryBaseMs, attempts, random), error instanceof TransientSendError ? error.retryAfterMs : 0);
  store.finishEdit(id, status, attempts, status === 'pending' ? (now ?? Date.now()) + backoff : 0, lastError);
  store.metadata('lastError', lastError);
}
// An edit changes the message of the outbox row it names (a decided approval
// or question) and sends nothing new. Sent with a platform ID: the channel
// edits that message. Still pending: the row itself takes the new text and
// loses its buttons. Being sent: next pass. Failed, unknown, dropped, gone, or
// sent with no ID to edit: there is no message to change, and the edit is dropped.
async function deliverEdit(store: Store, channel: Channel, edit: OutboxEdit, retryBaseMs: number, now: number | undefined, random: () => number): Promise<void> {
  const target = store.editTarget(edit.targetId);
  if (target?.platformId) {
    if (!channel.edit) { store.dropEdit(edit.id, 'Outbox edit unsupported by this channel'); return; }
    const attempts = edit.attempts + 1;
    if (!store.beginEdit(edit.id)) return;
    try { await channel.edit(edit.to, target.platformId, edit.content); }
    catch (error) { editFailed(store, edit.id, error, attempts, retryBaseMs, now, random); return; }
    // Should this write fail, the edit stays sending and is tried again after a restart.
    try { store.finishEdit(edit.id, 'sent', attempts); } catch { /* Recovered at startup. */ }
  } else if (target?.status === 'pending') store.editPending(edit.id, target.id, edit.content);
  else if (target?.status !== 'sending') store.dropEdit(edit.id, 'Outbox edit has no message to change');
}
/** Sends the due rows whose outlet belongs to `kind` through `channel`, then
 * makes its due edits. Rows of other channels are left untouched; their kinds
 * are returned. */
export async function deliver(store: Store, channel: Channel, retryBaseMs: number, now?: number, random = Math.random, shouldStop = () => false,
  kind: ChannelKind = 'discord'): Promise<Set<ChannelKind>> {
  const others = new Set<ChannelKind>();
  for (const row of store.due(now ?? Date.now())) {
    if (shouldStop()) break;
    const rowKind = channelOf(row.to);
    if (rowKind !== kind) { others.add(rowKind); continue; }
    const attempts = row.attempts + 1;
    if (!store.beginSend(row.id)) continue;
    let sent: void | SentMessage;
    try {
      sent = await channel.send({ to: row.to, content: row.content, replyTo: row.replyTo, chunk: row.chunk, chunks: row.chunks,
        ...(row.approvalId ? { approvalId: row.approvalId } : {}), ...(row.actions?.length ? { actions: row.actions } : {}),
        ...(row.files?.length ? { files: row.files } : {}) });
    } catch (error) {
      const permanent = error instanceof PermanentSendError;
      const status = error instanceof UnknownSendError ? 'unknown' : permanent || attempts >= 8 ? 'failed' : 'pending';
      const lastError = status === 'unknown' ? 'Outbox delivery uncertain; automatic retry disabled'
        : permanent ? 'Outbox delivery permanently failed'
        : status === 'failed' ? 'Outbox delivery failed after 8 attempts' : 'Outbox transient delivery failure';
      const backoff = Math.max(retryDelay(retryBaseMs, attempts, random), error instanceof TransientSendError ? error.retryAfterMs : 0);
      // retry_after starts when the rejection arrives, not before the network request.
      store.finishSend(row.id, status, attempts, status === 'pending' ? (now ?? Date.now()) + backoff : 0, lastError);
      store.metadata('lastError', lastError);
      continue;
    }
    try {
      // Quoted replies find their message (e.g. a question) by this ID.
      if (sent && typeof sent.messageId === 'string' && sent.messageId) store.recordPlatformId(row.id, sent.messageId);
      store.finishSend(row.id, 'sent', attempts);
    } catch {
      // The transport succeeded. Even if this write also fails, leave sending
      // for startup recovery rather than ever returning the row to pending.
      const hint = 'Outbox delivery uncertain after accounting failure; automatic retry disabled';
      try { store.finishSend(row.id, 'unknown', attempts, 0, hint); } catch { /* Keep sending. */ }
      try { store.metadata('lastError', hint); } catch { /* Best effort only. */ }
    }
  }
  // Then the edits whose turn has come. After the sends, so that a message this
  // pass sent is edited rather than rewritten; and outside the outbox's order,
  // so that an edit waiting out a rate limit holds up no reply.
  for (const edit of store.dueEdits(now ?? Date.now())) {
    if (shouldStop()) break;
    if (channelOf(edit.to) === kind) await deliverEdit(store, channel, edit, retryBaseMs, now, random);
  }
  return others;
}
