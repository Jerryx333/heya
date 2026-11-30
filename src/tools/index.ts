import { localProcesses } from '../platform/index.ts';
import type { ToolConfig } from '../config/index.ts';
import { redactValue, streamingRedactor } from '../security/redact.ts';
import type { Store } from '../store/index.ts';

const activeTools = new Set<() => void>();
export function stopTools(): void {
  for (const stop of activeTools) stop();
}

export const OUTPUT_TRUNCATED = '\n[output truncated]';

export type CommandResult = {
  stdout: string; stderr: string; exitCode: number | null; signal: string | null;
  isError: boolean; error?: string;
};

export function toolArgv(tool: ToolConfig, args: Record<string, unknown>): string[] {
  return tool.argv.map(element => {
    const match = /^\{([^{}]+)\}$/.exec(element);
    if (!match) return element;
    const value = args[match[1]];
    if (typeof value !== 'string' || value.includes('\0')) throw new Error('Invalid tool argument: expected a string without NUL');
    if (value.startsWith('-') && tool.parameters[match[1]]?.allowDash !== true) {
      throw new Error('工具参数默认不得以 - 开头；需配置 parameters.<名>.allowDash: true');
    }
    return value;
  });
}

export function toolEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(['PATH', 'HOME', 'LANG', 'HEYA_HOME']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
}

// `beforeSpawn` runs after all checks; `onRun` fires only once a process was started:
// `unknown` when it was stopped, errored or killed by a signal instead of exiting on its own.
export async function executeTool(tool: ToolConfig, args: Record<string, unknown>, signal?: AbortSignal,
  approval?: { store: Store; callId: string; tool: string }, onRun?: (outcome: 'done' | 'unknown') => void,
  beforeSpawn?: () => Promise<void>): Promise<CommandResult> {
  const failure = (error: string): CommandResult => redactValue({ stdout: '', stderr: '', exitCode: null, signal: null, isError: true, error });
  if (signal?.aborted) return failure('工具执行已中止');
  let argv: string[];
  try { argv = toolArgv(tool, args); }
  catch (error) { return failure(error instanceof Error ? error.message : 'Invalid tool arguments'); }
  if (tool.level === 'danger') {
    try {
      if (!approval || !approval.store.useApproval(approval.callId, approval.tool, args)) return failure('审批校验失败：未批准、已过期、已使用或参数不一致');
    } catch { return failure('审批校验失败'); }
  }
  if (beforeSpawn) {
    try { await beforeSpawn(); }
    catch { return failure('工具执行已中止'); }
    if (signal?.aborted) return failure('工具执行已中止');
  }
  return new Promise(resolve => {
    let stdout = '', stderr = '', error: string | undefined;
    let stdoutTruncated = false;
    const stdoutRedactor = streamingRedactor(text => {
      const remaining = tool.maxOutputChars - stdout.length;
      if (text.length > remaining) stdoutTruncated = true;
      stdout += text.slice(0, remaining);
    });
    const stderrRedactor = streamingRedactor(text => { stderr = (stderr + text).slice(-tool.maxOutputChars); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finishTimer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    let groupUnconfirmed = false;
    let child: ReturnType<typeof localProcesses.spawnDetached>;
    try { child = localProcesses.spawnDetached(argv[0], argv.slice(1), { env: toolEnvironment(), shell: false, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { resolve(failure('Cannot start tool process')); return; }
    const finish = (exitCode: number | null, exitSignal: string | null) => {
      if (finished) return;
      finished = true;
      if (groupUnconfirmed) error = '无法终止工具进程组';
      clearTimeout(timer); clearTimeout(finishTimer);
      signal?.removeEventListener('abort', abort);
      activeTools.delete(shutdown);
      child.stdout!.destroy(); child.stderr!.destroy();
      stdoutRedactor.end(); stderrRedactor.end();
      if (child.pid !== undefined) onRun?.(error || exitSignal ? 'unknown' : 'done');
      resolve(redactValue({ stdout: stdout + (stdoutTruncated ? OUTPUT_TRUNCATED : ''), stderr,
        exitCode, signal: exitSignal, isError: Boolean(error) || exitCode !== 0,
        ...(error ? { error } : exitCode !== 0 ? { error: 'Tool exited unsuccessfully' } : {}) }));
    };
    const stop = (reason: string) => {
      if (finished || finishTimer) return;
      error = reason;
      if (child.pid !== undefined) {
        const pgid = child.pid;
        /** Returns the errno code when the group may still have live members. */
        const killGroup = () => {
          try { localProcesses.killTree(pgid, 'SIGKILL'); return undefined; }
          catch (cause) { const code = (cause as NodeJS.ErrnoException).code; return code === 'ESRCH' ? undefined : code ?? 'unknown'; }
        };
        const failed = killGroup();
        if (failed === 'EPERM' && child.exitCode === null && child.signalCode === null) {
          // macOS answers EPERM, not ESRCH, while the group holds only unreaped zombies.
          // Decide after Node reaps the leader; finish() reports failure if that never happens.
          groupUnconfirmed = true;
          child.once('exit', () => { groupUnconfirmed = killGroup() !== undefined; });
        } else if (failed) error = '无法终止工具进程组';
      }
      // A descendant may have left the group while retaining the pipes.
      finishTimer = setTimeout(() => finish(child.exitCode, child.signalCode), 1000);
    };
    const abort = () => stop('工具执行已中止');
    const shutdown = () => stop('daemon 关闭：工具执行已中止');
    activeTools.add(shutdown);
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => stop('工具执行超时'), tool.timeoutMs);
    if (signal?.aborted) abort();
    // Drain both pipes even after the retained output fills. Keep output private until redacted.
    child.stdout!.setEncoding('utf8'); child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => { stdoutRedactor.write(chunk); });
    child.stderr!.on('data', (chunk: string) => { stderrRedactor.write(chunk); });
    child.on('error', () => { error = 'Cannot start tool process'; });
    child.on('close', finish);
  });
}
