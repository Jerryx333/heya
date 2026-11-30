import { readWindowsSetup, verifyWindowsBinding } from '../platform/windows-tool-bindings.ts';

export function bindWindowsClaudeSettings(home: string, settings: Record<string, unknown>): void {
  const bash = readWindowsSetup(home)?.bindings.git?.bash;
  if (!bash) return;
  const env = settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? settings.env : {};
  settings.env = { ...env, CLAUDE_CODE_GIT_BASH_PATH: verifyWindowsBinding(bash) };
}
