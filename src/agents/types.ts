import type { Effort } from '../config/index.ts';
export type { Effort };

export type AgentId = string & { readonly __agent: unique symbol };
export type AccountId = string & { readonly __account: unique symbol };
export type Use = 'main' | 'change' | 'check' | 'research';
export type Lane = Exclude<Use, 'main'>;
export type Mode = 'rw' | 'ro' | 'text';
// Private execution settings contain references, never expanded credentials.
export type AiwRunFields = {
  template?: string; provider?: string; workspace?: boolean;
  bin_env?: string; env?: Record<string, string>; free_guard?: boolean;
  expects_credits?: boolean; require_no_tools?: boolean; local_only?: boolean;
  max_concurrency?: number;
  account?: { codex_home: string } | { api: { base_url: string; key_command: string[]; small_model?: string } };
};
export type AgentDef = {
  label: string;
  // native-api: Heya calls the Anthropic API itself (agent/native); it leads and chats, aiw never runs it.
  runner: 'claude' | 'codex' | 'agy' | 'aiw' | 'native-api';
  template?: string;
  accounts: Record<string, AccountDef>;
};
export type AccountDef = {
  aliases?: string[];
  label: string;
  credential?: string;
  // A credential attached to an existing tool login can be removed without deleting that login.
  keepWithoutCredential?: boolean;
  credentialFallback?: { label: string; cost: AccountDef['cost'] };
  cost: 'subscription' | 'metered' | 'credits' | 'free';
  private: boolean;
  freeOnly?: boolean;
  modelSource?: 'claude' | 'codex' | 'agy' | 'xhz';
  // A local model: on this computer (localPort only, Ollama's own port), or on another reached through an SSH tunnel
  // (sshHost, its remotePort, this one's localPort).: each computer lists the ones it can reach.
  endpoint?: { sshHost?: string; remotePort?: number; localPort: number };
  models: ModelDef[];
  run?: AiwRunFields;
};
export type ModelDef = { id: string; label: string; efforts?: Effort[]; defaultEffort?: Effort; allowDefaultEffort?: boolean; maker?: string };
export type Catalog = Record<string, AgentDef>;
export type Pick = { agent: AgentId; account: AccountId; model: string; effort?: Effort };
export type Assignment = { kind: 'self' } | { kind: 'pick'; pick: Pick };
export type LanePlan = { primary: Assignment; backups: Pick[] };
// mainBackups ( ④c1): who stands in, in order, when main cannot answer (stored as agent_choice 'main:backups').
export type Team = { main: Pick; mainBackups: Pick[]; hand: Record<Lane, LanePlan>; rev: number };
export type RunSpec = { pick: Pick; use: Use; mode: Mode; transport: string };
