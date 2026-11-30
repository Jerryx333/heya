import { initWindowsInstall } from '../platform/windows-install.ts';
import { isWindows, privateFiles, windowsHcExecutable } from '../platform/index.ts';
import { initializeAgentChoices } from '../agents/initialize.ts';
import { modelMaker } from '../team/roster.ts';
import { say } from '../l10n/index.ts';
// `heya init` (Heya for friends): the starter config Heya's first-run guide writes
// on a Mac that never ran heya. App only (no Discord), the agent (Claude Code or codex)
// in herdr-core, no tools, no private repo, the local time zone. It never replaces a
// config.json: one already there is a heya in use. With api  the agent uses a relay
// or a model maker's API instead of its sign-in: the key goes into a file of its own that
// only the owner reads, and the config's account names the command that reads it.
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readConfig } from '../config/index.ts';
import { FREE_SOURCES, type FreeSourceId } from '../free/sources.ts';
import { BRIDGE_PORT_OFFSET, bridgeBase, bridgeKey, bridgeKeyPath } from '../free/bridge.ts';
import { initKeyCommand, WINDOWS_INIT_KEY_FILE, WINDOWS_INIT_KEY_NAME } from './init-key.ts';

export type InitApi = { baseUrl: string; key: string; model?: string; smallModel?: string };
// free: a free source's bridge instead (Claude Code only, no key of the friend's).
export type InitOptions = { agent: 'claude' | 'codex' | 'agy'; home: string; port?: number; api?: InitApi; free?: FreeSourceId };
// The key's file is agent-api-key-<12 hex>, a new one for each init.
export const API_KEY_FILE = 'agent-api-key';
const KEY_FILE_NAME = /^agent-api-key(-[0-9a-f]{12})?$/;

export function keyCommand(file: string): string[] {
  return isWindows ? initKeyCommand(resolve(file)) : ['/bin/cat', file];
}

