// Probe the installed consumer without loading configuration or calling any model.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { aiwArgv, bundledAiw } from '../seats/runtime.ts';
import { isWindows } from '../platform/os.ts';

// What the Agent catalog needs of aiw: probed at run time below, and checked when an engine is built (scripts/engine.ts).
export const AIW_CAPABILITIES = ['tool-templates-v1', 'agent-runtime-v1'];

// What Python needs to start and find the user's folders on Windows (HOME is usually unset there).
const windowsEnv = () => Object.fromEntries(['SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP']
  .flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]!]]));
export function runtimeConsumer(repoRoot: string, python?: string): string {
  const bundled = bundledAiw(repoRoot);
  // The aiw an engine carries is pinned with this heya and checked when the engine is built (scripts/engine.ts
  // AIW_CAPABILITIES), so its capabilities are known. Without the engine's own Python it is not run: on a
  // friend's Mac with one seat that Python is never downloaded, and the Mac's python3 is often the Command Line
  // Tools stub, which pops an install dialog and fails — read as "too old", the daemon stopped after updating.
  if (bundled && !python) {
    if (!existsSync(join(dirname(dirname(bundled)), 'tools.json'))) throw new Error('agent-runtime-consumer-missing');
    return realpathSync(bundled);
  }
  const bin = bundled ?? process.env.HEYA_AIW_BIN ?? join(homedir(), '.local/bin/aiw');
  if (!existsSync(bin)) throw new Error('agent-runtime-consumer-missing');
  // Windows: the engine's aiw.cmd needs a shell; its aiw_windows.py runs on Heya's Python directly ( 第 4 步).
  const [program, args] = isWindows && bundled && python ? aiwArgv(bin, python, ['capabilities'], true) : [bin, ['capabilities']];
  const result = spawnSync(program, args, { windowsHide: true, encoding: 'utf8', timeout: 5000, maxBuffer: 65536,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...(isWindows ? windowsEnv() : {}), PYTHONDONTWRITEBYTECODE: '1', ...(python ?? process.env.AIW_PYTHON ? { AIW_PYTHON: python ?? process.env.AIW_PYTHON } : {}) } });
  let value: unknown;
  try { value = JSON.parse(result.stdout ?? ''); } catch { throw new Error('agent-runtime-consumer-upgrade-required'); }
  if (result.status !== 0 || !(value && typeof value === 'object' && 'capabilities' in value && Array.isArray(value.capabilities)
    && AIW_CAPABILITIES.every(name => (value.capabilities as unknown[]).includes(name)))) throw new Error('agent-runtime-consumer-upgrade-required');
  return realpathSync(bin);
}
