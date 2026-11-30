import { basename } from 'node:path';
import { tailLines } from '../transcript.ts';
import type { TurnCall } from '../transcript.ts';
import type { Tokens } from '../usage.ts';
import type { TurnOutcome } from './types.ts';

type Step = {
  step_index: number; type: string; status?: string; content?: string; created_at?: string;
  model?: string; input_tokens?: number; cache_read_tokens?: number; output_tokens?: number; tool_calls?: unknown[];
};
export const isAgyTranscript = (path: unknown): path is string => typeof path === 'string' && basename(path) === 'transcript_full.jsonl';
export function agySteps(path: string): Step[] {
  return (tailLines(path, 4 * 1024 * 1024) ?? []).flatMap(line => {
    try {
      const step = JSON.parse(line) as Step;
      return Number.isSafeInteger(step?.step_index) && typeof step.type === 'string' ? [step] : [];
    } catch { return []; }
  });
}
export function agyOutcome(path: string, promptId: string, now = Date.now(), minAgeMs = 0): TurnOutcome {
  const start = /:(\d+)$/.exec(promptId)?.[1];
  if (start === undefined) return { kind: 'unknown' };
  const steps = agySteps(path), index = Number(start);
  if (!steps.some(step => step.step_index === index || step.step_index === index - 1)) return { kind: 'unknown' };
  const region = steps.filter(step => step.step_index >= index);
  const reply = region.at(-1);
  if (region.some(step => step.type === 'USER_INPUT')) return { kind: 'unknown' };
  if (reply?.type === 'PLANNER_RESPONSE' && reply.status === 'DONE' && !reply.tool_calls?.length && typeof reply.content === 'string') {
    if (minAgeMs && !(now - Date.parse(reply.created_at ?? '') >= minAgeMs)) return { kind: 'unknown' };
    return { kind: 'done', text: reply.content, promptId };
  }
  return { kind: 'aborted', promptId };
}
const planner = (path: string) => agySteps(path).filter(step => step.type === 'PLANNER_RESPONSE');
const count = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
export function agyContextTokens(path: string): number | null {
  const step = planner(path).at(-1);
  return step ? count(step.input_tokens) + count(step.cache_read_tokens) : null;
}
export function agyActualModel(path: string): { model: string } | null {
  const model = planner(path).at(-1)?.model;
  return typeof model === 'string' && /^[\w.-]+$/.test(model) ? { model } : null;
}
export function agyUsage(path: string): Tokens {
  return planner(path).reduce((out, step) => ({
    input: out.input + count(step.input_tokens), output: out.output + count(step.output_tokens),
    cacheRead: out.cacheRead + count(step.cache_read_tokens), cacheWrite: 0,
  }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
}

export function agyTurnCalls(path: string, promptId: string): TurnCall[] | undefined {
  const start = /:(\d+)$/.exec(promptId)?.[1];
  if (start === undefined) return undefined;
  const steps = agySteps(path);
  const index = Number(start);
  if (!steps.some(step => step.step_index === index || step.step_index === index - 1)) return undefined;
  const end = steps.find(step => step.step_index >= index && step.type === 'USER_INPUT')?.step_index ?? Infinity;
  return steps.filter(step => step.step_index >= index && step.step_index < end && Array.isArray(step.tool_calls))
    .flatMap(step => step.tool_calls!.flatMap(tool => {
      const call = tool as { name?: unknown; args?: unknown } | null;
      if (typeof call?.name !== 'string') return [];
      const input = call.name === 'run_command' && call.args && typeof call.args === 'object' && 'CommandLine' in call.args
        ? { command: call.args.CommandLine } : call.args;
      return [{ name: call.name === 'run_command' ? 'Bash' : 'agy:' + call.name, input, done: false }];
    }));
}
