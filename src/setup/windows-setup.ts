import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import { readConfig } from '../config/index.ts';
import { acquireLock, AlreadyRunningError, lockHeld } from '../daemon/lock.ts';
import { isWindows } from '../platform/os.ts';
import { initWindowsInstall, readWindowsInstall, windowsInstallEndpoint } from '../platform/windows-install.ts';
import { canConnectWindowsHc } from '../platform/windows-hc.ts';
import { windowsCurrentSid, windowsPrivateFiles } from '../platform/windows-private.ts';
import { auditWindowsState } from '../platform/windows-state-audit.ts';
import { readWindowsSetup, windowsSetupPath, windowsTools, type WindowsSetupState, type WindowsTool } from '../platform/windows-tool-bindings.ts';
import { redact } from '../security/redact.ts';
import { init } from './init.ts';
import { selectWindowsSetupPort, windowsSetupBackground, windowsSetupConversation, windowsSetupPhase } from './windows-setup-evidence.ts';
import { applyWindowsSetupAccount, probeWindowsSetupAccount, windowsSetupAccountFingerprint, windowsSetupActiveAccount } from './windows-setup-account.ts';
import { WINDOWS_PERCENT_PATH_MESSAGE, windowsPercentPathIssue } from '../platform/windows-setup-paths.ts';
import { discoverWindowsTool, installWindowsTool, minimumWindowsTool, probeExecutable, probeWindowsTool, type ToolProbe } from './windows-tool-setup.ts';
import { prepareWindowsClaudeOnboarding } from './windows-claude-onboarding.ts';

const writeState = (home: string, state: WindowsSetupState) => windowsPrivateFiles.write(windowsSetupPath(home), JSON.stringify(state) + '\n');
const setupLockPath = (root: string, sid: string) => join(root, `setup-${sid}.lock`);

export async function withWindowsSetupLock<T>(root: string, sid: string, action: (assertLocked: () => void) => Promise<T>): Promise<T> {
  if (!/^S-1(?:-\d+)+$/.test(sid)) throw new Error('Windows 引导写入锁的 SID 无效');
  const unlock = acquireLock(setupLockPath(root, sid));
  try {
    return await action(() => {
      if (!unlock.intact()) throw new Error('Windows 引导写入锁已变化');
    });
  } finally { unlock(); }
}

function localData(): string {
  const local = process.env.LOCALAPPDATA;
  if (!local || !/^[a-z]:[\\/]/i.test(local) || !win32.isAbsolute(local)) throw new Error('Windows LOCALAPPDATA 无效');
  return realpathSync.native(local);
}

function protectSetupDirectory(path: string): void {
  mkdirSync(path, { recursive: true });
  if (auditWindowsState(path).length) throw new Error('Windows 引导目录无法使用私有权限：' + path);
}

function toolProbes(local: string, state?: WindowsSetupState) {
  const inspect = (tool: WindowsTool): ToolProbe => {
    const binding = state?.bindings[tool];
    return binding ? probeWindowsTool(tool, binding.path, binding, tool === 'git' ? state?.bindings.git?.bash : undefined)
      : discoverWindowsTool(tool, local);
  };
  return { node: probeExecutable(process.execPath, minimumWindowsTool.node), ...Object.fromEntries(windowsTools.map(tool => [tool, inspect(tool)])) } as
    Record<WindowsTool | 'node', ToolProbe>;
}

async function status(home: string, local: string, sid: string) {
  const state = readWindowsSetup(home, () => sid);
  const tools = toolProbes(local, state);
  if (Object.values(tools).some(tool => tool.reason === 'path-percent')) throw new Error(WINDOWS_PERCENT_PATH_MESSAGE);
  const bound = Boolean(state && windowsTools.every(tool => state.bindings[tool] !== undefined));
  const toolsReady = bound && Object.values(tools).every(tool => tool.usable);
  const install = bound ? readWindowsInstall(home) : undefined;
  const config = install?.sid === sid && existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
  const initialized = Boolean(config?.app && install?.hcExecutable?.toLowerCase() === state?.bindings.hc?.path.toLowerCase());
  const background = Boolean(initialized && state && config && await windowsSetupBackground(home, config, state));
  const chat = background && state ? windowsSetupConversation(home, state.marker) : { paired: false, round: false };
  const account = Boolean(chat.paired && state?.accountProof && !state.pendingAccount && config
    && (chat.round || state.accountProof === windowsSetupAccountFingerprint(home, windowsSetupActiveAccount(config), state)));
  const evidence = { tools: toolsReady, initialized, background, paired: chat.paired, account, round: Boolean(chat.round && state?.accountProof && !state.pendingAccount) };
  return { phase: windowsSetupPhase(evidence), evidence, tools, bound, marker: account ? state!.marker : null };
}

