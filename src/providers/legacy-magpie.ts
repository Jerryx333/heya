import { heyaStateHome } from '../platform/index.ts';
// 旧账号 / 第三块迁移的只读兼容层；不查 PATH、不执行 magpie。
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { maskKey } from './http.ts';

// The folder magpie looks beside (appdir.go Beside): the program's real directory, or for
// one inside an App bundle (…/X.app/Contents/MacOS/magpie) the folder holding X.app.
export function besideDir(path: string): string {
  let target = path;
  try { target = realpathSync(path); } catch { /* a not-yet-existing heya copy: use it as written */ }
  const dir = dirname(resolve(target));
  return dir.endsWith('.app/Contents/MacOS') ? dirname(dirname(dirname(dir))) : dir;
}

// magpie's own files: what makes a folder one magpie has used (appdir.go hasFiles).
const DATA_FILES = ['providers.json', 'settings.json', 'logins.json'];
const hasDataFiles = (dir: string): boolean => DATA_FILES.some(name => { try { return statSync(join(dir, name)).isFile(); } catch { return false; } });
const isDir = (dir: string): boolean => { try { return statSync(dir).isDirectory(); } catch { return false; } };
const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };
const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };

// Folders every app or download shares: a `data` folder there is magpie's only when it
// holds magpie's files and ~/.config/magpie holds none (appdir.go sharedFolder, shared).
function sharedFolder(dir: string, home: string): boolean {
  const target = real(dir);
  return ['/Applications', join(home, 'Applications'), home, join(home, 'Downloads'), join(home, 'Desktop'), join(home, 'Documents')]
    .some(shared => real(shared) === target);
}

// The configuration directory magpie itself reads, as magpie's internal/appdir decides it
// (0.1.4594): a `.portable` file beside the program makes `data` there the folder; else a
// `data` folder beside it does, unless it sits in a shared folder (then only with
// magpie's files in it and none in ~/.config/magpie); else ~/.config/magpie. Followed
// through links (`magpie data move` leaves one). XDG_CONFIG_HOME is deliberately not read:
// Heya never passes it to magpie, and the dock-launched App cannot see the shell's either.
export function magpieConfigDir(home: string = homedir(), program?: string): string {
  const fallback = join(home, '.config', 'magpie');
  const portable = program ? portableDataDir(program, home, fallback) : undefined;
  return real(portable ?? fallback);
}

// The portable `data` folder beside one program, if magpie would run in portable mode.
function portableDataDir(program: string, home: string, fallback: string): string | undefined {
  const base = besideDir(program);
  const data = join(base, 'data');
  if (isFile(join(base, '.portable'))) return data;
  if (!isDir(data)) return undefined;
  if (sharedFolder(base, home)) return hasDataFiles(data) && !hasDataFiles(fallback) ? data : undefined;
  return data;
}

export function legacyConfigDir(home: string, heyaHome: string, applications = '/Applications'): string {
  const paths = [join(home, '.local', 'bin', 'magpie'), join(applications, 'magpie.app', 'Contents', 'MacOS', 'magpie'),
    ...(heyaHome ? [join(heyaHome, 'magpie', 'bin', 'magpie')] : [])];
  return magpieConfigDir(home, paths.find(isFile));
}
export class MagpieDataError extends Error {
  constructor(message = 'readable: 连接工具的数据读不到') {
    super(message);
    this.name = 'MagpieDataError';
  }
}

export type ProviderEndpoints = { chat?: string; responses?: string; anthropic?: string };
export type ProviderSummary = {
  id: string;
  name: string;
  preset?: string;
  endpoints: ProviderEndpoints;
  /** Masked key, or undefined when the provider has none on file. */
  keyMasked?: string;
  keyCount: number;
  hasHeaders: boolean;
  /** Which agents can sit on it: anthropic endpoint → claude, responses → codex. */
  agents: Array<'claude' | 'codex'>;
  /** Ids it had before: magpie folds a provider alike in all but its key into another and
   *  keeps the old id here, so a Heya account naming it still finds it. */
  was: string[];
};

