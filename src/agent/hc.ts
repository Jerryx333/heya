import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { startPopupKeys } from './popup.ts';
import { agyStartArgv } from './runners/agy.ts';
import { agyFault } from './runners/agy-fault.ts';
import type { StartAgentOptions } from './herdr.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { codexPasteChars, codexPasteText, HcAttach, localStream, type StreamOpener } from './hc-attach.ts';
import { shellQuote } from '../security/shell.ts';
import { readWindowsSetup, verifyWindowsBinding, windowsBoundAgentEnv } from '../platform/windows-tool-bindings.ts';
import { authorizeHcConnection, commands, connectHc, hcTerminalEnv, invalidateHcConnection, isWindows, heyaStateHome } from '../platform/index.ts';
import { tomlString } from './api.ts';
import { probeWindowsCliVersion, WINDOWS_CLI_PATH_FIX } from './windows-cli-version.ts';
import type { Commands } from '../platform/types.ts';
import type { AgentConfig } from '../config/index.ts';
import {
  HerdrError, WindowsCliVersionError, type CreateWorkspaceOptions, type PromptReport, type HerdrAgent, type HerdrAgentStatus, type HerdrExit, type HerdrWorkspace,
  type StartClaudeOptions, type StartClaudeResult, type StartCodexOptions,
} from './herdr.ts';

// herdr-core (`hc`) as the agent runtime, over its JSON-RPC socket, so tokens never
// appear in any process's argv. A Mac start's first prompt may: it is the program's
// positional argument, visible in `ps` for as long as the agent runs (the
// single-user Mac trade-off accepted 2026-10-21, docs/design/agent.md). hc has no
// workspaces or panes: one terminal per agent, named after it, running Claude or
// codex. A workspace is only reserved until the agent starts. When the agent
// exits its terminal finishes, which heya treats as a lost pane.
export type HcCall = (method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal) => Promise<unknown>;
export type HcOptions = { socketPath: string; session?: string; windows?: boolean; shell?: string; timeoutMs?: number; pollMs?: number; commands?: Commands; openStream?: StreamOpener };

export { hcSocketPath, START_LINE_LIMIT } from '../platform/index.ts';

const OUTPUT_LIMIT = 4 * 1024 * 1024;
// One connection per call: plain mode, one JSON line each way.
export function socketCall(socketPath: string, authorize = isWindows ? authorizeHcConnection : undefined): HcCall {
  return async (method, params, timeoutMs, signal) => {
    if (authorize) {
      if (signal?.aborted) throw new HerdrError(method, 'aborted', 'call aborted');
      try { await authorize(socketPath); }
      catch { throw new HerdrError(method, 'hc_identity_conflict', 'Windows hc 管道身份冲突或无法核验'); }
      if (signal?.aborted) throw new HerdrError(method, 'aborted', 'call aborted');
    }
    return callSocket(socketPath, method, params, timeoutMs, signal);
  };
}

