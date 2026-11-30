import { join, win32 } from 'node:path';
import { readPrivateFile } from '../platform/private-read.ts';
import { fileURLToPath } from 'node:url';
import { windowsHostLayout } from '../platform/windows-task.ts';

const bootstrap = fileURLToPath(new URL('../../bin/heya-bootstrap.mjs', import.meta.url));

export function hostedWindowsActivation(home: string) {
  if (process.env.HEYA_HEYA_HOST !== '1' || !windowsHostLayout(bootstrap, process.env.LOCALAPPDATA)) return undefined;
  return windowsActivationChecks(home, win32.basename(win32.resolve(bootstrap, '../../../..')));
}

export function windowsActivationChecks(home: string, version: string) {
  const activation = () => {
    try {
      return JSON.parse(readPrivateFile(join(home, '..', 'active.json'), 16 * 1024)) as {
        active?: unknown; pending?: unknown; testing?: unknown; retryAfter?: unknown;
      } | null;
    } catch { return null; }
  };
  const validVersion = (id: unknown): id is string => typeof id === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && !id.endsWith('.') &&
    !/^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:[.]|$)/i.test(id);
  const changed = (state: ReturnType<typeof activation>) => state?.testing !== true &&
    validVersion(state?.active) && state.active.toLowerCase() !== version.toLowerCase();
  return {
    trialPending: () => {
      const state = activation();
      return state === null || state.testing === true;
    },
    activeChanged: () => changed(activation()),
    releaseForUpdate: () => {
      const state = activation();
      return changed(state) || (state?.testing !== true && validVersion(state?.pending) &&
        (typeof state.retryAfter !== 'number' || state.retryAfter * 1000 <= Date.now()));
    },
  };
}
