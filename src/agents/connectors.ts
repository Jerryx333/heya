import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isWindows } from '../platform/os.ts';
import { hostPlatform as reported } from '../platform/host.ts';
// Derived from isWindows so a test that stands in for Windows through os.ts sees one platform everywhere.
const hostPlatform: NodeJS.Platform = isWindows ? 'win32' : reported;
import type { Catalog } from './types.ts';

type Recipe = { kind: string; bin: string; bin_env: string; version_args: string[]; argv_ro: string[]; argv_rw: string[]; model_args: string[]; workspace?: boolean };
type ModelDiscovery = { args: string[]; timeout: number; accepts: (id: string) => boolean; env?: Record<string, string> };
export type Connector = {
  kind?: 'app';
  // provider: the agent-use provider name when it is not the id (WorkBuddy's China edition on Windows).
  app?: { bundle: string; model: string; workspace: boolean; provider?: string };
  id: string; label: string; bin: string; binEnv: string; installHint: string; loginHint: string;
  platforms?: readonly NodeJS.Platform[]; dispatchRange: string; min: number[]; max: number[];
  readOnlyVersions: string[]; template: string; readOnlyNote: string; versionArgs: string[];
  signedIn: () => boolean | null; recipe: Recipe; maker?: string;
  discovery?: ModelDiscovery; modelInArgv?: boolean; loginNote?: string;
};

