import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from '../src/daemon/lock.ts';
import { renderDeployAgent, renderMergeAgent } from '../src/daemon/launchd.ts';

// bin/launchd-safe against a fake launchctl: state lives in files under $S.
//   reg/<label>      registered (no pid kept: the fake's jobs have none)
//   fail/<label>     bootstraps still to refuse with 5 (a number), or "always"
//   bad              a bootstrap of a plist containing BAD is refused
//   linger/<label>   after a bootout the job stays for this many prints, refusing bootstraps with 5 meanwhile
//   disabled/<label> launchctl disable
//   pending/<label>  number of prints before a registered job starts
const SCRIPT = join(import.meta.dirname, '..', 'bin', 'launchd-safe');
const FAKE = `#!/bin/sh
S=$FAKE_STATE; echo "$*" >> "$S/calls"
label() { echo "\${1##*/}"; }
case $1 in
  print) l=$(label "$2")
    if [ -s "$S/going/$l" ]; then n=$(cat "$S/going/$l")
      [ "$n" -gt 0 ] && { echo $((n - 1)) > "$S/going/$l"; exit 0; }
      rm -f "$S/going/$l" "$S/reg/$l"; exit 1; fi
    [ -e "$S/reg/$l" ] || exit 1
    if [ -s "$S/pending/$l" ]; then n=$(cat "$S/pending/$l")
      [ "$n" -gt 0 ] && { echo $((n - 1)) > "$S/pending/$l"; exit 0; }
      echo "pid = 123"; exit 0; fi
    [ ! -s "$S/reg/$l" ] || cat "$S/reg/$l" ;;
  print-disabled) for f in "$S"/disabled/*; do [ -e "$f" ] && echo "	\\"\${f##*/}\\" => disabled"; done; exit 0 ;;
  bootout) l=$(label "$2"); [ -e "$S/reg/$l" ] || exit 3
    if [ -s "$S/linger/$l" ]; then mv "$S/linger/$l" "$S/going/$l"; exit 0; fi
    rm -f "$S/reg/$l" ;;
  bootstrap) l=$(basename "$3" .plist); [ -f "$3" ] || exit 5
    [ -e "$S/going/$l" ] && exit 5
    [ -e "$S/reg/$l" ] && exit 37
    if [ -e "$S/fail/$l" ]; then n=$(cat "$S/fail/$l")
      [ "$n" = always ] && exit 5
      [ "$n" -gt 0 ] && { echo $((n - 1)) > "$S/fail/$l"; exit 5; }; fi
    grep -q BAD "$3" && exit 5
    touch "$S/reg/$l" ;;
  disable) touch "$S/disabled/$(label "$2")" ;;
  kickstart) [ -e "$S/reg/$(label "$2")" ] ;;
  enable) rm -f "$S/disabled/$(label "$2")" ;;
  *) exit 64 ;;
esac
`;

