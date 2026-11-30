import { localProcesses } from '../platform/index.ts';
import { mkdirSync } from 'node:fs';
import type { AgentConfig } from '../config/index.ts';
import { claudeApiSettings, codexApiConfig } from './api.ts';
import { killGroup } from '../plugins/process.ts';
import { loginShell, shellQuote } from '../security/shell.ts';

export class AiOnceError extends Error {
  constructor(code: 'ai-unavailable' | 'timeout') { super(code); }
}
export type OnceAgent = Pick<AgentConfig, 'kind' | 'model' | 'api'>;
export function onceArgs(agent: OnceAgent): string[] {
  // Low effort: a 4-sentence fill batch took 120-180 s at DeepSeek's default and 30 s
  // at low, and 40 s on a Claude subscription, all checks passing either way.
  if (agent.kind === 'claude') return ['-p', '--effort', 'low', '--tools', '', '--no-session-persistence', '--output-format', 'text',
    '--setting-sources', '', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true, ...(agent.api ? claudeApiSettings(agent.api, agent.model) : {}) }),
    ...(agent.model ? ['--model', agent.model] : [])];
  // Medium effort: filling a JSON table at a user's high default took 50-180 s a batch.
  return ['exec', '--ephemeral', '-s', 'read-only', '--skip-git-repo-check', '--color', 'never', '--json', '-c', 'model_reasoning_effort="medium"',
    ...(agent.api ? codexApiConfig(agent.api, undefined, agent.model).flatMap(value => ['-c', value]) : []), ...(agent.model ? ['-m', agent.model] : []), '-'];
}
// Same login-shell lookup as cli-watch.login / hc, including friends' ~/.local/bin.
// Prompt goes over stdin, never argv; no output, error object or stderr escapes on failure.
export async function aiOnce(options: { agent?: OnceAgent; cwd: string; prompt: string; timeoutMs: number; signal: AbortSignal; env?: NodeJS.ProcessEnv; shell?: string }): Promise<string> {
  // The native runtime is not a CLI: there is nothing to start by its name.
  if (!options.agent || options.agent.kind === 'native-api' || options.signal.aborted) throw new AiOnceError('ai-unavailable');
  const { agent } = options;
  try { mkdirSync(options.cwd, { recursive: true, mode: 0o700 }); } catch { throw new AiOnceError('ai-unavailable'); }
  const shell = options.shell ?? loginShell();
  // The program and its arguments are quoted into the -c line: a startup file that clears
  // the positional parameters (`set --`) must not leave exec with nothing.
  const argv = [agent.kind, ...onceArgs(agent)];
  return new Promise<string>((resolve, reject) => {
    let output = '', bytes = 0, failure: 'timeout' | 'ai-unavailable' | undefined;
    // The CLI answers on fd 3: whatever the login shell's own startup prints on stdout (a
    // terminal's OSC 7 cwd escape, a banner) goes to the ignored fd 1, not into the answer.
    const child = localProcesses.spawnDetached(shell, ['-l', '-i', '-c', `exec ${argv.map(shellQuote).join(' ')} >&3 3>&-`, 'heya-ai-once'], {
      cwd: options.cwd, stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
      env: { HOME: process.env.HOME, USER: process.env.USER, LANG: process.env.LANG ?? 'en_US.UTF-8', PATH: process.env.PATH,
        SHELL: shell, DISABLE_AUTO_UPDATE: 'true', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...options.env },
    });
    const abort = () => { failure ??= 'ai-unavailable'; killGroup(child, 'SIGKILL'); };
    const timer = setTimeout(() => { failure = 'timeout'; killGroup(child, 'SIGKILL'); }, Math.min(180_000, options.timeoutMs));
    options.signal.addEventListener('abort', abort, { once: true });
    if (options.signal.aborted) abort();
    const answer = child.stdio[3] as import('node:stream').Readable, stdin = child.stdin!;
    answer.setEncoding('utf8');
    answer.on('data', (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 4 * 1024 * 1024) { abort(); return; }
      output += chunk;
    });
    stdin.on('error', () => {});
    child.on('error', () => { failure = 'ai-unavailable'; });
    child.once('exit', () => killGroup(child, 'SIGKILL'));
    child.once('close', code => {
      clearTimeout(timer); options.signal.removeEventListener('abort', abort); killGroup(child, 'SIGKILL');
      if (failure || code !== 0) { reject(new AiOnceError(failure ?? 'ai-unavailable')); return; }
      try {
        if (agent.kind === 'codex') {
          const records = output.trim().split('\n').map(line => JSON.parse(line));
          if (records.some(r => r.type === 'error' || r.type === 'turn.failed')) throw new Error();
          output = records.filter(r => r.type === 'item.completed' && r.item?.type === 'agent_message').map(r => r.item.text).join('\n');
        }
        if (!output.trim()) throw new Error();
        resolve(output.trim());
      } catch { reject(new AiOnceError('ai-unavailable')); }
    });
    stdin.end(options.prompt);
  }).catch(error => { throw new AiOnceError(error instanceof AiOnceError && error.message === 'timeout' ? 'timeout' : 'ai-unavailable'); });
}
