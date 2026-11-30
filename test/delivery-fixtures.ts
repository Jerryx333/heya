import type { Store } from '../src/store/index.ts';

// A UserPromptSubmit as the TUI makes it: the text heya typed, marker
// included. Tests that hand the hook the batch's words build the submission with
// this, so it names the batch as the real one does.
export const submitted = (store: Store, logical: string, prompt: string): string => {
  if (prompt.includes('[heya-delivery:')) return prompt;
  const batchId = store.inFlightAgentRequests(logical)[0]?.batchId;
  const markers = batchId ? store.agentDeliveryMarkers(batchId) : [];
  return markers.length ? `${prompt}\n${markers.at(-1)}` : prompt;
};

// The text without the marker and its note, for assertions about what the owner/task saw.
const MARKED = /\n(?:（下一行是传输记号，不用回应，也不要复述）\n)?\[heya-delivery:v1:[0-9a-f]{32}\]$/;
export const withoutMarker = (text: string): string => text.replace(MARKED, '');
