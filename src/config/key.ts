import { isWindows } from '../platform/os.ts';
import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelConfig, DiscordConfig, AppAccessConfig } from './index.ts';
import { rememberSecret, redact } from '../security/redact.ts';

export async function resolveApiKey(model: ModelConfig): Promise<string | undefined> {
  if (model.provider === 'faux') return undefined;
  return resolveSecret(model.apiKeyEnv, model.apiKeyCommand, 'Model key');
}

export async function resolveDiscordToken(config: DiscordConfig): Promise<string> {
  try { return await resolveSecret(config.tokenEnv, config.tokenCommand, 'Discord token'); }
  catch (error) {
    if (!config.tokenFallbackCommand) throw error;
    try { return await resolveSecret(undefined, config.tokenFallbackCommand, 'Discord token'); }
    catch {
      const source = config.tokenEnv === undefined ? `command ${basename(config.tokenCommand![0])}` : `environment ${config.tokenEnv}`;
      throw new Error(redact(`Discord token unavailable: ${source}; fallback ${basename(config.tokenFallbackCommand[0])}`));
    }
  }
}

// Command diagnostics must never echo paths, arguments, stdout or stderr here.
export async function resolveAppAccess(config: AppAccessConfig): Promise<{ id: string; secret: string }> {
  try {
    const id = await resolveSecret(undefined, config.clientIdCommand, 'App Access');
    const secret = await resolveSecret(undefined, config.clientSecretCommand, 'App Access');
    return { id, secret };
  } catch { throw new Error('App Access unavailable'); }
}

export type TokenRetryOptions = {
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  log?: (message: string) => void;
};

export async function resolveDiscordTokenWithRetry(config: DiscordConfig,
  { sleep = delay, now = Date.now, log = console.error }: TokenRetryOptions = {}): Promise<string> {
  let failures = 0, suppressed = 0, lastLog = -Infinity;
  while (true) {
    let token: string;
    try { token = await resolveDiscordToken(config); }
    catch (error) {
      failures++;
      const instant = now();
      if (instant - lastLog >= 60_000) {
        log(`[${new Date(instant).toISOString()}] ${(error as Error).message}${failures === 1 ? '' : ` (retrying; ${suppressed} suppressed)`}`);
        lastLog = instant;
        suppressed = 0;
      } else suppressed++;
      await sleep([10_000, 20_000, 40_000][failures - 1] ?? 60_000);
      continue;
    }
    if (failures) log(`[${new Date(now()).toISOString()}] Discord token recovered after ${failures} failures`);
    return token;
  }
}

async function resolveSecret(env: string | undefined, argv: string[] | undefined, label: string): Promise<string> {
  let key: string;
  if (env !== undefined) {
    key = process.env[env]?.trim() ?? '';
    if (!key) throw new Error(redact(`${label} unavailable: environment ${env}`));
  } else {
    const [command, ...args] = argv!;
    const name = basename(command);
    if (isWindows && (command === '/usr/bin/security' || command === 'security')) {
      throw new Error('Windows 暂不支持 macOS 钥匙串命令，请使用 Windows 支持的凭据配置');
    }
    key = await new Promise<string>((resolve, reject) => {
      execFile(command, args, { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error || !stdout.trim()) reject(new Error(redact(`${label} unavailable: command ${name}`)));
        else resolve(stdout.trim());
      });
    });
  }
  rememberSecret(key);
  return key;
}

// Claude Code's long-lived token: the sessions get it in their environment.
export async function resolveClaudeToken(argv: string[]): Promise<string> {
  return resolveSecret(undefined, argv, 'Claude token');
}