type Run = { code: number | null; out: string; err: string; calls: string[] };
function world(body: (w: {
  home: string; agents: string; state: string;
  run(...args: string[]): Run;
  plist(label: string, text?: string): string;
  registered(label: string): boolean;
}) => void, realPlutil = false): void {
  const root = mkdtempSync(join(tmpdir(), 'launchd-safe-'));
  try {
    const state = join(root, 'state'), home = join(root, 'home'), agents = join(home, 'Library', 'LaunchAgents');
    for (const dir of ['reg', 'fail', 'linger', 'going', 'disabled', 'pending']) mkdirSync(join(state, dir), { recursive: true });
    mkdirSync(agents, { recursive: true });
    const fake = join(root, 'launchctl'), plutil = join(root, 'plutil');
    writeFileSync(fake, FAKE); chmodSync(fake, 0o755);
    writeFileSync(plutil, '#!/bin/sh\n! grep -q INVALID "$2"\n'); chmodSync(plutil, 0o755);
    body({
      home, agents, state,
      run: (...args) => {
        rmSync(join(state, 'calls'), { force: true });
        const r = spawnSync('/bin/sh', [SCRIPT, ...args], { encoding: 'utf8', env: {
          PATH: '/usr/bin:/bin', HOME: home, FAKE_STATE: state, LAUNCHD_SAFE_LAUNCHCTL: fake, LAUNCHD_SAFE_PLUTIL: realPlutil ? '/usr/bin/plutil' : plutil,
          LC_ALL: 'en_US.UTF-8', LAUNCHD_SAFE_WAIT: '3', LAUNCHD_SAFE_STEP: '1' } });
        const calls = existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n') : [];
        return { code: r.status, out: r.stdout.trim(), err: r.stderr, calls };
      },
      plist: (label, text = `<plist>${label}</plist>`) => { const file = join(agents, `${label}.plist`); writeFileSync(file, text); return file; },
      registered: label => existsSync(join(state, 'reg', label)),
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('ensure: registered stays as it is, a missing job is bootstrapped and checked', () => world(w => {
  const file = w.plist('ai.heya.daemon');
  let r = w.run('ensure', 'ai.heya.daemon', file);
  assert.deepEqual([r.code, r.out], [0, 'started']);
  assert.ok(w.registered('ai.heya.daemon'));
  r = w.run('ensure', 'ai.heya.daemon', file);
  assert.deepEqual([r.code, r.out], [0, 'running']);
  assert.ok(!r.calls.some(call => call.startsWith('bootstrap')), 'nothing loaded twice');
}));

test('ensure: "5: Input/output error" while the old job winds down is retried until it loads', () => world(w => {
  const file = w.plist('ai.heya.peer-daemon');
  writeFileSync(join(w.state, 'fail', 'ai.heya.peer-daemon'), '2');
  const r = w.run('ensure', 'ai.heya.peer-daemon', file);
  assert.deepEqual([r.code, r.out], [0, 'started']);
  assert.equal(r.calls.filter(call => call.startsWith('bootstrap')).length, 3);
}));

test('ensure waits for a live previous PID with the real ps start time', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label), state = join(w.home, '.heya');
  const ps = spawnSync('/bin/ps', ['-p', String(process.pid), '-o', 'lstart='], {
    encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' },
  });
  assert.equal(ps.status, 0, ps.error?.message ?? ps.stderr);
  assert.ok(ps.stdout.trim());
  mkdirSync(state);
  writeFileSync(join(state, `.launchd-${label}.pid`), `${process.pid} ${ps.stdout}`);
  const r = w.run('ensure', label, file);
  assert.deepEqual([r.code, r.out], [1, 'failed'], r.err);
  assert.ok(!r.calls.some(call => call.startsWith('bootstrap')));
  assert.ok(!w.registered(label));
}));

test('ensure: one that never loads says failed and exits non-zero', () => world(w => {
  const file = w.plist('ai.heya.daemon');
  writeFileSync(join(w.state, 'fail', 'ai.heya.daemon'), 'always');
  const r = w.run('ensure', 'ai.heya.daemon', file);
  assert.deepEqual([r.code, r.out], [1, 'failed']);
  assert.match(r.err, /装不上/);
}));

test('ensure skips: no plist, stopped on purpose, a standby running this Mac\'s heya', () => world(w => {
  assert.equal(w.run('ensure', 'ai.heya.daemon', join(w.agents, 'ai.heya.daemon.plist')).out, 'skipped:no-plist');
  const file = w.plist('ai.heya.peer-daemon');
  writeFileSync(join(w.state, 'disabled', 'ai.heya.peer-daemon'), '');
  assert.equal(w.run('ensure', 'ai.heya.peer-daemon', file).out, 'skipped:disabled');
  rmSync(join(w.state, 'disabled', 'ai.heya.peer-daemon'));
  mkdirSync(join(w.home, '.heya-standby')); writeFileSync(join(w.home, '.heya-standby', 'ACTIVE'), '');
  const r = w.run('ensure', 'ai.heya.peer-daemon', file);
  assert.deepEqual([r.code, r.out], [0, 'skipped:standby-active']);
  assert.ok(!w.registered('ai.heya.peer-daemon'));
}));

test('reload: the new plist replaces the old and loads; the backup is cleaned up', () => world(w => {
  const file = w.plist('ai.heya.peer-daemon', '<plist>old</plist>');
  writeFileSync(join(w.state, 'reg', 'ai.heya.peer-daemon'), '');
  const next = join(w.agents, '.next'); writeFileSync(next, '<plist>heya-live</plist>');
  writeFileSync(join(w.state, 'fail', 'ai.heya.peer-daemon'), '1');
  const r = w.run('reload', 'ai.heya.peer-daemon', file, next);
  assert.deepEqual([r.code, r.out], [0, 'reloaded'], r.err);
  assert.equal(readFileSync(file, 'utf8'), '<plist>heya-live</plist>');
  assert.ok(w.registered('ai.heya.peer-daemon'));
  assert.deepEqual(readdirSync(w.agents).sort(), ['ai.heya.peer-daemon.plist']);
}));

test('reload: waits for a job that lingers after bootout before loading again', () => world(w => {
  const file = w.plist('ai.heya.relay');
  writeFileSync(join(w.state, 'reg', 'ai.heya.relay'), '');
  writeFileSync(join(w.state, 'linger', 'ai.heya.relay'), '2');
  const next = join(w.agents, '.next'); writeFileSync(next, '<plist>new</plist>');
  const r = w.run('reload', 'ai.heya.relay', file, next);
  assert.deepEqual([r.code, r.out], [0, 'reloaded'], r.err);
  // Loaded once, after the old job was gone: no "5: Input/output error" to begin with.
  assert.equal(r.calls.filter(call => call.startsWith('bootstrap')).length, 1);
  assert.ok(w.registered('ai.heya.relay'));
}));

test('reload: a new plist that will not load puts the old one back and loads it', () => world(w => {
  const file = w.plist('ai.heya.peer-daemon', '<plist>old</plist>');
  writeFileSync(join(w.state, 'reg', 'ai.heya.peer-daemon'), '');
  const next = join(w.agents, '.next'); writeFileSync(next, '<plist>BAD</plist>');
  const r = w.run('reload', 'ai.heya.peer-daemon', file, next);
  assert.equal(r.code, 1);
  assert.match(r.err, /换回原配置/);
  assert.match(r.err, /已按原配置装回/);
  assert.equal(readFileSync(file, 'utf8'), '<plist>old</plist>');
  assert.ok(w.registered('ai.heya.peer-daemon'), 'running on the old plist');
}));

test('reload: an invalid plist changes nothing', () => world(w => {
  const file = w.plist('ai.heya.daemon', '<plist>old</plist>');
  writeFileSync(join(w.state, 'reg', 'ai.heya.daemon'), '');
  const next = join(w.agents, '.next'); writeFileSync(next, 'INVALID');
  const r = w.run('reload', 'ai.heya.daemon', file, next);
  assert.equal(r.code, 1);
  assert.deepEqual(r.calls.filter(call => /^boot/.test(call)), []);
  assert.equal(readFileSync(file, 'utf8'), '<plist>old</plist>');
}));

test('stop lasts: ensure leaves it off until start', () => world(w => {
  const file = w.plist('ai.heya.peer-daemon');
  writeFileSync(join(w.state, 'reg', 'ai.heya.peer-daemon'), '');
  assert.equal(w.run('stop', 'ai.heya.peer-daemon').code, 0);
  assert.ok(!w.registered('ai.heya.peer-daemon'));
  assert.equal(w.run('ensure', 'ai.heya.peer-daemon', file).out, 'skipped:disabled');
  assert.deepEqual([w.run('start', 'ai.heya.peer-daemon', file).out], ['started']);
  assert.ok(w.registered('ai.heya.peer-daemon'));
}));

test('ensure-all: the daemons whose plists are here, each on its own line', () => world(w => {
  w.plist('ai.heya.peer-daemon');
  w.plist('ai.heya.hc');
  const r = w.run('ensure-all');
  assert.deepEqual([r.code, r.out], [0, 'ai.heya.peer-daemon started']);
  writeFileSync(join(w.state, 'fail', 'ai.heya.daemon'), 'always');
  w.plist('ai.heya.daemon');
  const again = w.run('ensure-all');
  assert.equal(again.code, 1);
  assert.equal(again.out, 'ai.heya.daemon failed\nai.heya.peer-daemon running');
}));

test('deploy pause blocks reload and automatic ensure', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label);
  const state = join(w.home, '.heya');
  const next = join(w.agents, '.next');
  mkdirSync(state);
  writeFileSync(next, '<plist>new</plist>');
  writeFileSync(join(state, 'watchdog.pause'), String(Math.floor(Date.now() / 1000) + 1200));
  const reload = w.run('reload', label, file, next);
  assert.equal(reload.code, 1);
  assert.match(reload.err, /watchdog\.pause/);
  assert.ok(!reload.calls.some(call => call.startsWith('boot')));
  assert.equal(w.run('ensure', label, file).out, 'skipped:watchdog-pause');
  assert.equal(w.run('ensure-all').out, `${label} skipped:watchdog-pause`);
}));

