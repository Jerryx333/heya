import { localSocketPath } from '../channels/app/origin.ts';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { Config } from '../config/index.ts';
import { accountEnv } from '../config/accounts.ts';
import { aiOnce } from '../agent/once.ts';
import { AiOnceRoute } from '../channels/app/ai-once-routes.ts';
import { coursesRoute } from '../channels/app/courses-routes.ts';
import { PluginRuntime } from '../plugins/runtime.ts';

export function daemonPlugins(config: Config, home: string, engineFile?: string) {
  const runtime = new PluginRuntime({ engineDir: engineFile ? dirname(engineFile) : undefined,
    configured: config.app?.plugins, appSocket: localSocketPath(home), dataDir: join(homedir(), 'Library', 'Application Support', 'Heya', 'plugins') });
  const ai = runtime.hasBundled ? new AiOnceRoute({ authenticate: token => runtime.authenticate(token), run: (prompt, timeoutMs, signal) => {
    const agent = config.agent, account = agent?.account ? config.accounts?.[agent.account] : undefined;
    return aiOnce({ agent: account?.disabled ? undefined : agent, cwd: join(home, 'plugin-ai'), prompt, timeoutMs, signal, env: accountEnv(account) });
  } }) : undefined;
  const courses = runtime.hasBundled ? coursesRoute({ authenticate: token => runtime.authenticate(token), cloudPath: join(home, 'cloud.json') }) : undefined;
  return { runtime, ai, courses, stop: () => { ai?.stop(); return runtime.stop(); } };
}
