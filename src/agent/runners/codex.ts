import { codexStartArgv } from '../hc.ts';
import { codexLoginScreen, codexPopupKeys } from '../popup.ts';
import { codexModels, runCodexModels } from '../../seats/models.ts';
import { legacy } from './legacy.ts';
import type { RunnerProfile } from './types.ts';

export const codex: RunnerProfile = {
  ...legacy, kind: 'codex', bin: 'codex', maker: () => 'openai', sessionStartOnFirstPrompt: true,
  startArgv: i => {
    const argv = codexStartArgv({ ...i, resumeSessionId: i.resumeId, config: [] });
    return i.firstPrompt ? [...argv, '--', i.firstPrompt] : argv;
  },
  classifyScreen(screen) {
    const popup = codexPopupKeys(screen);
    if (popup) return { kind: 'popup', keys: popup.keys };
    return { kind: codexLoginScreen(screen) ? 'login' : 'none' };
  },
  listModels: async () => codexModels(await runCodexModels()).map(({ defaultEffort, ...model }) => ({ ...model, defaultEffort: defaultEffort ?? undefined })),
};
