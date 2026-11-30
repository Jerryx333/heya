import { receive, type Envelope } from '../../src/computers/outbox.ts';
import type { Store } from '../../src/store/index.ts';

// Frozen independently of the production registry.
const baseline = ['start', 'message', 'action', 'answer', 'abandon', 'started', 'refused', 'selection-refused',
  'message-refused', 'report', 'state', 'ask', 'ask-ended', 'owner-write'];
const later = ['start-exact', 'selection', 'delivery-corrected', 'question', 'question-answer', 'question-dropped',
  'question-ended', 'undo', 'pause', 'setting'];

export function legacyPeer(version: 'main' | 'before-984', store: Store) {
  const known = new Set(version === 'main' ? [...baseline, ...later] : baseline);
  const status = { protocol: 1, ...(version === 'main' ? {
    features: ['exact-model-v1', 'pause-sync-v1', 'settings-sync-v1', 'provider-sync-v1'],
  } : {}) };
  const handled: Envelope[] = [];
  return { status, handled, known, inbox(from: string, envelopes: Envelope[], now: number, apply = (e: Envelope) => { handled.push(e); }) {
    return receive(store.db, fn => store.transaction(fn), from, envelopes, now, e => { if (known.has(e.kind)) apply(e); });
  } };
}