function roundStatus(home: string, sid: string, clientId?: string) {
  // The desktop has already run the full status check. Poll only the account
  // proof and reply evidence, without spawning every installed tool again.
  const state = readWindowsSetup(home, () => sid);
  const install = readWindowsInstall(home);
  if (!state?.accountProof || state.pendingAccount || install?.sid !== sid)
    throw new Error('Windows 引导账号状态不可用');
  const config = readConfig(home);
  const chat = windowsSetupConversation(home, state.marker, clientId);
  if (!chat.paired) throw new Error('Windows 引导配对状态不可用');
  if (!chat.round && state.accountProof !== windowsSetupAccountFingerprint(home, windowsSetupActiveAccount(config), state))
    throw new Error('Windows 引导账号已变化');
  return { phase: chat.round ? 'first-round-complete' : 'account-ready', marker: state.marker, failure: chat.failure };
}

function options(args: string[]): { agent: 'claude' | 'codex'; port?: number } {
  const [agentFlag, agent, portFlag, portArg] = args;
  const port = Number(portArg);
  if ((args.length !== 2 && args.length !== 4) || agentFlag !== '--agent' || (agent !== 'claude' && agent !== 'codex')
    || (args.length === 4 && (portFlag !== '--port' || !/^\d+$/.test(portArg ?? '') || port < 1 || port > 65535)))
    throw new Error('用法：heya setup windows init --agent claude|codex [--port <端口>] --json');
  return { agent, port: portArg === undefined ? undefined : port };
}

async function initialize(home: string, local: string, state: WindowsSetupState, selected: ReturnType<typeof options>) {
  const probes = toolProbes(local, state);
  const hc = state.bindings.hc;
  if (!hc || !windowsTools.every(tool => state.bindings[tool] && probes[tool].usable) || !probes.node.usable)
    throw new Error('Windows 引导须先绑定并验证全部工具');
  if (!existsSync(join(home, 'config.json'))) {
    const port = await selectWindowsSetupPort(selected.port);
    if (selected.agent === 'claude') prepareWindowsClaudeOnboarding();
    init(home, { ...selected, port, home: homedir() });
  } else {
    const current = readConfig(home);
    if (current.app && current.agent?.kind === 'claude') prepareWindowsClaudeOnboarding();
  }
  const config = readConfig(home);
  if (!config.app || !config.agent) throw new Error('现有 heya 配置缺少桌面端或主导配置');
  const existing = readWindowsInstall(home);
  if (existing && existing.hcExecutable?.toLowerCase() !== hc.path.toLowerCase()) {
    const endpoint = windowsInstallEndpoint(home, () => state.sid);
    if (lockHeld(join(home, 'daemon.lock')) || (endpoint && await canConnectWindowsHc(endpoint.address)))
      throw new Error('现有 Windows 后台或 hc 仍在运行，无法切换工具绑定');
  }
  initWindowsInstall(home, false, undefined, state.sid, hc.path);
}