// Where the official installers put claude, codex and herdr-core (~/.local/bin) goes
// first on launchd's PATH: herdr-core starts the agent by name from it.
export function starterPath(home: string): string {
  return [join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
}

export function starterConfig(options: InitOptions, keyFile?: string, heyaHome?: string): Record<string, unknown> {
  const { api, free } = options;
  const port = options.port ?? 8790;
  const hcBin = isWindows ? windowsHcExecutable(options.home, heyaHome) : join(options.home, '.local', 'bin', 'herdr-core');
  const source = free ? FREE_SOURCES[free] : undefined, freeModel = source?.models[0];
  // Its one account: the relay, the free source's bridge, or the sign-in of the agent it set up.
  const account = source && heyaHome ? { kind: 'api', label: say().accountKindFree(source.label), agent: 'claude', free: source.id,
    baseUrl: bridgeBase(port + BRIDGE_PORT_OFFSET, source.id), apiKeyCommand: keyCommand(bridgeKeyPath(heyaHome)), smallModel: freeModel }
    : api && keyFile ? { kind: 'api', label: say().accountKindApi, agent: options.agent, baseUrl: api.baseUrl.replace(/\/+$/, ''),
    apiKeyCommand: keyCommand(keyFile), ...(api.smallModel === undefined ? {} : { smallModel: api.smallModel }) }
    : options.agent === 'claude' ? { kind: 'claude', label: say().accountKindClaude } : { kind: 'chatgpt', label: say().accountKindChatgpt };
  return {
    _comment: 'Heya 首次引导写的配置（heya init）：只用 Heya、不接 Discord，Claude Code 或 codex 跑在 herdr-core 里。model 是占位：只用 Heya 时消息都进主会话，用不到它。',
    // The light Harness only takes what is not for the main session (no such outlet
    // here) and schedules without agentPrompt (none here), so no key is needed.
    model: { provider: 'faux', responses: ['这台 Mac 只用 Heya：请在 Heya 里直接和 heya 说。'] },
    ...(options.agent === 'agy' ? {} : { accounts: { main: account } }),
    agentCatalogVersion: 1,
    agents: { [options.agent === 'claude' ? 'claude-code' : options.agent]: {
      label: options.agent === 'claude' ? 'Claude Code' : options.agent === 'agy' ? 'Antigravity' : 'Codex', runner: options.agent,
      accounts: { main: { label: options.agent === 'agy' ? 'Google' : account.label, ...(options.agent === 'agy' ? {} : { credential: 'main' }), cost: source ? 'free' : api ? 'metered' : 'subscription',
        private: !source && options.agent !== 'agy', ...(source?.id === 'xhz' ? { modelSource: 'xhz' } : !api ? { modelSource: options.agent } : {}), models: [{ id: freeModel ?? api?.model ?? '@default', label: freeModel ?? api?.model ?? '工具默认',
          ...(modelMaker(freeModel ?? api?.model) ? { maker: modelMaker(freeModel ?? api?.model) } : {}) }] } } } },
    agent: { kind: options.agent, runtime: 'hc', hcBin, ...(options.agent === 'agy' ? {} : { account: 'main' }), ...(freeModel ? { model: freeModel } : api?.model === undefined ? {} : { model: api.model }) },
    app: { port },
    ...(isWindows ? {} : { launchd: { path: starterPath(options.home) } }),
  };
}

// Written whole beside it, then linked in place, which fails when a config.json
// appeared meanwhile: a half-written or replaced config is never left. A key goes in
// first, into a file this init creates (never one there), so the config is never there
// without its key, even when init is cut short, and an init that loses the race for
// config.json takes back only its own file (codex-sol).
export function init(heyaHome: string, options: InitOptions): string {
  const path = join(heyaHome, 'config.json');
  if (existsSync(path)) throw new Error(say().setupInitExists);
  if (options.agent === 'agy' && options.api) throw new Error('Antigravity 使用 Google 登录');
  const key = options.api?.key.trim();
  if (options.api && (!key || key.length > 1000 || /[\s\p{Cc}]/u.test(key))) throw new Error(say().setupInitKeyInvalid);
  if (options.free && (options.api || options.agent !== 'claude')) throw new Error(say().setupInitFreeClaudeOnly);
  mkdirSync(heyaHome, { recursive: true, mode: 0o700 });
  privateFiles.protect(heyaHome, 0o700);
  if (isWindows) initWindowsInstall(heyaHome, false, undefined, undefined, windowsHcExecutable(options.home, heyaHome));
  // The bridge's key is there before the config that names it (it is kept: not this init's to take back).
  if (options.free) bridgeKey(heyaHome);
  const keyFile = key ? join(heyaHome, `${isWindows ? WINDOWS_INIT_KEY_FILE : API_KEY_FILE}-${randomBytes(6).toString('hex')}`) : undefined;
  if (key && keyFile) {
    if (isWindows) privateFiles.write(keyFile, `${key}\n`);
    else writeFileSync(keyFile, `${key}\n`, { mode: 0o600, flag: 'wx' });
  }
  const temp = join(heyaHome, `.config.json.init-${process.pid}`);
  try {
    writeFileSync(temp, `${JSON.stringify(starterConfig(options, keyFile, heyaHome), null, 2)}\n`, { mode: 0o600 });
    linkSync(temp, path);
  } catch (error) {
    if (keyFile) rmSync(keyFile, { force: true });
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(say().setupInitExists);
    throw error;
  } finally { rmSync(temp, { force: true }); }
  // The config is ours: one that does not pass is taken back, never left for the daemon.
  try { initializeAgentChoices(heyaHome, starterConfig(options, keyFile, heyaHome)); readConfig(heyaHome); } catch {
    rmSync(path, { force: true });
    if (keyFile) rmSync(keyFile, { force: true });
    throw new Error(say().setupInitInvalid);
  }
  // Keys of an earlier config (a friend who went through the guide again) or of an init
  // cut short are no one's now: only this config's is kept.
  for (const name of readdirSync(heyaHome)) {
    const file = join(heyaHome, name);
    if ((KEY_FILE_NAME.test(name) || isWindows && WINDOWS_INIT_KEY_NAME.test(name)) && file !== keyFile) rmSync(file, { force: true });
  }
  return path;
}