test('reload --if-loaded replaces an unloaded plist without starting it', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label);
  const next = join(w.agents, '.next');
  writeFileSync(next, '<plist>new</plist>');
  const result = w.run('reload', label, file, next, '--if-loaded');
  assert.deepEqual([result.code, result.out], [0, 'updated']);
  assert.equal(readFileSync(file, 'utf8'), '<plist>new</plist>');
  assert.ok(!result.calls.some(call => call.startsWith('boot')));
}));

test('handback during deploy pause clears the yield marker and reports a retryable start', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label), state = join(w.home, '.heya');
  const marker = join(state, 'standby.yielded'), pause = join(state, 'watchdog.pause');
  mkdirSync(state);
  writeFileSync(join(state, 'standby.json'), '{}');
  writeFileSync(marker, '');
  writeFileSync(pause, String(Math.floor(Date.now() / 1000) + 1200));
  assert.equal(w.run('ensure', label, file, '--automatic').out, 'skipped:watchdog-pause');
  assert.ok(existsSync(marker), 'automatic ensure preserves the handback decision');

  const start = w.run('start', label, file);
  assert.deepEqual([start.code, start.out], [75, 'skipped:watchdog-pause']);
  assert.ok(!existsSync(marker));
  assert.ok(!start.calls.some(call => /^(enable|bootstrap|kickstart) /.test(call)));
  assert.ok(!w.registered(label));

  writeFileSync(pause, '1');
  assert.equal(w.run('ensure', label, file).out, 'started');
  assert.ok(w.registered(label));

  // A yielded job can also stay registered after its clean exit.
  writeFileSync(marker, '');
  writeFileSync(pause, String(Math.floor(Date.now() / 1000) + 1200));
  assert.equal(w.run('start', label, file).code, 75);
  assert.ok(!existsSync(marker));
  writeFileSync(pause, '1');
  const retry = w.run('start', label, file);
  assert.deepEqual([retry.code, retry.out], [0, 'running']);
  assert.ok(retry.calls.some(call => call.startsWith('kickstart ')));
}));

