import { spawn } from 'node:child_process';

const activeGroups = new Set<(signal: NodeJS.Signals) => void>();

export function terminateCommandGroups(): void {
  for (const kill of activeGroups) {
    try { kill('SIGTERM'); }
    catch (error) { console.error('进程组 SIGTERM 失败：', (error as NodeJS.ErrnoException).code); }
  }
}

export async function command(file: string, args: string[], options: {
  cwd?: string; env?: NodeJS.ProcessEnv; input?: string | Buffer; outputEncoding?: BufferEncoding; signal?: AbortSignal; timeout?: number; limit?: number; processGroup?: boolean; gracefulTimeout?: boolean;
  onOutput?: (chunk: string) => number | undefined;
} = {}): Promise<{ code: number; out: string; err: string }> {
  const { input, outputEncoding = 'utf8', signal, limit = 2 ** 20, timeout = 60_000, processGroup = false, gracefulTimeout = false, onOutput, ...spawnOptions } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { ...spawnOptions, detached: processGroup, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = (signal: NodeJS.Signals = 'SIGKILL') => {
      if (processGroup && child.pid) {
        try { process.kill(-child.pid, signal); } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EPERM') {
            console.error(`进程组 ${child.pid} ${signal} 返回 EPERM，尝试通知子进程`);
            // Group signalling can be denied even though we can still stop our child.
            if (child.exitCode === null && child.signalCode === null) child.kill(signal);
          } else if (code !== 'ESRCH') throw error;
        }
      } else child.kill(signal);
    };
    if (processGroup && child.pid) activeGroups.add(kill);
    let timedOut = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (escalation) return;
      kill('SIGTERM');
      escalation = setTimeout(kill, 5000);
      escalation.unref();
    };
    const expire = () => {
      timedOut = true;
      if (gracefulTimeout) stop();
      else kill();
    };
    let timer = setTimeout(expire, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    timer.unref();
    let out = '', err = '';
    child.stdout.setEncoding(outputEncoding).on('data', data => {
      out += data;
      let nextTimeout: number | undefined;
      try { nextTimeout = onOutput?.(data); }
      catch (error) { kill(); reject(error); return; }
      if (nextTimeout !== undefined && !timedOut) {
        clearTimeout(timer);
        timer = setTimeout(expire, nextTimeout).unref();
      }
      if (out.length > limit) { kill(); reject(new Error(`${file} 输出超限`)); }
    });
    child.stderr.setEncoding('utf8').on('data', data => { err = (err + data).slice(-limit); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', reject);
    child.on('close', code => {
      activeGroups.delete(kill);
      clearTimeout(timer);
      clearTimeout(escalation);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) {
        kill();
        reject(signal.reason);
      } else resolve({ code: timedOut ? 124 : code ?? 124, out, err });
    });
  });
}

export async function checked(file: string, args: string[], options?: Parameters<typeof command>[2]): Promise<string> {
  const result = await command(file, args, options);
  if (result.code !== 0) throw new Error(`${file} ${args[0]} 退出 ${result.code}：${(result.err || result.out).trim().slice(-2500)}`);
  return result.out;
}
