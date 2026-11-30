import { agyOutcome } from './agy-transcript.ts';

export type AgyRaw = {
  hookEventName: string; conversationId: string; transcriptPath?: string; cwd?: string; modelName?: string;
  lastUserInput?: string; invocationNum?: number; initialNumSteps?: number;
  toolCall?: { name: string; args: Record<string, unknown>; id?: string }; stepIdx?: number;
  terminationReason?: string; error?: string; fullyIdle?: boolean;
};
export type AgyTurnState = { conversationId: string; promptId: string; startedAt: number };
type Input = Record<string, unknown>;
type Tool = { tool_name: string; tool_input: Input };
export type InternalHookEvent = { event: string; payload: Input };
export const AGY_TOOL_MAP: Record<string, (a: Input) => Tool> = {
  run_command: a => ({ tool_name: 'Bash', tool_input: { command: a.CommandLine } }),
  read_file: a => ({ tool_name: 'Read', tool_input: { file_path: a.Path } }),
  write_file: a => ({ tool_name: 'Write', tool_input: { file_path: a.Path, content: a.Content } }),
  edit_file: a => ({ tool_name: 'Edit', tool_input: { file_path: a.Path, old_string: a.Target, new_string: a.Replacement } }),
  search_web: a => ({ tool_name: 'WebSearch', tool_input: { query: typeof a.query === 'string' ? a.query : typeof a.Query === 'string' ? a.Query : Object.values(a).find(value => typeof value === 'string') ?? a } }),
};

export function translate(raw: AgyRaw, st: AgyTurnState | null, now: number): { events: InternalHookEvent[]; nextState: AgyTurnState | null } {
  const common = { session_id: raw.conversationId, transcript_path: raw.transcriptPath, cwd: raw.cwd, prompt_id: st?.promptId };
  const emit = (event: string, payload: Input, nextState = st) => ({ events: [{ event, payload: { ...common, ...payload } }], nextState });
  switch (raw.hookEventName) {
    case 'SessionStart': return emit('SessionStart', { source: 'startup' });
    case 'PreInvocation': {
      if (raw.invocationNum !== 0 || !Number.isSafeInteger(raw.initialNumSteps) || raw.initialNumSteps! < 0) break;
      const promptId = `${raw.conversationId}:${raw.initialNumSteps}`;
      return emit('UserPromptSubmit', { prompt_id: promptId, prompt: raw.lastUserInput }, { conversationId: raw.conversationId, promptId, startedAt: now });
    }
    // TODO: PostToolUse injectSteps for messages queued while the agent is working.
    case 'PreToolUse': {
      const call = raw.toolCall;
      if (!call || typeof call.name !== 'string' || !call.name || !call.args || typeof call.args !== 'object' || Array.isArray(call.args)) break;
      const tool = Object.hasOwn(AGY_TOOL_MAP, call.name) ? AGY_TOOL_MAP[call.name](call.args)
        : { tool_name: 'agy:' + call.name, tool_input: call.args };
      if (tool.tool_name === 'Bash' && typeof tool.tool_input.command !== 'string') break;
      return emit('PreToolUse', { ...tool, tool_use_id: call.id });
    }
    case 'Stop': {
      const reason = typeof raw.terminationReason === 'string' ? raw.terminationReason : '';
      if (reason === 'USER_CANCELED') return emit('Stop', { is_interrupt: true }, null);
      if (reason === 'ERROR' || reason?.startsWith('MAX_')) return emit('StopFailure', { error: 'agy_error', last_assistant_message: typeof raw.error === 'string' && raw.error || reason }, null);
      if (reason === 'NO_TOOL_CALL') {
        const outcome = st && typeof raw.transcriptPath === 'string' ? agyOutcome(raw.transcriptPath, st.promptId) : null;
        return emit('Stop', { last_assistant_message: outcome?.kind === 'done' ? outcome.text : undefined }, null);
      }
    }
  }
  return { events: [], nextState: st };
}

type GuardDecision = { decision: 'allow' } | { decision: 'deny'; reason: string };
export const agyPreToolOutput = (decision: GuardDecision): string => JSON.stringify(decision);
export const agySessionStartOutput = (persona: string): string => JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: persona } }] });
export const AGY_QUESTION_REASON = '用文字写清问题和选项后结束这一轮';
