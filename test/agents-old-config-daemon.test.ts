import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { homeWithConfig, waitFor } from './prelaunch-helpers.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';

// an old config put back beside a database already on the Agent catalog (a backup of
// config.json alone, an old sample-private-project copy) stopped the daemon at every start, and launchd
// started it over and over. The whole daemon, twice: a good start, then one on the old config.
test('daemon: an old config beside the cut-over database is replaced by the last working one, and the owner is told', { timeout: 60_000 }, async t => {
  const home = homeWithConfig({ agent: { kind: 'claude', runtime: 'hc' }, app: { port: 8790 } });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'config.json'), legacy = readFileSync(path, 'utf8');
  const good = `${JSON.stringify({ ...starterConfig({ agent: 'claude', home }), ...JSON.parse(legacy), agent: { runtime: 'hc' } })}\n`;
  writeFileSync(path, good);
  initializeAgentChoices(home, JSON.parse(good));
  const driver = join(home, 'driver.ts');
  writeFileSync(driver, `import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
import { AppChannel } from ${JSON.stringify(join(process.cwd(), 'src/channels/app/index.ts'))};
await daemon(process.env.HEYA_HOME!, {
herdr: () => ({ createWorkspace: async () => ({paneId:'p',workspaceId:'w',terminalId:'t'}), paneTerminal: async () => 't', closeWorkspace: async () => {}, startClaude: async () => ({status:'ready'}), getAgent: async () => undefined, listPanes: async () => [], sendText: async () => {}, sendKeys: async () => {}, readPane: async () => '' }),
appChannel: options => new AppChannel({...options, config:{...options.config, port:0}})});
`);
  const run = async () => {
    const child = spawn(process.execPath, [driver], { env: { ...process.env, HOME: home, HEYA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    const exited = new Promise(resolve => child.once('exit', resolve));
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    await waitFor(() => { if (child.exitCode !== null) throw new Error(`后台退出了：\n${logs}`); return logs.includes('app listening'); }, 20_000);
    child.kill('SIGTERM'); await exited;
    return logs;
  };
  await run();
  assert.equal(readFileSync(join(home, 'backup/config.agents-last-good.json'), 'utf8'), readFileSync(path, 'utf8'));
  const working = readFileSync(path, 'utf8');
  writeFileSync(path, legacy);
  const logs = await run();
  assert.match(logs, /切换前的旧格式/);
  assert.equal(readFileSync(path, 'utf8'), working);
  const aside = readdirSync(home).filter(name => name.startsWith('config.json.before-agents-restore-'));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(home, aside[0]!), 'utf8'), legacy);
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
  try { assert.equal(db.prepare("SELECT count(*) AS n FROM local_alerts WHERE key='heya-config-restored'").get()!.n, 1); } finally { db.close(); }
  assert.ok(existsSync(join(home, aside[0]!)));
});
