import { fork } from 'node:child_process';

// A build or a test run takes minutes; past this the command is stopped and its result is unknown.
export const COMMAND_MAX_MS = 600_000;
export type CommandResult = { output: string; code: number | null; unknown: boolean };
// A small supervisor owns the process group. IPC disconnect kills it even if the daemon dies by SIGKILL.
export function command(command: string, cwd: string, env: Record<string, string>, signal: AbortSignal, timeout: number): Promise<CommandResult> {
  return new Promise(resolve => {
    const worker = fork(new URL('./command-worker.ts', import.meta.url), [], { env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    let result: CommandResult | undefined;
    const abort = () => { if (worker.connected) worker.send({ abort: true }); };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', message => { result = message as CommandResult; });
    worker.once('error', () => { result = { output: '命令监护进程未能启动', code: null, unknown: false }; });
    worker.once('exit', () => {
      signal.removeEventListener('abort', abort);
      resolve(result ?? { output: '命令连接中断，结果未知', code: null, unknown: true });
    });
    worker.send({ command, cwd, timeout }); if (signal.aborted) abort();
  });
}
