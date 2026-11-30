import { execFile, spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, openSync, readSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { qwenConnector, cliVersion, supportedConnector, toolVersionError, type Connector } from '../agents/connectors.ts';
import { login } from '../agent/cli-watch.ts';
import { commands, isWindows, localProgram } from '../platform/index.ts';

// qwen --version answers in well under a second; the read-only check runs it synchronously, so keep the wait short (review of).
const probeOptions = { encoding: 'utf8', timeout: 3_000, killSignal: 'SIGKILL', maxBuffer: 65536 } as const;
type VersionFact = { stamp: string; expires: number; version?: string };
const versions = new Map<string, VersionFact>();
function fileStamp(bin: string): string {
  const stat = statSync(bin);
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

// Windows: an Electron App's version is its package.json inside resources/app.asar, read from the
// archive's JSON header without unpacking it ( 第 4 步; WorkBuddy 5.11.3).
export function asarVersion(asar: string): string | undefined {
  const fd = openSync(asar, 'r');
  try {
    const head = Buffer.alloc(16);
    if (readSync(fd, head, 0, 16, 0) !== 16 || head.readUInt32LE(0) !== 4) return undefined;
    const length = head.readUInt32LE(12);
    if (length > 64 * 1024 * 1024) return undefined;
    const json = Buffer.alloc(length);
    if (readSync(fd, json, 0, length, 16) !== length) return undefined;
    const entry = (JSON.parse(json.toString('utf8')) as { files?: Record<string, { size?: unknown; offset?: unknown }> }).files?.['package.json'];
    const size = Number(entry?.size), offset = Number(entry?.offset);
    if (!Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || size <= 0 || size > 1024 * 1024) return undefined;
    const body = Buffer.alloc(size);
    if (readSync(fd, body, 0, size, 8 + head.readUInt32LE(4) + offset) !== size) return undefined;
    const version = (JSON.parse(body.toString('utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? cliVersion(version) : undefined;
  } catch { return undefined; } finally { closeSync(fd); }
}

function appVersion(c: Connector): ToolProbe {
  if (!c.app || !supportedConnector(c)) return {};
  const bin = c.app.bundle;
  try { accessSync(bin); } catch { return {}; }
  if (isWindows) {
    const asar = join(bin, 'resources', 'app.asar');
    try {
      const stamp = fileStamp(asar), cached = versions.get(asar);
      if (cached?.stamp === stamp && cached.expires > Date.now()) return { bin, version: cached.version };
      const version = asarVersion(asar);
      versions.set(asar, { stamp, expires: Date.now() + 60_000, version });
      return { bin, version };
    } catch { return { bin }; }
  }
  const plist = join(bin, 'Contents', 'Info.plist');
  try {
    const stamp = fileStamp(plist), cached = versions.get(plist);
    if (cached?.stamp === stamp && cached.expires > Date.now()) return { bin, version: cached.version };
    const result = spawnSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist], probeOptions);
    const version = result.status === 0 ? cliVersion(result.stdout) : undefined;
    versions.set(plist, { stamp, expires: Date.now() + 60_000, version });
    return { bin, version };
  } catch { return { bin }; }
}

export function toolReadOnly(c: Connector, bin: string): boolean {
  if (!supportedConnector(c)) return false;
  if (c.app) return c.readOnlyVersions.includes(appVersion(c).version ?? '');
  const override = process.env[c.binEnv] || bin;
  const executable = isAbsolute(override) ? override : commands.findExecutable(override);
  if (!executable) return false;
  try {
    const stamp = fileStamp(executable), cached = versions.get(executable);
    if (cached?.stamp === stamp && cached.expires > Date.now()) return c.readOnlyVersions.includes(cached.version ?? '');
    const result = spawnSync(localProgram(executable), c.versionArgs, probeOptions);
    const version = result.status === 0 ? cliVersion(result.stdout) : undefined;
    versions.set(executable, { stamp, expires: Date.now() + 60_000, version });
    return c.readOnlyVersions.includes(version ?? '');
  } catch { return false; }
}

export async function findTool(c: Connector, cwd: string): Promise<string | undefined> {
  if (!supportedConnector(c)) return undefined;
  const bin = process.env[c.binEnv] || c.bin;
  if (isAbsolute(bin)) {
    try { accessSync(bin, constants.X_OK); return bin; } catch { return undefined; }
  }
  if (isWindows) return commands.findExecutable(bin);
  if (bin.startsWith('-')) return undefined;
  try {
    const where = await login('/usr/bin/which', [bin], cwd, 10_000);
    return where.code === 0 ? where.stdout.trim().split('\n').filter(isAbsolute).at(-1) : undefined;
  } catch { return undefined; }
}

type ToolProbe = { bin?: string; version?: string };
const probes = new Map<string, { expires: number; pending: Promise<ToolProbe> }>();
async function probe(c: Connector, cwd: string): Promise<ToolProbe> {
  const bin = await findTool(c, cwd);
  if (!bin) return {};
  const version = await new Promise<string | undefined>(resolve => {
    try {
      execFile(localProgram(bin), c.versionArgs, { ...probeOptions, cwd },
        (error, stdout) => resolve(error ? undefined : cliVersion(stdout)));
    } catch { resolve(undefined); }
  });
  return { bin, version };
}

function cachedProbe(c: Connector, cwd: string): Promise<ToolProbe> {
  const key = JSON.stringify([c.id, cwd, process.env.PATH, process.env[c.binEnv], process.env.HOME, process.env.SHELL]);
  let cached = probes.get(key);
  if (!cached || cached.expires <= Date.now()) {
    cached = { expires: Date.now() + 60_000, pending: probe(c, cwd) };
    probes.set(key, cached);
  }
  return cached.pending;
}

export async function detectTool(c: Connector, cwd: string) {
  const { bin, version } = c.app ? appVersion(c) : await cachedProbe(c, cwd);
  const installed = bin !== undefined, versionError = installed && !c.app ? toolVersionError(version, c) : undefined;
  return { installed, version, signedIn: installed ? c.signedIn() : null,
    readOnlyOk: c.readOnlyVersions.includes(version ?? ''), versionError };
}

export const detectQwen = (cwd: string) => detectTool(qwenConnector, cwd);

export async function discoverToolModels(c: Connector, cwd: string): Promise<string[]> {
  const discovery = c.discovery, { bin } = await cachedProbe(c, cwd);
  if (!discovery || !bin) return [];
  return new Promise(resolve => {
    execFile(localProgram(bin), discovery.args, { ...probeOptions, timeout: discovery.timeout, cwd, env: { ...process.env, ...discovery.env } },
      (error, stdout) => resolve(error ? [] : [...new Set(stdout.split(/\r?\n/).map(id => id.trim()).filter(discovery.accepts))]));
  });
}
