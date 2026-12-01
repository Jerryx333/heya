// Friend-edition assembly owns the choice of features; the runtime knows only manifests.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compileBundles, LOADER } from './engine-bytecode.ts';

export function checkPluginFiles(dir: string): void {
  const walk = (path: string) => {
    for (const name of readdirSync(path)) {
      const file = join(path, name), st = lstatSync(file);
      if (st.isSymbolicLink()) throw new Error('engine: 插件包不能带符号链接');
      if (st.isDirectory()) walk(file);
      else if (name === 'load.cjs' && readFileSync(file, 'utf8') === LOADER) continue;
      else if (/\.(?:[cm]?[jt]sx?|py|map)$/i.test(name) || !st.isFile()) throw new Error(`engine: 插件包里有源码或非普通文件：${name}`);
    }
  };
  walk(dir);
}
const SKIP_ENGLISH = 'engine: 未找到英语插件源码，已跳过英语插件';

export function englishSource(configured = process.env.ENGLISH_LEARN_DIR): { dir: string; build: string } | undefined {
  const dir = resolve(configured ?? join(homedir(), 'code', 'ai', 'english-learn'));
  if (configured === undefined && !existsSync(dir)) return undefined;
  if (configured === '') throw new Error('engine: ENGLISH_LEARN_DIR 不能为空');
  if (!existsSync(join(dir, 'node', 'main.ts'))) throw new Error(`engine: 缺少 ${join(dir, 'node', 'main.ts')}；english-learn 的 Node 服务尚未就绪（可用 ENGLISH_LEARN_DIR 指定仓库）`);
  if (!existsSync(join(dir, 'node', 'starter'))) throw new Error('engine: english-learn 缺少 node/starter 入门课');
  const build = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  // plugin.json must identify exactly the source that ships, including its starter data.
  if (execFileSync('git', ['-C', dir, 'status', '--porcelain', '--', 'node'], { encoding: 'utf8' }).trim()) throw new Error('engine: english-learn/node 有未提交改动，请先提交再打包');
  return { dir, build };
}
export async function buildEnglishPlugin(options: { engine: string; source?: string; maps: string }): Promise<void> {
  const source = englishSource(options.source);
  if (!source) {
    console.log(SKIP_ENGLISH);
    return;
  }
  const stage = mkdtempSync(join(tmpdir(), 'heya-plugin-'));
  try {
    // Use the recorded commit, not files that can change during the build.
    execFileSync('tar', ['-x', '-C', stage], { input: execFileSync('git', ['-C', source.dir, 'archive', source.build, 'node'], { maxBuffer: 64 * 1024 * 1024 }) });
    await assembleEnglishPlugin({ source: join(stage, 'node'), engine: options.engine, maps: join(options.maps, source.build), build: source.build });
    console.log('engine: plugins/english 已组装，源码扫描通过');
  } finally { rmSync(stage, { recursive: true, force: true }); }
}
// Also used by offline assembly verification, with a fake service and the local Node.
export async function assembleEnglishPlugin(options: { source: string; engine: string; maps: string; build: string }): Promise<void> {
  const out = join(resolve(options.engine), 'plugins', 'english');
  if (existsSync(out)) throw new Error('engine: plugins/english 已存在，不覆盖');
  try {
    mkdirSync(out, { recursive: true });
    await compileBundles(options.source, join(resolve(options.engine), 'node'), ['main.ts'], [], options.maps, out, '.');
    const starter = join(options.source, 'starter'), names = readdirSync(starter);
    if (!names.length || names.some(name => !name.endsWith('.json') || !lstatSync(join(starter, name)).isFile())) throw new Error('engine: starter 只能包含课程 JSON，且不能为空');
    for (const name of names) JSON.parse(readFileSync(join(starter, name), 'utf8'));
    cpSync(starter, join(out, 'starter'), { recursive: true });
    writeFileSync(join(out, 'plugin.json'), JSON.stringify({ name: 'english', title: '练英语', port: 8772, entry: 'main.jsc', build: options.build }, null, 2) + '\n');
    checkPluginFiles(out);
  } catch (error) { rmSync(out, { recursive: true, force: true }); throw error; }
}
if (import.meta.main) {
  const args = process.argv.slice(2), at = (flag: string) => args[args.indexOf(flag) + 1];
  try {
    if (args.includes('--check')) console.log(englishSource() ? 'engine: english-learn Node 服务就绪' : SKIP_ENGLISH);
    else if (args.includes('--engine') && args.includes('--maps')) await buildEnglishPlugin({ engine: at('--engine')!, maps: at('--maps')! }); else throw new Error('用法：node scripts/engine-plugins.ts --check | --engine <引擎目录> --maps <包外目录>');
  } catch (error) { console.error(error instanceof Error ? error.message : 'engine: 插件打包失败'); process.exitCode = 1; }
}
