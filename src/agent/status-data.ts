import type { AgentSession } from '../store/index.ts';

// What /status reports (router.ts statusData). Moved out of router.ts to keep it under its line baseline.
export type StatusData = {
  session: (Pick<AgentSession, 'kind' | 'contextTokens' | 'createdAt' | 'lastTurnAt' | 'pendingAction'> & {
    // Null means the agent CLI's default; configured defaults are resolved here.
    seat: { name: string; label: string } | null;
    model: string | null; effort: string | null; modelIsDefault: boolean; effortIsDefault: boolean;
    status: 'active' | 'starting'; windowTokens: number; contextRatio: number;
  }) | null;
  turn: { inFlight: number; queued: number; approvals: number; questions: number };
  tasks: { running: number; idle: number; total: number };
};
