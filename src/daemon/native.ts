import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { observeTerminal } from '../agent/task-wait-observation.ts';
import type { Herdr } from '../agent/herdr.ts';
import type { NativeRuntime, NativeRuntimeDeps } from '../agent/native/runtime.ts';
import type { Store } from '../store/index.ts';

// The native runtime opens only when this home has native history or a native entry is configured.
export async function openNative(deps: NativeRuntimeDeps): Promise<NativeRuntime | undefined> {
  const { home, config } = deps;
  if (!existsSync(join(home, 'agent-api.db')) && config.agent?.kind !== 'native-api'
    && !Object.values(config.seats ?? {}).some(seat => seat.adapter === 'native-api')) return undefined;
  const { NativeRuntime } = await import('../agent/native/runtime.ts');
  return NativeRuntime.open(deps);
}

// Only lifecycle inspection is shared. Native prompts never enter the terminal runtime.
export function nativeAware<T extends Pick<Herdr, 'getAgent'>>(cli: T, store: Store, native: () => NativeRuntime | undefined): T {
  return new Proxy(cli, { get(target, property) {
    if (property === 'getAgent') return async (name: string, signal?: AbortSignal) => native()?.status(name) ?? observeTerminal(store, name, () => target.getAgent(name, signal));
    if (property === 'sendKeys') return async (name: string, keys: string[]) => {
      const row = store.prepare("SELECT logical FROM agent_sessions WHERE agentName=? AND kind='native-api' AND status!='ended'").get(name);
      if (row) { if (!keys.every(key => key === 'esc')) throw new Error('原生会话没有终端'); await native()!.stop(String(row.logical)); }
      else { const sender = target as T & Partial<Pick<Herdr, 'sendKeys'>>;
        if (!sender.sendKeys) throw new Error('终端不支持停止'); await sender.sendKeys(name, keys); }
    };
    const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value;
  } });
}
