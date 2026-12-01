import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { command } from '../src/deploy/command.ts';

test('Heya 接收完整提交和显式仓库路径，分别核对本机在线与对端换版回执', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-deploy-heya-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sha = 'a'.repeat(40), repo = join(home, 'heya-live with space');
  const bare = join(home, 'releases', 'repo.git');
  const script = join(repo, 'apps/desktop/scripts/update-local.sh'), logs = join(home, 'Library/Application Support/Heya');
  mkdirSync(join(repo, 'apps/desktop/scripts'), { recursive: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'heya.log'), 'time=2099-01-01T00:00:00 msg=start (aaaaaaa)\ntime=2099-01-01T00:00:01 msg=connection state=在线\n');
  writeFileSync(script, `set -eu
test "$#" -eq 1
test "$1" = "$EXPECT_SHA"
test "$HEYA_REPO" = "$EXPECT_REPO"
test "$HEYA_PEERS" = peer-mac
printf '已换成 %s 的：main-mac\\n' "$1"
printf '没换上的：peer-mac（连不上或没装）\\n'
`);
  for (const repoArg of [repo, bare]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import {swapHeya} from './src/deploy/heya.ts';
      assert.deepEqual(await swapHeya(process.env.EXPECT_REPO, process.env.EXPECT_SHA, Date.now(), 'peer-mac', () => {}),
        {local: true, remote: false, version: 'aaaaaaa'});
    `], { env: { ...process.env, HOME: home, HEYA_LIVE: repo, HEYA_RELEASES_ROOT: join(home, 'releases'), EXPECT_REPO: repoArg, EXPECT_SHA: sha }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('Heya 超时终止仍持有输出管道的下游进程', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-heya-timeout-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const started = join(dir, 'started'), leaked = join(dir, 'leaked');
  const out = await command('/bin/bash', ['-c',
    '(touch "$1"; sleep 1; touch "$2") & wait', 'fixture', started, leaked], { timeout: 400, processGroup: true });
  assert.equal(out.code, 124);
  assert.ok(existsSync(started));
  await delay(1100);
  assert.ok(!existsSync(leaked));
});
