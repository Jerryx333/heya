// Where a message comes from and where a reply goes. Stored values never
// change: the owner's Discord user ID is the owner DM, `channel:<id>` is a
// Discord channel. `app` is the heya App (its channel arrives in phase 1).
export const APP_OUTLET = 'app';
export type ChannelKind = 'discord' | 'app';
export type OutletContext = { ownerUserId: string; homeChannelId?: string };
// The parts of an inbound message that decide its outlet; `via: 'app'` is set
// only by the App channel, for requests it has verified.
export type OutletSource = { dm: boolean; channelId?: string; via?: 'app' };

export function outletOf(message: OutletSource, context: OutletContext): string {
  if (message.via === 'app') return APP_OUTLET;
  return message.dm ? context.ownerUserId : `channel:${message.channelId}`;
}

// Where heya speaks on its own (scheduled jobs, the main session's default):
// the home channel when configured, otherwise the owner DM.
export function defaultOutlet(context: OutletContext): string {
  return context.homeChannelId ? `channel:${context.homeChannelId}` : context.ownerUserId;
}

// Only the owner reads it: the owner DM, the home channel or the heya App.
export function isOwnerPrivate(outlet: string, context: OutletContext): boolean {
  return outlet === APP_OUTLET || (!!context.ownerUserId && outlet === context.ownerUserId)
    || (!!context.homeChannelId && outlet === `channel:${context.homeChannelId}`);
}

// The channel that delivers to this outlet.
export function channelOf(outlet: string): ChannelKind {
  return outlet === APP_OUTLET ? 'app' : 'discord';
}

// The longest text one outbox row may carry: Discord allows 2000 characters,
// the App takes a message whole.
export function chunkLimit(outlet: string): number {
  return channelOf(outlet) === 'app' ? Infinity : 2000;
}
