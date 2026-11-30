import type { AgentProgressDeps } from '../agent/progress.ts';
import type { Channel } from '../channels/types.ts';
import { channelOf, type ChannelKind } from '../channels/outlet.ts';

// Progress display goes straight to the channel of the turn's outlet; an outlet
// without a channel shows nothing. Edits and typing exist when a channel has them.
export function progressDisplay(channels: ReadonlyMap<ChannelKind, Channel>): Pick<AgentProgressDeps, 'send' | 'edit' | 'typing'> {
  const of = (to: string) => channels.get(channelOf(to));
  const all = [...channels.values()];
  return {
    // Status messages are ephemeral display, sent directly rather than through the outbox.
    send: async (to, content) => (await of(to)?.send({ to, content, replyTo: 'agent-progress', chunk: 0, chunks: 1 }))?.messageId,
    ...(all.some(channel => channel.edit) ? { edit: async (to: string, id: string, content: string) => { await of(to)?.edit?.(to, id, content); } } : {}),
    ...(all.some(channel => channel.typing) ? { typing: async (to: string) => { await of(to)?.typing?.(to); } } : {}),
  };
}
