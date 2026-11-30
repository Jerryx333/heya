import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeWithCatalog, waitFor } from './prelaunch-helpers.ts';

test('daemon shutdown stops its bundled plugin and child token never enters daemon logs', { timeout: 20000 }, async t => {
  const home = homeWithCatalog({ app: { port: 8790 } });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const engine = join(home, 'engine'), plugin = join(engine, 'plugins/notes'), seen = join(home, 'seen');
  mkdirSync(plugin, { recursive: true }); symlinkSync(process.execPath, join(engine, 'node'));
  writeFileSync(join(engine, 'engine.json'), JSON.stringify({ heya: { commit: 'a'.repeat(40) } }));
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'notes', title: 'notes', port: 8772, entry: 'main.js' }));
  writeFileSync(join(plugin, 'main.js'), `require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({pid:process.pid, token:process.env.HEYA_PLUGIN_TOKEN})); console.error(process.env.HEYA_PLUGIN_TOKEN); setInterval(() => {}, 1000);`);
  const driver = join(home, 'driver.ts');
  // Real App listener on an ephemeral port; sandbox EPERM is an acceptance failure, never skipped.
  writeFileSync(driver, `import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
import { AppChannel } from ${JSON.stringify(join(process.cwd(), 'src/channels/app/index.ts'))};
await daemon(process.env.HEYA_HOME!, {engine:{file:${JSON.stringify(join(engine, 'engine.json'))}},
herdr: () => ({ createWorkspace: async () => ({paneId:'p',workspaceId:'w',terminalId:'t'}), paneTerminal: async () => 't', closeWorkspace: async () => {}, startClaude: async () => ({status:'ready'}), getAgent: async () => undefined, readAgent: async () => '', prompt: async () => {} }),
appChannel: options => new AppChannel({...options, config:{...options.config, port:0}})});
`);
  const child = spawn(process.execPath, [driver], { env: { ...process.env, HOME: home, HEYA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let row: { pid: number; token: string } | undefined;
  await waitFor(() => { if (child.exitCode !== null || logs.includes('could not listen')) throw new Error(logs); try { row = JSON.parse(readFileSync(seen, 'utf8')); return true; } catch { return false; } }, 12000);
  child.kill('SIGTERM'); assert.deepEqual(await exited, { code: 0, signal: null });
  assert.throws(() => process.kill(row!.pid, 0), { code: 'ESRCH' });
  assert.ok(!logs.includes(row!.token));
});
