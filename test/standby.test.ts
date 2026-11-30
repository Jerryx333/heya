import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawnSync } from 'node:child_process';
import { markCleanStop, readStandby, RECENT_STOP_MS, standbyAfterRestart, standbyHolds, yieldToStandby } from '../src/daemon/standby.ts';

function withHome(body: string | undefined, run: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'heya-standby-'));
  try {
    if (body !== undefined) writeFileSync(join(home, 'standby.json'), body);
    run(home);
  } finally { rmSync(home, { recursive: true, force: true }); }
}

const ssh = (status: number | null) => ((..._args: unknown[]) => ({ status })) as unknown as typeof spawnSync;

test('no standby.json: starts as usual without asking anyone', () => {
  withHome(undefined, home => {
    assert.equal(readStandby(home), undefined);
    assert.equal(yieldToStandby(home), false);
  });
});

test('standby.json is checked before it reaches the ssh command line', () => {
  withHome('{"host":"mac-b; rm -rf ~","marker":".heya-standby/ACTIVE"}', home => assert.throws(() => readStandby(home), /host/));
  withHome('{"host":"mac-b","marker":"$(touch x)"}', home => assert.throws(() => readStandby(home), /marker/));
  withHome('{"host":"mac-b","marker":".heya-standby/ACTIVE","stop":["com.at.cloudflared-heya","bad label"]}', home => {
    assert.deepEqual(readStandby(home), { host: 'mac-b', marker: '.heya-standby/ACTIVE', stop: ['com.at.cloudflared-heya'] });
  });
  withHome('{"host":"mac-b","marker":".heya-standby/ACTIVE","start":["ai.heya.tunnel-peer","../x y"]}', home => {
    assert.deepEqual(readStandby(home)!.start, ['ai.heya.tunnel-peer']);
  });
});

test('yields only when the standby answers and holds the marker', () => {
  const standby = { host: 'mac-b', marker: '.heya-standby/ACTIVE' };
  assert.equal(standbyHolds(standby, ssh(0)), true);
  assert.equal(standbyHolds(standby, ssh(1)), false, 'marker missing');
  assert.equal(standbyHolds(standby, ssh(255)), false, 'standby unreachable');
  assert.equal(standbyHolds(standby, ssh(null)), false, 'ssh timed out');
});

test('a Mac that took heya back ignores the stale marker of the one that was down', () => {
  withHome('{"host":"127.0.0.1","marker":".heya-standby/ACTIVE","unless":".heya-standby/RECLAIMED"}', home => {
    assert.equal(readStandby(home)!.unless, '.heya-standby/RECLAIMED');
    mkdirSync(join(home, '.heya-standby'));
    writeFileSync(join(home, '.heya-standby', 'RECLAIMED'), '');
    // Never reaches ssh: the local file settles it.
    assert.equal(yieldToStandby(home, () => {}, home), false);
  });
  withHome('{"host":"mac-b","marker":".heya-standby/ACTIVE","unless":"$(x)"}', home => assert.throws(() => readStandby(home), /unless/));
});

test('right after a clean stop the standby is asked in the background; a crash or an older stop asks first', async () => {
  const { EventEmitter } = await import('node:events');
  const home = mkdtempSync(join(tmpdir(), 'heya-standby-'));
  try {
    writeFileSync(join(home, 'standby.json'), '{"host":"mac-b","marker":".heya-standby/ACTIVE"}');
    const asked: string[][] = [];
    const answer = (code: number | null) => ((_command: string, args: string[]) => {
      asked.push(args);
      const child = new EventEmitter();
      setImmediate(() => child.emit('exit', code));
      return child;
    }) as unknown as Parameters<typeof standbyAfterRestart>[4];
    assert.equal(standbyAfterRestart(home, () => {}, home, 5_000, answer(0)), undefined, 'no stamp (a crash, a cold boot): ask first');
    markCleanStop(home, 1_000_000);
    const later = standbyAfterRestart(home, () => {}, home, 1_000_000 + 2_000, answer(1));
    assert.ok(later, 'stopped two seconds ago: start at once');
    assert.equal(await later, false);
    assert.equal(existsSync(join(home, 'daemon-stopped-at')), false, 'read once');
    assert.deepEqual(asked.at(-1)!.slice(-2), ['mac-b', 'test -e .heya-standby/ACTIVE']);
    markCleanStop(home, 1_000_000);
    const lines: string[] = [];
    assert.equal(await standbyAfterRestart(home, line => lines.push(line), home, 1_000_000 + 2_000, answer(0)), true, 'the standby holds the marker: step aside');
    assert.match(lines[0]!, /正在接管/);
    markCleanStop(home, 1_000_000);
    assert.equal(standbyAfterRestart(home, () => {}, home, 1_000_000 + RECENT_STOP_MS, answer(0)), undefined, 'stopped too long ago');
    markCleanStop(home, 1_000_000);
    assert.equal(standbyAfterRestart(home, () => {}, home, 999_000, answer(0)), undefined, 'a stamp from the future is not trusted');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