test('handback ensures an unregistered daemon and clears the yield marker', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label), state = join(w.home, '.heya');
  const marker = join(state, 'standby.yielded');
  mkdirSync(state);
  writeFileSync(join(state, 'standby.json'), '{}');
  writeFileSync(marker, '');
  assert.equal(w.run('ensure-all').out, `${label} skipped:standby-yielded`);
  assert.equal(w.run('ensure', label, file, '--automatic').out, 'skipped:standby-yielded');
  assert.ok(existsSync(marker));
  assert.ok(!w.registered(label));
  const result = w.run('ensure', label, file);
  assert.deepEqual([result.code, result.out], [0, 'started']);
  assert.ok(w.registered(label));
  assert.ok(!existsSync(marker));
}));

test('start re-enables a disabled daemon that still has a PID during a pause', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label), state = join(w.home, '.heya');
  mkdirSync(state);
  writeFileSync(join(w.state, 'reg', label), 'pid = 123\n');
  const disabled = join(w.state, 'disabled', label);
  writeFileSync(disabled, '');
  writeFileSync(join(state, 'watchdog.pause'), String(Math.floor(Date.now() / 1000) + 1200));
  const result = w.run('start', label, file);
  assert.deepEqual([result.code, result.out], [0, 'running']);
  assert.ok(!existsSync(disabled));
  assert.ok(!result.calls.some(call => /^(bootstrap|kickstart) /.test(call)));
}));