function callSocket(socketPath: string, method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = connectHc(socketPath);
    let buffer = '';
    let done = false;
    const finish = (error: HerdrError | undefined, value?: unknown) => {
      if (done) return;
      done = true;
      if (error) invalidateHcConnection(socketPath);
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(new HerdrError(method, 'aborted', 'call aborted'));
    const timer = setTimeout(() => finish(new HerdrError(method, 'timeout', 'call timed out')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n'));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > OUTPUT_LIMIT) { finish(new HerdrError(method, 'output_limit', 'response too large')); return; }
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: unknown;
        try { message = JSON.parse(line); } catch { finish(new HerdrError(method, 'protocol', 'invalid JSON response')); return; }
        if (object(message) && message.id === 1) { finish(undefined, message); return; }
      }
    });
    socket.on('error', () => finish(new HerdrError(method, 'unavailable', 'core not reachable')));
    socket.on('close', () => finish(new HerdrError(method, 'unavailable', 'connection closed')));
  });
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
// How the ended terminal's process finished: only values shaped like what hc reports,
// never a message or anything the agent printed.
function terminalExit(record: Record<string, unknown> | undefined): HerdrExit | undefined {
  if (!record) return undefined;
  const exit: HerdrExit = {};
  if (typeof record.exit_code === 'number' && Number.isSafeInteger(record.exit_code) && record.exit_code >= 0) exit.code = record.exit_code;
  if (typeof record.signal === 'string' && /^[A-Za-z0-9_+-]{1,32}$/.test(record.signal)) exit.signal = record.signal;
  if (typeof record.reason === 'string' && /^[a-z_]{1,32}$/.test(record.reason)) exit.reason = record.reason;
  return exit;
}
// hc's error kinds, as the codes heya already acts on for herdr.
const CODES: Record<string, string> = { blocked: 'agent_blocked', not_found: 'agent_not_found', finished: 'agent_not_found' };
const STATUSES: readonly string[] = ['idle', 'working', 'blocked', 'done'];
const START_QUIET_MS = 15_000;
// How long the checkup's start looks again at a popup it just answered before taking it as not closed: a
// Task's settle (session.ts POPUP_SETTLE_MS, docs/design/agent.md), and how long a popup must have been on
// screen before it is answered.
const POPUP_SETTLE_MS = 10_000;
const DOCTOR_POPUP_READY_MS = 1_000;
type Reserved = { cwd: string; env: Record<string, string> };

// The program and its arguments a session starts with, apart from the parts that
// belong to one session (its settings file, plugin directory, hooks). Shared with
// the checkup's real start (src/setup/heya-doctor.ts): that must start the
// Agent exactly as a Task does, so there is no second copy to drift.
export type AgentArgvOptions = {
  settingsPath?: string; model?: string; effort?: Exclude<StartClaudeOptions['effort'], 'ultra'>;
  resumeSessionId?: string; pluginDir?: string;
};
// The settings keys that keep Claude Code's start off the dialogs a Task never stops on (session.ts writes them
// into every session's settings; the checkup's real start writes only these): the warning that
// --dangerously-skip-permissions brings at every start, and the owner's user-level CLAUDE.md and
// rules, which Claude would otherwise find up from a cwd under ~ (docs/design/agent.md「启动弹窗自动处理」).
export function claudeStartSettings(userConfig: string): { skipDangerousModePermissionPrompt: true; claudeMdExcludes: string[] } {
  return { skipDangerousModePermissionPrompt: true, claudeMdExcludes: [join(userConfig, 'CLAUDE.md'), join(userConfig, 'rules', '**')] };
}
export function claudeStartArgv(options: AgentArgvOptions): string[] {
  const argv = ['claude', '--dangerously-skip-permissions'];
  // Only project and local settings: the owner's user-level CLAUDE.md, hooks,
  // plugins and skills stay out (heya's own come from --settings and --plugin-dir).
  argv.push('--setting-sources', 'project,local');
  if (options.settingsPath !== undefined) argv.push('--settings', options.settingsPath);
  if (options.pluginDir !== undefined) argv.push('--plugin-dir', options.pluginDir);
  if (options.model !== undefined) argv.push('--model', options.model);
  if (options.effort !== undefined) argv.push('--effort', options.effort);
  if (options.resumeSessionId !== undefined) argv.push('--resume', options.resumeSessionId);
  return argv;
}
export function codexStartArgv(options: { resumeSessionId?: string; model?: string; effort?: StartCodexOptions['effort']; config: string[] }): string[] {
  const argv = ['codex'];
  if (options.resumeSessionId !== undefined) argv.push('resume', options.resumeSessionId);
  argv.push('--dangerously-bypass-hook-trust', '--ask-for-approval', 'never', '--sandbox', 'danger-full-access');
  if (options.model !== undefined) argv.push('-m', options.model);
  if (options.effort !== undefined) argv.push('-c', `model_reasoning_effort="${options.effort}"`);
  for (const value of options.config) argv.push('-c', value);
  return argv;
}
// The program and arguments the checkup's real start uses: exactly what a Task
// starts, without its settings file, hooks or plugin directory. Claude Code gets the
// checkup's own settings file (doctor-start.ts: only claudeStartSettings) and codex the trust
// override for its folder, as a Task's start has both (session.ts). agy trusts its folder
// through --settings and runs without skipping permissions.
export function doctorStartArgv(kind: 'claude' | 'codex' | 'agy', options: { model?: string; effort?: AgentConfig['effort']; cwd?: string; settings?: string }): string[] {
  if (kind === 'agy') return agyStartArgv({ cwd: options.cwd ?? process.cwd(), ...(options.model === undefined ? {} : { model: options.model }), ...(options.effort === undefined ? {} : { effort: options.effort }) }).filter(arg => arg !== '--dangerously-skip-permissions');
  return kind === 'claude'
    ? claudeStartArgv({ ...(options.settings === undefined ? {} : { settingsPath: options.settings }), ...(options.model === undefined ? {} : { model: options.model }), ...(options.effort === undefined ? {} : { effort: options.effort === 'ultra' ? 'max' : options.effort }) })
    : codexStartArgv({ config: options.cwd === undefined ? [] : [`projects.${tomlString(options.cwd)}.trust_level="trusted"`],
      ...(options.model === undefined ? {} : { model: options.model }), ...(options.effort === undefined ? {} : { effort: options.effort }) });
}
// The same command as one line a terminal can run, for the check's 「打开终端看」
// button, so the friend sees what the Agent reports.
export function doctorStartCommand(kind: 'claude' | 'codex' | 'agy', options: { model?: string; effort?: AgentConfig['effort']; cwd?: string; settings?: string }): string {
  return `exec ${doctorStartArgv(kind, options).map(shellQuote).join(' ')}`;
}
// What a checkup's temporary terminal came to. `screen` is the last lines
// hc still had, before the terminal is killed and removed.
export type DoctorStartResult = {
  status: 'ready' | 'exited' | 'blocked' | 'timeout'; agent?: HerdrAgent; exit?: HerdrExit; screen: string;
  // Set when a heya-doctor-* terminal record could not be removed.
  leftover?: string;
  // The start popups answered on the way, as a Task's start answers them.
  answered?: string[];
};

