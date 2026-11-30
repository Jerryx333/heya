import type { Effort } from '../../config/index.ts';
import type { ModelDef } from '../../agents/types.ts';
import type { ProviderFault } from '../provider-fault.ts';

export const AGY_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type RunnerKind = 'claude' | 'codex' | 'agy';
export type StartInput = { cwd: string; model?: string; effort?: Effort; resumeId?: string; firstPrompt?: string; apiConfig?: unknown };
export type TurnOutcome =
  | { kind: 'done'; text: string; promptId: string }
  | { kind: 'aborted'; promptId: string }
  | { kind: 'failed'; promptId: string; detail: string; fault: ProviderFault | null }
  | { kind: 'unknown' };
export type ScreenState =
  | { kind: 'none' } | { kind: 'popup'; keys: string[] }
  | { kind: 'login' } | { kind: 'quota'; resetAt?: number }
  | { kind: 'notice'; text: string };

export interface RunnerProfile {
  kind: RunnerKind;
  bin: string;
  sessionStartOnFirstPrompt: boolean;
  maker(model: string): string | null;
  prepare?(ctx: { heyaHome: string; home: string; heyaHookBin?: string; ttlSec?: number }): Promise<void>;
  startArgv(i: StartInput): string[];
  hookEnv(i: { gen: number; ttlSec: number; rowId: number }): Record<string, string>;
  outcome(transcriptPath: string, promptId: string): TurnOutcome;
  contextTokens(transcriptPath: string): number | null;
  actualModel(transcriptPath: string): { model: string; effort?: string } | null;
  classifyScreen(screen: string): ScreenState;
  listModels(): Promise<ModelDef[]>;
}
