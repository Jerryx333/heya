import { localProcesses, macProgram } from '../../platform/index.ts';
// 命令监护：父进程失联时结束整个命令进程组。
// 由 command.ts fork 启动，仅通过 IPC 接收一次命令。
// 依赖 Node 和 /bin/bash；不读取任何账号配置。
import { type ChildProcess } from 'node:child_process';
import { streamingRedactor } from '../../security/redact.ts';

let child: ChildProcess | undefined, output = '', unknown = false, finished = false;
let timer: ReturnType<typeof setTimeout> | undefined, killer: ReturnType<typeof setTimeout> | undefined;
const redactor = streamingRedactor(text => { output = (output + text).slice(-64000); });
const kill = (signal: NodeJS.Signals) => {
  if (child?.pid) try { localProcesses.killTree(child.pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') unknown = true; }
};
function abort() {
  unknown = true; kill('SIGTERM');
  killer ??= setTimeout(() => { kill('SIGKILL'); finish(null); }, 1000);
}
function finish(code: number | null) {
  if (finished) return; finished = true;
  kill('SIGKILL'); clearTimeout(timer); clearTimeout(killer); redactor.end();
  const done = () => process.exit(0);
  if (process.connected) process.send!({ output, code, unknown }, done); else done();
}
process.on('disconnect', abort);
process.on('SIGTERM', abort);
process.on('message', (input: { command?: string; cwd?: string; timeout?: number; abort?: boolean }) => {
  if (input.abort) { abort(); return; }
  if (child || !input.command || !input.cwd || finished) { finish(null); return; }
  child = localProcesses.spawnDetached(macProgram('/bin/bash'), ['--noprofile', '--norc', '-c', input.command], { cwd: input.cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout!.on('data', (data: Buffer) => redactor.write(data.toString('utf8')));
  child.stderr!.on('data', (data: Buffer) => redactor.write(data.toString('utf8')));
  child.once('error', () => { output = '命令未能启动'; finish(null); });
  child.once('close', (code, signal) => { if (signal) unknown = true; finish(code); });
  child.once('exit', () => kill('SIGKILL')); // Do not leave background descendants holding stdout open.
  timer = setTimeout(abort, Math.min(600_000, Math.max(1, input.timeout ?? 120_000))); // 600_000: COMMAND_MAX_MS in command.ts
  if (unknown) abort();
});
