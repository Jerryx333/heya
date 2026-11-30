// The inbox's synced envelopes (handoff.ts): switches (pause-sync.ts) and settings (settings-sync.ts), each by
// version rather than by the seen ids; the rest go on as tasks. The ids taken are answered in `pauses`, which an
// older heya does not send: a setting it acked unread is owed again (settingsAcked marks only named ones).
import type { Store } from '../store/index.ts';
import type { Envelope } from './outbox.ts';
import { takePauses } from './pause-sync.ts';
import { takeSettings } from './settings-sync.ts';

export function takeSynced(store: Store, from: string, envelopes: readonly Envelope[]): { stored: string[]; rest: Envelope[] } {
  const switches = takePauses(store, from, envelopes), settings = takeSettings(store, from, switches.rest);
  return { stored: [...switches.stored, ...settings.stored], rest: settings.rest };
}
