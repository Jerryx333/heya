import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { agyModels } from '../../seats/models.ts';
import { shellQuote } from '../../security/shell.ts';
import { HerdrError } from '../herdr.ts';
import { START_LINE_LIMIT } from '../../platform/index.ts';
import { agyFault } from './agy-fault.ts';
import { ensureHeyaHooks, verifyHeyaHooks } from './agy-hooks.ts';
import { agyActualModel, agyContextTokens, agyOutcome } from './agy-transcript.ts';
import { AGY_UUID, type RunnerProfile, type StartInput } from './types.ts';

export const agyMaker = (model: string) => /^gemini-/i.test(model) ? 'google'
  : /^claude-/i.test(model) ? 'anthropic' : /^gpt-oss-/i.test(model) ? 'openai' : null;

export function agyStartArgv({ cwd, model, effort, resumeId, firstPrompt }: StartInput): string[] {
  if (resumeId !== undefined && !AGY_UUID.test(resumeId)) throw new HerdrError('agent start', 'usage', 'invalid resume id');
  if (model !== undefined && !/^[a-z\d][\w.-]*$/i.test(model)) throw new HerdrError('agent start', 'usage', 'invalid model');
  const argv = ['agy', '--dangerously-skip-permissions', '--settings', JSON.stringify({ trustedWorkspaces: [cwd] })];
  if (model) argv.push('--model', model);
  if (effort) argv.push('--effort', effort);
  if (resumeId) argv.push('--conversation', resumeId);
  if (firstPrompt && !firstPrompt.includes('\0') && Buffer.byteLength(['exec', ...argv, '-i', firstPrompt].map(shellQuote).join(' ')) <= START_LINE_LIMIT) argv.push('-i', firstPrompt);
  return argv;
}

export const agy: RunnerProfile = {
  kind: 'agy', bin: 'agy', sessionStartOnFirstPrompt: true, maker: agyMaker,
  async prepare({ home, heyaHome, heyaHookBin = join(heyaHome, 'bin', 'heya-hook'), ttlSec }) {
    ensureHeyaHooks(home, ttlSec);
    const problems = verifyHeyaHooks(home, heyaHookBin, ttlSec);
    if (problems.length) throw new HerdrError('agent start', 'agy_hooks', problems.join('，'));
  },
  startArgv: agyStartArgv,
  hookEnv: ({ gen, ttlSec, rowId }) => ({ HEYA_HOOK_GEN: String(gen), HEYA_HOOK_TTL: String(ttlSec), HEYA_SESSION_ROW: String(rowId) }),
  outcome: agyOutcome, contextTokens: agyContextTokens, actualModel: agyActualModel,
  classifyScreen(screen) {
    const fault = agyFault(screen);
    if (fault?.kind === 'auth') return { kind: 'login' };
    if (fault?.kind === 'quota') return { kind: 'quota' };
    if (/Sign-in update needed/i.test(screen)) return { kind: 'notice', text: 'Sign-in update needed' };
    // Every start shows this for a few seconds while agy signs in from the keyring
    // (example-mac-a 2026-11-26); hc calls it blocked. A failed sign-in turns into
    // "Authentication required", which is a login screen above.
    return /Signing in(?:\.\.\.|…)/.test(screen) ? { kind: 'notice', text: 'Signing in' } : { kind: 'none' };
  },
  async listModels() {
    return agyModels((await promisify(execFile)('agy', ['models'], { timeout: 10_000 })).stdout);
  },
};
