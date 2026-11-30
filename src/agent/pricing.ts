import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Tokens } from './usage.ts';

// What a task's tokens would cost at the providers' list prices (). heya runs on
// subscriptions, so this is not money paid: it answers "what would this need have cost on the API".
// USD per million tokens, standard tier, read 2026-11-09:
// - Claude: the claude-api skill's model table (Opus 5.5 $4 / $20, cache read $0.20). Claude Code writes the
//   1-hour cache, billed at twice the input price.
// - OpenAI: developers.openai.com/api/docs/pricing, the ≤272K-input rows. OpenAI bills no cache write;
//   if a ledger ever has one it is priced as input.
// A model not here is not priced (cost null), never guessed; free seats (WorkBuddy, Qoder, OpenCode…) record
// no tokens anyway.
export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };

const claude = (input: number, output: number, cacheRead = input / 10): Price => ({ input, output, cacheRead, cacheWrite: input * 2 });
const openai = (input: number, output: number, cacheRead: number): Price => ({ input, output, cacheRead, cacheWrite: input });

export const PRICES: Readonly<Record<string, Price>> = {
  'claude-fable-5-1': claude(10, 50, 0.25),
  'claude-fable-5': claude(10, 50),
  'claude-opus-5-5': claude(4, 20, 0.2),
  'claude-opus-5': claude(5, 25),
  'claude-opus-4-8': claude(5, 25),
  'claude-opus-4-7': claude(5, 25),
  'claude-opus-4-6': claude(5, 25),
  'claude-sonnet-5-5': claude(2, 10, 0.2),
  'claude-sonnet-5': claude(2, 10),
  'claude-sonnet-4-6': claude(3, 15),
  'claude-haiku-5-5': claude(0.1, 0.5, 0.01),
  'claude-haiku-4-5': claude(1, 5),
  'gpt-6-astra': openai(10, 50, 1),
  'gpt-6.1-sol': openai(2, 10, 0.1),
  'gpt-6-sol': openai(2, 10, 0.2),
  'gpt-6.1-terra': openai(1, 5, 0.05),
  'gpt-6-luna': openai(0.1, 0.5, 0.01),
};

// "claude-opus-5-5[1m]", "Claude-Opus-5-5-20260401", "openai/gpt-6.1-sol" → the table's key; undefined when not there.
export function priceOf(model: string | null | undefined): Price | undefined {
  if (!model) return undefined;
  let id = model.trim().toLowerCase().replace(/\[[^\]]*\]$/, '');
  id = id.slice(id.lastIndexOf('/') + 1);
  return PRICES[id] ?? PRICES[id.replace(/-\d{8}$/, '')];
}

// USD, rounded to a hundredth of a cent.
export function costOf(tokens: Tokens, price: Price): number {
  const usd = (tokens.input * price.input + tokens.output * price.output + tokens.cacheRead * price.cacheRead
    + tokens.cacheWrite * price.cacheWrite) / 1e6;
  return Math.round(usd * 1e4) / 1e4;
}

// A seat's configured model from aiw's seats.json beside its state dir (`<aiw>/state` → `<aiw>/seats.json`, then
// seats.local.json over it): what a run ledgered as `default` ran on (aiw writes `default` for runs forwarded to the
// other Mac, which reads the same synced seats.json). Re-read when either file changes.
let seatCache: { key: string; models: Map<string, string> } | undefined;
export function seatModels(aiwState: string | undefined): Map<string, string> {
  if (!aiwState) return new Map();
  const files = ['seats.json', 'seats.local.json'].map(name => join(aiwState, '..', name));
  const key = files.map(file => { try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
  if (seatCache?.key === key) return seatCache.models;
  const models = new Map<string, string>();
  for (const file of files) {
    try {
      const seats = (JSON.parse(readFileSync(file, 'utf8')) as { seats?: Record<string, { model?: unknown }> }).seats ?? {};
      for (const [seat, config] of Object.entries(seats)) if (typeof config?.model === 'string') models.set(seat, config.model);
    } catch { /* No file or not JSON: nothing from it. */ }
  }
  seatCache = { key, models };
  return models;
}

// For tests.
export function resetSeatModels(): void { seatCache = undefined; }
