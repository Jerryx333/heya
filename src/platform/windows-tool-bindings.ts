import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { readPrivateFile } from './private-read.ts';
import { windowsCurrentSid } from './windows-private.ts';

export const windowsTools = ['hc', 'git', 'codex', 'claude'] as const;
export type WindowsTool = typeof windowsTools[number];
export type ToolBinding = { path: string; version: string; sha256: string };
type GitBinding = ToolBinding & { bash: ToolBinding };
export type WindowsBindings = Partial<Record<WindowsTool, ToolBinding>> & { git?: GitBinding };
export type WindowsSetupState = {
  schema: 1; sid: string; bindings: WindowsBindings; marker: string; accountProof?: string; pendingAccount?: string;
};
export const windowsSetupPath = (home: string) => join(home, 'runtime', 'windows-setup.json');
export const sha256Pattern = /^[a-f0-9]{64}$/;
export const toolVersionPattern = /^\d+\.\d+\.\d+(?:[.+-][a-z0-9.-]+)?$/i;
export const isLocalExe = (path: string) => /^[a-z]:[\\/][^:"\x00-\x1f]*\.exe$/i.test(path);

function validBinding(value: unknown): value is ToolBinding {
  if (!value || typeof value !== 'object') return false;
  const { path, version, sha256 } = value as Partial<ToolBinding>;
  return typeof path === 'string' && isLocalExe(path) && typeof version === 'string' && toolVersionPattern.test(version)
    && typeof sha256 === 'string' && sha256Pattern.test(sha256);
}

export function readWindowsSetup(home: string, ownerSid = windowsCurrentSid): WindowsSetupState | undefined {
  let source: string;
  try { source = readPrivateFile(windowsSetupPath(home), 32 * 1024, false, true); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const state = JSON.parse(source) as WindowsSetupState | null;
  if (state?.schema !== 1 || state.sid !== ownerSid() || !/^\[heya-setup:[a-f0-9]{32}\]$/.test(state.marker)
    || !state.bindings || typeof state.bindings !== 'object' || Array.isArray(state.bindings)
    || Object.entries(state.bindings).some(([tool, binding]) =>
      !windowsTools.includes(tool as WindowsTool) || !validBinding(binding) || (tool === 'git' && !validBinding(state.bindings.git?.bash)))
    || (state.pendingAccount !== undefined && (typeof state.pendingAccount !== 'string' || state.pendingAccount.length > 2048))
    || (state.accountProof !== undefined && !sha256Pattern.test(state.accountProof))) throw new Error('Windows 引导记录无效');
  return state;
}

export function hashWindowsTool(path: string): string {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(path, 'r');
  try {
    let size: number;
    while ((size = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size));
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

export function verifyWindowsBinding(binding: ToolBinding): string {
  if (realpathSync.native(binding.path).toLowerCase() !== binding.path.toLowerCase()
    || hashWindowsTool(binding.path) !== binding.sha256) throw new Error('Windows 工具绑定已变化，请重新运行 heya setup windows ensure-tool');
  return binding.path;
}

export function windowsBoundTool(home: string, tool: WindowsTool): string | undefined {
  const binding = readWindowsSetup(home)?.bindings[tool];
  return binding && verifyWindowsBinding(binding);
}

export function windowsBoundAgentEnv(bindings: WindowsBindings, kind: 'codex' | 'claude', env = process.env): Record<string, string> {
  const settings: Record<string, string> = {};
  if (bindings.git) {
    const gitPath = verifyWindowsBinding(bindings.git);
    // The agent's own subprocesses invoke git by name.
    settings.PATH = [win32.dirname(gitPath), env.PATH].filter(Boolean).join(';');
    if (kind === 'claude') settings.CLAUDE_CODE_GIT_BASH_PATH = verifyWindowsBinding(bindings.git.bash);
  }
  if (kind === 'claude' && bindings.claude) settings.DISABLE_UPDATES = '1';
  return settings;
}