// Qwen 0.28.6, user settings: chunks/chunk-5VB4YX3Z.js and chunk-6JYCQI2C.js.
function qwenSignedIn(): boolean | null {
  try {
    const path = join(process.env.QWEN_HOME || join(homedir(), '.qwen'), 'settings.json');
    const selected = JSON.parse(readFileSync(path, 'utf8'))?.security?.auth?.selectedType;
    return typeof selected === 'string' && selected.trim().length > 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
}

// Public Qwen Code 0.28.6 npm bundle, chunks/chunk-SBZFGYYS.js:3 (tool names).
// Safe mode ignores --core-tools. Exclude the discovery and invocation tools as well.
const writeTools = ['run_shell_command', 'monitor', 'exec', 'cron_create', 'cron_delete',
  'loop_wakeup', 'send_message', 'autofix_pr', 'enter_worktree', 'exit_worktree'];
const readOnlyExcluded = [...writeTools, 'write_file', 'edit', 'notebook_edit', 'agent',
  'cron_list', 'list_agents', 'read_mcp_resource', 'record_artifact', 'report_findings',
  'task_stop', 'web_fetch', 'skill', 'tool_call', 'tool_search', 'update_goal', 'get_goal'];
const bin = 'qwen', binEnv = 'QWEN_BIN', versionArgs = ['--version'];
const dispatchMin = [0, 28, 0], dispatchMax = [1, 0, 0];
const common = ['{bin}', '--safe-mode', '--chat-recording=false', '-o', 'text', '--approval-mode'];

export const qwenConnector = {
  // Not on Windows: the owner kept Windows to WorkBuddy ( 第 4 步, 2026-11-27).
  platforms: ['darwin', 'linux'] as NodeJS.Platform[],
  min: dispatchMin, max: dispatchMax, signedIn: qwenSignedIn,
  id: 'qwen-code', label: 'Qwen Code', bin, binEnv,
  installHint: 'npm install -g @qwen-code/qwen-code',
  loginHint: '在终端运行 qwen，按提示登录',
  loginNote: '已选择登录方式，凭据是否有效仍未知',
  dispatchRange: `>=${dispatchMin.join('.')} <${dispatchMax.join('.')}`,
  readOnlyVersions: ['0.28.6'],
  template: 'qwen-code-cli',
  readOnlyNote: '这个版本还没核实只读跑法，只能派活，不能做把关',
  maker: 'qwen',
  versionArgs,
  recipe: {
    kind: 'cli', bin, bin_env: binEnv, version_args: versionArgs,
    argv_ro: [...common, 'plan', '--exclude-tools', readOnlyExcluded.join(','), '--prompt={prompt}'],
    argv_rw: [...common, 'auto-edit', '--exclude-tools', writeTools.join(','), '--prompt={prompt}'],
    model_args: ['-m', '{model}'],
  },
};
const openCodeEnv = [
  'OPENCODE_DISABLE_PROJECT_CONFIG=1',
  'OPENCODE_DISABLE_CLAUDE_CODE=1',
  'OPENCODE_DISABLE_EXTERNAL_SKILLS=1',
  'OPENCODE_DISABLE_DEFAULT_PLUGINS=1',
  'OPENCODE_DISABLE_AUTOUPDATE=1',
  'NO_COLOR=1',
];
function openCodeArgs(agent: string, permission: Record<string, string>): string[] {
  // A missing/disabled agent makes OpenCode fall back to its default agent.
  const config = JSON.stringify({ permission, agent: { [agent]: { mode: 'primary', disable: false, permission } } });
  return ['/usr/bin/env', ...openCodeEnv, 'OPENCODE_CONFIG_CONTENT=' + config.replace(/[{}]/g, brace => brace.repeat(2)),
    '{bin}', 'run', '--pure', '--agent', agent, '--format', 'default', '-m', '{model}', '--', '{prompt}'];
}

export const opencodeConnector: Connector = {
  id: 'opencode', label: 'OpenCode', bin: 'opencode', binEnv: 'OPENCODE_BIN',
  installHint: 'npm install -g opencode-ai', loginHint: '免费模型不用登录',
  platforms: ['darwin', 'linux'], min: [1, 19, 0], max: [2, 0, 0], dispatchRange: '>=1.19.0 <2.0.0',
  readOnlyVersions: ['1.19.5'], template: 'opencode-cli',
  readOnlyNote: qwenConnector.readOnlyNote,
  versionArgs, signedIn: () => true, modelInArgv: true,
  discovery: {
    args: ['models', 'opencode'], timeout: 20_000,
    env: { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' },
    accepts: id => /^opencode\/[a-z0-9][a-z0-9._-]*-free$/.test(id),
  },
  recipe: {
    kind: 'cli', bin: 'opencode', bin_env: 'OPENCODE_BIN', version_args: versionArgs, model_args: [],
    argv_ro: openCodeArgs('heya-ro', { '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow' }),
    argv_rw: openCodeArgs('heya-rw', { '*': 'allow', bash: 'deny', task: 'deny', webfetch: 'deny', websearch: 'deny', external_directory: 'deny' }),
  },
};
function appConnector(id: string, label: string, bundle: string, model: string, maker: string, readOnlyVersions: string[]): Connector {
  const workspace = id !== 'doubao';
  return {
    kind: 'app', id, label, maker, app: { bundle: `/Applications/${bundle}.app`, model, workspace },
    platforms: ['darwin'], template: 'agent-use-app', readOnlyVersions,
    bin: '', binEnv: '', versionArgs: [], min: [], max: [], dispatchRange: '',
    signedIn: () => null, installHint: `先安装 ${label} 并登录`, loginHint: '',
    readOnlyNote: workspace ? '这个版本还没核实只读，只能派活' : '只出文字，不看仓库',
    recipe: { kind: 'agent_use', bin: '', bin_env: '', version_args: [], argv_ro: [], argv_rw: [], model_args: [] },
  };
}

// Windows ( 第 4 步, the owner kept Windows to WorkBuddy): its China edition, installed per user under
// %LOCALAPPDATA%\Programs\WorkBuddy. A free account may not use hy3 and hy4-preview's free run is over;
// deepseek-v4.1-flash is free. Read-only checked on 5.11.3 on the Windows test machine.
function windowsWorkBuddy(): Connector {
  const c = appConnector('workbuddy', 'WorkBuddy', 'WorkBuddy', 'deepseek-v4.1-flash', 'deepseek', ['5.11.3']);
  const programs = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs');
  return { ...c, platforms: ['win32'], app: { ...c.app!, bundle: join(programs, 'WorkBuddy'), provider: 'workbuddy-cn' } };
}
export const appConnectors = [
  isWindows ? windowsWorkBuddy() : appConnector('workbuddy', 'WorkBuddy AI', 'WorkBuddy AI', 'deepseek-v4.1-flash', 'deepseek', ['5.9.4']),
  appConnector('qoder', 'Qoder', 'Qoder', 'Qwen3.8-Flash', 'qwen', ['0.5.7']),
  appConnector('doubao', '豆包', 'Doubao', 'doubao-fast', 'bytedance', []),
];
export const connectors: readonly Connector[] = [qwenConnector, opencodeConnector, ...appConnectors];
export const appProvider = (c: Connector): string => c.app?.provider ?? c.id;
export const supportedConnector = (c: Connector): boolean => !c.platforms || c.platforms.includes(hostPlatform);
export const connectorForTemplate = (template: string | undefined, agent?: string): Connector | undefined =>
  connectors.find(c => c.template === template && (!c.app || c.id === agent));
export const connectorAccounts = (catalog: Catalog | undefined, c: Connector) => {
  const def = catalog?.[c.id];
  return Object.entries(def?.accounts ?? {}).filter(([, a]) => (a.run?.template ?? def?.template) === c.template);
};

export function connectorRecipe(c: Connector, model: string): Recipe {
  if (!c.modelInArgv) return c.recipe;
  if (!c.discovery?.accepts(model)) throw new Error('runtime-connector-model-invalid');
  const bake = (args: string[]) => args.map(arg => arg === '{model}' ? model : arg);
  return { ...c.recipe, argv_ro: bake(c.recipe.argv_ro), argv_rw: bake(c.recipe.argv_rw) };
}


export function cliVersion(output: string): string | undefined {
  return /^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/m.exec(output.trim())?.[1];
}

export const qwenVersion = cliVersion;

function compareRelease(parts: number[], bound: number[]): number {
  for (const [i, n] of bound.entries()) {
    const difference = parts[i]! - n;
    if (difference) return difference;
  }
  return 0;
}

export function toolVersionError(version: string | undefined, c: Connector): 'version-unknown' | 'too-old' | 'unsupported-version' | undefined {
  if (!version) return 'version-unknown';
  const [release, prerelease] = version.split('+')[0]!.split('-', 2);
  const parts = release!.split('.').map(Number), minimum = compareRelease(parts, c.min);
  if (minimum < 0 || minimum === 0 && prerelease) return 'too-old';
  if (prerelease || compareRelease(parts, c.max) >= 0) return 'unsupported-version';
}
