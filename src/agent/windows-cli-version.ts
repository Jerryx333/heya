import { execFile, spawnSync } from 'node:child_process';
import { commands, heyaStateHome } from '../platform/index.ts';
import { windowsBoundTool } from '../platform/windows-tool-bindings.ts';
import { windowsVersionInvocation } from '../platform/windows.ts';
import { cliOlder, MIN_CLI_VERSION } from '../setup/local-cli.ts';
import { parseVersion, type CliKind } from './cli-watch.ts';

export const WINDOWS_CLI_PATH_FIX = '请调整 Windows PATH 顺序，让符合要求的版本排在前面，然后重启 heya 和 herdr-core。';

type VersionRunner = (executable: string, cwd?: string) => { status: number | null; stdout: string };
function versionCommand(executable: string, cwd?: string) {
  const { argv: [program, ...args], windowsVerbatimArguments } = windowsVersionInvocation(executable);
  return { program: program!, args, options: { cwd, encoding: 'utf8' as const, timeout: 15_000,
    windowsHide: true, windowsVerbatimArguments, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } } };
}
const runVersion: VersionRunner = (executable, cwd) => {
  const { program, args, options } = versionCommand(executable, cwd);
  const result = spawnSync(program, args, options);
  return { status: result.status, stdout: result.stdout ?? '' };
};

export function windowsCliVersion(kind: CliKind, cwd: string) {
  const path = (kind === 'agy' ? undefined : windowsBoundTool(heyaStateHome(), kind)) ?? commands.findExecutable(kind);
  return versionCheck(kind, path, path === undefined ? undefined : runVersion(path, cwd));
}

export async function probeWindowsCliVersion(kind: CliKind, path: string | undefined, cwd: string) {
  const result = path === undefined ? undefined : await new Promise<ReturnType<VersionRunner>>(resolve => {
    const { program, args, options } = versionCommand(path, cwd);
    execFile(program, args, options, (error, stdout) => resolve({ status: error ? null : 0, stdout }));
  });
  return versionCheck(kind, path, result);
}

function versionCheck(kind: CliKind, path: string | undefined, result?: ReturnType<VersionRunner>) {
  const minimum = MIN_CLI_VERSION[kind];
  const version = result?.status === 0 ? parseVersion(result.stdout) : undefined;
  const problem = path === undefined ? `Windows PATH 中找不到 ${kind}（要求 ≥ ${minimum}）。`
    : version === undefined ? `${kind} 的版本未核实（${path}，要求 ≥ ${minimum}）。`
    : cliOlder(version, minimum) ? `${kind} ${version}（${path}）低于最低版本 ${minimum}。` : undefined;
  return { path, version, minimum, problem };
}
