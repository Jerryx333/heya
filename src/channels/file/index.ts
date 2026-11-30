import { randomBytes } from 'node:crypto';
import { appendFile, open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { redactValue } from '../../security/redact.ts';
import type { FileConfig } from '../../config/index.ts';
import type { Store } from '../../store/index.ts';
import { TransientSendError, UnknownSendError, type Channel, type InboundMessage, type OutboundMessage } from '../types.ts';
export class FileChannel implements Channel {
  config: FileConfig; store: Store; stopped = false; attempts = 0; sends = 0;
  constructor(config: FileConfig, store: Store) { this.config = config; this.store = store; }
  async receive(accept: (message: InboundMessage, offset: number) => Promise<void>) {
    if (this.stopped) return;
    let file;
    try { file = await open(this.config.inbox, 'r'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    try {
      const offset = this.store.offset(this.config.inbox), size = (await file.stat()).size;
      if (size < offset) throw new Error('Inbox was truncated below durable offset');
      const buffer = Buffer.alloc(size - offset);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      let start = 0;
      for (let end = 0; end < bytesRead && !this.stopped; end++) {
        if (buffer[end] !== 10) continue;
        let msg: unknown;
        try { msg = JSON.parse(buffer.subarray(start, end).toString('utf8')); }
        catch { throw new Error('Invalid file inbox JSON line'); }
        if (msg !== null && typeof msg === 'object' && 'type' in msg && msg.type === 'approval') {
          const a = msg as Record<string, unknown>;
          if (!this.store.decideApproval(a.approvalId, a.decision, a.authorId, this.config.ownerUserId)) console.error('Approval decision ignored: unauthorized or invalid request');
          this.store.setOffset(this.config.inbox, offset + end + 1);
          start = end + 1;
          continue;
        }
        if (msg !== null && typeof msg === 'object' && 'type' in msg && msg.type === 'action') {
          const a = msg as Record<string, unknown>;
          if (!this.store.questionAction(a.actionId, a.authorId, this.config.ownerUserId)) console.error('Action ignored: unauthorized or invalid request');
          this.store.setOffset(this.config.inbox, offset + end + 1);
          start = end + 1;
          continue;
        }
        const m = msg as Partial<InboundMessage> | null;
        if (!m || typeof m.id !== 'string' || typeof m.authorId !== 'string' || typeof m.dm !== 'boolean' || typeof m.content !== 'string'
          || (m.channelId !== undefined && typeof m.channelId !== 'string') || (m.replyToId !== undefined && typeof m.replyToId !== 'string')) throw new Error('Invalid file inbox message fields');
        await accept({ id: m.id, authorId: m.authorId, dm: m.dm, content: m.content, requestId: `discord:${m.id}`,
          ...(m.channelId === undefined ? {} : { channelId: m.channelId }), ...(m.replyToId === undefined ? {} : { replyToId: m.replyToId }) }, offset + end + 1);
        start = end + 1;
      }
    } finally { await file.close(); }
  }
  async send(message: OutboundMessage) {
    if (this.config.sendDelayMs) await delay(this.config.sendDelayMs);
    if (this.attempts++ < this.config.failSends) throw new TransientSendError('File transport transient send failure');
    // A random ID, written with the message, stands in for a platform message ID.
    // Attachments are written by name only.
    const messageId = `file-${randomBytes(8).toString('hex')}`;
    try { await appendFile(this.config.outbox, JSON.stringify(redactValue({ ...message, ...(message.files?.length ? { files: message.files.map(file => file.name) } : {}), messageId })) + '\n'); }
    catch { throw new UnknownSendError('File transport append uncertain'); }
    if (++this.sends === this.config.crashAfterSends) process.kill(process.pid, 'SIGKILL');
    return { messageId };
  }
  stop() { this.stopped = true; }
}
