import { claudeStartArgv } from '../hc.ts';
import { popupKeys } from '../popup.ts';
import { claudeAliasModels, runClaudeAlias } from '../../seats/models.ts';
import { legacy } from './legacy.ts';
import type { RunnerProfile } from './types.ts';

export const claude: RunnerProfile = {
  ...legacy, kind: 'claude', bin: 'claude', maker: () => 'anthropic', sessionStartOnFirstPrompt: false,
  startArgv: i => {
    const argv = claudeStartArgv({ ...i, resumeSessionId: i.resumeId, effort: i.effort === 'ultra' ? 'max' : i.effort });
    return i.firstPrompt ? [...argv, '--', i.firstPrompt] : argv;
  },
  classifyScreen(screen) {
    const popup = popupKeys(screen);
    return popup ? { kind: 'popup', keys: popup.keys } : { kind: 'none' };
  },
  listModels: async () => (await claudeAliasModels(runClaudeAlias)).map(({ defaultEffort, ...model }) => ({ ...model, defaultEffort: defaultEffort ?? undefined })),
};