export async function windowsSetupCli(home: string, args: string[], out = console.log): Promise<number> {
  const [step, ...tail] = args;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  try {
    if (!isWindows || process.arch !== 'x64') throw new Error('Windows 引导命令需要 Windows x64');
    if (tail.pop() !== '--json') throw new Error('Windows 引导命令需要 --json');
    const canonical = resolve(home);
    const pathIssue = windowsPercentPathIssue(canonical);
    if (pathIssue) throw new Error(pathIssue);
    const local = localData(), sid = windowsCurrentSid();
    const read = () => status(canonical, local, sid);
    let result;
    if ((step === 'check' || step === 'status') && tail.length === 0) result = await read();
    else if (step === 'round-status' && (tail.length === 0 || tail.length === 1 && /^[a-f0-9-]{36}$/.test(tail[0]!)))
      result = roundStatus(canonical, sid, tail[0]);
    else {
      const tool = tail[0] as WindowsTool;
      const ensure = step === 'ensure-tool' && windowsTools.includes(tool) && (tail.length === 1 || (tail.length === 3 && tail[1] === '--path'));
      const selected = step === 'init' ? options(tail) : undefined;
      const accountStep = (step === 'probe-account' || step === 'apply-account') && tail.length === 1;
      if (process.env.HEYA_AGENT_TOKEN) throw new Error('Windows 引导写入只能由本机用户运行');
      if (!ensure && !selected && !accountStep) throw new Error('未知 Windows 引导步骤或参数');
      const root = join(local, 'Heya');
      const locks = join(root, 'setup-locks');
      protectSetupDirectory(locks);
      process.once('SIGINT', cancel);
      process.once('SIGTERM', cancel);
      result = await withWindowsSetupLock(locks, sid, async assertLocked => {
        protectSetupDirectory(canonical);
        protectSetupDirectory(dirname(windowsSetupPath(canonical)));
        const state = readWindowsSetup(canonical, () => sid) ?? { schema: 1, sid, bindings: {}, marker: `[heya-setup:${randomBytes(16).toString('hex')}]` };
        let accountResult;
        if (ensure) {
          const previous = state.bindings[tool];
          const oldBash = tool === 'git' ? state.bindings.git?.bash : undefined;
          const explicit = tail[2];
          const issue = windowsPercentPathIssue(canonical, [explicit]);
          if (issue) throw new Error(issue);
          let checked = explicit ? probeWindowsTool(tool, explicit) : previous
            ? probeWindowsTool(tool, previous.path, previous, oldBash) : discoverWindowsTool(tool, local);
          if (!explicit && previous && !checked.usable) checked = discoverWindowsTool(tool, local);
          if (checked.reason === 'path-percent') throw new Error(WINDOWS_PERCENT_PATH_MESSAGE);
          if (!checked.usable) {
            if (explicit && checked.reason !== 'too-old' && checked.reason !== 'non-native') throw new Error('所选 Windows 工具无法绑定：' + checked.reason);
            const toolsRoot = join(root, 'tools');
            protectSetupDirectory(toolsRoot);
            checked = await installWindowsTool(tool, toolsRoot, controller.signal);
          }
          const binding = checked.binding;
          if (!binding || (tool === 'git' && !checked.bash)) throw new Error('Windows 工具验证失败');
          const installedHc = tool === 'hc' ? readWindowsInstall(canonical)?.hcExecutable : undefined;
          const currentHc = previous?.path ?? installedHc;
          if (tool === 'hc' && currentHc && currentHc.toLowerCase() !== binding.path.toLowerCase()) {
            const endpoint = windowsInstallEndpoint(canonical, () => sid);
            if (lockHeld(join(canonical, 'daemon.lock')) || (endpoint && await canConnectWindowsHc(endpoint.address)))
              throw new Error('现有 Windows 后台或 hc 仍在运行，无法切换工具绑定');
          }
          if (tool === 'git') state.bindings.git = { ...binding, bash: checked.bash! };
          else state.bindings[tool] = binding;
        } else if (selected) {
          await initialize(canonical, local, state, selected);
        } else {
          const before = await read();
          if (!before.evidence.tools || !before.evidence.initialized || !before.evidence.background || !before.evidence.paired)
            throw new Error('Windows 引导须先启动后台并配对桌面');
          const checkWrite = () => { controller.signal.throwIfAborted(); assertLocked(); };
          if (step === 'probe-account') accountResult = probeWindowsSetupAccount(canonical, tail[0]!, state, checkWrite);
          else applyWindowsSetupAccount(canonical, tail[0]!, state, checkWrite);
        }
        controller.signal.throwIfAborted();
        assertLocked();
        writeState(canonical, state);
        return { ...await read(), ...accountResult };
      });
    }
    out(JSON.stringify({ schema: 1, ok: true, step, ...result }));
    return 0;
  } catch (error) {
    const code = controller.signal.aborted ? 'cancelled' : error instanceof AlreadyRunningError ? 'busy' : 'failed';
    out(JSON.stringify({ schema: 1, ok: false, step: step ?? null, error: { code, message: redact((error as Error).message) } }));
    return 1;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}