test('malformed pause is logged and returns a configuration error', () => world(w => {
  const label = 'ai.heya.daemon', file = w.plist(label), state = join(w.home, '.heya');
  mkdirSync(state);
  writeFileSync(join(state, 'watchdog.pause'), 'invalid');
  const next = join(w.agents, '.next');
  writeFileSync(next, '<plist>new</plist>');
  for (const args of [['start', label, file], ['ensure', label, file], ['ensure-all'], ['reload', label, file, next]]) {
    const result = w.run(...args);
    assert.equal(result.code, 78);
    assert.match(result.err, /watchdog\.pause.*格式无效/);
    assert.ok(!result.calls.some(call => /^(enable|bootout|bootstrap|kickstart) /.test(call)));
  }
  writeFileSync(join(w.state, 'reg', label), 'pid = 123\n');
  for (const [args, out] of [
    [['ensure', label, file], 'running'],
    [['ensure-all'], `${label} running`],
  ] as const) {
    const result = w.run(...args);
    assert.deepEqual([result.code, result.out, result.err], [0, out, '']);
    assert.ok(!result.calls.some(call => /^(enable|bootout|bootstrap|kickstart) /.test(call)));
  }
}));


test('queue reload refuses a worker PID, even without an installed plist', () => world(w => {
  const label = 'ai.heya.deploy', file = join(w.agents, `${label}.plist`);
  writeFileSync(join(w.state, 'reg', label), '  pid = 123\n');
  const next = join(w.agents, '.next');
  writeFileSync(next, '<plist>new</plist>');
  const r = w.run('reload', label, file, next, '--if-loaded');
  assert.equal(r.code, 75, r.err);
  assert.match(r.err, /稍后重试/);
  assert.ok(!r.calls.some(call => /^boot/.test(call)));
  assert.ok(!existsSync(file));
}));

test('queue reload refuses a worker that starts after the first idle check', () => world(w => {
  const label = 'ai.heya.merge', file = w.plist(label, '<plist>old</plist>');
  writeFileSync(join(w.state, 'reg', label), '');
  writeFileSync(join(w.state, 'pending', label), '2');
  const next = join(w.agents, '.next');
  writeFileSync(next, '<plist>new</plist>');
  const r = w.run('reload', label, file, next, '--if-loaded');
  assert.equal(r.code, 75, r.err);
  assert.ok(!r.calls.some(call => /^boot/.test(call)));
  assert.equal(readFileSync(file, 'utf8'), '<plist>old</plist>');
  assert.deepEqual(readdirSync(w.agents).sort(), ['.next', 'ai.heya.merge.plist']);
}));

for (const job of ['deploy', 'merge'] as const) test(`${job} reload checks its SQLite lock and test slots in both HEYA_HOME directories`, () => world(w => {
  const label = `ai.heya.${job}`;
  const oldHome = join(w.home, 'old-state'), newHome = join(w.home, 'new-state');
  mkdirSync(oldHome);
  mkdirSync(newHome);
  const renderJob = job === 'merge' ? renderMergeAgent : renderDeployAgent;
  const render = (dir: string) => renderJob(dir, process.execPath, '/repo/src/cli.ts');
  const old = render(oldHome), file = w.plist(label, old);
  const next = join(w.agents, '.next');
  writeFileSync(next, render(newHome));
  writeFileSync(join(w.state, 'reg', label), '');
  for (const [dir, lock] of [[oldHome, `${job}.lock`], [newHome, `${job}.lock`], [newHome, 'test-slot.lock'], [newHome, 'test-slot-deploy.lock']] as const) {
    const release = acquireLock(join(dir, lock));
    try {
      const r = w.run('reload', label, file, next, '--if-loaded');
      assert.equal(r.code, 75, r.err);
      assert.match(r.err, /稍后重试/);
      assert.ok(!r.calls.some(call => /^boot/.test(call)));
      assert.equal(readFileSync(file, 'utf8'), old);
    } finally { release(); }
  }
  writeFileSync(join(oldHome, `${job}.lock`), 'not a SQLite database'.repeat(100));
  const releaseOther = acquireLock(join(oldHome, job === 'merge' ? 'deploy.lock' : 'merge.lock'));
  const r = (() => {
    try { return w.run('reload', label, file, next, '--if-loaded'); }
    finally { releaseOther(); }
  })();
  assert.deepEqual([r.code, r.out], [0, 'reloaded'], r.err);
  assert.equal(readFileSync(file, 'utf8'), render(newHome));
}, true));
