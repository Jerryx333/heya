import { localProcesses } from '../platform/index.ts';
import { type ChildProcess } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_NAME, type PluginConfig } from '../channels/app/plugins.ts';
import { killGroup, stopChild } from './process.ts';

export type BundledPlugin = { name: string; title: string; port: number; entry: 'main.js' | 'main.jsc'; dir: string };
export function bundledPlugins(engineDir: string | undefined, configured: PluginConfig[] = []): BundledPlugin[] {
  if (!engineDir || !existsSync(join(engineDir, 'plugins'))) return [];
  const plugins: BundledPlugin[] = [];
  for (const item of readdirSync(join(engineDir, 'plugins'), { withFileTypes: true })) {
    if (!item.isDirectory() || !PLUGIN_NAME.test(item.name) || configured.some(p => p.name === item.name)) continue;
    const dir = join(engineDir, 'plugins', item.name);
    try {
      const p = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
      if (p.name !== item.name || typeof p.title !== 'string' || !p.title.trim() || p.title.length > 80
        || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(p.title) || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535
        || !['main.js', 'main.jsc'].includes(p.entry) || !lstatSync(join(dir, p.entry)).isFile()) continue;
      if (p.entry === 'main.jsc' && !lstatSync(join(dir, 'load.cjs')).isFile()) continue;
      plugins.push({ name: p.name, title: p.title, port: p.port, entry: p.entry, dir });
    } catch { /* Invalid manifests cannot start arbitrary paths or affect other plugins. */ }
  }
  return plugins;
}
// Where the App's features listen: the configured ones first, then the engine's own, with
// the same names winning. Read-only, for `heya plugins` (a session asks which port a feature
// is on instead of guessing it).
export function pluginAddresses(engineDir: string | undefined, configured: PluginConfig[] = []): PluginConfig[] {
  return [...configured, ...bundledPlugins(engineDir, configured).map(plugin => ({ name: plugin.name, title: plugin.title, url: `http://127.0.0.1:${plugin.port}` }))];
}
export const restartDelay = (failures: number): number => Math.min(60_000, 1000 * 2 ** Math.min(failures, 6));
type Running = { plugin: BundledPlugin; child?: ChildProcess; token?: Buffer; timer?: ReturnType<typeof setTimeout>; failures: number };
export type PluginRuntimeOptions = {
  engineDir?: string; configured?: PluginConfig[]; dataDir: string; appSocket?: string;
  // The engine's Node by default; fake engines use the test runner's Node.
  node?: string;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
};
export class PluginRuntime {
  readonly plugins: PluginConfig[];
  get hasBundled(): boolean { return this.states.length > 0; }
  private states: Running[];
  private options: PluginRuntimeOptions;
  private stopped = false;
  private started = false;
  private closing?: Promise<void>;
  constructor(options: PluginRuntimeOptions) {
    this.options = options;
    this.states = bundledPlugins(options.engineDir, options.configured).map(plugin => ({ plugin, failures: 0 }));
    this.plugins = pluginAddresses(options.engineDir, options.configured);
  }
  authenticate(token: unknown): string | undefined {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return;
    const candidate = Buffer.from(token, 'hex');
    let name: string | undefined;
    for (const state of this.states) if (state.token && timingSafeEqual(state.token, candidate)) name = state.plugin.name;
    return name;
  }
  start(port: number): void {
    if (this.started || this.stopped) return;
    this.started = true;
    for (const state of this.states) this.launch(state, port);
  }
  private launch(state: Running, port: number): void {
    if (this.stopped) return;
    const p = state.plugin, token = randomBytes(32), data = join(this.options.dataDir, p.name);
    const retry = () => {
      state.token = undefined;
      state.child = undefined;
      if (!this.stopped) state.timer = (this.options.schedule ?? setTimeout)(() => this.launch(state, port), restartDelay(state.failures++));
    };
    try {
      mkdirSync(data, { recursive: true, mode: 0o700 });
      const args = p.entry === 'main.js' ? [join(p.dir, p.entry)] : ['-e', 'require(process.argv[1])("main")', join(p.dir, 'load.cjs')];
      const child = localProcesses.spawnDetached(this.options.node ?? join(this.options.engineDir!, 'node'), args, {
        cwd: p.dir, stdio: 'ignore',
        // Do not hand the daemon's credentials or NODE_OPTIONS to plugins.
        env: { HOME: process.env.HOME, USER: process.env.USER, LANG: process.env.LANG, PATH: process.env.PATH,
          HEYA_APP_SOCKET: this.options.appSocket, PLUGIN_PORT: String(p.port), PLUGIN_DATA: data, HEYA_AI_URL: `http://127.0.0.1:${port}/internal/ai/once`, HEYA_COURSES_URL: `http://127.0.0.1:${port}/internal/courses/`, HEYA_PLUGIN_TOKEN: token.toString('hex') },
      });
      state.child = child;
      const started = Date.now();
      child.once('spawn', () => { if (!this.stopped && state.child === child) state.token = token; });
      let finished = false;
      const exited = () => {
        if (finished) return;
        finished = true;
        killGroup(child, 'SIGKILL');
        const lived = Date.now() - started;
        if (lived >= 60_000) state.failures = 0;
        // Numbers only: a plugin that keeps dying within seconds (its port taken,
        // say) shows up in heya's log rather than only as a page that never loads.
        if (!this.stopped) console.error(`Plugin ${p.name} exited (${child.exitCode ?? child.signalCode ?? 'error'}) after ${Math.round(lived / 1000)}s; restarting in ${restartDelay(state.failures) / 1000}s`);
        retry();
      };
      child.once('error', exited); child.once('exit', exited);
    } catch { retry(); }
  }
  stop(): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true;
    this.closing = Promise.all(this.states.map(state => {
      clearTimeout(state.timer); state.token = undefined;
      return state.child ? stopChild(state.child) : Promise.resolve();
    })).then(() => {});
    return this.closing;
  }
}
