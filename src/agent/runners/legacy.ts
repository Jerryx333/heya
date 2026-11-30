import { sessionContext } from '../usage.ts';
import { sessionModel } from '../session-model.ts';
import { turnOutcome } from '../transcript.ts';
import type { RunnerProfile } from './types.ts';

export const legacy: Pick<RunnerProfile, 'hookEnv' | 'outcome' | 'contextTokens' | 'actualModel'> = {
  hookEnv: () => ({}),
  outcome(path, promptId) {
    const outcome = turnOutcome(path, { promptId, prompt: '' }, Date.now(), 0);
    if (outcome.state === 'complete') return { kind: 'done', text: outcome.text, promptId };
    if (outcome.state === 'interrupted') return { kind: 'aborted', promptId };
    if (outcome.state === 'failed') return { kind: 'failed', promptId, detail: outcome.detail ?? outcome.text, fault: outcome.fault ?? null };
    return { kind: 'unknown' };
  },
  contextTokens: path => sessionContext(path)?.tokens ?? null,
  actualModel(path) {
    const found = sessionModel(path);
    return found ? { model: found.model, effort: found.effort ?? undefined } : null;
  },
};
