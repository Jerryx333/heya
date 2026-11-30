import { resolve, win32 } from 'node:path';
import { homedir } from 'node:os';
import { hcRuntimeEndpoint, isWindows, heyaStateHome } from '../platform/index.ts';
import { cmdAttachCommand, powerShellCommand, windowsCommandLine, windowsNodeArgv } from '../platform/windows.ts';
import { windowsBoundTool } from '../platform/windows-tool-bindings.ts';
import { windowsHostLayout } from '../platform/windows-task.ts';
import { shellQuote } from '../security/shell.ts';

export function hookCommand(root: string, remoteHook?: string, windows = isWindows): string {
  if (remoteHook) return shellQuote(remoteHook);
  return windows
    ? windowsCommandLine(hostedWindowsCommand(root, ['agent-hook']) ?? windowsNodeArgv(win32.resolve(root, 'src', 'agent', 'hook-cli.ts'), []))
    : shellQuote(resolve(root, 'bin', 'heya-hook'));
}

export function codexHookCommand(root: string, remoteHook?: string, windows = isWindows): string {
  return windows && !remoteHook
    ? powerShellCommand(hostedWindowsCommand(root, ['agent-hook']) ?? windowsNodeArgv(win32.resolve(root, 'src', 'agent', 'hook-cli.ts'), []))
    : hookCommand(root, remoteHook, windows);
}

// Windows Codex starts a fresh PowerShell per callback. Keep the guard's full
// approval window available even after a cold shell start.
export const codexHookMargin = (remote: boolean, windows = isWindows) => windows && !remote ? 30 : 0;

export function attachCommand(session: string, executable: string, name: string, windows = isWindows, state?: string): string {
  if (!windows) return `HC_SESSION=${session} ${executable} attach ${name}`;
  const endpoint = isWindows ? hcRuntimeEndpoint(session, homedir(), state) : { session, address: undefined };
  return cmdAttachCommand(endpoint.session, (isWindows ? windowsBoundTool(state ?? heyaStateHome(), 'hc') : undefined) ?? executable, name, endpoint.address);
}

export function statusLineCommand(root: string, windows = isWindows): string {
  return windows
    ? windowsCommandLine(hostedWindowsCommand(root, ['agent-hook', 'statusline']) ?? windowsNodeArgv(win32.resolve(root, 'src', 'agent', 'statusline-cli.ts'), []))
    : shellQuote(resolve(root, 'bin', 'heya-statusline'));
}

export function apiKeyHelperCommand(argv: readonly string[], windows = isWindows): string {
  return windows ? windowsCommandLine(argv) : argv.map(shellQuote).join(' ');
}

export function attachHint(session: string, executable: string, name: string, windows = isWindows, state?: string): string {
  const command = attachCommand(session, executable, name, windows, state);
  return windows
    ? `可在本机命令提示符（cmd.exe）运行以下命令，处理完按 Ctrl+\\ 分离。\n\n\`\`\`cmd\n${command}\n\`\`\`\n`
    : `可在本机终端运行 \`${command}\` 处理，处理完按 Ctrl+\\ 分离。`;
}

export function hostedWindowsCommand(root: string, args: readonly string[]): string[] | undefined {
  const host = windowsHostLayout(win32.join(root, 'bin', 'heya-bootstrap.mjs'), process.env.LOCALAPPDATA);
  return host ? [host.executable, ...args] : undefined;
}
