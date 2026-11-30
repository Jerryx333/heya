// Builds the engine Heya.app carries: Node and heya, nothing else
// to install. heya is taken at a commit and shipped as V8 bytecode with no
// source (scripts/engine-bytecode.ts); node_modules keeps only the files heya can load — what esbuild reaches from
// heya's entry points, with their package.json files — so its 138 MB of production
// dependencies (every model vendor's SDK, Discord, esbuild itself) come down to a few MB,
// and the code that runs is byte for byte what npm installed. Node is the official
// build, checked against a pinned SHA-256, its symbols stripped (140 MB → 105 MB).
//
//   node scripts/engine.ts --out <dir> [--ref <commit>] [--cache <dir>] [--target darwin-arm64|win-x64]
//
// aiw rides along: its source at a pinned commit, without
// its docs and tests, in engine/aiw beside engine/heya. It runs on a Python heya downloads
// only once there are two seats to dispatch between (src/seats/runtime.ts).
//
// herdr-core, Claude Code and codex are not in it: Heya's first-run guide installs
// them with their own installers (Herdr Core is a signed app of its own, which macOS
// privacy settings name).
import { execFileSync, spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { bundleEngineJs, compileEngine, strayCode } from './engine-bytecode.ts';
import { ENTRIES } from './engine-entries.ts';
export { ENTRIES } from './engine-entries.ts';
import { relayClosure } from '../src/relay/owner.ts';
import { AIW_CAPABILITIES } from '../src/agents/capability.ts';
import { dirname, join, relative, resolve, sep } from 'node:path';

export const NODE = { version: '26.12.1', arch: 'darwin-arm64', sha256: '18830bf448fe187c650dc28c98aa8c968ed1d40b6dd032c081e70a384a1bf660' };
export const NODE_TARGETS = {
  'darwin-arm64': { ...NODE, archive: 'tar.xz' },
  'win-x64': { version: NODE.version, arch: 'win-x64', archive: 'zip', sha256: 'b3efd5c70cba3308ed46e7e699a9b8aac075bbc6b027fcb39c84c31acc25e2b4' },
} as const;
export type EngineTarget = keyof typeof NODE_TARGETS;

export function engineTarget(value = 'darwin-arm64'): EngineTarget {
  if (value === 'darwin-arm64' || value === 'win-x64') return value;
  throw new Error(`engine: 不支持的目标 ${value}（可选 darwin-arm64 或 win-x64）`);
}
// Optional native speedups discord.js asks for and does without.
const OPTIONAL = ['zlib-sync', 'bufferutil', 'utf-8-validate'];
// AIW_REPO opts in to bundling a checkout containing the pinned commit.
// AGENT_USE_REPO and AGENT_USE_PRIVATE_REPO opt in to bundling adapters.
export const AIW = {
  commit: {
    'darwin-arm64': '50a795e0112cc4b0e8ee1c31d260f82abe0f7d5a',
    // Dispatches on Windows: cli and agent_use rows, process trees ended on timeout.
    'win-x64': 'c8d4c165497b2e2dea8860434aa8184cb915ee0f',
  } satisfies Record<EngineTarget, string>,
  leave: /^(docs|tests|assets|shims|state|\.github|\.claude|\.coderabbit\.yaml|\.gitignore|\.provider|README.*|CONTRIBUTING.*|SECURITY\.md|install\.sh|uninstall\.sh)$/,
};
// skills/heya-use and skills/english-course are Heya's own skills for a friend's agent (src/agent/skills.ts); the other skills there are the owner's.
const HEYA_FILES = ['src', 'bin', 'prompts', 'skills/heya-use', 'skills/english-course', 'deploy/owner-session-hook.sh', 'LICENSE', 'THIRD_PARTY_NOTICES', 'package.json', 'package-lock.json'];
// The owner's own tools that come with `bin` but are not Heya's: repo-sync keeps the owner's two Macs' copies in step.
export const OWNER_ONLY = ['bin/repo-sync'];
export function dropOwnerOnly(heyaDir: string): void {
  for (const file of OWNER_ONLY) rmSync(join(heyaDir, file), { force: true });
}

const repo = resolve(import.meta.dirname, '..');
const say = (line: string) => console.log(`==> ${line}`);

function run(argv: string[], options: { cwd?: string; input?: Buffer } = {}): Buffer {
  return execFileSync(argv[0]!, argv.slice(1), { cwd: options.cwd, input: options.input, maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'] });
}

// Every file under dir, relative to it.
function files(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path, base) : [relative(base, path)];
  });
}

