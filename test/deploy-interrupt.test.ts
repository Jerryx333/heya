import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { command } from '../src/deploy/command.ts';
import { addDeploy, deploy, ensureDeploys } from '../src/store/deploys.ts';

for (const [signal, exitCode, running] of [['SIGTERM', 143, true], ['SIGTERM', 143, false], ['SIGINT', 130, false]] as const) {
  test(`deploy worker logs ${signal} while ${running ? 'running' : 'checking'} and preserves the reason on recovery`, async t => {
    const home = mkdtempSync(join(tmpdir(), 'heya-deploy-interrupt-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const bin = join(home, 'bin'), state = join(home, '.heya'), ready = join(home, 'ready');
    mkdirSync(bin);
    mkdirSync(state);
    writeFileSync(join(state, 'config.json'), JSON.stringify({ deploy: { host: 'fake-host', peer: 'fake-peer' } }));
    // Both preflight commands stay local and fail without reaching checkout or remote mutation.
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\n: > "$HOME/ready"\nsleep 2\nexit 2\n', { mode: 0o755 });
    writeFileSync(join(bin, 'launchctl'), '#!/bin/sh\nsleep 2\nexit 2\n', { mode: 0o755 });
    const db = new DatabaseSync(join(state, 'heya.db'));
    t.after(() => db.close());
    ensureDeploys(db);
    const id = addDeploy(db, 'fake-host', 'origin/main', { heya: 'skip', ios: 'skip', now: false });
    const marker = join(home, 'group-terminated'), groupReady = join(home, 'group-ready');
    const worker = 'import { runDeployCli } from "./src/deploy/cli.ts"; process.exitCode = await runDeployCli(["--run-queued"], process.env.HEYA_HOME);';
    const args = ['--input-type=module', '-e', worker];
    const group = `trap 'touch "$HOME/group-terminated"; exit 0' TERM
echo ready
for i in 1 2 3 4 5; do sleep 1; done`;
    const groupSetup = `import { command } from './src/deploy/command.ts';
      import { writeFileSync } from 'node:fs';
      void command('/bin/sh', ['-c', ${JSON.stringify(group)}], { processGroup: true, timeout: 5000,
        onOutput: () => { writeFileSync(${JSON.stringify(groupReady)}, ''); return undefined; } });`;
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, HEYA_HOME: state };
    const child = spawn(process.execPath, running ? ['--input-type=module', '-e', groupSetup + worker] : args, { env, stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    const exited = once(child, 'exit');
    for (let i = 0; i < 250 && (!existsSync(ready) || (running && !existsSync(groupReady))) && child.exitCode === null; i++) await delay(20);
    assert.ok(existsSync(ready), 'fake preflight entered');
    assert.equal(deploy(db, id)?.status, 'checking');
    if (running) {
      assert.ok(existsSync(groupReady), 'detached group entered');
      db.prepare("UPDATE deploys SET status='running' WHERE id=?").run(id);
    }
    assert.ok(child.kill(signal));
    assert.deepEqual(await exited, [exitCode, null]);
    const reason = `收到 ${signal}（多半是 launchd bootout / heya setup 重装）` + (running ? '；需核对两台线上 HEAD 与 launchd PID；对端 watchdog.pause 停止续期，等待到期' : '');
    assert.equal(deploy(db, id)?.error, reason);
    assert.ok(readFileSync(join(state, 'deploys', `${id}.log`), 'utf8').includes(reason));
    if (running) {
      for (let i = 0; i < 100 && !existsSync(marker); i++) await delay(20);
      assert.ok(existsSync(marker), 'detached process group received SIGTERM');
    }
    const recovered = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(deploy(db, id)?.status, 'failed');
    assert.equal(deploy(db, id)?.error, reason);
  });
}

test('aborting a detached command preserves the abort reason when group kill returns EPERM', async t => {
  const controller = new AbortController(), reason = new Error('merge interrupted');
  const kill = process.kill.bind(process);
  const signals: string[] = [];
  const stderr = t.mock.method(console, 'error', () => {});
  t.mock.method(process, 'kill', (pid: number, signal: NodeJS.Signals) => {
    if (pid >= 0) return kill(pid, signal);
    signals.push(signal);
    throw Object.assign(new Error('permission denied'), { code: 'EPERM' });
  });
  const result = command(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], {
    signal: controller.signal,
    processGroup: true,
    onOutput: () => { controller.abort(reason); return undefined; },
  });
  await assert.rejects(result, error => error === reason);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.match(String(stderr.mock.calls[0]?.arguments[0]), /SIGTERM.*EPERM/);
});
