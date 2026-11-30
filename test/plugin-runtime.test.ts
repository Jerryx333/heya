import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { bundledPlugins, pluginAddresses, PluginRuntime, restartDelay } from '../src/plugins/runtime.ts';
import { pluginList } from '../src/channels/app/plugins.ts';
import type { AppResponse } from '../src/channels/app/http.ts';

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-runtime-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) { if (check()) return; await delay(10); }
  assert.fail('fake plugin did not reach the expected state');
}
function fixture(home: string, code = '') {
  const dir = join(home, 'plugins', 'notes'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'notes', title: '笔记', port: 8772, entry: 'main.js' }));
  writeFileSync(join(dir, 'main.js'), `const fs = require('node:fs');
fs.appendFileSync(process.env.PLUGIN_DATA + '/starts', JSON.stringify({ pid: process.pid, token: process.env.HEYA_PLUGIN_TOKEN, port: process.env.PLUGIN_PORT, ai: process.env.HEYA_AI_URL, courses: process.env.HEYA_COURSES_URL, data: process.env.PLUGIN_DATA }) + '\\n');
${code || 'setInterval(() => {}, 1000);'}\n`);
}
const starts = (home: string): { pid: number; token: string; port: string; ai: string; courses: string; data: string }[] => {
  try { return readFileSync(join(home, 'data', 'notes', 'starts'), 'utf8').trim().split('\n').map(s => JSON.parse(s)); } catch { return []; }
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('without plugins directory: no process starts, list is exactly the configured list', async t => {
  const home = setup(t), configured = [{ name: 'english', title: '练英语', url: 'http://127.0.0.1:8771' }];
  // A nonexistent executable makes any accidental spawn observable via its retry.
  let retries = 0;
  const runtime = new PluginRuntime({ engineDir: home, configured, dataDir: join(home, 'data'), node: '/missing/node', schedule: () => { retries++; return setTimeout(() => {}, 1); } });
  assert.deepEqual(runtime.plugins, configured);
  const list = (plugins: typeof configured) => { let body: unknown; pluginList(plugins, { json: (_code: number, data: unknown) => { body = data; } } as AppResponse); return body; };
  assert.deepEqual(list(runtime.plugins as typeof configured), list(configured));
  runtime.start(8790); await delay(40); await runtime.stop();
  assert.equal(retries, 0); assert.equal(existsSync(join(home, 'data')), false);
  assert.deepEqual(new PluginRuntime({ dataDir: home }).plugins, []);
});

test('configured name wins and never launches bundled service', async t => {
  const home = setup(t); fixture(home);
  const configured = [{ name: 'notes', url: 'http://127.0.0.1:8771' }];
  const runtime = new PluginRuntime({ engineDir: home, configured, dataDir: join(home, 'data'), node: process.execPath });
  runtime.start(8790); await delay(40); await runtime.stop();
  assert.deepEqual(runtime.plugins, configured); assert.deepEqual(starts(home), []);
});

test('start passes generic environment; token works only while running; stop reaps child', async t => {
  const home = setup(t); fixture(home);
  const runtime = new PluginRuntime({ engineDir: home, dataDir: join(home, 'data'), node: process.execPath });
  t.after(() => runtime.stop());
  assert.deepEqual(runtime.plugins, [{ name: 'notes', title: '笔记', url: 'http://127.0.0.1:8772' }]);
  runtime.start(8790); await until(() => starts(home).length === 1);
  const row = starts(home)[0]!;
  assert.match(row.token, /^[a-f0-9]{64}$/); assert.equal(row.port, '8772'); assert.equal(row.ai, 'http://127.0.0.1:8790/internal/ai/once'); assert.equal(row.courses, 'http://127.0.0.1:8790/internal/courses/');
  assert.equal(row.data, join(home, 'data', 'notes')); assert.equal(runtime.authenticate(row.token), 'notes');
  for (const token of [undefined, ['a'], '', 'x'.repeat(64), 'a'.repeat(64), row.token.slice(1)]) assert.equal(runtime.authenticate(token), undefined);
  await runtime.stop(); assert.equal(runtime.authenticate(row.token), undefined); assert.equal(alive(row.pid), false);
});

test('the read-only address list is what the App proxies: configured first, bundled by its manifest port', t => {
  const home = setup(t); fixture(home);
  const configured = [{ name: 'english', title: '练英语', url: 'http://127.0.0.1:8771' }];
  // Same shape as the runtime's own list, which a session asks for with `heya plugins --json`.
  assert.deepEqual(pluginAddresses(home, configured), [
    { name: 'english', title: '练英语', url: 'http://127.0.0.1:8771' },
    { name: 'notes', title: '笔记', url: 'http://127.0.0.1:8772' },
  ]);
  assert.deepEqual(pluginAddresses(join(home, 'none'), configured), configured);
  assert.deepEqual(pluginAddresses(undefined), []);
});

test('crashes revoke and rotate tokens, restart at 1s/2s/.../60s; stop cancels backoff', async t => {
  const home = setup(t); fixture(home, 'process.exit(1);');
  const delays: number[] = [], pending: (() => void)[] = [];
  const runtime = new PluginRuntime({ engineDir: home, dataDir: join(home, 'data'), node: process.execPath,
    schedule: (fn, ms) => { delays.push(ms); pending.push(fn); return setTimeout(() => {}, 1); } });
  t.after(() => runtime.stop()); runtime.start(8790);
  await until(() => delays.length === 1);
  const old = starts(home)[0]!.token; assert.equal(runtime.authenticate(old), undefined);
  pending.shift()!(); await until(() => delays.length === 2);
  assert.notEqual(starts(home)[1]!.token, old); assert.deepEqual(delays, [1000, 2000]);
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => restartDelay(i)), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  await runtime.stop(); pending.shift()!(); await delay(40); assert.equal(starts(home).length, 2);
});

test('invalid entry, name or port cannot escape the plugin directory', t => {
  const home = setup(t); fixture(home);
  for (const bad of [{ entry: '../main.js' }, { name: 'other' }, { port: 0 }, { port: 65536 }, { title: 'bad\ntext' }]) {
    writeFileSync(join(home, 'plugins/notes/plugin.json'), JSON.stringify({ name: 'notes', title: 'notes', port: 8772, entry: 'main.js', ...bad }));
    assert.deepEqual(bundledPlugins(home), []);
  }
});

test('stop kills a stubborn plugin process group including descendants', async t => {
  const home = setup(t);
  fixture(home, `process.on('SIGTERM', () => {});
const child = require('node:child_process').spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], {stdio:'ignore'});
fs.writeFileSync(process.env.PLUGIN_DATA + '/descendant', String(child.pid));
setInterval(() => {}, 1000);`);
  const runtime = new PluginRuntime({ engineDir: home, dataDir: join(home, 'data'), node: process.execPath });
  t.after(() => runtime.stop()); runtime.start(8790);
  const descendant = join(home, 'data/notes/descendant');
  await until(() => existsSync(descendant));
  const pid = Number(readFileSync(descendant, 'utf8'));
  await runtime.stop(); await until(() => !alive(pid) && !alive(starts(home)[0]!.pid));
});