const size = (dir: string) => files(dir).reduce((sum, file) => sum + statSync(join(dir, file)).size, 0);
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

// Per target: Windows needs the core's Windows process handling and the WorkBuddy adapter's Windows paths.
// Windows carries only WorkBuddy.
const AGENT_USE_CORE = { 'darwin-arm64': '77aa084cf3a4d75c133601226839060228c4a202', 'win-x64': '0893287bc2f1a875d2cac7be8135337fc2040348' } satisfies Record<EngineTarget, string>;
const AGENT_USE_APPS = { 'darwin-arm64': '89a2ed4', 'win-x64': 'ef1cabb1281d0fd3be5bba8d223e3dd18f9912fb' } satisfies Record<EngineTarget, string>;
const appBase = ['scripts/provider_bridge.py', 'scripts/core_path.py', 'scripts/output_guard.py',
  'scripts/workspace_access.py', 'scripts/trajectory.py', 'skills/workbuddy-use'];
const appTrees = { 'darwin-arm64': [...appBase, 'skills/qoder-use', 'skills/doubao-use'], 'win-x64': appBase } satisfies Record<EngineTarget, string[]>;

export function assembleAgentUse(out: string, target: EngineTarget): void {
  const privateRepo = process.env.AGENT_USE_PRIVATE_REPO;
  const coreRepo = process.env.AGENT_USE_REPO;
  if (!privateRepo && !coreRepo) { say('agent-use 未配置，已跳过'); return; }
  if (!privateRepo || !coreRepo) throw new Error('engine: 请同时配置 AGENT_USE_REPO 和 AGENT_USE_PRIVATE_REPO');
  if (!existsSync(privateRepo)) {
    throw new Error(`engine: 私有适配器仓库目录不存在（${privateRepo}），请设置 AGENT_USE_PRIVATE_REPO 指向私有适配器仓库`);
  }
  const privateMarkers = (process.env.HEYA_PRIVATE_MARKERS ?? '').split(',').map(marker => marker.trim().toLowerCase()).filter(Boolean);
  mkdirSync(out, { recursive: true });
  const before = size(out);
  const stage = mkdtempSync(join(tmpdir(), 'heya-agent-use-'));
  const packs = [
    { name: 'agent-use', repo: coreRepo, ref: AGENT_USE_CORE[target], paths: ['scripts'] },
    { name: 'agent-use-apps', repo: privateRepo, ref: AGENT_USE_APPS[target], paths: appTrees[target] },
  ];
  try {
    for (const pack of packs) {
      const dir = join(stage, pack.name);
      const paths = run(['git', '-C', pack.repo, 'ls-tree', '-r', '--name-only', pack.ref, '--', ...pack.paths])
        .toString().trim().split('\n').filter(path => path && !/(?:^|\/)(?:tests|docs|__pycache__)(?:\/|$)|(?:make_video\.py|page_video\.js|test\.sh|install\.sh)$/.test(path));
      if (!paths.length) throw new Error(`engine: ${pack.name} 缺少适配器文件`);
      mkdirSync(dir);
      run(['tar', '-x', '-C', dir], { input: run(['git', '-C', pack.repo, 'archive', pack.ref, ...paths]) });
      for (const file of files(dir)) {
        const path = join(dir, file);
        if (!lstatSync(path).isFile() || privateMarkers.some(marker => (file + '\n' + readFileSync(path, 'utf8')).toLowerCase().includes(marker))) {
          throw new Error(`engine: ${pack.name} 私人信息扫描未通过`);
        }
      }
      if (existsSync(join(out, pack.name))) throw new Error(`engine: ${pack.name} 输出目录已存在`);
    }
    const names = packs.map(pack => pack.name);
    const compressed = gzipSync(run(['tar', '-cf', '-', '-C', stage, ...names])).length;
    for (const name of names) cpSync(join(stage, name), join(out, name), { recursive: true });
    say(`App 接法组装：引擎 ${before} → ${size(out)} 字节，新增目录 tar.gz ${compressed} 字节`);
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

// The node_modules files to keep: what heya loads (esbuild's metafile, resolved the way
// Node resolves: the "main" field, no "module" condition), and each package.json on
// the way up from one to node_modules (they say "type" and "exports").
export function keepList(heyaDir: string, loaded: string[]): Set<string> {
  const keep = new Set<string>();
  const top = join(heyaDir, 'node_modules');
  for (const file of loaded) {
    const absolute = resolve(heyaDir, file);
    if (!absolute.startsWith(top + sep)) continue;
    keep.add(relative(heyaDir, absolute));
    for (let dir = dirname(absolute); dir.startsWith(top + sep); dir = dirname(dir)) {
      if (existsSync(join(dir, 'package.json'))) keep.add(relative(heyaDir, join(dir, 'package.json')));
    }
  }
  return keep;
}

export async function loadedFiles(heyaDir: string): Promise<string[]> {
  let esbuild: typeof import('esbuild');
  try { esbuild = await import('esbuild'); } catch { throw new Error('engine: 找不到 esbuild（它是 @earendil-works/chord 带的依赖）；先在仓库里 npm ci'); }
  const result = await esbuild.build({
    absWorkingDir: heyaDir, entryPoints: ENTRIES.map(entry => join(heyaDir, entry)), bundle: true, write: false, metafile: true,
    outdir: join(heyaDir, '.unused'), platform: 'node', format: 'esm', target: 'node22', mainFields: ['main'], conditions: [],
    external: OPTIONAL, logLevel: 'silent',
  });
  return Object.keys(result.metafile!.inputs);
}

// Code that finds files by a computed path esbuild cannot follow. Each one was read by
// hand; one not listed here (a dependency update) stops the build until it is.
const DYNAMIC = /new URL\(\s*['"`][^'"`]+['"`]\s*,\s*import\.meta\.url\s*\)|require\.resolve\(|new Worker\(/g;
export const CHECKED: Record<string, string> = {
  // WorkerShardingStrategy's worker (its default is kept below); heya's Client shards simply.
  'node_modules/@discordjs/ws/dist/index.js: require.resolve(': 'discord 分片 worker，heya 不用',
  // ShardingManager runs the caller's own file; heya has none.
  'node_modules/discord.js/src/sharding/Shard.js: new Worker(': 'discord ShardingManager，heya 不用',
};
// Kept although nothing imports them: the files the hits above would load.
const EXTRA = ['node_modules/@discordjs/ws/dist/defaultWorker.js'];
export function dynamicLoads(heyaDir: string, kept: Iterable<string>): string[] {
  const hits: string[] = [];
  for (const file of kept) {
    if (!/\.(c|m)?js$/.test(file)) continue;
    for (const match of readFileSync(join(heyaDir, file), 'utf8').matchAll(DYNAMIC)) hits.push(`${file}: ${match[0]}`);
  }
  return hits;
}

function prune(heyaDir: string, keep: Set<string>): void {
  const top = join(heyaDir, 'node_modules');
  for (const file of files(top)) {
    const path = join('node_modules', file);
    if (!keep.has(path)) rmSync(join(heyaDir, path), { force: true });
  }
  // Empty directories go too, deepest first.
  const dirs = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .flatMap(entry => [...dirs(join(dir, entry.name)), join(dir, entry.name)]);
  for (const dir of dirs(top)) if (readdirSync(dir).length === 0) rmdirSync(dir);
}

async function download(url: string, path: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`engine: 下载失败 ${response.status} ${url}`);
  writeFileSync(path, Buffer.from(await response.arrayBuffer()));
}

async function node(cache: string, out: string): Promise<void> {
  const name = `node-v${NODE.version}-${NODE.arch}`, tarball = join(cache, `${name}.tar.xz`);
  mkdirSync(cache, { recursive: true });
  const digest = () => createHash('sha256').update(readFileSync(tarball)).digest('hex');
  if (!existsSync(tarball) || digest() !== NODE.sha256) {
    say(`下载 Node ${NODE.version}`);
    await download(`https://nodejs.org/dist/v${NODE.version}/${name}.tar.xz`, tarball);
  }
  if (digest() !== NODE.sha256) { rmSync(tarball, { force: true }); throw new Error('engine: Node 安装包的 SHA-256 对不上，已删掉，不用它'); }
  const stage = join(out, '.node');
  mkdirSync(stage, { recursive: true });
  run(['tar', '-xJf', tarball, '-C', stage, `${name}/bin/node`, `${name}/LICENSE`]);
  cpSync(join(stage, name, 'bin', 'node'), join(out, 'node'));
  mkdirSync(join(out, 'licenses'), { recursive: true });
  cpSync(join(stage, name, 'LICENSE'), join(out, 'licenses', 'node.txt'));
  rmSync(stage, { recursive: true, force: true });
  // Local symbols only: what Node needs to run stays. Stripping breaks the official
  // signature, so it is signed again ad hoc (the app's signing replaces that).
  run(['strip', '-x', join(out, 'node')]);
  run(['codesign', '--force', '--sign', '-', join(out, 'node')]);
  const version = run([join(out, 'node'), '--version']).toString().trim();
  if (version !== `v${NODE.version}`) throw new Error(`engine: 剥过的 Node 跑不起来（${version}）`);
}

export async function installWindowsNode(cache: string, out: string): Promise<void> {
  const target = NODE_TARGETS['win-x64'];
  const name = `node-v${target.version}-${target.arch}`;
  const archive = join(cache, `${name}.${target.archive}`);
  mkdirSync(cache, { recursive: true });
  const digest = () => createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (!existsSync(archive) || digest() !== target.sha256) {
    say(`下载 Node ${target.version}（${target.arch}）`);
    await download(`https://nodejs.org/dist/v${target.version}/${name}.${target.archive}`, archive);
  }
  if (digest() !== target.sha256) {
    rmSync(archive, { force: true });
    throw new Error('engine: Windows Node 安装包的 SHA-256 对不上，已删掉，不用它');
  }
  writeFileSync(join(out, 'node.exe'), run(['unzip', '-p', archive, `${name}/node.exe`]));
  mkdirSync(join(out, 'licenses'), { recursive: true });
  writeFileSync(join(out, 'licenses', 'node.txt'), run(['unzip', '-p', archive, `${name}/LICENSE`]));
}

export async function packageWindowsHeya(heyaDir: string, commit: string, aiwCommit: string) {
  await bundleEngineJs(heyaDir, ENTRIES, OPTIONAL);
  const launcher = join(heyaDir, 'bin', 'heya.cmd');
  const command = readFileSync(launcher, 'utf8');
  // Keep HEYA_NODE overrides, but default to the engine's Node without relying on PATH.
  const fallback = 'set "heya_boot_node=node.exe"';
  if (!command.includes(fallback)) throw new Error('engine: heya.cmd 缺少 Node 默认值');
  writeFileSync(launcher, command.replace(fallback, 'set "heya_boot_node=%~dp0..\\..\\node.exe"'));
  const pkg = JSON.parse(readFileSync(join(heyaDir, 'package.json'), 'utf8')) as { version: string };
  const manifest = { heya: { version: pkg.version, commit }, aiw: aiwCommit, node: NODE_TARGETS['win-x64'].version, arch: 'win-x64', bytecode: false, builtAt: new Date().toISOString() };
  writeFileSync(join(dirname(heyaDir), 'engine.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

// Exercise the shipped entry and its daemon imports before any credentials or network are needed.
function smokeEngine(out: string, target: EngineTarget, version: string): void {
  const windows = process.platform === 'win32';
  const nativeWindows = target === 'win-x64' && windows && process.arch === 'x64';
  const node = target === 'darwin-arm64' ? join(out, 'node')
    : nativeWindows ? join(out, 'node.exe') : process.execPath;
  const cli = join(out, 'heya', 'src', 'cli.ts');
  const sandbox = mkdtempSync(join(tmpdir(), 'heya-engine-smoke-'));
  try {
    // A missing state directory stops native Windows at its private-state check.
    const home = join(sandbox, 'state');
    if (!windows) mkdirSync(home);
    const env = { HEYA_HOME: home, HOME: sandbox, USERPROFILE: sandbox, LOCALAPPDATA: sandbox,
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
    const runCli = (...args: string[]) => spawnSync(node, [cli, ...args], {
      cwd: sandbox, env, encoding: 'utf8', timeout: 15_000, windowsHide: true,
    });
    const checkVersion = runCli('--version');
    if (checkVersion.status !== 0 || checkVersion.stdout.trim() !== version)
      throw new Error(`engine: ${target} --version 冒烟失败：${checkVersion.error ?? checkVersion.stderr}`);
    // Importing daemon/index.ts loads the provider presets before it reaches either check.
    const daemon = runCli('daemon');
    const expected = windows ? `Windows 私有权限无法验证：${JSON.stringify(home)}` : 'Cannot read valid config.json';
    if (daemon.status !== 1 || !daemon.stderr.split(/\r?\n/).includes(expected))
      throw new Error(`engine: ${target} daemon 冒烟失败（退出 ${daemon.status}）：${daemon.error ?? daemon.stderr}`);
    say(`${target} 冒烟通过（Node ${node === process.execPath ? '构建机' : '引擎自带'}，--version ${version}，daemon 到达状态检查：${expected.split('：')[0]}）`);
  } finally { rmSync(sandbox, { recursive: true, force: true }); }
}

export async function buildEngine(options: { out: string; ref: string; cache: string; target?: string }): Promise<Record<string, unknown>> {
  const target = engineTarget(options.target);
  const out = resolve(options.out), heyaDir = join(out, 'heya');
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`engine: ${out} 不是空目录`);
  const commit = run(['git', '-C', repo, 'rev-parse', `${options.ref}^{commit}`]).toString().trim();
  say(`从 ${options.ref}（${commit.slice(0, 7)}）取 heya`);
  mkdirSync(heyaDir, { recursive: true });
  if (process.env.HEYA_ENGINE_TEST_SOURCE === '1' && target === 'win-x64') {
    for (const file of HEYA_FILES) cpSync(join(repo, file), join(heyaDir, file), { recursive: true });
  } else {
    run(['tar', '-x', '-C', heyaDir], { input: run(['git', '-C', repo, 'archive', '--format=tar', commit, ...HEYA_FILES]) });
  }
  dropOwnerOnly(heyaDir);
  if (target === 'darwin-arm64') rmSync(join(heyaDir, 'bin', 'heya-bootstrap.mjs'), { force: true });

  say('只装生产依赖');
  const npm = spawnSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: heyaDir, stdio: ['ignore', 'ignore', 'inherit'] });
  if (npm.status !== 0) throw new Error('engine: npm ci 失败');
  const before = size(join(heyaDir, 'node_modules'));
  const keep = keepList(heyaDir, await loadedFiles(heyaDir));
  for (const file of EXTRA) if (existsSync(join(heyaDir, file))) keep.add(file);
  prune(heyaDir, keep);
  rmSync(join(heyaDir, 'package-lock.json'), { force: true });
  const after = size(join(heyaDir, 'node_modules'));
  say(`依赖 ${mb(before)} → ${mb(after)}（留 ${keep.size} 个文件）`);
  const unchecked = dynamicLoads(heyaDir, keep).filter(hit => !(hit in CHECKED));
  if (unchecked.length) throw new Error(`engine: 这些地方按算出来的路径加载文件，剪过的依赖里可能缺文件；逐个核过再加进 CHECKED：\n${unchecked.join('\n')}`);

  const aiwRepo = process.env.AIW_REPO;
  let aiwCommit = '';
  if (aiwRepo) {
    aiwCommit = run(['git', '-C', aiwRepo, 'rev-parse', `${AIW.commit[target]}^{commit}`]).toString().trim();
    const aiwFiles = run(['git', '-C', aiwRepo, 'ls-tree', '--name-only', aiwCommit]).toString().split('\n').filter(name => name && !AIW.leave.test(name));
    mkdirSync(join(out, 'aiw'), { recursive: true });
    run(['tar', '-x', '-C', join(out, 'aiw')], { input: run(['git', '-C', aiwRepo, 'archive', '--format=tar', aiwCommit, ...aiwFiles]) });
    // heya trusts the aiw it carries without running it when there is no Python of its own (src/agents/capability.ts): an aiw that does not declare what the Agent catalog needs must not be packed.
    const declared = readFileSync(join(out, 'aiw', 'capabilities.py'), 'utf8');
    const lacking = AIW_CAPABILITIES.filter(name => !declared.includes(`'${name}'`));
    if (lacking.length) throw new Error(`aiw ${aiwCommit.slice(0, 7)} 不支持 ${lacking.join('、')}，换一个更新的 AIW.commit 再打包`);
    say(`aiw ${aiwCommit.slice(0, 7)} ${mb(size(join(out, 'aiw')))}`);
  } else say('aiw 未配置，已跳过');

  assembleAgentUse(out, target);
  if (target === 'win-x64') await installWindowsNode(join(options.cache, target), out);
  else await node(options.cache, out);
  // The relay service's code, from the source while it is still here: the daemon restarts
  // the service only when this changes (src/relay/owner.ts relayCode).
  writeFileSync(join(heyaDir, 'relay-code.json'), `${JSON.stringify({ code: relayClosure(heyaDir).code })}\n`);
  if (target === 'win-x64') {
    say('heya 打包成 JavaScript');
    const manifest = await packageWindowsHeya(heyaDir, commit, aiwCommit);
    smokeEngine(out, target, manifest.heya.version);
    say(`引擎 ${mb(size(out))}：Node ${mb(statSync(join(out, 'node.exe')).size)}，heya ${mb(size(heyaDir))}`);
    return manifest;
  }
  // No heya source in the engine: bytecode bundles and a stub at each entry.
  say('heya 编成字节码');
  await compileEngine(heyaDir, join(out, 'node'), ENTRIES, OPTIONAL, join(options.cache, 'maps', commit));
  const stray = strayCode(heyaDir, ENTRIES);
  if (stray.length) throw new Error(`engine: 编完还留着源代码：\n${stray.join('\n')}`);
  const pkg = JSON.parse(readFileSync(join(heyaDir, 'package.json'), 'utf8')) as { version: string };
  const manifest = { heya: { version: pkg.version, commit }, aiw: aiwCommit, node: NODE.version, arch: NODE.arch, builtAt: new Date().toISOString() };
  writeFileSync(join(out, 'engine.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  smokeEngine(out, target, pkg.version);
  say(`引擎 ${mb(size(out))}：Node ${mb(statSync(join(out, 'node')).size)}，heya ${mb(size(heyaDir))}`);
  return manifest;
}

if (import.meta.main) {
  const args = process.argv.slice(2), value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const out = value('--out');
  if (!out) { console.error('用法 node scripts/engine.ts --out <目录> [--ref <提交>] [--cache <目录>] [--target darwin-arm64|win-x64] [--agent-use-only]'); process.exit(64); }
  if (args.includes('--agent-use-only')) {
    assembleAgentUse(out, engineTarget(value('--target')));
    process.exit(0);
  }
  buildEngine({ out, target: args.includes('--target') ? value('--target') ?? '' : undefined, ref: value('--ref') ?? 'HEAD', cache: value('--cache') ?? join(homedir(), 'Library', 'Caches', 'heya-build') })
    .catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
}
