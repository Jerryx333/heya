// New task's model and computer (; docs/design/model-device.md). Types only.
// The owner picks a model, never an account: each computer binds a Selection to an account of its own.
import type { Effort } from '../config/index.ts';
import type { Capability, ComputerId } from '../computers/types.ts';
import type { Pick } from '../agents/types.ts';

// A model the same on every computer: no account, computer, tool or port in it. `ns` is the maker's namespace
// ('anthropic', 'openai', 'deepseek'); every local model is 'local'. Floating aliases ('opus', '@default') are
// expanded before they get one; one that cannot be ('@default' over several models, a relay's alias) has no
// ModelRef and is not in New task's menu: its account's concrete models are.
// A relay account names only the ns it declares, never 'anthropic' by default.
export type ModelRef = { ns: string; id: string };
// A task's contract. `effort: null`: the model has no tiers, not "the other side's default".
export type Selection = { model: ModelRef; effort: Effort | null };

export type Billing = 'subscription' | 'free' | 'credits' | 'metered';

// What one computer runs a Selection on. Never leaves that computer.
// Order among a Selection's candidates: subscription/free, then credits, then metered.
export type Binding = { selection: Selection; pick: Pick; billing: Billing };

// What a computer tells the others it runs (GET /api/computer/offers, fetched when ComputerStatus.offerRev changes).
// localOnly marks a runtime (native-api) that must execute on its own computer.
// `kind`: the runtime that computer runs it with (claude or codex), so a task it runs is recorded as that and not as
// the origin's own default kind (2026-11-20: Opus tasks on another Mac showed as codex). Older heyas leave it out.
// `contextWindow`: how much the model reads at once, where a source says so (context-window.ts); older heyas leave it out.
export type Offer = { selection: Selection; label: string; maker: string | null; billing: Billing; local: boolean; localOnly?: boolean; kind?: 'claude' | 'codex' | 'agy'; contextWindow?: number };
export const EXACT_FEATURE = 'exact-model-v1';
// A model Settings → AI → Agent lists on this computer that New task cannot run here: a tool that only takes
// handed jobs ('cannot-lead': pi, OpenCode, Qwen Code, WorkBuddy…) or one paused there ('paused'). The pickers list it
// greyed with its reason, so they hold the same tools as Settings. Never an Offer: other computers do not hear of it.
// `tool`: for 'cannot-lead', the tool it is only in (「WorkBuddy」), so the picker says where it does run.
export type Shelved = { selection: Selection; label: string; maker: string | null; why: Extract<Why, 'cannot-lead' | 'paused'>; tool?: string };

export type Why =
  | 'computer-offline' | 'computer-old' | 'computer-full' | 'computer-busy' | 'computer-agent'
  | 'computer-repo' | 'computer-dir' | 'computer-files' | 'computer-lock' | 'computer-key'
  | 'unsupported-kind' | 'model-missing' | 'effort-unsupported' | 'lock-maker' | 'cannot-lead' | 'paused';
// One model at one effort on one computer. 'metered-consent': only a metered account there; never picked by
// Auto, runnable only with the owner's yes for this one task.
export type Cell = { choice: string; effort: Effort | null; computer: ComputerId } & (
  | { state: 'ready'; billing: Billing }
  | { state: 'metered-consent' }
  | { state: 'blocked'; why: Why; tool?: string });

export type TaskOptions = {
  // contextWindow: tokens the model reads at once, null where no source says (for  屏 10).
  // sources (for  屏 10): the Agent · 供应商 this computer can lead it on, the one Auto takes first first;
  // absent for a model only another computer offers.
  models: { choice: string; selection: ModelRef; label: string; maker: string | null; efforts: (Effort | null)[]; local: string | null; contextWindow: number | null; sources?: Source[] }[];
  computers: { id: ComputerId; name: string; self: boolean }[];
  cells: Cell[];
};

// What the draft itself limits (directory, files, lock). privateWork still travels with the draft for
// display compatibility, but since  it no longer hides a computer or an account.
// `attachments`: sizes in bytes when the caller knows them (a task being opened). Left out when only
// 「there are attachments」 is known (GET /api/task-options): unknown sizes do not keep a task home.
export type DraftFacts = { needs?: Capability[]; cwd?: string; attachments?: readonly number[]; lockMakers?: string[]; privateWork: boolean };

// A receiving computer's answer: one exact binding, or why not. No other model or account stands in.
export type Resolved = { binding: Binding } | { refuse: Extract<Why, 'model-missing' | 'effort-unsupported' | 'lock-maker'> | 'metered-consent' };
// A route a model can lead on here, named as Settings names it (「Claude Code · DeepSeek API」), with what it costs.
export type Source = { label: string; billing: Billing };