export class Hc {
  private readonly options: HcOptions;
  private readonly call: HcCall;
  private readonly versionFailures = new Map<string, { path?: string; retryAt: number; message: string }>();
  private readonly reserved = new Map<string, Reserved>();
  constructor(options: HcOptions, call: HcCall = socketCall(options.socketPath)) {
    this.options = options;
    this.call = call;
  }

  private async request(method: string, params: Record<string, unknown>, timeoutMs = this.options.timeoutMs ?? 10_000, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let message: unknown;
    try { message = await this.call(method, params, timeoutMs, signal); }
    catch (error) {
      if (error instanceof HerdrError) throw error;
      throw new HerdrError(method, 'unavailable', 'call failed');
    }
    if (!object(message)) throw new HerdrError(method, 'protocol', 'invalid response');
    if (object(message.error)) {
      const kind = object(message.error.data) && typeof message.error.data.kind === 'string' ? message.error.data.kind : 'unknown';
      // Never pass hc's message on: it may quote a name or the text sent.
      throw new HerdrError(method, CODES[kind] ?? (/^[a-z_]{1,40}$/.test(kind) ? kind : 'unknown'), 'core refused the call', undefined, true);
    }
    if (!object(message.result)) throw new HerdrError(method, 'protocol', 'missing result');
    return message.result;
  }
  private name(command: string, name: string): void {
    // hc reads a name shaped like an address (t7) as one.
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || /^t\d/.test(name)) throw new HerdrError(command, 'usage', 'invalid agent name');
  }
  private async terminal(name: string, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    try { return await this.request('terminal.get', { terminal: name }, undefined, signal); }
    catch (error) { if (error instanceof HerdrError && error.code === 'agent_not_found') return undefined; throw error; }
  }
  private agent(name: string, record: Record<string, unknown>): HerdrAgent {
    const state = object(record.status) ? record.status.state : undefined;
    // error ends a turn too: the agent waits for input again.
    const status = (state === 'error' ? 'done' : typeof state === 'string' && STATUSES.includes(state) ? state : 'unknown') as HerdrAgentStatus;
    // The program it runs: `exec …` leaves the agent in the login shell's process.
    const pid = typeof record.pid === 'number' && Number.isSafeInteger(record.pid) && record.pid > 1 ? { pid: record.pid } : {};
    const kind = object(record.status) ? record.status.kind : undefined;
    const blockedKind = status === 'blocked' && (kind === 'permission' || kind === 'question' || kind === 'auth') ? kind : undefined;
    const turn = typeof record.turn === 'number' && Number.isSafeInteger(record.turn) && record.turn >= 0 ? record.turn : undefined;
    return { name, agent_status: status, pane_id: name, ...pid, ...(blockedKind ? { blockedKind } : {}), ...(turn === undefined ? {} : { turn }) };
  }

  private readonly agyTerminals = new Set<string>();
  private async statusWithScreen(name: string, record: Record<string, unknown>): Promise<HerdrAgent> {
    const agent = this.agent(name, record);
    if (agent.agent_status === 'blocked' && this.agyTerminals.has(name)) {
      const screen = await this.screen(name);
      if (/Sign-in update needed/i.test(screen) && !agyFault(screen)) return { ...agent, agent_status: 'idle' };
    }
    return agent;
  }

  async sessionRunning(): Promise<boolean> {
    try { await this.request('server.status', {}); return true; }
    catch (error) { if (error instanceof HerdrError && error.code === 'unavailable') return false; throw error; }
  }
  async createWorkspace(options: CreateWorkspaceOptions): Promise<HerdrWorkspace> {
    this.name('workspace create', options.label);
    for (const [key, value] of Object.entries(options.env)) {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || /[\0\r\n]/.test(value)) throw new HerdrError('workspace create', 'usage', 'invalid workspace environment');
    }
    this.reserved.set(options.label, { cwd: options.cwd, env: { ...options.env } });
    return { paneId: options.label, workspaceId: options.label, terminalId: options.label };
  }
  async paneTerminal(paneId: string): Promise<string | undefined> {
    const record = await this.terminal(paneId);
    return record?.state === 'live' ? paneId : undefined;
  }
  async closeWorkspace(workspaceId: string): Promise<void> {
    this.agyTerminals.delete(workspaceId);
    this.reserved.delete(workspaceId);
    try { await this.request('terminal.kill', { terminal: workspaceId }); }
    catch (error) { if (!(error instanceof HerdrError) || error.code !== 'agent_not_found') throw error; }
    // Still ending after the hangup: the next start of this name removes it.
    try { await this.request('terminal.rm', { terminal: workspaceId }); }
    catch (error) { if (error instanceof HerdrError && error.code === 'unavailable') throw error; }
  }
  private async checkedWindowsCli(kind: 'claude' | 'codex', cwd: string, home: string) {
    const bindings = readWindowsSetup(home)?.bindings;
    const binding = bindings?.[kind];
    if (binding) return { path: verifyWindowsBinding(binding), env: windowsBoundAgentEnv(bindings, kind) };
    const path = commands.findExecutable(kind), cached = this.versionFailures.get(kind);
    if (cached && cached.path === path && cached.retryAt > Date.now()) throw new WindowsCliVersionError(cached.message);
    const checked = await probeWindowsCliVersion(kind, path, cwd);
    if (!checked.problem) {
      this.versionFailures.delete(kind);
      return { path: path! };
    }
    const message = checked.problem + WINDOWS_CLI_PATH_FIX;
    this.versionFailures.set(kind, { ...(path === undefined ? {} : { path }), retryAt: Date.now() + 15_000, message });
    throw new WindowsCliVersionError(message);
  }
  private async start(command: string, options: { name: string; paneId: string; timeoutMs?: number; env?: Record<string, string>; pathPrefix?: string }, argv: string[], firstPrompt?: string): Promise<StartClaudeResult> {
    this.name(command, options.name);
    const reserved = this.reserved.get(options.paneId);
    if (options.paneId !== options.name || !reserved) throw new HerdrError(command, 'pane_not_found', 'workspace not reserved');
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new HerdrError(command, 'usage', 'invalid timeout');
    if (isWindows && argv[0] !== 'agy') {
      try {
        const checked = await this.checkedWindowsCli(argv[0] as 'claude' | 'codex', reserved.cwd, reserved.env.HEYA_HOME ?? heyaStateHome());
        argv[0] = checked.path;
        Object.assign(reserved.env, checked.env);
      }
      catch (error) { this.reserved.delete(options.paneId); throw error; }
    }
    // A finished terminal of the same name would only hold its records.
    try { await this.request('terminal.rm', { terminal: options.name }); } catch { /* None, or still live. */ }
    const launcher = this.options.commands ?? commands;
    if (argv[0] === 'agy') this.agyTerminals.add(options.name);
    else this.agyTerminals.delete(options.name);
    const launch = launcher.agentLaunch(argv, firstPrompt, this.options.shell, options.pathPrefix);
    // A launch that always defers the first prompt cannot have consumed it if hc disconnects.
    const mayHaveCarried = !(launch.promptDropped && launcher.alwaysDefersFirstPrompt);
    try {
      await this.request('terminal.run', { name: options.name, cwd: reserved.cwd, env: hcTerminalEnv(this.options.socketPath, this.options.session ?? 'heya', { ...reserved.env, ...options.env }, this.options.windows), no_parent: true,
        labels: { heya: 'agent' }, argv: launch.argv });
    } catch (error) {
      // A run hc refused reserved nothing: the next start of this name must not
      // think it still has a workspace. A core refusal is also proof the
      // process never ran; a lost connection may have run it all the same.
      this.reserved.delete(options.paneId);
      if (error instanceof HerdrError && mayHaveCarried && !error.refused) error.ran = true;
      throw error;
    }
    this.reserved.delete(options.paneId);
    try {
      const started = await this.ready(command, options.name, timeoutMs);
      return launch.promptDropped ? { ...started, promptDropped: true } : started;
    } catch (error) {
      // Past terminal.run the process may already carry the first prompt.
      if (error instanceof HerdrError && mayHaveCarried) error.ran = true;
      throw error;
    }
  }
  // Ready once it reports a status, within a second or two. Claude reports none
  // on its start popups: after a quiet spell the caller reads the screen.
  private async ready(command: string, name: string, timeoutMs: number): Promise<StartClaudeResult> {
    const deadline = Date.now() + Math.min(timeoutMs, START_QUIET_MS);
    for (;;) {
      const record = await this.terminal(name);
      if (!record || record.state !== 'live') throw new HerdrError(command, 'agent_exited', 'agent exited while starting', terminalExit(record));
      const agent = await this.statusWithScreen(name, record);
      if (agent.agent_status === 'blocked') return { status: 'blocked', code: 'agent_not_ready',
        ...(agent.blockedKind ? { blockedKind: agent.blockedKind } : {}), ...(agent.turn === undefined ? {} : { turn: agent.turn }) };
      if (agent.agent_status !== 'unknown') return { status: 'ready', agent };
      // Still no status of its own (its login shell may wait on a key before the agent is even up): not a dialog herdr saw.
      if (Date.now() >= deadline) return { status: 'blocked', code: 'agent_not_ready', quiet: true };
      await new Promise(resolve => setTimeout(resolve, this.options.pollMs ?? 250));
    }
  }
  async startAgent(options: StartAgentOptions): Promise<StartClaudeResult> {
    const result = await this.start('agent start', { ...options, paneId: options.paneId ?? options.name }, options.argv);
    return options.firstPrompt && !options.argv.includes('-i') ? { ...result, promptDropped: true } : result;
  }
  async startClaude(options: StartClaudeOptions): Promise<StartClaudeResult> {
    return this.start('agent start', options, claudeStartArgv(options), options.prompt);
  }
  // Full access, never asking: heya's PreToolUse guard is the gate (as with Claude).
  async startCodex(options: StartCodexOptions): Promise<StartClaudeResult> {
    // A thread ID or model starting with `-` would be read as an option.
    if (options.resumeSessionId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(options.resumeSessionId)) throw new HerdrError('agent start', 'usage', 'invalid resume id');
    if (options.model !== undefined && !/^[A-Za-z0-9]/.test(options.model)) throw new HerdrError('agent start', 'usage', 'invalid model');
    for (const value of options.config) if (/[\0\r\n]/.test(value)) throw new HerdrError('agent start', 'usage', 'invalid config');
    // After the overrides, so a resume's first prompt is still the last argument.
    return this.start('agent start', options, codexStartArgv(options), options.prompt);
  }
  // The checkup's real start: a temporary terminal in the checkup's own
  // folder, through the same login shell and with the same argv as a Task, no
  // hooks and only the checkup's settings file (doctorStartArgv); start popups answered as a Task's are. Whatever happened — ready, exit, dialog, timeout or a
  // socket fault — it is killed and removed; `leftover` names it if that failed.
  async startDoctor(kind: 'claude' | 'codex' | 'agy', options: { name: string; cwd: string; timeoutMs?: number; model?: string; effort?: AgentConfig['effort']; settings?: string }): Promise<DoctorStartResult> {
    this.name('doctor start', options.name);
    let result: DoctorStartResult | undefined;
    const answered: string[] = [];
    try {
      await this.createWorkspace({ label: options.name, cwd: options.cwd, env: {} });
      try {
        const timeoutMs = options.timeoutMs ?? 15_000, deadline = Date.now() + timeoutMs;
        let started = await this.start('doctor start', { name: options.name, paneId: options.name, timeoutMs }, doctorStartArgv(kind, options));
        // A start popup a Task's start answers is answered here the same way (popup.ts startPopupKeys):
        // each kind once, so one that comes back, one not known, or keys that do nothing stay `blocked`.
        // After the keys the same popup stays on screen, and herdr's status with it, until Claude redraws: it
        // is looked at again for up to POPUP_SETTLE_MS (a Task's 10 s, session.ts) before it counts as not closed.
        // A popup just drawn may not take keys yet (example-mac-b 2026-11-26: keys sent at once lost the arrow and
        // the Enter chose "No, exit", 2 of 2; a second later 3 of 3 went through), so it is answered once it has
        // been on screen DOCTOR_POPUP_READY_MS.
        // No popup it knows on screen (half drawn, or cleared while herdr still says blocked) is looked at again
        // for DOCTOR_POPUP_READY_MS before the start counts as stopped on something else (DeepSeek review).
        let sentAt = -Infinity, seen: { kind: string; at: number } | undefined, none = -Infinity;
        while (started.status === 'blocked' && Date.now() < deadline) {
          const popup = startPopupKeys(kind, stripVTControlCharacters(await this.screen(options.name, 40)));
          if (!popup) none = Number.isFinite(none) ? none : Date.now(); else none = -Infinity;
          if (popup && popup.kind === answered.at(-1) && Date.now() - sentAt < POPUP_SETTLE_MS) {
            await delay(this.options.pollMs ?? 250);
          } else if (!popup && Date.now() - none < DOCTOR_POPUP_READY_MS) {
            await delay(this.options.pollMs ?? 250);
          } else {
            if (!popup || answered.includes(popup.kind)) break;
            if (seen?.kind !== popup.kind) seen = { kind: popup.kind, at: Date.now() };
            if (Date.now() - seen.at < DOCTOR_POPUP_READY_MS) await delay(this.options.pollMs ?? 250);
            else {
              await this.sendKeys(options.name, popup.keys);
              answered.push(popup.kind);
              sentAt = Date.now();
            }
          }
          started = await this.ready('doctor start', options.name, Math.max(1, deadline - Date.now()));
        }
        // No status of its own for the whole wait is a start that did not come up, not a dialog herdr saw.
        const status = started.status === 'blocked' && started.quiet ? 'timeout' : started.status;
        result = { status, ...(started.status === 'ready' ? { agent: started.agent } : {}), screen: await this.screen(options.name),
          ...(answered.length ? { answered } : {}) };
      } catch (error) {
        if (!(error instanceof HerdrError) || error.code !== 'agent_exited') throw error;
        result = { status: 'exited', screen: await this.screen(options.name), ...(error.exit ? { exit: error.exit } : {}), ...(answered.length ? { answered } : {}) };
      }
    } finally {
      // Always: a start that threw at `terminal.run`, a poll that lost the
      // socket, a daemon shutting down — none may leave the Agent's terminal.
      const leftover = await this.cleanupDoctorTerminal(options.name);
      if (result !== undefined && leftover) result.leftover = options.name;
    }
    return result!;
  }
  // Kill, remove, then look twice: a terminal still ending can refuse the first rm.
  private async cleanupDoctorTerminal(name: string): Promise<boolean> {
    try { await this.closeWorkspace(name); } catch { /* Reported by the record below. */ }
    let record = await this.terminal(name).catch(() => undefined);
    for (let i = 0; record !== undefined && i < 10; i++) {
      try { await this.request('terminal.rm', { terminal: name }); } catch { /* Try again. */ }
      await new Promise(resolve => setTimeout(resolve, 100));
      record = await this.terminal(name).catch(() => undefined);
    }
    return record !== undefined;
  }
  // The checkup's terminals still in hc, by name. `terminal.list` answers
  // an object whose `terminals` array has each terminal's `name`; a core that
  // does not know the call, or is not running, simply has none here.
  async doctorTerminals(): Promise<string[]> {
    let message: unknown;
    try { message = await this.call('terminal.list', {}, this.options.timeoutMs ?? 10_000); }
    catch { return []; }
    if (!object(message) || !object(message.result)) return [];
    const found = message.result.terminals;
    const list = Array.isArray(found) ? found : object(found) ? Object.values(found) : [];
    return list.flatMap(item => object(item) && typeof item.name === 'string' && item.name.startsWith('heya-doctor-') ? [item.name] : []);
  }
  // A daemon start sweeps what an earlier checkup or a killed daemon left.
  // Returns the heya-doctor-* names still there afterwards.
  async sweepDoctorTerminals(): Promise<string[]> {
    for (const name of await this.doctorTerminals()) {
      try { await this.request('terminal.kill', { terminal: name }); } catch { /* Finished already. */ }
      for (let i = 0; i < 10; i++) {
        try { await this.request('terminal.rm', { terminal: name }); } catch { /* Still ending. */ }
        if (await this.terminal(name).catch(() => undefined) === undefined) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    return this.doctorTerminals();
  }
  private async screen(name: string, lines = 20): Promise<string> {
    try { return await this.readAgent(name, lines); } catch { return ''; }
  }
  private async pastePrompt(name: string, text: string, beforePaste?: () => Promise<boolean>): Promise<string> {
    const terminal = await this.terminal(name);
    if (terminal?.state !== 'live') throw new HerdrError('agent prompt', 'agent_not_found', 'terminal is not live');
    const { agent_status: status } = await this.statusWithScreen(name, terminal);
    if (status === 'blocked' || beforePaste && status === 'working') {
      throw new HerdrError('agent prompt', 'agent_blocked', 'terminal is blocked');
    }
    const { address, cols, rows } = terminal;
    if (typeof address !== 'string' || typeof cols !== 'number' || typeof rows !== 'number') {
      throw new HerdrError('agent prompt', 'protocol', 'missing terminal address or size');
    }
    const { attach } = await HcAttach.open(this.options.openStream ?? localStream(this.options.socketPath), {
      terminal: address, cols, rows, observe: false,
    }, { data() {}, resize() {}, closed() {} });
    try {
      if (beforePaste && !await beforePaste()) throw new HerdrError('agent prompt', 'agent_blocked', 'composer is not empty or session changed');
    } catch (error) {
      attach.close();
      throw error;
    }
    if (attach.closed) throw new HerdrError('agent prompt', 'unavailable', 'paste stream closed');
    const paste = (content: string) => `\x1b[200~${codexPasteText(content)}\x1b[201~`;
    // The Windows Claude composer folds long pastes. Give the final marker
    // its own short bracketed paste on the same attach so it stays readable.
    const markerLine = beforePaste ? text.lastIndexOf('\n[heya-delivery:') : -1;
    const payload = markerLine < 0 ? paste(text) : paste(text.slice(0, markerLine)) + paste(text.slice(markerLine));
    await attach.finishPaste(Buffer.from(payload));
    return address;
  }
  async prompt(name: string, text: string, beforeEnter?: () => boolean | Promise<boolean>, report?: PromptReport, beforePaste?: () => Promise<boolean>): Promise<void> {
    this.name('agent prompt', name);
    if (beforeEnter) {
      let address: string;
      try { address = await this.pastePrompt(name, text, beforePaste); }
      catch (error) {
        report?.('paste', error instanceof HerdrError && error.code === 'paste_unconfirmed' ? 'unconfirmed' : 'failed');
        report?.('enter', 'skipped-paste');
        throw error;
      }
      report?.('paste', 'written');
      // Stream writes can finish before ConPTY and the CLI consume the paste.
      // Keep the short-paste wait and budget 1 ms per additional character.
      await delay(Math.min(2_000, Math.max(500, codexPasteChars(text))));
      if (beforePaste) {
        const terminal = await this.terminal(name).catch(() => undefined);
        if (terminal?.state !== 'live' || terminal.address !== address) {
          report?.('enter', 'skipped-terminal-changed');
          return;
        }
      }
      if (!await beforeEnter()) { report?.('enter', 'skipped-stale-or-claimed'); return; }
      report?.('enter', 'attempt');
      try { await this.request('terminal.keys', { terminal: address, keys: ['enter'] }); }
      catch {
        report?.('enter', 'unconfirmed');
        throw new HerdrError('agent prompt', 'enter_unconfirmed', 'paste written, Enter unconfirmed');
      }
      report?.('enter', 'rpc-ok');
      return;
    }
    // Refused while the agent shows a dialog (agent_blocked): nothing was typed.
    await this.request('terminal.send', { terminal: name, text });
  }
  async sendKeys(name: string, keys: string[]): Promise<void> {
    this.name('agent send-keys', name);
    if (keys.length === 0) throw new HerdrError('agent send-keys', 'usage', 'keys must not be empty');
    await this.request('terminal.keys', { terminal: name, keys });
  }
  async getAgent(name: string, signal?: AbortSignal): Promise<HerdrAgent | undefined> {
    this.name('agent get', name);
    const record = await this.terminal(name, signal);
    return record?.state === 'live' ? this.statusWithScreen(name, record) : undefined;
  }
  async readAgent(name: string, lines: number, signal?: AbortSignal): Promise<string> {
    this.name('agent read', name);
    if (!Number.isSafeInteger(lines) || lines <= 0) throw new HerdrError('agent read', 'usage', 'invalid line count');
    const result = await this.request('terminal.read', { terminal: name, lines }, undefined, signal);
    if (typeof result.text !== 'string') throw new HerdrError('agent read', 'protocol', 'invalid read');
    return result.text;
  }
}
