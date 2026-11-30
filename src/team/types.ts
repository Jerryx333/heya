import type { TaskAllow } from '../agent/tasks.ts';
import type { QuotaWindow } from '../channels/app/quota.ts';

export const LANES = ['write', 'review', 'draft'] as const;
export type Lane = typeof LANES[number];
// private-to-trusted is kept for stored policies and older clients, but no longer filters.
export type GuardId = 'cross-vendor-review' | 'private-to-trusted';
export type Cost = 'free' | 'subscription' | 'credits' | 'metered';
export type Rule = { id: number; revision: number; kind: string; lane: Lane; seats: string[];
  origin: 'migrated' | 'task' | 'typed' | 'recommended'; uses: number; lastUsedAt: number | null; updatedAt: number };
export type Policy = { guards: Record<GuardId, boolean>; rules: Rule[];
  fallback: Record<Lane, string[]>; fallbackOwned: Record<Lane, boolean> };
export type Source = { id: string; label: string; kind: 'account' | 'tool'; vendor: string; trusted: boolean;
  hostedFree?: boolean; noPrivate?: boolean;
  paused?: boolean; quotaAt?: number; quota?: QuotaWindow[];
  // How the account is paid for ( 设置 → AI): a Claude/ChatGPT sign-in is a subscription, an
  // API key is metered. Absent for tools and where the account kind does not say.
  billing?: 'subscription' | 'metered';
  // own: seats on this Mac's own sign-in are listed here, so the tool's quota is this source's.
  own?: true };
// null means 未核实. The original skeleton's Cost omitted the unknown case required by acceptance.
export type ModelSeat = { seat: string; source: string; maker: string | null; label: string; cost: Cost | null;
  local?: boolean;
  canWrite: boolean; readOnly?: boolean; dispatchable?: boolean;
  dispatchNames?: Partial<Record<Lane, string>>; compatibilityOnly?: boolean;
  state: 'idle' | 'working' | 'error' | 'paused'; paused: boolean };
export type Roster = { sources: Source[]; models: ModelSeat[] };
export type PickWhy = { kind: string | null; by: 'rule' | 'auto' | 'named' | 'off'; rule?: number;
  lanes: Record<Lane, { seat: string | null; reason: string; byDefault?: true; byRule?: true }> };
export type Pick = { allow: TaskAllow; why: PickWhy };
