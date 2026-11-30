import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWindows } from '../platform/os.ts';
import { hostPlatform } from '../platform/host.ts';
// Only isWindows: tests stand in for Windows through os.ts with that one export.
const isDarwin = !isWindows && hostPlatform === 'darwin';
import { atomicWritePrivate } from '../store/atomic.ts';
import { appConnectors, appProvider, connectorAccounts, type Connector } from './connectors.ts';
import type { Catalog } from './types.ts';

export const appRepoRoot = fileURLToPath(new URL('../../', import.meta.url));

export function appEngine(repoRoot = appRepoRoot) {
  const root = join(repoRoot, '..'), apps = join(root, 'agent-use-apps'), core = join(root, 'agent-use');
  if ((isDarwin || isWindows) && existsSync(join(root, 'engine.json'))
    && existsSync(join(apps, 'scripts', 'provider_bridge.py')) && existsSync(join(core, 'scripts', 'agent_use.py'))) {
    return { root, apps, core };
  }
}

export function writeAppRegistry(path: string, apps: string, connectors: readonly Connector[]): void {
  const providers = Object.fromEntries(connectors.map(c => [appProvider(c), {
    command: ['{python}', '-B', join(apps, 'scripts', 'provider_bridge.py'), appProvider(c)],
    enabled: true, default_model: c.app!.model, models: [c.app!.model], timeout: 180,
    tool_policy: c.app!.workspace ? 'workspace' : 'guarded',
  }]));
  atomicWritePrivate(path, JSON.stringify({ version: 1, default_profile: 'local', providers,
    profiles: { local: connectors.map(appProvider) } }) + '\n');
}

export const appRegistryPath = (home: string) => join(home, 'runtime', 'agent-use.json');

export function syncAppRegistry(home: string, repoRoot: string, catalog: Catalog): void {
  const engine = appEngine(repoRoot);
  if (!engine) return;
  const added = appConnectors.filter(c => connectorAccounts(catalog, c).length);
  if (added.length) writeAppRegistry(appRegistryPath(home), engine.apps, added);
  else rmSync(appRegistryPath(home), { force: true });
}

export function appDispatchEnv(home: string, repoRoot: string): Record<string, string> {
  const engine = appEngine(repoRoot), path = appRegistryPath(home);
  return engine && existsSync(path) ? { AGENT_USE_HOME: engine.core, AGENT_USE_CONFIG: path } : {};
}
