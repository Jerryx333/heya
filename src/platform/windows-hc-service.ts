import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canConnectWindowsHc, windowsHcEnv, windowsHcStart } from './windows-hc.ts';
import { windowsPowerShell, windowsQuotedPath } from './windows-powershell.ts';

const waitMs = 30_000;
const launchHc = String.raw`
# Win32_Process.Create starts the launcher outside the caller's job and process tree.
$start = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
  CreateFlags=[uint32]8; EnvironmentVariables=[string[]]$p.environment
}
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine=[string]$p.command; CurrentDirectory=[string]$p.cwd; ProcessStartupInformation=$start
}
[Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{code=$result.ReturnValue}))
`;

// WMI returns the launcher PID/status but does not return stdout/stderr.
// The launcher returns only failures, atomically, inside the private runtime directory.
const launcher = Buffer.from(`
const { spawnSync } = require('node:child_process');
const { writeFileSync, renameSync } = require('node:fs');
const [executable, resultFile, ...args] = process.argv.slice(2);
const result = spawnSync(executable, args, {
  encoding: 'utf8', windowsHide: true, timeout: ${waitMs}, maxBuffer: 64 * 1024,
});
if (result.status !== 0) {
  const detail = result.stderr || result.stdout || result.error?.message ||
    ('退出码 ' + result.status + '，信号 ' + result.signal);
  writeFileSync(resultFile + '.tmp', detail, { flag: 'wx' });
  renameSync(resultFile + '.tmp', resultFile);
}
`).toString('base64');

const hcLaunchDeps = {
  probe: canConnectWindowsHc, run: windowsPowerShell, sleep: (ms: number) => delay(ms), now: () => performance.now(),
};

export async function ensureIndependentHc(executable: string, address: string, session: string, cwd: string, runtime: string,
  overrides?: Partial<typeof hcLaunchDeps>): Promise<void> {
  const deps = { ...hcLaunchDeps, ...overrides };
  if (await deps.probe(address)) return;
  if (!win32.isAbsolute(executable)) throw new Error('Windows hc 需要绝对路径');
  const launch = windowsHcStart(executable, address, session);
  const output = mkdtempSync(join(runtime, 'hc-start-'));
  const resultFile = join(output, 'error');
  try {
    let result: { code: number };
    try {
      result = deps.run(launchHc, {
        command: [
          windowsQuotedPath(process.execPath), '-e', '"eval(Buffer.from(process.argv[1],\'base64\').toString())"',
          launcher, windowsQuotedPath(launch.executable), windowsQuotedPath(resultFile), ...launch.args,
        ].join(' '),
        cwd, environment: Object.entries(launch.env).map(([key, value]) => key + '=' + value),
      });
    } catch (error) {
      throw new Error('WMI Win32_Process.Create 失败：' + (error as Error).message);
    }
    if (result.code !== 0) throw new Error('WMI Win32_Process.Create 返回码 ' + result.code);
    const deadline = deps.now() + waitMs;
    while (deps.now() < deadline) {
      if (await deps.probe(address)) return;
      let detail: string | undefined;
      try { detail = readFileSync(resultFile, 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (detail !== undefined) throw new Error('herdr-core server start 失败：' + detail);
      await deps.sleep(Math.min(100, Math.max(0, deadline - deps.now())));
    }
    throw new Error('herdr-core server start 等待管道可连超时（30 秒）');
  } finally {
    rmSync(output, { recursive: true, maxRetries: 3, retryDelay: 25 });
  }
}

const stopWaitMs = 10_000;
type HcStopRunner = (executable: string, args: string[], options: {
  env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number; stdio: 'ignore';
}) => Pick<ReturnType<typeof spawnSync>, 'status' | 'signal' | 'error'>;

const hcStopDeps: Pick<typeof hcLaunchDeps, 'probe' | 'sleep' | 'now'> & { run: HcStopRunner } = {
  probe: address => canConnectWindowsHc(address, true), run: spawnSync,
  sleep: (ms: number) => delay(ms), now: () => performance.now(),
};

export async function stopIndependentHc(address: string, session: string, target: () => Promise<string>,
  overrides?: Partial<typeof hcStopDeps>): Promise<boolean> {
  const deps = { ...hcStopDeps, ...overrides };
  const probe = async () => {
    try { return await deps.probe(address); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
      if (code === 'EPERM' || code === 'EACCES')
        throw new Error('hc 管道拒绝访问，需要提权停止', { cause: error });
      return false;
    }
  };
  const deadline = deps.now() + stopWaitMs;
  if (!await probe()) return false;
  const timedOut = new Error('herdr-core server stop 前已用完 10 秒等待时间');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const executable = await Promise.race([
    target(),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timedOut), Math.max(0, deadline - deps.now()));
    }),
  ]).finally(() => clearTimeout(timer));
  if (!win32.isAbsolute(executable)) throw new Error('Windows hc 需要绝对路径');
  const timeout = Math.floor(deadline - deps.now());
  if (timeout <= 0) throw timedOut;
  const result = deps.run(executable, ['server', 'stop', '--json'], {
    env: windowsHcEnv(process.env, { HC_SOCKET: address, HC_SESSION: session }),
    windowsHide: true, timeout, stdio: 'ignore',
  });
  while (await probe()) {
    const remaining = deadline - deps.now();
    if (remaining <= 0) {
      const detail = result.error?.message ?? (result.signal ? '信号 ' + result.signal : '退出码 ' + result.status);
      throw new Error('herdr-core server stop 后管道仍可连（10 秒）：' + detail);
    }
    await deps.sleep(Math.min(100, remaining));
  }
  return true;
}