type RawProvider = Record<string, unknown>;
type RawFile = { providers?: unknown };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => typeof value === 'string' && value.length > 0 ? value : undefined;

// Whole file, whole list: magpie writes it that way, and one unreadable file means
// Heya shows「读不到连接工具的数据」rather than a half list.
export function readProvidersRaw(configDir: string): RawProvider[] {
  const path = join(configDir, 'providers.json');
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new MagpieDataError();
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new MagpieDataError(); }
  if (!isObject(parsed) || !Array.isArray((parsed as RawFile).providers)) throw new MagpieDataError();
  // `providers` is `unknown` until narrowed, so assert the array shape before filtering.
  return ((parsed as RawFile).providers as unknown[]).filter(isObject);
}

function firstKey(raw: RawProvider): string | undefined {
  const single = str(raw.key);
  if (single) return single;
  if (Array.isArray(raw.keys)) {
    for (const entry of raw.keys) {
      if (typeof entry === 'string' && entry.length > 0) return entry;
      if (isObject(entry)) { const inner = str(entry.key) ?? str(entry.value); if (inner) return inner; }
    }
  }
  return undefined;
}

export function summarizeProvider(raw: RawProvider): ProviderSummary {
  const id = str(raw.id) ?? '';
  const endpoints: ProviderEndpoints = {};
  for (const key of ['chat', 'responses', 'anthropic'] as const) {
    const value = str(raw[key]);
    if (value) endpoints[key] = value;
  }
  const key = firstKey(raw);
  const count = typeof raw.key === 'string' && raw.key.length > 0 ? 1 : Array.isArray(raw.keys) ? raw.keys.filter(entry => typeof entry === 'string' ? !!str(entry) : isObject(entry) && !!(str(entry.key) ?? str(entry.value))).length : 0;
  return {
    id,
    name: str(raw.name) ?? id,
    ...(str(raw.preset) ? { preset: str(raw.preset) } : {}),
    endpoints,
    ...(key ? { keyMasked: maskKey(key) } : {}),
    keyCount: count,
    hasHeaders: isObject(raw.headers) && Object.keys(raw.headers).length > 0,
    agents: [...(endpoints.anthropic ? ['claude'] as const : []), ...(endpoints.responses ? ['codex'] as const : [])],
    was: Array.isArray(raw.was) ? raw.was.filter((value): value is string => typeof value === 'string') : [],
  };
}

export function readProviders(configDir: string): ProviderSummary[] {
  return readProvidersRaw(configDir).map(summarizeProvider);
}

// Only the legacy CLI helper and the one-time migration read clear keys; neither logs them.
export function providerKey(configDir: string, id: string, all = readProvidersRaw(configDir)): string | undefined {
  const found = all.find(raw => str(raw.id) === id) ?? all.find(raw => Array.isArray(raw.was) && raw.was.includes(id));
  return found ? firstKey(found) : undefined;
}
export const magpieKeyUsage = 'usage: heya magpie key <provider id>';

// Only the tests point this elsewhere (HEYA_MAGPIE_CONFIG_DIR); the real paths never set it.
export function magpieConfigDirForCall(): string {
  const override = process.env.HEYA_MAGPIE_CONFIG_DIR;
  if (override) return override;
  return legacyConfigDir(homedir(), heyaStateHome());
}

export async function magpieKeyCli(args: readonly string[]): Promise<number> {
  // `src/cli.ts` hands us everything after `magpie`: `['key', '<id>']`. Anything else is a
  // usage error (a helper reading stdout sees nothing but the reason on stderr).
  if (args[0] !== 'key' || args.length !== 2) {
    console.error(magpieKeyUsage);
    return 1;
  }
  const id = args[1]!;
  try {
    const key = providerKey(magpieConfigDirForCall(), id);
    if (!key) {
      console.error(`magpie: no key for provider ${id}`);
      return 1;
    }
    process.stdout.write(`${key}\n`);
    return 0;
  } catch (error) {
    console.error(error instanceof MagpieDataError ? 'magpie: 读不到 magpie 的数据' : 'magpie: 读取失败');
    return 1;
  }
}
