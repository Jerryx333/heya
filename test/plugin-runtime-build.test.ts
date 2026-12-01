import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleEnglishPlugin, checkPluginFiles, englishSource } from '../scripts/engine-plugins.ts';
import { pluginAddresses } from '../src/plugins/runtime.ts';
import { compileEngine, strayCode } from '../scripts/engine-bytecode.ts';

test('minimal offline engine assembly compiles and runs a plugin, keeps starter and build, rejects source', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-plugin-build-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = join(home, 'source'), engine = join(home, 'engine');
  mkdirSync(join(source, 'starter'), { recursive: true }); mkdirSync(engine);
  symlinkSync(process.execPath, join(engine, 'node'));
  writeFileSync(join(source, 'main.ts'), `import { readFileSync } from 'node:fs';
import { join } from 'node:path';
await Promise.resolve();
console.log(readFileSync(join(import.meta.dirname, 'starter', 'intro.json'), 'utf8'));
`);
  writeFileSync(join(source, 'starter/intro.json'), '{"course":"fixture"}');
  await assembleEnglishPlugin({ source, engine, maps: join(home, 'maps'), build: 'a'.repeat(40) });
  const dir = join(engine, 'plugins/english');
  assert.deepEqual(readdirSync(dir).sort(), ['load.cjs', 'main.jsc', 'plugin.json', 'starter']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')), { name: 'english', title: '练英语', port: 8772, entry: 'main.jsc', build: 'a'.repeat(40) });
  const result = execFileSync(join(engine, 'node'), ['-e', 'require(process.argv[1])("main")', join(dir, 'load.cjs')], { encoding: 'utf8' });
  assert.equal(JSON.parse(result).course, 'fixture'); checkPluginFiles(join(engine, 'plugins'));
  for (const name of ['leak.ts', 'leak.py', 'leak.js', 'leak.map']) {
    writeFileSync(join(dir, name), 'private source'); assert.throws(() => checkPluginFiles(dir), /源码/); rmSync(join(dir, name));
  }
  writeFileSync(join(dir, 'load.cjs'), 'private source'); assert.throws(() => checkPluginFiles(dir), /源码/);
  assert.throws(() => englishSource(join(home, 'missing')), /Node 服务尚未就绪/);
});

test('shared bytecode refactor preserves engine stubs and import.meta paths', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-engine-build-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'src')); writeFileSync(join(home, 'package.json'), '{"type":"module"}');
  writeFileSync(join(home, 'src/cli.ts'), `await Promise.resolve(); console.log(import.meta.filename);`);
  await compileEngine(home, process.execPath, ['src/cli.ts'], [], join(home, 'maps'));
  assert.equal(execFileSync(process.execPath, [join(home, 'src/cli.ts')], { encoding: 'utf8' }).trim(), join(realpathSync(home), 'src/cli.ts'));
  // maps are deliberately outside a real engine; this fixture removes them before the scan.
  rmSync(join(home, 'maps'), { recursive: true });
  assert.deepEqual(strayCode(home, ['src/cli.ts']), []);
});

test('offline engine assembles and runs without the optional English source', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-engine-no-plugin-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const engine = join(home, 'engine'), heya = join(engine, 'heya'), maps = join(home, 'maps');
  mkdirSync(join(heya, 'src'), { recursive: true });
  writeFileSync(join(heya, 'package.json'), '{"type":"module"}');
  writeFileSync(join(heya, 'src/cli.ts'), 'console.log("engine ready");');
  await compileEngine(heya, process.execPath, ['src/cli.ts'], [], maps);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.ENGLISH_LEARN_DIR;
  const result = execFileSync(process.execPath, ['scripts/engine-plugins.ts', '--engine', engine, '--maps', maps], { env, encoding: 'utf8' });
  assert.deepEqual(result.trim().split(/\r?\n/), ['engine: 未找到英语插件源码，已跳过英语插件']);
  assert.deepEqual(readdirSync(engine), ['heya']);
  assert.deepEqual(pluginAddresses(engine), []);
  assert.equal(execFileSync(process.execPath, [join(heya, 'src/cli.ts')], { encoding: 'utf8' }).trim(), 'engine ready');
});
