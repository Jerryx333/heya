import type { AgentConfig } from '../config/index.ts';

export type HerdrAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';
// pid: the agent's process, where the runtime reports it (hc does).
export type BlockedKind = 'permission' | 'question' | 'auth';
export type HerdrAgent = Record<string, unknown> & { agent_status?: HerdrAgentStatus; pane_id?: string; pid?: number; blockedKind?: BlockedKind; turn?: number };
export type CreateWorkspaceOptions = { cwd: string; label: string; env: Record<string, string> };
export type HerdrWorkspace = { paneId: string; workspaceId: string; terminalId: string };
export type StartClaudeOptions = {
  name: string; paneId: string; settingsPath: string; model?: string; effort?: Exclude<AgentConfig['effort'], 'ultra'>;
  resumeSessionId?: string; timeoutMs?: number;
  // A local plugin directory carrying the whitelisted skills.
  pluginDir?: string;
  // The first prompt, given to the agent at its start instead of typed after it.
  prompt?: string;
};
// promptDropped: the platform left the first prompt to be typed after startup.
export type StartClaudeResult = { status: 'ready'; agent: HerdrAgent; promptDropped?: true }
  | { status: 'blocked'; code: 'agent_not_ready'; quiet?: true; promptDropped?: true; blockedKind?: BlockedKind; turn?: number };
// codex takes its hooks and trust as `-c key=value` overrides (config) instead of a settings file.
export type StartAgentOptions = { name: string; paneId?: string; cwd: string; env: Record<string, string>; argv: string[]; timeoutMs?: number; firstPrompt?: string };
export type StartCodexOptions = Omit<StartClaudeOptions, 'settingsPath' | 'effort' | 'pluginDir'> & { config: string[]; effort?: AgentConfig['effort']; pathPrefix?: string };

// How a terminal's process ended, from hc's `terminal.get`: its exit code, the signal
// that ended it (no code then), and hc's own word for why.
export type HerdrExit = { code?: number; signal?: string; reason?: string };
export class WindowsCliVersionError extends Error {}

export class HerdrError extends Error {
  readonly code: string;
  readonly exit?: HerdrExit;
  // The core answered the call with an error of its own: terminal.run certainly did not run.
  readonly refused?: true;
  // A start's terminal.run was issued and the process may already carry the first prompt.
  // The router holds that prompt to avoid delivering it twice.
  ran?: true;
  constructor(command: string, code: string, message: string, exit?: HerdrExit, refused?: true) {
    super(`herdr ${command}: ${code}: ${message}`);
    this.name = 'HerdrError';
    this.code = code;
    if (exit) this.exit = exit;
    if (refused) this.refused = true;
  }
}

// The runtime agent sessions run in: herdr-core (`Hc` in hc.ts), another Mac's through
// `RoutedRuntime`, or a test's fake. The names are those of herdr, the runtime before it
// (removed).
export type PromptReport = (stage: 'paste' | 'enter' | 'enter-retry', result: string) => void;

export interface Herdr {
  sessionRunning(): Promise<boolean>;
  createWorkspace(options: CreateWorkspaceOptions): Promise<HerdrWorkspace>;
  paneTerminal(paneId: string): Promise<string | undefined>;
  closeWorkspace(workspaceId: string): Promise<void>;
  startClaude(options: StartClaudeOptions): Promise<StartClaudeResult>;
  startAgent(options: StartAgentOptions): Promise<StartClaudeResult>;
  startCodex(options: StartCodexOptions): Promise<StartClaudeResult>;
  prompt(name: string, text: string, beforeEnter?: () => boolean | Promise<boolean>, report?: PromptReport, beforePaste?: () => Promise<boolean>): Promise<void>;
  sendKeys(name: string, keys: string[]): Promise<void>;
  getAgent(name: string, signal?: AbortSignal): Promise<HerdrAgent | undefined>;
  readAgent(name: string, lines: number, signal?: AbortSignal): Promise<string>;
}
