// What the App's routes accept: JSON bodies, IDs, message and pairing input, history queries.

const HISTORY_LIMIT = { default: 50, max: 100 };
const TEXT_LIMIT = 10_000;
const NAME_LIMIT = 40;
const POSITIVE = /^[1-9][0-9]{0,15}$/;
export const EVENT_ID = /^(?:0|[1-9][0-9]{0,15})$/;
const CLIENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ATTACHMENT_ID = /^[a-f0-9]{32}$/;
export const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export const index = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
// UTF-8 JSON objects only; anything else is `invalid`.
export function jsonObject(body: Buffer): Record<string, unknown> | undefined {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { return undefined; }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export const only = (body: Record<string, unknown>, keys: readonly string[]) => Object.keys(body).every(key => keys.includes(key));
// Lengths count code points; a lone surrogate cannot be stored or sent as UTF-8.
export const codePoints = (text: string) => { let n = 0; for (const _ of text) n++; return n; };
export const wellFormed = (text: string) => !/\p{Cs}/u.test(text);

export type Quote = { target: 'question'; id: string; index: number };
export function quoteInput(value: unknown): value is Quote {
  return record(value) && only(value, ['target', 'id', 'index']) && value.target === 'question'
    && typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) && index(value.index);
}
// As many as a device may hold unused (store/index.ts), so one message can carry them all.
const MAX_ATTACHMENTS = 20;
// Absent is no attachments ([]); an empty list is allowed; anything malformed is undefined.
export function attachmentIds(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS || new Set(value).size !== value.length
    || !value.every(id => typeof id === 'string' && ATTACHMENT_ID.test(id))) return;
  return value as string[];
}
export function messageInput(body: Record<string, unknown> | undefined): { clientId: string; text: string; quote?: Quote; attachments?: string[] } | undefined {
  if (!body || !only(body, ['clientId', 'text', 'quote', 'attachments'])) return;
  const { clientId } = body, text = body.text === undefined ? '' : body.text;
  const attachments = attachmentIds(body.attachments);
  if (!attachments) return;
  if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId) || typeof text !== 'string' || (!text.trim() && !attachments.length)
    || !wellFormed(text) || text.includes('\0') || codePoints(text) > TEXT_LIMIT) return;
  if (body.quote !== undefined && !quoteInput(body.quote)) return;
  return { clientId, text, ...(body.attachments === undefined ? {} : { attachments }), ...(body.quote === undefined ? {} : { quote: body.quote }) };
}

export function pairInput(body: Record<string, unknown> | undefined): { code: string; name: string } | undefined {
  if (!body || !only(body, ['code', 'name', 'publicKey']) || typeof body.code !== 'string' || typeof body.name !== 'string') return;
  const name = body.name.trim();
  const length = codePoints(name);
  return length >= 1 && length <= NAME_LIMIT && wellFormed(name) ? { code: body.code, name } : undefined;
}

// before: a positive event ID, absent for the newest; limit 1–100, 50 by default.
// Anything else, a repeated parameter included, is invalid.
export function historyQuery(query: URLSearchParams): { before: number | undefined; limit: number } | undefined {
  const seen = new Map<string, string>();
  for (const [key, value] of query) {
    if ((key !== 'before' && key !== 'limit') || seen.has(key) || !POSITIVE.test(value)) return;
    seen.set(key, value);
  }
  const before = seen.has('before') ? Number(seen.get('before')) : undefined, limit = seen.has('limit') ? Number(seen.get('limit')) : HISTORY_LIMIT.default;
  if ((before !== undefined && !Number.isSafeInteger(before)) || limit > HISTORY_LIMIT.max) return;
  return { before, limit };
}
